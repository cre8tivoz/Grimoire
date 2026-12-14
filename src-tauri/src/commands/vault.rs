use super::*;
use crate::db::{
    clear_item_chunks, ensure_hierarchy_node, ensure_import_drawer, import_progress_labels,
    item_path, item_type, next_sort_order, read_item_detail, sync_item_chunks, MAX_IMPORT_WORDS,
};
use crate::helpers::{count_words, normalize_text, timestamp, timestamp_nanos};

#[tauri::command]
pub fn db_get_item(project_path: String, item_id: String) -> CommandResult<VaultItemDetail> {
    let connection = open_project_database(&project_path)?;
    read_item_detail(&connection, &item_id)
}

#[tauri::command]
pub fn db_update_item(request: ItemUpdateRequest) -> CommandResult<VaultItemDetail> {
    let connection = open_project_database(&request.project_path)?;
    let title = request.title.trim();
    if title.is_empty() {
        return Err("The Canvas title cannot be empty.".to_string());
    }

    let content = normalize_text(&request.content);
    let word_count = count_words(&content);
    let updated_at = timestamp();
    let current_item_type = item_type(&connection, &request.item_id)?;

    connection
        .execute(
            r#"
            UPDATE items
            SET title = ?1,
                content = ?2,
                plain_text = ?2,
                word_count = ?3,
                updated_at = ?4
            WHERE id = ?5
              AND archived_at IS NULL
            "#,
            params![title, content, word_count, updated_at, request.item_id],
        )
        .map_err(|error| format!("Could not update Canvas item: {error}"))?;

    if connection.changes() == 0 {
        return Err("Could not find that Vault item.".to_string());
    }

    let path = item_path(&connection, &request.item_id, title)?;
    let chunk_count = sync_item_chunks(
        &connection,
        &request.item_id,
        title,
        &current_item_type,
        &path,
        &content,
    )?;

    if chunk_count == 0 {
        clear_item_chunks(&connection, &request.item_id)?;
    }

    read_item_detail(&connection, &request.item_id)
}

#[tauri::command]
pub fn db_import_text(request: ImportTextRequest) -> CommandResult<ImportTextResponse> {
    let connection = open_project_database(&request.project_path)?;
    let content = normalize_text(&request.content);
    if content.trim().is_empty() {
        return Err("Import text is empty.".to_string());
    }
    let word_count = count_words(&content);
    if word_count > MAX_IMPORT_WORDS as usize {
        return Err(format!(
            "Import is limited to {MAX_IMPORT_WORDS} words per item. Split this file and import the next section separately."
        ));
    }

    let title = if request.title.trim().is_empty() {
        request
            .source_name
            .as_deref()
            .unwrap_or("Imported writing")
            .trim()
            .to_string()
    } else {
        request.title.trim().to_string()
    };

    let drawer_id = ensure_import_drawer(&connection)?;
    let item_id = format!("item_import_{}", timestamp_nanos());
    let now = timestamp();
    let sort_order = next_sort_order(&connection, "items", "drawer_id", &drawer_id)?;

    connection
        .execute(
            r#"
            INSERT INTO items (
              id, drawer_id, title, item_type, content, plain_text, word_count,
              source_kind, source_path, sort_order, created_at, updated_at
            )
            VALUES (?1, ?2, ?3, 'note', ?4, ?4, ?5, 'import', ?6, ?7, ?8, ?8)
            "#,
            params![
                item_id,
                drawer_id,
                title,
                content,
                word_count,
                request.source_name,
                sort_order,
                now
            ],
        )
        .map_err(|error| format!("Could not create imported Vault item: {error}"))?;

    let path = item_path(&connection, &item_id, &title)?;
    let created_chunks = sync_item_chunks(&connection, &item_id, &title, "note", &path, &content)?;
    let item = read_item_detail(&connection, &item_id)?;

    Ok(ImportTextResponse {
        item,
        progress_labels: import_progress_labels(),
        created_chunks,
    })
}

#[tauri::command]
pub fn db_archive_item(request: ItemArchiveRequest) -> CommandResult<VaultTreeResponse> {
    let connection = open_project_database(&request.project_path)?;
    clear_item_chunks(&connection, &request.item_id)?;

    connection
        .execute(
            "UPDATE items SET archived_at = ?1, updated_at = ?1 WHERE id = ?2 AND archived_at IS NULL",
            params![timestamp(), request.item_id],
        )
        .map_err(|error| format!("Could not archive Vault item: {error}"))?;

    if connection.changes() == 0 {
        return Err("Could not find that active Vault item to archive.".to_string());
    }

    crate::db::read_vault_tree(&connection)
}

#[tauri::command]
pub fn db_delete_item(request: ItemDeleteRequest) -> CommandResult<VaultTreeResponse> {
    let mut connection = open_project_database(&request.project_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("Could not start the item delete: {error}"))?;
    clear_item_chunks(&transaction, &request.item_id)?;

    // A Story Plan scene can link to this item. Drop the link, so the plan does
    // not point at an id that no longer exists. Keep this in the same
    // transaction as the delete: a failure must not leave the item without its
    // links.
    transaction
        .execute(
            "UPDATE story_scenes SET linked_item_id = NULL, updated_at = ?1 WHERE linked_item_id = ?2",
            params![timestamp(), request.item_id],
        )
        .map_err(|error| format!("Could not clear the item link from Story Plan scenes: {error}"))?;

    let deleted = transaction
        .execute("DELETE FROM items WHERE id = ?1", params![request.item_id])
        .map_err(|error| format!("Could not delete Vault item: {error}"))?;

    if deleted == 0 {
        return Err("Could not find that Vault item to delete.".to_string());
    }

    transaction
        .commit()
        .map_err(|error| format!("Could not save the item delete: {error}"))?;

    crate::db::read_vault_tree(&connection)
}

#[tauri::command]
pub fn db_create_vault_node(
    request: CreateVaultNodeRequest,
) -> CommandResult<CreateVaultNodeResponse> {
    let connection = open_project_database(&request.project_path)?;
    let now = timestamp();
    let node_type = request.node_type.trim().to_lowercase();
    let node_id = format!("{}_{}", node_type, timestamp_nanos());
    let name = request.name.trim().to_string();

    if name.is_empty() {
        return Err("Name is required.".to_string());
    }

    match node_type.as_str() {
        "wing" => {
            let sort_order: i64 = connection
                .query_row(
                    "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM wings",
                    [],
                    |row| row.get(0),
                )
                .map_err(|error| format!("Could not calculate wing sort order: {error}"))?;
            connection
                .execute(
                    r#"
                    INSERT INTO wings (id, name, description, sort_order, created_at, updated_at)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?5)
                    "#,
                    params![
                        node_id,
                        name,
                        request.description.unwrap_or_default(),
                        sort_order,
                        now
                    ],
                )
                .map_err(|error| format!("Could not create Vault wing: {error}"))?;
        }
        "hall" => {
            let parent_id = request.parent_id.ok_or("Wing ID is required for halls.")?;
            ensure_hierarchy_node(&connection, "wings", &parent_id, "wing")?;
            let sort_order = next_sort_order(&connection, "halls", "wing_id", &parent_id)?;
            connection
                .execute(
                    r#"
                    INSERT INTO halls (id, wing_id, name, description, sort_order, created_at, updated_at)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
                    "#,
                    params![node_id, parent_id, name, request.description.unwrap_or_default(), sort_order, now],
                )
                .map_err(|error| format!("Could not create Vault hall: {error}"))?;
        }
        "room" => {
            let parent_id = request.parent_id.ok_or("Hall ID is required for rooms.")?;
            ensure_hierarchy_node(&connection, "halls", &parent_id, "hall")?;
            let sort_order = next_sort_order(&connection, "rooms", "hall_id", &parent_id)?;
            connection
                .execute(
                    r#"
                    INSERT INTO rooms (id, hall_id, name, description, sort_order, created_at, updated_at)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
                    "#,
                    params![node_id, parent_id, name, request.description.unwrap_or_default(), sort_order, now],
                )
                .map_err(|error| format!("Could not create Vault room: {error}"))?;
        }
        "drawer" => {
            let parent_id = request
                .parent_id
                .ok_or("Room ID is required for drawers.")?;
            ensure_hierarchy_node(&connection, "rooms", &parent_id, "room")?;
            let sort_order = next_sort_order(&connection, "drawers", "room_id", &parent_id)?;
            connection
                .execute(
                    r#"
                    INSERT INTO drawers (id, room_id, name, description, sort_order, created_at, updated_at)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
                    "#,
                    params![node_id, parent_id, name, request.description.unwrap_or_default(), sort_order, now],
                )
                .map_err(|error| format!("Could not create Vault drawer: {error}"))?;
        }
        "item" => {
            let parent_id = request
                .parent_id
                .ok_or("Drawer ID is required for items.")?;
            ensure_hierarchy_node(&connection, "drawers", &parent_id, "drawer")?;
            let item_type = request
                .item_type
                .as_deref()
                .unwrap_or("note")
                .trim()
                .to_lowercase();
            let valid_types = [
                "chapter",
                "scene",
                "character",
                "location",
                "lore",
                "timeline",
                "faction",
                "research",
                "note",
            ];
            if !valid_types.contains(&item_type.as_str()) {
                return Err(format!(
                    "Invalid item type. Choose one of: {}",
                    valid_types.join(", ")
                ));
            }
            let sort_order = next_sort_order(&connection, "items", "drawer_id", &parent_id)?;
            connection
                .execute(
                    r#"
                    INSERT INTO items (
                        id, drawer_id, title, item_type, content, plain_text, word_count,
                        source_kind, sort_order, created_at, updated_at
                    )
                    VALUES (?1, ?2, ?3, ?4, '', '', 0, 'manual', ?5, ?6, ?6)
                    "#,
                    params![node_id, parent_id, name, item_type, sort_order, now],
                )
                .map_err(|error| format!("Could not create Vault item: {error}"))?;
        }
        _ => {
            return Err("Node type must be wing, hall, room, drawer, or item.".to_string());
        }
    }

    Ok(CreateVaultNodeResponse {
        id: node_id,
        node_type,
        tree: crate::db::read_vault_tree(&connection)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn create_node(
        project_path: &str,
        node_type: &str,
        name: &str,
        parent_id: Option<&str>,
        item_type: Option<&str>,
    ) -> String {
        db_create_vault_node(CreateVaultNodeRequest {
            project_path: project_path.to_string(),
            node_type: node_type.to_string(),
            parent_id: parent_id.map(str::to_string),
            name: name.to_string(),
            description: None,
            item_type: item_type.map(str::to_string),
        })
        .unwrap()
        .id
    }

    #[test]
    fn db_delete_item_removes_the_item_and_its_chunks() {
        let dir = std::env::temp_dir().join(format!(
            "grimoire_vault_delete_test_{}.grimoire",
            timestamp_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let metadata = crate::commands::load_or_create_metadata(&dir, "Delete Test").unwrap();
        crate::commands::initialise_database(&metadata, false).unwrap();
        let project_path = dir.to_string_lossy().to_string();

        let wing = create_node(&project_path, "wing", "Wing", None, None);
        let hall = create_node(&project_path, "hall", "Hall", Some(&wing), None);
        let room = create_node(&project_path, "room", "Room", Some(&hall), None);
        let drawer = create_node(&project_path, "drawer", "Drawer", Some(&room), None);
        let item = create_node(&project_path, "item", "Draft", Some(&drawer), Some("note"));

        {
            let connection = open_project_database(&project_path).unwrap();
            let now = timestamp();
            connection
                .execute(
                    "INSERT INTO item_chunks (id, item_id, chunk_index, text, word_count, start_offset, end_offset, created_at, updated_at) VALUES ('chunk_1', ?1, 0, 'Some text', 2, 0, 9, ?2, ?2)",
                    params![item, now],
                )
                .unwrap();
            connection
                .execute(
                    "INSERT INTO story_plans (id, project_name, logline, synopsis, status, created_at, updated_at) VALUES ('plan_1', 'Delete Test', NULL, NULL, 'draft', ?1, ?1)",
                    params![now],
                )
                .unwrap();
            connection
                .execute(
                    "INSERT INTO story_scenes (id, plan_id, title, setting, summary, linked_item_id, sort_order, created_at, updated_at) VALUES ('scene_1', 'plan_1', 'Scene', NULL, NULL, ?1, 0, ?2, ?2)",
                    params![item, now],
                )
                .unwrap();
        }

        let tree = db_delete_item(ItemDeleteRequest {
            project_path: project_path.clone(),
            item_id: item.clone(),
        })
        .unwrap();
        assert_eq!(tree.item_count, 0);

        let connection = open_project_database(&project_path).unwrap();
        let items: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM items WHERE id = ?1",
                params![item],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(items, 0);
        let chunks: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM item_chunks WHERE item_id = ?1",
                params![item],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(chunks, 0);
        let linked: Option<String> = connection
            .query_row(
                "SELECT linked_item_id FROM story_scenes WHERE id = 'scene_1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            linked, None,
            "a deleted item must not stay linked from a scene"
        );

        let err = db_delete_item(ItemDeleteRequest {
            project_path,
            item_id: item,
        })
        .unwrap_err();
        assert!(err.contains("Could not find that Vault item to delete"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
