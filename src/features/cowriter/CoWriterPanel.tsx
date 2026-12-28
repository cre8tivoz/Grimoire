// src/features/cowriter/CoWriterPanel.tsx
import {
  BrainCircuit, ChevronRight, Loader2,
  Search, Sparkles, WandSparkles, Copy, Check, X, ShieldCheck,
  Trash2, Info, Plus,
} from "lucide-react";
import { useCallback, useRef } from "react";
import type {
  SearchChunkResult, BannedWord, ClicheHit, WardScanHit, WardSeverity,
} from "../../app/vault";
import type { AiProviderKind, AiProviderSettings, AiProviderModelsResponse } from "../../app/ai";
import { providerLabels, cloudProvider } from "../../app/ai";
import type { AsyncState, ToolSectionId } from "../../components/types";
import { PanelHeader } from "../../components/PanelHeader";
import { CollapsedRail } from "../../components/CollapsedRail";
import { ToolAccordion } from "../../components/ToolAccordion";

const AI_PROVIDERS: AiProviderKind[] = ["ollama", "openAi", "openAiCompatible", "anthropic", "googleAiStudio"];

interface CoWriterPanelProps {
  rightCollapsed: boolean;
  activeProvider: AiProviderKind;
  selectedModel: string;
  providerLabels: Record<AiProviderKind, string>;
  providerModels: AiProviderModelsResponse | null;
  activeProviderSettings: AiProviderSettings | null;
  activeProviderIsCloud: boolean;
  openToolSectionSet: Set<ToolSectionId>;
  // Engine state
  engineState: AsyncState; engineStatus: string; engineError: string | null;
  modelDraft: string; modelOptions: string[];
  apiKeyDraft: string; baseUrlDraft: string;
  // Cowriter state
  cowriterPrompt: string; cowriterState: AsyncState; cowriterStatus: string;
  cowriterAnswer: string; cowriterError: string | null;
  retrievalResults: SearchChunkResult[]; answerWardHits: WardScanHit[]; answerClicheHits: ClicheHit[];
  // Wards state
  wards: BannedWord[]; wardInput: string; wardSeverity: WardSeverity; wardState: AsyncState; wardStatus: string;
  // Search pass-through
  searchResults: SearchChunkResult[];
  // Handlers
  onToggleToolSection: (id: ToolSectionId) => void;
  onRefreshEngine: () => void; onProviderTest: () => void;
  onProviderSelection: (p: AiProviderKind) => void;
  onModelDraftChange: (v: string) => void;
  onApiKeyDraftChange: (v: string) => void; onBaseUrlDraftChange: (v: string) => void;
  onApiKeySave: (e?: React.FormEvent) => void; onApiKeyDelete: () => void;
  onEngineSettingsSave: (e: React.FormEvent) => void;
  onCowriterPromptChange: (v: string) => void; onRunCowriter: () => void;
  // True while the active item is archiving: the Canvas takes no insertion.
  insertDisabled?: boolean;
  onInsertAnswer: () => void; onCopyAnswer: () => void;
  onDiscardAnswer: () => void; onRewriteClean: () => void;
  onWardInputChange: (v: string) => void; onWardSeverityChange: (v: WardSeverity) => void;
  onWardAdd: (e: React.FormEvent) => void; onWardRemove: (id: string) => void;
  onSelectItem: (id: string) => void;
  onExpandRight: () => void; onCollapseRight: () => void;
}

function providerReady(
  provider: AiProviderKind, settings: AiProviderSettings | null, models: AiProviderModelsResponse | null,
): boolean {
  if (provider === "ollama") return Boolean(models?.reachable && (models.selectedModel || models.models.length > 0));
  return Boolean(settings?.apiKeyPresent);
}

function retrievalLabels(state: AsyncState, status: string): string[] {
  if (state === "working") return [status, "Reading canon traces", "Checking slop wards", "Composing grounded answer"];
  if (state === "success") return [status, "Citations ready", "Insertion requires user action"];
  return ["Consulting the Vault", "Reading canon traces", "Checking slop wards", "Composing grounded answer"];
}

function CitationList({ results }: { results: SearchChunkResult[] }) {
  if (results.length === 0) return null;
  return (
    <div className="citation-list">
      <strong>Citations</strong>
      {results.slice(0, 3).map((result, i) => (
        <span key={result.chunkId}>[{i + 1}] {result.vaultPath}</span>
      ))}
    </div>
  );
}

function WardWarnings({ hits }: { hits: WardScanHit[] }) {
  if (hits.length === 0) return null;
  return (
    <div className="ward-warning">
      <Sparkles size={15} aria-hidden="true" />
      <span>Wards found {hits.map(h => `${h.value} (${h.count})`).join(", ")}. This is a warning, not a perfect style check.</span>
    </div>
  );
}

function clicheSummary(hits: ClicheHit[]) {
  return hits.map(h => `${h.value} (${h.count})`).join(", ");
}

function ClicheWarnings({ hits }: { hits: ClicheHit[] }) {
  if (hits.length === 0) return null;
  return (
    <div className="ward-warning">
      <Sparkles size={15} aria-hidden="true" />
      <span>Cliché list found {clicheSummary(hits)}. This is a fixed phrase list, not an AI style check.</span>
    </div>
  );
}

function ResultList({ results, onSelect }: { results: SearchChunkResult[]; onSelect: (id: string) => void }) {
  if (results.length === 0) return null;
  return (
    <div className="result-list">
      {results.slice(0, 8).map((r) => (
        <button
          key={r.chunkId}
          className="result-item"
          type="button"
          aria-label={`Open "${r.title}" in Canvas`}
          title={`Open "${r.title}" in Canvas`}
          onClick={() => onSelect(r.itemId)}
        >
          <strong>{r.title}</strong>
          <span className="result-snippet">{r.snippet?.slice(0, 120)}</span>
        </button>
      ))}
    </div>
  );
}

export function CoWriterPanel(props: CoWriterPanelProps) {
  const cowriterPromptRef = useRef<HTMLTextAreaElement | null>(null);

  // #197: the header is the panel's identity, so clicking it goes to the chat
  // instead of doing nothing. Opens the section if needed, then focuses the
  // prompt once the accordion body has mounted.
  const handleHeaderClick = useCallback(() => {
    if (!props.openToolSectionSet.has("cowriter")) {
      props.onToggleToolSection("cowriter");
    }
    requestAnimationFrame(() => cowriterPromptRef.current?.focus());
  }, [props.openToolSectionSet, props.onToggleToolSection]);

  if (props.rightCollapsed) {
    return (
      <CollapsedRail icon={<BrainCircuit size={18} aria-hidden="true" />} label="Open Co-Writer" onExpand={props.onExpandRight} side="right" />
    );
  }

  return (
    <>
      <PanelHeader
        action={
          <button className="icon-button panel-collapse-button" type="button" aria-label="Collapse Co-Writer" onClick={props.onCollapseRight} title="Collapse Co-Writer">
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        }
        icon={<BrainCircuit size={17} aria-hidden="true" />}
        title="The Co-Writer"
        subtitle={`${providerLabels[props.activeProvider]}${props.selectedModel ? ` / ${props.selectedModel}` : " / choose model"}`}
        onTitleClick={handleHeaderClick}
        titleButtonLabel="Open the Co-Writer chat"
      />

      <div className="panel-scroll tools-scroll">
        {/* Mounted before a scan finishes, so the result can be announced. */}
        <div className="sr-only" role="status" aria-live="polite">
          {props.answerClicheHits.length
            ? `Cliché list found ${clicheSummary(props.answerClicheHits)}. This is a fixed phrase list, not an AI style check.`
            : ""}
        </div>

        {/* Retrieval */}
        <ToolAccordion id="retrieval" icon={<Search size={15} aria-hidden="true" />} open={props.openToolSectionSet.has("retrieval")} title="Retrieval" onToggle={props.onToggleToolSection}>
          <div className="retrieval-card" role="status" aria-live="polite">
            {retrievalLabels(props.cowriterState, props.cowriterStatus).map((step, i) => (
              <p key={`${step}-${i}`} className={i === 0 ? "active-step" : undefined}><Sparkles size={14} aria-hidden="true" />{step}</p>
            ))}
          </div>
          <ResultList results={props.searchResults.length ? props.searchResults : props.retrievalResults} onSelect={props.onSelectItem} />
        </ToolAccordion>

        {/* Engine */}
        <ToolAccordion id="engine" icon={<WandSparkles size={15} aria-hidden="true" />} open={props.openToolSectionSet.has("engine")} title="Engine" onToggle={props.onToggleToolSection}>
          <div className="engine-row">
            <button className="button button-secondary" type="button" onClick={props.onRefreshEngine} disabled={props.engineState === "working"} aria-busy={props.engineState === "working"}>
              {props.engineState === "working" ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <BrainCircuit size={16} aria-hidden="true" />}Refresh Models
            </button>
            <button className="button button-secondary" type="button" onClick={props.onProviderTest}><Sparkles size={16} aria-hidden="true" />Test Provider</button>
            <span className={providerReady(props.activeProvider, props.activeProviderSettings, props.providerModels) ? "engine-dot online" : "engine-dot"} />
          </div>
          <div className="provider-grid" role="radiogroup" aria-label="AI provider">
            {AI_PROVIDERS.map((provider) => (
              <button key={provider} className={provider === props.activeProvider ? "provider-button active" : "provider-button"} type="button" role="radio" aria-checked={provider === props.activeProvider} onClick={() => props.onProviderSelection(provider)}>
                <span>{providerLabels[provider]}</span>{" "}<small>{cloudProvider(provider) ? "BYOK cloud" : "Local"}</small>
              </button>
            ))}
          </div>
          <p className={`operation-status ${props.engineState}`}>{props.engineStatus}</p>
          {props.engineError ? <p className="inline-error compact-error">{props.engineError}</p> : null}
          {props.modelOptions.length ? (
            <select className="compact-input" value={props.modelDraft} onChange={(e) => props.onModelDraftChange(e.target.value)} aria-label="Select AI model">
              <option value="" disabled>Choose model</option>
              {props.modelOptions.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          ) : null}
          {props.activeProviderIsCloud ? (
            <div className="cloud-settings">
              <div className="key-status">
                <span className={props.activeProviderSettings ? "engine-dot online" : "engine-dot"} />
                {props.activeProviderSettings?.apiKeyPresent ? "API key saved" : "No API key saved"}
              </div>
              <p className="tool-hint">Your system may ask for permission to use its secure credential store (macOS Keychain or Windows Credential Manager) because Grimoire saves API keys there instead of inside your project files.</p>
              <form className="tool-form" onSubmit={props.onApiKeySave}>
                <input className="compact-input" type="password" autoComplete="off" value={props.apiKeyDraft} onChange={(e) => props.onApiKeyDraftChange(e.target.value)} placeholder={`Paste ${providerLabels[props.activeProvider]} API key`} aria-label={`${providerLabels[props.activeProvider]} API key`} />
                <div className="inline-actions">
                  <button className="button button-primary" type="submit" disabled={!props.apiKeyDraft.trim()}><ShieldCheck size={16} aria-hidden="true" />Save Key</button>
                  <button className="button button-secondary" type="button" disabled={!props.activeProviderSettings?.apiKeyPresent} onClick={props.onApiKeyDelete}><Trash2 size={16} aria-hidden="true" />Delete Key</button>
                </div>
              </form>
              {props.activeProvider === "openAiCompatible" ? <input className="compact-input" value={props.baseUrlDraft} onChange={(e) => props.onBaseUrlDraftChange(e.target.value)} placeholder="Base URL, e.g. https://api.example.com" aria-label="Base URL" /> : null}
            </div>
          ) : null}
          <form className="tool-form" onSubmit={props.onEngineSettingsSave}>
            <input className="compact-input" value={props.modelDraft} onChange={(e) => props.onModelDraftChange(e.target.value)} placeholder={props.activeProvider === "ollama" ? "Choose a detected local model" : "Model ID"} aria-label={props.activeProvider === "ollama" ? "Local model name" : "Model ID"} />
            <button className="button button-secondary full-width" type="submit"><Check size={16} aria-hidden="true" />Save Engine Settings</button>
          </form>
        </ToolAccordion>

        {/* Co-Writer */}
        <ToolAccordion id="cowriter" icon={<BrainCircuit size={15} aria-hidden="true" />} open={props.openToolSectionSet.has("cowriter")} title="Co-Writer" onToggle={props.onToggleToolSection}>
          <textarea ref={cowriterPromptRef} className="compact-textarea" value={props.cowriterPrompt} onChange={(e) => props.onCowriterPromptChange(e.target.value)} placeholder="Ask a grounded question across the Vault" aria-label="Co-Writer question prompt" />
          <p className="tool-hint">Searches the whole Vault first, then uses the active Canvas as extra context when it helps.</p>
          <button className="button button-primary full-width" type="button" onClick={props.onRunCowriter} disabled={props.cowriterState === "working"} aria-busy={props.cowriterState === "working"}>
            {props.cowriterState === "working" ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
            {props.cowriterState === "working" ? "Asking Co-Writer…" : "Ask Co-Writer"}
          </button>
          {props.cowriterError ? <p className="inline-error">{props.cowriterError}</p> : null}
          {props.cowriterAnswer ? (
            <div className="answer-card">
              <p>{props.cowriterAnswer}</p>
              <CitationList results={props.retrievalResults} />
              <WardWarnings hits={props.answerWardHits} />
              <ClicheWarnings hits={props.answerClicheHits} />
              <div className="inline-actions">
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={props.onInsertAnswer}
                  disabled={props.insertDisabled}
                  aria-label={props.insertDisabled
                    ? "Wait for the archive to finish before inserting into the Canvas"
                    : props.answerWardHits.length ? "Insert answer with ward warnings into Canvas" : "Insert answer into Canvas"}
                  title={props.insertDisabled
                    ? "Wait for the archive to finish before inserting into the Canvas"
                    : props.answerWardHits.length ? "Insert answer with ward warnings into Canvas" : "Insert answer into Canvas"}
                >
                  <Check size={16} aria-hidden="true" />{props.answerWardHits.length ? "Insert Anyway" : "Insert"}
                </button>
                <button className="icon-button" type="button" aria-label="Copy answer" title="Copy answer" onClick={props.onCopyAnswer}><Copy size={16} aria-hidden="true" /></button>
                <button className="icon-button" type="button" aria-label="Rewrite clean" title="Rewrite clean" onClick={props.onRewriteClean}><WandSparkles size={16} aria-hidden="true" /></button>
                <button className="icon-button" type="button" aria-label="Discard answer" title="Discard answer" onClick={props.onDiscardAnswer}><X size={16} aria-hidden="true" /></button>
              </div>
            </div>
          ) : null}
        </ToolAccordion>

        {/* Wards */}
        <ToolAccordion id="wards" icon={<ShieldCheck size={15} aria-hidden="true" />} open={props.openToolSectionSet.has("wards")} title="Wards" onToggle={props.onToggleToolSection}>
          <form className="ward-form" onSubmit={props.onWardAdd}>
            <input className="compact-input" value={props.wardInput} onChange={(e) => props.onWardInputChange(e.target.value)} placeholder="Phrase to warn on" aria-label="Ward phrase" />
            <select className="compact-input severity-select" value={props.wardSeverity} onChange={(e) => props.onWardSeverityChange(e.target.value as WardSeverity)} aria-label="Ward severity">
              <option value="warn">Warn</option><option value="block">Block</option>
            </select>
            <button className="icon-button" type="submit" aria-label="Add ward phrase" title="Add ward phrase"><Plus size={16} aria-hidden="true" /></button>
          </form>
          <div className="ward-list">
            {props.wards.slice(0, 10).map((ward) => (
              <span key={ward.id} className="ward-token">
                {ward.value}<small>{ward.severity}</small>
                {!ward.isDefault ? <button type="button" aria-label={`Remove ${ward.value}`} title={`Remove ${ward.value}`} onClick={() => props.onWardRemove(ward.id)}><Trash2 size={12} aria-hidden="true" /></button> : null}
              </span>
            ))}
          </div>
          <p className={`operation-status ${props.wardState}`}>{props.wardStatus}</p>
          <p className="tool-hint">
            Wards scan your own banned words and phrases. Grimoire also checks output against a fixed list of common clichés. That is a word-list check, not an AI style check. Grimoire does not measure voice drift.
          </p>
        </ToolAccordion>

        {/* About */}
        <ToolAccordion id="about" icon={<Info size={15} aria-hidden="true" />} open={props.openToolSectionSet.has("about")} title="About" onToggle={props.onToggleToolSection}>
          <p>Grimoire is an independent Witch Daddy Labs project. The Vault memory model is local-first, project-contained, and designed for private world-building.</p>
        </ToolAccordion>
      </div>
    </>
  );
}
