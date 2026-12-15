import { useCallback, useEffect, useState } from "react";
import { DatabaseBackup, HardDriveDownload, Loader2, RotateCcw } from "lucide-react";
import {
  createProjectBackup,
  listProjectBackups,
  restoreProjectBackup,
  type ProjectBackup,
} from "../../app/backup";
import { describeError } from "../../app/project";

type ProjectBackupsProps = {
  projectPath: string;
  /** Flush edits that are still only in memory before the restore replaces them. */
  onBeforeRestore: () => Promise<void>;
  /** Reload the project after a successful restore. */
  onRestored: () => void | Promise<void>;
  /** Called when the restore fails before the reload. */
  onRestoreFailed?: () => void;
};

function kindLabel(kind: string) {
  switch (kind) {
    case "session":
      return "Automatic";
    case "migration":
      return "Before upgrade";
    case "pre-restore":
      return "Before restore";
    default:
      return "Manual";
  }
}

function formatWhen(createdAt: string) {
  const seconds = Number(createdAt);
  if (!Number.isFinite(seconds) || seconds <= 0) return "Unknown time";
  return new Date(seconds * 1000).toLocaleString();
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ProjectBackups({
  projectPath,
  onBeforeRestore,
  onRestored,
  onRestoreFailed,
}: ProjectBackupsProps) {
  const [backups, setBackups] = useState<ProjectBackup[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"create" | "restore" | null>(null);
  const [confirmFile, setConfirmFile] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setBackups(await listProjectBackups(projectPath));
      setError(null);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLoading(false);
    }
  }, [projectPath]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleCreate = async () => {
    setBusy("create");
    setError(null);
    setStatus(null);
    try {
      await createProjectBackup(projectPath);
      await refresh();
      setStatus("Backup created.");
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  };

  const handleRestore = async (fileName: string) => {
    setBusy("restore");
    setError(null);
    setStatus(null);
    try {
      await onBeforeRestore();
    } catch (err) {
      // Nothing was restored, so the workspace and any active restore guard
      // stay as they are. App reports the busy case through this error.
      setError(describeError(err));
      setBusy(null);
      return;
    }
    try {
      await restoreProjectBackup(projectPath, fileName);
      setConfirmFile(null);
      await onRestored();
    } catch (err) {
      onRestoreFailed?.();
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  };

  const latest = backups[0];

  return (
    <div className="settings-section">
      <h3>
        <DatabaseBackup size={14} aria-hidden="true" /> Project Backups
      </h3>
      <p className="tool-hint">
        A copy of this project's database, kept inside the project folder. Grimoire
        makes one before an upgrade, and at most one an hour when you open the
        project. The newest 25 are kept.
      </p>
      <p className="settings-value">
        {loading
          ? "Checking backups…"
          : latest
            ? `Last backup: ${formatWhen(latest.createdAt)} (${kindLabel(latest.kind)})`
            : "No backup yet."}
      </p>
      <div className="inline-actions">
        <button
          className="button button-secondary"
          type="button"
          onClick={() => void handleCreate()}
          disabled={busy !== null}
          aria-label={busy === "create" ? "Creating a project backup" : "Back up this project now"}
        >
          {busy === "create" ? (
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          ) : (
            <HardDriveDownload size={14} aria-hidden="true" />
          )}
          Back up now
        </button>
      </div>
      {status ? (
        <p className="operation-status" role="status">
          {status}
        </p>
      ) : null}
      {error ? (
        <p className="inline-error" role="alert">
          {error}
        </p>
      ) : null}
      {!loading && backups.length > 0 ? (
        <ul className="backup-list" aria-label="Project backups">
          {backups.map((backup) => (
            <li className="backup-row" key={backup.fileName}>
              <div className="backup-row-main">
                <span className="backup-when">{formatWhen(backup.createdAt)}</span>
                <span className="backup-meta">
                  {kindLabel(backup.kind)} · {formatSize(backup.sizeBytes)}
                </span>
              </div>
              {confirmFile === backup.fileName ? (
                <div className="backup-confirm">
                  <p className="inline-error">
                    Restoring replaces the current project data. Grimoire saves a
                    safety copy first.
                  </p>
                  <div className="inline-actions">
                    <button
                      className="button button-secondary"
                      type="button"
                      onClick={() => setConfirmFile(null)}
                      disabled={busy !== null}
                    >
                      Cancel
                    </button>
                    <button
                      className="button button-primary"
                      type="button"
                      onClick={() => void handleRestore(backup.fileName)}
                      disabled={busy !== null}
                      aria-label={`Restore backup from ${formatWhen(backup.createdAt)}`}
                    >
                      {busy === "restore" ? (
                        <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                      ) : (
                        <RotateCcw size={14} aria-hidden="true" />
                      )}
                      Restore
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={() => setConfirmFile(backup.fileName)}
                  disabled={busy !== null}
                  aria-label={`Restore backup from ${formatWhen(backup.createdAt)}`}
                >
                  <RotateCcw size={14} aria-hidden="true" /> Restore
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
