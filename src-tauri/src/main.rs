#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod commands;
mod db;
mod errors;
mod external_vault;
mod helpers;
mod instance_lock;
mod llm;
mod models;
mod project_gate;
mod settings;
mod storyplan_context;

/// End-to-end tests for the Story Plan loop — real DB, real migrations, real
/// command helpers. Exists because three runtime-only bugs shipped past a
/// green unit suite; see the file header.
#[cfg(test)]
mod storyplan_e2e_tests;

use commands::{
    ai as ai_cmds, app_exit, backup as backup_cmds, db_init as db_init_cmds, export as export_cmds,
    ollama as ollama_cmds, project as project_cmds, search as search_cmds,
    storyplan as storyplan_cmds, updates as updates_cmds, vault as vault_cmds, wards as wards_cmds,
};
use tauri::Manager;

/// Put the open window in front of the user. A second launch hands its work to
/// the first process, so the first window must come forward (#140).
fn bring_main_window_forward(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn main() {
    let builder = tauri::Builder::default()
        // This plugin must be registered first. It stops a second process from
        // opening the same project and autosaving over the first one (#140).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            bring_main_window_forward(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            app_exit,
            backup_cmds::project_backups_list,
            backup_cmds::project_backup_create,
            backup_cmds::project_backup_session,
            backup_cmds::project_backup_restore,
            project_cmds::app_ping,
            project_cmds::project_create,
            project_cmds::project_demo_open,
            project_cmds::project_open,
            project_cmds::project_get_metadata,
            db_init_cmds::db_init,
            db_init_cmds::db_get_vault_tree,
            vault_cmds::db_get_item,
            vault_cmds::db_update_item,
            vault_cmds::db_import_text,
            vault_cmds::db_archive_item,
            vault_cmds::db_delete_item,
            vault_cmds::db_create_vault_node,
            search_cmds::db_search_chunks,
            wards_cmds::wards_list,
            wards_cmds::wards_add,
            wards_cmds::wards_remove,
            wards_cmds::wards_scan,
            ai_cmds::ai_get_provider_settings,
            ai_cmds::ai_save_provider_settings,
            ai_cmds::ai_set_api_key,
            ai_cmds::ai_delete_api_key,
            ai_cmds::ai_accept_cloud_disclosure,
            ai_cmds::ai_select_provider,
            ai_cmds::ai_list_models,
            ai_cmds::ai_chat,
            ai_cmds::chat_with_vault,
            ollama_cmds::ollama_get_status,
            ollama_cmds::ollama_select_model,
            ollama_cmds::ollama_chat,
            export_cmds::export_item_markdown,
            export_cmds::export_vault_items_json,
            export_cmds::manuscript_export,
            export_cmds::reorder_item,
            export_cmds::export_project_json,
            storyplan_cmds::storyplan_list,
            storyplan_cmds::storyplan_create,
            storyplan_cmds::storyplan_get,
            storyplan_cmds::storyplan_update,
            storyplan_cmds::storyplan_delete,
            storyplan_cmds::storyplan_scene_create,
            storyplan_cmds::storyplan_scene_update,
            storyplan_cmds::storyplan_scene_delete,
            storyplan_cmds::storyplan_beat_create,
            storyplan_cmds::storyplan_beat_update,
            storyplan_cmds::storyplan_beat_delete,
            storyplan_cmds::storyplan_beat_lock,
            storyplan_cmds::storyplan_reorder,
            storyplan_cmds::storyplan_candidate_store,
            storyplan_cmds::storyplan_candidate_list,
            storyplan_cmds::storyplan_candidate_resolve,
            storyplan_cmds::storyplan_regenerate,
            updates_cmds::app_version,
            updates_cmds::check_for_updates,
            updates_cmds::open_release_page,
            external_vault_parse,
        ])
        .setup(|app| {
            // The plugin above handles the normal second launch. This claim is
            // the atomic part, so two launches that overlap cannot both open a
            // project (#140). It runs after the plugin, which has already
            // exited a process that found the running app.
            match app.path().app_data_dir() {
                Ok(dir) => match instance_lock::claim(&dir) {
                    Ok(Some(lock)) => {
                        // Keep the claim for the life of the process.
                        let _ = app.manage(lock);
                    }
                    Ok(None) => {
                        eprintln!(
                            "[Grimoire] another instance is running. Opening the existing window."
                        );
                        std::process::exit(0);
                    }
                    Err(error) => {
                        eprintln!("[Grimoire] the instance lock is unavailable: {error}");
                    }
                },
                Err(error) => {
                    eprintln!("[Grimoire] the app data folder is unavailable: {error}");
                }
            }
            Ok(())
        });
    // The embedded WebDriver server is test-only (#157). The e2e Cargo
    // feature enables it for the built-app test; release builds never have it.
    #[cfg(feature = "e2e")]
    let builder = builder.plugin(tauri_plugin_wdio_webdriver::init());
    builder
        .run(tauri::generate_context!())
        .expect("error while running Grimoire");
}

#[tauri::command]
fn external_vault_parse(
    path: Option<String>,
) -> Result<external_vault::ExternalVaultStructure, String> {
    external_vault::parse_external_vault(path)
}

#[cfg(test)]
mod tests {
    #[test]
    fn external_vault_parse_handles_none_path() {
        let result = crate::external_vault::parse_external_vault(None);
        assert!(result.is_err());
    }
}
