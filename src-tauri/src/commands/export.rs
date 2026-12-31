use super::*;
use crate::db::{read_banned_words, read_item_detail, read_vault_tree};
use crate::helpers::timestamp;
use serde_json::json;

/// The shape of the project JSON. Bump it when a reader must tell old files
/// from new ones.
const EXPORT_FORMAT_VERSION: u32 = 1;

#[tauri::command]
pub fn export_item_markdown(request: ExportItemRequest) -> CommandResult<ExportResponse> {
    let project_dir = super::validate_project_dir(PathBuf::from(&request.project_path))?;
    let connection = open_project_database(&request.project_path)?;
    let item = read_item_detail(&connection, &request.item_id)?;
    let export_dir = project_dir.join("exports");
    fs::create_dir_all(&export_dir)
        .map_err(|error| format!("Could not create export folder: {error}"))?;
    let safe_filename = sanitize_filename(&item.title);
    let file_path = export_dir.join(format!("{safe_filename}.md"));
    if !is_safe_export_path(&export_dir, &file_path) {
        return Err("Export path traversal detected.".to_string());
    }
    let markdown = format!("# {}\n\n{}\n", item.title, item.content.trim());
    fs::write(&file_path, markdown)
        .map_err(|error| format!("Could not write Markdown export: {error}"))?;

    Ok(ExportResponse {
        path: file_path.to_string_lossy().to_string(),
        message: "Markdown export written.".to_string(),
    })
}

#[tauri::command]
pub fn export_project_json(project_path: String) -> CommandResult<ExportResponse> {
    let project_dir = super::validate_project_dir(PathBuf::from(&project_path))?;
    let metadata = super::read_metadata(&project_dir)?;
    let connection = open_project_database(&project_path)?;
    let tree = read_vault_tree(&connection)?;
    let wards = read_banned_words(&connection)?;
    // Plans, scenes and beats live only in the project database. A copy without
    // them is not the project (#142). Candidates and model output stay out.
    let story_plans = super::storyplan::read_all_plan_details(&connection)?;
    let export_dir = project_dir.join("exports");
    fs::create_dir_all(&export_dir)
        .map_err(|error| format!("Could not create export folder: {error}"))?;
    let file_path = export_dir.join(format!("grimoire-export-{}.json", timestamp()));
    let payload = json!({
        "exportFormatVersion": EXPORT_FORMAT_VERSION,
        "exportedAt": timestamp(),
        "project": {
            "name": metadata.name,
            "schemaVersion": metadata.schema_version
        },
        "vault": tree,
        "wards": wards,
        "storyPlans": story_plans
    });
    if !is_safe_export_path(&export_dir, &file_path) {
        return Err("Export path traversal detected.".to_string());
    }
    let raw = serde_json::to_string_pretty(&payload)
        .map_err(|error| format!("Could not serialize project export: {error}"))?;
    fs::write(&file_path, raw)
        .map_err(|error| format!("Could not write project export: {error}"))?;

    Ok(ExportResponse {
        path: file_path.to_string_lossy().to_string(),
        message: "Project JSON export written without secrets or hidden prompts.".to_string(),
    })
}

#[tauri::command]
pub fn export_vault_items_json(project_path: String) -> CommandResult<ExportResponse> {
    let project_dir = super::validate_project_dir(PathBuf::from(&project_path))?;
    let metadata = super::read_metadata(&project_dir)?;
    let connection = open_project_database(&project_path)?;
    let export_dir = project_dir.join("exports");
    fs::create_dir_all(&export_dir)
        .map_err(|error| format!("Could not create export folder: {error}"))?;
    let file_path = export_dir.join(format!("grimoire-vault-items-{}.json", timestamp()));

    let mut statement = connection
        .prepare(
            r#"
            SELECT
              i.id,
              i.title,
              i.item_type,
              COALESCE(i.content, ''),
              COALESCE(i.plain_text, ''),
              i.word_count,
              i.source_kind,
              i.source_path,
              i.created_at,
              i.updated_at,
              w.name,
              h.name,
              r.name,
              d.name
            FROM items i
            LEFT JOIN drawers d ON d.id = i.drawer_id
            LEFT JOIN rooms r ON r.id = d.room_id
            LEFT JOIN halls h ON h.id = r.hall_id
            LEFT JOIN wings w ON w.id = h.wing_id
            WHERE i.archived_at IS NULL
            ORDER BY i.sort_order, i.updated_at DESC
            "#,
        )
        .map_err(|error| format!("Could not prepare Vault items export: {error}"))?;

    let rows = statement
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let wing: Option<String> = row.get(10)?;
            let hall: Option<String> = row.get(11)?;
            let room: Option<String> = row.get(12)?;
            let drawer: Option<String> = row.get(13)?;
            let path = match (wing, hall, room, drawer) {
                (Some(w), Some(h), Some(r), Some(d)) => format!("{w} / {h} / {r} / {d} / {title}"),
                _ => title.clone(),
            };
            Ok(json!({
                "id": id,
                "title": title,
                "itemType": row.get::<_, String>(2)?,
                "content": row.get::<_, String>(3)?,
                "plainText": row.get::<_, String>(4)?,
                "wordCount": row.get::<_, i64>(5)?,
                "path": path,
                "sourceKind": row.get::<_, String>(6)?,
                "sourcePath": row.get::<_, Option<String>>(7)?,
                "createdAt": row.get::<_, String>(8)?,
                "updatedAt": row.get::<_, String>(9)?,
            }))
        })
        .map_err(|error| format!("Could not query Vault items for export: {error}"))?;

    let mut items = Vec::new();
    for row in rows {
        items.push(row.map_err(|error| format!("Could not read Vault export row: {error}"))?);
    }

    let payload = json!({
        "exportedAt": timestamp(),
        "project": {
            "name": metadata.name,
            "schemaVersion": metadata.schema_version
        },
        "items": items
    });
    if !is_safe_export_path(&export_dir, &file_path) {
        return Err("Export path traversal detected.".to_string());
    }
    let raw = serde_json::to_string_pretty(&payload)
        .map_err(|error| format!("Could not serialize Vault items export: {error}"))?;
    fs::write(&file_path, raw)
        .map_err(|error| format!("Could not write Vault items export: {error}"))?;

    Ok(ExportResponse {
        path: file_path.to_string_lossy().to_string(),
        message: "Vault items JSON export written.".to_string(),
    })
}

#[tauri::command]
pub fn manuscript_export(request: ManuscriptExportRequest) -> CommandResult<ExportResponse> {
    let project_dir = super::validate_project_dir(PathBuf::from(&request.project_path))?;
    let connection = open_project_database(&request.project_path)?;
    let export_dir = project_dir.join("exports");
    fs::create_dir_all(&export_dir)
        .map_err(|error| format!("Could not create export folder: {error}"))?;

    let tree = read_vault_tree(&connection)?;
    let mut markdown = String::new();
    markdown.push_str(&format!("# {}\n\n", request.project_name));

    for wing in &tree.wings {
        markdown.push_str(&format!("# {}\n\n", wing.name));
        for hall in &wing.halls {
            markdown.push_str(&format!("## {}\n\n", hall.name));
            for room in &hall.rooms {
                markdown.push_str(&format!("### {}\n\n", room.name));
                for drawer in &room.drawers {
                    markdown.push_str(&format!("#### {}\n\n", drawer.name));
                    for item in &drawer.items {
                        markdown.push_str(&format!("##### {}\n\n", item.title));
                        let content = item.content.as_deref().unwrap_or("").trim();
                        if !content.is_empty() {
                            markdown.push_str(&format!("{}\n\n", content));
                        }
                    }
                }
            }
        }
    }

    let ext = "md";
    let safe_filename = sanitize_filename(&request.project_name);
    let file_path = export_dir.join(format!("grimoire-manuscript-{safe_filename}.{ext}"));
    if !is_safe_export_path(&export_dir, &file_path) {
        return Err("Export path traversal detected.".to_string());
    }
    fs::write(&file_path, markdown)
        .map_err(|error| format!("Could not write manuscript export: {error}"))?;

    Ok(ExportResponse {
        path: file_path.to_string_lossy().to_string(),
        message: "Manuscript export written.".to_string(),
    })
}

#[tauri::command]
pub fn reorder_item(request: ItemReorderRequest) -> CommandResult<VaultTreeResponse> {
    let connection = open_project_database(&request.project_path)?;
    let direction = request.direction.as_deref().unwrap_or("down");
    let current: i64 = connection
        .query_row(
            "SELECT sort_order FROM items WHERE id = ?1 AND archived_at IS NULL",
            params![request.item_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("Could not read item: {error}"))?;

    let drawer_id: String = connection
        .query_row(
            "SELECT drawer_id FROM items WHERE id = ?1",
            params![request.item_id],
            |row| row.get(0),
        )
        .map_err(|_| "Could not find item drawer.".to_string())?;

    let swap_with = if direction == "up" {
        connection.query_row(
            "SELECT id, sort_order FROM items WHERE drawer_id = ?1 AND sort_order < ?2 AND archived_at IS NULL ORDER BY sort_order DESC LIMIT 1",
            params![drawer_id, current],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        ).ok()
    } else if direction == "down" {
        connection.query_row(
            "SELECT id, sort_order FROM items WHERE drawer_id = ?1 AND sort_order > ?2 AND archived_at IS NULL ORDER BY sort_order ASC LIMIT 1",
            params![drawer_id, current],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        ).ok()
    } else {
        None
    };

    if let Some((other_id, other_order)) = swap_with {
        connection
            .execute(
                "UPDATE items SET sort_order = ?1, updated_at = ?2 WHERE id = ?3",
                params![other_order, timestamp(), request.item_id],
            )
            .map_err(|error| format!("Could not reorder item: {error}"))?;
        connection
            .execute(
                "UPDATE items SET sort_order = ?1, updated_at = ?2 WHERE id = ?3",
                params![current, timestamp(), other_id],
            )
            .map_err(|error| format!("Could not reorder item: {error}"))?;
    }

    read_vault_tree(&connection)
}

pub fn is_safe_export_path(export_dir: &Path, file_path: &Path) -> bool {
    if file_path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return false;
    }
    if let Ok(canonical_export) = export_dir.canonicalize() {
        if let Ok(canonical_file) = file_path.canonicalize() {
            return canonical_file.starts_with(&canonical_export);
        } else if let Some(parent) = file_path.parent() {
            if let Ok(canonical_parent) = parent.canonicalize() {
                return canonical_parent.starts_with(&canonical_export);
            }
        }
    }
    file_path.starts_with(export_dir)
}

fn sanitize_filename(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else if character.is_whitespace() {
                '-'
            } else {
                '_'
            }
        })
        .collect();
    let trimmed =
        cleaned.trim_matches(|character| character == '-' || character == '_' || character == '.');
    if trimmed.is_empty() {
        "untitled".to_string()
    } else {
        trimmed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_filename_keeps_safe_name() {
        assert_eq!(
            sanitize_filename("Chapter 01: Bell/Bones"),
            "Chapter-01_-Bell_Bones"
        );
        assert_eq!(sanitize_filename("///"), "untitled");
    }

    #[test]
    fn sanitize_filename_prevents_path_traversal() {
        assert_eq!(sanitize_filename("../../etc/passwd"), "etc_passwd");
        assert_eq!(sanitize_filename("..\\..\\secret.txt"), "secret_txt");
        assert_eq!(sanitize_filename(".."), "untitled");
        assert_eq!(sanitize_filename(".hidden"), "hidden");
    }

    #[test]
    fn export_file_path_starts_with_export_dir() {
        let export_dir = PathBuf::from("/tmp/my_project.grimoire/exports");
        let safe_filename = sanitize_filename("../../etc/passwd");
        let file_path = export_dir.join(format!("{safe_filename}.md"));
        assert!(
            file_path.starts_with(&export_dir),
            "Sanitized filename must remain within export_dir"
        );
    }

    #[test]
    fn export_project_json_path_traversal() {
        let export_dir = PathBuf::from("/tmp/my_project.grimoire/exports");
        let file_path = export_dir.join("grimoire-export-12345.json");
        assert!(
            is_safe_export_path(&export_dir, &file_path),
            "Project JSON export path must pass is_safe_export_path"
        );
        let unsafe_file_path = export_dir.join("../grimoire-export-12345.json");
        assert!(
            !is_safe_export_path(&export_dir, &unsafe_file_path),
            "Unsafe traversal path must fail is_safe_export_path"
        );
    }

    /// Issue #142: a project export keeps the Story Plan, with pinned beats
    /// and scene links, and leaves candidates and settings out.
    #[test]
    fn export_project_json_includes_the_story_plan() {
        let project_dir = std::env::temp_dir().join(format!(
            "grimoire_export_plan_test_{}.grimoire",
            crate::helpers::timestamp_nanos()
        ));
        fs::create_dir_all(&project_dir).unwrap();
        let metadata = super::load_or_create_metadata(&project_dir, "Export Test").unwrap();
        super::initialise_database(&metadata, false).unwrap();
        let project_path = project_dir.to_string_lossy().to_string();

        {
            let connection = open_project_database(&project_path).unwrap();
            connection
                .execute(
                    "INSERT INTO story_plans (id, project_name, logline, synopsis, status, created_at, updated_at) VALUES ('plan_1', 'Export Test', 'A logline', 'A synopsis', 'outline', '1', '1')",
                    [],
                )
                .unwrap();
            connection
                .execute(
                    "INSERT INTO story_scenes (id, plan_id, title, setting, summary, linked_item_id, sort_order, created_at, updated_at) VALUES ('scene_1', 'plan_1', 'The Bell', 'The crypt', 'They meet', 'item_9', 0, '1', '1')",
                    [],
                )
                .unwrap();
            connection
                .execute(
                    "INSERT INTO story_beats (id, scene_id, beat_type, content, characters, locked, sort_order, created_at, updated_at) VALUES ('beat_1', 'scene_1', 'action', 'The bell rings.', '[\"Mara\"]', 1, 0, '1', '1')",
                    [],
                )
                .unwrap();
            connection
                .execute(
                    "INSERT INTO story_beats (id, scene_id, beat_type, content, characters, locked, sort_order, created_at, updated_at) VALUES ('beat_2', 'scene_1', 'dialogue', 'Who is there?', NULL, 0, 1, '1', '1')",
                    [],
                )
                .unwrap();
            // Neither of these may reach the export.
            connection
                .execute(
                    "INSERT INTO story_candidates (id, target_kind, target_id, provider, model, prompt_summary, candidate_index, content, ward_scan_json, ward_scanned, status, created_at) VALUES ('cand_1', 'scene', 'scene_1', 'openai', 'gpt-test', 'secret prompt', 0, 'CANDIDATE SECRET OUTPUT', '[]', 0, 'pending', '1')",
                    [],
                )
                .unwrap();
            crate::settings::set_setting(
                &connection,
                "ai.provider.openAiCompatible.baseUrl",
                "https://secret.example",
            )
            .unwrap();
        }

        let response = export_project_json(project_path).unwrap();
        let raw = fs::read_to_string(&response.path).unwrap();
        let payload: serde_json::Value = serde_json::from_str(&raw).unwrap();

        assert_eq!(payload["exportFormatVersion"], EXPORT_FORMAT_VERSION);
        // An export is made to be shared, so it never names a folder on this computer.
        assert!(payload["project"].get("projectPath").is_none());
        let plan = &payload["storyPlans"][0];
        assert_eq!(plan["id"], "plan_1");
        assert_eq!(plan["logline"], "A logline");
        let scene = &plan["scenes"][0];
        assert_eq!(scene["title"], "The Bell");
        assert_eq!(scene["linkedItemId"], "item_9");
        assert_eq!(scene["beats"][0]["locked"], true);
        assert_eq!(scene["beats"][0]["characters"][0], "Mara");
        assert_eq!(scene["beats"][1]["locked"], false);

        assert!(!raw.contains("CANDIDATE SECRET OUTPUT"));
        assert!(!raw.contains("secret prompt"));
        assert!(!raw.contains("secret.example"));
        assert!(!raw.contains("apiKey"));
        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn export_vault_items_json_path_traversal() {
        let export_dir = PathBuf::from("/tmp/my_project.grimoire/exports");
        let file_path = export_dir.join("grimoire-vault-items-12345.json");
        assert!(
            is_safe_export_path(&export_dir, &file_path),
            "Vault items JSON export path must pass is_safe_export_path"
        );
        let unsafe_file_path = export_dir.join("../grimoire-vault-items-12345.json");
        assert!(
            !is_safe_export_path(&export_dir, &unsafe_file_path),
            "Unsafe traversal path must fail is_safe_export_path"
        );
    }
}
