use super::*;
use std::io::Write;

const CREATE_LOCK_FILE: &str = ".creating.lock";
const CREATE_LOCK_STALE_SECS: u64 = 60;
const DEMO_MARKER_FILE: &str = ".grimoire-demo";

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
            // Resume only a folder a Grimoire attempt left behind: a demo marker,
            // a live claim, or an empty folder. Anything else is not ours.
            let resumable_entry = project_dir.join(DEMO_MARKER_FILE).is_file()
                || project_dir.join(CREATE_LOCK_FILE).is_file()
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
    let seed_demo_data = request.seed_demo_data.unwrap_or(false);
    let outcome = write_demo_marker(&project_dir, seed_demo_data)
        .and_then(|()| super::load_or_create_metadata(&project_dir, &request.name))
        .and_then(|metadata| super::initialise_database(&metadata, seed_demo_data));
    release_create_lock(&project_dir, &lock_token);
    outcome
}

/// Mark a folder as created by Load Demo. The marker is written before the
/// metadata, so recovery can tell a demo from a user project with the same name.
/// An ordinary create drops a stale marker so the folder is not later read as a demo.
fn write_demo_marker(project_dir: &std::path::Path, seed_demo_data: bool) -> CommandResult<()> {
    let marker = project_dir.join(DEMO_MARKER_FILE);
    if !seed_demo_data {
        if fs::symlink_metadata(&marker).is_ok() {
            let _ = fs::remove_file(&marker);
        }
        return Ok(());
    }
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
            let metadata = fs::symlink_metadata(&marker).map_err(|error| {
                format!(
                    "Could not mark project folder at {}: {error}",
                    project_dir.display()
                )
            })?;
            if !metadata.file_type().is_file() {
                return Err(format!(
                    "Could not mark project folder at {}: the demo marker is not a regular file.",
                    project_dir.display()
                ));
            }
            Ok(())
        }
        Err(error) => Err(format!(
            "Could not mark project folder at {}: {error}",
            project_dir.display()
        )),
    }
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
                return Err(format!(
                    "Project creation is already in progress at {}. Try again in a moment.",
                    project_dir.display()
                ));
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

#[tauri::command]
pub fn project_demo_open() -> CommandResult<ProjectMetadata> {
    let project_dir = super::default_projects_dir()?
        .join(super::project_folder_name("Grimoire Demo"));
    let project_dir = super::validate_project_dir(project_dir)?;
    // Hold the claim for metadata work and seeding, so a concurrent Load Demo
    // cannot initialise the same database twice.
    let lock_token = acquire_create_lock(&project_dir)?;
    let outcome = load_demo_locked(&project_dir);
    release_create_lock(&project_dir, &lock_token);
    outcome
}

fn load_demo_locked(project_dir: &std::path::Path) -> CommandResult<ProjectMetadata> {
    let not_demo = || {
        format!(
            "{} is not the Grimoire Demo project.",
            project_dir.display()
        )
    };
    let metadata = if super::has_project_metadata(project_dir) {
        let metadata = super::read_metadata(project_dir)?;
        if metadata.name != "Grimoire Demo" {
            return Err(not_demo());
        }
        // A demo made before the marker existed is migrated, not reseeded blindly.
        write_demo_marker(project_dir, true)?;
        metadata
    } else {
        if !project_dir.join(DEMO_MARKER_FILE).is_file() {
            return Err(not_demo());
        }
        super::load_or_create_metadata(project_dir, "Grimoire Demo")?
    };
    if metadata.name != "Grimoire Demo" {
        return Err(not_demo());
    }
    super::initialise_database(&metadata, true)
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
            seed_demo_data: None,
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
            seed_demo_data: None,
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
            seed_demo_data: None,
        };
        project_create(request).unwrap();
        assert!(temp_dir.join("Retry.grimoire").join("metadata.json").is_file());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn project_create_rejects_parent_dir_path_traversal() {
        let req = ProjectCreateRequest {
            name: "Test Project".to_string(),
            parent_dir: Some("../../etc".to_string()),
            seed_demo_data: None,
        };
        let err = project_create(req).unwrap_err();
        assert!(err.contains("path traversal"));
    }
}
