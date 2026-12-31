use super::*;
use crate::db::next_sort_order;
use crate::helpers::{timestamp, timestamp_nanos};

const VALID_BEAT_TYPES: [&str; 6] = [
    "action",
    "dialogue",
    "revelation",
    "conflict",
    "transition",
    "other",
];

const VALID_PLAN_STATUSES: [&str; 5] = ["draft", "outline", "drafting", "revision", "done"];

// ── Read helpers ──

pub(crate) fn read_plan(connection: &Connection, plan_id: &str) -> CommandResult<StoryPlan> {
    connection
        .query_row(
            r#"
            SELECT id, project_name, logline, synopsis, status, created_at, updated_at
            FROM story_plans WHERE id = ?1
            "#,
            params![plan_id],
            |row| {
                Ok(StoryPlan {
                    id: row.get(0)?,
                    project_name: row.get(1)?,
                    logline: row.get(2)?,
                    synopsis: row.get(3)?,
                    status: row.get(4)?,
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            },
        )
        .map_err(|_| "Could not find that story plan.".to_string())
}

pub(crate) fn read_scenes(
    connection: &Connection,
    plan_id: &str,
) -> CommandResult<Vec<StoryScene>> {
    let mut statement = connection
        .prepare(
            r#"
            SELECT id, plan_id, title, setting, summary, linked_item_id, sort_order, created_at, updated_at
            FROM story_scenes WHERE plan_id = ?1 ORDER BY sort_order ASC
            "#,
        )
        .map_err(|error| format!("Could not read story scenes: {error}"))?;

    let rows = statement
        .query_map(params![plan_id], |row| {
            Ok(StoryScene {
                id: row.get(0)?,
                plan_id: row.get(1)?,
                title: row.get(2)?,
                setting: row.get(3)?,
                summary: row.get(4)?,
                linked_item_id: row.get(5)?,
                sort_order: row.get(6)?,
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
            })
        })
        .map_err(|error| format!("Could not read story scenes: {error}"))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Could not read story scenes: {error}"))
}

fn row_to_story_beat(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoryBeat> {
    let characters_json: Option<String> = row.get(4)?;
    let locked_int: i64 = row.get(5)?;
    Ok(StoryBeat {
        id: row.get(0)?,
        scene_id: row.get(1)?,
        beat_type: row.get(2)?,
        content: row.get(3)?,
        characters: characters_json
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Vec<String>>(raw).ok()),
        locked: locked_int != 0,
        sort_order: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

pub(crate) fn read_beats(connection: &Connection, scene_id: &str) -> CommandResult<Vec<StoryBeat>> {
    let mut statement = connection
        .prepare(
            r#"
            SELECT id, scene_id, beat_type, content, characters, locked, sort_order, created_at, updated_at
            FROM story_beats WHERE scene_id = ?1 ORDER BY sort_order ASC
            "#,
        )
        .map_err(|error| format!("Could not read story beats: {error}"))?;

    let rows = statement
        .query_map(params![scene_id], row_to_story_beat)
        .map_err(|error| format!("Could not read story beats: {error}"))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Could not read story beats: {error}"))
}

fn read_plan_beats(
    connection: &Connection,
    plan_id: &str,
) -> CommandResult<std::collections::HashMap<String, Vec<StoryBeat>>> {
    let mut statement = connection
        .prepare(
            r#"
            SELECT b.id, b.scene_id, b.beat_type, b.content, b.characters, b.locked, b.sort_order, b.created_at, b.updated_at
            FROM story_beats b
            JOIN story_scenes s ON s.id = b.scene_id
            WHERE s.plan_id = ?1
            ORDER BY b.sort_order ASC
            "#,
        )
        .map_err(|error| format!("Could not read story beats: {error}"))?;

    let rows = statement
        .query_map(params![plan_id], row_to_story_beat)
        .map_err(|error| format!("Could not read story beats: {error}"))?;

    let mut by_scene: std::collections::HashMap<String, Vec<StoryBeat>> =
        std::collections::HashMap::new();
    for row in rows {
        let beat = row.map_err(|error| format!("Could not read story beats: {error}"))?;
        by_scene
            .entry(beat.scene_id.clone())
            .or_default()
            .push(beat);
    }
    Ok(by_scene)
}

pub(crate) fn read_plan_detail(
    connection: &Connection,
    plan_id: &str,
) -> CommandResult<StoryPlanDetail> {
    let plan = read_plan(connection, plan_id)?;
    let scenes = read_scenes(connection, plan_id)?;
    let mut beats_by_scene = if scenes.is_empty() {
        std::collections::HashMap::new()
    } else {
        read_plan_beats(connection, plan_id)?
    };
    let mut scenes_with_beats = Vec::with_capacity(scenes.len());
    for scene in scenes {
        let beats = beats_by_scene.remove(&scene.id).unwrap_or_default();
        scenes_with_beats.push(StorySceneWithBeats { scene, beats });
    }
    Ok(StoryPlanDetail {
        plan,
        scenes: scenes_with_beats,
    })
}

/// Every plan with its scenes and beats, newest first. The project export
/// writes this, so a copy keeps the Story Plan (#142).
pub(crate) fn read_all_plan_details(
    connection: &Connection,
) -> CommandResult<Vec<StoryPlanDetail>> {
    let mut statement = connection
        .prepare("SELECT id FROM story_plans ORDER BY updated_at DESC")
        .map_err(|error| format!("Could not read story plans: {error}"))?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| format!("Could not read story plans: {error}"))?;

    let mut details = Vec::new();
    for row in rows {
        let plan_id = row.map_err(|error| format!("Could not read story plans: {error}"))?;
        details.push(read_plan_detail(connection, &plan_id)?);
    }
    Ok(details)
}

fn plan_id_for_scene(connection: &Connection, scene_id: &str) -> CommandResult<String> {
    connection
        .query_row(
            "SELECT plan_id FROM story_scenes WHERE id = ?1",
            params![scene_id],
            |row| row.get(0),
        )
        .map_err(|_| "Could not find that story scene.".to_string())
}

fn scene_id_for_beat(connection: &Connection, beat_id: &str) -> CommandResult<String> {
    connection
        .query_row(
            "SELECT scene_id FROM story_beats WHERE id = ?1",
            params![beat_id],
            |row| row.get(0),
        )
        .map_err(|_| "Could not find that story beat.".to_string())
}

fn characters_to_json(characters: Option<Vec<String>>) -> CommandResult<Option<String>> {
    match characters {
        Some(names) => {
            let trimmed: Vec<String> = names
                .into_iter()
                .map(|name| name.trim().to_string())
                .filter(|name| !name.is_empty())
                .collect();
            if trimmed.is_empty() {
                return Ok(None);
            }
            serde_json::to_string(&trimmed)
                .map(Some)
                .map_err(|error| format!("Could not encode beat characters: {error}"))
        }
        None => Ok(None),
    }
}

fn validate_beat_type(beat_type: &str) -> CommandResult<()> {
    if VALID_BEAT_TYPES.contains(&beat_type) {
        Ok(())
    } else {
        Err(format!(
            "Invalid beat type. Choose one of: {}",
            VALID_BEAT_TYPES.join(", ")
        ))
    }
}

fn touch_plan(connection: &Connection, plan_id: &str) -> CommandResult<()> {
    connection
        .execute(
            "UPDATE story_plans SET updated_at = ?1 WHERE id = ?2",
            params![timestamp(), plan_id],
        )
        .map_err(|error| format!("Could not update story plan timestamp: {error}"))?;
    Ok(())
}

/// Candidates are keyed by polymorphic target, so FK cascades cannot clean
/// them up. Remove any candidates targeting the given ids.
fn delete_candidates_for(connection: &Connection, target_ids: &[String]) -> CommandResult<()> {
    if target_ids.is_empty() {
        return Ok(());
    }
    for chunk in target_ids.chunks(500) {
        let placeholders = std::iter::repeat_n("?", chunk.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!("DELETE FROM story_candidates WHERE target_id IN ({placeholders})");
        connection
            .execute(&sql, rusqlite::params_from_iter(chunk))
            .map_err(|error| format!("Could not clean up story candidates: {error}"))?;
    }
    Ok(())
}

/// Decode a stored ward-hit array.
///
/// Accepts BOTH shapes:
///   * the current bare array  `[{...}]`
///   * the legacy WardScanResponse object `{"hits":[...],"hasBlockingHits":b}`
///     written by the pre-fix pipeline, whose `.hits` we extract.
///
/// Only a genuinely unreadable payload fails closed, returning a synthetic
/// BLOCKING hit rather than an empty vec — silently defaulting to "no hits" is
/// what let malformed ward data present blocking prose as clean with Accept
/// enabled (Codex P1 on PR #27). Failing closed is the only safe direction for
/// a guardrail: if we cannot prove the text is clean, we must not claim it.
/// Legacy rows must still decode, though, or upgrading would block every
/// stored proposal including the clean ones (Codex P2 follow-up).
pub(crate) fn decode_ward_hits(raw: &str) -> Vec<crate::models::WardScanHit> {
    // Current format.
    if let Ok(hits) = serde_json::from_str::<Vec<crate::models::WardScanHit>>(raw) {
        return hits;
    }
    // Legacy format: pull .hits out of the response object.
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) {
        if let Some(hits) = value.get("hits") {
            if let Ok(hits) =
                serde_json::from_value::<Vec<crate::models::WardScanHit>>(hits.clone())
            {
                return hits;
            }
        }
    }
    // Unreadable: fail closed.
    vec![crate::models::WardScanHit {
        id: "ward_decode_error".to_string(),
        value: "Stored ward scan could not be read — treat as unverified".to_string(),
        severity: "block".to_string(),
        count: 1,
    }]
}

/// Candidate row fields for insertion. Bundled into a struct so the helper
/// keeps a narrow signature as the pipeline grows fields.
pub(crate) struct NewCandidate<'a> {
    pub target_kind: &'a str,
    pub target_id: &'a str,
    pub provider: &'a str,
    pub model: &'a str,
    pub prompt_summary: Option<&'a str>,
    pub candidate_index: i64,
    pub content: &'a str,
    pub ward_scan_json: &'a str,
    /// Whether wards actually ran for this candidate.
    pub ward_scanned: bool,
}

/// Insert one candidate row and return its id. Shared by the manual store
/// command and the regeneration pipeline.
pub(crate) fn insert_candidate(
    connection: &Connection,
    new: &NewCandidate,
) -> CommandResult<String> {
    let candidate_id = format!("candidate_{}", timestamp_nanos());
    connection
        .execute(
            r#"
            INSERT INTO story_candidates (id, target_kind, target_id, provider, model, prompt_summary, candidate_index, content, ward_scan_json, ward_scanned, status, created_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'pending', ?11)
            "#,
            params![
                candidate_id,
                new.target_kind,
                new.target_id,
                new.provider,
                new.model,
                new.prompt_summary,
                new.candidate_index,
                new.content,
                new.ward_scan_json,
                if new.ward_scanned { 1 } else { 0 },
                timestamp()
            ],
        )
        .map_err(|error| format!("Could not store story candidate: {error}"))?;
    Ok(candidate_id)
}

/// Stores a generated candidate only while its target still exists. The writer
/// can delete the scene during a long generation, and that delete has already
/// removed the candidates, so a late one would stay behind for good.
fn insert_generated_candidate(
    connection: &Connection,
    new: &NewCandidate,
) -> CommandResult<String> {
    let table = match new.target_kind {
        "plan" => "story_plans",
        "beat" => "story_beats",
        _ => "story_scenes",
    };
    let store_error = |error| format!("Could not store story candidate: {error}");
    // One write transaction, so a delete cannot land between check and insert.
    let transaction =
        rusqlite::Transaction::new_unchecked(connection, rusqlite::TransactionBehavior::Immediate)
            .map_err(store_error)?;
    let exists: bool = transaction
        .query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id = ?1)"),
            params![new.target_id],
            |row| row.get(0),
        )
        .map_err(store_error)?;
    if !exists {
        return Err(format!(
            "This {} was deleted while its variants were being written, so they were not kept.",
            new.target_kind
        ));
    }
    let candidate_id = insert_candidate(&transaction, new)?;
    transaction.commit().map_err(store_error)?;
    Ok(candidate_id)
}

pub(crate) fn read_candidate(
    connection: &Connection,
    candidate_id: &str,
) -> CommandResult<StoryCandidate> {
    connection
        .query_row(
            r#"
            SELECT id, target_kind, target_id, provider, model, prompt_summary, candidate_index, content, ward_scan_json, ward_scanned, status, created_at
            FROM story_candidates WHERE id = ?1
            "#,
            params![candidate_id],
            |row| {
                Ok(StoryCandidate {
                    id: row.get(0)?,
                    target_kind: row.get(1)?,
                    target_id: row.get(2)?,
                    provider: row.get(3)?,
                    model: row.get(4)?,
                    prompt_summary: row.get(5)?,
                    candidate_index: row.get(6)?,
                    content: row.get(7)?,
                    ward_scan: decode_ward_hits(row.get::<_, String>(8)?.as_str()),
                    ward_scanned: row.get::<_, i64>(9)? != 0,
                    status: row.get(10)?,
                    created_at: row.get(11)?,
                })
            },
        )
        .map_err(|error| format!("Could not read story candidate: {error}"))
}

// ── Plan commands ──

#[tauri::command]
pub fn storyplan_list(project_path: String) -> CommandResult<StoryPlanListResponse> {
    let connection = open_project_database(&project_path)?;
    let mut statement = connection
        .prepare(
            r#"
            SELECT id, project_name, logline, synopsis, status, created_at, updated_at
            FROM story_plans ORDER BY updated_at DESC
            "#,
        )
        .map_err(|error| format!("Could not read story plans: {error}"))?;

    let rows = statement
        .query_map([], |row| {
            Ok(StoryPlan {
                id: row.get(0)?,
                project_name: row.get(1)?,
                logline: row.get(2)?,
                synopsis: row.get(3)?,
                status: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
            })
        })
        .map_err(|error| format!("Could not read story plans: {error}"))?;

    let plans = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Could not read story plans: {error}"))?;

    Ok(StoryPlanListResponse { plans })
}

#[tauri::command]
pub fn storyplan_create(request: StoryPlanCreateRequest) -> CommandResult<StoryPlanDetail> {
    let connection = open_project_database(&request.project_path)?;
    let name = request.project_name.trim().to_string();
    if name.is_empty() {
        return Err("The story plan needs a name.".to_string());
    }

    let plan_id = format!("plan_{}", timestamp_nanos());
    let now = timestamp();
    connection
        .execute(
            r#"
            INSERT INTO story_plans (id, project_name, logline, synopsis, status, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, 'draft', ?5, ?5)
            "#,
            params![plan_id, name, request.logline, request.synopsis, now],
        )
        .map_err(|error| format!("Could not create story plan: {error}"))?;

    read_plan_detail(&connection, &plan_id)
}

#[tauri::command]
pub fn storyplan_get(project_path: String, plan_id: String) -> CommandResult<StoryPlanDetail> {
    let connection = open_project_database(&project_path)?;
    read_plan_detail(&connection, &plan_id)
}

#[tauri::command]
pub fn storyplan_update(request: StoryPlanUpdateRequest) -> CommandResult<StoryPlanDetail> {
    let connection = open_project_database(&request.project_path)?;
    let current = read_plan(&connection, &request.plan_id)?;

    let project_name = match request.project_name {
        Some(name) => {
            let trimmed = name.trim().to_string();
            if trimmed.is_empty() {
                return Err("The story plan needs a name.".to_string());
            }
            trimmed
        }
        None => current.project_name,
    };

    let status = match request.status {
        Some(status) => {
            let trimmed = status.trim().to_lowercase();
            if !VALID_PLAN_STATUSES.contains(&trimmed.as_str()) {
                return Err(format!(
                    "Invalid plan status. Choose one of: {}",
                    VALID_PLAN_STATUSES.join(", ")
                ));
            }
            trimmed
        }
        None => current.status,
    };

    // Explicit empty strings clear the field; None leaves it untouched.
    let logline = match request.logline {
        Some(value) => {
            let trimmed = value.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => current.logline,
    };
    let synopsis = match request.synopsis {
        Some(value) => {
            let trimmed = value.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => current.synopsis,
    };

    connection
        .execute(
            r#"
            UPDATE story_plans
            SET project_name = ?1, logline = ?2, synopsis = ?3, status = ?4, updated_at = ?5
            WHERE id = ?6
            "#,
            params![
                project_name,
                logline,
                synopsis,
                status,
                timestamp(),
                request.plan_id
            ],
        )
        .map_err(|error| format!("Could not update story plan: {error}"))?;

    read_plan_detail(&connection, &request.plan_id)
}

#[tauri::command]
pub fn storyplan_delete(request: StoryPlanDeleteRequest) -> CommandResult<StoryPlanListResponse> {
    let connection = open_project_database(&request.project_path)?;

    // Candidates are polymorphic (no FK), so collect dependent ids first.
    let mut target_ids: Vec<String> = vec![request.plan_id.clone()];
    for scene in read_scenes(&connection, &request.plan_id)? {
        target_ids.extend(
            read_beats(&connection, &scene.id)?
                .into_iter()
                .map(|beat| beat.id),
        );
        target_ids.push(scene.id);
    }

    connection
        .execute(
            "DELETE FROM story_plans WHERE id = ?1",
            params![request.plan_id],
        )
        .map_err(|error| format!("Could not delete story plan: {error}"))?;

    if connection.changes() == 0 {
        return Err("Could not find that story plan to delete.".to_string());
    }

    delete_candidates_for(&connection, &target_ids)?;
    storyplan_list(request.project_path)
}

// ── Scene commands ──

#[tauri::command]
pub fn storyplan_scene_create(request: StorySceneCreateRequest) -> CommandResult<StoryPlanDetail> {
    let connection = open_project_database(&request.project_path)?;
    let title = request.title.trim().to_string();
    if title.is_empty() {
        return Err("A scene needs a title.".to_string());
    }
    read_plan(&connection, &request.plan_id)?;

    let scene_id = format!("scene_{}", timestamp_nanos());
    let now = timestamp();
    let sort_order = next_sort_order(&connection, "story_scenes", "plan_id", &request.plan_id)?;

    connection
        .execute(
            r#"
            INSERT INTO story_scenes (id, plan_id, title, setting, summary, linked_item_id, sort_order, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
            "#,
            params![scene_id, request.plan_id, title, request.setting, request.summary, request.linked_item_id, sort_order, now],
        )
        .map_err(|error| format!("Could not create story scene: {error}"))?;

    touch_plan(&connection, &request.plan_id)?;
    read_plan_detail(&connection, &request.plan_id)
}

#[tauri::command]
pub fn storyplan_scene_update(request: StorySceneUpdateRequest) -> CommandResult<StoryPlanDetail> {
    let connection = open_project_database(&request.project_path)?;
    let plan_id = plan_id_for_scene(&connection, &request.scene_id)?;

    let current: (String, Option<String>, Option<String>, Option<String>) = connection
        .query_row(
            "SELECT title, setting, summary, linked_item_id FROM story_scenes WHERE id = ?1",
            params![request.scene_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(|_| "Could not find that story scene.".to_string())?;

    let title = match request.title {
        Some(value) => {
            let trimmed = value.trim().to_string();
            if trimmed.is_empty() {
                return Err("A scene needs a title.".to_string());
            }
            trimmed
        }
        None => current.0,
    };

    // Empty strings clear; None leaves untouched.
    let setting = match request.setting {
        Some(value) => {
            let trimmed = value.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => current.1,
    };
    let summary = match request.summary {
        Some(value) => {
            let trimmed = value.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => current.2,
    };
    let linked_item_id = match request.linked_item_id {
        Some(value) => {
            let trimmed = value.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => current.3,
    };

    connection
        .execute(
            r#"
            UPDATE story_scenes
            SET title = ?1, setting = ?2, summary = ?3, linked_item_id = ?4, updated_at = ?5
            WHERE id = ?6
            "#,
            params![
                title,
                setting,
                summary,
                linked_item_id,
                timestamp(),
                request.scene_id
            ],
        )
        .map_err(|error| format!("Could not update story scene: {error}"))?;

    touch_plan(&connection, &plan_id)?;
    read_plan_detail(&connection, &plan_id)
}

#[tauri::command]
pub fn storyplan_scene_delete(request: StorySceneDeleteRequest) -> CommandResult<StoryPlanDetail> {
    let connection = open_project_database(&request.project_path)?;
    let plan_id = plan_id_for_scene(&connection, &request.scene_id)?;

    let mut target_ids: Vec<String> = vec![request.scene_id.clone()];
    target_ids.extend(
        read_beats(&connection, &request.scene_id)?
            .into_iter()
            .map(|beat| beat.id),
    );

    connection
        .execute(
            "DELETE FROM story_scenes WHERE id = ?1",
            params![request.scene_id],
        )
        .map_err(|error| format!("Could not delete story scene: {error}"))?;

    delete_candidates_for(&connection, &target_ids)?;
    touch_plan(&connection, &plan_id)?;
    read_plan_detail(&connection, &plan_id)
}

// ── Beat commands ──

#[tauri::command]
pub fn storyplan_beat_create(request: StoryBeatCreateRequest) -> CommandResult<StoryPlanDetail> {
    let connection = open_project_database(&request.project_path)?;
    let content = request.content.trim().to_string();
    if content.is_empty() {
        return Err("A beat cannot be empty.".to_string());
    }
    let beat_type = request
        .beat_type
        .as_deref()
        .unwrap_or("action")
        .trim()
        .to_lowercase();
    validate_beat_type(&beat_type)?;

    let scene_id = request.scene_id.clone();
    let plan_id = plan_id_for_scene(&connection, &scene_id)?;
    let characters = characters_to_json(request.characters)?;

    let beat_id = format!("beat_{}", timestamp_nanos());
    let now = timestamp();
    let sort_order = next_sort_order(&connection, "story_beats", "scene_id", &scene_id)?;

    connection
        .execute(
            r#"
            INSERT INTO story_beats (id, scene_id, beat_type, content, characters, locked, sort_order, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?7)
            "#,
            params![beat_id, scene_id, beat_type, content, characters, sort_order, now],
        )
        .map_err(|error| format!("Could not create story beat: {error}"))?;

    touch_plan(&connection, &plan_id)?;
    read_plan_detail(&connection, &plan_id)
}

#[tauri::command]
pub fn storyplan_beat_update(request: StoryBeatUpdateRequest) -> CommandResult<StoryPlanDetail> {
    let connection = open_project_database(&request.project_path)?;
    let scene_id = scene_id_for_beat(&connection, &request.beat_id)?;
    let plan_id = plan_id_for_scene(&connection, &scene_id)?;

    let current: (String, String, Option<String>) = connection
        .query_row(
            "SELECT beat_type, content, characters FROM story_beats WHERE id = ?1",
            params![request.beat_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|_| "Could not find that story beat.".to_string())?;

    let beat_type = match request.beat_type {
        Some(value) => {
            let trimmed = value.trim().to_lowercase();
            validate_beat_type(&trimmed)?;
            trimmed
        }
        None => current.0,
    };

    let content = match request.content {
        Some(value) => {
            let trimmed = value.trim().to_string();
            if trimmed.is_empty() {
                return Err("A beat cannot be empty.".to_string());
            }
            trimmed
        }
        None => current.1,
    };

    let characters = match request.characters {
        Some(names) => characters_to_json(Some(names))?,
        None => current.2,
    };

    connection
        .execute(
            r#"
            UPDATE story_beats
            SET beat_type = ?1, content = ?2, characters = ?3, updated_at = ?4
            WHERE id = ?5
            "#,
            params![beat_type, content, characters, timestamp(), request.beat_id],
        )
        .map_err(|error| format!("Could not update story beat: {error}"))?;

    touch_plan(&connection, &plan_id)?;
    read_plan_detail(&connection, &plan_id)
}

#[tauri::command]
pub fn storyplan_beat_delete(request: StoryBeatDeleteRequest) -> CommandResult<StoryPlanDetail> {
    let connection = open_project_database(&request.project_path)?;
    let scene_id = scene_id_for_beat(&connection, &request.beat_id)?;
    let plan_id = plan_id_for_scene(&connection, &scene_id)?;

    connection
        .execute(
            "DELETE FROM story_beats WHERE id = ?1",
            params![request.beat_id],
        )
        .map_err(|error| format!("Could not delete story beat: {error}"))?;

    delete_candidates_for(&connection, std::slice::from_ref(&request.beat_id))?;
    touch_plan(&connection, &plan_id)?;
    read_plan_detail(&connection, &plan_id)
}

#[tauri::command]
pub fn storyplan_beat_lock(request: StoryBeatLockRequest) -> CommandResult<StoryPlanDetail> {
    let connection = open_project_database(&request.project_path)?;
    let scene_id = scene_id_for_beat(&connection, &request.beat_id)?;
    let plan_id = plan_id_for_scene(&connection, &scene_id)?;

    connection
        .execute(
            "UPDATE story_beats SET locked = ?1, updated_at = ?2 WHERE id = ?3",
            params![
                if request.locked { 1 } else { 0 },
                timestamp(),
                request.beat_id
            ],
        )
        .map_err(|error| format!("Could not update beat lock: {error}"))?;

    touch_plan(&connection, &plan_id)?;
    read_plan_detail(&connection, &plan_id)
}

// ── Reorder (scenes and beats) ──

fn swap_sort_order(
    connection: &Connection,
    table: &str,
    parent_column: &str,
    id: &str,
    direction: &str,
) -> CommandResult<()> {
    let (select_sql, neighbour_up_sql, neighbour_down_sql, update_sql) =
        match (table, parent_column) {
            ("story_scenes", "plan_id") => (
                "SELECT sort_order, plan_id FROM story_scenes WHERE id = ?1",
                "SELECT id, sort_order FROM story_scenes WHERE plan_id = ?1 AND sort_order < ?2 ORDER BY sort_order DESC LIMIT 1",
                "SELECT id, sort_order FROM story_scenes WHERE plan_id = ?1 AND sort_order > ?2 ORDER BY sort_order ASC LIMIT 1",
                "UPDATE story_scenes SET sort_order = ?1, updated_at = ?3 WHERE id = ?2",
            ),
            ("story_beats", "scene_id") => (
                "SELECT sort_order, scene_id FROM story_beats WHERE id = ?1",
                "SELECT id, sort_order FROM story_beats WHERE scene_id = ?1 AND sort_order < ?2 ORDER BY sort_order DESC LIMIT 1",
                "SELECT id, sort_order FROM story_beats WHERE scene_id = ?1 AND sort_order > ?2 ORDER BY sort_order ASC LIMIT 1",
                "UPDATE story_beats SET sort_order = ?1, updated_at = ?3 WHERE id = ?2",
            ),
            _ => {
                return Err(format!(
                    "Invalid table or parent column for swap_sort_order: {table}.{parent_column}"
                ))
            }
        };

    if direction != "up" && direction != "down" {
        return Err(format!(
            "Invalid direction for swap_sort_order: {direction}"
        ));
    }

    let (current_order, parent_id): (i64, String) = connection
        .query_row(select_sql, params![id], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .map_err(|_| format!("Could not find that {table} row."))?;

    let neighbour = if direction == "up" {
        connection.query_row(neighbour_up_sql, params![parent_id, current_order], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
    } else {
        connection.query_row(
            neighbour_down_sql,
            params![parent_id, current_order],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )
    };

    let Ok((neighbour_id, neighbour_order)) = neighbour else {
        return Ok(()); // Already at the edge — nothing to swap.
    };

    connection
        .execute(update_sql, params![neighbour_order, id, timestamp()])
        .map_err(|error| format!("Could not reorder: {error}"))?;
    connection
        .execute(
            update_sql,
            params![current_order, neighbour_id, timestamp()],
        )
        .map_err(|error| format!("Could not reorder: {error}"))?;

    Ok(())
}

#[tauri::command]
pub fn storyplan_reorder(request: StoryReorderRequest) -> CommandResult<StoryPlanDetail> {
    let connection = open_project_database(&request.project_path)?;
    let direction = request.direction.trim().to_lowercase();
    if direction != "up" && direction != "down" {
        return Err("Reorder direction must be up or down.".to_string());
    }

    let plan_id = match request.kind.trim().to_lowercase().as_str() {
        "scene" => {
            let plan_id = plan_id_for_scene(&connection, &request.id)?;
            swap_sort_order(
                &connection,
                "story_scenes",
                "plan_id",
                &request.id,
                &direction,
            )?;
            plan_id
        }
        "beat" => {
            let scene_id = scene_id_for_beat(&connection, &request.id)?;
            let plan_id = plan_id_for_scene(&connection, &scene_id)?;
            swap_sort_order(
                &connection,
                "story_beats",
                "scene_id",
                &request.id,
                &direction,
            )?;
            plan_id
        }
        other => {
            return Err(format!("Reorder kind must be scene or beat, got: {other}"));
        }
    };

    touch_plan(&connection, &plan_id)?;
    read_plan_detail(&connection, &plan_id)
}

// ── Candidate commands ──

#[tauri::command]
pub fn storyplan_candidate_store(
    request: StoryCandidateStoreRequest,
) -> CommandResult<StoryCandidate> {
    crate::llm::validate_model_name(&request.model)?;
    let connection = open_project_database(&request.project_path)?;
    let target_kind = request.target_kind.trim().to_lowercase();
    if !["plan", "scene", "beat", "script"].contains(&target_kind.as_str()) {
        return Err("Candidate target must be plan, scene, beat, or script.".to_string());
    }
    let provider = request.provider.trim();
    if provider.is_empty() {
        return Err("Candidate provider cannot be empty.".to_string());
    }
    if provider.chars().count() > 64 {
        return Err("Candidate provider cannot exceed 64 characters.".to_string());
    }
    if provider
        .chars()
        .any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("Candidate provider cannot contain spaces or newline characters.".to_string());
    }
    let content = request.content.trim().to_string();
    if content.is_empty() {
        return Err("Candidate content cannot be empty.".to_string());
    }

    let candidate_id = insert_candidate(
        &connection,
        &NewCandidate {
            target_kind: &target_kind,
            target_id: &request.target_id,
            provider,
            model: &request.model,
            prompt_summary: request.prompt_summary.as_deref(),
            candidate_index: request.candidate_index,
            content: &content,
            // Manual store does not run wards — never claim it did.
            ward_scan_json: "[]",
            ward_scanned: false,
        },
    )?;

    read_candidate(&connection, &candidate_id)
}

/// Read every candidate for a target, newest-first within each index.
/// Extracted from the Tauri command so the row mapping is unit-testable —
/// the command itself opens its own connection and cannot be tested.
/// A drifting SELECT column list vs. mapper index caused a runtime-only
/// failure once already (Codex P1 on PR #27); the test now calls this.
pub(crate) fn read_candidates_for_target(
    connection: &Connection,
    target_kind: &str,
    target_id: &str,
) -> CommandResult<Vec<StoryCandidate>> {
    let mut statement = connection
        .prepare(
            r#"
            SELECT id, target_kind, target_id, provider, model, prompt_summary, candidate_index, content, ward_scan_json, ward_scanned, status, created_at
            FROM story_candidates
            WHERE target_kind = ?1 AND target_id = ?2
            ORDER BY candidate_index ASC, created_at DESC
            "#,
        )
        .map_err(|error| format!("Could not read story candidates: {error}"))?;

    let rows = statement
        .query_map(params![target_kind, target_id], |row| {
            Ok(StoryCandidate {
                id: row.get(0)?,
                target_kind: row.get(1)?,
                target_id: row.get(2)?,
                provider: row.get(3)?,
                model: row.get(4)?,
                prompt_summary: row.get(5)?,
                candidate_index: row.get(6)?,
                content: row.get(7)?,
                ward_scan: decode_ward_hits(row.get::<_, String>(8)?.as_str()),
                ward_scanned: row.get::<_, i64>(9)? != 0,
                status: row.get(10)?,
                created_at: row.get(11)?,
            })
        })
        .map_err(|error| format!("Could not read story candidates: {error}"))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Could not read story candidates: {error}"))
}

#[tauri::command]
pub fn storyplan_candidate_list(
    project_path: String,
    target_kind: String,
    target_id: String,
) -> CommandResult<Vec<StoryCandidate>> {
    let connection = open_project_database(&project_path)?;
    read_candidates_for_target(&connection, &target_kind, &target_id)
}

#[tauri::command]
pub fn storyplan_candidate_resolve(
    request: StoryCandidateResolveRequest,
) -> CommandResult<StoryCandidate> {
    let connection = open_project_database(&request.project_path)?;
    let resolution = request.resolution.trim().to_lowercase();
    if resolution != "accepted" && resolution != "rejected" {
        return Err("Resolution must be accepted or rejected.".to_string());
    }

    let candidate: StoryCandidate = connection
        .query_row(
            "SELECT id, target_kind, target_id, provider, model, prompt_summary, candidate_index, content, ward_scan_json, ward_scanned, status, created_at FROM story_candidates WHERE id = ?1",
            params![request.candidate_id],
            |row| {
                Ok(StoryCandidate {
                    id: row.get(0)?,
                    target_kind: row.get(1)?,
                    target_id: row.get(2)?,
                    provider: row.get(3)?,
                    model: row.get(4)?,
                    prompt_summary: row.get(5)?,
                    candidate_index: row.get(6)?,
                    content: row.get(7)?,
                    ward_scan: decode_ward_hits(row.get::<_, String>(8)?.as_str()),
                    ward_scanned: row.get::<_, i64>(9)? != 0,
                    status: row.get(10)?,
                    created_at: row.get(11)?,
                })
            },
        )
        .map_err(|_| "Could not find that story candidate.".to_string())?;

    connection
        .execute(
            "UPDATE story_candidates SET status = ?1 WHERE id = ?2",
            params![resolution, request.candidate_id],
        )
        .map_err(|error| format!("Could not resolve story candidate: {error}"))?;

    // One accepted candidate per target: siblings still pending are rejected.
    if resolution == "accepted" {
        connection
            .execute(
                r#"
                UPDATE story_candidates
                SET status = 'rejected'
                WHERE target_kind = ?1 AND target_id = ?2 AND id != ?3 AND status = 'pending'
                "#,
                params![
                    candidate.target_kind,
                    candidate.target_id,
                    request.candidate_id
                ],
            )
            .map_err(|error| format!("Could not resolve sibling candidates: {error}"))?;

        // Apply the accepted content to the target layer (Codex P1 — accepting
        // a candidate must write content back, not just flip the status flag).
        match candidate.target_kind.as_str() {
            "plan" => {
                connection
                    .execute(
                        "UPDATE story_plans SET synopsis = ?1, updated_at = ?2 WHERE id = ?3",
                        params![candidate.content, timestamp(), candidate.target_id],
                    )
                    .map_err(|error| format!("Could not apply accepted plan candidate: {error}"))?;
            }
            "scene" | "script" => {
                connection
                    .execute(
                        "UPDATE story_scenes SET summary = ?1, updated_at = ?2 WHERE id = ?3",
                        params![candidate.content, timestamp(), candidate.target_id],
                    )
                    .map_err(|error| {
                        format!("Could not apply accepted scene candidate: {error}")
                    })?;
            }
            "beat" => {
                connection
                    .execute(
                        "UPDATE story_beats SET content = ?1, updated_at = ?2 WHERE id = ?3",
                        params![candidate.content, timestamp(), candidate.target_id],
                    )
                    .map_err(|error| format!("Could not apply accepted beat candidate: {error}"))?;
            }
            _ => {}
        }
    }

    connection
        .query_row(
            r#"
            SELECT id, target_kind, target_id, provider, model, prompt_summary, candidate_index, content, ward_scan_json, ward_scanned, status, created_at
            FROM story_candidates WHERE id = ?1
            "#,
            params![request.candidate_id],
            |row| {
                Ok(StoryCandidate {
                    id: row.get(0)?,
                    target_kind: row.get(1)?,
                    target_id: row.get(2)?,
                    provider: row.get(3)?,
                    model: row.get(4)?,
                    prompt_summary: row.get(5)?,
                    candidate_index: row.get(6)?,
                    content: row.get(7)?,
                    ward_scan: decode_ward_hits(row.get::<_, String>(8)?.as_str()),
                    ward_scanned: row.get::<_, i64>(9)? != 0,
                    status: row.get(10)?,
                    created_at: row.get(11)?,
                })
            },
        )
        .map_err(|error| format!("Could not read resolved candidate: {error}"))
}

// ── Regeneration pipeline (Fabula-style convergent iteration) ──

const MAX_CANDIDATES: i64 = 5;
/// Truncate stored prompt summaries — the DB keeps what was asked, not the
/// full assembled context (schema note: keep the DB lean).
const PROMPT_SUMMARY_MAX_CHARS: usize = 200;

/// Temperature spread across the candidate loop: the first variant is
/// conservative, later ones progressively looser. This is what makes the
/// loop a genuine set of alternatives instead of three near-duplicates.
fn temperature_for_candidate(index: i64, count: i64) -> f64 {
    if count <= 1 {
        return 0.7;
    }
    0.4 + 0.6 * (index as f64) / ((count - 1) as f64)
}

fn truncate_prompt_summary(summary: &str) -> String {
    let trimmed = summary.trim();
    if trimmed.chars().count() <= PROMPT_SUMMARY_MAX_CHARS {
        trimmed.to_string()
    } else {
        let cut: String = trimmed.chars().take(PROMPT_SUMMARY_MAX_CHARS).collect();
        format!("{cut}…")
    }
}

/// Output budgets by target layer, capped to the provider's safe ceiling.
/// Script regeneration needs room for a real manuscript scene; the smaller
/// structural layers do not. Capping avoids requesting 12K tokens from an
/// Anthropic model that only allows 4K (Codex P2 on PR #25). The provider
/// still reports its stop reason, which is checked below rather than
/// silently storing a partial candidate.
fn max_tokens_for_target(target_kind: &str, provider: crate::ai::AiProviderKind) -> u32 {
    // Plan targets render a synopsis + full scene-by-scene outline — they need
    // the same headroom as script regeneration, not the beat-sized fallback
    // (Codex P2 on PR #25).
    let requested = match target_kind {
        "script" => 12_000,
        "plan" => 12_000,
        "scene" => 4_000,
        _ => 2_000,
    };
    let ceiling = crate::llm::provider_output_ceiling(provider);
    requested.min(ceiling)
}

/// Resolve the regeneration context for any target kind. Beat targets are
/// anchored on their owning scene; script targets are anchored on the scene
/// whose linked manuscript item holds the prose.
fn resolve_regeneration_context(
    connection: &Connection,
    target_kind: &str,
    target_id: &str,
    instruction: &str,
) -> CommandResult<crate::storyplan_context::RegenerationContext> {
    match target_kind {
        "plan" => {
            crate::storyplan_context::assemble_plan_context(connection, target_id, instruction)
        }
        "scene" | "script" => {
            crate::storyplan_context::assemble_scene_context(connection, target_id, instruction)
        }
        "beat" => {
            let scene_id = scene_id_for_beat(connection, target_id)?;
            crate::storyplan_context::assemble_scene_context(connection, &scene_id, instruction)
        }
        other => Err(format!(
            "Regeneration target must be plan, scene, beat, or script, got: {other}"
        )),
    }
}

/// Build the user prompt: assembled context + current content for beat/script
/// targets + the writer's instruction as the final directive.
fn build_regeneration_user_prompt(
    connection: &Connection,
    request: &StoryRegenerateRequest,
    target_kind: &str,
    context: &crate::storyplan_context::RegenerationContext,
) -> CommandResult<String> {
    let mut parts: Vec<String> = vec![crate::storyplan_context::render_context_prompt(context)];

    match target_kind {
        "beat" => {
            let scene_id = scene_id_for_beat(connection, &request.target_id)?;
            let beats = read_beats(connection, &scene_id)?;
            let beat = beats
                .iter()
                .find(|beat| beat.id == request.target_id)
                .ok_or("Could not find that story beat.".to_string())?;
            if beat.locked {
                return Err(
                    "That beat is pinned. Unlock it before regenerating — locked beats are final."
                        .to_string(),
                );
            }
            parts.push(format!(
                "Current beat [{}]:\n{}",
                beat.beat_type, beat.content
            ));
            // Beat targets need the rest of the scene for intra-scene
            // continuity: without the siblings the model cannot avoid
            // contradicting or duplicating the beats either side of this one
            // (Codex catch on PR #27). Only the targeted beat may change.
            let siblings: Vec<&crate::models::StoryBeat> =
                beats.iter().filter(|other| other.id != beat.id).collect();
            if !siblings.is_empty() {
                let mut context_lines = String::from(
                    "Surrounding beats of this scene, for continuity only — do NOT rewrite them; beats marked LOCKED are immutable:",
                );
                for other in siblings {
                    let marker = if other.locked { " (LOCKED)" } else { "" };
                    context_lines.push_str(&format!(
                        "\n- [{}]{} {}",
                        other.beat_type, marker, other.content
                    ));
                }
                parts.push(context_lines);
            }
            parts.push(format!(
                "Writer's edit instruction: {}\n\nRegenerate this beat now — return only the revised beat, not the surrounding ones.",
                context.instruction
            ));
        }
        "script" => {
            let scene = context
                .scene
                .as_ref()
                .ok_or("Could not find that story scene.".to_string())?;
            let linked_item_id = scene.linked_item_id.clone().ok_or(
                "Link this scene to a manuscript item first — the script layer lives in the Vault.",
            )?;
            match crate::db::read_item_detail(connection, &linked_item_id) {
                Ok(detail) => {
                    parts.push(format!(
                        "Current prose (from \"{}\"):\n{}",
                        detail.title, detail.content
                    ));
                }
                Err(_) => {
                    return Err(
                        "The linked manuscript item is missing or archived. Re-link the scene before regenerating."
                            .to_string(),
                    );
                }
            }
            parts.push(format!(
                "Writer's edit instruction: {}\n\nRegenerate the prose for this scene now.",
                context.instruction
            ));
        }
        "scene" => {
            // Convergence requires the model to see what it is revising:
            // render the current beats (locked ones flagged as immutable) so
            // an edit instruction revises instead of replacing blind (Codex
            // catch on PR #25).
            let beats = read_beats(connection, &request.target_id)?;
            if !beats.is_empty() {
                let mut current = String::from(
                    "Current beats of this scene — revise these rather than replacing them; beats marked LOCKED are immutable:",
                );
                for beat in &beats {
                    if beat.locked {
                        current.push_str(&format!(
                            "\n- [{}] (LOCKED) {}",
                            beat.beat_type, beat.content
                        ));
                    } else {
                        current.push_str(&format!("\n- [{}] {}", beat.beat_type, beat.content));
                    }
                }
                parts.push(current);
            }
            parts.push(format!(
                "Writer's edit instruction: {}\n\nRegenerate this scene now: an updated summary and a revised beat list, one beat per line with its type, keeping locked beats exactly as they are.",
                context.instruction
            ));
        }
        _ => {
            parts.push(format!(
                "Writer's edit instruction: {}\n\nRegenerate the story plan now: logline, synopsis, and a scene-by-scene outline.",
                context.instruction
            ));
        }
    }

    Ok(parts.join("\n\n"))
}

#[tauri::command]
pub async fn storyplan_regenerate(
    request: StoryRegenerateRequest,
) -> CommandResult<StoryRegenerateResponse> {
    super::ai::off_ui_thread(move || regenerate(request)).await
}

fn regenerate(request: StoryRegenerateRequest) -> CommandResult<StoryRegenerateResponse> {
    crate::llm::validate_model_name(&request.model)?;
    let connection = open_project_database(&request.project_path)?;
    let target_kind = request.target_kind.trim().to_lowercase();

    let instruction = request.instruction.trim().to_string();
    if instruction.is_empty() {
        return Err(
            "Give the regeneration an edit instruction — that is what makes it converge."
                .to_string(),
        );
    }
    let candidate_count = request
        .candidate_count
        .unwrap_or(3)
        .clamp(1, MAX_CANDIDATES);

    // Privacy gate: regeneration sends plan + Vault content to the provider,
    // so cloud targets need the same disclosure + key checks as Co-Writer.
    crate::commands::ai::ensure_cloud_provider_ready(&connection, request.provider)?;

    let context =
        resolve_regeneration_context(&connection, &target_kind, &request.target_id, &instruction)?;
    let system_prompt = crate::storyplan_context::regeneration_system_prompt(&context);
    let user_prompt =
        build_regeneration_user_prompt(&connection, &request, &target_kind, &context)?;
    let prompt_summary =
        truncate_prompt_summary(&format!("regenerate {target_kind}: {instruction}"));

    let scan_wards = request.scan_wards.unwrap_or(true);
    let mut candidates: Vec<StoryRegenerateCandidate> = Vec::new();

    for index in 0..candidate_count {
        let generation = crate::ai::AiGenerationRequest {
            project_path: request.project_path.clone(),
            provider: request.provider,
            model: request.model.clone(),
            system_prompt: system_prompt.clone(),
            user_prompt: user_prompt.clone(),
            temperature: temperature_for_candidate(index, candidate_count),
            max_tokens: max_tokens_for_target(&target_kind, request.provider),
        };
        // Each candidate is stored as soon as it arrives so a failure on a
        // later call never discards earlier variants.
        let response = crate::llm::generate_story_text(&connection, &generation)?;
        if crate::llm::stopped_by_token_limit(response.stop_reason.as_deref()) {
            return Err(format!(
                "{target_kind} candidate {}/{} ran past the length limit, so it was not kept. Try again, or ask for something shorter.",
                index + 1,
                candidate_count
            ));
        }
        // Store ONLY the hits array. scan_wards_internal returns a
        // WardScanResponse ({hits, hasBlockingHits}); serializing the whole
        // object made ward_scan_json undecodable as Vec<WardScanHit>, and the
        // reader's unwrap_or_default() then silently turned blocking hits into
        // "no slop detected" with Accept enabled (Codex P1 on PR #27).
        let ward_scan_json = if scan_wards {
            let scan = crate::db::scan_wards_internal(&connection, &response.text)?;
            serde_json::to_string(&scan.hits)
                .map_err(|error| format!("Could not serialize ward scan: {error}"))?
        } else {
            "[]".to_string()
        };
        let candidate_id = insert_generated_candidate(
            &connection,
            &NewCandidate {
                target_kind: &target_kind,
                target_id: &request.target_id,
                provider: request.provider.as_key(),
                model: &request.model,
                prompt_summary: Some(&prompt_summary),
                candidate_index: index,
                content: &response.text,
                ward_scan_json: &ward_scan_json,
                ward_scanned: scan_wards,
            },
        )?;
        let candidate = read_candidate(&connection, &candidate_id)?;
        let ward_scan = if scan_wards {
            crate::db::scan_wards_internal(&connection, &response.text)?
        } else {
            crate::models::WardScanResponse {
                hits: Vec::new(),
                has_blocking_hits: false,
                cliches: Vec::new(),
            }
        };
        candidates.push(StoryRegenerateCandidate {
            candidate,
            ward_scan,
        });
    }

    Ok(StoryRegenerateResponse {
        provider: request.provider,
        model: request.model.clone(),
        context,
        candidates,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::schema::{run_migrations, STORY_PLAN_SCHEMA};

    fn test_db() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        run_migrations(&mut conn).unwrap();
        conn
    }

    fn insert_plan(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO story_plans (id, project_name, status, created_at, updated_at) VALUES (?1, 'Test Novel', 'draft', '1', '1')",
            params![id],
        )
        .unwrap();
    }

    fn insert_scene(conn: &Connection, id: &str, plan_id: &str) {
        conn.execute(
            "INSERT INTO story_scenes (id, plan_id, title, sort_order, created_at, updated_at) VALUES (?1, ?2, 'Scene', 0, '1', '1')",
            params![id, plan_id],
        )
        .unwrap();
    }

    fn insert_beat(conn: &Connection, id: &str, scene_id: &str, locked: i64) {
        conn.execute(
            "INSERT INTO story_beats (id, scene_id, beat_type, content, locked, sort_order, created_at, updated_at) VALUES (?1, ?2, 'action', 'Something happens', ?3, 0, '1', '1')",
            params![id, scene_id, locked],
        )
        .unwrap();
    }

    fn count(conn: &Connection, query: &str) -> i64 {
        conn.query_row(query, [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn a_generated_candidate_is_not_kept_after_its_scene_is_deleted() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");
        let candidate = NewCandidate {
            target_kind: "scene",
            target_id: "scene_1",
            provider: "ollama",
            model: "writer",
            prompt_summary: None,
            candidate_index: 0,
            content: "Text",
            ward_scan_json: "[]",
            ward_scanned: true,
        };
        insert_generated_candidate(&conn, &candidate).unwrap();
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM story_candidates"), 1);

        conn.execute("DELETE FROM story_scenes", []).unwrap();
        conn.execute("DELETE FROM story_candidates", []).unwrap();
        let err = insert_generated_candidate(&conn, &candidate).unwrap_err();
        assert!(err.contains("deleted"));
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM story_candidates"), 0);
    }

    #[test]
    fn story_plan_schema_is_idempotent() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(STORY_PLAN_SCHEMA).unwrap();
        // Re-applying must not error (IF NOT EXISTS everywhere).
        conn.execute_batch(STORY_PLAN_SCHEMA).unwrap();
        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name LIKE 'story_%'"
            ),
            4
        );
    }

    #[test]
    fn migration_creates_story_plan_tables() {
        let conn = test_db();
        let tables: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        assert!(tables.contains(&"story_plans".to_string()));
        assert!(tables.contains(&"story_scenes".to_string()));
        assert!(tables.contains(&"story_beats".to_string()));
        assert!(tables.contains(&"story_candidates".to_string()));
    }

    #[test]
    fn migration_records_story_plan_version() {
        let conn = test_db();
        let version: i64 = conn
            .query_row(
                "SELECT version FROM schema_migrations WHERE name = 'story_plan'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(version, 3);
    }

    #[test]
    fn delete_plan_cascades_scenes_and_beats() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");
        insert_beat(&conn, "beat_1", "scene_1", 0);

        conn.execute("DELETE FROM story_plans WHERE id = 'plan_1'", [])
            .unwrap();
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM story_scenes"), 0);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM story_beats"), 0);
    }

    #[test]
    fn delete_scene_cascades_beats_but_keeps_plan() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");
        insert_beat(&conn, "beat_1", "scene_1", 0);

        conn.execute("DELETE FROM story_scenes WHERE id = 'scene_1'", [])
            .unwrap();
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM story_plans"), 1);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM story_beats"), 0);
    }

    #[test]
    fn beat_lock_persists_through_update() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");
        insert_beat(&conn, "beat_1", "scene_1", 0);

        conn.execute(
            "UPDATE story_beats SET locked = 1, content = 'New content' WHERE id = 'beat_1'",
            [],
        )
        .unwrap();

        let beats = read_beats(&conn, "scene_1").unwrap();
        assert_eq!(beats.len(), 1);
        assert!(beats[0].locked, "Lock flag must survive content updates");
        assert_eq!(beats[0].content, "New content");
    }

    #[test]
    fn characters_round_trip_as_string_array() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");
        insert_beat(&conn, "beat_1", "scene_1", 0);

        let json = characters_to_json(Some(vec![
            "  Mara ".to_string(),
            "Jonah".to_string(),
            " ".to_string(),
        ]))
        .unwrap();
        conn.execute(
            "UPDATE story_beats SET characters = ?1 WHERE id = 'beat_1'",
            params![json],
        )
        .unwrap();

        let beats = read_beats(&conn, "scene_1").unwrap();
        assert_eq!(
            beats[0].characters,
            Some(vec!["Mara".to_string(), "Jonah".to_string()])
        );
    }

    #[test]
    fn candidates_lifecycle_pending_accept_rejects_siblings() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");

        for (index, id) in ["candidate_1", "candidate_2", "candidate_3"]
            .iter()
            .enumerate()
        {
            conn.execute(
                "INSERT INTO story_candidates (id, target_kind, target_id, provider, model, candidate_index, content, status, created_at) VALUES (?1, 'scene', 'scene_1', 'anthropic', 'claude-sonnet-4-5', ?2, 'variant text', 'pending', '1')",
                params![id, index as i64],
            )
            .unwrap();
        }

        // Accept candidate_2.
        conn.execute(
            "UPDATE story_candidates SET status = 'accepted' WHERE id = 'candidate_2'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE story_candidates SET status = 'rejected' WHERE target_kind = 'scene' AND target_id = 'scene_1' AND id != 'candidate_2' AND status = 'pending'",
            [],
        )
        .unwrap();

        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM story_candidates WHERE status = 'pending'"
            ),
            0
        );
        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM story_candidates WHERE status = 'accepted'"
            ),
            1
        );
        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM story_candidates WHERE status = 'rejected'"
            ),
            2
        );
    }

    #[test]
    fn candidate_list_query_maps_every_column() {
        // Regression: the candidate_list SELECT omitted ward_scan_json while
        // the row mapper still read created_at at index 10, so every call
        // failed with an invalid-column error and the whole compare/accept
        // flow was dead at runtime. Unit tests never touched this mapping.
        // (Codex P1 on PR #27.)
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");

        let hits = r#"[{"id":"ward_very","value":"very","severity":"warn","count":2}]"#;
        insert_candidate(
            &conn,
            &NewCandidate {
                target_kind: "scene",
                target_id: "scene_1",
                provider: "ollama",
                model: "llama3.2",
                prompt_summary: Some("regenerate scene: tighten"),
                candidate_index: 0,
                content: "Variant prose.",
                ward_scan_json: hits,
                ward_scanned: true,
            },
        )
        .unwrap();

        // Call the REAL query path, not a copy of it — a duplicated SELECT in
        // the test cannot detect drift in the production statement.
        let rows = read_candidates_for_target(&conn, "scene", "scene_1")
            .expect("candidate list must not fail with an invalid-column error");

        assert_eq!(rows.len(), 1, "candidate must be listed, not error out");
        let candidate = &rows[0];
        assert_eq!(candidate.target_kind, "scene");
        assert_eq!(candidate.content, "Variant prose.");
        assert_eq!(candidate.status, "pending");
        assert!(
            !candidate.created_at.is_empty(),
            "created_at must map from index 10, not the ward column"
        );
        // The stored ward scan must survive the round trip — this is what the
        // UI reads to disable Accept on blocking hits.
        assert_eq!(candidate.ward_scan.len(), 1);
        assert_eq!(candidate.ward_scan[0].value, "very");
        assert_eq!(candidate.ward_scan[0].count, 2);
    }

    #[test]
    fn beat_prompt_includes_sibling_beats_for_continuity() {
        // Codex P2 on PR #27: beat regeneration sent ONLY the targeted beat,
        // so the model could not see the beats either side of it and had no
        // way to preserve intra-scene continuity.
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");
        // NB: insert_beat's 4th arg is `locked`, NOT sort_order — all three
        // start unlocked and beat_3 is locked explicitly below.
        insert_beat(&conn, "beat_1", "scene_1", 0);
        insert_beat(&conn, "beat_2", "scene_1", 0);
        insert_beat(&conn, "beat_3", "scene_1", 0);
        conn.execute(
            "UPDATE story_beats SET content = 'Mara opens the door.', sort_order = 0 WHERE id = 'beat_1'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE story_beats SET content = 'They argue about the money.', sort_order = 1 WHERE id = 'beat_2'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE story_beats SET content = 'She leaves without it.', sort_order = 2, locked = 1 WHERE id = 'beat_3'",
            [],
        )
        .unwrap();

        let request = StoryRegenerateRequest {
            project_path: "/tmp/x".into(),
            target_kind: "beat".into(),
            target_id: "beat_2".into(),
            instruction: "raise the tension".into(),
            provider: crate::models::AiProviderKind::Ollama,
            model: "llama3.2".into(),
            candidate_count: Some(1),
            scan_wards: None,
        };
        let context =
            resolve_regeneration_context(&conn, "beat", "beat_2", "raise the tension").unwrap();
        let prompt = build_regeneration_user_prompt(&conn, &request, "beat", &context).unwrap();

        // The targeted beat is the one being revised.
        assert!(prompt.contains("They argue about the money."));
        // Siblings must be present for continuity...
        assert!(
            prompt.contains("Mara opens the door."),
            "preceding sibling beat must be in the prompt"
        );
        assert!(
            prompt.contains("She leaves without it."),
            "following sibling beat must be in the prompt"
        );
        // ...but explicitly marked as not-to-be-rewritten, and locked ones flagged.
        assert!(prompt.contains("do NOT rewrite them"));
        assert!(prompt.contains("(LOCKED)"));
    }

    #[test]
    fn candidate_store_validates_model_name() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_candidate_model_test_{}.grimoire",
            crate::helpers::timestamp_nanos()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let metadata = crate::commands::load_or_create_metadata(&temp_dir, "Test Project").unwrap();
        crate::commands::initialise_database(&metadata, false).unwrap();

        let req = StoryCandidateStoreRequest {
            project_path: temp_dir.to_string_lossy().to_string(),
            target_kind: "scene".to_string(),
            target_id: "scene_1".to_string(),
            provider: "ollama".to_string(),
            model: "invalid model name with spaces".to_string(),
            prompt_summary: None,
            candidate_index: 0,
            content: "Prose content".to_string(),
        };

        let err = storyplan_candidate_store(req).unwrap_err();
        assert!(err.contains("Model name cannot contain spaces or newline characters"));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn candidate_store_validates_provider_name() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_candidate_provider_test_{}.grimoire",
            crate::helpers::timestamp_nanos()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let metadata = crate::commands::load_or_create_metadata(&temp_dir, "Test Project").unwrap();
        crate::commands::initialise_database(&metadata, false).unwrap();

        let base_req = StoryCandidateStoreRequest {
            project_path: temp_dir.to_string_lossy().to_string(),
            target_kind: "scene".to_string(),
            target_id: "scene_1".to_string(),
            provider: "ollama".to_string(),
            model: "llama3.2".to_string(),
            prompt_summary: None,
            candidate_index: 0,
            content: "Prose content".to_string(),
        };

        // Empty provider
        let req_empty = StoryCandidateStoreRequest {
            provider: "".to_string(),
            ..base_req.clone()
        };
        let err_empty = storyplan_candidate_store(req_empty).unwrap_err();
        assert!(err_empty.contains("Candidate provider cannot be empty"));

        // Overlong provider
        let req_long = StoryCandidateStoreRequest {
            provider: "a".repeat(65),
            ..base_req.clone()
        };
        let err_long = storyplan_candidate_store(req_long).unwrap_err();
        assert!(err_long.contains("cannot exceed 64 characters"));

        // Spaces or newline in provider
        let req_space = StoryCandidateStoreRequest {
            provider: "invalid provider with spaces".to_string(),
            ..base_req.clone()
        };
        let err_space = storyplan_candidate_store(req_space).unwrap_err();
        assert!(err_space.contains("cannot contain spaces or newline characters"));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn candidate_records_whether_wards_actually_ran() {
        // Codex P2 on PR #27: with "Scan wards" unchecked the candidate stored
        // an empty ward list, and the UI then labelled it "No slop detected" —
        // a false safety signal. ward_scanned makes the distinction explicit.
        //
        // SCOPE LIMIT: this covers the storage + read round trip only. The
        // wiring in storyplan_regenerate (ward_scanned: scan_wards) cannot be
        // unit-tested because that command calls a live provider — verified by
        // reading the call site, and it is on the live-run QA checklist.
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");

        insert_candidate(
            &conn,
            &NewCandidate {
                target_kind: "scene",
                target_id: "scene_1",
                provider: "ollama",
                model: "llama3.2",
                prompt_summary: None,
                candidate_index: 0,
                content: "Scanned and clean.",
                ward_scan_json: "[]",
                ward_scanned: true,
            },
        )
        .unwrap();
        insert_candidate(
            &conn,
            &NewCandidate {
                target_kind: "scene",
                target_id: "scene_1",
                provider: "ollama",
                model: "llama3.2",
                prompt_summary: None,
                candidate_index: 1,
                content: "Never scanned.",
                ward_scan_json: "[]",
                ward_scanned: false,
            },
        )
        .unwrap();

        let rows = read_candidates_for_target(&conn, "scene", "scene_1").unwrap();
        assert_eq!(rows.len(), 2);
        let scanned = rows
            .iter()
            .find(|c| c.content == "Scanned and clean.")
            .unwrap();
        let skipped = rows.iter().find(|c| c.content == "Never scanned.").unwrap();

        // Both have zero hits — only the flag separates "clean" from "unknown".
        assert!(scanned.ward_scan.is_empty());
        assert!(skipped.ward_scan.is_empty());
        assert!(scanned.ward_scanned, "wards ran for this candidate");
        assert!(
            !skipped.ward_scanned,
            "an unscanned candidate must not be reported as clean"
        );
        // created_at must still map correctly with the extra column in place.
        assert!(!scanned.created_at.is_empty());
    }

    #[test]
    fn ward_hits_are_stored_as_a_bare_array_not_a_response_object() {
        // Codex P1 on PR #27: regenerate serialized the whole WardScanResponse
        // ({hits, hasBlockingHits}), which cannot deserialize into
        // Vec<WardScanHit>. The reader's unwrap_or_default() then turned
        // blocking hits into an empty vec — blocking prose shown as clean with
        // Accept enabled.
        let response = crate::models::WardScanResponse {
            hits: vec![crate::models::WardScanHit {
                id: "ward_1".to_string(),
                value: "tapestry".to_string(),
                severity: "block".to_string(),
                count: 2,
            }],
            has_blocking_hits: true,
            cliches: Vec::new(),
        };

        // What the buggy code stored: the whole object.
        let object_shape = serde_json::to_string(&response).unwrap();
        assert!(
            serde_json::from_str::<Vec<crate::models::WardScanHit>>(&object_shape).is_err(),
            "the response object must NOT be decodable as a hit array — this is the bug"
        );

        // What we store now: only the hits.
        let array_shape = serde_json::to_string(&response.hits).unwrap();
        let decoded = decode_ward_hits(&array_shape);
        assert_eq!(decoded.len(), 1);
        assert_eq!(decoded[0].severity, "block");
        assert_eq!(decoded[0].value, "tapestry");
    }

    #[test]
    fn undecodable_ward_scan_fails_closed_as_blocking() {
        // A guardrail must fail closed. If the stored scan cannot be read we
        // cannot prove the text is clean, so we must not claim it is.
        let garbage = decode_ward_hits("not json at all");
        assert_eq!(garbage.len(), 1, "malformed payload must produce a hit");
        assert_eq!(
            garbage[0].severity, "block",
            "an unreadable ward scan must block acceptance, not pass silently"
        );

        // A genuinely empty scan is still empty — fail-closed must not fire on
        // the legitimate "scanned, nothing found" case.
        assert!(decode_ward_hits("[]").is_empty());
    }

    #[test]
    fn legacy_ward_response_objects_still_decode() {
        // Codex P2 follow-up: rows written by the pre-fix pipeline hold a whole
        // WardScanResponse. Failing those closed would block every stored
        // proposal after an upgrade — including the clean ones.
        let legacy_clean = r#"{"hits":[],"hasBlockingHits":false}"#;
        assert!(
            decode_ward_hits(legacy_clean).is_empty(),
            "a clean legacy row must stay clean, not become blocking"
        );

        let legacy_hits = r#"{"hits":[{"id":"w1","value":"tapestry","severity":"block","count":2}],"hasBlockingHits":true}"#;
        let hits = decode_ward_hits(legacy_hits);
        assert_eq!(
            hits.len(),
            1,
            "legacy hits must be extracted, not discarded"
        );
        assert_eq!(hits[0].value, "tapestry");
        assert_eq!(hits[0].severity, "block");
        assert_eq!(hits[0].count, 2);
    }

    #[test]
    fn benchmark_delete_candidates_for() {
        let conn = test_db();
        let target_ids: Vec<String> = (0..1000).map(|i| format!("target_{i}")).collect();
        conn.execute_batch("BEGIN TRANSACTION;").unwrap();
        for target_id in &target_ids {
            conn.execute(
                "INSERT INTO story_candidates (id, target_kind, target_id, provider, model, candidate_index, content, status, created_at) VALUES (?1, 'scene', ?2, 'ollama', 'llama3.2', 0, 'content', 'pending', '1')",
                params![format!("cand_{target_id}"), target_id],
            ).unwrap();
        }
        conn.execute_batch("COMMIT;").unwrap();

        let start = std::time::Instant::now();
        delete_candidates_for(&conn, &target_ids).unwrap();
        let elapsed = start.elapsed();
        println!("BENCHMARK_DELETE_CANDIDATES: {:?}", elapsed);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM story_candidates"), 0);
    }

    #[test]
    fn delete_candidates_for_cleans_polymorphic_targets() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        conn.execute(
            "INSERT INTO story_candidates (id, target_kind, target_id, provider, model, candidate_index, content, status, created_at) VALUES ('c1', 'plan', 'plan_1', 'ollama', 'llama3.2', 0, 'text', 'pending', '1')",
            [],
        )
        .unwrap();

        delete_candidates_for(&conn, &["plan_1".to_string()]).unwrap();
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM story_candidates"), 0);
    }

    #[test]
    fn read_plan_detail_nests_scenes_and_beats() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");
        insert_scene(&conn, "scene_2", "plan_1");
        insert_beat(&conn, "beat_1", "scene_1", 0);
        insert_beat(&conn, "beat_2", "scene_1", 1);

        let detail = read_plan_detail(&conn, "plan_1").unwrap();
        assert_eq!(detail.plan.id, "plan_1");
        assert_eq!(detail.scenes.len(), 2);
        assert_eq!(detail.scenes[0].beats.len(), 2);
        assert_eq!(detail.scenes[1].beats.len(), 0);
        assert!(detail.scenes[0].beats[1].locked);
    }

    #[test]
    fn read_plan_detail_groups_beats_across_scenes_and_plans() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_plan(&conn, "plan_2");
        conn.execute(
            "INSERT INTO story_scenes (id, plan_id, title, sort_order, created_at, updated_at) VALUES ('scene_1', 'plan_1', 'First', 0, '1', '1'), ('scene_2', 'plan_1', 'Second', 1, '1', '1'), ('scene_other', 'plan_2', 'Other', 0, '1', '1')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO story_beats (id, scene_id, beat_type, content, locked, sort_order, created_at, updated_at) VALUES ('b2', 'scene_1', 'action', 'Two', 0, 1, '1', '1'), ('b1', 'scene_1', 'action', 'One', 0, 0, '1', '1'), ('b3', 'scene_2', 'dialogue', 'Three', 0, 0, '1', '1'), ('b_other', 'scene_other', 'action', 'Other', 0, 0, '1', '1')",
            [],
        )
        .unwrap();

        let detail = read_plan_detail(&conn, "plan_1").unwrap();
        assert_eq!(detail.scenes.len(), 2);
        assert_eq!(detail.scenes[0].beats.len(), 2);
        assert_eq!(detail.scenes[0].beats[0].id, "b1");
        assert_eq!(detail.scenes[0].beats[1].id, "b2");
        assert_eq!(detail.scenes[1].beats.len(), 1);
        assert_eq!(detail.scenes[1].beats[0].id, "b3");
    }

    #[test]
    fn read_plan_detail_errors_on_missing_plan() {
        let conn = test_db();
        let result = read_plan_detail(&conn, "plan_missing");
        assert!(result.is_err());
    }

    #[test]
    fn validate_beat_type_rejects_unknown() {
        assert!(validate_beat_type("action").is_ok());
        assert!(validate_beat_type("montage").is_err());
    }

    #[test]
    fn temperature_spread_covers_conservative_to_loose() {
        assert_eq!(temperature_for_candidate(0, 3), 0.4);
        assert_eq!(temperature_for_candidate(2, 3), 1.0);
        // Middle candidate sits between the extremes.
        assert_eq!(temperature_for_candidate(1, 3), 0.7);
        // Single-candidate runs use the neutral default.
        assert_eq!(temperature_for_candidate(0, 1), 0.7);
    }

    #[test]
    fn prompt_summary_truncates_long_instructions() {
        let long = format!("regenerate scene: {}", "x".repeat(500));
        let truncated = truncate_prompt_summary(&long);
        assert!(truncated.chars().count() <= PROMPT_SUMMARY_MAX_CHARS + 1);
        assert!(truncated.ends_with('…'));
        assert_eq!(truncate_prompt_summary("short note"), "short note");
    }

    #[test]
    fn resolve_context_rejects_unknown_target_kind() {
        let conn = test_db();
        let result = resolve_regeneration_context(&conn, "chapter", "item_1", "x");
        assert!(result.is_err());
    }

    #[test]
    fn resolve_context_anchors_beat_targets_on_owning_scene() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");
        insert_beat(&conn, "beat_1", "scene_1", 0);

        let context = resolve_regeneration_context(&conn, "beat", "beat_1", "sharpen").unwrap();
        let scene = context
            .scene
            .expect("beat targets must resolve to their scene");
        assert_eq!(scene.id, "scene_1");
    }

    #[test]
    fn regenerate_prompt_rejects_locked_beat_target() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");
        insert_beat(&conn, "beat_locked", "scene_1", 1);

        let request = StoryRegenerateRequest {
            project_path: "/tmp/unused.grimoire".to_string(),
            target_kind: "beat".to_string(),
            target_id: "beat_locked".to_string(),
            instruction: "rewrite it".to_string(),
            provider: crate::ai::AiProviderKind::Ollama,
            model: "llama3.2".to_string(),
            candidate_count: Some(1),
            scan_wards: None,
        };
        let context =
            resolve_regeneration_context(&conn, "beat", "beat_locked", "rewrite it").unwrap();
        let result = build_regeneration_user_prompt(&conn, &request, "beat", &context);
        assert!(result.is_err(), "locked beats must refuse regeneration");
        assert!(result.unwrap_err().contains("pinned"));
    }

    #[test]
    fn regenerate_prompt_requires_linked_item_for_script_target() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");

        let request = StoryRegenerateRequest {
            project_path: "/tmp/unused.grimoire".to_string(),
            target_kind: "script".to_string(),
            target_id: "scene_1".to_string(),
            instruction: "make it bleed".to_string(),
            provider: crate::ai::AiProviderKind::Ollama,
            model: "llama3.2".to_string(),
            candidate_count: Some(1),
            scan_wards: None,
        };
        let context =
            resolve_regeneration_context(&conn, "script", "scene_1", "make it bleed").unwrap();
        let result = build_regeneration_user_prompt(&conn, &request, "script", &context);
        assert!(
            result.is_err(),
            "script targets need a linked manuscript item"
        );
        assert!(result.unwrap_err().contains("Link this scene"));
    }

    #[test]
    fn regenerate_prompt_carries_locked_beats_and_instruction() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");
        insert_beat(&conn, "beat_locked", "scene_1", 1);
        insert_beat(&conn, "beat_free", "scene_1", 0);

        let request = StoryRegenerateRequest {
            project_path: "/tmp/unused.grimoire".to_string(),
            target_kind: "scene".to_string(),
            target_id: "scene_1".to_string(),
            instruction: "cold open".to_string(),
            provider: crate::ai::AiProviderKind::Ollama,
            model: "llama3.2".to_string(),
            candidate_count: Some(3),
            scan_wards: None,
        };
        let context = resolve_regeneration_context(&conn, "scene", "scene_1", "cold open").unwrap();
        let prompt = build_regeneration_user_prompt(&conn, &request, "scene", &context).unwrap();

        assert!(prompt.contains("cold open"));
        assert!(prompt.contains("Locked beats"));
        assert!(prompt.contains("Something happens"));
    }

    #[test]
    fn scene_regeneration_prompt_includes_current_beats() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");
        conn.execute(
            "INSERT INTO story_beats (id, scene_id, beat_type, content, locked, sort_order, created_at, updated_at) VALUES ('beat_dialogue', 'scene_1', 'dialogue', 'You knew about the ledger.', 0, 0, '1', '1')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO story_beats (id, scene_id, beat_type, content, locked, sort_order, created_at, updated_at) VALUES ('beat_anchor', 'scene_1', 'action', 'Mara slides the ledger across.', 1, 1, '1', '1')",
            [],
        )
        .unwrap();

        let request = StoryRegenerateRequest {
            project_path: "/tmp/unused.grimoire".to_string(),
            target_kind: "scene".to_string(),
            target_id: "scene_1".to_string(),
            instruction: "tighten the dialogue".to_string(),
            provider: crate::ai::AiProviderKind::Ollama,
            model: "llama3.2".to_string(),
            candidate_count: Some(1),
            scan_wards: None,
        };
        let context =
            resolve_regeneration_context(&conn, "scene", "scene_1", "tighten the dialogue")
                .unwrap();
        let prompt = build_regeneration_user_prompt(&conn, &request, "scene", &context).unwrap();

        // The model must see the current beats to revise them (Codex catch).
        assert!(prompt.contains("You knew about the ledger."));
        assert!(prompt.contains("Mara slides the ledger across."));
        // Locked beats are flagged immutable inside the current-beats section.
        assert!(prompt.contains("(LOCKED) Mara slides the ledger across."));
        assert!(prompt.contains("tighten the dialogue"));
    }

    #[test]
    fn swap_sort_order_invalid_table_or_column() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");

        // Disallowed table name or SQL injection attempt
        let result = swap_sort_order(&conn, "story_plans", "id", "plan_1", "up");
        assert!(result.is_err());
        assert!(result
            .unwrap_err()
            .contains("Invalid table or parent column"));

        let injection = "story_scenes; DROP TABLE story_scenes; --";
        let result_injection = swap_sort_order(&conn, injection, "plan_id", "scene_1", "up");
        assert!(result_injection.is_err());
        assert!(result_injection
            .unwrap_err()
            .contains("Invalid table or parent column"));
    }

    #[test]
    fn swap_sort_order_invalid_direction() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");

        let result = swap_sort_order(&conn, "story_scenes", "plan_id", "scene_1", "sideways");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Invalid direction"));
    }

    #[test]
    fn swap_sort_order_reorders_items() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        conn.execute(
            "INSERT INTO story_scenes (id, plan_id, title, sort_order, created_at, updated_at) VALUES ('scene_1', 'plan_1', 'Scene 1', 0, '1', '1')",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO story_scenes (id, plan_id, title, sort_order, created_at, updated_at) VALUES ('scene_2', 'plan_1', 'Scene 2', 1, '1', '1')",
            [],
        ).unwrap();

        // Swap scene_2 up (scene_2 sort_order: 1 -> 0, scene_1 sort_order: 0 -> 1)
        swap_sort_order(&conn, "story_scenes", "plan_id", "scene_2", "up").unwrap();

        let order1: i64 = conn
            .query_row(
                "SELECT sort_order FROM story_scenes WHERE id = 'scene_1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let order2: i64 = conn
            .query_row(
                "SELECT sort_order FROM story_scenes WHERE id = 'scene_2'",
                [],
                |r| r.get(0),
            )
            .unwrap();

        assert_eq!(order1, 1);
        assert_eq!(order2, 0);

        // Swap scene_2 down back to original
        swap_sort_order(&conn, "story_scenes", "plan_id", "scene_2", "down").unwrap();

        let order1_after: i64 = conn
            .query_row(
                "SELECT sort_order FROM story_scenes WHERE id = 'scene_1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let order2_after: i64 = conn
            .query_row(
                "SELECT sort_order FROM story_scenes WHERE id = 'scene_2'",
                [],
                |r| r.get(0),
            )
            .unwrap();

        assert_eq!(order1_after, 0);
        assert_eq!(order2_after, 1);
    }

    #[test]
    fn swap_sort_order_reorders_beats() {
        let conn = test_db();
        insert_plan(&conn, "plan_1");
        insert_scene(&conn, "scene_1", "plan_1");
        conn.execute(
            "INSERT INTO story_beats (id, scene_id, beat_type, content, locked, sort_order, created_at, updated_at) VALUES ('beat_1', 'scene_1', 'action', 'Beat 1', 0, 0, '1', '1')",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO story_beats (id, scene_id, beat_type, content, locked, sort_order, created_at, updated_at) VALUES ('beat_2', 'scene_1', 'action', 'Beat 2', 0, 1, '1', '1')",
            [],
        ).unwrap();

        // Swap beat_2 up (beat_2 sort_order: 1 -> 0, beat_1 sort_order: 0 -> 1)
        swap_sort_order(&conn, "story_beats", "scene_id", "beat_2", "up").unwrap();

        let order1: i64 = conn
            .query_row(
                "SELECT sort_order FROM story_beats WHERE id = 'beat_1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let order2: i64 = conn
            .query_row(
                "SELECT sort_order FROM story_beats WHERE id = 'beat_2'",
                [],
                |r| r.get(0),
            )
            .unwrap();

        assert_eq!(order1, 1);
        assert_eq!(order2, 0);

        // Swap beat_2 down back to original
        swap_sort_order(&conn, "story_beats", "scene_id", "beat_2", "down").unwrap();

        let order1_after: i64 = conn
            .query_row(
                "SELECT sort_order FROM story_beats WHERE id = 'beat_1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let order2_after: i64 = conn
            .query_row(
                "SELECT sort_order FROM story_beats WHERE id = 'beat_2'",
                [],
                |r| r.get(0),
            )
            .unwrap();

        assert_eq!(order1_after, 0);
        assert_eq!(order2_after, 1);
    }
}
