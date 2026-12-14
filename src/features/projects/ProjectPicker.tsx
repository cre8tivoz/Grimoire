// src/features/projects/ProjectPicker.tsx
import {
  AlertTriangle, Archive, BookOpenText, FileText, FolderOpen, History, Loader2, Plus, X,
} from "lucide-react";
import { useState } from "react";
import { compactPath, type RecentProject } from "../../app/project";

type ProjectPickerProps = {
  /** A failed backend bridge, shown instead of silent dead buttons. */
  bootError: string | null;
  /** A failed reopen of the last project, with its reason. */
  restoreError: string | null;
  recentProjects: RecentProject[];
  onCreateProject: (name: string, parentDir?: string) => Promise<boolean>;
  /** Shows the folder picker and returns the chosen parent folder, if any. */
  onChooseLocation: () => Promise<string | null>;
  onOpenProject: () => Promise<void>;
  onChooseRecoveryProject: () => Promise<void>;
  /** Opens the demo. Resolves null on success, or the reason it failed. */
  onLoadDemo: () => Promise<string | null>;
  onOpenRecent: (project: RecentProject) => void;
  onRemoveRecent: (project: RecentProject) => void;
};

export function ProjectPicker(props: ProjectPickerProps) {
  const [pickerName, setPickerName] = useState("");
  const [pickerParentDir, setPickerParentDir] = useState("");
  /** A Load Demo failure stays on the picker, where the Dock cannot cover it. */
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [demoLoading, setDemoLoading] = useState(false);

  const handleChooseLocation = async () => {
    const selected = await props.onChooseLocation();
    if (selected) setPickerParentDir(selected);
  };

  const handleLoadDemo = async () => {
    setDemoLoading(true);
    try {
      // Clear only after success, so a retry keeps its panel and label.
      setPickerError(await props.onLoadDemo());
    } catch (error) {
      // onLoadDemo reports its own reason. This guard keeps the panel alive if
      // that ever changes.
      setPickerError(String(error));
    } finally {
      setDemoLoading(false);
    }
  };

  return (
    <section className="project-picker" role="dialog" aria-label="Open or create project">
      <div className="project-picker-inner">
        <div className="project-picker-header">
          <BookOpenText size={32} style={{ color: "var(--accent-bronze-bright)" }} />
          <h2>Welcome to Grimoire</h2>
          <p className="project-picker-subtitle">
            Local-first writing studio with Vault memory.
          </p>
        </div>

        {props.bootError && (
          <div className="project-picker-error" role="alert">
            <AlertTriangle size={15} aria-hidden="true" />
            <div>
              <strong>The desktop backend is unreachable.</strong>
              <span>{props.bootError}</span>
              <span className="project-picker-error-hint">
                Project actions are disabled until this is resolved.
              </span>
            </div>
          </div>
        )}

        {props.restoreError && (
          <div className="project-picker-error" role="alert">
            <AlertTriangle size={15} aria-hidden="true" />
            <div>
              <strong>Your last project did not open.</strong>
              <span>{props.restoreError}</span>
              <span className="project-picker-error-hint">
                Choose a project below, or create a new one.
              </span>
            </div>
          </div>
        )}

        <div className="project-picker-actions">
          <div className="project-picker-create">
            <div className="project-picker-location">
              <button
                className="button button-secondary"
                type="button"
                onClick={() => void handleChooseLocation()}
              >
                <FolderOpen size={15} aria-hidden="true" /> Choose location
              </button>
              <span
                className="project-picker-location-path"
                title={pickerParentDir || "Documents/Grimoire Projects"}
              >
                {pickerParentDir ? compactPath(pickerParentDir) : "Default: Documents/Grimoire Projects"}
              </span>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (pickerName.trim()) {
                  const created = await props.onCreateProject(pickerName.trim(), pickerParentDir || undefined);
                  // Keep the name and location so a retry uses the same folder.
                  if (created) {
                    setPickerName("");
                    setPickerParentDir("");
                  }
                }
              }}
            >
              <input
                className="input"
                type="text"
                placeholder="Project name"
                value={pickerName}
                onChange={e => setPickerName(e.target.value)}
              />
              <button className="button button-primary" type="submit">
                <Plus size={16} /> Create New Project
              </button>
            </form>
          </div>

          <button className="button button-secondary" type="button" onClick={() => void props.onOpenProject()}>
            <Archive size={16} /> Open Existing Project
          </button>
          <button className="button button-secondary" type="button" onClick={() => void props.onChooseRecoveryProject()}>
            <History size={16} /> Restore from Backup
          </button>
          <button
            className="button button-secondary"
            type="button"
            onClick={() => void handleLoadDemo()}
            disabled={demoLoading}
          >
            {demoLoading
              ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              : <FileText size={16} />}
            {demoLoading ? "Loading demo…" : "Load Demo"}
          </button>
        </div>

        {pickerError && (
          <div className="project-picker-error" role="alert">
            <AlertTriangle size={16} aria-hidden="true" />
            <div>
              <strong>Load Demo failed.</strong>
              <span>{pickerError}</span>
              <button
                className="text-button"
                type="button"
                onClick={() => void handleLoadDemo()}
                disabled={demoLoading}
              >
                {demoLoading ? "Trying again…" : "Try again"}
              </button>
            </div>
          </div>
        )}

        {props.recentProjects.length > 0 && (
          <div className="project-picker-recent">
            <h3>Recent Projects</h3>
            <ul className="recent-list">
              {props.recentProjects.map(rp => (
                <li key={rp.path} className="recent-project-item">
                  <button className="recent-project-button" type="button" onClick={() => props.onOpenRecent(rp)}>
                    <FileText size={14} aria-hidden="true" />
                    <div>
                      <span className="recent-name">{rp.name}</span>
                      <span className="recent-path">{compactPath(rp.path)}</span>
                    </div>
                  </button>
                  <button
                    className="icon-button recent-remove-button"
                    type="button"
                    aria-label={`Remove "${rp.name}" from recent projects`}
                    title={`Remove "${rp.name}" from recent projects`}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onRemoveRecent(rp);
                    }}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
