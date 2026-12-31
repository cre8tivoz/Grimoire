use super::*;
use fs2::FileExt;
use std::collections::HashMap;
use std::io::Write;
use std::sync::{Mutex, OnceLock};
use tauri::Manager;

const CREATE_LOCK_FILE: &str = ".creating.lock";
const DEMO_MARKER_FILE: &str = ".grimoire-demo";
const DEMO_PROJECT_NAME: &str = "Grimoire Demo";
const DEMO_STAGING_PREFIX: &str = ".grimoire-demo-staging-";

#[tauri::command]
pub fn app_ping() -> &'static str {
    "Grimoire desktop scaffold awake"
}

#[tauri::command]
pub fn project_create(
    app: tauri::AppHandle,
    request: ProjectCreateRequest,
) -> CommandResult<ProjectMetadata> {
    // The operating system owns this answer: Windows and Linux let the user
    // move the Documents folder.
    create_project(request, app.path().document_dir().ok())
}

fn create_project(
    request: ProjectCreateRequest,
    documents: Option<PathBuf>,
) -> CommandResult<ProjectMetadata> {
    let parent_dir = match request.parent_dir {
        // Use the selected path exactly as chosen; trimming would change it on
        // filesystems where leading or trailing spaces are valid.
        Some(path) if !path.trim().is_empty() => {
            let p = PathBuf::from(path);
            if p.components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                return Err(
                    "Parent directory path cannot contain path traversal ('..').".to_string(),
                );
            }
            p
        }
        _ => super::default_projects_dir(documents)?,
    };

    let project_dir = parent_dir.join(super::project_folder_name(&request.name));
    if super::has_project_metadata(&project_dir) {
        return Err(existing_project_error(&project_dir));
    }
    fs::create_dir_all(&parent_dir).map_err(|error| {
        format!(
            "Could not create project folder at {}: {error}",
            project_dir.display()
        )
    })?;
    // create_dir is exclusive for a new destination. A folder left by an
    // interrupted run has no metadata yet, so creation resumes in place: the
    // command never deletes a directory that another process could own.
    match fs::create_dir(&project_dir) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            if super::has_project_metadata(&project_dir) {
                return Err(existing_project_error(&project_dir));
            }
            // A marked folder belongs to Load Demo, even when its publish
            // stopped early. Ordinary creation never takes it over.
            if is_regular_file(&project_dir.join(DEMO_MARKER_FILE)) {
                return Err(demo_reserved_error(&project_dir));
            }
            // Resume only a folder a Grimoire attempt left behind: a live claim
            // or an empty folder. Anything else is not ours.
            let resumable_entry = is_regular_file(&project_dir.join(CREATE_LOCK_FILE))
                || folder_is_empty(&project_dir);
            if !resumable_entry {
                return Err(format!(
                    "{} already exists and is not a Grimoire project.",
                    project_dir.display()
                ));
            }
            fs::create_dir_all(&project_dir).map_err(|error| {
                format!(
                    "Could not create project folder at {}: {error}",
                    project_dir.display()
                )
            })?;
        }
        Err(error) => {
            return Err(format!(
                "Could not create project folder at {}: {error}",
                project_dir.display()
            ));
        }
    }

    acquire_create_lock(&project_dir)?;
    // A creator that finished between the check above and this claim owns the
    // folder; reject instead of returning its project as the new one.
    if super::has_project_metadata(&project_dir) {
        release_create_lock(&project_dir);
        return Err(existing_project_error(&project_dir));
    }
    if is_regular_file(&project_dir.join(DEMO_MARKER_FILE)) {
        release_create_lock(&project_dir);
        return Err(demo_reserved_error(&project_dir));
    }
    let outcome = super::load_or_create_metadata(&project_dir, &request.name)
        .and_then(|metadata| super::initialise_database(&metadata, false));
    release_create_lock(&project_dir);
    outcome
}

/// The marker is written before the metadata. It is the durable proof that
/// Load Demo made this folder, so an ordinary project is never adopted.
fn write_demo_marker(project_dir: &std::path::Path) -> CommandResult<()> {
    let marker = project_dir.join(DEMO_MARKER_FILE);
    // create_new never follows an existing entry, so a planted link is not
    // truncated; an existing marker must itself be a regular file.
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&marker)
    {
        Ok(mut file) => file.write_all(b"demo").map_err(|error| {
            format!(
                "Could not mark project folder at {}: {error}",
                project_dir.display()
            )
        }),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            if is_regular_file(&marker) {
                Ok(())
            } else {
                Err(format!(
                    "Could not mark project folder at {}: the demo marker is not a regular file.",
                    project_dir.display()
                ))
            }
        }
        Err(error) => Err(format!(
            "Could not mark project folder at {}: {error}",
            project_dir.display()
        )),
    }
}

fn is_regular_file(path: &std::path::Path) -> bool {
    fs::symlink_metadata(path)
        .map(|metadata| metadata.file_type().is_file())
        .unwrap_or(false)
}

fn not_demo_error(project_dir: &std::path::Path) -> String {
    format!(
        "{} is not the Grimoire Demo project. Open it from Open Existing Project instead.",
        project_dir.display()
    )
}

fn creation_in_progress_error(project_dir: &std::path::Path) -> String {
    format!(
        "Project creation is already in progress at {}. Try again in a moment.",
        project_dir.display()
    )
}

fn demo_reserved_error(project_dir: &std::path::Path) -> String {
    format!(
        "{} is reserved for the Grimoire Demo. Use Load Demo, or choose another name.",
        project_dir.display()
    )
}

fn existing_project_error(project_dir: &std::path::Path) -> String {
    format!(
        "A project already exists at {}. Open it instead.",
        project_dir.display()
    )
}

/// The lock file of each folder this process is creating, still open.
///
/// The open file must stay alive: closing it releases the OS lock, and then
/// another creator could claim a folder that this one still writes to.
type HeldLocks = HashMap<PathBuf, std::fs::File>;

fn held_create_locks() -> &'static Mutex<HeldLocks> {
    static LOCKS: OnceLock<Mutex<HeldLocks>> = OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn with_held_locks<T>(action: impl FnOnce(&mut HeldLocks) -> T) -> T {
    let mut locks = held_create_locks()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    action(&mut locks)
}

/// An OS lock held by another file handle makes the try-lock fail. The exact
/// error kind differs per platform, so compare it with the one fs2 documents.
fn is_lock_contention(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::WouldBlock
        || error.raw_os_error() == fs2::lock_contended_error().raw_os_error()
}

fn folder_is_empty(project_dir: &std::path::Path) -> bool {
    fs::read_dir(project_dir)
        .map(|mut entries| entries.next().is_none())
        .unwrap_or(false)
}

/// True while a live process holds the creation lock. The check claims the lock
/// itself and lets it go at once, so an unlocked leftover file from a crashed
/// run does not count as held.
fn lock_is_held(lock_path: &std::path::Path) -> bool {
    match fs::symlink_metadata(lock_path) {
        Ok(metadata) if metadata.file_type().is_file() => {}
        // A link is not a claim: it is not ours to open or trust.
        _ => return false,
    }
    let Ok(file) = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(lock_path)
    else {
        return false;
    };
    let held = match file.try_lock_exclusive() {
        Ok(()) => false,
        Err(error) => is_lock_contention(&error),
    };
    let _ = FileExt::unlock(&file);
    held
}

/// Claim a project folder for this process with an OS file lock. The claim ends
/// when the owning process closes the file, so a creator keeps it for as long as
/// it runs — a pause, a slow disk or a debugger cannot hand the folder to a
/// second creator. A file left by a crashed run is not locked, so the next
/// attempt takes it over at once and creation stays retryable (issue #108).
///
/// The file holds no data and is never written. The OS lock is the whole claim,
/// so no path exists for a planted link to truncate a file through (#116).
fn acquire_create_lock(project_dir: &std::path::Path) -> CommandResult<()> {
    let lock_path = project_dir.join(CREATE_LOCK_FILE);
    let start_error = |error: std::io::Error| {
        format!(
            "Could not start project creation at {}: {error}",
            project_dir.display()
        )
    };
    // Never follow a link. A planted .creating.lock is another file, and the
    // claim must not open or lock it.
    match fs::symlink_metadata(&lock_path) {
        Ok(metadata) if metadata.file_type().is_file() => {}
        Ok(_) => {
            return Err(format!(
                "Could not start project creation at {}: the lock file is not a regular file.",
                project_dir.display()
            ));
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(start_error(error)),
    }
    // truncate(false): never clear the file on open, so a failed claim cannot
    // wipe a file first.
    let file = open_create_lock(&lock_path).map_err(start_error)?;
    // The check above runs before the open. Bind the handle to the path so a
    // file swapped in between is not locked as ours (#116).
    #[cfg(unix)]
    verify_create_lock(project_dir, &lock_path, &file)?;
    match file.try_lock_exclusive() {
        Ok(()) => {}
        Err(error) if is_lock_contention(&error) => {
            return Err(creation_in_progress_error(project_dir));
        }
        Err(error) => return Err(start_error(error)),
    }
    with_held_locks(|locks| {
        locks.insert(project_dir.to_path_buf(), file);
    });
    Ok(())
}

fn open_create_lock(lock_path: &std::path::Path) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    // O_NOFOLLOW keeps the open safe when a link appears after the check.
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    options.open(lock_path)
}

/// The handle must be the object the path names, and the file must have one
/// name only. A hard link carries no link flag, so it passes the regular-file
/// check; comparing the opened file with the path, and refusing a second link,
/// is what keeps the claim off a file Grimoire does not own (#116).
#[cfg(unix)]
fn verify_create_lock(
    project_dir: &std::path::Path,
    lock_path: &std::path::Path,
    file: &fs::File,
) -> CommandResult<()> {
    use std::os::unix::fs::MetadataExt;
    let changed = || {
        format!(
            "Could not start project creation at {}: the lock file changed while it was opened.",
            project_dir.display()
        )
    };
    let named = fs::symlink_metadata(lock_path).map_err(|_| changed())?;
    let opened = file.metadata().map_err(|_| changed())?;
    if !named.file_type().is_file() || opened.dev() != named.dev() || opened.ino() != named.ino() {
        return Err(changed());
    }
    if opened.nlink() != 1 {
        return Err(format!(
            "Could not start project creation at {}: the lock file has more than one link.",
            project_dir.display()
        ));
    }
    Ok(())
}

fn release_create_lock(project_dir: &std::path::Path) {
    // Drop the handle to release the OS lock. Nothing here writes through the
    // path, so a file swapped in at that path cannot be truncated.
    //
    // The file itself stays. A removed file can be replaced while an acquirer
    // still holds the old one open, and then two creators lock two different
    // files at the same path; a stable file cannot do that (PR #113 reviews).
    let _ = with_held_locks(|locks| locks.remove(project_dir));
}

/// The demo folder inside a given app data folder. Split from the app handle so
/// a test can pin the rule without a window: the demo lives in app data, never
/// in the writer's Documents folder.
fn demo_project_dir_in(base: PathBuf) -> PathBuf {
    base.join(super::project_folder_name(DEMO_PROJECT_NAME))
}

/// Load Demo keeps its project in the app data folder, never in the projects
/// folder. A user project with the same name can never be adopted that way.
fn demo_project_dir(app: &tauri::AppHandle) -> CommandResult<PathBuf> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Could not resolve the app data folder for the demo: {error}"))?;
    Ok(demo_project_dir_in(base))
}

#[tauri::command]
pub async fn project_demo_open(app: tauri::AppHandle) -> CommandResult<ProjectMetadata> {
    // Async so the work runs off the UI thread: building and seeding the demo
    // must never freeze the window, however slow the disk is.
    let project_dir = demo_project_dir(&app)?;
    let result = open_or_create_demo(&project_dir);
    if let Err(error) = &result {
        // The picker shows this same text. Print it for a dev run, where the
        // terminal keeps stderr; an app opened from Finder discards it (#157).
        eprintln!(
            "[Grimoire] Load Demo failed at {}: {error}",
            project_dir.display()
        );
    }
    result
}

fn open_or_create_demo(project_dir: &std::path::Path) -> CommandResult<ProjectMetadata> {
    match fs::symlink_metadata(project_dir) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            Err(not_demo_error(project_dir))
        }
        Ok(_)
            if !is_regular_file(&project_dir.join(DEMO_MARKER_FILE))
                && is_regular_file(&project_dir.join(CREATE_LOCK_FILE))
                && lock_is_held(&project_dir.join(CREATE_LOCK_FILE)) =>
        {
            Err(creation_in_progress_error(project_dir))
        }
        Ok(_) if folder_is_a_crashed_demo_create(project_dir) => {
            // A demo create that an older build ran in place can die before
            // the marker, leaving only our stale lock file. That folder holds
            // no user data, so build it again instead of failing every load.
            fs::remove_dir_all(project_dir).map_err(|error| {
                format!(
                    "Could not clear the unfinished demo at {}: {error}",
                    project_dir.display()
                )
            })?;
            create_demo_atomically(project_dir)
        }
        Ok(_) => match open_existing_demo(project_dir) {
            Ok(metadata) => Ok(metadata),
            // A marked folder is ours. When it no longer opens, keeping it
            // would make Load Demo fail on every attempt, so rebuild it. A
            // lock means another window is using it: report that, never
            // rebuild under a live reader.
            Err(error) if is_regular_file(&project_dir.join(DEMO_MARKER_FILE)) => {
                let lower = error.to_lowercase();
                // A restore holds the project gate. That is a temporary state,
                // not damage: never rebuild and delete a folder that another
                // operation is working on (#146 review).
                if crate::project_gate::restore_in_progress(project_dir)
                    || lower.contains("locked")
                    || lower.contains("busy")
                {
                    Err(format!(
                        "{error} Close any other Grimoire window, or wait for the restore to finish, then try Load Demo again."
                    ))
                } else {
                    rebuild_demo(project_dir).map_err(|rebuild_error| {
                        format!("{error} The damaged demo could not be rebuilt: {rebuild_error}")
                    })
                }
            }
            Err(error) => Err(error),
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            create_demo_atomically(project_dir)
        }
        Err(error) => Err(format!(
            "Could not inspect the demo folder at {}: {error}",
            project_dir.display()
        )),
    }
}

/// True for a folder that holds only a stale create lock: a demo build from
/// an older, non-atomic create that died before it wrote the marker. Nothing
/// there is user data.
fn folder_is_a_crashed_demo_create(project_dir: &std::path::Path) -> bool {
    if is_regular_file(&project_dir.join(DEMO_MARKER_FILE)) {
        return false;
    }
    let lock = project_dir.join(CREATE_LOCK_FILE);
    if !is_regular_file(&lock) || lock_is_held(&lock) {
        return false;
    }
    match fs::read_dir(project_dir) {
        Ok(entries) => entries
            .flatten()
            .all(|entry| entry.file_name() == CREATE_LOCK_FILE),
        Err(_) => false,
    }
}

/// Replace a marked demo that no longer opens. The marker proves the folder
/// is ours, so a damaged demo is rebuilt instead of failing every load. The
/// old folder is moved aside first and put back if the rebuild fails.
fn rebuild_demo(project_dir: &std::path::Path) -> CommandResult<ProjectMetadata> {
    let parent = project_dir.parent().ok_or_else(|| {
        format!(
            "Could not rebuild the demo folder at {}: the parent folder is missing.",
            project_dir.display()
        )
    })?;
    let damaged_dir = parent.join(format!(
        "{DEMO_STAGING_PREFIX}damaged-{}",
        crate::helpers::timestamp_nanos()
    ));
    fs::rename(project_dir, &damaged_dir).map_err(|error| {
        format!(
            "Could not move the damaged demo folder at {} aside: {error}",
            project_dir.display()
        )
    })?;
    match create_demo_atomically(project_dir) {
        Ok(metadata) => {
            let _ = fs::remove_dir_all(&damaged_dir);
            Ok(metadata)
        }
        Err(error) => {
            // Leave the original in place when the rebuild did not publish.
            if fs::symlink_metadata(project_dir).is_err() {
                let _ = fs::rename(&damaged_dir, project_dir);
            }
            Err(error)
        }
    }
}

/// Open a finished demo. The marker must exist before the path is validated,
/// so a foreign folder is never touched. The demo is published complete, so an
/// open cannot catch a partial publish.
fn open_existing_demo(project_dir: &std::path::Path) -> CommandResult<ProjectMetadata> {
    match fs::symlink_metadata(project_dir) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            return Err(not_demo_error(project_dir));
        }
        _ => {}
    }
    if !is_regular_file(&project_dir.join(DEMO_MARKER_FILE)) {
        return Err(not_demo_error(project_dir));
    }
    let project_dir = super::validate_project_dir(project_dir.to_path_buf())?;
    let metadata = if super::has_project_metadata(&project_dir) {
        let metadata = super::read_metadata(&project_dir)?;
        if metadata.name != DEMO_PROJECT_NAME {
            return Err(not_demo_error(&project_dir));
        }
        metadata
    } else {
        super::load_or_create_metadata(&project_dir, DEMO_PROJECT_NAME)?
    };
    super::initialise_database(&metadata, true)
}

/// Build the whole demo in a staging folder, then rename it into place. A
/// reader sees either no demo or a complete, marked demo; there is no partial
/// final folder to clean up or take over.
fn create_demo_atomically(project_dir: &std::path::Path) -> CommandResult<ProjectMetadata> {
    let parent = project_dir.parent().ok_or_else(|| {
        format!(
            "Could not create the demo folder at {}: the parent folder is missing.",
            project_dir.display()
        )
    })?;
    fs::create_dir_all(parent).map_err(|error| {
        format!(
            "Could not create the demo folder at {}: {error}",
            project_dir.display()
        )
    })?;
    let staging_dir = parent.join(format!(
        "{DEMO_STAGING_PREFIX}{}",
        crate::helpers::timestamp_nanos()
    ));
    fs::create_dir(&staging_dir).map_err(|error| {
        format!(
            "Could not create the demo folder at {}: {error}",
            project_dir.display()
        )
    })?;

    let outcome = (|| {
        let metadata = build_staged_demo(&staging_dir, project_dir)?;
        match publish_demo_dir(&staging_dir, project_dir)? {
            DemoPublish::Published => Ok(metadata),
            // An entry appeared at the final path. The ownership checks decide
            // what it is: a demo that finished first is opened, and anything
            // else is refused. Nothing is replaced.
            DemoPublish::Occupied => open_existing_demo(project_dir),
        }
    })();
    // The staging folder is ours; it is gone after a successful rename.
    let _ = fs::remove_dir_all(&staging_dir);
    outcome
}

/// Result of moving a finished demo into its final name.
enum DemoPublish {
    Published,
    Occupied,
}

/// Move the staging folder to the final path in one step that never replaces
/// an entry that is already there (#109). The final path stays absent until
/// the demo is complete, so an interrupted publish leaves nothing behind.
fn publish_demo_dir(
    staging_dir: &std::path::Path,
    project_dir: &std::path::Path,
) -> CommandResult<DemoPublish> {
    match rename_no_replace(staging_dir, project_dir) {
        Ok(Some(())) => Ok(DemoPublish::Published),
        Ok(None) => {
            // Only a kernel or filesystem without a no-replace move gets here.
            // Keep the sequence used before #109: check, then rename. A folder
            // created in the instant after this read could still be replaced.
            // That folder is empty, holds no project data, and every non-empty
            // collision is refused; this is the window named in #109. Linux
            // 3.15 and later, current macOS and Windows never take this path.
            if fs::symlink_metadata(project_dir).is_ok() {
                return Ok(DemoPublish::Occupied);
            }
            fs::rename(staging_dir, project_dir)
                .map(|()| DemoPublish::Published)
                .map_err(|error| {
                    format!(
                        "Could not create the demo folder at {}: {error}",
                        project_dir.display()
                    )
                })
        }
        Err(error) => {
            // An entry at the final path is not ours. The ownership checks
            // decide what it is, and nothing is replaced.
            if fs::symlink_metadata(project_dir).is_ok() {
                return Ok(DemoPublish::Occupied);
            }
            Err(format!(
                "Could not create the demo folder at {}: {error}",
                project_dir.display()
            ))
        }
    }
}

/// Rename a folder so that an existing entry at the destination is refused.
///
/// `Ok(None)` means the platform cannot do the move in one step.
#[cfg(target_os = "linux")]
fn rename_no_replace(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<Option<()>> {
    use std::os::unix::ffi::OsStrExt;
    let from_c = std::ffi::CString::new(from.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
    let to_c = std::ffi::CString::new(to.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
    // SAFETY: both pointers come from live CString values that outlive the
    // call, and the kernel only reads them.
    let result = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            from_c.as_ptr(),
            libc::AT_FDCWD,
            to_c.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result == 0 {
        return Ok(Some(()));
    }
    let error = std::io::Error::last_os_error();
    // An old kernel or a filesystem without the flag cannot do the move.
    if matches!(
        error.raw_os_error(),
        Some(libc::ENOSYS) | Some(libc::EINVAL)
    ) {
        return Ok(None);
    }
    Err(error)
}

/// Rename a folder so that an existing entry at the destination is refused.
///
/// `Ok(None)` means the platform cannot do the move in one step.
#[cfg(target_os = "macos")]
fn rename_no_replace(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<Option<()>> {
    use std::os::unix::ffi::OsStrExt;
    let from_c = std::ffi::CString::new(from.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
    let to_c = std::ffi::CString::new(to.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
    // SAFETY: both pointers come from live CString values that outlive the
    // call, and the kernel only reads them.
    let result = unsafe { libc::renamex_np(from_c.as_ptr(), to_c.as_ptr(), libc::RENAME_EXCL) };
    if result == 0 {
        return Ok(Some(()));
    }
    let error = std::io::Error::last_os_error();
    if error.raw_os_error() == Some(libc::EINVAL) {
        return Ok(None);
    }
    Err(error)
}

/// Rename a folder so that an existing entry at the destination is refused.
///
/// `Ok(None)` means the platform cannot do the move in one step.
#[cfg(windows)]
fn rename_no_replace(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<Option<()>> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
    let from_wide: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to_wide: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    // No MOVEFILE_REPLACE_EXISTING. A destination that exists, even as an
    // empty folder, makes the call fail. std::fs::rename cannot be used here:
    // on Windows 10 1607 and later it replaces an empty folder (review of
    // #132).
    // SAFETY: both buffers are NUL-terminated and outlive the call.
    let result = unsafe { MoveFileExW(from_wide.as_ptr(), to_wide.as_ptr(), 0) };
    if result != 0 {
        Ok(Some(()))
    } else {
        Err(std::io::Error::last_os_error())
    }
}

/// Rename a folder so that an existing entry at the destination is refused.
///
/// `Ok(None)` means the platform cannot do the move in one step.
#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn rename_no_replace(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<Option<()>> {
    let _ = (from, to);
    Ok(None)
}

/// Point the staged metadata at the final folder before it moves there.
fn build_staged_demo(
    staging_dir: &std::path::Path,
    project_dir: &std::path::Path,
) -> CommandResult<ProjectMetadata> {
    write_demo_marker(staging_dir)?;
    let metadata = super::load_or_create_metadata(staging_dir, DEMO_PROJECT_NAME)?;
    super::initialise_database(&metadata, true)?;
    let mut metadata = super::read_metadata(staging_dir)?;
    metadata.project_path = project_dir.to_string_lossy().to_string();
    metadata.database_path = project_dir
        .join(super::DATABASE_FILE)
        .to_string_lossy()
        .to_string();
    super::write_metadata_at(staging_dir, &metadata)?;
    // The database also stores the paths. Point it at the final folder while
    // the file is still reachable in staging, then close it before the rename.
    let connection = rusqlite::Connection::open(staging_dir.join(super::DATABASE_FILE))
        .map_err(|error| format!("Could not open the staged demo database: {error}"))?;
    super::configure_project_connection(&connection)?;
    super::schema::upsert_project_metadata(&connection, &metadata)?;
    drop(connection);
    Ok(metadata)
}

#[tauri::command]
pub fn project_open(
    project_path: String,
    // Set by the launch restore (#138). A manual open sends none.
    expected_created_at: Option<String>,
) -> CommandResult<ProjectMetadata> {
    let project_dir = super::validate_project_dir(PathBuf::from(project_path))?;
    let metadata = super::read_metadata(&project_dir)?;
    if let Some(expected) = expected_created_at
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        // Check the project before initialise_database: it can migrate, write a
        // backup and rewrite metadata.json. An automatic open must not do that
        // to a project the writer did not choose (#138 review).
        if !metadata.created_at.trim().is_empty() && metadata.created_at != expected {
            return Err(
                "The folder holds a different project now. Open it from the recent list if you want it."
                    .to_string(),
            );
        }
        // A live file may be missing only because a restore was interrupted.
        // That case is left to initialise_database, which adopts the prepared
        // file. With no record, an empty database would hide lost writing.
        let database_path = if Path::new(&metadata.database_path).is_relative() {
            project_dir.join(&metadata.database_path)
        } else {
            PathBuf::from(&metadata.database_path)
        };
        // A truncated file is not a database either. Treat it as missing, so
        // migrations do not write a fresh schema over it (#138 review).
        let database_is_lost = database_path
            .metadata()
            .map(|file| !file.is_file() || file.len() == 0)
            .unwrap_or(true);
        if metadata.database_path != ":memory:"
            && database_is_lost
            && !super::backup::has_pending_restore(&project_dir)
        {
            return Err(
                "The project database is missing or empty. Restore the project from a backup."
                    .to_string(),
            );
        }
    }
    super::initialise_database(&metadata, false)
}

#[tauri::command]
pub fn project_get_metadata(project_path: String) -> CommandResult<ProjectMetadata> {
    let project_dir = super::validate_project_dir(PathBuf::from(project_path))?;
    super::read_metadata(&project_dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder with metadata only, for the project_open identity tests.
    fn temp_project(created_at: &str) -> (PathBuf, ProjectMetadata) {
        let project_dir = std::env::temp_dir().join(format!(
            "grimoire_open_identity_test_{}.grimoire",
            crate::helpers::timestamp_nanos()
        ));
        fs::create_dir_all(&project_dir).unwrap();
        let metadata = ProjectMetadata {
            name: "Identity Test".to_string(),
            app_version: "1.0.0".to_string(),
            schema_version: super::super::schema::SCHEMA_VERSION,
            project_path: project_dir.to_string_lossy().to_string(),
            database_path: project_dir
                .join("grimoire.sqlite")
                .to_string_lossy()
                .to_string(),
            created_at: created_at.to_string(),
            updated_at: created_at.to_string(),
        };
        super::write_metadata(&metadata).unwrap();
        (project_dir, metadata)
    }

    #[test]
    fn project_open_refuses_a_different_project_before_creating_a_database() {
        let (project_dir, metadata) = temp_project("2026-01-01T00:00:00Z");

        let err = project_open(
            project_dir.to_string_lossy().to_string(),
            Some("2026-02-02T00:00:00Z".to_string()),
        )
        .unwrap_err();

        assert!(err.contains("different project"), "{err}");
        assert!(
            !Path::new(&metadata.database_path).exists(),
            "a refused project must not get a new database"
        );
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn project_open_does_not_replace_a_missing_database_with_an_empty_one() {
        let (project_dir, metadata) = temp_project("2026-01-01T00:00:00Z");

        let err = project_open(
            project_dir.to_string_lossy().to_string(),
            Some("2026-01-01T00:00:00Z".to_string()),
        )
        .unwrap_err();

        assert!(err.contains("database is missing"), "{err}");
        assert!(!Path::new(&metadata.database_path).exists());
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn project_open_refuses_an_empty_database_file() {
        let (project_dir, metadata) = temp_project("2026-01-01T00:00:00Z");
        fs::write(&metadata.database_path, "").unwrap();

        let err = project_open(
            project_dir.to_string_lossy().to_string(),
            Some("2026-01-01T00:00:00Z".to_string()),
        )
        .unwrap_err();

        assert!(err.contains("database is missing"), "{err}");
        // Leave the file alone: a backup restore can replace it.
        assert_eq!(fs::metadata(&metadata.database_path).unwrap().len(), 0);
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn project_open_with_the_expected_identity_opens_the_project() {
        let (project_dir, metadata) = temp_project("2026-01-01T00:00:00Z");
        // A real project already has its database. The manual open makes one.
        project_open(project_dir.to_string_lossy().to_string(), None).unwrap();

        let opened = project_open(
            project_dir.to_string_lossy().to_string(),
            Some("2026-01-01T00:00:00Z".to_string()),
        )
        .unwrap();

        assert_eq!(opened.created_at, "2026-01-01T00:00:00Z");
        assert!(Path::new(&metadata.database_path).is_file());
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn a_manual_open_still_creates_a_missing_database() {
        // The picker sends no identity. That path keeps its old behaviour.
        let (project_dir, metadata) = temp_project("2026-01-01T00:00:00Z");

        project_open(project_dir.to_string_lossy().to_string(), None).unwrap();

        assert!(Path::new(&metadata.database_path).is_file());
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn project_create_rejects_an_existing_project_folder() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_create_twice_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        fs::create_dir_all(&temp_dir).unwrap();
        let parent = temp_dir.to_string_lossy().to_string();

        let request = || ProjectCreateRequest {
            name: "Duplicate".to_string(),
            parent_dir: Some(parent.clone()),
        };
        create_project(request(), None).unwrap();
        let err = create_project(request(), None).unwrap_err();
        assert!(err.contains("already exists"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn project_create_reports_a_live_creation_in_progress() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_create_busy_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        let project_dir = temp_dir.join("Busy.grimoire");
        fs::create_dir_all(&project_dir).unwrap();
        // A live creator holds the OS lock. A plain file does not count (#108).
        acquire_create_lock(&project_dir).unwrap();

        let request = ProjectCreateRequest {
            name: "Busy".to_string(),
            parent_dir: Some(temp_dir.to_string_lossy().to_string()),
        };
        let err = create_project(request, None).unwrap_err();
        assert!(err.contains("already in progress"));

        release_create_lock(&project_dir);
        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn project_create_does_not_take_over_a_live_lock_of_any_age() {
        // The old code took over a lock older than 60 seconds, so a paused owner
        // and a second creator could both write the folder (issue #108).
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_create_old_lock_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        let project_dir = temp_dir.join("Slow.grimoire");
        fs::create_dir_all(&project_dir).unwrap();
        acquire_create_lock(&project_dir).unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(3_600);
        fs::File::options()
            .write(true)
            .open(project_dir.join(CREATE_LOCK_FILE))
            .unwrap()
            .set_modified(old)
            .unwrap();

        let request = ProjectCreateRequest {
            name: "Slow".to_string(),
            parent_dir: Some(temp_dir.to_string_lossy().to_string()),
        };
        let err = create_project(request, None).unwrap_err();
        assert!(err.contains("already in progress"));

        release_create_lock(&project_dir);
        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[cfg(unix)]
    #[test]
    fn project_create_refuses_a_symlinked_lock_file() {
        // A planted link must not be followed. The claim must never open or
        // lock the file it points at (#116).
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_create_symlink_lock_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        let project_dir = temp_dir.join("Linked.grimoire");
        fs::create_dir_all(&project_dir).unwrap();
        let target = temp_dir.join("notes.txt");
        fs::write(&target, "user notes").unwrap();
        std::os::unix::fs::symlink(&target, project_dir.join(CREATE_LOCK_FILE)).unwrap();

        let err = acquire_create_lock(&project_dir).unwrap_err();
        assert!(err.contains("not a regular file"));
        assert_eq!(fs::read_to_string(&target).unwrap(), "user notes");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[cfg(unix)]
    #[test]
    fn project_create_refuses_a_hard_linked_lock_file() {
        // A hard link has no link flag, so it passes the regular-file check.
        // The claim must refuse it, and the linked file must stay unchanged
        // (#116).
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_create_hardlink_lock_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        let project_dir = temp_dir.join("Hard.grimoire");
        fs::create_dir_all(&project_dir).unwrap();
        let target = temp_dir.join("notes.txt");
        fs::write(&target, "user notes").unwrap();
        fs::hard_link(&target, project_dir.join(CREATE_LOCK_FILE)).unwrap();

        let err = acquire_create_lock(&project_dir).unwrap_err();
        assert!(
            err.contains("more than one link"),
            "unexpected error: {err}"
        );
        assert_eq!(fs::read_to_string(&target).unwrap(), "user notes");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn a_claim_never_writes_to_the_lock_file() {
        // The OS lock is the claim. A write through this path would be the
        // one thing a planted link could capture, so a leftover token stays as
        // it is (#116).
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_create_lock_quiet_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        let project_dir = temp_dir.join("Quiet.grimoire");
        fs::create_dir_all(&project_dir).unwrap();
        let lock_path = project_dir.join(CREATE_LOCK_FILE);
        fs::write(&lock_path, "legacy token").unwrap();

        // Read only after the release: on Windows the exclusive lock blocks a
        // read through a second handle, even inside this process.
        acquire_create_lock(&project_dir).unwrap();
        release_create_lock(&project_dir);
        assert_eq!(fs::read_to_string(&lock_path).unwrap(), "legacy token");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn a_release_keeps_the_lock_file_for_the_next_creator() {
        // The file must keep its identity across claims, or a paused acquirer
        // could lock an old file while another creator locks a new one.
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_create_lock_stable_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        let project_dir = temp_dir.join("Stable.grimoire");
        fs::create_dir_all(&project_dir).unwrap();

        acquire_create_lock(&project_dir).unwrap();
        release_create_lock(&project_dir);
        assert!(is_regular_file(&project_dir.join(CREATE_LOCK_FILE)));

        acquire_create_lock(&project_dir).unwrap();
        release_create_lock(&project_dir);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn a_released_lock_can_be_taken_again_at_once() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_create_lock_reuse_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        let project_dir = temp_dir.join("Retry.grimoire");
        fs::create_dir_all(&project_dir).unwrap();

        acquire_create_lock(&project_dir).unwrap();
        release_create_lock(&project_dir);
        // No stale timeout to wait out: the file is unlocked, so it is free.
        acquire_create_lock(&project_dir).unwrap();
        release_create_lock(&project_dir);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn project_create_resumes_in_an_empty_folder_left_by_an_interrupted_run() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_create_resume_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        fs::create_dir_all(temp_dir.join("Retry.grimoire")).unwrap();

        let request = ProjectCreateRequest {
            name: "Retry".to_string(),
            parent_dir: Some(temp_dir.to_string_lossy().to_string()),
        };
        create_project(request, None).unwrap();
        assert!(temp_dir
            .join("Retry.grimoire")
            .join("metadata.json")
            .is_file());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn project_create_refuses_a_reserved_demo_folder() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_create_demo_reserved_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        let project_dir = temp_dir.join("Grimoire Demo.grimoire");
        fs::create_dir_all(&project_dir).unwrap();
        fs::write(project_dir.join(DEMO_MARKER_FILE), "demo").unwrap();
        fs::write(project_dir.join(CREATE_LOCK_FILE), "interrupted").unwrap();

        let request = ProjectCreateRequest {
            name: "Grimoire Demo".to_string(),
            parent_dir: Some(temp_dir.to_string_lossy().to_string()),
        };
        let err = create_project(request, None).unwrap_err();
        assert!(err.contains("reserved for the Grimoire Demo"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn project_create_rejects_parent_dir_path_traversal() {
        let req = ProjectCreateRequest {
            name: "Test Project".to_string(),
            parent_dir: Some("../../etc".to_string()),
        };
        let err = create_project(req, None).unwrap_err();
        assert!(err.contains("path traversal"));
    }

    fn demo_test_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "grimoire_demo_{label}_test_{}.grimoire",
            crate::helpers::timestamp_nanos()
        ))
    }

    fn demo_staging_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "{DEMO_STAGING_PREFIX}{label}_{}",
            crate::helpers::timestamp_nanos()
        ))
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn demo_rename_refuses_an_empty_folder_in_one_step() {
        let project_dir = demo_test_dir("rename_no_replace");
        fs::create_dir_all(&project_dir).unwrap();
        let staging_dir = demo_staging_dir("rename_no_replace");
        fs::create_dir_all(&staging_dir).unwrap();

        let error = rename_no_replace(&staging_dir, &project_dir).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
        assert!(folder_is_empty(&project_dir));
        assert!(staging_dir.is_dir());

        // With the path free, the same call moves the folder.
        fs::remove_dir(&project_dir).unwrap();
        assert!(rename_no_replace(&staging_dir, &project_dir)
            .unwrap()
            .is_some());
        assert!(project_dir.is_dir());
        assert!(!staging_dir.exists());

        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn demo_publish_moves_a_fresh_staging_folder() {
        let project_dir = demo_test_dir("publish_fresh");
        let staging_dir = demo_staging_dir("publish_fresh");
        fs::create_dir_all(&staging_dir).unwrap();
        fs::write(staging_dir.join(DEMO_MARKER_FILE), "demo").unwrap();

        let outcome = publish_demo_dir(&staging_dir, &project_dir).unwrap();
        assert!(matches!(outcome, DemoPublish::Published));
        assert!(project_dir.join(DEMO_MARKER_FILE).is_file());
        assert!(!staging_dir.exists());

        let _ = fs::remove_dir_all(&project_dir);
        let _ = fs::remove_dir_all(&staging_dir);
    }

    #[test]
    fn demo_publish_keeps_a_populated_folder() {
        let project_dir = demo_test_dir("publish_populated");
        let staging_dir = demo_staging_dir("publish_populated");
        fs::create_dir_all(&staging_dir).unwrap();
        fs::write(staging_dir.join(DEMO_MARKER_FILE), "demo").unwrap();
        fs::create_dir_all(&project_dir).unwrap();
        fs::write(project_dir.join("notes.txt"), "user notes").unwrap();

        let outcome = publish_demo_dir(&staging_dir, &project_dir).unwrap();
        assert!(matches!(outcome, DemoPublish::Occupied));
        assert!(project_dir.join("notes.txt").is_file());
        assert!(!project_dir.join(DEMO_MARKER_FILE).exists());

        let _ = fs::remove_dir_all(&project_dir);
        let _ = fs::remove_dir_all(&staging_dir);
    }

    #[test]
    fn demo_publish_keeps_an_empty_folder() {
        // Unix rename replaces an empty directory, so the publish must use a
        // move that refuses a folder that is already there (#109).
        let project_dir = demo_test_dir("publish_empty");
        let staging_dir = demo_staging_dir("publish_empty");
        fs::create_dir_all(&staging_dir).unwrap();
        fs::write(staging_dir.join(DEMO_MARKER_FILE), "demo").unwrap();
        fs::create_dir_all(&project_dir).unwrap();

        let outcome = publish_demo_dir(&staging_dir, &project_dir).unwrap();
        assert!(matches!(outcome, DemoPublish::Occupied));
        assert!(folder_is_empty(&project_dir));
        assert!(!project_dir.join(DEMO_MARKER_FILE).exists());

        let _ = fs::remove_dir_all(&project_dir);
        let _ = fs::remove_dir_all(&staging_dir);
    }

    #[test]
    fn demo_create_leaves_an_existing_project_alone() {
        let project_dir = demo_test_dir("existing_project");
        fs::create_dir_all(&project_dir).unwrap();
        let metadata = ProjectMetadata {
            name: DEMO_PROJECT_NAME.to_string(),
            app_version: "1.0.0".to_string(),
            schema_version: 1,
            project_path: project_dir.to_string_lossy().to_string(),
            database_path: project_dir
                .join("grimoire.sqlite")
                .to_string_lossy()
                .to_string(),
            created_at: "1".to_string(),
            updated_at: "1".to_string(),
        };
        super::super::write_metadata(&metadata).unwrap();

        let err = create_demo_atomically(&project_dir).unwrap_err();
        assert!(err.contains("not the Grimoire Demo"));
        assert!(project_dir.join("metadata.json").is_file());
        assert!(!project_dir.join(DEMO_MARKER_FILE).exists());

        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn demo_open_creates_a_missing_app_data_folder() {
        // A fresh install has no app data folder yet. The first Load Demo must
        // create the whole path, spaces and all, instead of failing (#157).
        let base = std::env::temp_dir().join(format!(
            "grimoire_demo_fresh_install_{}",
            crate::helpers::timestamp_nanos()
        ));
        let app_data = base
            .join("Library")
            .join("Application Support")
            .join("com.witchdaddylabs.grimoire");
        let project_dir = demo_project_dir_in(app_data);
        assert!(!project_dir.exists());

        let demo = open_or_create_demo(&project_dir).unwrap();

        assert_eq!(demo.name, DEMO_PROJECT_NAME);
        assert_eq!(PathBuf::from(&demo.project_path), project_dir);
        assert!(project_dir.join(DEMO_MARKER_FILE).is_file());
        let connection = rusqlite::Connection::open(project_dir.join("grimoire.sqlite")).unwrap();
        let items: i64 = connection
            .query_row("SELECT COUNT(*) FROM items", [], |row| row.get(0))
            .unwrap();
        assert!(items > 0, "a fresh demo is seeded");
        drop(connection);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn demo_open_creates_its_folder_and_reopens_it() {
        let project_dir = demo_test_dir("reopen");

        let first = open_or_create_demo(&project_dir).unwrap();
        assert_eq!(first.name, DEMO_PROJECT_NAME);
        assert_eq!(PathBuf::from(&first.project_path), project_dir);
        assert!(project_dir.join(DEMO_MARKER_FILE).is_file());

        // The saved paths are relative, so neither the staging folder nor the
        // final one is stored.
        let connection = rusqlite::Connection::open(project_dir.join("grimoire.sqlite")).unwrap();
        let stored_path: String = connection
            .query_row(
                "SELECT value FROM project_metadata WHERE key = 'project_path'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let stored_db: String = connection
            .query_row(
                "SELECT value FROM project_metadata WHERE key = 'database_path'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored_path, ".");
        assert_eq!(stored_db, "grimoire.sqlite");
        drop(connection);

        let second = open_or_create_demo(&project_dir).unwrap();
        assert_eq!(second.project_path, first.project_path);

        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn demo_open_rebuilds_a_damaged_demo() {
        // A demo whose database no longer opens must not block Load Demo
        // forever. The marker proves the folder is ours, so it is rebuilt.
        let project_dir = demo_test_dir("damaged");
        open_or_create_demo(&project_dir).unwrap();
        let _ = fs::remove_file(project_dir.join("grimoire.sqlite-wal"));
        let _ = fs::remove_file(project_dir.join("grimoire.sqlite-shm"));
        fs::write(project_dir.join("grimoire.sqlite"), b"not a database").unwrap();

        let rebuilt = open_or_create_demo(&project_dir).unwrap();

        assert_eq!(rebuilt.name, DEMO_PROJECT_NAME);
        let connection = rusqlite::Connection::open(project_dir.join("grimoire.sqlite")).unwrap();
        let items: i64 = connection
            .query_row("SELECT COUNT(*) FROM items", [], |row| row.get(0))
            .unwrap();
        assert!(items > 0, "the rebuilt demo is seeded");
        drop(connection);

        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn demo_open_refuses_an_empty_unmarked_folder() {
        let project_dir = demo_test_dir("empty");
        fs::create_dir_all(&project_dir).unwrap();

        let err = open_or_create_demo(&project_dir).unwrap_err();
        assert!(err.contains("not the Grimoire Demo"));
        assert!(!project_dir.join(DEMO_MARKER_FILE).exists());

        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn demo_open_reports_a_live_publish_as_busy() {
        let project_dir = demo_test_dir("lock_live");
        fs::create_dir_all(&project_dir).unwrap();
        acquire_create_lock(&project_dir).unwrap();

        let err = open_or_create_demo(&project_dir).unwrap_err();
        assert!(err.contains("already in progress"));
        assert!(!project_dir.join(DEMO_MARKER_FILE).exists());

        release_create_lock(&project_dir);
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn demo_open_recovers_an_unmarked_folder_with_a_leftover_lock() {
        // A create that died before the marker leaves only its stale lock.
        // The folder holds no user data, so it is rebuilt instead of leaving
        // Load Demo broken on every later attempt.
        let project_dir = demo_test_dir("lock_leftover");
        fs::create_dir_all(&project_dir).unwrap();
        fs::write(project_dir.join(CREATE_LOCK_FILE), "other").unwrap();

        let demo = open_or_create_demo(&project_dir).unwrap();

        assert_eq!(demo.name, DEMO_PROJECT_NAME);
        assert!(project_dir.join(DEMO_MARKER_FILE).is_file());

        let _ = fs::remove_dir_all(&project_dir);
    }

    #[cfg(unix)]
    #[test]
    fn demo_open_refuses_a_symlinked_demo_folder() {
        let real_dir = demo_test_dir("symlink_real");
        open_or_create_demo(&real_dir).unwrap();
        let link_dir = demo_test_dir("symlink_link");
        std::os::unix::fs::symlink(&real_dir, &link_dir).unwrap();

        let err = open_or_create_demo(&link_dir).unwrap_err();
        assert!(err.contains("not the Grimoire Demo"));
        assert!(real_dir.join(DEMO_MARKER_FILE).is_file());

        let _ = fs::remove_file(&link_dir);
        let _ = fs::remove_dir_all(&real_dir);
    }

    #[test]
    fn demo_open_refuses_an_unmarked_folder_with_project_metadata() {
        let project_dir = demo_test_dir("unmarked");
        fs::create_dir_all(&project_dir).unwrap();
        let metadata = ProjectMetadata {
            name: DEMO_PROJECT_NAME.to_string(),
            app_version: "1.0.0".to_string(),
            schema_version: 1,
            project_path: project_dir.to_string_lossy().to_string(),
            database_path: project_dir
                .join("grimoire.sqlite")
                .to_string_lossy()
                .to_string(),
            created_at: "1".to_string(),
            updated_at: "1".to_string(),
        };
        super::super::write_metadata(&metadata).unwrap();

        let err = open_or_create_demo(&project_dir).unwrap_err();
        assert!(err.contains("not the Grimoire Demo"));
        assert!(!project_dir.join(DEMO_MARKER_FILE).exists());

        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn demo_open_refuses_a_populated_unmarked_folder() {
        let project_dir = demo_test_dir("foreign");
        fs::create_dir_all(&project_dir).unwrap();
        fs::write(project_dir.join("notes.txt"), "user notes").unwrap();
        // Even a stale lock does not make user files a crashed demo create.
        fs::write(project_dir.join(CREATE_LOCK_FILE), "other").unwrap();

        let err = open_or_create_demo(&project_dir).unwrap_err();
        assert!(err.contains("not the Grimoire Demo"));
        assert!(project_dir.join("notes.txt").is_file());
        assert!(!project_dir.join(DEMO_MARKER_FILE).exists());

        let _ = fs::remove_dir_all(&project_dir);
    }
}
