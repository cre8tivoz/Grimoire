pub mod ai;
pub mod backup;
pub mod db_init;
pub mod export;
pub mod ollama;
pub mod project;
pub mod schema;
pub mod search;
pub mod storyplan;
pub mod updates;
pub mod vault;
pub mod wards;

use crate::errors::CommandResult;
use crate::helpers::timestamp;
use crate::models::*;
use rusqlite::{params, Connection};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

pub(crate) const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const DATABASE_FILE: &str = "grimoire.sqlite";
const METADATA_FILE: &str = "metadata.json";
/// A write waits this long for another connection to release the lock. A
/// second window, a backup or a slow network share must not fail at once with
/// "database is locked" (#140).
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

// ── App ──

/// Exit the app after the webview has written its last edit.
///
/// The page calls this instead of destroying the window, so the webview holds
/// no window-destroy permission (#120).
#[tauri::command]
pub fn app_exit(app: tauri::AppHandle) {
    app.exit(0);
}

// ── Project / Database helpers ──

/// The default project folder, inside the Documents folder the operating system
/// reports. That folder can be moved by the user (OneDrive, another drive), so
/// it is never built from the home folder.
pub fn default_projects_dir(documents: Option<PathBuf>) -> CommandResult<PathBuf> {
    documents
        .map(|dir| dir.join("Grimoire Projects"))
        .ok_or_else(|| {
            "Could not find your Documents folder. Use Choose location to pick a folder."
                .to_string()
        })
}

pub fn project_folder_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|character| {
            character.is_ascii_alphanumeric()
                || *character == ' '
                || *character == '-'
                || *character == '_'
        })
        .collect();

    let trimmed = cleaned.trim();
    let base = if trimmed.is_empty() {
        "Untitled Grimoire"
    } else {
        trimmed
    };

    format!("{base}.grimoire")
}

pub fn validate_project_dir(project_dir: PathBuf) -> CommandResult<PathBuf> {
    if project_dir
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("Project directory path cannot contain path traversal ('..').".to_string());
    }

    if project_dir.extension().and_then(|value| value.to_str()) != Some("grimoire") {
        return Err("Expected a .grimoire project folder".to_string());
    }

    if !project_dir.is_dir() {
        return Err(format!(
            "Project folder does not exist: {}",
            project_dir.display()
        ));
    }

    Ok(project_dir)
}

pub fn has_project_metadata(project_dir: &Path) -> bool {
    project_dir.join(METADATA_FILE).is_file()
}

/// Settings every project connection needs.
///
/// `busy_timeout` makes a write wait for a lock instead of failing at once.
/// SQLite keeps foreign keys off per connection, so turn them on here too.
pub fn configure_project_connection(connection: &Connection) -> CommandResult<()> {
    connection
        .busy_timeout(BUSY_TIMEOUT)
        .map_err(|error| format!("Could not set the SQLite busy timeout: {error}"))?;
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|error| format!("Could not enable SQLite foreign keys: {error}"))?;
    Ok(())
}

pub fn load_or_create_metadata(project_dir: &Path, name: &str) -> CommandResult<ProjectMetadata> {
    let metadata_path = project_dir.join(METADATA_FILE);
    if metadata_path.exists() {
        return read_metadata(project_dir);
    }

    let now = timestamp();
    let metadata = ProjectMetadata {
        name: name.trim().to_string(),
        app_version: APP_VERSION.to_string(),
        schema_version: self::schema::SCHEMA_VERSION,
        project_path: project_dir.to_string_lossy().to_string(),
        database_path: project_dir
            .join(DATABASE_FILE)
            .to_string_lossy()
            .to_string(),
        created_at: now.clone(),
        updated_at: now,
    };

    write_metadata(&metadata)?;
    Ok(metadata)
}

pub fn is_safe_project_db_path(project_dir: &Path, db_path_str: &str) -> bool {
    let db_path = Path::new(db_path_str);
    if db_path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return false;
    }
    let full_path = if db_path.is_relative() {
        project_dir.join(db_path)
    } else {
        db_path.to_path_buf()
    };
    if let Ok(canonical_proj) = project_dir.canonicalize() {
        if let Ok(canonical_full) = full_path.canonicalize() {
            return canonical_full.starts_with(&canonical_proj);
        } else if let Some(parent) = full_path.parent() {
            if let Ok(canonical_parent) = parent.canonicalize() {
                return canonical_parent.starts_with(&canonical_proj);
            }
        }
    }
    full_path.starts_with(project_dir)
}

pub fn read_metadata(project_dir: &Path) -> CommandResult<ProjectMetadata> {
    let metadata_path = project_dir.join(METADATA_FILE);
    let raw = fs::read_to_string(&metadata_path).map_err(|error| {
        format!(
            "Could not read project metadata at {}: {error}",
            metadata_path.display()
        )
    })?;
    let mut metadata: ProjectMetadata = serde_json::from_str(&raw)
        .map_err(|error| format!("Could not parse project metadata: {error}"))?;

    // Security check: database_path must reside inside project_dir
    let expected_db_path = project_dir
        .join(DATABASE_FILE)
        .to_string_lossy()
        .to_string();
    if !is_safe_project_db_path(project_dir, &metadata.database_path) {
        metadata.database_path = expected_db_path;
    }
    // Saved paths are relative to the project folder. The app uses full ones.
    if Path::new(&metadata.database_path).is_relative() && metadata.database_path != ":memory:" {
        metadata.database_path = project_dir
            .join(&metadata.database_path)
            .to_string_lossy()
            .to_string();
    }
    metadata.project_path = project_dir.to_string_lossy().to_string();

    Ok(metadata)
}

/// The copy of the metadata that is saved inside the project. A full path holds
/// the writer's account name and is wrong once the folder moves, so the saved
/// paths are relative to the project folder.
pub fn portable_metadata(metadata: &ProjectMetadata) -> ProjectMetadata {
    let mut portable = metadata.clone();
    let project = Path::new(&metadata.project_path);
    let database = Path::new(&metadata.database_path);
    if let Ok(relative) = database.strip_prefix(project) {
        portable.database_path = relative.to_string_lossy().to_string();
    } else if let (Ok(project), Ok(database)) = (project.canonicalize(), database.canonicalize()) {
        // The same folder can be spelled two ways, such as with other capitals.
        if let Ok(relative) = database.strip_prefix(project) {
            portable.database_path = relative.to_string_lossy().to_string();
        }
    }
    portable.project_path = ".".to_string();
    portable
}

pub fn write_metadata(metadata: &ProjectMetadata) -> CommandResult<()> {
    write_metadata_at(Path::new(&metadata.project_path), metadata)
}

/// Beta.1 and older saved full paths in metadata.json. Replace them when the
/// project opens, so sharing its folder does not reveal the writer's own folders.
fn remove_saved_full_paths(metadata: &ProjectMetadata) {
    let metadata_path = Path::new(&metadata.project_path).join(METADATA_FILE);
    let has_full_path = fs::read_to_string(metadata_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<ProjectMetadata>(&raw).ok())
        .is_some_and(|saved| {
            saved.project_path != "." || Path::new(&saved.database_path).is_absolute()
        });
    if has_full_path {
        // A file held by a sync tool must not stop the project from opening.
        // The next open tries again.
        let _ = write_metadata(metadata);
    }
}

/// Write metadata into `project_dir`, even when `metadata.project_path` names
/// the final folder before a staged publish renames it into place.
pub fn write_metadata_at(project_dir: &Path, metadata: &ProjectMetadata) -> CommandResult<()> {
    let metadata_path = project_dir.join(METADATA_FILE);
    let raw = serde_json::to_string_pretty(&portable_metadata(metadata))
        .map_err(|error| format!("Could not serialize project metadata: {error}"))?;
    // Write beside the target and rename it into place, so a reader never sees
    // a truncated metadata file.
    let temp_path = project_dir.join(format!(
        "{METADATA_FILE}.tmp-{}",
        crate::helpers::timestamp_nanos()
    ));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp_path)
        .map_err(|error| format!("Could not write project metadata: {error}"))?;
    if let Err(error) = file.write_all(raw.as_bytes()) {
        drop(file);
        let _ = fs::remove_file(&temp_path);
        return Err(format!("Could not write project metadata: {error}"));
    }
    drop(file);
    fs::rename(&temp_path, &metadata_path).map_err(|error| {
        let _ = fs::remove_file(&temp_path);
        format!("Could not write project metadata: {error}")
    })
}

pub fn initialise_database(
    metadata: &ProjectMetadata,
    seed_demo: bool,
) -> CommandResult<ProjectMetadata> {
    let proj_dir = PathBuf::from(&metadata.project_path);
    // Migrations, the safety copy and the metadata write all change the
    // project. Take the shared side of the project gate for the whole call, so
    // a restore cannot start in the middle of it (#146).
    let _gate = crate::project_gate::shared(&proj_dir)?;
    if metadata.database_path != ":memory:"
        && !is_safe_project_db_path(&proj_dir, &metadata.database_path)
    {
        return Err("Project database path traversal detected.".to_string());
    }

    // A schema upgrade changes the writer's database. Keep the version that
    // still opens before the first migration runs (#136). A failed backup
    // stops the upgrade: opening a project without a way back is worse.
    let database_path = if Path::new(&metadata.database_path).is_relative() {
        proj_dir.join(&metadata.database_path)
    } else {
        PathBuf::from(&metadata.database_path)
    };
    // A restore can be interrupted after the live file is moved aside. Adopt a
    // prepared file before SQLite creates a new, empty database in its place.
    if metadata.database_path != ":memory:" {
        self::backup::finish_interrupted_restore(&proj_dir, &database_path)?;
    }

    let mut connection = Connection::open(&metadata.database_path)
        .map_err(|error| format!("Could not open SQLite database: {error}"))?;
    configure_project_connection(&connection)?;

    let has_database = metadata.database_path != ":memory:"
        && database_path.is_file()
        && fs::metadata(&database_path)
            .map(|file| file.len() >= 1)
            .unwrap_or(false);
    if has_database {
        let version = self::backup::database_schema_version(&connection)?;
        if version < self::schema::SCHEMA_VERSION {
            self::backup::create_backup_from_connection(&connection, &proj_dir, "migration")?;
        }
    }

    self::schema::run_migrations(&mut connection)?;

    // Projects written by older builds can carry a stale schema version in
    // metadata.json (Codex catch, 2026-08). Migrations have just run, so bump
    // the metadata to match reality before it is persisted or returned.
    let mut metadata = metadata.clone();
    if metadata.schema_version < self::schema::SCHEMA_VERSION {
        metadata.schema_version = self::schema::SCHEMA_VERSION;
        metadata.updated_at = timestamp();
        write_metadata(&metadata)?;
    }
    remove_saved_full_paths(&metadata);

    self::schema::upsert_project_metadata(&connection, &metadata)?;
    crate::llm::seed_default_banned_words(&connection)?;

    if seed_demo {
        self::schema::seed_vault_demo_data(&connection)?;
    }

    Ok(metadata)
}

/// A project connection that holds the project gate while it is open.
///
/// Every command reads or writes through this handle, so no command can commit
/// between a restore's safety copy and the completed replacement (#146).
/// Deref gives each command the plain `Connection` it already uses.
pub struct ProjectDatabase {
    connection: Connection,
    _gate: crate::project_gate::SharedPermit,
}

impl std::ops::Deref for ProjectDatabase {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        &self.connection
    }
}

impl std::ops::DerefMut for ProjectDatabase {
    fn deref_mut(&mut self) -> &mut Connection {
        &mut self.connection
    }
}

pub fn open_project_database(project_path: &str) -> CommandResult<ProjectDatabase> {
    let project_dir = validate_project_dir(PathBuf::from(project_path))?;
    // A restore replaces the database file. Report it at once, so the user gets
    // a clear message instead of a long wait.
    if crate::project_gate::restore_in_progress(&project_dir) {
        return Err(crate::project_gate::BUSY_RESTORE.to_string());
    }
    // The permit lives as long as this handle, so a write cannot span a restore
    // window. A restore that is about to start holds the command until it
    // finishes, or reports that the project is busy.
    let gate = crate::project_gate::shared(&project_dir)?;
    let metadata = read_metadata(&project_dir)?;
    initialise_database(&metadata, false)?;
    let connection = Connection::open(&metadata.database_path)
        .map_err(|error| format!("Could not open SQLite database: {error}"))?;
    configure_project_connection(&connection)?;
    Ok(ProjectDatabase {
        connection,
        _gate: gate,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Issue #140: two connections to one project must not fail at once with
    /// "database is locked". The second write waits for the first to commit.
    #[test]
    fn second_writer_waits_for_the_project_lock() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_busy_timeout_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        fs::create_dir_all(&temp_dir).unwrap();
        let db_path = temp_dir.join("grimoire.sqlite");

        let first = Connection::open(&db_path).unwrap();
        configure_project_connection(&first).unwrap();
        first
            .execute_batch(
                "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);\
                 BEGIN IMMEDIATE;\
                 INSERT INTO notes (body) VALUES ('first');",
            )
            .unwrap();

        let writer_path = db_path.clone();
        // The writer says when its insert starts, so the wait is timed from
        // that point. A slow CI runner must not make this test flaky.
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let writer = std::thread::spawn(move || {
            let second = Connection::open(&writer_path).unwrap();
            configure_project_connection(&second).unwrap();
            ready_tx.send(()).unwrap();
            let started = std::time::Instant::now();
            let result = second.execute("INSERT INTO notes (body) VALUES ('second')", []);
            (result, started.elapsed())
        });

        // Hold the write lock long enough that an instant failure is visible.
        ready_rx.recv().unwrap();
        std::thread::sleep(Duration::from_millis(400));
        first.execute_batch("COMMIT;").unwrap();

        let (result, waited) = writer.join().unwrap();
        assert!(
            result.is_ok(),
            "the second writer must wait for the lock, not fail: {result:?}"
        );
        assert!(
            waited >= Duration::from_millis(250),
            "the second writer did not wait for the lock: {waited:?}"
        );

        let rows: i64 = first
            .query_row("SELECT COUNT(*) FROM notes", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows, 2);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn project_connection_settings_are_applied() {
        let connection = Connection::open_in_memory().unwrap();
        configure_project_connection(&connection).unwrap();

        let busy_timeout: i64 = connection
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .unwrap();
        assert_eq!(busy_timeout, 5_000);

        let foreign_keys: i64 = connection
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .unwrap();
        assert_eq!(foreign_keys, 1);
    }

    /// Regression test (Codex catch, 2026-08): a v2 project opened after the
    /// v3 migration must end up reporting schema version 3 in metadata.json,
    /// not the stale value it was written with.
    #[test]
    fn initialise_database_bumps_stale_metadata_version() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_schema_bump_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        fs::create_dir_all(&temp_dir).unwrap();

        let database_path = temp_dir.join("grimoire.sqlite");
        let metadata = ProjectMetadata {
            name: "Legacy Project".to_string(),
            app_version: "0.2.0".to_string(),
            schema_version: 2,
            project_path: temp_dir.to_string_lossy().to_string(),
            database_path: database_path.to_string_lossy().to_string(),
            created_at: "1".to_string(),
            updated_at: "1".to_string(),
        };
        write_metadata(&metadata).unwrap();

        let bumped = initialise_database(&metadata, false).unwrap();
        assert_eq!(bumped.schema_version, self::schema::SCHEMA_VERSION);

        let reloaded = read_metadata(&temp_dir).unwrap();
        assert_eq!(reloaded.schema_version, self::schema::SCHEMA_VERSION);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn opening_an_older_project_removes_its_saved_full_paths() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_old_paths_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        fs::create_dir_all(&temp_dir).unwrap();
        // Written the way beta.1 did, with the current schema version.
        let old = ProjectMetadata {
            name: "Beta One".to_string(),
            app_version: "0.4.0-beta.1".to_string(),
            schema_version: self::schema::SCHEMA_VERSION,
            project_path: temp_dir.to_string_lossy().to_string(),
            database_path: temp_dir.join(DATABASE_FILE).to_string_lossy().to_string(),
            created_at: "1".to_string(),
            updated_at: "1".to_string(),
        };
        let file = temp_dir.join(METADATA_FILE);
        fs::write(&file, serde_json::to_string(&old).unwrap()).unwrap();
        {
            let mut connection = Connection::open(&old.database_path).unwrap();
            self::schema::run_migrations(&mut connection).unwrap();
            for (key, value) in [
                ("project_path", &old.project_path),
                ("database_path", &old.database_path),
            ] {
                connection
                    .execute(
                        "INSERT INTO project_metadata (key, value, updated_at) VALUES (?1, ?2, '1')",
                        [key, value.as_str()],
                    )
                    .unwrap();
            }
        }
        let folder_name = temp_dir.file_name().unwrap().to_string_lossy().to_string();
        let database_has_path = || {
            fs::read(&old.database_path)
                .unwrap()
                .windows(folder_name.len())
                .any(|bytes| bytes == folder_name.as_bytes())
        };
        assert!(database_has_path());

        let opened = initialise_database(&read_metadata(&temp_dir).unwrap(), false).unwrap();
        // The app still works with full paths.
        assert_eq!(opened.project_path, old.project_path);

        let saved: ProjectMetadata =
            serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(saved.project_path, ".");
        assert_eq!(saved.database_path, DATABASE_FILE);
        // SQLite can leave replaced text in the file, and backups copy the file.
        assert!(
            !database_has_path(),
            "the old path is still in the database"
        );
        assert_eq!(
            (saved.created_at, saved.updated_at),
            (old.created_at, old.updated_at)
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[cfg(windows)]
    #[test]
    fn saved_paths_are_relative_when_the_folder_is_spelled_with_other_capitals() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_capitals_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        fs::create_dir_all(&temp_dir).unwrap();
        fs::write(temp_dir.join(DATABASE_FILE), "x").unwrap();
        let project_path = temp_dir.to_string_lossy().to_string();
        let portable = portable_metadata(&ProjectMetadata {
            name: "Capitals".to_string(),
            app_version: APP_VERSION.to_string(),
            schema_version: self::schema::SCHEMA_VERSION,
            database_path: format!("{}\\{DATABASE_FILE}", project_path.to_uppercase()),
            project_path,
            created_at: "1".to_string(),
            updated_at: "1".to_string(),
        });
        assert_eq!(portable.database_path, DATABASE_FILE);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn read_metadata_prevents_database_path_traversal() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_path_traversal_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        fs::create_dir_all(&temp_dir).unwrap();

        // 1. Absolute out-of-bounds path
        let metadata = ProjectMetadata {
            name: "Untrusted Project".to_string(),
            app_version: "1.0.0".to_string(),
            schema_version: self::schema::SCHEMA_VERSION,
            project_path: temp_dir.to_string_lossy().to_string(),
            database_path: "/etc/passwd".to_string(),
            created_at: "1".to_string(),
            updated_at: "1".to_string(),
        };
        write_metadata(&metadata).unwrap();

        let loaded = read_metadata(&temp_dir).unwrap();
        assert_ne!(loaded.database_path, "/etc/passwd");
        assert!(
            PathBuf::from(&loaded.database_path).starts_with(&temp_dir),
            "Database path must be re-anchored inside the project directory"
        );

        // 2. Relative path traversal with '..'
        let traversal_path = temp_dir
            .join("../../etc/passwd")
            .to_string_lossy()
            .to_string();
        let metadata2 = ProjectMetadata {
            database_path: traversal_path.clone(),
            ..metadata
        };
        write_metadata(&metadata2).unwrap();

        let loaded2 = read_metadata(&temp_dir).unwrap();
        assert_ne!(loaded2.database_path, traversal_path);
        assert!(
            PathBuf::from(&loaded2.database_path).starts_with(&temp_dir),
            "Relative path traversal must be caught and re-anchored"
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn is_safe_project_db_path_validates_correctly() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_safe_path_test_{}",
            crate::helpers::timestamp_nanos()
        ));
        fs::create_dir_all(&temp_dir).unwrap();

        // Safe relative filename
        assert!(is_safe_project_db_path(&temp_dir, "grimoire.sqlite"));
        // Safe relative path in subfolder
        assert!(is_safe_project_db_path(&temp_dir, "db/grimoire.sqlite"));
        // Safe absolute path inside temp_dir
        let valid_abs = temp_dir
            .join("grimoire.sqlite")
            .to_string_lossy()
            .to_string();
        assert!(is_safe_project_db_path(&temp_dir, &valid_abs));

        // Unsafe path with '..'
        assert!(!is_safe_project_db_path(&temp_dir, "../secret.sqlite"));
        // Unsafe out-of-bounds absolute path
        assert!(!is_safe_project_db_path(&temp_dir, "/etc/passwd"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn a_saved_project_holds_no_full_path_and_can_move() {
        let base = std::env::temp_dir().join(format!(
            "grimoire_portable_{}",
            crate::helpers::timestamp_nanos()
        ));
        let first = base.join("first.grimoire");
        fs::create_dir_all(&first).unwrap();
        let metadata = load_or_create_metadata(&first, "Portable").unwrap();
        initialise_database(&metadata, false).unwrap();

        let saved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(first.join(METADATA_FILE)).unwrap()).unwrap();
        assert_eq!(saved["projectPath"], ".");
        assert_eq!(saved["databasePath"], DATABASE_FILE);
        {
            let connection = Connection::open(first.join(DATABASE_FILE)).unwrap();
            let full_paths: i64 = connection
                .query_row(
                    "SELECT COUNT(*) FROM project_metadata WHERE value LIKE '%grimoire_portable_%'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(full_paths, 0);
        }

        let moved = base.join("moved.grimoire");
        fs::rename(&first, &moved).unwrap();
        let reopened = read_metadata(&moved).unwrap();
        assert_eq!(PathBuf::from(&reopened.project_path), moved);
        assert_eq!(
            PathBuf::from(&reopened.database_path),
            moved.join(DATABASE_FILE)
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn projects_dir_follows_a_moved_documents_folder() {
        let documents = PathBuf::from("moved").join("My Documents");
        assert_eq!(
            default_projects_dir(Some(documents.clone())).unwrap(),
            documents.join("Grimoire Projects")
        );
    }

    #[test]
    fn projects_dir_reports_a_missing_documents_folder() {
        let err = default_projects_dir(None).unwrap_err();
        assert!(err.contains("Choose location"));
    }

    #[test]
    fn validate_project_dir_rejects_path_traversal() {
        let path = PathBuf::from("../../some/folder.grimoire");
        let err = validate_project_dir(path).unwrap_err();
        assert!(err.contains("path traversal"));
    }
}
