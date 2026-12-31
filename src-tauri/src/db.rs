use crate::errors::CommandResult;
use crate::helpers::timestamp;
use crate::models::{
    BannedWord, SearchChunkResult, VaultDrawerNode, VaultHallNode, VaultItemDetail, VaultItemNode,
    VaultRoomNode, VaultTreeResponse, VaultWingNode, WardScanResponse,
};
use rusqlite::{params, Connection, Params};
use std::collections::HashMap;

// -- Re-exports used by vault.rs / wards.rs --

pub fn collect_named_rows<P>(
    connection: &Connection,
    query: &str,
    params: P,
) -> CommandResult<Vec<(String, String, Option<String>)>>
where
    P: Params,
{
    let mut statement = connection
        .prepare(query)
        .map_err(|error| format!("Could not prepare vault tree query: {error}"))?;
    let mapped = statement
        .query_map(params, |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .map_err(|error| format!("Could not query vault tree: {error}"))?;

    let mut rows = Vec::new();
    for row in mapped {
        rows.push(row.map_err(|error| format!("Could not read vault tree row: {error}"))?);
    }

    Ok(rows)
}

pub fn count_words(text: &str) -> i64 {
    text.split_whitespace().count() as i64
}

type NamedNode = (String, String, Option<String>);

struct RawVaultItem {
    id: String,
    title: String,
    item_type: String,
    content: Option<String>,
    word_count: i64,
}

fn collect_grouped_nodes(
    connection: &Connection,
    query: &str,
    kind: &str,
) -> CommandResult<HashMap<String, Vec<NamedNode>>> {
    let mut statement = connection
        .prepare(query)
        .map_err(|error| format!("Could not prepare vault {kind} query: {error}"))?;
    let mapped = statement
        .query_map([], |row| {
            Ok((row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?)))
        })
        .map_err(|error| format!("Could not query vault {kind}s: {error}"))?;

    let mut grouped: HashMap<String, Vec<NamedNode>> = HashMap::new();
    for row in mapped {
        let (parent_id, node): (String, NamedNode) =
            row.map_err(|error| format!("Could not read vault {kind} row: {error}"))?;
        grouped.entry(parent_id).or_default().push(node);
    }
    Ok(grouped)
}

fn collect_grouped_items(
    connection: &Connection,
) -> CommandResult<HashMap<String, Vec<RawVaultItem>>> {
    let mut statement = connection
        .prepare(
            r#"
            SELECT drawer_id, id, title, item_type, content, word_count
            FROM items
            WHERE archived_at IS NULL
            ORDER BY sort_order, title
            "#,
        )
        .map_err(|error| format!("Could not prepare item query: {error}"))?;

    let mapped = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                RawVaultItem {
                    id: row.get(1)?,
                    title: row.get(2)?,
                    item_type: row.get(3)?,
                    content: row.get(4)?,
                    word_count: row.get(5)?,
                },
            ))
        })
        .map_err(|error| format!("Could not query vault items: {error}"))?;

    let mut grouped: HashMap<String, Vec<RawVaultItem>> = HashMap::new();
    for row in mapped {
        let (drawer_id, item) =
            row.map_err(|error| format!("Could not read vault item: {error}"))?;
        grouped.entry(drawer_id).or_default().push(item);
    }
    Ok(grouped)
}

pub fn read_vault_tree(connection: &Connection) -> CommandResult<VaultTreeResponse> {
    let wing_rows = collect_named_rows(
        connection,
        "SELECT id, name, description FROM wings ORDER BY sort_order, name",
        [],
    )?;
    if wing_rows.is_empty() {
        return Ok(VaultTreeResponse {
            wings: Vec::new(),
            item_count: 0,
        });
    }

    let mut halls_by_wing = collect_grouped_nodes(
        connection,
        "SELECT wing_id, id, name, description FROM halls ORDER BY sort_order, name",
        "hall",
    )?;
    let mut rooms_by_hall = collect_grouped_nodes(
        connection,
        "SELECT hall_id, id, name, description FROM rooms ORDER BY sort_order, name",
        "room",
    )?;
    let mut drawers_by_room = collect_grouped_nodes(
        connection,
        "SELECT room_id, id, name, description FROM drawers ORDER BY sort_order, name",
        "drawer",
    )?;
    let mut items_by_drawer = collect_grouped_items(connection)?;

    let mut item_count = 0;
    let mut wings = Vec::with_capacity(wing_rows.len());

    for (wing_id, wing_name, wing_description) in wing_rows {
        let hall_rows = halls_by_wing.remove(&wing_id).unwrap_or_default();
        let mut halls = Vec::with_capacity(hall_rows.len());

        for (hall_id, hall_name, hall_description) in hall_rows {
            let room_rows = rooms_by_hall.remove(&hall_id).unwrap_or_default();
            let mut rooms = Vec::with_capacity(room_rows.len());

            for (room_id, room_name, room_description) in room_rows {
                let drawer_rows = drawers_by_room.remove(&room_id).unwrap_or_default();
                let mut drawers = Vec::with_capacity(drawer_rows.len());

                for (drawer_id, drawer_name, drawer_description) in drawer_rows {
                    let raw_items = items_by_drawer.remove(&drawer_id).unwrap_or_default();
                    item_count += raw_items.len();
                    let items = raw_items
                        .into_iter()
                        .map(|item| VaultItemNode {
                            id: item.id,
                            path: format!(
                                "{wing_name} / {hall_name} / {room_name} / {drawer_name} / {}",
                                item.title
                            ),
                            title: item.title,
                            item_type: item.item_type,
                            content: item.content,
                            word_count: item.word_count,
                        })
                        .collect();
                    drawers.push(VaultDrawerNode {
                        id: drawer_id,
                        name: drawer_name,
                        description: drawer_description,
                        items,
                    });
                }

                rooms.push(VaultRoomNode {
                    id: room_id,
                    name: room_name,
                    description: room_description,
                    drawers,
                });
            }

            halls.push(VaultHallNode {
                id: hall_id,
                name: hall_name,
                description: hall_description,
                rooms,
            });
        }

        wings.push(VaultWingNode {
            id: wing_id,
            name: wing_name,
            description: wing_description,
            halls,
        });
    }

    Ok(VaultTreeResponse { wings, item_count })
}

pub fn read_item_detail(connection: &Connection, item_id: &str) -> CommandResult<VaultItemDetail> {
    connection
        .query_row(
            r#"
            SELECT
              i.id,
              i.title,
              i.item_type,
              COALESCE(i.content, ''),
              COALESCE(i.plain_text, ''),
              i.word_count,
              i.updated_at,
              w.name,
              h.name,
              r.name,
              d.name
            FROM items i
            JOIN drawers d ON d.id = i.drawer_id
            JOIN rooms r ON r.id = d.room_id
            JOIN halls h ON h.id = r.hall_id
            JOIN wings w ON w.id = h.wing_id
            WHERE i.id = ?1
              AND i.archived_at IS NULL
            "#,
            params![item_id],
            |row| {
                let title: String = row.get(1)?;
                let wing: String = row.get(7)?;
                let hall: String = row.get(8)?;
                let room: String = row.get(9)?;
                let drawer: String = row.get(10)?;
                Ok(VaultItemDetail {
                    id: row.get(0)?,
                    title: title.clone(),
                    item_type: row.get(2)?,
                    content: row.get(3)?,
                    plain_text: row.get(4)?,
                    word_count: row.get(5)?,
                    updated_at: row.get(6)?,
                    path: format!("{wing} / {hall} / {room} / {drawer} / {title}"),
                })
            },
        )
        .map_err(|error| format!("Could not read Canvas item: {error}"))
}

pub fn item_path(connection: &Connection, item_id: &str, title: &str) -> CommandResult<String> {
    connection
        .query_row(
            r#"
            SELECT w.name, h.name, r.name, d.name
            FROM items i
            JOIN drawers d ON d.id = i.drawer_id
            JOIN rooms r ON r.id = d.room_id
            JOIN halls h ON h.id = r.hall_id
            JOIN wings w ON w.id = h.wing_id
            WHERE i.id = ?1
              AND i.archived_at IS NULL
            "#,
            params![item_id],
            |row| {
                let wing: String = row.get(0)?;
                let hall: String = row.get(1)?;
                let room: String = row.get(2)?;
                let drawer: String = row.get(3)?;
                Ok(format!("{wing} / {hall} / {room} / {drawer} / {title}"))
            },
        )
        .map_err(|error| format!("Could not resolve vault path: {error}"))
}

pub fn item_type(connection: &Connection, item_id: &str) -> CommandResult<String> {
    connection
        .query_row(
            "SELECT item_type FROM items WHERE id = ?1 AND archived_at IS NULL",
            params![item_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("Could not resolve item type: {error}"))
}

pub fn ensure_import_drawer(connection: &Connection) -> CommandResult<String> {
    let now = timestamp();
    connection
        .execute(
            r#"
            INSERT OR IGNORE INTO wings (id, name, description, sort_order, created_at, updated_at)
            VALUES ('wing_imports', 'The Vault', 'Imported writing and notes', 99, ?1, ?1)
            "#,
            params![now],
        )
        .map_err(|error| format!("Could not prepare import wing: {error}"))?;
    connection
        .execute(
            r#"
            INSERT OR IGNORE INTO halls (id, wing_id, name, description, sort_order, created_at, updated_at)
            VALUES ('hall_feed', 'wing_imports', 'Feed', 'Material brought into the vault', 0, ?1, ?1)
            "#,
            params![now],
        )
        .map_err(|error| format!("Could not prepare import hall: {error}"))?;
    connection
        .execute(
            r#"
            INSERT OR IGNORE INTO rooms (id, hall_id, name, description, sort_order, created_at, updated_at)
            VALUES ('room_imports', 'hall_feed', 'Imports', 'Text and Markdown imports', 0, ?1, ?1)
            "#,
            params![now],
        )
        .map_err(|error| format!("Could not prepare import room: {error}"))?;
    connection
        .execute(
            r#"
            INSERT OR IGNORE INTO drawers (id, room_id, name, description, sort_order, created_at, updated_at)
            VALUES ('drawer_imported_text', 'room_imports', 'Imported Text', 'Newly imported writing', 0, ?1, ?1)
            "#,
            params![now],
        )
        .map_err(|error| format!("Could not prepare import drawer: {error}"))?;
    Ok("drawer_imported_text".to_string())
}

pub fn next_sort_order(
    connection: &Connection,
    table: &str,
    parent_column: &str,
    parent_id: &str,
) -> CommandResult<i64> {
    let query = match (table, parent_column) {
        ("halls", "wing_id") => {
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM halls WHERE wing_id = ?1"
        }
        ("rooms", "hall_id") => {
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM rooms WHERE hall_id = ?1"
        }
        ("drawers", "room_id") => {
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM drawers WHERE room_id = ?1"
        }
        ("items", "drawer_id") => {
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM items WHERE drawer_id = ?1"
        }
        ("story_scenes", "plan_id") => {
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM story_scenes WHERE plan_id = ?1"
        }
        ("story_beats", "scene_id") => {
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM story_beats WHERE scene_id = ?1"
        }
        _ => {
            return Err(format!(
                "Invalid table or parent column for sort order calculation: {table}.{parent_column}"
            ))
        }
    };

    connection
        .query_row(query, params![parent_id], |row| row.get(0))
        .map_err(|error| format!("Could not calculate sort order: {error}"))
}

pub fn clear_item_chunks(connection: &Connection, item_id: &str) -> CommandResult<()> {
    connection
        .execute(
            "DELETE FROM item_chunks_fts WHERE item_id = ?1",
            params![item_id],
        )
        .map_err(|error| format!("Could not clear search index: {error}"))?;
    connection
        .execute(
            "DELETE FROM item_chunks WHERE item_id = ?1",
            params![item_id],
        )
        .map_err(|error| format!("Could not clear item chunks: {error}"))?;
    Ok(())
}

pub fn sync_item_chunks(
    connection: &Connection,
    item_id: &str,
    title: &str,
    item_type: &str,
    vault_path: &str,
    text: &str,
) -> CommandResult<usize> {
    let chunks = chunk_text(text, 240);
    let now = timestamp();

    connection
        .execute_batch("SAVEPOINT sync_item_chunks;")
        .map_err(|error| format!("Could not start chunk sync transaction: {error}"))?;

    let result = (|| {
        clear_item_chunks(connection, item_id)?;
        if chunks.is_empty() {
            return Ok(0);
        }

        let mut chunk_stmt = connection
            .prepare(
                r#"
                INSERT INTO item_chunks (
                  id, item_id, chunk_index, text, word_count, start_offset,
                  end_offset, created_at, updated_at
                )
                VALUES (?1, ?2, ?3, ?4, ?5, NULL, NULL, ?6, ?6)
                "#,
            )
            .map_err(|error| format!("Could not prepare item chunk insert: {error}"))?;
        let mut fts_stmt = connection
            .prepare(
                r#"
                INSERT INTO item_chunks_fts (
                  chunk_id, item_id, title, item_type, vault_path, text
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                "#,
            )
            .map_err(|error| format!("Could not prepare search index insert: {error}"))?;

        for (index, chunk) in chunks.iter().enumerate() {
            let chunk_id = format!("{item_id}_chunk_{index}");
            chunk_stmt
                .execute(params![
                    chunk_id,
                    item_id,
                    index as i64,
                    chunk,
                    count_words(chunk),
                    now
                ])
                .map_err(|error| format!("Could not write item chunk: {error}"))?;
            fts_stmt
                .execute(params![
                    chunk_id, item_id, title, item_type, vault_path, chunk
                ])
                .map_err(|error| format!("Could not update search index: {error}"))?;
        }

        Ok(chunks.len())
    })();

    match result {
        Ok(count) => {
            connection
                .execute_batch("RELEASE SAVEPOINT sync_item_chunks;")
                .map_err(|error| format!("Could not commit chunk sync: {error}"))?;
            Ok(count)
        }
        Err(error) => {
            let _ = connection.execute_batch(
                "ROLLBACK TO SAVEPOINT sync_item_chunks; RELEASE SAVEPOINT sync_item_chunks;",
            );
            Err(error)
        }
    }
}

pub fn read_banned_words(connection: &Connection) -> CommandResult<Vec<BannedWord>> {
    let mut statement = connection
        .prepare("SELECT id, value, severity, is_default FROM banned_words ORDER BY is_default DESC, value")
        .map_err(|error| format!("Could not prepare ward list: {error}"))?;
    let mapped = statement
        .query_map([], |row| {
            let is_default: i64 = row.get(3)?;
            Ok(BannedWord {
                id: row.get(0)?,
                value: row.get(1)?,
                severity: row.get(2)?,
                is_default: is_default == 1,
            })
        })
        .map_err(|error| format!("Could not query ward list: {error}"))?;
    let mut words = Vec::new();
    for word in mapped {
        words.push(word.map_err(|error| format!("Could not read ward phrase: {error}"))?);
    }
    Ok(words)
}

// -- Internal helpers for chat_with_vault orchestration --

pub fn fts_query_terms(query: &str) -> CommandResult<String> {
    let mut terms: Vec<String> = Vec::new();
    for raw in query.split_whitespace() {
        let trimmed = raw.trim_matches(|c: char| !c.is_alphanumeric());
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.chars().all(|c| c.is_alphanumeric()) {
            // Plain word: prefix search is safe and broadens recall.
            terms.push(format!("{trimmed}*"));
        } else {
            // Internal punctuation (O'Connor, Mary-Jane, Dr.) is FTS5 syntax.
            // Quote the whole term as an exact phrase — prefix wildcards
            // cannot combine with quoted phrases, and exact matches are what
            // a punctuated name wants anyway. Embedded quotes are doubled.
            let escaped = trimmed.replace('"', "\"\"");
            terms.push(format!("\"{escaped}\""));
        }
    }
    if terms.is_empty() {
        return Err("Query is empty.".to_string());
    }
    Ok(terms.join(" "))
}

/// Vault search for the Co-Writer, which passes the question as written.
pub fn search_chunks_internal(
    connection: &Connection,
    query: &str,
    limit: i64,
) -> CommandResult<Vec<SearchChunkResult>> {
    let fts_query = match crate::commands::search::fts_query_broad(query) {
        Ok(terms) => terms,
        Err(_) => return Ok(Vec::new()),
    };
    let limit = limit.clamp(1, 24);
    let mut statement = connection
        .prepare(
            r#"
            SELECT
              chunk_id,
              item_id,
              title,
              item_type,
              vault_path,
              text,
              bm25(item_chunks_fts) AS rank
            FROM item_chunks_fts
            WHERE item_chunks_fts MATCH ?1
            ORDER BY rank
            LIMIT ?2
            "#,
        )
        .map_err(|error| format!("Could not prepare Vault search: {error}"))?;

    let mapped = statement
        .query_map(params![fts_query, limit], |row| {
            let raw_score: f64 = row.get(6)?;
            let score = 0.0 - raw_score;
            Ok(SearchChunkResult {
                chunk_id: row.get(0)?,
                item_id: row.get(1)?,
                title: row.get(2)?,
                item_type: row.get(3)?,
                vault_path: row.get(4)?,
                snippet: row.get(5)?,
                score,
                confidence: crate::llm::confidence_for_score(score),
            })
        })
        .map_err(|error| format!("Could not search Vault chunks: {error}"))?;

    let mut results = Vec::new();
    for result in mapped {
        results.push(result.map_err(|error| format!("Could not read search result: {error}"))?);
    }
    Ok(results)
}

pub fn scan_wards_internal(connection: &Connection, text: &str) -> CommandResult<WardScanResponse> {
    let words = read_banned_words(connection)?;
    Ok(crate::llm::scan_wards(&words, text))
}

/// FTS5 search restricted to Vault `character` items. The limit is applied
/// AFTER the item-type filter, so manuscript/note chunks that mention a name
/// can never crowd out the actual character sheet (Codex catch on PR #25).
pub fn search_character_chunks_internal(
    connection: &Connection,
    query: &str,
    limit: i64,
) -> CommandResult<Vec<SearchChunkResult>> {
    let fts_query = match fts_query_terms(query) {
        Ok(terms) => terms,
        Err(_) => return Ok(Vec::new()),
    };
    let limit = limit.clamp(1, 24);
    let mut statement = connection
        .prepare(
            r#"
            SELECT
              chunk_id,
              item_id,
              title,
              item_type,
              vault_path,
              text,
              bm25(item_chunks_fts) AS rank
            FROM item_chunks_fts
            WHERE item_chunks_fts MATCH ?1
              AND item_type = 'character'
            ORDER BY rank
            LIMIT ?2
            "#,
        )
        .map_err(|error| format!("Could not prepare character search: {error}"))?;

    let mapped = statement
        .query_map(params![fts_query, limit], |row| {
            let raw_score: f64 = row.get(6)?;
            let score = 0.0 - raw_score;
            Ok(SearchChunkResult {
                chunk_id: row.get(0)?,
                item_id: row.get(1)?,
                title: row.get(2)?,
                item_type: row.get(3)?,
                vault_path: row.get(4)?,
                snippet: row.get(5)?,
                score,
                confidence: crate::llm::confidence_for_score(score),
            })
        })
        .map_err(|error| format!("Could not search character chunks: {error}"))?;

    let mut results = Vec::new();
    for result in mapped {
        results.push(result.map_err(|error| format!("Could not read search result: {error}"))?);
    }
    Ok(results)
}

pub const MAX_IMPORT_WORDS: i64 = 10_000;

pub fn chunk_text(text: &str, max_words: usize) -> Vec<String> {
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.is_empty() {
        return Vec::new();
    }

    words
        .chunks(max_words.max(1))
        .map(|chunk| chunk.join(" "))
        .collect()
}

pub fn ensure_hierarchy_node(
    connection: &Connection,
    table: &str,
    id: &str,
    label: &str,
) -> CommandResult<()> {
    let query = match table {
        "wings" => "SELECT COUNT(*) FROM wings WHERE id = ?1",
        "halls" => "SELECT COUNT(*) FROM halls WHERE id = ?1",
        "rooms" => "SELECT COUNT(*) FROM rooms WHERE id = ?1",
        "drawers" => "SELECT COUNT(*) FROM drawers WHERE id = ?1",
        _ => return Err(format!("Invalid hierarchy table: {table}")),
    };

    let count: i64 = connection
        .query_row(query, params![id], |row| row.get(0))
        .map_err(|error| format!("Could not verify parent {label}: {error}"))?;
    if count == 0 {
        return Err(format!("Parent {label} not found."));
    }
    Ok(())
}

pub fn import_progress_labels() -> Vec<String> {
    vec![
        "Reading the bones".to_string(),
        "Distilling word essence".to_string(),
        "Mapping canon traces".to_string(),
        "Stocking the Vault".to_string(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_db() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        crate::commands::schema::run_migrations(&mut conn).unwrap();
        conn
    }

    fn insert_test_wing(conn: &Connection, id: &str, name: &str) {
        conn.execute(
            "INSERT INTO wings (id, name, description, sort_order, created_at, updated_at) VALUES (?1, ?2, NULL, 0, '', '')",
            params![id, name],
        )
        .unwrap();
    }

    fn insert_test_hall(conn: &Connection, id: &str, wing_id: &str, name: &str) {
        conn.execute(
            "INSERT INTO halls (id, wing_id, name, description, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, NULL, 0, '', '')",
            params![id, wing_id, name],
        )
        .unwrap();
    }

    fn insert_test_room(conn: &Connection, id: &str, hall_id: &str, name: &str) {
        conn.execute(
            "INSERT INTO rooms (id, hall_id, name, description, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, NULL, 0, '', '')",
            params![id, hall_id, name],
        )
        .unwrap();
    }

    fn insert_test_drawer(conn: &Connection, id: &str, room_id: &str, name: &str) {
        conn.execute(
            "INSERT INTO drawers (id, room_id, name, description, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, NULL, 0, '', '')",
            params![id, room_id, name],
        )
        .unwrap();
    }

    fn insert_test_item(
        conn: &Connection,
        id: &str,
        drawer_id: &str,
        title: &str,
        item_type: &str,
    ) {
        conn.execute(
            "INSERT INTO items (id, drawer_id, title, item_type, content, plain_text, word_count, memory_enabled, source_kind, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, '', '', 0, 1, 'manual', 0, '', '')",
            params![id, drawer_id, title, item_type],
        )
        .unwrap();
    }

    #[test]
    fn count_words_empty_string() {
        assert_eq!(count_words(""), 0);
        assert_eq!(count_words("   "), 0);
    }

    #[test]
    fn count_words_simple() {
        assert_eq!(count_words("hello world"), 2);
        assert_eq!(count_words("one two three four five"), 5);
    }

    #[test]
    fn chunk_text_respects_max_words() {
        let text = "one two three four five six seven eight nine ten";
        let chunks = chunk_text(text, 3);
        assert!(chunks.len() >= 3);
        for chunk in &chunks {
            let word_count = chunk.split_whitespace().count();
            assert!(word_count <= 3, "chunk has {word_count} words: {chunk}");
        }
    }

    #[test]
    fn chunk_text_single_word() {
        let chunks = chunk_text("hello", 5);
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0], "hello");
    }

    #[test]
    fn read_vault_tree_empty_db() {
        let conn = test_db();
        let tree = read_vault_tree(&conn).unwrap();
        assert_eq!(tree.wings.len(), 0);
        assert_eq!(tree.item_count, 0);
    }

    #[test]
    fn read_vault_tree_with_hierarchy() {
        let conn = test_db();
        insert_test_wing(&conn, "w1", "Act One");
        insert_test_hall(&conn, "h1", "w1", "Characters");
        insert_test_room(&conn, "r1", "h1", "Protagonists");
        insert_test_drawer(&conn, "d1", "r1", "Main Cast");
        insert_test_item(&conn, "i1", "d1", "Alice", "character");
        insert_test_item(&conn, "i2", "d1", "Bob", "character");

        let tree = read_vault_tree(&conn).unwrap();
        assert_eq!(tree.wings.len(), 1);
        assert_eq!(tree.item_count, 2);
        assert_eq!(tree.wings[0].name, "Act One");
        assert_eq!(tree.wings[0].halls.len(), 1);
        assert_eq!(tree.wings[0].halls[0].rooms.len(), 1);
        assert_eq!(tree.wings[0].halls[0].rooms[0].drawers.len(), 1);
        assert_eq!(tree.wings[0].halls[0].rooms[0].drawers[0].items.len(), 2);
        assert_eq!(
            tree.wings[0].halls[0].rooms[0].drawers[0].items[0].title,
            "Alice"
        );
        assert_eq!(
            tree.wings[0].halls[0].rooms[0].drawers[0].items[1].title,
            "Bob"
        );
    }

    #[test]
    fn read_vault_tree_preserves_order_and_skips_archived_items() {
        let conn = test_db();
        insert_test_wing(&conn, "w2", "Beta");
        insert_test_wing(&conn, "w1", "Alpha");
        insert_test_hall(&conn, "h1", "w1", "Hall A");
        insert_test_room(&conn, "r1", "h1", "Room A");
        insert_test_drawer(&conn, "d1", "r1", "Drawer A");
        insert_test_item(&conn, "i_z", "d1", "Zeta", "note");
        insert_test_item(&conn, "i_a", "d1", "Alpha", "note");
        conn.execute(
            "INSERT INTO items (id, drawer_id, title, item_type, content, plain_text, word_count, memory_enabled, source_kind, sort_order, created_at, updated_at, archived_at) VALUES ('i_arch', 'd1', 'Archived', 'note', '', '', 0, 1, 'manual', 0, '', '', '2026-01-01')",
            [],
        )
        .unwrap();

        let tree = read_vault_tree(&conn).unwrap();
        assert_eq!(tree.wings.len(), 2);
        assert_eq!(tree.wings[0].name, "Alpha");
        assert_eq!(tree.wings[1].name, "Beta");
        assert_eq!(tree.item_count, 2);
        let items = &tree.wings[0].halls[0].rooms[0].drawers[0].items;
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Alpha");
        assert_eq!(items[0].path, "Alpha / Hall A / Room A / Drawer A / Alpha");
        assert_eq!(items[1].title, "Zeta");
    }

    #[test]
    fn read_item_detail_existing() {
        let conn = test_db();
        insert_test_wing(&conn, "w1", "Wing");
        insert_test_hall(&conn, "h1", "w1", "Hall");
        insert_test_room(&conn, "r1", "h1", "Room");
        insert_test_drawer(&conn, "d1", "r1", "Drawer");
        conn.execute(
            "INSERT INTO items (id, drawer_id, title, item_type, content, plain_text, word_count, memory_enabled, source_kind, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'body text', 'body text', 2, 1, 'manual', 0, '', '')",
            params!["i1", "d1", "Test Item", "note"],
        )
        .unwrap();

        let detail = read_item_detail(&conn, "i1").unwrap();
        assert_eq!(detail.id, "i1");
        assert_eq!(detail.title, "Test Item");
        assert_eq!(detail.content, "body text");
        assert_eq!(detail.word_count, 2);
    }

    #[test]
    fn read_item_detail_not_found() {
        let conn = test_db();
        let result = read_item_detail(&conn, "nonexistent");
        assert!(result.is_err());
    }

    #[test]
    fn next_sort_order_empty_table() {
        let conn = test_db();
        insert_test_wing(&conn, "w1", "Wing");
        insert_test_hall(&conn, "h1", "w1", "Hall");
        insert_test_room(&conn, "r1", "h1", "Room");

        let order = next_sort_order(&conn, "drawers", "room_id", "r1").unwrap();
        assert_eq!(order, 0);
    }

    #[test]
    fn next_sort_order_all_allowed_pairs() {
        let conn = test_db();
        insert_test_wing(&conn, "w1", "Wing");
        insert_test_hall(&conn, "h1", "w1", "Hall");
        insert_test_room(&conn, "r1", "h1", "Room");
        insert_test_drawer(&conn, "d1", "r1", "Drawer 1");

        assert_eq!(next_sort_order(&conn, "halls", "wing_id", "w1").unwrap(), 1);
        assert_eq!(next_sort_order(&conn, "rooms", "hall_id", "h1").unwrap(), 1);
        assert_eq!(
            next_sort_order(&conn, "drawers", "room_id", "r1").unwrap(),
            1
        );
        assert_eq!(
            next_sort_order(&conn, "items", "drawer_id", "d1").unwrap(),
            0
        );
        assert_eq!(
            next_sort_order(&conn, "story_scenes", "plan_id", "p1").unwrap(),
            0
        );
        assert_eq!(
            next_sort_order(&conn, "story_beats", "scene_id", "s1").unwrap(),
            0
        );
    }

    #[test]
    fn next_sort_order_increments() {
        let conn = test_db();
        insert_test_wing(&conn, "w1", "Wing");
        insert_test_hall(&conn, "h1", "w1", "Hall");
        insert_test_room(&conn, "r1", "h1", "Room");
        insert_test_drawer(&conn, "d1", "r1", "Drawer 1");

        let order = next_sort_order(&conn, "drawers", "room_id", "r1").unwrap();
        assert_eq!(order, 1);
    }

    #[test]
    fn ensure_hierarchy_node_existing() {
        let conn = test_db();
        insert_test_wing(&conn, "w1", "Wing");

        let result = ensure_hierarchy_node(&conn, "wings", "w1", "wing");
        assert!(result.is_ok());
    }

    #[test]
    fn ensure_hierarchy_node_missing() {
        let conn = test_db();
        let result = ensure_hierarchy_node(&conn, "wings", "nonexistent", "wing");
        assert!(result.is_err());
    }

    #[test]
    fn ensure_hierarchy_node_invalid_table() {
        let conn = test_db();
        let result = ensure_hierarchy_node(&conn, "sqlite_master", "w1", "wing");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Invalid hierarchy table"));

        let injection_attempt = "wings; DROP TABLE wings; --";
        let result_injection = ensure_hierarchy_node(&conn, injection_attempt, "w1", "wing");
        assert!(result_injection.is_err());
        assert!(result_injection
            .unwrap_err()
            .contains("Invalid hierarchy table"));
    }

    #[test]
    fn next_sort_order_invalid_table() {
        let conn = test_db();
        let result = next_sort_order(&conn, "wings", "id", "w1");
        assert!(result.is_err());
        assert!(result
            .unwrap_err()
            .contains("Invalid table or parent column"));

        let injection_attempt = "drawers; DROP TABLE drawers; --";
        let result_injection = next_sort_order(&conn, injection_attempt, "room_id", "r1");
        assert!(result_injection.is_err());
        assert!(result_injection
            .unwrap_err()
            .contains("Invalid table or parent column"));
    }

    #[test]
    fn read_banned_words_empty() {
        let conn = test_db();
        let words = read_banned_words(&conn).unwrap();
        assert_eq!(words.len(), 0);
    }

    #[test]
    fn scan_banned_words_finds_hits() {
        let words = vec![
            BannedWord {
                id: "1".to_string(),
                value: "slay".to_string(),
                severity: "block".to_string(),
                is_default: true,
            },
            BannedWord {
                id: "2".to_string(),
                value: "kill".to_string(),
                severity: "warn".to_string(),
                is_default: true,
            },
        ];

        let result = crate::llm::scan_wards(&words, "The hero will slay the dragon");
        assert_eq!(result.hits.len(), 1);
        assert_eq!(result.hits[0].value, "slay");
        assert_eq!(result.hits[0].severity, "block");
    }

    #[test]
    fn scan_banned_words_no_hits() {
        let words = vec![BannedWord {
            id: "1".to_string(),
            value: "slay".to_string(),
            severity: "block".to_string(),
            is_default: true,
        }];

        let result = crate::llm::scan_wards(&words, "The hero walked through the garden");
        assert_eq!(result.hits.len(), 0);
    }

    #[test]
    fn clear_and_sync_item_chunks() {
        let conn = test_db();
        insert_test_wing(&conn, "w1", "Wing");
        insert_test_hall(&conn, "h1", "w1", "Hall");
        insert_test_room(&conn, "r1", "h1", "Room");
        insert_test_drawer(&conn, "d1", "r1", "Drawer");
        insert_test_item(&conn, "i1", "d1", "Item", "note");

        // Insert a chunk manually
        conn.execute(
            "INSERT INTO item_chunks (id, item_id, chunk_index, text, word_count, start_offset, end_offset, created_at, updated_at) VALUES (?1, ?2, 0, 'chunk text', 2, 0, 10, '', '')",
            params!["c1", "i1"],
        )
        .unwrap();

        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM item_chunks WHERE item_id = 'i1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);

        clear_item_chunks(&conn, "i1").unwrap();

        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM item_chunks WHERE item_id = 'i1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);

        let long_text = (0..300)
            .map(|idx| format!("word{idx}"))
            .collect::<Vec<_>>()
            .join(" ");
        let synced = sync_item_chunks(
            &conn,
            "i1",
            "Item",
            "note",
            "Wing / Hall / Room / Drawer / Item",
            &long_text,
        )
        .unwrap();
        assert_eq!(synced, 2);

        let fts_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM item_chunks_fts WHERE item_id = 'i1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(fts_count, 2);

        let cleared = sync_item_chunks(
            &conn,
            "i1",
            "Item",
            "note",
            "Wing / Hall / Room / Drawer / Item",
            "   ",
        )
        .unwrap();
        assert_eq!(cleared, 0);
        let remaining: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM item_chunks WHERE item_id = 'i1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining, 0);
    }

    #[test]
    fn fts_query_terms_quotes_internal_punctuation() {
        assert_eq!(fts_query_terms("O'Connor").unwrap(), "\"O'Connor\"");
        assert_eq!(fts_query_terms("Mary-Jane").unwrap(), "\"Mary-Jane\"");
        assert_eq!(fts_query_terms("plain").unwrap(), "plain*");
    }

    #[test]
    fn character_search_filters_before_limit() {
        let conn = test_db();
        // FTS rows do not require the item FK, so this isolates query ordering.
        for (index, item_type) in [
            ("note", "note"),
            ("chapter", "chapter"),
            ("character", "character"),
        ] {
            conn.execute(
                "INSERT INTO item_chunks_fts (chunk_id, item_id, title, item_type, vault_path, text) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    format!("chunk_{index}"),
                    format!("item_{index}"),
                    format!("Mara {item_type}"),
                    item_type,
                    format!("Vault / {item_type}"),
                    "Mara has a secret.",
                ],
            )
            .unwrap();
        }

        let results = search_character_chunks_internal(&conn, "Mara", 1).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].item_type, "character");
    }

    #[test]
    fn import_progress_labels_nonempty() {
        let labels = import_progress_labels();
        assert_eq!(labels.len(), 4);
        assert!(labels.iter().all(|l| !l.is_empty()));
    }

    #[test]
    fn a_question_finds_the_best_matching_note() {
        let conn = test_db();
        for (id, title, text) in [
            ("other", "Harbour", "The old harbour was empty in winter."),
            ("match", "Old Chapter", "Written in beta one."),
        ] {
            conn.execute(
                "INSERT INTO item_chunks_fts (chunk_id, item_id, title, item_type, vault_path, text) VALUES (?1, ?1, ?2, 'note', 'Vault', ?3)",
                params![id, title, text],
            )
            .unwrap();
        }
        let found =
            search_chunks_internal(&conn, "Which beta was Old Chapter written in?", 5).unwrap();
        assert_eq!(found[0].item_id, "match");
    }

    #[test]
    fn internal_search_helpers_return_empty_for_symbol_queries() {
        let conn = test_db();
        let chunks = search_chunks_internal(&conn, "???", 5).unwrap();
        assert!(chunks.is_empty());

        let char_chunks = search_character_chunks_internal(&conn, ":)", 5).unwrap();
        assert!(char_chunks.is_empty());
    }
}
