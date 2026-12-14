// src/features/settings/SettingsPanel.tsx
import { useEffect } from "react";
import { Settings, X, Moon, SunMedium, Globe, Key, Trash2 } from "lucide-react";
import type { AiProviderKind } from "../../app/ai";
import { providerLabels } from "../../app/ai";
import { ProjectBackups } from "./ProjectBackups";
import { UpdateCheck } from "./UpdateCheck";

interface SettingsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  theme: "dark" | "ivory";
  onThemeChange: (theme: "dark" | "ivory") => void;
  projectName: string;
  projectPath: string;
  ollamaUrl: string;
  onOllamaUrlChange: (url: string) => void;
  activeProvider: AiProviderKind;
  onProviderChange: (provider: AiProviderKind) => void;
  apiKey: string;
  onApiKeyChange: (key: string) => void;
  onApiKeySave: () => void;
  onApiKeyDelete: () => void;
  hasApiKey: boolean;
  /** Flush unsaved edits before a backup restore replaces them. */
  onBeforeRestore: () => Promise<void>;
  /** Reload the project after a backup restore. */
  onProjectRestored: () => void | Promise<void>;
}

export function SettingsPanel({
  isOpen,
  onClose,
  theme,
  onThemeChange,
  projectName,
  projectPath,
  ollamaUrl,
  onOllamaUrlChange,
  activeProvider,
  onProviderChange,
  apiKey,
  onApiKeyChange,
  onApiKeySave,
  onApiKeyDelete,
  hasApiKey,
  onBeforeRestore,
  onProjectRestored,
}: SettingsPanelProps) {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="onboarding-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <section className="onboarding-panel settings-panel">
        <button className="icon-button dismiss" type="button" aria-label="Close settings" title="Close settings" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
        <p className="eyebrow">Settings</p>
        <h2 id="settings-title">Project Settings</h2>

        <div className="settings-section">
          <h3><Settings size={14} aria-hidden="true" /> Project</h3>
          {/* Read-only: this release has no rename command, so an editable
              field only dropped each keystroke (issue #103). */}
          <p className="settings-label">Project Name</p>
          <p className="settings-value">{projectName}</p>
          <p className="tool-hint">A project keeps the name you gave it when you created it.</p>
          <p className="tool-hint">{projectPath}</p>
        </div>

        {projectPath ? (
          <ProjectBackups
            projectPath={projectPath}
            onBeforeRestore={onBeforeRestore}
            onRestored={onProjectRestored}
          />
        ) : null}

        <div className="settings-section">
          <h3><Moon size={14} aria-hidden="true" /> Appearance</h3>
          <div className="provider-grid">
            <button
              className={theme === "dark" ? "provider-button active" : "provider-button"}
              type="button"
              aria-pressed={theme === "dark"}
              onClick={() => onThemeChange("dark")}
            >
              <span><Moon size={14} aria-hidden="true" /> Dark</span>
            </button>
            <button
              className={theme === "ivory" ? "provider-button active" : "provider-button"}
              type="button"
              aria-pressed={theme === "ivory"}
              onClick={() => onThemeChange("ivory")}
            >
              <span><SunMedium size={14} aria-hidden="true" /> Ivory</span>
            </button>
          </div>
        </div>

        <div className="settings-section">
          <h3><Globe size={14} aria-hidden="true" /> AI Provider</h3>
          <div className="provider-grid" role="radiogroup" aria-label="AI Provider">
            {(["ollama", "openAi", "openAiCompatible", "anthropic", "googleAiStudio"] as AiProviderKind[]).map((p) => (
              <button
                key={p}
                className={activeProvider === p ? "provider-button active" : "provider-button"}
                type="button"
                role="radio"
                aria-label={providerLabels[p]}
                aria-checked={activeProvider === p}
                onClick={() => onProviderChange(p)}
              >
                <span>{providerLabels[p]}</span>
                <small>{p === "ollama" ? "Local" : "Cloud"}</small>
              </button>
            ))}
          </div>
        </div>

        {activeProvider === "ollama" && (
          <div className="settings-section">
            <h3><Globe size={14} aria-hidden="true" /> Ollama</h3>
            <label className="settings-label" htmlFor="settings-ollama-url">Ollama URL</label>
            <input
              id="settings-ollama-url"
              className="compact-input"
              value={ollamaUrl}
              onChange={(e) => onOllamaUrlChange(e.target.value)}
              placeholder="http://127.0.0.1:11434"
            />
          </div>
        )}

        {activeProvider !== "ollama" && (
          <div className="settings-section">
            <h3><Key size={14} aria-hidden="true" /> API Key</h3>
            <label className="settings-label" htmlFor="settings-api-key">API Key</label>
            <input
              id="settings-api-key"
              className="compact-input"
              type="password"
              value={apiKey}
              onChange={(e) => onApiKeyChange(e.target.value)}
              placeholder={`Paste ${providerLabels[activeProvider]} API key`}
            />
            <div className="inline-actions">
              <button
                className="button button-primary"
                type="button"
                onClick={onApiKeySave}
                disabled={!apiKey.trim()}
                aria-label={
                  !apiKey.trim()
                    ? "Save API key (disabled: enter an API key first)"
                    : `Save API key for ${providerLabels[activeProvider]}`
                }
                title={
                  !apiKey.trim()
                    ? "Enter an API key first to save"
                    : `Save API key for ${providerLabels[activeProvider]}`
                }
              >
                <Key size={16} aria-hidden="true" /> Save Key
              </button>
              <button
                className="button button-secondary"
                type="button"
                onClick={onApiKeyDelete}
                disabled={!hasApiKey}
                aria-label={
                  !hasApiKey
                    ? "Delete API key (disabled: no saved API key)"
                    : `Delete saved API key for ${providerLabels[activeProvider]}`
                }
                title={
                  !hasApiKey
                    ? "No saved API key to delete"
                    : `Delete saved API key for ${providerLabels[activeProvider]}`
                }
              >
                <Trash2 size={16} aria-hidden="true" /> Delete Key
              </button>
            </div>
          </div>
        )}

        <UpdateCheck />
      </section>
    </div>
  );
}
