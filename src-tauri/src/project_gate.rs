//! One gate per project folder, shared by every command that touches the
//! project database.
//!
//! A command holds a shared permit for as long as it can write. A restore
//! holds the only permit for its whole window: from before the safety copy
//! until the restored database is prepared and live. Without this gate a
//! native command that already opened a connection could commit inside that
//! window, and the restore would silently overwrite the write (#146).
//!
//! The gate waits before it reports a busy project. A restore never races a
//! write, and a write never races a restore.

use crate::errors::CommandResult;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

/// How long a caller waits for the gate before it reports a busy project.
#[cfg(not(test))]
const GATE_TIMEOUT: Duration = Duration::from_secs(5);
/// Unit tests hold the gate on purpose. A short wait keeps them fast.
#[cfg(test)]
const GATE_TIMEOUT: Duration = Duration::from_millis(200);

/// Reported while a restore owns the project. It says "busy" because the
/// demo recovery path treats a busy or locked project as temporary and never
/// rebuilds a folder under a live operation (#146 review).
pub const BUSY_RESTORE: &str =
    "The project is busy: a restore is in progress. Try again when it finishes.";
const BUSY_WRITE: &str = "The project is busy: a save is still running. Try again in a moment.";

#[derive(Default)]
struct GateState {
    /// Commands that hold the project now.
    readers: usize,
    /// Restores that are waiting for the current commands to finish.
    restore_waiting: usize,
    /// A restore owns the project.
    restoring: bool,
}

struct Gate {
    state: Mutex<GateState>,
    changed: Condvar,
}

fn gates() -> &'static Mutex<HashMap<PathBuf, Arc<Gate>>> {
    static GATES: OnceLock<Mutex<HashMap<PathBuf, Arc<Gate>>>> = OnceLock::new();
    GATES.get_or_init(|| Mutex::new(HashMap::new()))
}

/// One key per real folder. Two spellings of one path must not get two gates.
fn gate_key(project_dir: &Path) -> PathBuf {
    project_dir
        .canonicalize()
        .unwrap_or_else(|_| project_dir.to_path_buf())
}

fn lock_state(gate: &Gate) -> MutexGuard<'_, GateState> {
    gate.state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn gate_for(key: &Path) -> Arc<Gate> {
    let mut gates = gates()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    gates
        .entry(key.to_path_buf())
        .or_insert_with(|| {
            Arc::new(Gate {
                state: Mutex::new(GateState::default()),
                changed: Condvar::new(),
            })
        })
        .clone()
}

fn existing_gate(key: &Path) -> Option<Arc<Gate>> {
    gates()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(key)
        .cloned()
}

thread_local! {
    /// Shared permits this thread holds, per project. A nested call must not
    /// take a second permit: it would count twice, and a restore would wait on
    /// itself.
    static SHARED_DEPTH: RefCell<HashMap<PathBuf, usize>> = RefCell::new(HashMap::new());
    /// Projects this thread restores now. The restore calls project helpers
    /// that open the database, and those calls must pass.
    static RESTORE_HELD: RefCell<HashSet<PathBuf>> = RefCell::new(HashSet::new());
}

fn shared_depth(key: &Path) -> usize {
    SHARED_DEPTH.with(|depth| depth.borrow().get(key).copied().unwrap_or(0))
}

fn restore_held_here(key: &Path) -> bool {
    RESTORE_HELD.with(|held| held.borrow().contains(key))
}

fn remaining_until(deadline: Instant) -> Option<Duration> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        None
    } else {
        Some(remaining)
    }
}

/// A command holds this while it reads or writes the project database.
///
/// The permit drops after the connection, because the command creates it
/// before the connection.
#[derive(Debug)]
pub struct SharedPermit {
    key: PathBuf,
    /// False for a nested call. The outer permit does the counting.
    counted: bool,
}

impl Drop for SharedPermit {
    fn drop(&mut self) {
        let mut released_outer = false;
        SHARED_DEPTH.with(|depth| {
            let mut depth = depth.borrow_mut();
            match depth.get_mut(&self.key) {
                Some(1) => {
                    depth.remove(&self.key);
                    released_outer = true;
                }
                Some(nested) => *nested -= 1,
                None => {}
            }
        });
        if !self.counted || !released_outer {
            return;
        }
        let Some(gate) = existing_gate(&self.key) else {
            return;
        };
        let mut state = lock_state(&gate);
        state.readers = state.readers.saturating_sub(1);
        if state.readers == 0 {
            gate.changed.notify_all();
        }
    }
}

/// A restore holds this for its whole window.
#[derive(Debug)]
pub struct RestorePermit {
    key: PathBuf,
}

impl Drop for RestorePermit {
    fn drop(&mut self) {
        RESTORE_HELD.with(|held| {
            held.borrow_mut().remove(&self.key);
        });
        let Some(gate) = existing_gate(&self.key) else {
            return;
        };
        let mut state = lock_state(&gate);
        state.restoring = false;
        gate.changed.notify_all();
    }
}

/// Take the shared side of the gate for a project.
pub fn shared(project_dir: &Path) -> CommandResult<SharedPermit> {
    shared_within(project_dir, GATE_TIMEOUT)
}

pub(crate) fn shared_within(project_dir: &Path, timeout: Duration) -> CommandResult<SharedPermit> {
    let key = gate_key(project_dir);
    // A restore in this thread owns the project already.
    if restore_held_here(&key) {
        return Ok(SharedPermit {
            key,
            counted: false,
        });
    }
    // A nested call from the same command: the outer permit does the counting.
    if shared_depth(&key) > 0 {
        SHARED_DEPTH.with(|depth| {
            let mut depth = depth.borrow_mut();
            *depth.entry(key.clone()).or_insert(0) += 1;
        });
        return Ok(SharedPermit {
            key,
            counted: false,
        });
    }

    let gate = gate_for(&key);
    let deadline = Instant::now() + timeout;
    let mut state = lock_state(&gate);
    while state.restoring || state.restore_waiting > 0 {
        let Some(wait) = remaining_until(deadline) else {
            return Err(BUSY_RESTORE.to_string());
        };
        let (next, _) = gate
            .changed
            .wait_timeout(state, wait)
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state = next;
    }
    state.readers += 1;
    drop(state);

    SHARED_DEPTH.with(|depth| {
        depth.borrow_mut().insert(key.clone(), 1);
    });
    Ok(SharedPermit { key, counted: true })
}

/// Take the only side of the gate for a restore. It waits for the commands
/// that write now, and it blocks new ones until the permit drops.
pub fn restore(project_dir: &Path) -> CommandResult<RestorePermit> {
    restore_within(project_dir, GATE_TIMEOUT)
}

pub(crate) fn restore_within(
    project_dir: &Path,
    timeout: Duration,
) -> CommandResult<RestorePermit> {
    let key = gate_key(project_dir);
    let gate = gate_for(&key);
    let deadline = Instant::now() + timeout;
    let mut state = lock_state(&gate);

    state.restore_waiting += 1;
    while state.readers > 0 || state.restoring {
        let Some(wait) = remaining_until(deadline) else {
            state.restore_waiting = state.restore_waiting.saturating_sub(1);
            // A write that waited behind this restore may enter now. Without
            // this wake-up it would sleep until its own timeout (#146 review).
            gate.changed.notify_all();
            return Err(BUSY_WRITE.to_string());
        };
        let (next, _) = gate
            .changed
            .wait_timeout(state, wait)
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state = next;
    }
    state.restore_waiting = state.restore_waiting.saturating_sub(1);
    state.restoring = true;
    drop(state);

    RESTORE_HELD.with(|held| {
        held.borrow_mut().insert(key.clone());
    });
    Ok(RestorePermit { key })
}

/// True while a restore owns the project. A command reports this before it
/// opens the database, so the user sees a clear message.
pub fn restore_in_progress(project_dir: &Path) -> bool {
    let key = gate_key(project_dir);
    existing_gate(&key)
        .map(|gate| lock_state(&gate).restoring)
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;
    use std::thread;

    fn test_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "grimoire_gate_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_write_holds_the_project_until_it_drops() {
        let dir = test_dir();
        let write = shared(&dir).unwrap();
        assert!(!restore_in_progress(&dir));
        drop(write);

        let next = thread::spawn({
            let dir = dir.clone();
            move || shared_within(&dir, GATE_TIMEOUT).is_ok()
        });
        assert!(next.join().unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_restore_waits_for_a_running_write() {
        let dir = test_dir();
        let write = shared(&dir).unwrap();
        let entered = Arc::new(AtomicBool::new(false));
        let (done_tx, done_rx) = mpsc::channel();

        let handle = thread::spawn({
            let dir = dir.clone();
            let entered = entered.clone();
            move || {
                let _restore = restore(&dir).unwrap();
                entered.store(true, Ordering::SeqCst);
                // Hold the window open until the test looks at it.
                let _ = done_rx.recv_timeout(Duration::from_secs(5));
            }
        });

        thread::sleep(Duration::from_millis(50));
        assert!(
            !entered.load(Ordering::SeqCst),
            "the restore must wait for the write"
        );

        drop(write);
        let deadline = Instant::now() + Duration::from_secs(5);
        while !entered.load(Ordering::SeqCst) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(entered.load(Ordering::SeqCst), "the restore never started");
        assert!(restore_in_progress(&dir));

        let _ = done_tx.send(());
        handle.join().unwrap();
        assert!(!restore_in_progress(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_write_cannot_start_inside_the_restore_window() {
        let dir = test_dir();
        let (started_tx, started_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();

        let handle = thread::spawn({
            let dir = dir.clone();
            move || {
                let restore = restore(&dir).unwrap();
                // The restore itself may open the project: it owns the window.
                drop(shared(&dir).unwrap());
                started_tx.send(()).unwrap();
                let _ = release_rx.recv();
                drop(restore);
            }
        });
        started_rx.recv().unwrap();
        assert!(restore_in_progress(&dir));

        // Another command waits, then reports the restore. The demo recovery
        // path reads "busy", so the text must keep it.
        let error = shared(&dir).unwrap_err();
        assert!(error.contains("restore"), "{error}");
        assert!(error.contains("busy"), "{error}");

        let _ = release_tx.send(());
        handle.join().unwrap();

        // The window is closed on every path, so the next write gets in.
        assert!(!restore_in_progress(&dir));
        drop(shared(&dir).unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_restore_reports_a_busy_project_instead_of_racing() {
        let dir = test_dir();
        let (held_tx, held_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();

        let write = thread::spawn({
            let dir = dir.clone();
            move || {
                let _permit = shared(&dir).unwrap();
                held_tx.send(()).unwrap();
                let _ = release_rx.recv();
            }
        });
        held_rx.recv().unwrap();

        let error = restore_within(&dir, Duration::from_millis(50)).unwrap_err();
        assert!(error.contains("busy"), "{error}");
        assert!(
            !restore_in_progress(&dir),
            "a failed restore must not keep the gate"
        );

        let _ = release_tx.send(());
        write.join().unwrap();
        drop(restore(&dir).unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_timed_out_restore_lets_a_waiting_write_in() {
        let dir = test_dir();
        let holder = shared(&dir).unwrap();
        let (restore_tx, restore_rx) = mpsc::channel();

        let restorer = thread::spawn({
            let dir = dir.clone();
            move || {
                let error = restore_within(&dir, Duration::from_millis(500)).unwrap_err();
                restore_tx.send(error).unwrap();
            }
        });
        thread::sleep(Duration::from_millis(50));

        let (write_tx, write_rx) = mpsc::channel();
        let waiter = thread::spawn({
            let dir = dir.clone();
            move || {
                let permit = shared_within(&dir, Duration::from_secs(5)).unwrap();
                write_tx.send(()).unwrap();
                drop(permit);
            }
        });
        thread::sleep(Duration::from_millis(50));
        assert!(
            write_rx.try_recv().is_err(),
            "a write must wait while a restore is about to run"
        );

        // The restore gives up, and the waiting write must be released at once.
        let error = restore_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(error.contains("busy"), "{error}");
        write_rx
            .recv_timeout(Duration::from_millis(500))
            .expect("a timed-out restore must wake the waiting write");

        drop(holder);
        restorer.join().unwrap();
        waiter.join().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn nested_permits_do_not_block_a_restore() {
        let dir = test_dir();
        let outer = shared(&dir).unwrap();
        let inner = shared(&dir).unwrap();
        drop(inner);
        drop(outer);

        let restore = restore(&dir).unwrap();
        assert!(restore_in_progress(&dir));
        drop(restore);
        assert!(!restore_in_progress(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
