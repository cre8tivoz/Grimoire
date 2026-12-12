use super::*;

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

    super::load_or_create_metadata(&project_dir, &request.name).and_then(|metadata| {
        super::initialise_database(&metadata, request.seed_demo_data.unwrap_or(false))
    })
}

fn existing_project_error(project_dir: &std::path::Path) -> String {
    format!(
        "A project already exists at {}. Open it instead.",
        project_dir.display()
    )
}

#[tauri::command]
pub fn project_demo_open() -> CommandResult<ProjectMetadata> {
    let project_dir = super::default_projects_dir()?
        .join(super::project_folder_name("Grimoire Demo"));
    let project_dir = super::validate_project_dir(project_dir)?;
    // Read a completed demo, or finish one that a live or interrupted create
    // request has not written metadata for yet. No directory is ever removed.
    let metadata = super::load_or_create_metadata(&project_dir, "Grimoire Demo")?;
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
