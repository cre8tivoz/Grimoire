// src/features/storyplan/StoryPlanPanel.tsx
// Story Plan editor — Fabula-style structure layer (Sprint 2 / PR #23).
// Tree: Plan → Scenes → Beats, inline editing, beat pinning (locked beats
// are warded from regeneration), scene ↔ Vault item links, reorder.
import { confirm as confirmDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowDown, ArrowUp, ChevronDown, ChevronRight, Film, Link2, Pencil, Plus,
  ScrollText, Shield, ShieldCheck, Trash2, X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { describeError } from "../../app/project";
import type { VaultItemNode } from "../../app/vault";
import {
  createStoryBeat, createStoryPlan, createStoryScene, deleteStoryBeat,
  deleteStoryPlan, deleteStoryScene, getStoryPlan, listStoryPlans, lockStoryBeat,
  reorderStoryNode, updateStoryBeat, updateStoryPlan, updateStoryScene,
  type StoryBeat, type StoryBeatType, type StoryPlan, type StoryPlanDetail,
  type StoryPlanStatus, type StorySceneWithBeats,
} from "../../app/storyplan";
import type { AiProviderKind, AiProviderSettings, AiProviderModelsResponse } from "../../app/ai";
import { usePromptDialog } from "../../app/PromptDialog";
import { CandidateReview } from "./CandidateReview";
import { RegeneratePanel } from "./RegeneratePanel";

const BEAT_TYPES: StoryBeatType[] = ["action", "dialogue", "revelation", "conflict", "transition", "other"];
const PLAN_STATUSES: StoryPlanStatus[] = ["draft", "outline", "drafting", "revision", "done"];
const PLAN_FIELDS: PlanDraftField[] = ["name", "logline", "synopsis", "status"];

type PlanDraftField = "name" | "logline" | "synopsis" | "status";

interface BeatDraft {
  content: string;
  beatType: StoryBeatType;
  charactersText: string;
}

interface SceneDraft {
  title: string;
  setting: string;
  summary: string;
  linkedItemId: string;
}

type RestoreState = { generation: number; restoring: boolean };
const NO_RESTORE: RestoreState = { generation: 0, restoring: false };

interface StoryPlanPanelProps {
  projectPath: string;
  vaultItems: VaultItemNode[];
  showToast: (msg: string) => void;
  onOpenLinkedItem: (itemId: string) => void;
  providers: AiProviderKind[];
  activeProvider: AiProviderKind;
  providerSettings: AiProviderSettings | null;
  providerModels: AiProviderModelsResponse | null;
  onProviderChange: (provider: AiProviderKind) => void;
  onRefreshModels: () => void;
  /** Current backup restore state; a delete must not cross a restore. */
  getRestoreState?: () => RestoreState;
}

function charactersTextOf(beat: StoryBeat): string {
  return beat.characters?.join(", ") ?? "";
}

function parseCharactersText(text: string): string[] {
  return text.split(",").map((name) => name.trim()).filter(Boolean);
}

function beatDraftOf(beat: StoryBeat): BeatDraft {
  return { content: beat.content, beatType: beat.beatType, charactersText: charactersTextOf(beat) };
}

function sceneDraftOf(scene: StorySceneWithBeats): SceneDraft {
  return {
    title: scene.title,
    setting: scene.setting ?? "",
    summary: scene.summary ?? "",
    linkedItemId: scene.linkedItemId ?? "",
  };
}

export function StoryPlanPanel({
  projectPath,
  vaultItems,
  showToast,
  onOpenLinkedItem,
  providers,
  activeProvider,
  providerSettings,
  providerModels,
  onProviderChange,
  onRefreshModels,
  getRestoreState = () => NO_RESTORE,
}: StoryPlanPanelProps) {
  const [plans, setPlans] = useState<StoryPlan[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [detail, setDetail] = useState<StoryPlanDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [expandedSceneIds, setExpandedSceneIds] = useState<Set<string>>(new Set());
  const [planSectionOpen, setPlanSectionOpen] = useState(false);

  // Plan-level edit draft
  const [planDraft, setPlanDraft] = useState({ name: "", logline: "", synopsis: "", status: "draft" as StoryPlanStatus });

  // Per-row edit state (one editor open at a time keeps the narrow panel sane)
  const [editingSceneId, setEditingSceneId] = useState("");
  const [sceneDraft, setSceneDraft] = useState<SceneDraft>({ title: "", setting: "", summary: "", linkedItemId: "" });
  const [editingBeatId, setEditingBeatId] = useState("");
  const [beatDraft, setBeatDraft] = useState<BeatDraft>({ content: "", beatType: "action", charactersText: "" });
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const bumpRefresh = useCallback(() => setRefreshKey((k) => k + 1), []);
  const { ask: askText, dialog: promptDialog } = usePromptDialog();
  /** Selected plan, read after an async prompt to catch a selector change. */
  const selectedPlanIdRef = useRef(selectedPlanId);
  useEffect(() => { selectedPlanIdRef.current = selectedPlanId; }, [selectedPlanId]);
  /** Project path, read after an async prompt to catch a project switch. */
  const projectPathRef = useRef(projectPath);
  useEffect(() => { projectPathRef.current = projectPath; }, [projectPath]);
  /** False after the panel unmounts, so a late dialog answer cannot delete. */
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  /** True when the panel is gone or a backup restore changed the workspace. */
  const restoreChanged = useCallback((startState: RestoreState) => {
    if (!mountedRef.current) return true;
    const current = getRestoreState();
    return current.restoring || current.generation !== startState.generation;
  }, [getRestoreState]);
  /** Project + plan already copied into the form, so refreshes keep the draft. */
  const syncedPlanKeyRef = useRef("");
  /** Fields the writer changed. Untouched fields follow the stored plan. */
  const dirtyPlanFieldsRef = useRef<Set<PlanDraftField>>(new Set());
  /** Value each dirty field had before the writer's first change. */
  const dirtyPlanBaselinesRef = useRef<Partial<Record<PlanDraftField, string>>>({});
  /** Bumped whenever the form starts a new editing session (plan, project, reselect). */
  const editSessionRef = useRef(0);
  const markPlanFieldDirty = useCallback((field: PlanDraftField) => {
    if (dirtyPlanFieldsRef.current.has(field)) return;
    dirtyPlanBaselinesRef.current[field] = planDraft[field];
    dirtyPlanFieldsRef.current.add(field);
  }, [planDraft]);

  // Linkable Vault items: chapters and scenes only (the two-layer bridge)
  const linkableItems = vaultItems.filter((item) => item.itemType === "chapter" || item.itemType === "scene");

  const refreshPlans = useCallback(async () => {
    const targetProjectPath = projectPath;
    const response = await listStoryPlans(targetProjectPath);
    // Drop the list if the project changed while the request was in flight.
    if (projectPathRef.current === targetProjectPath) setPlans(response.plans);
    return response.plans;
  }, [projectPath]);

  // Initial load
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const loaded = await refreshPlans();
        if (cancelled) return;
        if (loaded.length > 0) setSelectedPlanId((current) => current || loaded[0].id);
      } catch (err) {
        if (!cancelled) showToast(describeError(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [refreshPlans, showToast]);

  // Load detail when selection changes. Clear the old detail at once so the
  // previous plan's form is not editable while the new plan loads (or fails).
  const loadedDetailKeyRef = useRef("");
  useEffect(() => {
    if (!selectedPlanId) {
      loadedDetailKeyRef.current = "";
      setDetail(null);
      return;
    }
    const key = `${projectPath}:${selectedPlanId}`;
    if (loadedDetailKeyRef.current !== key) {
      loadedDetailKeyRef.current = key;
      editSessionRef.current += 1;
      setDetail(null);
    }
    let cancelled = false;
    async function load() {
      try {
        const loaded = await getStoryPlan(projectPath, selectedPlanId);
        if (!cancelled) setDetail(loaded);
      } catch (err) {
        if (!cancelled) showToast(describeError(err));
      }
    }
    load();
    return () => { cancelled = true; };
  }, [selectedPlanId, projectPath, showToast]);

  // Keep the plan form in step with the stored plan. A different project or
  // plan replaces the draft. A refresh of the same plan (scene, beat or
  // candidate write) updates untouched fields and keeps fields the writer
  // changed, so accepted candidate text and unsaved edits both survive.
  useEffect(() => {
    if (!detail) {
      syncedPlanKeyRef.current = "";
      dirtyPlanFieldsRef.current.clear();
      dirtyPlanBaselinesRef.current = {};
      return;
    }
    const key = `${projectPath}:${detail.id}`;
    const isNewContext = syncedPlanKeyRef.current !== key;
    if (isNewContext) {
      syncedPlanKeyRef.current = key;
      dirtyPlanFieldsRef.current.clear();
      dirtyPlanBaselinesRef.current = {};
    }
    const storedDraft = {
      name: detail.projectName,
      logline: detail.logline ?? "",
      synopsis: detail.synopsis ?? "",
      status: detail.status,
    };
    setPlanDraft((current) => {
      if (isNewContext) return storedDraft;
      const dirty = dirtyPlanFieldsRef.current;
      const baselines = dirtyPlanBaselinesRef.current;
      const next = { ...current };
      const clearDirty = (field: PlanDraftField) => {
        dirty.delete(field);
        delete baselines[field];
      };
      // A field is clean when the writer restored the original value or when
      // the stored value equals the draft. Plan text is trimmed by the backend.
      if (dirty.has("name")) {
        if (current.name === baselines.name) {
          clearDirty("name");
          next.name = storedDraft.name;
        } else if (storedDraft.name === current.name.trim()) clearDirty("name");
      } else next.name = storedDraft.name;
      if (dirty.has("logline")) {
        if (current.logline === baselines.logline) {
          clearDirty("logline");
          next.logline = storedDraft.logline;
        } else if (storedDraft.logline === current.logline.trim()) clearDirty("logline");
      } else next.logline = storedDraft.logline;
      if (dirty.has("synopsis")) {
        if (current.synopsis === baselines.synopsis) {
          clearDirty("synopsis");
          next.synopsis = storedDraft.synopsis;
        } else if (storedDraft.synopsis === current.synopsis.trim()) clearDirty("synopsis");
      } else next.synopsis = storedDraft.synopsis;
      if (dirty.has("status")) {
        if (current.status === baselines.status) {
          clearDirty("status");
          next.status = storedDraft.status;
        } else if (storedDraft.status === current.status) clearDirty("status");
      } else next.status = storedDraft.status;
      return next;
    });
  }, [detail, projectPath]);

  // ── Mutations (every call returns the updated detail tree) ──

  const run = useCallback(async (action: () => Promise<StoryPlanDetail>, successMsg?: string, stillCurrent?: () => boolean) => {
    if (busy) return undefined;
    const targetProjectPath = projectPath;
    const targetPlanId = detail?.id ?? "";
    setBusy(true);
    try {
      // Every story-plan command returns the updated tree directly.
      const updated = await action();
      if (
        projectPathRef.current === targetProjectPath
        && selectedPlanIdRef.current === targetPlanId
        && (!stillCurrent || stillCurrent())
      ) {
        setDetail(updated);
      }
      bumpRefresh();
      if (successMsg) showToast(successMsg);
      return updated;
    } catch (err) {
      showToast(describeError(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [busy, detail?.id, projectPath, showToast, bumpRefresh]);

  const handleCreatePlan = useCallback(async () => {
    if (busy) return;
    const targetProjectPath = projectPath;
    const name = await askText({
      title: "New story plan",
      label: "Name",
      placeholder: "Name this story plan",
      confirmLabel: "Create",
    });
    if (!name) return;
    if (projectPathRef.current !== targetProjectPath) {
      showToast("Project changed. Nothing was added.");
      return;
    }
    setBusy(true);
    try {
      const created = await createStoryPlan(targetProjectPath, name);
      if (projectPathRef.current !== targetProjectPath) {
        showToast("The plan was added to the previous project.");
        return;
      }
      setDetail(created);
      // The selection effect must keep this returned detail, not clear it.
      loadedDetailKeyRef.current = `${targetProjectPath}:${created.id}`;
      editSessionRef.current += 1;
      setSelectedPlanId(created.id);
      await refreshPlans();
      showToast("Story plan created.");
    } catch (err) {
      showToast(describeError(err));
    } finally {
      setBusy(false);
    }
  }, [busy, projectPath, refreshPlans, showToast, askText]);

  const handleDeletePlan = useCallback(async () => {
    if (!detail || busy) return;
    const targetProjectPath = projectPath;
    const targetPlanId = detail.id;
    const restoreState = getRestoreState();
    if (restoreState.restoring) {
      showToast("A backup restore is running. Nothing was deleted.");
      return;
    }
    const confirmed = await confirmDialog(
      `Delete the story plan "${detail.projectName}"? Its scenes and beats go with it.`,
      { title: "Delete story plan", kind: "warning" },
    );
    if (!confirmed) return;
    if (restoreChanged(restoreState)) {
      if (mountedRef.current) showToast("A backup restore changed the workspace. Nothing was deleted.");
      return;
    }
    if (projectPathRef.current !== targetProjectPath || selectedPlanIdRef.current !== targetPlanId) {
      showToast("Project or plan changed. Nothing was deleted.");
      return;
    }
    setBusy(true);
    try {
      const response = await deleteStoryPlan(targetProjectPath, targetPlanId);
      setPlans(response.plans);
      setSelectedPlanId(response.plans[0]?.id ?? "");
      if (!response.plans[0]) setDetail(null);
      showToast("Story plan deleted.");
    } catch (err) {
      showToast(describeError(err));
    } finally {
      setBusy(false);
    }
  }, [busy, detail, getRestoreState, projectPath, restoreChanged, showToast]);

  const handleSavePlan = useCallback(async () => {
    if (!detail || !planDraft.name.trim()) { showToast("The story plan needs a name."); return; }
    const saveProjectPath = projectPath;
    const savePlanId = detail.id;
    const saveSession = editSessionRef.current;
    const stored = {
      name: detail.projectName,
      logline: detail.logline ?? "",
      synopsis: detail.synopsis ?? "",
      status: detail.status,
    };
    const nextDraft = { ...planDraft };
    const conflicts = PLAN_FIELDS.filter((field) => {
      if (!dirtyPlanFieldsRef.current.has(field)) return false;
      const current = nextDraft[field].trim();
      const baseline = (dirtyPlanBaselinesRef.current[field] ?? "").trim();
      return stored[field] !== current && stored[field] !== baseline;
    });
    if (conflicts.length > 0) {
      // Another writer (for example an accepted candidate) changed this text.
      const restoreState = getRestoreState();
      if (restoreState.restoring) return;
      const keepDraft = await confirmDialog(
        "This plan changed since you started editing. Keep your draft and replace the stored text? Choose Cancel to use the stored text.",
        { title: "Plan changed", kind: "warning" },
      );
      // A project, plan or backup restore change makes this save stale.
      if (restoreChanged(restoreState)) return;
      if (
        projectPathRef.current !== saveProjectPath
        || selectedPlanIdRef.current !== savePlanId
        || editSessionRef.current !== saveSession
      ) return;
      if (!keepDraft) {
        for (const field of conflicts) {
          if (field === "name") nextDraft.name = stored.name;
          else if (field === "logline") nextDraft.logline = stored.logline;
          else if (field === "synopsis") nextDraft.synopsis = stored.synopsis;
          else nextDraft.status = stored.status;
          dirtyPlanFieldsRef.current.delete(field);
          delete dirtyPlanBaselinesRef.current[field];
        }
        setPlanDraft(nextDraft);
      }
    }
    const saved = await run(() => updateStoryPlan(projectPath, detail.id, {
      projectName: nextDraft.name.trim(),
      logline: nextDraft.logline,
      synopsis: nextDraft.synopsis,
      status: nextDraft.status,
    }), "The plan remembers.", () => editSessionRef.current === saveSession);
    if (!saved || !mountedRef.current) return;
    // Only the edit session that issued the save may rebase its baselines.
    if (
      projectPathRef.current !== saveProjectPath
      || selectedPlanIdRef.current !== savePlanId
      || editSessionRef.current !== saveSession
    ) return;
    // Later edits compare against the values this save stored, not pre-save text.
    const savedValues: Record<PlanDraftField, string> = {
      name: saved.projectName,
      logline: saved.logline ?? "",
      synopsis: saved.synopsis ?? "",
      status: saved.status,
    };
    for (const field of PLAN_FIELDS) {
      if (dirtyPlanFieldsRef.current.has(field)) dirtyPlanBaselinesRef.current[field] = savedValues[field];
    }
  }, [detail, getRestoreState, planDraft, projectPath, restoreChanged, run, showToast]);

  const handleCreateScene = useCallback(async () => {
    if (!detail || busy) return; // busy guard (Codex catch: this path bypasses run())
    const planId = detail.id;
    const targetProjectPath = projectPath;
    const title = await askText({
      title: "New scene",
      label: "Title",
      placeholder: "Title for the new scene",
      confirmLabel: "Add scene",
    });
    if (!title) return;
    if (projectPathRef.current !== targetProjectPath || selectedPlanIdRef.current !== planId) {
      showToast("Project or plan changed. Nothing was added.");
      return;
    }
    setBusy(true);
    try {
      const updated = await createStoryScene(targetProjectPath, planId, title);
      if (projectPathRef.current !== targetProjectPath || selectedPlanIdRef.current !== planId) {
        showToast("The scene was added to the previous plan.");
        return;
      }
      setDetail(updated);
      // Expand the freshly created scene — read it from the RETURNED tree,
      // not the stale `detail` closure (self-review catch, post-merge).
      const last = updated.scenes[updated.scenes.length - 1];
      if (last) setExpandedSceneIds((prev) => new Set(prev).add(last.id));
      showToast("Scene added.");
    } catch (err) {
      showToast(describeError(err));
    } finally {
      setBusy(false);
    }
  }, [busy, detail, projectPath, showToast, askText]);

  const handleDeleteScene = useCallback(async (sceneId: string, title: string) => {
    const targetProjectPath = projectPath;
    const restoreState = getRestoreState();
    if (restoreState.restoring) {
      showToast("A backup restore is running. Nothing was deleted.");
      return;
    }
    const confirmed = await confirmDialog(
      `Delete scene "${title}" and its beats?`,
      { title: "Delete scene", kind: "warning" },
    );
    if (!confirmed) return;
    if (restoreChanged(restoreState)) {
      if (mountedRef.current) showToast("A backup restore changed the workspace. Nothing was deleted.");
      return;
    }
    if (projectPathRef.current !== targetProjectPath) {
      showToast("Project changed. Nothing was deleted.");
      return;
    }
    if (editingSceneId === sceneId) setEditingSceneId("");
    void run(() => deleteStoryScene(targetProjectPath, sceneId), "Scene deleted.");
  }, [editingSceneId, getRestoreState, projectPath, restoreChanged, run, showToast]);

  const handleSaveScene = useCallback((sceneId: string) => {
    if (!sceneDraft.title.trim()) { showToast("A scene needs a title."); return; }
    void run(() => updateStoryScene(projectPath, sceneId, {
      title: sceneDraft.title.trim(),
      setting: sceneDraft.setting,
      summary: sceneDraft.summary,
      linkedItemId: sceneDraft.linkedItemId,
    }), "Scene updated.");
    setEditingSceneId("");
  }, [sceneDraft, projectPath, run, showToast]);

  const handleCreateBeat = useCallback(async (sceneId: string) => {
    if (!detail || busy) return;
    const planId = detail.id;
    const targetProjectPath = projectPath;
    const content = await askText({
      title: "New beat",
      label: "What happens?",
      placeholder: "What happens in this beat?",
      confirmLabel: "Add beat",
      multiline: true,
    });
    if (!content) return;
    if (projectPathRef.current !== targetProjectPath || selectedPlanIdRef.current !== planId) {
      showToast("Project or plan changed. Nothing was added.");
      return;
    }
    setBusy(true);
    try {
      const updated = await createStoryBeat(targetProjectPath, sceneId, content);
      if (projectPathRef.current !== targetProjectPath || selectedPlanIdRef.current !== planId) {
        showToast("The beat was added to the previous plan.");
        return;
      }
      setDetail(updated);
      bumpRefresh();
      setExpandedSceneIds((prev) => new Set(prev).add(sceneId));
      showToast("Beat added.");
    } catch (err) {
      showToast(describeError(err));
    } finally {
      setBusy(false);
    }
  }, [askText, bumpRefresh, busy, detail, projectPath, showToast]);

  const handleDeleteBeat = useCallback(async (beatId: string) => {
    const targetProjectPath = projectPath;
    const restoreState = getRestoreState();
    if (restoreState.restoring) {
      showToast("A backup restore is running. Nothing was deleted.");
      return;
    }
    const confirmed = await confirmDialog("Delete this beat?", { title: "Delete beat", kind: "warning" });
    if (!confirmed) return;
    if (restoreChanged(restoreState)) {
      if (mountedRef.current) showToast("A backup restore changed the workspace. Nothing was deleted.");
      return;
    }
    if (projectPathRef.current !== targetProjectPath) {
      showToast("Project changed. Nothing was deleted.");
      return;
    }
    if (editingBeatId === beatId) setEditingBeatId("");
    void run(() => deleteStoryBeat(targetProjectPath, beatId), "Beat deleted.");
  }, [editingBeatId, getRestoreState, projectPath, restoreChanged, run, showToast]);

  const handleSaveBeat = useCallback((beatId: string) => {
    if (!beatDraft.content.trim()) { showToast("A beat cannot be empty."); return; }
    void run(() => updateStoryBeat(projectPath, beatId, {
      content: beatDraft.content.trim(),
      beatType: beatDraft.beatType,
      characters: parseCharactersText(beatDraft.charactersText),
    }), "Beat updated.");
    setEditingBeatId("");
  }, [beatDraft, projectPath, run, showToast]);

  const handleToggleLock = useCallback((beat: StoryBeat) => {
    void run(
      () => lockStoryBeat(projectPath, beat.id, !beat.locked),
      beat.locked ? "Beat unpinned." : "Beat pinned — it will not drift.",
    );
  }, [projectPath, run]);

  const handleReorder = useCallback((kind: "scene" | "beat", id: string, direction: "up" | "down") => {
    void run(() => reorderStoryNode(projectPath, kind, id, direction));
  }, [projectPath, run]);

  // Drag-to-reorder beats within a scene: walks the up/down primitive
  // one step at a time until the beat reaches the drop target.
  const handleBeatDrop = useCallback(async (scene: StorySceneWithBeats, draggedBeatId: string, targetBeatId: string) => {
    if (draggedBeatId === targetBeatId) return;
    const order = scene.beats.map((beat) => beat.id);
    const from = order.indexOf(draggedBeatId);
    const to = order.indexOf(targetBeatId);
    if (from === -1 || to === -1) return;
    const direction: "up" | "down" = from > to ? "up" : "down";
    const steps = Math.abs(from - to);
    setBusy(true);
    try {
      for (let step = 0; step < steps; step += 1) {
        const result = await reorderStoryNode(projectPath, "beat", draggedBeatId, direction);
        setDetail(result);
      }
    } catch (err) {
      showToast(describeError(err));
    } finally {
      setBusy(false);
    }
  }, [projectPath, showToast]);

  const toggleScene = useCallback((sceneId: string) => {
    setExpandedSceneIds((prev) => {
      const next = new Set(prev);
      if (next.has(sceneId)) next.delete(sceneId); else next.add(sceneId);
      return next;
    });
  }, []);

  const openSceneEditor = useCallback((scene: StorySceneWithBeats) => {
    setEditingSceneId(scene.id);
    setSceneDraft(sceneDraftOf(scene));
    setEditingBeatId("");
  }, []);

  const openBeatEditor = useCallback((beat: StoryBeat) => {
    setEditingBeatId(beat.id);
    setBeatDraft(beatDraftOf(beat));
    setEditingSceneId("");
  }, []);

  // ── Render ──

  if (loading) {
    return <div className="storyplan-empty"><span>Consulting the plans…</span></div>;
  }

  return (
    <div className="storyplan-panel">
      {/* Toolbar: plan selector + actions */}
      <div className="storyplan-toolbar">
        <select
          className="compact-input storyplan-select"
          value={selectedPlanId}
          onChange={(e) => setSelectedPlanId(e.target.value)}
          aria-label="Select story plan"
        >
          {plans.length === 0 && <option value="">No plans yet</option>}
          {plans.map((plan) => (
            <option key={plan.id} value={plan.id}>{plan.projectName}</option>
          ))}
        </select>
        <button className="icon-button" type="button" aria-label="New story plan" title="New story plan" onClick={() => void handleCreatePlan()}>
          <Plus size={16} aria-hidden="true" />
        </button>
        {detail && (
          <button className="icon-button" type="button" aria-label="Delete story plan" title="Delete story plan" onClick={() => void handleDeletePlan()}>
            <Trash2 size={15} aria-hidden="true" />
          </button>
        )}
      </div>

      {plans.length === 0 ? (
        <div className="storyplan-empty">
          <ScrollText size={22} aria-hidden="true" />
          <strong>No story plans yet</strong>
          <span>Every aligned story starts with a plan. Create one and pin what matters.</span>
        </div>
      ) : detail ? (
        <div className="panel-scroll storyplan-scroll">
          {/* Plan details (collapsible) */}
          <div className="sp-section">
            <button className="sp-section-toggle" type="button" aria-expanded={planSectionOpen} onClick={() => setPlanSectionOpen((v) => !v)}>
              {planSectionOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <ScrollText size={14} aria-hidden="true" />
              <span className="sp-section-label">{detail.projectName}</span>
              <small>{detail.status}</small>
            </button>
            {planSectionOpen && (
              <div className="sp-plan-form">
                <label className="sp-field-label" htmlFor="sp-plan-name">Name</label>
                <input id="sp-plan-name" className="compact-input" value={planDraft.name}
                  onChange={(e) => { markPlanFieldDirty("name"); setPlanDraft((d) => ({ ...d, name: e.target.value })); }} />
                <label className="sp-field-label" htmlFor="sp-plan-status">Status</label>
                <select id="sp-plan-status" className="compact-input" value={planDraft.status}
                  onChange={(e) => { markPlanFieldDirty("status"); setPlanDraft((d) => ({ ...d, status: e.target.value as StoryPlanStatus })); }}>
                  {PLAN_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
                </select>
                <label className="sp-field-label" htmlFor="sp-plan-logline">Logline</label>
                <textarea id="sp-plan-logline" className="compact-input sp-textarea" rows={2} value={planDraft.logline}
                  placeholder="One sentence that holds the story."
                  onChange={(e) => { markPlanFieldDirty("logline"); setPlanDraft((d) => ({ ...d, logline: e.target.value })); }} />
                <label className="sp-field-label" htmlFor="sp-plan-synopsis">Synopsis</label>
                <textarea id="sp-plan-synopsis" className="compact-input sp-textarea" rows={4} value={planDraft.synopsis}
                  placeholder="The shape of the tale."
                  onChange={(e) => { markPlanFieldDirty("synopsis"); setPlanDraft((d) => ({ ...d, synopsis: e.target.value })); }} />
                <div className="sp-form-actions">
                  <button className="button button-primary" type="button" disabled={busy} onClick={handleSavePlan}>Save Plan</button>
                </div>
              </div>
            )}
          </div>

          {/* Plan-level regeneration + candidate review */}
          {detail && (
            <>
              <div className="sp-section">
                <RegeneratePanel
                  projectPath={projectPath}
                  targetKind="plan"
                  targetId={detail.id}
                  linkedItemId={null}
                  providers={providers}
                  activeProvider={activeProvider}
                  providerSettings={providerSettings}
                  providerModels={providerModels}
                  onProviderChange={onProviderChange}
                  onRefreshModels={onRefreshModels}
                  showToast={showToast}
                  onGenerationDone={bumpRefresh}
                />
              </div>
              <CandidateReview
                projectPath={projectPath}
                targetKind="plan"
                targetId={detail.id}
                linkedItemId={null}
                showToast={showToast}
                onSelectItem={onOpenLinkedItem}
                refreshKey={refreshKey}
              />
            </>
          )}

          {/* Scenes */}
          <div className="sp-scenes">
            {detail.scenes.map((scene, sceneIndex) => {
              const expanded = expandedSceneIds.has(scene.id);
              const isEditingScene = editingSceneId === scene.id;
              return (
                <div key={scene.id} className="sp-scene">
                  <div className="sp-scene-row">
                    <button className="sp-scene-toggle" type="button" aria-expanded={expanded} onClick={() => toggleScene(scene.id)}>
                      {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                      <Film size={14} aria-hidden="true" />
                      <span className="sp-scene-title">{scene.title}</span>
                      <small>{scene.beats.length} beats</small>
                    </button>
                    <div className="sp-row-actions">
                      {scene.linkedItemId && (
                        <button type="button" aria-label={`Open linked Vault item for "${scene.title}"`} title={`Open linked Vault item for "${scene.title}"`}
                          onClick={() => onOpenLinkedItem(scene.linkedItemId as string)}>
                          <Link2 size={12} aria-hidden="true" />
                        </button>
                      )}
                      <button type="button" aria-label={`Move scene "${scene.title}" up`} title={`Move scene "${scene.title}" up`} disabled={sceneIndex === 0}
                        onClick={() => handleReorder("scene", scene.id, "up")}>
                        <ArrowUp size={12} aria-hidden="true" />
                      </button>
                      <button type="button" aria-label={`Move scene "${scene.title}" down`} title={`Move scene "${scene.title}" down`} disabled={sceneIndex === detail.scenes.length - 1}
                        onClick={() => handleReorder("scene", scene.id, "down")}>
                        <ArrowDown size={12} aria-hidden="true" />
                      </button>
                      <button type="button" aria-label={`Edit scene "${scene.title}"`} title={`Edit scene "${scene.title}"`} onClick={() => openSceneEditor(scene)}>
                        <Pencil size={12} aria-hidden="true" />
                      </button>
                      <button type="button" aria-label={`Delete scene "${scene.title}"`} title={`Delete scene "${scene.title}"`} onClick={() => void handleDeleteScene(scene.id, scene.title)}>
                        <X size={12} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {isEditingScene && (
                    <div className="sp-scene-form">
                      <label className="sp-field-label" htmlFor={`scene-title-${scene.id}`}>Title</label>
                      <input id={`scene-title-${scene.id}`} className="compact-input" value={sceneDraft.title}
                        onChange={(e) => setSceneDraft((d) => ({ ...d, title: e.target.value }))} />
                      <label className="sp-field-label" htmlFor={`scene-setting-${scene.id}`}>Setting</label>
                      <input id={`scene-setting-${scene.id}`} className="compact-input" value={sceneDraft.setting}
                        placeholder="Where and when."
                        onChange={(e) => setSceneDraft((d) => ({ ...d, setting: e.target.value }))} />
                      <label className="sp-field-label" htmlFor={`scene-summary-${scene.id}`}>Summary</label>
                      <textarea id={`scene-summary-${scene.id}`} className="compact-input sp-textarea" rows={2} value={sceneDraft.summary}
                        onChange={(e) => setSceneDraft((d) => ({ ...d, summary: e.target.value }))} />
                      <label className="sp-field-label" htmlFor={`scene-link-${scene.id}`}>Linked Vault item</label>
                      <select id={`scene-link-${scene.id}`} className="compact-input" value={sceneDraft.linkedItemId}
                        onChange={(e) => setSceneDraft((d) => ({ ...d, linkedItemId: e.target.value }))}>
                        <option value="">None</option>
                        {linkableItems.map((item) => (
                          <option key={item.id} value={item.id}>{item.title} ({item.itemType})</option>
                        ))}
                      </select>
                      <div className="sp-form-actions">
                        <button className="button button-primary" type="button" disabled={busy} onClick={() => handleSaveScene(scene.id)}>Save Scene</button>
                        <button className="button button-secondary" type="button" onClick={() => setEditingSceneId("")}>Cancel</button>
                      </div>
                    </div>
                  )}

                  {expanded && (
                    <div className="sp-beats">
                      {scene.beats.map((beat, beatIndex) => (
                        <div
                          key={beat.id}
                          className={`sp-beat ${beat.locked ? "locked" : ""}`}
                          draggable={editingBeatId !== beat.id}
                          onDragStart={(e) => { e.dataTransfer.setData("text/sp-beat", beat.id); e.dataTransfer.effectAllowed = "move"; }}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => {
                            e.preventDefault();
                            const draggedId = e.dataTransfer.getData("text/sp-beat");
                            if (draggedId) void handleBeatDrop(scene, draggedId, beat.id);
                          }}
                        >
                          {editingBeatId === beat.id ? (
                            <div className="sp-beat-form">
                              <label className="sp-field-label" htmlFor={`beat-content-${beat.id}`}>Beat</label>
                              <textarea id={`beat-content-${beat.id}`} className="compact-input sp-textarea" rows={3} value={beatDraft.content}
                                onChange={(e) => setBeatDraft((d) => ({ ...d, content: e.target.value }))} />
                              <div className="sp-beat-form-row">
                                <select className="compact-input" value={beatDraft.beatType} aria-label="Beat type"
                                  onChange={(e) => setBeatDraft((d) => ({ ...d, beatType: e.target.value as StoryBeatType }))}>
                                  {BEAT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                                </select>
                                <input className="compact-input" value={beatDraft.charactersText} placeholder="Characters, comma-separated"
                                  aria-label="Characters"
                                  onChange={(e) => setBeatDraft((d) => ({ ...d, charactersText: e.target.value }))} />
                              </div>
                              <div className="sp-form-actions">
                                <button className="button button-primary" type="button" disabled={busy} onClick={() => handleSaveBeat(beat.id)}>Save Beat</button>
                                <button className="button button-secondary" type="button" onClick={() => setEditingBeatId("")}>Cancel</button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="sp-beat-head">
                                <span className="sp-badge">{beat.beatType}</span>
                                {beat.characters && beat.characters.length > 0 && (
                                  <span className="sp-beat-characters">{beat.characters.join(", ")}</span>
                                )}
                                <div className="sp-row-actions">
                                  <button type="button"
                                    aria-label={beat.locked ? `Unpin beat ${beatIndex + 1}` : `Pin beat ${beatIndex + 1} — pinned beats will not drift`}
                                    title={beat.locked ? `Unpin beat ${beatIndex + 1}` : `Pin beat ${beatIndex + 1} — pinned beats will not drift`}
                                    onClick={() => handleToggleLock(beat)}>
                                    {beat.locked ? <ShieldCheck size={13} aria-hidden="true" /> : <Shield size={13} aria-hidden="true" />}
                                  </button>
                                  <button type="button" aria-label={`Move beat ${beatIndex + 1} up`} title={`Move beat ${beatIndex + 1} up`} disabled={beatIndex === 0}
                                    onClick={() => handleReorder("beat", beat.id, "up")}>
                                    <ArrowUp size={12} aria-hidden="true" />
                                  </button>
                                  <button type="button" aria-label={`Move beat ${beatIndex + 1} down`} title={`Move beat ${beatIndex + 1} down`} disabled={beatIndex === scene.beats.length - 1}
                                    onClick={() => handleReorder("beat", beat.id, "down")}>
                                    <ArrowDown size={12} aria-hidden="true" />
                                  </button>
                                  <button type="button" aria-label={`Edit beat ${beatIndex + 1}`} title={`Edit beat ${beatIndex + 1}`} onClick={() => openBeatEditor(beat)}>
                                    <Pencil size={12} aria-hidden="true" />
                                  </button>
                                  <button type="button" aria-label={`Delete beat ${beatIndex + 1}`} title={`Delete beat ${beatIndex + 1}`} onClick={() => void handleDeleteBeat(beat.id)}>
                                    <X size={12} aria-hidden="true" />
                                  </button>
                                </div>
                              </div>
                              <p className="sp-beat-content">{beat.content}</p>
                            </>
                          )}
                        </div>
                      ))}
                      <button
                        className="text-button sp-add-beat"
                        type="button"
                        aria-label={`New beat in "${scene.title}"`}
                        title={`New beat in "${scene.title}"`}
                        onClick={() => void handleCreateBeat(scene.id)}
                      >
                        <Plus size={12} aria-hidden="true" /> New Beat
                      </button>
                    </div>
                  )}

                  {/* Scene-level regeneration + candidate review */}
                  <div className="sp-section">
                    <RegeneratePanel
                      projectPath={projectPath}
                      targetKind="scene"
                      targetId={scene.id}
                      linkedItemId={scene.linkedItemId}
                      providers={providers}
                      activeProvider={activeProvider}
                      providerSettings={providerSettings}
                      providerModels={providerModels}
                      onProviderChange={onProviderChange}
                      onRefreshModels={onRefreshModels}
                      showToast={showToast}
                      onGenerationDone={bumpRefresh}
                    />
                    <CandidateReview
                      projectPath={projectPath}
                      targetKind="scene"
                      targetId={scene.id}
                      linkedItemId={scene.linkedItemId}
                      showToast={showToast}
                      onSelectItem={onOpenLinkedItem}
                      refreshKey={refreshKey}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="sp-footer">
            <button
              className="text-button"
              type="button"
              aria-label={`New scene in "${detail.projectName}"`}
              title={`New scene in "${detail.projectName}"`}
              onClick={() => void handleCreateScene()}
            >
              <Plus size={12} aria-hidden="true" /> New Scene
            </button>
          </div>
        </div>
      ) : null}
      {promptDialog}
    </div>
  );
}
