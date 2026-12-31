use super::*;
use crate::ai::{
    AiApiKeyRequest, AiChatRequest, AiChatResponse, AiModelInfo, AiProviderKind,
    AiProviderModelsResponse, AiProviderSelectionRequest, AiProviderSettingsResponse,
    AiProviderSettingsSaveRequest, CloudDisclosureAcceptRequest, CLOUD_DISCLOSURE_COPY, PROVIDERS,
};
use crate::helpers::timestamp;
use crate::llm;
use crate::settings::{
    cloud_provider, get_active_provider, provider_setting_key, provider_settings, set_setting,
};

/// Runs a command that waits for an AI provider away from the UI thread. A
/// plain command runs on that thread, so the window would freeze until the
/// model finished. The HTTP client blocks, so it needs a blocking thread.
pub async fn off_ui_thread<T: Send + 'static>(
    work: impl FnOnce() -> CommandResult<T> + Send + 'static,
) -> CommandResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("The AI request stopped unexpectedly: {error}"))?
}

// ── Commands ──

#[tauri::command]
pub fn ai_get_provider_settings(project_path: String) -> CommandResult<AiProviderSettingsResponse> {
    let connection = open_project_database(&project_path)?;
    let mut active_provider = get_active_provider(&connection)?;
    if !PROVIDERS.contains(&active_provider) {
        active_provider = AiProviderKind::Ollama;
        set_setting(&connection, "ai.activeProvider", active_provider.as_key())?;
    }
    let providers = PROVIDERS
        .iter()
        .copied()
        .map(|provider| provider_settings(&connection, provider))
        .collect::<CommandResult<Vec<_>>>()?;

    Ok(AiProviderSettingsResponse {
        active_provider,
        providers,
        cloud_disclosure_copy: CLOUD_DISCLOSURE_COPY.to_string(),
    })
}

#[tauri::command]
pub fn ai_save_provider_settings(
    request: AiProviderSettingsSaveRequest,
) -> CommandResult<AiProviderSettingsResponse> {
    let connection = open_project_database(&request.project_path)?;
    if let Some(base_url) = request.base_url.as_deref() {
        let value = base_url.trim();
        if !value.is_empty() {
            // Security validation: restrict provider base_url to http/https protocols and reject control characters
            if !(value.starts_with("http://") || value.starts_with("https://")) {
                return Err("Base URL must use http:// or https:// protocol.".to_string());
            }
            if value.chars().any(|c| c.is_control() || c.is_whitespace()) {
                return Err("Base URL cannot contain spaces or newline characters.".to_string());
            }
            set_setting(
                &connection,
                &provider_setting_key(request.provider, "baseUrl"),
                value,
            )?;
        }
    }
    if let Some(model) = request.selected_model.as_deref() {
        let value = model.trim();
        if !value.is_empty() {
            llm::validate_model_name(value)?;
            set_setting(
                &connection,
                &provider_setting_key(request.provider, "selectedModel"),
                value,
            )?;
        }
    }
    ai_get_provider_settings(request.project_path)
}

pub fn ai_save_provider_settings_inner(
    request: AiProviderSettingsSaveRequest,
) -> CommandResult<AiProviderSettingsResponse> {
    ai_save_provider_settings(request)
}

#[tauri::command]
pub fn ai_set_api_key(request: AiApiKeyRequest) -> CommandResult<AiProviderSettingsResponse> {
    if !cloud_provider(&request.provider) {
        return Err("Ollama does not need an API key.".to_string());
    }
    let connection = open_project_database(&request.project_path)?;
    let api_key = request.api_key.trim();
    if api_key.is_empty() {
        return Err("API key cannot be empty.".to_string());
    }
    // Security validation: reject whitespace and newlines in API keys to prevent HTTP header injection and malformed keys
    if api_key.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("API key cannot contain spaces or newline characters.".to_string());
    }
    llm::set_api_key_secret(&request.project_path, request.provider, api_key)?;
    set_setting(
        &connection,
        &provider_setting_key(request.provider, "apiKeyPresent"),
        "true",
    )?;
    ai_get_provider_settings(request.project_path)
}

#[tauri::command]
pub fn ai_delete_api_key(
    project_path: String,
    provider: AiProviderKind,
) -> CommandResult<AiProviderSettingsResponse> {
    let connection = open_project_database(&project_path)?;
    llm::delete_api_key_secret(&project_path, provider)?;
    set_setting(
        &connection,
        &provider_setting_key(provider, "apiKeyPresent"),
        "false",
    )?;
    ai_get_provider_settings(project_path)
}

#[tauri::command]
pub fn ai_accept_cloud_disclosure(
    request: CloudDisclosureAcceptRequest,
) -> CommandResult<AiProviderSettingsResponse> {
    if !cloud_provider(&request.provider) {
        return ai_get_provider_settings(request.project_path);
    }
    let connection = open_project_database(&request.project_path)?;
    set_setting(
        &connection,
        &provider_setting_key(request.provider, "disclosureAcceptedAt"),
        &timestamp(),
    )?;
    ai_get_provider_settings(request.project_path)
}

#[tauri::command]
pub fn ai_select_provider(
    request: AiProviderSelectionRequest,
) -> CommandResult<AiProviderSettingsResponse> {
    let connection = open_project_database(&request.project_path)?;
    set_setting(&connection, "ai.activeProvider", request.provider.as_key())?;
    ai_get_provider_settings(request.project_path)
}

#[tauri::command]
pub async fn ai_list_models(
    project_path: String,
    provider: AiProviderKind,
) -> CommandResult<AiProviderModelsResponse> {
    off_ui_thread(move || ai_list_models_inner(project_path, provider)).await
}

pub fn ai_list_models_inner(
    project_path: String,
    provider: AiProviderKind,
) -> CommandResult<AiProviderModelsResponse> {
    let connection = open_project_database(&project_path)?;
    match provider {
        AiProviderKind::Ollama => llm::list_ollama_models(&connection),
        _ => {
            let settings = provider_settings(&connection, provider)?;
            let selected_model = settings
                .selected_model
                .or_else(|| provider.default_model().map(ToString::to_string));
            let models = selected_model
                .iter()
                .map(|name| AiModelInfo {
                    name: name.clone(),
                    modified_at: None,
                    size: None,
                })
                .collect();
            Ok(AiProviderModelsResponse {
                provider,
                reachable: settings.api_key_present,
                models,
                selected_model,
                message: if settings.api_key_present {
                    "Cloud provider key present. Model names are user-configured.".to_string()
                } else {
                    "Add your API key to enable this cloud provider.".to_string()
                },
            })
        }
    }
}

#[tauri::command]
pub async fn ai_chat(request: AiChatRequest) -> CommandResult<AiChatResponse> {
    off_ui_thread(move || ai_chat_inner(request)).await
}

pub fn ai_chat_inner(request: AiChatRequest) -> CommandResult<AiChatResponse> {
    llm::validate_model_name(&request.model)?;
    let connection = open_project_database(&request.project_path)?;
    ensure_cloud_provider_ready(&connection, request.provider)?;
    match request.provider {
        AiProviderKind::Ollama => llm::chat_ollama(&request),
        AiProviderKind::OpenAi | AiProviderKind::OpenAiCompatible => {
            llm::chat_openai_compatible(&connection, &request)
        }
        AiProviderKind::Anthropic => llm::chat_anthropic(&connection, &request),
        AiProviderKind::GoogleAiStudio => llm::chat_google(&connection, &request),
    }
}

/// Shared privacy gate for any request that sends Vault or Story Plan content
/// to a cloud provider: the disclosure must be accepted and an API key present.
/// Used by both Co-Writer chat and Story Plan regeneration so the two paths
/// cannot drift apart.
pub fn ensure_cloud_provider_ready(
    connection: &Connection,
    provider: AiProviderKind,
) -> CommandResult<()> {
    if !cloud_provider(&provider) {
        return Ok(());
    }
    let settings = provider_settings(connection, provider)?;
    if settings.disclosure_accepted_at.is_none() {
        return Err(
            "Accept the cloud model disclosure before sending Vault context to this provider."
                .to_string(),
        );
    }
    if !settings.api_key_present {
        return Err(
            "Add an API key for this cloud provider before sending a Co-Writer request."
                .to_string(),
        );
    }
    Ok(())
}

#[tauri::command]
pub async fn chat_with_vault(
    request: ChatWithVaultRequest,
) -> CommandResult<ChatWithVaultResponse> {
    off_ui_thread(move || {
        llm::validate_model_name(&request.model)?;
        let connection = open_project_database(&request.project_path)?;
        ensure_cloud_provider_ready(&connection, request.provider)?;
        llm::chat_with_vault(&connection, &request)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    #[test]
    fn disclosure_copy_names_privacy_policy() {
        assert!(CLOUD_DISCLOSURE_COPY.contains("privacy policy"));
    }

    #[test]
    fn provider_settings_use_stored_key_presence_without_keychain_lookup() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                r#"
                CREATE TABLE settings (
                  key TEXT PRIMARY KEY,
                  value TEXT NOT NULL,
                  updated_at TEXT NOT NULL
                );
                INSERT INTO settings (key, value, updated_at)
                VALUES ('ai.provider.openAi.apiKeyPresent', 'true', 'test');
                "#,
            )
            .unwrap();

        let settings = provider_settings(&connection, AiProviderKind::OpenAi).unwrap();
        assert!(settings.api_key_present);
    }

    #[test]
    fn ensure_cloud_provider_ready_blocks_unaccepted_disclosure() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                r#"
                CREATE TABLE settings (
                  key TEXT PRIMARY KEY,
                  value TEXT NOT NULL,
                  updated_at TEXT NOT NULL
                );
                "#,
            )
            .unwrap();

        // Local provider Ollama requires no disclosure
        assert!(ensure_cloud_provider_ready(&connection, AiProviderKind::Ollama).is_ok());

        // Cloud provider without disclosure accepted must return error
        let err = ensure_cloud_provider_ready(&connection, AiProviderKind::OpenAi).unwrap_err();
        assert!(err.contains("Accept the cloud model disclosure"));

        // After accepting disclosure but missing API key, must return API key error
        connection
            .execute_batch(
                r#"
                INSERT INTO settings (key, value, updated_at)
                VALUES ('ai.provider.openAi.disclosureAcceptedAt', '2026-08-25', 'test');
                "#,
            )
            .unwrap();
        let err2 = ensure_cloud_provider_ready(&connection, AiProviderKind::OpenAi).unwrap_err();
        assert!(err2.contains("Add an API key"));

        // After setting API key present, ensure_cloud_provider_ready passes
        connection
            .execute_batch(
                r#"
                INSERT INTO settings (key, value, updated_at)
                VALUES ('ai.provider.openAi.apiKeyPresent', 'true', 'test');
                "#,
            )
            .unwrap();
        assert!(ensure_cloud_provider_ready(&connection, AiProviderKind::OpenAi).is_ok());
    }

    #[test]
    fn ai_save_provider_settings_rejects_invalid_base_url() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_ai_url_test_{}.grimoire",
            crate::helpers::timestamp_nanos()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let metadata = crate::commands::load_or_create_metadata(&temp_dir, "Test Project").unwrap();
        crate::commands::initialise_database(&metadata, false).unwrap();

        // Rejects non-http/https schemes
        let req = AiProviderSettingsSaveRequest {
            project_path: temp_dir.to_string_lossy().to_string(),
            provider: AiProviderKind::OpenAiCompatible,
            base_url: Some("file:///etc/passwd".to_string()),
            selected_model: None,
        };
        let err = ai_save_provider_settings(req).unwrap_err();
        assert!(err.contains("http:// or https://"));

        // Rejects whitespace or newlines in base_url
        let req2 = AiProviderSettingsSaveRequest {
            project_path: temp_dir.to_string_lossy().to_string(),
            provider: AiProviderKind::OpenAiCompatible,
            base_url: Some("https://example.com/ api\n".to_string()),
            selected_model: None,
        };
        let err2 = ai_save_provider_settings(req2).unwrap_err();
        assert!(err2.contains("spaces or newline characters"));

        // Rejects tabs and control characters in base_url
        let req_tab = AiProviderSettingsSaveRequest {
            project_path: temp_dir.to_string_lossy().to_string(),
            provider: AiProviderKind::OpenAiCompatible,
            base_url: Some("https://example.com/\tapi".to_string()),
            selected_model: None,
        };
        let err_tab = ai_save_provider_settings(req_tab).unwrap_err();
        assert!(err_tab.contains("spaces or newline characters"));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn ai_set_api_key_rejects_newlines() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_ai_key_test_{}.grimoire",
            crate::helpers::timestamp_nanos()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let metadata = crate::commands::load_or_create_metadata(&temp_dir, "Test Project").unwrap();
        crate::commands::initialise_database(&metadata, false).unwrap();

        let req = AiApiKeyRequest {
            project_path: temp_dir.to_string_lossy().to_string(),
            provider: AiProviderKind::OpenAi,
            api_key: "sk-proj-1234\r\nInjectedHeader: value".to_string(),
        };
        let err = ai_set_api_key(req).unwrap_err();
        assert!(err.contains("spaces or newline characters"));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn ai_set_api_key_rejects_spaces_and_tabs() {
        let temp_dir = std::env::temp_dir().join(format!(
            "grimoire_ai_key_spaces_test_{}.grimoire",
            crate::helpers::timestamp_nanos()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let metadata = crate::commands::load_or_create_metadata(&temp_dir, "Test Project").unwrap();
        crate::commands::initialise_database(&metadata, false).unwrap();

        let req_space = AiApiKeyRequest {
            project_path: temp_dir.to_string_lossy().to_string(),
            provider: AiProviderKind::OpenAi,
            api_key: "sk-proj-1234 extra_space".to_string(),
        };
        let err_space = ai_set_api_key(req_space).unwrap_err();
        assert!(err_space.contains("spaces or newline characters"));

        let req_tab = AiApiKeyRequest {
            project_path: temp_dir.to_string_lossy().to_string(),
            provider: AiProviderKind::OpenAi,
            api_key: "sk-proj-1234\textra_tab".to_string(),
        };
        let err_tab = ai_set_api_key(req_tab).unwrap_err();
        assert!(err_tab.contains("spaces or newline characters"));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
