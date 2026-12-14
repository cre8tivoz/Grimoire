//! One running process per app install, decided by an atomic OS file lock.
//!
//! The single-instance plugin handles the normal case: it tells the running app
//! to come forward and exits the new process. On macOS its socket check, its
//! stale-socket cleanup and its bind are not atomic, so two launches that
//! overlap can both continue, and the loser can remove the winner's socket
//! (#140). Two processes would then write one project.
//!
//! This lock is the atomic part. The app takes it in `setup`, after the plugin
//! has had its turn, and holds it until the process exits. The OS releases it
//! on exit, even after a crash.

use fs2::FileExt;
use std::fs::{File, OpenOptions};
use std::io;
use std::path::Path;

const LOCK_FILE_NAME: &str = "grimoire.instance.lock";

/// The claim on this install. Keep it alive for the life of the process; the
/// drop releases the lock.
pub struct InstanceLock {
    _file: File,
}

/// Take the claim, or report that another process holds it.
///
/// `Ok(None)` means another process owns the install. An `Err` means the lock
/// could not be tried at all; the caller keeps running, because a folder that
/// refuses a lock must not keep the writer out of the app.
pub fn claim(app_data_dir: &Path) -> io::Result<Option<InstanceLock>> {
    std::fs::create_dir_all(app_data_dir)?;
    let path = app_data_dir.join(LOCK_FILE_NAME);
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&path)?;
    match file.try_lock_exclusive() {
        Ok(()) => Ok(Some(InstanceLock { _file: file })),
        Err(error) if is_lock_contention(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

/// A held lock is not the same error kind on every platform: Windows reports
/// `ERROR_LOCK_VIOLATION`, which recent Rust versions map to `Uncategorized`
/// rather than `WouldBlock`. Compare the error `fs2` itself defines, so a
/// second process is recognised on both supported systems.
fn is_lock_contention(error: &io::Error) -> bool {
    if error.kind() == io::ErrorKind::WouldBlock {
        return true;
    }
    let contended = fs2::lock_contended_error();
    error.raw_os_error().is_some() && error.raw_os_error() == contended.raw_os_error()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "grimoire_instance_lock_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_second_process_cannot_claim_the_install() {
        let dir = test_dir();
        let first = claim(&dir).unwrap();
        assert!(first.is_some(), "the first claim must succeed");

        let second = claim(&dir).unwrap();
        assert!(
            second.is_none(),
            "a second claim must report the running process"
        );

        // The claim ends with the process that holds it.
        drop(first);
        assert!(claim(&dir).unwrap().is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_held_lock_is_recognised_by_the_fs2_error() {
        // The Windows path does not report WouldBlock. Every platform must map
        // the error `fs2` defines for a held lock to a contention result.
        assert!(is_lock_contention(&fs2::lock_contended_error()));
        assert!(!is_lock_contention(&io::Error::from(
            io::ErrorKind::NotFound
        )));
    }

    #[test]
    fn a_claim_creates_the_app_data_folder() {
        let dir = test_dir().join("nested").join("app-data");
        assert!(claim(&dir).unwrap().is_some());
        assert!(dir.is_dir());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
