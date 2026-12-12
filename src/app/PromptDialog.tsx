// src/app/PromptDialog.tsx
// In-app text prompt. The macOS desktop webview does not implement
// `window.prompt()` (wry has no `runJavaScriptTextInputPanel`), so every flow
// that asks for a name uses this dialog instead.
import { useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

export type PromptChoice = { value: string; label: string };

export type PromptOptions = {
  title: string;
  label: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  /** Renders a select instead of a text field. */
  choices?: PromptChoice[];
  multiline?: boolean;
};

type PendingPrompt = PromptOptions & { id: number; resolve: (value: string | null) => void };

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

function PromptDialog({
  request,
  onClose,
}: {
  request: PendingPrompt;
  onClose: (value: string | null) => void;
}) {
  const [value, setValue] = useState(request.initialValue ?? "");
  const fieldRef = useRef<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null>(null);
  const panelRef = useRef<HTMLFormElement | null>(null);

  // Focus the field on open, then hand focus back to the control that opened
  // the prompt. Escape, Cancel and submit all take this path.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const field = fieldRef.current;
    field?.focus();
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.select();
    return () => {
      if (previous && previous !== document.body && document.contains(previous)) previous.focus();
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose(null);
        return;
      }
      if (event.key !== "Tab") return;

      // Keep Tab inside the dialog. The backdrop blocks the pointer, and this
      // blocks the keyboard from reaching project and panel controls behind it.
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
  }, [onClose]);

  const titleId = "prompt-dialog-title";
  const fieldId = "prompt-dialog-field";
  const canSubmit = value.trim().length > 0;
  const submit = () => {
    if (canSubmit) onClose(value.trim());
  };

  return (
    <div
      className="onboarding-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose(null);
      }}
    >
      <form
        ref={panelRef}
        className="onboarding-panel prompt-panel"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <button
          className="icon-button dismiss"
          type="button"
          aria-label="Close dialog"
          title="Close dialog"
          onClick={() => onClose(null)}
        >
          <X size={16} aria-hidden="true" />
        </button>
        <p className="eyebrow">Grimoire</p>
        <h2 id={titleId}>{request.title}</h2>
        <div className="prompt-field">
          <label className="settings-label" htmlFor={fieldId}>{request.label}</label>
          {request.choices ? (
            <select
              id={fieldId}
              className="compact-input"
              value={value}
              ref={(node) => { fieldRef.current = node; }}
              onChange={(event) => setValue(event.target.value)}
            >
              {request.choices.map((choice) => (
                <option key={choice.value} value={choice.value}>{choice.label}</option>
              ))}
            </select>
          ) : request.multiline ? (
            <textarea
              id={fieldId}
              className="compact-input sp-textarea"
              rows={3}
              value={value}
              placeholder={request.placeholder}
              ref={(node) => { fieldRef.current = node; }}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                // Enter submits; Shift+Enter keeps the newline. Skip Enter
                // while an IME composition is active.
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  submit();
                }
              }}
            />
          ) : (
            <input
              id={fieldId}
              className="compact-input"
              type="text"
              value={value}
              placeholder={request.placeholder}
              ref={(node) => { fieldRef.current = node; }}
              onChange={(event) => setValue(event.target.value)}
            />
          )}
        </div>
        <div className="inline-actions">
          <button className="button button-secondary" type="button" onClick={() => onClose(null)}>
            Cancel
          </button>
          <button className="button button-primary" type="submit" disabled={!canSubmit}>
            {request.confirmLabel ?? "Create"}
          </button>
        </div>
      </form>
    </div>
  );
}

/**
 * Promise-based prompt. `ask` returns the trimmed value, or `null` when the
 * user cancels, so callers read like the old `window.prompt` code.
 */
export function usePromptDialog() {
  const [request, setRequest] = useState<PendingPrompt | null>(null);
  const resolveRef = useRef<((value: string | null) => void) | null>(null);
  const nextIdRef = useRef(0);

  const ask = useCallback((options: PromptOptions) => new Promise<string | null>((resolve) => {
    // A second ask while one is open cancels the first, never leaves it hanging.
    resolveRef.current?.(null);
    resolveRef.current = resolve;
    nextIdRef.current += 1;
    // Each request gets an id, used as the dialog key, so a new request can
    // never inherit the previous request's draft text.
    setRequest({ ...options, id: nextIdRef.current, resolve });
  }), []);

  const close = useCallback((value: string | null) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setRequest(null);
    resolve?.(value);
  }, []);

  return {
    ask,
    dialog: request ? <PromptDialog key={request.id} request={request} onClose={close} /> : null,
  };
}
