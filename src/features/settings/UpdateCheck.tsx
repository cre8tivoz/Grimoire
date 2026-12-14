import { useEffect, useState } from "react";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { describeError } from "../../app/project";
import {
  checkForUpdates,
  getAppVersion,
  openReleasePage,
  type UpdateCheckResult,
} from "../../app/updates";

export function UpdateCheck() {
  const [version, setVersion] = useState<string | null>(null);
  const [versionFailed, setVersionFailed] = useState(false);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getAppVersion()
      .then((value) => {
        if (!cancelled) setVersion(value);
      })
      .catch(() => {
        if (!cancelled) setVersionFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCheck = async () => {
    setChecking(true);
    setError(null);
    setResult(null);
    try {
      setResult(await checkForUpdates());
    } catch (err) {
      setError(describeError(err));
    } finally {
      setChecking(false);
    }
  };

  const handleOpenRelease = async () => {
    if (!result) return;
    setError(null);
    try {
      await openReleasePage(result.releaseUrl);
    } catch (err) {
      setError(describeError(err));
    }
  };

  const shownVersion = result?.currentVersion ?? version;

  return (
    <div className="settings-section">
      <h3>
        <RefreshCw size={14} aria-hidden="true" /> Updates
      </h3>
      <p className="settings-value">
        {shownVersion
          ? `Grimoire ${shownVersion}`
          : versionFailed
            ? "Grimoire version unavailable"
            : "Grimoire version…"}
      </p>
      <p className="tool-hint">
        Check GitHub for a newer release. Grimoire does not download or install
        updates.
      </p>
      <div className="inline-actions">
        <button
          className="button button-secondary"
          type="button"
          onClick={() => void handleCheck()}
          disabled={checking}
          aria-label={checking ? "Checking for updates" : "Check for Updates"}
        >
          {checking ? (
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw size={14} aria-hidden="true" />
          )}
          {checking ? "Checking…" : "Check for Updates"}
        </button>
      </div>
      {result ? (
        <p className="operation-status" role="status">
          {result.updateAvailable
            ? `Version ${result.latestVersion} is available.`
            : `Grimoire ${result.currentVersion} is up to date.`}
        </p>
      ) : null}
      {result?.updateAvailable ? (
        <div className="inline-actions">
          <button
            className="button button-primary"
            type="button"
            onClick={() => void handleOpenRelease()}
          >
            <ExternalLink size={14} aria-hidden="true" /> Open release page
          </button>
        </div>
      ) : null}
      {error ? (
        <p className="inline-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
