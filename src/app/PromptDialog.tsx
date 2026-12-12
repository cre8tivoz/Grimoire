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

type PendingPrompt = PromptOptions & { resolve: (value: string | null) => void };

function PromptDialog({
  request,
  onClose,
}: {
  request: PendingPrompt;
  onClose: (value: string | null) => void;
}) {
  const [value, setValue] = useState(request.initialValue ?? "");
  const fieldRef = useRef<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null>(null);

  useEffect(() => {
    const field = fieldRef.current;
    field?.focus();
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.select();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const titleId = "prompt-dialog-title";
  const fieldId = "prompt-dialog-field";
  const canSubmit = value.trim().length > 0;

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
        className="onboarding-panel prompt-panel"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit) onClose(value.trim());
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

  const ask = useCallback((options: PromptOptions) => new Promise<string | null>((resolve) => {
    // A second ask while one is open cancels the first, never leaves it hanging.
    resolveRef.current?.(null);
    resolveRef.current = resolve;
    setRequest({ ...options, resolve });
  }), []);

  const close = useCallback((value: string | null) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setRequest(null);
    resolve?.(value);
  }, []);

  return {
    ask,
    dialog: request ? <PromptDialog request={request} onClose={close} /> : null,
  };
}
