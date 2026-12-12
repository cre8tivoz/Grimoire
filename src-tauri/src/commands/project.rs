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
    if project_dir.exists() {
        return Err(format!(
            "A project already exists at {}. Open it instead.",
            project_dir.display()
        ));
    }
    fs::create_dir_all(&project_dir).map_err(|error| {
        format!(
            "Could not create project folder at {}: {error}",
            project_dir.display()
        )
    })?;

    let metadata = super::load_or_create_metadata(&project_dir, &request.name)?;
    let metadata = super::initialise_database(&metadata, request.seed_demo_data.unwrap_or(false))?;
    Ok(metadata)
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
