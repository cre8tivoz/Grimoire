// src/features/cowriter/useCoWriter.ts
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadUiPrefs } from "../../app/prefs";
import type { SearchChunkResult } from "../../app/vault";
import type { AiProviderKind, AiProviderModelsResponse, AiProviderSettings } from "../../app/ai";
import { cloudProvider, providerLabels } from "../../app/ai";
import type { AsyncState, ToolSectionId } from "../../components/types";
import type { BannedWord, ClicheHit, WardScanHit, WardSeverity } from "../../app/vault";
import {
  getProviderSettings, saveProviderSettings, setProviderApiKey, deleteProviderApiKey,
  acceptCloudDisclosure, selectProvider, listProviderModels, chatWithVault,
} from "../../app/ai";
import { listWards, addWard, removeWard } from "../../app/vault";

const AI_PROVIDERS: AiProviderKind[] = ["ollama", "openAi", "openAiCompatible", "anthropic", "googleAiStudio"];

export function useCoWriter(
  projectPath: string | null,
  tauriState: "checking" | "awake" | "browser",
  activeItemContent: string,
  searchResults: SearchChunkResult[],
  onSelectItem: (id: string) => void,
  onInsertText: (text: string) => void,
  showToast: (msg: string) => void,
  /** True while the active item is archiving, so no text can land in it. */
  insertBlocked = false,
  /** Bumped when a restore replaces the database behind the same path. */
  resetToken = 0,
) {
  const canUseNative = tauriState === "awake" && projectPath !== null;

  // Provider / engine state
  const [activeProvider, setActiveProvider] = useState<AiProviderKind>("ollama");
  const [providerModels, setProviderModels] = useState<AiProviderModelsResponse | null>(null);
  const [activeProviderSettings, setActiveProviderSettings] = useState<AiProviderSettings | null>(null);
  const [engineState, setEngineState] = useState<AsyncState>("idle");
  const [engineStatus, setEngineStatus] = useState("Choose a provider to begin.");
  const [engineError, setEngineError] = useState<string | null>(null);
  const [modelDraft, setModelDraft] = useState("");
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [baseUrlDraft, setBaseUrlDraft] = useState("");

  // Cloud consent (issue #99). Consent is recorded only after the user accepts
  // the disclosure. Until then the provider stays as it was and nothing is sent.
  const [providerSettingsList, setProviderSettingsList] = useState<AiProviderSettings[]>([]);
  const [cloudDisclosureCopy, setCloudDisclosureCopy] = useState("");
  // A pending consent question. runAfter sends the waiting question on accept.
  const [pendingDisclosure, setPendingDisclosure] = useState<{ provider: AiProviderKind; runAfter: boolean } | null>(null);
  const [disclosureBusy, setDisclosureBusy] = useState(false);
  const [disclosureError, setDisclosureError] = useState<string | null>(null);

  // Cowriter state
  const [cowriterPrompt, setCowriterPrompt] = useState("");
  const [cowriterState, setCowriterState] = useState<AsyncState>("idle");
  const [cowriterStatus, setCowriterStatus] = useState("Ask a grounded question across the Vault.");
  const [cowriterAnswer, setCowriterAnswer] = useState("");
  const [cowriterError, setCowriterError] = useState<string | null>(null);
  const [retrievalResults, setRetrievalResults] = useState<SearchChunkResult[]>([]);
  const [answerWardHits, setAnswerWardHits] = useState<WardScanHit[]>([]);
  const [answerClicheHits, setAnswerClicheHits] = useState<ClicheHit[]>([]);

  // Wards state
  const [wards, setWards] = useState<BannedWord[]>([]);
  const [wardInput, setWardInput] = useState("");
  const [wardSeverity, setWardSeverity] = useState<WardSeverity>("warn");
  const [wardState, setWardState] = useState<AsyncState>("idle");
  const [wardStatus, setWardStatus] = useState("");

  // UI state
  const [openToolSectionSet, setOpenToolSectionSet] = useState<Set<ToolSectionId>>(new Set(["cowriter"]));
  // Start from the last session (#138). App saves every later change.
  const [rightCollapsed, setRightCollapsed] = useState(() => loadUiPrefs().rightCollapsed);

  const activeProviderIsCloud = activeProvider !== "ollama";
  const selectedModel = activeProviderSettings?.selectedModel ?? "";

  // A project switch drops every fact that belongs to the old project: the
  // consent question, the consent facts, the provider view and any Co-Writer
  // request. A dropped answer must not leave Ask disabled in the new project
  // (issue #125), and an old provider list must never make a new project look
  // accepted while its settings are still loading (#127).
  const projectGenerationRef = useRef(0);
  useEffect(() => {
    projectGenerationRef.current += 1;
    setPendingDisclosure(null);
    setDisclosureError(null);
    setProviderSettingsList([]);
    setCloudDisclosureCopy("");
    setActiveProvider("ollama");
    setActiveProviderSettings(null);
    setProviderModels(null);
    setModelDraft("");
    setModelOptions([]);
    setApiKeyDraft("");
    setBaseUrlDraft("");
    setEngineState("idle");
    setEngineError(null);
    setCowriterState("idle");
    setCowriterStatus("Ask a grounded question across the Vault.");
    setCowriterAnswer("");
    setCowriterError(null);
    setRetrievalResults([]);
    setAnswerWardHits([]);
    setAnswerClicheHits([]);
    setWards([]);
  }, [projectPath, resetToken]);

  // Load provider settings when project changes. The project generation is
  // read before the call, and a late answer is dropped: it must not restore the
  // old project's consent, selected provider or engine status (issue #127).
  const refreshProviderSettings = useCallback(async () => {
    if (!canUseNative || !projectPath) return;
    const generation = projectGenerationRef.current;
    try {
      const response = await getProviderSettings(projectPath);
      if (projectGenerationRef.current !== generation) return;
      setProviderSettingsList(response.providers);
      setCloudDisclosureCopy(response.cloudDisclosureCopy);
      setActiveProvider(response.activeProvider);
      const active = response.providers.find(p => p.provider === response.activeProvider);
      setActiveProviderSettings(active ?? null);
      setEngineStatus(`Active provider: ${providerLabels[response.activeProvider]}`);
    } catch {
      if (projectGenerationRef.current !== generation) return;
      setEngineStatus("Could not load provider settings.");
    }
  }, [canUseNative, projectPath, resetToken]);

  useEffect(() => {
    refreshProviderSettings();
  }, [refreshProviderSettings]);

  // Load wards
  const refreshWards = useCallback(async () => {
    if (!canUseNative || !projectPath) return;
    try {
      const response = await listWards(projectPath);
      setWards(response);
    } catch { /* empty */ }
  }, [canUseNative, projectPath, resetToken]);

  useEffect(() => {
    refreshWards();
  }, [refreshWards]);

  // Handlers
  const handleToggleToolSection = useCallback((id: ToolSectionId) => {
    setOpenToolSectionSet(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const handleRefreshEngine = useCallback(async () => {
    if (!canUseNative || !projectPath) return;
    setEngineState("working");
    setEngineStatus("Refreshing models…");
    setEngineError(null);
    try {
      const response = await listProviderModels(projectPath, activeProvider);
      setProviderModels(response);
      const names = response.models.map(m => m.name);
      setModelOptions(names);
      setEngineState("success");
      setEngineStatus(response.message);
      if (response.selectedModel) setModelDraft(response.selectedModel);
      else if (names.length > 0) setModelDraft(names[0]);
    } catch (err) {
      setEngineState("failed");
      setEngineStatus("Could not refresh models.");
      setEngineError(String(err));
    }
  }, [canUseNative, projectPath, activeProvider]);

  const handleProviderTest = useCallback(async () => {
    if (!canUseNative || !projectPath) return;
    setEngineState("working");
    setEngineStatus("Testing provider…");
    setEngineError(null);
    try {
      const response = await listProviderModels(projectPath, activeProvider);
      setEngineState("success");
      setEngineStatus(response.reachable ? "Provider reachable." : "Provider not reachable.");
    } catch (err) {
      setEngineState("failed");
      setEngineStatus("Provider test failed.");
      setEngineError(String(err));
    }
  }, [canUseNative, projectPath, activeProvider]);

  const isDisclosureAccepted = useCallback(
    (provider: AiProviderKind) =>
      providerSettingsList.some(p => p.provider === provider && p.disclosureAcceptedAt !== null),
    [providerSettingsList],
  );

  const applyProviderSelection = useCallback(async (provider: AiProviderKind) => {
    if (!canUseNative || !projectPath) return false;
    const generation = projectGenerationRef.current;
    try {
      const response = await selectProvider(projectPath, provider);
      // A project switch during the call wins: drop this project's answer.
      if (projectGenerationRef.current !== generation) return false;
      // Commit the provider and its settings together, only on success.
      setProviderSettingsList(response.providers);
      setActiveProvider(provider);
      setActiveProviderSettings(response.providers.find(p => p.provider === provider) ?? null);
      setEngineStatus(`Selected: ${providerLabels[provider]}`);
      return true;
    } catch {
      setEngineStatus("Could not select provider.");
      return false;
    }
  }, [canUseNative, projectPath]);

  const handleProviderSelection = useCallback((provider: AiProviderKind) => {
    if (!canUseNative || !projectPath) return;
    if (cloudProvider(provider) && !isDisclosureAccepted(provider)) {
      // Ask first. The provider stays unselected until the user accepts.
      setDisclosureError(null);
      setPendingDisclosure({ provider, runAfter: false });
      return;
    }
    void applyProviderSelection(provider);
  }, [canUseNative, projectPath, isDisclosureAccepted, applyProviderSelection]);

  const handleApiKeySave = useCallback(async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canUseNative || !projectPath || !apiKeyDraft.trim()) return;
    try {
      await setProviderApiKey(projectPath, activeProvider, apiKeyDraft.trim());
      setApiKeyDraft("");
      await refreshProviderSettings();
      showToast("API key saved.");
    } catch (err) {
      showToast(`Could not save key: ${err}`);
    }
  }, [canUseNative, projectPath, activeProvider, apiKeyDraft, refreshProviderSettings, showToast]);

  const handleApiKeyDelete = useCallback(async () => {
    if (!canUseNative || !projectPath) return;
    try {
      await deleteProviderApiKey(projectPath, activeProvider);
      await refreshProviderSettings();
      showToast("API key deleted.");
    } catch (err) {
      showToast(`Could not delete key: ${err}`);
    }
  }, [canUseNative, projectPath, activeProvider, refreshProviderSettings, showToast]);

  const handleEngineSettingsSave = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canUseNative || !projectPath) return;
    try {
      await saveProviderSettings(projectPath, activeProvider, baseUrlDraft || null, modelDraft || null);
      await refreshProviderSettings();
      showToast("Engine settings saved.");
    } catch (err) {
      showToast(`Could not save settings: ${err}`);
    }
  }, [canUseNative, projectPath, activeProvider, baseUrlDraft, modelDraft, refreshProviderSettings, showToast]);

  const requestCowriterAnswer = useCallback(async (provider: AiProviderKind, model: string) => {
    if (!canUseNative || !projectPath) return;
    const generation = projectGenerationRef.current;
    setCowriterState("working");
    setCowriterStatus("Searching Vault…");
    setCowriterError(null);
    setCowriterAnswer("");
    setRetrievalResults([]);
    setAnswerWardHits([]);
    // Clear the old warning too, so the next scan announces its own result.
    setAnswerClicheHits([]);
    try {
      const canvasContext = activeItemContent.slice(0, 2000);
      const response = await chatWithVault(
        projectPath,
        provider,
        model,
        cowriterPrompt.trim(),
        undefined,
        canvasContext,
        5,
      );
      // Never show project A's answer in project B's Canvas.
      if (projectGenerationRef.current !== generation) return;
      setCowriterState("success");
      setCowriterStatus("Answer ready. Insert or discard.");
      setCowriterAnswer(response.text);
      setRetrievalResults(response.citations.map(c => ({
        chunkId: c.itemId,
        itemId: c.itemId,
        title: c.title,
        itemType: "note" as const,
        vaultPath: c.vaultPath,
        snippet: c.snippet,
        score: 0,
        confidence: "high" as const,
      })));
      setAnswerWardHits(response.wardHits);
      setAnswerClicheHits(response.clicheHits ?? []);
    } catch (err) {
      // A failure from project A must not mark project B as failed either.
      if (projectGenerationRef.current !== generation) return;
      setCowriterState("failed");
      setCowriterStatus("Co-Writer request failed.");
      setCowriterError(String(err));
    }
  }, [canUseNative, projectPath, cowriterPrompt, activeItemContent]);

  const handleRunCowriter = useCallback(() => {
    if (!canUseNative || !projectPath) return;
    if (cowriterState === "working") return;
    if (!cowriterPrompt.trim()) {
      setCowriterStatus("Enter a question first.");
      return;
    }
    if (!selectedModel) {
      setCowriterStatus("Select a model first.");
      return;
    }
    if (cloudProvider(activeProvider) && !isDisclosureAccepted(activeProvider)) {
      // Ask before any Vault text leaves the machine.
      setDisclosureError(null);
      setPendingDisclosure({ provider: activeProvider, runAfter: true });
      return;
    }
    void requestCowriterAnswer(activeProvider, selectedModel);
  }, [canUseNative, projectPath, cowriterState, cowriterPrompt, selectedModel, activeProvider, isDisclosureAccepted, requestCowriterAnswer]);

  const handleAcceptCloudDisclosure = useCallback(async () => {
    if (!pendingDisclosure || !canUseNative || !projectPath || disclosureBusy) return;
    const { provider, runAfter } = pendingDisclosure;
    const generation = projectGenerationRef.current;
    setDisclosureBusy(true);
    setDisclosureError(null);
    // Keep Ask off while consent and the provider choice are recorded.
    if (runAfter) setCowriterState("working");
    let model = "";
    try {
      const response = await acceptCloudDisclosure(projectPath, provider);
      if (projectGenerationRef.current !== generation) return;
      setProviderSettingsList(response.providers);
      setCloudDisclosureCopy(response.cloudDisclosureCopy);
      const selected = response.providers.find(p => p.provider === provider) ?? null;
      model = selected?.selectedModel ?? "";
      setPendingDisclosure(null);
      const selectedOk = await applyProviderSelection(provider);
      if (projectGenerationRef.current !== generation) return;
      if (!selectedOk) {
        // A selection that only changes the provider must not touch the state of
        // a running answer. Ask owns that state here only when runAfter is set.
        if (runAfter) {
          setCowriterState("failed");
          setCowriterStatus("Could not select provider.");
        }
        return;
      }
    } catch (err) {
      if (projectGenerationRef.current !== generation) return;
      // Keep the dialog open: consent is not recorded, so nothing can be sent.
      setDisclosureError(`Could not record your consent. ${err}`);
      // No answer will run, so Ask must not stay disabled when the user cancels.
      if (runAfter) {
        setCowriterState("idle");
        setCowriterStatus("Consent not recorded. Nothing was sent.");
      }
      return;
    } finally {
      // Consent and the provider choice are done. The answer runs on its own, so
      // it must not keep a later consent question busy (issue #126).
      setDisclosureBusy(false);
    }
    if (!runAfter) return;
    if (projectGenerationRef.current !== generation) return;
    if (!model) {
      setCowriterState("failed");
      setCowriterStatus("Select a model first.");
      return;
    }
    await requestCowriterAnswer(provider, model);
  }, [pendingDisclosure, canUseNative, projectPath, disclosureBusy, applyProviderSelection, requestCowriterAnswer]);

  const handleCancelCloudDisclosure = useCallback(() => {
    if (disclosureBusy) return;
    setPendingDisclosure(null);
    setDisclosureError(null);
  }, [disclosureBusy]);

  const handleInsertAnswer = useCallback(() => {
    if (!cowriterAnswer) return;
    // An archive owns the item's text, so an insertion now would be rejected by
    // the archived row. Keep the answer so the writer can insert it elsewhere.
    if (insertBlocked) {
      setCowriterStatus("Wait for the archive to finish before inserting.");
      return;
    }
    onInsertText(cowriterAnswer);
    setCowriterAnswer("");
    setAnswerWardHits([]);
    setAnswerClicheHits([]);
    setCowriterStatus("Answer inserted into Canvas.");
  }, [cowriterAnswer, insertBlocked, onInsertText]);

  const handleCopyAnswer = useCallback(() => {
    if (!cowriterAnswer) return;
    navigator.clipboard.writeText(cowriterAnswer).then(() => {
      showToast("Answer copied.");
    }).catch(() => {
      showToast("Could not copy.");
    });
  }, [cowriterAnswer, showToast]);

  const handleDiscardAnswer = useCallback(() => {
    setCowriterAnswer("");
    setCowriterStatus("Answer discarded.");
    setRetrievalResults([]);
    setAnswerWardHits([]);
    setAnswerClicheHits([]);
  }, []);

  const handleRewriteClean = useCallback(async () => {
    if (!canUseNative || !projectPath || !cowriterAnswer) return;
    const generation = projectGenerationRef.current;
    setCowriterState("working");
    setCowriterStatus("Rewriting clean…");
    // Clear the old scan while the rewrite runs, so its result is not shown as
    // the new answer's result.
    setAnswerWardHits([]);
    setAnswerClicheHits([]);
    try {
      const response = await chatWithVault(
        projectPath,
        activeProvider,
        selectedModel,
        `Rewrite this answer cleanly, removing any AI slop and banned phrases:\n\n${cowriterAnswer}`,
        undefined,
        undefined,
        0,
      );
      // Never show project A's rewrite in project B's workspace.
      if (projectGenerationRef.current !== generation) return;
      setCowriterAnswer(response.text);
      // The rewritten text is a new answer: show the scans that belong to it.
      setAnswerWardHits(response.wardHits);
      setAnswerClicheHits(response.clicheHits ?? []);
      setCowriterState("success");
      setCowriterStatus("Rewritten clean.");
    } catch (err) {
      if (projectGenerationRef.current !== generation) return;
      setCowriterState("failed");
      setCowriterStatus("Rewrite failed.");
      setCowriterError(String(err));
    }
  }, [canUseNative, projectPath, cowriterAnswer, activeProvider, selectedModel]);

  const handleWardAdd = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canUseNative || !projectPath || !wardInput.trim()) return;
    setWardState("working");
    setWardStatus("Adding ward…");
    try {
      const response = await addWard(projectPath, wardInput.trim(), wardSeverity);
      setWards(response);
      setWardInput("");
      setWardState("success");
      setWardStatus("Ward added.");
    } catch (err) {
      setWardState("failed");
      setWardStatus(String(err));
    }
  }, [canUseNative, projectPath, wardInput, wardSeverity]);

  const handleWardRemove = useCallback(async (id: string) => {
    if (!canUseNative || !projectPath) return;
    try {
      const response = await removeWard(projectPath, id);
      setWards(response);
    } catch { /* empty */ }
  }, [canUseNative, projectPath]);

  return {
    // Provider / engine
    providers: AI_PROVIDERS,
    activeProvider, selectedModel, providerModels, activeProviderSettings, activeProviderIsCloud,
    engineState, engineStatus, engineError, modelDraft, modelOptions, apiKeyDraft, baseUrlDraft,
    // Cloud consent
    cloudDisclosureCopy, pendingCloudProvider: pendingDisclosure?.provider ?? null,
    cloudConsentBusy: disclosureBusy, cloudConsentError: disclosureError,
    // Cowriter
    cowriterPrompt, cowriterState, cowriterStatus, cowriterAnswer, cowriterError,
    retrievalResults, answerWardHits, answerClicheHits,
    // Wards
    wards, wardInput, wardSeverity, wardState, wardStatus,
    // UI
    openToolSectionSet, rightCollapsed, searchResults,
    // Setters
    setModelDraft, setApiKeyDraft, setBaseUrlDraft, setCowriterPrompt,
    setWardInput, setWardSeverity,
    // Handlers
    onToggleToolSection: handleToggleToolSection,
    onRefreshEngine: handleRefreshEngine,
    onProviderTest: handleProviderTest,
    onProviderSelection: handleProviderSelection,
    onAcceptCloudDisclosure: handleAcceptCloudDisclosure,
    onCancelCloudDisclosure: handleCancelCloudDisclosure,
    onApiKeySave: handleApiKeySave,
    onApiKeyDelete: handleApiKeyDelete,
    onEngineSettingsSave: handleEngineSettingsSave,
    onRunCowriter: handleRunCowriter,
    onInsertAnswer: handleInsertAnswer,
    onCopyAnswer: handleCopyAnswer,
    onDiscardAnswer: handleDiscardAnswer,
    onRewriteClean: handleRewriteClean,
    onWardAdd: handleWardAdd,
    onRefreshProviderModels: handleProviderTest,
    onWardRemove: handleWardRemove,
    onSelectItem,
    onExpandRight: () => setRightCollapsed(false),
    onCollapseRight: () => setRightCollapsed(true),
  };
}
