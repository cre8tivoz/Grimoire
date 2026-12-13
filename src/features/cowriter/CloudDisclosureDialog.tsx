// src/features/cowriter/CloudDisclosureDialog.tsx
// The consent gate for cloud providers (issue #99). Grimoire records consent
// only when the user presses the send button. Cancel keeps the current
// provider, so no writing goes to the cloud by accident.
import { useEffect, useRef } from "react";
import { ShieldCheck } from "lucide-react";
import type { AiProviderKind } from "../../app/ai";
import { providerLabels } from "../../app/ai";

/** Copy for the rare case where the backend sends none, e.g. in a test mock. */
const FALLBACK_CLOUD_DISCLOSURE_COPY =
  "Cloud model disclosure\n\nGrimoire will send your prompt, relevant Vault excerpts, and active Canvas context to the selected provider. That provider's privacy policy, data processing terms, retention rules, and billing terms apply.\n\nDo not use a cloud provider for private, confidential, regulated, or sensitive manuscript material unless you are comfortable with that provider receiving it under its terms.";

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/** Splits the disclosure into paragraphs and drops the old heading line. */
function disclosureParagraphs(copy: string): string[] {
  const paragraphs = copy.trim().split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  if (paragraphs[0]?.toLowerCase() === "cloud model disclosure") return paragraphs.slice(1);
  return paragraphs;
}

export function CloudDisclosureDialog({
  provider,
  copy,
  busy,
  error,
  onAccept,
  onCancel,
}: {
  provider: AiProviderKind;
  copy: string;
  busy: boolean;
  error: string | null;
  onAccept: () => void;
  onCancel: () => void;
}) {
  const panelRef = useRef<HTMLElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const label = providerLabels[provider];
  const titleId = "cloud-disclosure-title";

  // Focus the safe choice first, then hand focus back to the control that
  // opened the dialog. Escape, Cancel and send all take this path.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus();
    return () => {
      if (previous && previous !== document.body && document.contains(previous)) previous.focus();
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!busy) onCancel();
        return;
      }
      if (event.key !== "Tab") return;

      // Keep Tab inside the dialog, so the controls behind it stay out of reach.
      const panel = panelRef.current;
      if (!panel) return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !panel.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !panel.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy, onCancel]);

  const paragraphs = disclosureParagraphs(copy.trim() ? copy : FALLBACK_CLOUD_DISCLOSURE_COPY);

  return (
    <div
      className="onboarding-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <section ref={panelRef} className="onboarding-panel disclosure-panel">
        <p className="eyebrow">Cloud model disclosure</p>
        <h2 id={titleId}>Send to {label}?</h2>
        <div className="disclosure-copy">
          <p>Grimoire will send text to {label}. Read this before you accept:</p>
          {paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
        </div>
        {error ? <p className="inline-error" role="alert">{error}</p> : null}
        <div className="inline-actions">
          <button ref={cancelRef} className="button button-secondary" type="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button className="button button-primary" type="button" onClick={onAccept} disabled={busy} aria-busy={busy}>
            <ShieldCheck size={16} aria-hidden="true" />
            {busy ? "Recording consent…" : `Send to ${label}`}
          </button>
        </div>
      </section>
    </div>
  );
}
