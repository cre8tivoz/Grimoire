use super::*;
use std::io::Write;
use tauri::Manager;

const CREATE_LOCK_FILE: &str = ".creating.lock";
const CREATE_LOCK_STALE_SECS: u64 = 60;
const DEMO_MARKER_FILE: &str = ".grimoire-demo";
const DEMO_PROJECT_NAME: &str = "Grimoire Demo";
const DEMO_STAGING_PREFIX: &str = ".grimoire-demo-staging-";
const DEMO_FAILED_PREFIX: &str = ".grimoire-demo-failed-";

#[tauri::command]
pub fn app_ping() -> &'static str {
    "Grimoire desktop scaffold awake"
}

#[tauri::command]
pub fn project_create(request: ProjectCreateRequest) -> CommandResult<ProjectMetadata> {
    let parent_dir = match request.parent_dir {
        // Use the selected path exactly as chosen; trimming would change it on
        // filesystems where leading or trailing spaces are valid.
        Some(path) if !path.trim().is_empty() => {
            let p = PathBuf::from(path);
            if p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
                return Err("Parent directory path cannot contain path traversal ('..').".to_string());
            }
            p
        }
        _ => super::default_projects_dir()?,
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
            let resumable_entry = project_dir.join(CREATE_LOCK_FILE).is_file()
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

    let lock_token = acquire_create_lock(&project_dir)?;
    // A creator that finished between the check above and this claim owns the
    // folder; reject instead of returning its project as the new one.
    if super::has_project_metadata(&project_dir) {
        release_create_lock(&project_dir, &lock_token);
        return Err(existing_project_error(&project_dir));
    }
    if is_regular_file(&project_dir.join(DEMO_MARKER_FILE)) {
        release_create_lock(&project_dir, &lock_token);
        return Err(demo_reserved_error(&project_dir));
    }
    let outcome = super::load_or_create_metadata(&project_dir, &request.name)
        .and_then(|metadata| super::initialise_database(&metadata, false));
    release_create_lock(&project_dir, &lock_token);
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

fn create_lock_file(lock_path: &std::path::Path, token: &str) -> std::io::Result<()> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(lock_path)?;
    if let Err(error) = file.write_all(token.as_bytes()) {
        // The lock is ours because the exclusive create succeeded.
        let _ = fs::remove_file(lock_path);
        return Err(error);
    }
    Ok(())
}

fn folder_is_empty(project_dir: &std::path::Path) -> bool {
    fs::read_dir(project_dir)
        .map(|mut entries| entries.next().is_none())
        .unwrap_or(false)
}

fn lock_is_stale(lock_path: &std::path::Path) -> bool {
    fs::metadata(lock_path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|modified| modified.elapsed().ok())
        .is_some_and(|age| age.as_secs() > CREATE_LOCK_STALE_SECS)
}

/// Claim a project folder for this process. A live creator keeps its lock; an
/// interrupted one goes stale and can be taken over, so creation is retryable.
fn acquire_create_lock(project_dir: &std::path::Path) -> CommandResult<String> {
    let lock_path = project_dir.join(CREATE_LOCK_FILE);
    let token = format!("{}-{}", std::process::id(), crate::helpers::timestamp_nanos());
    match create_lock_file(&lock_path, &token) {
        Ok(()) => Ok(token),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            if !lock_is_stale(&lock_path) {
                return Err(creation_in_progress_error(project_dir));
            }
            let _ = fs::remove_file(&lock_path);
            create_lock_file(&lock_path, &token).map_err(|error| {
                format!(
                    "Could not start project creation at {}: {error}",
                    project_dir.display()
                )
            })?;
            Ok(token)
        }
        Err(error) => Err(format!(
            "Could not start project creation at {}: {error}",
            project_dir.display()
        )),
    }
}

fn release_create_lock(project_dir: &std::path::Path, token: &str) {
    let lock_path = project_dir.join(CREATE_LOCK_FILE);
    if fs::read_to_string(&lock_path)
        .map(|value| value == token)
        .unwrap_or(false)
    {
        let _ = fs::remove_file(&lock_path);
    }
}

/// Load Demo keeps its project in the app data folder, never in the projects
/// folder. A user project with the same name can never be adopted that way.
fn demo_project_dir(app: &tauri::AppHandle) -> CommandResult<PathBuf> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Could not resolve the app data folder for the demo: {error}"))?;
    Ok(base.join(super::project_folder_name(DEMO_PROJECT_NAME)))
}

#[tauri::command]
pub fn project_demo_open(app: tauri::AppHandle) -> CommandResult<ProjectMetadata> {
    let project_dir = demo_project_dir(&app)?;
    open_or_create_demo(&project_dir)
}

fn open_or_create_demo(project_dir: &std::path::Path) -> CommandResult<ProjectMetadata> {
    match fs::symlink_metadata(project_dir) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            Err(not_demo_error(project_dir))
        }
        Ok(_) if !is_regular_file(&project_dir.join(DEMO_MARKER_FILE))
            && project_dir.join(CREATE_LOCK_FILE).is_file()
            && !lock_is_stale(&project_dir.join(CREATE_LOCK_FILE)) =>
        {
            Err(creation_in_progress_error(project_dir))
        }
        Ok(_) => open_existing_demo(project_dir),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            create_demo_atomically(project_dir)
        }
        Err(error) => Err(format!(
            "Could not inspect the demo folder at {}: {error}",
            project_dir.display()
        )),
    }
}

/// Open a finished demo. The marker must exist before the path is validated or
/// a lock is written, so a foreign folder is never touched.
fn open_existing_demo(project_dir: &std::path::Path) -> CommandResult<ProjectMetadata> {
    if !is_regular_file(&project_dir.join(DEMO_MARKER_FILE)) {
        return Err(not_demo_error(project_dir));
    }
    let project_dir = super::validate_project_dir(project_dir.to_path_buf())?;
    // Hold the claim for metadata work and seeding, so two Load Demo clicks
    // cannot initialise the same database at the same time.
    let lock_token = acquire_create_lock(&project_dir)?;
    let outcome = (|| {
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
    })();
    release_create_lock(&project_dir, &lock_token);
    outcome
}

/// Build the demo in a staging folder, then publish it with an exclusive
/// create. The final path is never replaced, and an existing unmarked folder is
/// never reused.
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

    let outcome = build_staged_demo(&staging_dir)
        .and_then(|()| publish_staged_demo(&staging_dir, project_dir));
    // The staging folder is ours, on both the success and the failure path.
    let _ = fs::remove_dir_all(&staging_dir);
    outcome
}

fn folder_has_only_lock(project_dir: &std::path::Path) -> bool {
    fs::read_dir(project_dir)
        .map(|entries| {
            entries
                .flatten()
                .all(|entry| entry.file_name().to_str() == Some(CREATE_LOCK_FILE))
        })
        .unwrap_or(false)
}

fn build_staged_demo(staging_dir: &std::path::Path) -> CommandResult<()> {
    write_demo_marker(staging_dir)?;
    let metadata = super::load_or_create_metadata(staging_dir, DEMO_PROJECT_NAME)?;
    super::initialise_database(&metadata, true).map(|_| ())
}

/// Reserve the final folder with an exclusive create, then move the staged
/// files in under the creation lock. A reader sees either a marked, locked
/// folder (busy) or a complete demo. The final folder is never replaced.
fn publish_staged_demo(
    staging_dir: &std::path::Path,
    project_dir: &std::path::Path,
) -> CommandResult<ProjectMetadata> {
    match fs::create_dir(project_dir) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            // Another writer made the path first. Run the full ownership checks
            // instead of trusting this path, including the symlink check.
            return open_or_create_demo(project_dir);
        }
        Err(error) => {
            return Err(format!(
                "Could not create the demo folder at {}: {error}",
                project_dir.display()
            ));
        }
    }
    publish_reserved_folder(staging_dir, project_dir)
}

/// Fill a folder this call has just created. The claim is taken before any
/// write, and a folder another creator filled in the gap is left untouched.
fn publish_reserved_folder(
    staging_dir: &std::path::Path,
    project_dir: &std::path::Path,
) -> CommandResult<ProjectMetadata> {
    // If the claim is already held, another creator owns this folder. Leave it
    // alone; this call has nothing to clean up.
    let lock_token = acquire_create_lock(project_dir)?;
    // The folder was empty when we reserved it. If an ordinary creator finished
    // in the gap, it owns the folder: never mark or overwrite it.
    if super::has_project_metadata(project_dir) || !folder_has_only_lock(project_dir) {
        release_create_lock(project_dir, &lock_token);
        return Err(existing_project_error(project_dir));
    }
    let result = (|| {
            // Mark the reserved folder at once, so another Load Demo sees a
            // busy demo instead of an unmarked folder while the files move.
            write_demo_marker(project_dir)?;
            let entries = fs::read_dir(staging_dir).map_err(|error| {
                format!(
                    "Could not finish the demo folder at {}: {error}",
                    project_dir.display()
                )
            })?;
            for entry in entries {
                let entry = entry.map_err(|error| {
                    format!(
                        "Could not finish the demo folder at {}: {error}",
                        project_dir.display()
                    )
                })?;
                // The marker is already in place; keep the one we just wrote.
                if entry.file_name().to_str() == Some(DEMO_MARKER_FILE) {
                    continue;
                }
                fs::rename(entry.path(), project_dir.join(entry.file_name())).map_err(
                    |error| {
                        format!(
                            "Could not finish the demo folder at {}: {error}",
                            project_dir.display()
                        )
                    },
                )?;
            }
            // The staged metadata named the staging folder. Re-anchor it to the
            // final path and save it atomically.
            let metadata = super::read_metadata(project_dir)?;
            super::write_metadata(&metadata)?;
            super::initialise_database(&metadata, false)
    })();
    if result.is_err() {
        // This call created the folder and holds its claim, so it is ours to
        // remove. Move it off the demo path first, so no reader can acquire a
        // claim inside a folder that is about to disappear.
        if let Some(parent) = project_dir.parent() {
            let failed_dir = parent.join(format!(
                "{DEMO_FAILED_PREFIX}{}",
                crate::helpers::timestamp_nanos()
            ));
            if fs::rename(project_dir, &failed_dir).is_ok() {
                let _ = fs::remove_dir_all(&failed_dir);
            }
        }
    }
    release_create_lock(project_dir, &lock_token);
    result
}

#[tauri::command]
pub fn project_open(project_path: String) -> CommandResult<ProjectMetadata> {
    let project_dir = super::validate_project_dir(PathBuf::from(project_path))?;
    let metadata = super::read_metadata(&project_dir)?;
    let metadata = super::initialise_database(&metadata, false)?;
    Ok(metadata)
}

#[tauri::command]
pub fn project_get_metadata(project_path: String) -> CommandResult<ProjectMetadata> {
    let project_dir = super::validate_project_dir(PathBuf::from(project_path))?;
    super::read_metadata(&project_dir)
}

#[cfg(test)]
mod tests {
    use super::*;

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
        project_create(request()).unwrap();
        let err = project_create(request()).unwrap_err();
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
        fs::write(project_dir.join(CREATE_LOCK_FILE), "live").unwrap();

        let request = ProjectCreateRequest {
            name: "Busy".to_string(),
            parent_dir: Some(temp_dir.to_string_lossy().to_string()),
        };
        let err = project_create(request).unwrap_err();
        assert!(err.contains("already in progress"));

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
        project_create(request).unwrap();
        assert!(temp_dir.join("Retry.grimoire").join("metadata.json").is_file());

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
        let err = project_create(request).unwrap_err();
        assert!(err.contains("reserved for the Grimoire Demo"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn project_create_rejects_parent_dir_path_traversal() {
        let req = ProjectCreateRequest {
            name: "Test Project".to_string(),
            parent_dir: Some("../../etc".to_string()),
        };
        let err = project_create(req).unwrap_err();
        assert!(err.contains("path traversal"));
    }

    fn demo_test_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "grimoire_demo_{label}_test_{}.grimoire",
            crate::helpers::timestamp_nanos()
        ))
    }

    #[test]
    fn demo_publish_refuses_a_folder_that_became_a_project() {
        let parent = demo_test_dir("publish_race");
        let project_dir = parent.join("Grimoire Demo.grimoire");
        let staging_dir = parent.join("staging.grimoire");
        fs::create_dir_all(&project_dir).unwrap();
        fs::create_dir_all(&staging_dir).unwrap();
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

        let err = publish_reserved_folder(&staging_dir, &project_dir).unwrap_err();
        assert!(err.contains("already exists"));
        assert!(project_dir.join("metadata.json").is_file());
        assert!(!project_dir.join(DEMO_MARKER_FILE).exists());

        let _ = fs::remove_dir_all(&parent);
    }

    #[test]
    fn demo_open_creates_its_folder_and_reopens_it() {
        let project_dir = demo_test_dir("reopen");

        let first = open_or_create_demo(&project_dir).unwrap();
        assert_eq!(first.name, DEMO_PROJECT_NAME);
        assert_eq!(PathBuf::from(&first.project_path), project_dir);
        assert!(project_dir.join(DEMO_MARKER_FILE).is_file());

        let second = open_or_create_demo(&project_dir).unwrap();
        assert_eq!(second.project_path, first.project_path);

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
        fs::write(project_dir.join(CREATE_LOCK_FILE), "other").unwrap();

        let err = open_or_create_demo(&project_dir).unwrap_err();
        assert!(err.contains("already in progress"));
        assert!(!project_dir.join(DEMO_MARKER_FILE).exists());

        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn demo_open_refuses_a_stale_unmarked_lock_folder() {
        let project_dir = demo_test_dir("lock_stale");
        fs::create_dir_all(&project_dir).unwrap();
        let lock_path = project_dir.join(CREATE_LOCK_FILE);
        fs::write(&lock_path, "other").unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(CREATE_LOCK_STALE_SECS + 5);
        fs::File::options().write(true).open(&lock_path).unwrap().set_modified(old).unwrap();

        let err = open_or_create_demo(&project_dir).unwrap_err();
        assert!(err.contains("not the Grimoire Demo"));
        assert!(!project_dir.join(DEMO_MARKER_FILE).exists());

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

        let err = open_or_create_demo(&project_dir).unwrap_err();
        assert!(err.contains("not the Grimoire Demo"));
        assert!(project_dir.join("notes.txt").is_file());
        assert!(!project_dir.join(DEMO_MARKER_FILE).exists());

        let _ = fs::remove_dir_all(&project_dir);
    }
}
