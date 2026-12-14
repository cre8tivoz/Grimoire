use super::*;
use crate::helpers::{timestamp, timestamp_nanos};
use rusqlite::backup::Backup;
use rusqlite::OpenFlags;
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// Backups live inside the project folder, next to `grimoire.sqlite`.
pub const BACKUP_DIR: &str = "backups";
/// The newest backups are kept. Older files are removed after a new backup.
pub const MAX_BACKUPS: usize = 25;
/// At most one automatic backup per hour while the project is open.
const SESSION_INTERVAL_NANOS: u128 = 60 * 60 * 1_000_000_000;
/// Pages copied per step, with a short pause so a writer can keep working.
const BACKUP_PAGES_PER_STEP: i32 = 64;
const BACKUP_STEP_PAUSE: Duration = Duration::from_millis(5);

fn backups_dir(project_dir: &Path) -> PathBuf {
    project_dir.join(BACKUP_DIR)
}

/// The backups folder must be a real folder inside the project. A link could
/// send writes, reads or pruning outside the project, so refuse it.
fn validate_backups_dir(project_dir: &Path) -> CommandResult<PathBuf> {
    let dir = backups_dir(project_dir);
    if !dir.exists() {
        return Ok(dir);
    }
    let file_type = fs::symlink_metadata(&dir)
        .map_err(|error| format!("Could not read the backups folder: {error}"))?
        .file_type();
    if !file_type.is_dir() {
        return Err("The backups path is not a folder.".to_string());
    }
    let project_root = project_dir
        .canonicalize()
        .map_err(|error| format!("Could not resolve the project folder: {error}"))?;
    let real_dir = dir
        .canonicalize()
        .map_err(|error| format!("Could not resolve the backups folder: {error}"))?;
    if real_dir != project_root.join(BACKUP_DIR) {
        return Err(
            "The backups folder must be a real folder inside the project, not a link.".to_string(),
        );
    }
    Ok(dir)
}

fn normalize_kind(kind: &str) -> &str {
    match kind {
        "migration" | "session" | "manual" | "pre-restore" => kind,
        _ => "manual",
    }
}

/// Only files this module writes can be listed or restored. This blocks path
/// traversal (`..`, `/`, `\`) and any name that is not plain ASCII.
fn is_backup_file_name(name: &str) -> bool {
    name.starts_with("grimoire-")
        && name.ends_with(".sqlite")
        && name.len() <= 120
        && !name.contains("..")
        && name.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.')
        })
}

fn backup_kind(name: &str) -> &str {
    // `grimoire-<20 digit stamp>-<kind>.sqlite`. Split after the stamp, so a
    // kind that contains a hyphen (pre-restore) stays whole.
    name.strip_suffix(".sqlite")
        .and_then(|rest| rest.strip_prefix("grimoire-"))
        .and_then(|rest| rest.split_once('-'))
        .filter(|(stamp, kind)| {
            !kind.is_empty() && stamp.chars().all(|character| character.is_ascii_digit())
        })
        .map(|(_, kind)| kind)
        .unwrap_or("unknown")
}

fn backup_nanos(name: &str) -> u128 {
    name.strip_prefix("grimoire-")
        .and_then(|rest| rest.split('-').next())
        .and_then(|value| value.parse().ok())
        .unwrap_or(0)
}

fn modified_timestamp(metadata: &fs::Metadata) -> String {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs().to_string())
        .unwrap_or_else(timestamp)
}

/// The timestamp is in the file name, so a copied file keeps its backup time.
fn created_timestamp(name: &str, metadata: &fs::Metadata) -> String {
    let nanos = backup_nanos(name);
    if nanos > 0 {
        (nanos / 1_000_000_000).to_string()
    } else {
        modified_timestamp(metadata)
    }
}

fn backup_file_names(dir: &Path) -> CommandResult<Vec<String>> {
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut names = Vec::new();
    for entry in
        fs::read_dir(dir).map_err(|error| format!("Could not read the backups folder: {error}"))?
    {
        let entry = entry.map_err(|error| format!("Could not read a backup: {error}"))?;
        if !entry
            .file_type()
            .map(|file_type| file_type.is_file())
            .unwrap_or(false)
        {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if is_backup_file_name(&name) {
            names.push(name);
        }
    }
    Ok(names)
}

fn read_backups(dir: &Path) -> CommandResult<Vec<ProjectBackup>> {
    let mut backups = Vec::new();
    for name in backup_file_names(dir)? {
        let path = dir.join(&name);
        let metadata = fs::metadata(&path)
            .map_err(|error| format!("Could not read backup metadata: {error}"))?;
        backups.push(ProjectBackup {
            created_at: created_timestamp(&name, &metadata),
            size_bytes: metadata.len(),
            kind: backup_kind(&name).to_string(),
            file_name: name,
        });
    }
    // The timestamp prefix sorts newest first as plain text.
    backups.sort_by_key(|backup| std::cmp::Reverse(backup.file_name.clone()));
    Ok(backups)
}

fn prune_backups(dir: &Path, protected: Option<&str>) -> CommandResult<()> {
    let mut names = backup_file_names(dir)?;
    names.sort_by(|left, right| right.cmp(left));
    // The file a restore is reading from must survive its own safety copy.
    // Count it as one of the kept files, so the folder never grows past 25.
    let max_unprotected = if protected.is_some() {
        MAX_BACKUPS - 1
    } else {
        MAX_BACKUPS
    };
    let mut kept_unprotected = 0;
    for name in names {
        if Some(name.as_str()) == protected {
            continue;
        }
        kept_unprotected += 1;
        if kept_unprotected > max_unprotected {
            // A locked or removed file must not fail the backup that just ran.
            let _ = fs::remove_file(dir.join(name));
        }
    }
    Ok(())
}

fn backup_entry(path: &Path) -> CommandResult<ProjectBackup> {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Could not read the backup file name.")?
        .to_string();
    let metadata =
        fs::metadata(path).map_err(|error| format!("Could not read backup metadata: {error}"))?;
    Ok(ProjectBackup {
        created_at: created_timestamp(&file_name, &metadata),
        size_bytes: metadata.len(),
        kind: backup_kind(&file_name).to_string(),
        file_name,
    })
}

/// Highest schema version recorded in a database. A database without the
/// migrations table is version 0, which is what an old or unmanaged file is.
pub fn database_schema_version(connection: &Connection) -> CommandResult<i64> {
    let has_table: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("Could not read the database schema version: {error}"))?;
    if has_table == 0 {
        return Ok(0);
    }
    connection
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("Could not read the database schema version: {error}"))
}

/// A backup is usable only when SQLite can check it, it has Grimoire tables,
/// and it does not come from a newer app that this build cannot migrate.
fn verify_database_file(path: &Path) -> CommandResult<()> {
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| format!("Could not open the backup: {error}"))?;
    let integrity: String = connection
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(|error| format!("The backup is not a valid SQLite database: {error}"))?;
    if integrity != "ok" {
        return Err(format!(
            "The backup failed the SQLite integrity check: {integrity}"
        ));
    }
    let has_items: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'items'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("Could not inspect the backup: {error}"))?;
    if has_items == 0 {
        return Err("The selected file is not a Grimoire project database.".to_string());
    }
    let version = database_schema_version(&connection)?;
    if version > super::schema::SCHEMA_VERSION {
        return Err(
            "This backup was made by a newer version of Grimoire. Update Grimoire before you restore it."
                .to_string(),
        );
    }
    Ok(())
}

/// Copies a live database to a new backup file. The SQLite backup API reads
/// the source while it stays open, so this is safe during autosave.
pub fn create_backup_from_connection(
    source: &Connection,
    project_dir: &Path,
    kind: &str,
) -> CommandResult<ProjectBackup> {
    create_backup_from_connection_inner(source, project_dir, kind, None)
}

fn create_backup_from_connection_inner(
    source: &Connection,
    project_dir: &Path,
    kind: &str,
    protected: Option<&str>,
) -> CommandResult<ProjectBackup> {
    let kind = normalize_kind(kind);
    let dir = validate_backups_dir(project_dir)?;
    fs::create_dir_all(&dir)
        .map_err(|error| format!("Could not create the backups folder: {error}"))?;
    let dir = validate_backups_dir(project_dir)?;

    // The source must stay usable while the copy runs. The destination is a
    // temporary file: a crash leaves a `tmp-` file, not a half backup with a
    // trusted name.
    let temp_path = dir.join(format!("tmp-{:020}.sqlite", timestamp_nanos()));
    // A crashed backup can leave its temporary file behind. Never copy into it.
    let _ = fs::remove_file(&temp_path);
    let write = (|| -> CommandResult<()> {
        let mut destination = Connection::open(&temp_path)
            .map_err(|error| format!("Could not create the backup file: {error}"))?;
        super::configure_project_connection(&destination)?;
        {
            let backup = Backup::new(source, &mut destination)
                .map_err(|error| format!("Could not start the backup: {error}"))?;
            backup
                .run_to_completion(BACKUP_PAGES_PER_STEP, BACKUP_STEP_PAUSE, None)
                .map_err(|error| format!("Could not write the backup: {error}"))?;
        }
        Ok(())
    })();
    if let Err(error) = write {
        let _ = fs::remove_file(&temp_path);
        return Err(error);
    }
    if let Err(error) = verify_database_file(&temp_path) {
        let _ = fs::remove_file(&temp_path);
        return Err(error);
    }

    // A second backup in the same nanosecond must not replace the first one.
    let mut stamp = timestamp_nanos();
    let mut file_name = format!("grimoire-{stamp:020}-{kind}.sqlite");
    let mut final_path = dir.join(&file_name);
    let mut suffix = 0u128;
    while final_path.exists() {
        suffix += 1;
        stamp = stamp.saturating_add(suffix);
        file_name = format!("grimoire-{stamp:020}-{kind}.sqlite");
        final_path = dir.join(&file_name);
    }

    fs::rename(&temp_path, &final_path).map_err(|error| {
        let _ = fs::remove_file(&temp_path);
        format!("Could not save the backup: {error}")
    })?;
    let _ = prune_backups(&dir, protected);
    backup_entry(&final_path)
}

fn sqlite_is_busy(error: &rusqlite::Error) -> bool {
    match error {
        rusqlite::Error::SqliteFailure(inner, _) => {
            inner.code == rusqlite::ErrorCode::DatabaseBusy
                || inner.code == rusqlite::ErrorCode::DatabaseLocked
        }
        _ => false,
    }
}

fn database_is_readable(connection: &Connection) -> bool {
    // A missing or empty file has no schema, so there is nothing to copy.
    let has_items: i64 = match connection.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'items'",
        [],
        |row| row.get(0),
    ) {
        Ok(count) => count,
        // A locked database is busy, not damaged. Do not replace its file.
        Err(error) if sqlite_is_busy(&error) => return true,
        Err(_) => return false,
    };
    if has_items == 0 {
        return false;
    }
    match connection.query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0)) {
        Ok(result) => result == "ok",
        Err(error) => sqlite_is_busy(&error),
    }
}

fn database_file_is_readable(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    match Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY) {
        Ok(connection) => database_is_readable(&connection),
        Err(_) => false,
    }
}

fn restore_database_into(source_path: &Path, destination: &mut Connection) -> CommandResult<()> {
    let source = Connection::open_with_flags(source_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| format!("Could not open the backup: {error}"))?;
    let backup = Backup::new(&source, destination)
        .map_err(|error| format!("Could not start the restore: {error}"))?;
    backup
        .run_to_completion(BACKUP_PAGES_PER_STEP, BACKUP_STEP_PAUSE, None)
        .map_err(|error| format!("Could not restore the database: {error}"))?;
    Ok(())
}

const SQLITE_SIDECARS: [&str; 3] = ["-journal", "-wal", "-shm"];

fn sidecar_path(path: &Path, suffix: &str) -> Option<PathBuf> {
    let name = path.file_name()?.to_str()?;
    Some(path.with_file_name(format!("{name}{suffix}")))
}

/// Keep the damaged database and its journal/WAL together. A journal left at
/// the live path would replay into the database that replaces it.
fn move_sidecars(live_path: &Path, corrupt_path: &Path) -> CommandResult<Vec<(PathBuf, PathBuf)>> {
    let mut moved = Vec::new();
    for suffix in SQLITE_SIDECARS {
        let Some(source) = sidecar_path(live_path, suffix) else {
            continue;
        };
        if fs::symlink_metadata(&source).is_err() {
            continue;
        }
        let Some(destination) = sidecar_path(corrupt_path, suffix) else {
            continue;
        };
        if let Err(error) = fs::rename(&source, &destination) {
            for (from, to) in moved.iter().rev() {
                let _ = fs::rename(to, from);
            }
            return Err(format!(
                "Could not move the old SQLite recovery file: {error}"
            ));
        }
        moved.push((source, destination));
    }
    Ok(moved)
}

fn remove_sidecars(path: &Path) -> CommandResult<()> {
    for suffix in SQLITE_SIDECARS {
        let Some(sidecar) = sidecar_path(path, suffix) else {
            continue;
        };
        if fs::symlink_metadata(&sidecar).is_err() {
            continue;
        }
        fs::remove_file(&sidecar)
            .map_err(|error| format!("Could not remove an old SQLite recovery file: {error}"))?;
    }
    Ok(())
}

/// Build and upgrade a restored copy beside the live database. Nothing is
/// replaced until this step succeeds, so an old or broken schema cannot reach
/// the live file.
fn stage_restored_database(backup_path: &Path, project_dir: &Path) -> CommandResult<PathBuf> {
    let staged_path =
        project_dir.join(format!("grimoire.restore-{:020}.sqlite", timestamp_nanos()));
    let _ = fs::remove_file(&staged_path);
    let prepare = (|| -> CommandResult<()> {
        let mut destination = Connection::open(&staged_path)
            .map_err(|error| format!("Could not create the restored database: {error}"))?;
        super::configure_project_connection(&destination)?;
        restore_database_into(backup_path, &mut destination)?;
        drop(destination);
        verify_database_file(&staged_path)?;
        let mut staged = Connection::open(&staged_path)
            .map_err(|error| format!("Could not prepare the restored database: {error}"))?;
        super::configure_project_connection(&staged)?;
        super::schema::run_migrations(&mut staged)?;
        // Provider settings live in the database, but the API key lives in the
        // OS keychain. An old endpoint must not pair with the current key.
        staged
            .execute(
                "DELETE FROM settings WHERE key = 'ai.activeProvider' OR key LIKE 'ai.provider.%'",
                [],
            )
            .map_err(|error| format!("Could not reset the restored provider settings: {error}"))?;
        drop(staged);
        verify_database_file(&staged_path)?;
        remove_sidecars(&staged_path)
    })();
    if let Err(error) = prepare {
        let _ = fs::remove_file(&staged_path);
        return Err(error);
    }
    Ok(staged_path)
}

/// Install a prepared file when the live database cannot be a backup-API
/// destination. The damaged file is kept out of the backup list, so the app
/// never offers it as a restore point.
fn install_staged_database(
    staged_path: &Path,
    backups: &Path,
    live_path: &Path,
) -> CommandResult<()> {
    let had_live = live_path.exists();
    let mut moved_sidecars = Vec::new();
    let corrupt_path = backups.join(format!("corrupt-{:020}.sqlite", timestamp_nanos()));
    if had_live {
        moved_sidecars = move_sidecars(live_path, &corrupt_path)?;
        if let Err(error) = fs::rename(live_path, &corrupt_path) {
            for (from, to) in moved_sidecars.iter().rev() {
                let _ = fs::rename(to, from);
            }
            return Err(format!(
                "Could not move the damaged project database: {error}"
            ));
        }
    }
    if let Err(error) = fs::rename(staged_path, live_path) {
        if had_live {
            let _ = fs::rename(&corrupt_path, live_path);
            for (from, to) in moved_sidecars.iter().rev() {
                let _ = fs::rename(to, from);
            }
        }
        return Err(format!("Could not replace the project database: {error}"));
    }
    Ok(())
}

/// A restore writes this record before it touches the live database. It names
/// the prepared file and the backup the writer chose. A crash in the middle
/// leaves the record, and the next open adopts exactly that file.
const RESTORE_RECORD_FILE: &str = "grimoire.restore.json";
const RESTORE_RECORD_VERSION: u32 = 1;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestoreRecord {
    restore_format_version: u32,
    staged_file: String,
    backup_file: String,
    created_at: String,
}

/// The record on disk. It removes itself when the restore ends, so a failed or
/// finished restore never leaves a record behind. A crash skips the drop, and
/// that is the case the next open must handle.
struct RestoreRecordGuard {
    path: PathBuf,
}

impl RestoreRecordGuard {
    fn write(project_dir: &Path, staged_path: &Path, backup_file: &str) -> CommandResult<Self> {
        let staged_file = staged_path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("The prepared restore file has no name.".to_string())?;
        let record = RestoreRecord {
            restore_format_version: RESTORE_RECORD_VERSION,
            staged_file: staged_file.to_string(),
            backup_file: backup_file.to_string(),
            created_at: timestamp(),
        };
        let raw = serde_json::to_string_pretty(&record)
            .map_err(|error| format!("Could not write the restore record: {error}"))?;
        let path = project_dir.join(RESTORE_RECORD_FILE);
        // Write beside the record and rename it, so a reader never sees half a
        // record. A half record would look damaged and block the next open.
        let temp_path =
            project_dir.join(format!("{RESTORE_RECORD_FILE}.tmp-{}", timestamp_nanos()));
        fs::write(&temp_path, raw)
            .map_err(|error| format!("Could not write the restore record: {error}"))?;
        if let Err(error) = fs::rename(&temp_path, &path) {
            let _ = fs::remove_file(&temp_path);
            return Err(format!("Could not write the restore record: {error}"));
        }
        Ok(Self { path })
    }
}

impl Drop for RestoreRecordGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

/// Only a file this module prepares can be adopted, and only when the record
/// names it.
fn is_prepared_restore_name(name: &str) -> bool {
    name.starts_with("grimoire.restore-")
        && name.ends_with(".sqlite")
        && name.len() <= 120
        && !name.contains("..")
        && name.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.')
        })
}

fn read_restore_record(path: &Path) -> CommandResult<Option<RestoreRecord>> {
    if !path.is_file() {
        return Ok(None);
    }
    let raw = fs::read_to_string(path)
        .map_err(|error| format!("Could not read the restore record: {error}"))?;
    let record: RestoreRecord = serde_json::from_str(&raw).map_err(|_| {
        "The restore record in this project is damaged. Use Restore from Backup to choose a backup."
            .to_string()
    })?;
    if record.restore_format_version > RESTORE_RECORD_VERSION {
        return Err(
            "This project was prepared by a newer version of Grimoire. Update the app before you open it."
                .to_string(),
        );
    }
    Ok(Some(record))
}

/// Prepared files that no record names. They are never adopted, and they must
/// not hide behind a new empty database (#147).
fn unrecorded_prepared_file(project_dir: &Path) -> Option<String> {
    let entries = fs::read_dir(project_dir).ok()?;
    let mut names: Vec<String> = entries
        .flatten()
        .filter(|entry| {
            entry
                .file_type()
                .map(|file_type| file_type.is_file())
                .unwrap_or(false)
        })
        .filter_map(|entry| entry.file_name().to_str().map(|name| name.to_string()))
        .filter(|name| is_prepared_restore_name(name))
        .collect();
    names.sort();
    names.pop()
}

/// A restore can be interrupted after the live file is moved and before the
/// prepared file is installed. On the next open, adopt only the file the
/// record names. An unrelated `grimoire.restore-*` file is never adopted, and
/// a record that cannot be honoured stops a new empty database from hiding the
/// damaged one (#147).
/// True when a restore record is on disk, so the next open may still adopt a
/// prepared database file. Issue #138: a launch restore must not refuse a
/// project whose live file is only missing because a restore was interrupted.
pub fn has_pending_restore(project_dir: &Path) -> bool {
    project_dir.join(RESTORE_RECORD_FILE).is_file()
}

pub fn finish_interrupted_restore(project_dir: &Path, live_path: &Path) -> CommandResult<()> {
    let record_path = project_dir.join(RESTORE_RECORD_FILE);
    if live_path.is_file() {
        // A usable live file is there. Do not replace it. A record can only be
        // left over from a finished restore, or from one that never moved the
        // file; either way it must not block the next open.
        let _ = fs::remove_file(&record_path);
        return Ok(());
    }

    let Some(record) = read_restore_record(&record_path)? else {
        if let Some(name) = unrecorded_prepared_file(project_dir) {
            return Err(format!(
                "This folder holds a prepared restore file ({name}) that no restore record names. Move the file out of the project folder, or use Restore from Backup to choose a backup."
            ));
        }
        return Ok(());
    };

    let source = if is_backup_file_name(&record.backup_file) {
        record.backup_file.clone()
    } else {
        "a backup".to_string()
    };
    if !is_prepared_restore_name(&record.staged_file) {
        return Err(format!(
            "The restore record for {source} names an invalid file. Use Restore from Backup to choose a backup."
        ));
    }
    let staged_path = project_dir.join(&record.staged_file);
    if !staged_path.is_file() || verify_database_file(&staged_path).is_err() {
        return Err(format!(
            "This project was being restored from {source}, but the prepared database ({}) is missing or damaged. Use Restore from Backup to choose a backup.",
            record.staged_file
        ));
    }

    // A prepared file must not carry a journal that replays into it, and the
    // live path must not carry one from the file that moved away.
    remove_sidecars(&staged_path)?;
    remove_sidecars(live_path)?;
    fs::rename(&staged_path, live_path)
        .map_err(|error| format!("Could not put the prepared database in place: {error}"))?;
    let _ = fs::remove_file(&record_path);
    Ok(())
}

fn session_backup_is_due(now: u128, latest: Option<u128>) -> bool {
    match latest {
        Some(latest) => now.saturating_sub(latest) >= SESSION_INTERVAL_NANOS,
        None => true,
    }
}

#[tauri::command]
pub fn project_backups_list(project_path: String) -> CommandResult<Vec<ProjectBackup>> {
    let project_dir = super::validate_project_dir(PathBuf::from(project_path))?;
    let backups = validate_backups_dir(&project_dir)?;
    read_backups(&backups)
}

#[tauri::command]
pub fn project_backup_create(project_path: String) -> CommandResult<ProjectBackup> {
    let project_dir = super::validate_project_dir(PathBuf::from(&project_path))?;
    let connection = super::open_project_database(&project_path)?;
    create_backup_from_connection(&connection, &project_dir, "manual")
}

#[tauri::command]
pub fn project_backup_session(project_path: String) -> CommandResult<Option<ProjectBackup>> {
    let project_dir = super::validate_project_dir(PathBuf::from(&project_path))?;
    let backups = validate_backups_dir(&project_dir)?;
    let latest_session = read_backups(&backups)?
        .into_iter()
        .find(|backup| backup.kind == "session")
        .map(|backup| backup_nanos(&backup.file_name));
    if !session_backup_is_due(timestamp_nanos(), latest_session) {
        return Ok(None);
    }
    let connection = super::open_project_database(&project_path)?;
    create_backup_from_connection(&connection, &project_dir, "session").map(Some)
}

#[tauri::command]
pub fn project_backup_restore(
    project_path: String,
    file_name: String,
) -> CommandResult<RestoreBackupResponse> {
    let project_dir = super::validate_project_dir(PathBuf::from(&project_path))?;
    if !is_backup_file_name(&file_name) {
        return Err("Invalid backup file name.".to_string());
    }
    let backups = validate_backups_dir(&project_dir)?;
    let backup_path = backups.join(&file_name);
    let file_metadata = fs::symlink_metadata(&backup_path)
        .map_err(|_| "That backup file does not exist.".to_string())?;
    if !file_metadata.file_type().is_file() {
        return Err("That backup file is not a regular file.".to_string());
    }
    // Check the selected file before the live database is touched.
    verify_database_file(&backup_path)?;

    // Open the live file directly, not through the migration path. A restore
    // must also work when the current database is too damaged to open.
    let metadata = super::read_metadata(&project_dir)?;
    if metadata.database_path == ":memory:" {
        return Err("An in-memory project cannot be restored from a file.".to_string());
    }
    if !super::is_safe_project_db_path(&project_dir, &metadata.database_path) {
        return Err("Project database path traversal detected.".to_string());
    }
    let live_path = PathBuf::from(&metadata.database_path);
    // The gate stays closed for the whole window: staging, the safety copy, the
    // replacement and the preparation of the restored database. It also waits
    // for a write that is running now. The permit drops on every return path,
    // so a failed restore never keeps the project (#146).
    let _restore = crate::project_gate::restore(&project_dir)?;
    let staged_path = stage_restored_database(&backup_path, &project_dir)?;
    // Name the prepared file and the chosen backup before anything can move.
    // A crash now leaves a record that the next open can honour (#147).
    let _record = match RestoreRecordGuard::write(&project_dir, &staged_path, &file_name) {
        Ok(record) => record,
        Err(error) => {
            let _ = fs::remove_file(&staged_path);
            return Err(error);
        }
    };
    let safety = if database_file_is_readable(&live_path) {
        let mut live = match Connection::open(&live_path) {
            Ok(live) => live,
            Err(error) => {
                let _ = fs::remove_file(&staged_path);
                return Err(format!("Could not open the project database: {error}"));
            }
        };
        if let Err(error) = super::configure_project_connection(&live) {
            let _ = fs::remove_file(&staged_path);
            return Err(error);
        }
        // The safety copy is the way back if the restore fails halfway. Keep
        // the selected source out of the retention cleanup during this copy.
        let safety = match create_backup_from_connection_inner(
            &live,
            &project_dir,
            "pre-restore",
            Some(file_name.as_str()),
        ) {
            Ok(safety) => safety,
            Err(error) => {
                let _ = fs::remove_file(&staged_path);
                return Err(error);
            }
        };
        if let Err(error) = restore_database_into(&staged_path, &mut live) {
            let safety_path = backups.join(&safety.file_name);
            let recovered = restore_database_into(&safety_path, &mut live).is_ok();
            let recovery = if recovered {
                "The current project was put back."
            } else {
                "The current project may be incomplete. Use a backup file in the project folder to recover."
            };
            let _ = fs::remove_file(&staged_path);
            return Err(format!("Could not restore the backup. {recovery} {error}"));
        }
        drop(live);
        Some(safety)
    } else {
        // A missing or damaged file cannot hold a safety copy. Install the
        // prepared database, and keep the damaged file out of the list.
        if let Err(error) = install_staged_database(&staged_path, &backups, &live_path) {
            let _ = fs::remove_file(&staged_path);
            return Err(error);
        }
        None
    };
    let _ = fs::remove_file(&staged_path);

    if let Err(error) = super::initialise_database(&metadata, false) {
        let safety_name = safety
            .as_ref()
            .map(|backup| backup.file_name.clone())
            .unwrap_or_else(|| "none".to_string());
        return Err(format!(
            "The backup was restored, but the project could not be prepared: {error}. The safety copy is {safety_name}."
        ));
    }

    Ok(RestoreBackupResponse {
        restored_from: file_name,
        safety_backup: safety.map(|backup| backup.file_name),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_project() -> (PathBuf, ProjectMetadata) {
        let project_dir = std::env::temp_dir().join(format!(
            "grimoire_backup_test_{}.grimoire",
            timestamp_nanos()
        ));
        fs::create_dir_all(&project_dir).unwrap();
        let metadata = super::load_or_create_metadata(&project_dir, "Backup Test").unwrap();
        super::initialise_database(&metadata, false).unwrap();
        (project_dir, metadata)
    }

    fn insert_wing(connection: &Connection, id: &str, name: &str) {
        connection
            .execute(
                "INSERT INTO wings (id, name, description, sort_order, created_at, updated_at) VALUES (?1, ?2, NULL, 0, '1', '1')",
                params![id, name],
            )
            .unwrap();
    }

    fn wing_names(connection: &Connection) -> Vec<String> {
        let mut statement = connection
            .prepare("SELECT name FROM wings ORDER BY name")
            .unwrap();
        statement
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .map(|row| row.unwrap())
            .collect()
    }

    #[test]
    fn create_list_and_restore_a_backup() {
        let (project_dir, _) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();

        let connection = super::open_project_database(&project_path).unwrap();
        insert_wing(&connection, "wing_original", "Original");
        let backup = create_backup_from_connection(&connection, &project_dir, "manual").unwrap();
        assert!(backups_dir(&project_dir).join(&backup.file_name).is_file());
        assert_eq!(backup.kind, "manual");

        let listed = project_backups_list(project_path.clone()).unwrap();
        assert!(listed
            .iter()
            .any(|entry| entry.file_name == backup.file_name));

        insert_wing(&connection, "wing_later", "Later");
        assert_eq!(wing_names(&connection), vec!["Later", "Original"]);
        drop(connection);

        let response = project_backup_restore(project_path.clone(), backup.file_name).unwrap();
        assert!(response
            .safety_backup
            .as_deref()
            .unwrap_or("")
            .contains("pre-restore"));

        let restored = super::open_project_database(&project_path).unwrap();
        assert_eq!(wing_names(&restored), vec!["Original"]);
        let _ = fs::remove_dir_all(&project_dir);
    }

    /// Issue #146: a command that writes holds the project gate until it
    /// closes. The restore must report a busy project instead of replacing the
    /// file under that write.
    #[test]
    fn a_restore_does_not_replace_the_file_under_a_write() {
        let (project_dir, _) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();

        let write = super::open_project_database(&project_path).unwrap();
        insert_wing(&write, "wing_open", "Open Write");
        let backup = create_backup_from_connection(&write, &project_dir, "manual").unwrap();

        let error =
            project_backup_restore(project_path.clone(), backup.file_name.clone()).unwrap_err();
        assert!(error.contains("busy"), "{error}");
        assert!(
            !crate::project_gate::restore_in_progress(&project_dir),
            "a refused restore must release the gate"
        );

        // The write still holds the live database, and the file is unchanged.
        assert_eq!(wing_names(&write), vec!["Open Write"]);
        drop(write);

        // With the write closed, the same restore gets the gate and runs.
        project_backup_restore(project_path.clone(), backup.file_name).unwrap();
        let restored = super::open_project_database(&project_path).unwrap();
        assert_eq!(wing_names(&restored), vec!["Open Write"]);
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn a_refused_restore_releases_the_project() {
        let (project_dir, _) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();

        let error = project_backup_restore(project_path.clone(), "../grimoire.sqlite".to_string())
            .unwrap_err();
        assert!(error.contains("Invalid backup file name"));
        assert!(!crate::project_gate::restore_in_progress(&project_dir));
        assert!(super::open_project_database(&project_path).is_ok());
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn restore_keeps_the_selected_backup_when_the_folder_is_full() {
        let (project_dir, _) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();
        let connection = super::open_project_database(&project_path).unwrap();
        insert_wing(&connection, "wing_original", "Original");

        // This is the oldest backup, and the one the user chooses to restore.
        let selected = create_backup_from_connection(&connection, &project_dir, "manual").unwrap();
        for _ in 0..(MAX_BACKUPS - 1) {
            create_backup_from_connection(&connection, &project_dir, "manual").unwrap();
        }
        assert_eq!(
            backup_file_names(&backups_dir(&project_dir)).unwrap().len(),
            MAX_BACKUPS
        );

        // A real command closes its connection before it returns. The gate
        // waits for an open handle, so close this one first (#146).
        drop(connection);

        let response =
            project_backup_restore(project_path.clone(), selected.file_name.clone()).unwrap();
        assert!(response.safety_backup.is_some());
        assert!(
            backups_dir(&project_dir)
                .join(&selected.file_name)
                .is_file(),
            "retention must not delete the backup being restored"
        );

        let restored = super::open_project_database(&project_path).unwrap();
        assert_eq!(wing_names(&restored), vec!["Original"]);
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn a_locked_database_is_not_treated_as_damaged() {
        let (project_dir, metadata) = test_project();
        let holder = Connection::open(&metadata.database_path).unwrap();
        holder.execute_batch("BEGIN EXCLUSIVE").unwrap();

        assert!(database_file_is_readable(Path::new(
            &metadata.database_path
        )));

        holder.execute_batch("ROLLBACK").unwrap();
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn restores_a_database_with_a_damaged_header() {
        let (project_dir, metadata) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();
        let backup = {
            let connection = super::open_project_database(&project_path).unwrap();
            insert_wing(&connection, "wing_original", "Original");
            create_backup_from_connection(&connection, &project_dir, "manual").unwrap()
        };

        fs::write(&metadata.database_path, b"this is not a SQLite database").unwrap();
        let response = project_backup_restore(project_path.clone(), backup.file_name).unwrap();
        assert!(response.safety_backup.is_none());

        let restored = super::open_project_database(&project_path).unwrap();
        assert_eq!(wing_names(&restored), vec!["Original"]);
        let kept_damaged = fs::read_dir(backups_dir(&project_dir))
            .unwrap()
            .filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().starts_with("corrupt-"));
        assert!(
            kept_damaged,
            "the damaged file is kept out of the backup list"
        );
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn restores_even_when_the_live_database_is_gone() {
        let (project_dir, metadata) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();
        let backup = {
            let connection = super::open_project_database(&project_path).unwrap();
            insert_wing(&connection, "wing_original", "Original");
            create_backup_from_connection(&connection, &project_dir, "manual").unwrap()
        };

        fs::remove_file(&metadata.database_path).unwrap();
        let response = project_backup_restore(project_path.clone(), backup.file_name).unwrap();
        assert!(response.safety_backup.is_none());

        let restored = super::open_project_database(&project_path).unwrap();
        assert_eq!(wing_names(&restored), vec!["Original"]);
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn backup_names_cannot_escape_the_project() {
        let (project_dir, _) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();

        let err = project_backup_restore(project_path.clone(), "../grimoire.sqlite".to_string())
            .unwrap_err();
        assert!(err.contains("Invalid backup file name"));

        let err = project_backup_restore(project_path, "notes.txt".to_string()).unwrap_err();
        assert!(err.contains("Invalid backup file name"));
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn retention_keeps_the_newest_backups() {
        let (project_dir, _) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();
        let connection = super::open_project_database(&project_path).unwrap();

        for _ in 0..(MAX_BACKUPS + 3) {
            create_backup_from_connection(&connection, &project_dir, "manual").unwrap();
        }

        let names = backup_file_names(&backups_dir(&project_dir)).unwrap();
        assert_eq!(names.len(), MAX_BACKUPS);
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn refuses_a_backup_from_a_newer_schema() {
        let (project_dir, _) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();
        let backup = {
            let connection = super::open_project_database(&project_path).unwrap();
            create_backup_from_connection(&connection, &project_dir, "manual").unwrap()
        };
        let backup_path = backups_dir(&project_dir).join(&backup.file_name);
        {
            let future = Connection::open(&backup_path).unwrap();
            future
                .execute(
                    "INSERT INTO schema_migrations (version, name, applied_at) VALUES (999, 'future', '1')",
                    [],
                )
                .unwrap();
        }

        let err = project_backup_restore(project_path, backup.file_name).unwrap_err();
        assert!(err.contains("newer version"));
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn restore_clears_old_provider_settings() {
        let (project_dir, metadata) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();
        let backup = {
            let connection = super::open_project_database(&project_path).unwrap();
            crate::settings::set_setting(&connection, "ai.activeProvider", "openAiCompatible")
                .unwrap();
            crate::settings::set_setting(
                &connection,
                "ai.provider.openAiCompatible.baseUrl",
                "https://old.example",
            )
            .unwrap();
            crate::settings::set_setting(
                &connection,
                "ai.provider.openAiCompatible.apiKeyPresent",
                "true",
            )
            .unwrap();
            create_backup_from_connection(&connection, &project_dir, "manual").unwrap()
        };

        project_backup_restore(project_path, backup.file_name).unwrap();

        let restored = Connection::open(&metadata.database_path).unwrap();
        let count: i64 = restored
            .query_row(
                "SELECT COUNT(*) FROM settings WHERE key = 'ai.activeProvider' OR key LIKE 'ai.provider.%'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn restore_keeps_a_hot_journal_with_the_damaged_database() {
        let (project_dir, metadata) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();
        let backup = {
            let connection = super::open_project_database(&project_path).unwrap();
            insert_wing(&connection, "wing_original", "Original");
            create_backup_from_connection(&connection, &project_dir, "manual").unwrap()
        };
        fs::write(&metadata.database_path, b"this is not a SQLite database").unwrap();
        let live_journal = format!("{}-journal", metadata.database_path);
        fs::write(&live_journal, b"old journal").unwrap();

        project_backup_restore(project_path, backup.file_name).unwrap();

        assert!(!Path::new(&live_journal).exists());
        let kept = fs::read_dir(backups_dir(&project_dir))
            .unwrap()
            .filter_map(Result::ok)
            .any(|entry| {
                let name = entry.file_name().to_string_lossy().to_string();
                name.starts_with("corrupt-") && name.ends_with("-journal")
            });
        assert!(kept, "the old journal must stay with the damaged file");
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn backup_kind_keeps_a_hyphenated_kind() {
        assert_eq!(
            backup_kind("grimoire-00000000000000000001-pre-restore.sqlite"),
            "pre-restore"
        );
        assert_eq!(
            backup_kind("grimoire-00000000000000000001-manual.sqlite"),
            "manual"
        );
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_linked_backups_folder() {
        let (project_dir, _) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();
        let outside =
            std::env::temp_dir().join(format!("grimoire_backup_link_{}", timestamp_nanos()));
        fs::create_dir_all(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, backups_dir(&project_dir)).unwrap();

        let error = project_backups_list(project_path).unwrap_err();
        assert!(error.contains("backups"), "{error}");

        let _ = fs::remove_file(backups_dir(&project_dir));
        let _ = fs::remove_dir_all(&project_dir);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn restores_an_older_schema_after_preparing_it() {
        let (project_dir, _) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();
        let backup = {
            let connection = super::open_project_database(&project_path).unwrap();
            insert_wing(&connection, "wing_original", "Original");
            connection
                .execute("DELETE FROM schema_migrations", [])
                .unwrap();
            create_backup_from_connection(&connection, &project_dir, "manual").unwrap()
        };

        let response = project_backup_restore(project_path.clone(), backup.file_name).unwrap();
        assert!(response.safety_backup.is_some());

        let restored = super::open_project_database(&project_path).unwrap();
        assert_eq!(wing_names(&restored), vec!["Original"]);
        assert_eq!(
            database_schema_version(&restored).unwrap(),
            super::schema::SCHEMA_VERSION
        );
        let _ = fs::remove_dir_all(&project_dir);
    }

    /// A crash skips every drop, so the record stays on disk.
    fn leave_record(project_dir: &Path, staged: &Path, backup_file: &str) {
        let record = RestoreRecordGuard::write(project_dir, staged, backup_file).unwrap();
        std::mem::forget(record);
    }

    #[test]
    fn adopts_the_recorded_prepared_restore_when_the_live_file_is_gone() {
        let (project_dir, metadata) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();
        let backup = {
            let connection = super::open_project_database(&project_path).unwrap();
            insert_wing(&connection, "wing_original", "Original");
            create_backup_from_connection(&connection, &project_dir, "manual").unwrap()
        };
        let backup_path = backups_dir(&project_dir).join(&backup.file_name);
        let staged = stage_restored_database(&backup_path, &project_dir).unwrap();
        assert!(staged.is_file());
        leave_record(&project_dir, &staged, &backup.file_name);
        fs::remove_file(&metadata.database_path).unwrap();

        finish_interrupted_restore(
            Path::new(&metadata.project_path),
            Path::new(&metadata.database_path),
        )
        .unwrap();

        assert!(Path::new(&metadata.database_path).is_file());
        assert!(
            !project_dir.join(RESTORE_RECORD_FILE).exists(),
            "the record must go when the file is installed"
        );
        let restored = Connection::open(&metadata.database_path).unwrap();
        assert_eq!(wing_names(&restored), vec!["Original"]);
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn a_launch_restore_lets_a_pending_restore_finish() {
        let (project_dir, metadata) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();
        let backup = {
            let connection = super::open_project_database(&project_path).unwrap();
            insert_wing(&connection, "wing_restored", "Restored");
            create_backup_from_connection(&connection, &project_dir, "manual").unwrap()
        };
        let backup_path = backups_dir(&project_dir).join(&backup.file_name);
        let staged = stage_restored_database(&backup_path, &project_dir).unwrap();
        leave_record(&project_dir, &staged, &backup.file_name);
        fs::remove_file(&metadata.database_path).unwrap();

        // Issue #138: the automatic open names the project it expects. A live
        // file that is missing only because a restore was interrupted must not
        // be refused as lost: the pending record completes it.
        let opened = crate::commands::project::project_open(
            project_path.clone(),
            Some(metadata.created_at.clone()),
        )
        .unwrap();

        assert_eq!(opened.created_at, metadata.created_at);
        assert!(!project_dir.join(RESTORE_RECORD_FILE).exists());
        let connection = Connection::open(&opened.database_path).unwrap();
        assert_eq!(wing_names(&connection), vec!["Restored"]);
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn an_unrecorded_prepared_file_is_never_adopted() {
        let (project_dir, metadata) = test_project();
        // A valid database with the prepared name, but no record names it.
        let stray = project_dir.join("grimoire.restore-00000000000000000001.sqlite");
        fs::copy(&metadata.database_path, &stray).unwrap();
        fs::remove_file(&metadata.database_path).unwrap();

        let error = finish_interrupted_restore(
            Path::new(&metadata.project_path),
            Path::new(&metadata.database_path),
        )
        .unwrap_err();
        assert!(error.contains("no restore record"), "{error}");
        assert!(
            !Path::new(&metadata.database_path).exists(),
            "an unrelated file must not become the live database"
        );
        assert!(stray.is_file(), "the stray file must stay for the writer");

        // The normal opener must not hide the file behind a new database.
        let open_error = super::initialise_database(&metadata, false).unwrap_err();
        assert!(open_error.contains("no restore record"), "{open_error}");
        assert!(!Path::new(&metadata.database_path).exists());
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn a_record_with_a_missing_file_blocks_a_new_database() {
        let (project_dir, metadata) = test_project();
        let backup_file = "grimoire-00000000000000000001-manual.sqlite".to_string();
        let staged = project_dir.join("grimoire.restore-00000000000000000002.sqlite");
        leave_record(&project_dir, &staged, &backup_file);
        fs::remove_file(&metadata.database_path).unwrap();

        let error = finish_interrupted_restore(
            Path::new(&metadata.project_path),
            Path::new(&metadata.database_path),
        )
        .unwrap_err();
        assert!(error.contains("missing or damaged"), "{error}");
        assert!(
            error.contains(&backup_file),
            "the message must name the backup: {error}"
        );
        assert!(
            !Path::new(&metadata.database_path).exists(),
            "a refused recovery must not create an empty database"
        );
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn a_record_with_a_live_database_does_not_block_the_next_open() {
        let (project_dir, _metadata) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();
        let staged = project_dir.join("grimoire.restore-00000000000000000003.sqlite");
        leave_record(
            &project_dir,
            &staged,
            "grimoire-00000000000000000001-manual.sqlite",
        );

        assert!(super::open_project_database(&project_path).is_ok());
        assert!(
            !project_dir.join(RESTORE_RECORD_FILE).exists(),
            "a live database must clear the record"
        );
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn a_finished_restore_leaves_no_record() {
        let (project_dir, _) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();
        let backup = {
            let connection = super::open_project_database(&project_path).unwrap();
            insert_wing(&connection, "wing_original", "Original");
            create_backup_from_connection(&connection, &project_dir, "manual").unwrap()
        };

        project_backup_restore(project_path, backup.file_name).unwrap();
        assert!(!project_dir.join(RESTORE_RECORD_FILE).exists());
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn makes_a_migration_backup_before_an_upgrade() {
        let (project_dir, metadata) = test_project();
        {
            let connection = Connection::open(&metadata.database_path).unwrap();
            connection
                .execute("DELETE FROM schema_migrations", [])
                .unwrap();
        }

        super::initialise_database(&metadata, false).unwrap();

        let names = backup_file_names(&backups_dir(&project_dir)).unwrap();
        assert!(
            names.iter().any(|name| backup_kind(name) == "migration"),
            "an upgrade must write a migration backup first"
        );
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn session_backups_wait_one_hour() {
        assert!(session_backup_is_due(3_600_000_000_000, None));
        assert!(!session_backup_is_due(3_599_999_999_999, Some(0)));
        assert!(session_backup_is_due(
            7_200_000_000_000,
            Some(3_600_000_000_000)
        ));
    }

    #[test]
    fn session_command_writes_one_backup_per_hour() {
        let (project_dir, _) = test_project();
        let project_path = project_dir.to_string_lossy().to_string();

        let first = project_backup_session(project_path.clone()).unwrap();
        assert!(first.is_some());
        let second = project_backup_session(project_path).unwrap();
        assert!(second.is_none());
        let _ = fs::remove_dir_all(&project_dir);
    }
}
