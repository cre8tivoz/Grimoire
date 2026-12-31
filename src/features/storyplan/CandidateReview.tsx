// src/features/storyplan/CandidateReview.tsx
// Candidate review UI — Fabula-style convergent iteration (Sprint 4).
import { confirm as confirmDialog } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check, Copy, History, ShieldAlert, ShieldCheck, ShieldOff, X,
} from "lucide-react";
import { describeError } from "../../app/project";
import {
  listStoryCandidates, resolveStoryCandidate,
  type StoryCandidate,
} from "../../app/storyplan";
import type { WardScanHit } from "../../app/vault";

interface CandidateReviewProps {
  projectPath: string;
  targetKind: "plan" | "scene" | "beat" | "script";
  targetId: string;
  linkedItemId?: string | null;
  showToast: (msg: string) => void;
  onSelectItem: (itemId: string) => void;
  refreshKey: number;
}

type WardTone = "clean" | "warn" | "block" | "unscanned";

function wardLabel(hits: WardScanHit[], scanned: boolean): { tone: WardTone; label: string } {
  // Hits ALWAYS take precedence over the scanned flag. A candidate carrying a
  // blocking hit must block even if the flag says wards never ran — otherwise a
  // migrated or mislabelled row could present blocking prose as acceptable
  // (Codex P1 on PR #27). Defence in depth: the migration backfills the flag,
  // and this ordering means a missed backfill still cannot unblock bad prose.
  const blocking = hits.filter((h) => h.severity === "block");
  if (blocking.length > 0) {
    return { tone: "block", label: `${blocking.length} blocking` };
  }
  if (hits.length > 0) {
    return { tone: "warn", label: `${hits.length} warning${hits.length === 1 ? "" : "s"}` };
  }
  // No hits recorded — only now does the flag decide whether that means
  // "scanned and clean" or "never checked".
  if (!scanned) return { tone: "unscanned", label: "Wards not run" };
  return { tone: "clean", label: "No slop detected" };
}

function wardClassName(tone: WardTone): string {
  if (tone === "block") return "ward-block";
  if (tone === "warn") return "ward-warn";
  if (tone === "unscanned") return "ward-unscanned";
  return "ward-clean";
}

function wardIcon(tone: WardTone) {
  if (tone === "clean") return <ShieldCheck size={11} aria-hidden="true" />;
  if (tone === "unscanned") return <ShieldOff size={11} aria-hidden="true" />;
  return <ShieldAlert size={11} aria-hidden="true" />;
}

function severityClass(severity: string): string {
  return severity === "block" ? "ward-block" : "ward-warn";
}

export function CandidateReview({
  projectPath,
  targetKind,
  targetId,
  linkedItemId,
  showToast,
  onSelectItem,
  refreshKey,
}: CandidateReviewProps) {
  const [candidates, setCandidates] = useState<StoryCandidate[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  const reload = useCallback(async () => {
    if (!targetId) return;
    setLoading(true);
    try {
      const list = await listStoryCandidates(projectPath, targetKind, targetId);
      setCandidates(list);
    } catch (err) {
      showToast(describeError(err));
    } finally {
      setLoading(false);
    }
  }, [projectPath, targetKind, targetId, showToast]);

  useEffect(() => {
    // Load while collapsed too: the header shows how many variants are stored.
    void reload();
  }, [open, refreshKey, reload]);

  const handleAccept = useCallback(async (candidate: StoryCandidate) => {
    setBusyId(candidate.id);
    let accepted = false;
    try {
      await resolveStoryCandidate(projectPath, candidate.id, "accepted");
      accepted = true;
      showToast("Candidate accepted — plan updated.");
      if (linkedItemId) {
        const send = await confirmDialog(
          "Send the accepted text to the Canvas (the linked Vault item)?",
          { title: "Send to Canvas", kind: "info" },
        );
        if (send) onSelectItem(linkedItemId);
      }
    } catch (err) {
      showToast(describeError(err));
    } finally {
      // The acceptance is committed even if the optional Canvas prompt fails,
      // so refresh the list before the controls come back.
      if (accepted) await reload();
      setBusyId("");
    }
  }, [projectPath, linkedItemId, onSelectItem, reload, showToast]);

  const handleReject = useCallback(async (candidate: StoryCandidate) => {
    setBusyId(candidate.id);
    try {
      await resolveStoryCandidate(projectPath, candidate.id, "rejected");
      showToast("Candidate rejected.");
      await reload();
    } catch (err) {
      showToast(describeError(err));
    } finally {
      setBusyId("");
    }
  }, [projectPath, reload, showToast]);

  const handleCopy = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      showToast("Copied to clipboard.");
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = window.setTimeout(() => {
        setCopiedId(null);
        copyTimeoutRef.current = null;
      }, 2000);
    } catch {
      showToast("Could not copy.");
    }
  }, [showToast]);

  const pending = candidates.filter((c) => c.status === "pending");
  const resolved = candidates.filter((c) => c.status !== "pending");
  const bodyId = `candidate-body-${targetKind}-${targetId}`;

  return (
    <div className="sp-candidate-review">
      <button
        className="sp-section-toggle"
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ShieldCheck size={14} aria-hidden="true" /> : <ShieldAlert size={14} aria-hidden="true" />}
        <span className="sp-section-label">
          <History size={13} aria-hidden="true" />
          Review Candidates
        </span>
        <small>{candidates.length} stored</small>
      </button>

      {open && (
        <div className="sp-candidate-body" id={bodyId}>
          {loading ? (
            <p className="sp-candidate-empty">Loading…</p>
          ) : candidates.length === 0 ? (
            <div className="sp-candidate-empty">
              <ShieldCheck size={18} aria-hidden="true" />
              <span>No candidates yet. Regenerate this layer to compare variants.</span>
            </div>
          ) : (
            <>
              {pending.length > 0 && (
                <div className="sp-candidate-group">
                  <strong className="sp-candidate-group-title">Pending</strong>
                  {pending.map((candidate) => {
                    const wardHits = candidate.wardScan ?? [];
                    const ward = wardLabel(wardHits, candidate.wardScanned);
                    const acceptLabel = linkedItemId ? "Accept & Send to Canvas" : "Accept";
                    const acceptDisabled = busyId === candidate.id || ward.tone === "block";
                    const candidateNum = candidate.candidateIndex + 1;
                    const copyLabel = copiedId === candidate.id
                      ? `Copied candidate #${candidateNum} text`
                      : `Copy candidate #${candidateNum} text`;
                    return (
                      <div key={candidate.id} className="sp-candidate-card">
                        <div className="sp-candidate-head">
                          <span className="sp-badge">#{candidateNum}</span>
                          <span className={`sp-ward-pill ${wardClassName(ward.tone)}`}>
                            {wardIcon(ward.tone)}
                            {ward.label}
                          </span>
                          <div className="sp-row-actions">
                            <button
                              type="button"
                              aria-label={copyLabel}
                              title={copyLabel}
                              onClick={() => void handleCopy(candidate.id, candidate.content)}
                            >
                              {copiedId === candidate.id ? (
                                <Check size={12} aria-hidden="true" />
                              ) : (
                                <Copy size={12} aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        </div>
                        <p className="sp-candidate-content">{candidate.content}</p>
                        {wardHits.length > 0 && (
                          <ul className="sp-ward-hits">
                            {wardHits.map((hit, i) => (
                              <li key={i} className={severityClass(hit.severity)}>
                                <strong>{hit.value}</strong>
                                <span className="sp-ward-count">×{hit.count}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        <div className="sp-candidate-actions">
                          <button
                            className="button button-primary"
                            type="button"
                            disabled={acceptDisabled}
                            aria-label={`${acceptLabel} for candidate #${candidateNum}`}
                            title={`${acceptLabel} for candidate #${candidateNum}`}
                            onClick={() => void handleAccept(candidate)}
                          >
                            <Check size={14} aria-hidden="true" />
                            {acceptLabel}
                          </button>
                          <button
                            className="button button-secondary"
                            type="button"
                            disabled={busyId === candidate.id}
                            aria-label={`Reject candidate #${candidateNum}`}
                            title={`Reject candidate #${candidateNum}`}
                            onClick={() => void handleReject(candidate)}
                          >
                            <X size={14} aria-hidden="true" /> Reject
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {resolved.length > 0 && (
                <details className="sp-candidate-group">
                  <summary className="sp-candidate-group-title">
                    History ({resolved.length})
                  </summary>
                  {resolved.map((candidate) => {
                    const candidateNum = candidate.candidateIndex + 1;
                    const copyLabel = copiedId === candidate.id
                      ? `Copied candidate #${candidateNum} text`
                      : `Copy candidate #${candidateNum} text`;
                    return (
                      <div key={candidate.id} className="sp-candidate-card historical">
                        <div className="sp-candidate-head">
                          <span className="sp-badge">#{candidateNum}</span>
                          <span className={`sp-status-pill ${candidate.status}`}>{candidate.status}</span>
                          <div className="sp-row-actions">
                            <button
                              type="button"
                              aria-label={copyLabel}
                              title={copyLabel}
                              onClick={() => void handleCopy(candidate.id, candidate.content)}
                            >
                              {copiedId === candidate.id ? (
                                <Check size={12} aria-hidden="true" />
                              ) : (
                                <Copy size={12} aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        </div>
                        <p className="sp-candidate-content">{candidate.content}</p>
                      </div>
                    );
                  })}
                </details>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
