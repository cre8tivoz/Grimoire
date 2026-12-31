import { invoke } from "@tauri-apps/api/core";
import { confirm as confirmDialog, open } from "@tauri-apps/plugin-dialog";
import {
  BookOpenText, ChevronLeft, ChevronRight, Feather,
  Loader2, Moon, SunMedium, Plus, Archive, FileText,
  AlertTriangle, X, Search, Settings, Download, ScrollText,
} from "lucide-react";
import {
  createProject, openDemoProject, openProject,
  recordRecentProject, getRecentProjects, removeRecentProject, compactPath,
  describeError, type ProjectMetadata, type RecentProject,
} from "./project";
import { loadUiPrefs, saveUiPrefs, type LeftTab, type Theme } from "./prefs";
import {
  loadVaultTree, getVaultItem, updateVaultItem, importText,
  createVaultNode, archiveVaultItem, deleteVaultItem,
  searchChunks, exportItemMarkdown, exportProjectJson,
  exportVaultItemsJson, fallbackVaultTree, flattenVaultItems, manuscriptExport,
  type VaultItemNode, type VaultTreeResponse, type VaultItemDetail,
} from "./vault";
import { createSessionBackup } from "./backup";
import { useCoWriter } from "../features/cowriter/useCoWriter";
import { CoWriterPanel } from "../features/cowriter/CoWriterPanel";
import { CloudDisclosureDialog } from "../features/cowriter/CloudDisclosureDialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SettingsPanel } from "../features/settings/SettingsPanel";
import { ProjectBackups } from "../features/settings/ProjectBackups";
import { VaultTree } from "../features/vault/VaultTree";
import { StoryPlanPanel } from "../features/storyplan/StoryPlanPanel";
import { providerLabels } from "./ai";
import { usePromptDialog } from "./PromptDialog";
import { ProjectPicker } from "../features/projects/ProjectPicker";

// ── Types ──
type TauriState = "checking" | "awake" | "browser";
type SaveState = "idle" | "editing" | "saving" | "saved" | "failed" | "preview";
type AppView = "picker" | "workspace";
/** An edit that is not written to the database yet. */
type PendingSave = { itemId: string; projectPath: string; title: string; content: string; seq: number };

/** Wait after the last keystroke before the autosave write. */
const AUTOSAVE_DELAY_MS = 850;
/** Shown when a Vault delete stops because a backup restore replaced the database. */
const RESTORE_REPLACED_MESSAGE = "A backup restore changed the database. The item was not deleted.";
/** Shown when a Vault delete was already running while a backup restore replaced the database. */
const RESTORE_INTERRUPTED_DELETE_MESSAGE = "A backup restore interrupted the delete. The Vault will refresh.";
/** Shown when a second restore starts before the first one ends. */
const RESTORE_BUSY_MESSAGE = "A backup restore is already running. Wait for it to finish.";
/** #196: the level each node type must sit inside. Wings are the only root. */
const ROOT_CREATE_PARENT = {
  wing: null,
  hall: "wing",
  room: "hall",
  drawer: "room",
  item: "drawer",
} as const;

/** One key per item, so edits for two items can wait at the same time. */
function pendingSaveKey(itemId: string, projectPath: string) {
  return `${projectPath}\u0000${itemId}`;
}

// ── Helpers ──
function countWords(text?: string | null) {
  if (!text) return 0;
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function saveStateLabel(s: SaveState): string {
  switch (s) {
    case "editing": return "Editing…";
    case "saving": return "Saving…";
    case "saved": return "Saved";
    case "failed": return "Failed to save";
    case "preview": return "Preview";
    default: return "";
  }
}

function saveStateTone(s: SaveState): "success" | "neutral" | "warning" {
  if (s === "saved" || s === "editing") return "success";
  if (s === "failed") return "warning";
  return "neutral";
}

function fallbackDetail(item: VaultItemNode): VaultItemDetail {
  return {
    id: item.id, title: item.title, itemType: item.itemType,
    content: item.content ?? "", plainText: item.content ?? "",
    wordCount: item.wordCount, path: item.path, updatedAt: "",
  };
}

const VAULT_ITEM_TYPES = [
  "chapter", "scene", "character", "location", "lore",
  "timeline", "faction", "research", "note",
] as const;

function askVaultItemType(askText: ReturnType<typeof usePromptDialog>["ask"]) {
  return askText({
    title: "New item",
    label: "Item type",
    initialValue: "note",
    choices: VAULT_ITEM_TYPES.map((type) => ({
      value: type,
      label: type.charAt(0).toUpperCase() + type.slice(1),
    })),
    confirmLabel: "Create",
  });
}

// ── Main App ──
export function App() {
  // Core state
  const [tauriState, setTauriState] = useState<TauriState>("checking");
  const [view, setView] = useState<AppView>("picker");
  const [project, setProject] = useState<ProjectMetadata | null>(null);
  const [projectLoading, setProjectLoading] = useState(true);
  /** Real reason the backend bridge failed, shown in the UI instead of hidden. */
  const [bootError, setBootError] = useState<string | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>(getRecentProjects);

  // Vault + editor
  const [vaultTree, setVaultTree] = useState<VaultTreeResponse>(fallbackVaultTree);
  const [activeItemId, setActiveItemId] = useState("");
  /** The selected item id, read after an await to catch a change. */
  const activeItemIdRef = useRef("");
  const [expandedNodeIds, setExpandedNodeIds] = useState<Set<string>>(new Set());
  const [editorTitle, setEditorTitle] = useState("");
  const [editorContent, setEditorContent] = useState("");
  const [loadedItemId, setLoadedItemId] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const lastSavedRef = useRef({ itemId: "", title: "", content: "" });
  /** The item the editor shows now. Read after an await to detect a switch. */
  const editorItemIdRef = useRef("");
  /** Latest editor values, set before React re-renders. */
  const editorValuesRef = useRef({ title: "", content: "" });
  /** Item key whose stored copy the editor shows now. */
  const loadedKeyRef = useRef("");
  /** Item keys whose load was skipped for an edit that is still in memory. */
  const skippedLoadsRef = useRef(new Set<string>());
  /** Edits that are not written yet, one per item. Every flush point writes them. */
  const pendingSavesRef = useRef(new Map<string, PendingSave>());
  /** Items with an edit that is not confirmed saved: pending, queued or running. */
  const dirtyItemsRef = useRef(new Set<string>());
  /** Newest edit number per item. An old failed write must not replay over it. */
  const latestEditRef = useRef(new Map<string, number>());
  const nextEditRef = useRef(0);
  /** Items whose write is running now. */
  const runningItemsRef = useRef(new Set<string>());
  /** Writes a flush claimed, queued or running now, counted per item. */
  const claimedSavesRef = useRef(new Map<string, number>());
  /** Writes run one at a time, in order. */
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  /** Number of writes that are not finished yet. */
  const writesInFlightRef = useRef(0);
  /** Set when a write fails, so a close does not go ahead. */
  const writesFailedRef = useRef(false);
  /** Counts finished writes, so autosave resumes after another item's write. */
  const [saveEpoch, setSaveEpoch] = useState(0);
  /** Bumped after a restore, so the editor reloads even for the same item. */
  const [dataReloadToken, setDataReloadToken] = useState(0);
  /** Items whose archive or delete is running. Their editors take no edits. */
  const [busyItemIds, setBusyItemIds] = useState<Set<string>>(() => new Set());
  /** The same ids, for checks that run outside render. */
  const busyIdsRef = useRef<Set<string>>(new Set());

  // Search
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<{ id: string; title: string; snippet: string }[]>([]);

  // Project picker state
  const [pickerName, setPickerName] = useState("");
  /** A failed reopen of the last project, with its reason, on the picker. */
  const [restoreError, setRestoreError] = useState<string | null>(null);
  /** The shared backend demo open, so a remount cannot rebuild the demo. */
  const demoMetadataRef = useRef<Promise<ProjectMetadata> | null>(null);
  /** A project folder chosen for repair, even when its live database cannot open. */
  const [recoveryPath, setRecoveryPath] = useState<string | null>(null);

  // UI prefs, restored from the last session (#138).
  const [storedPrefs] = useState(loadUiPrefs);
  // The folder for new projects. Empty means the system Documents folder.
  const [pickerParentDir, setPickerParentDir] = useState(storedPrefs.projectLocation ?? "");
  const changeProjectLocation = useCallback((path: string) => {
    setPickerParentDir(path);
    saveUiPrefs({ projectLocation: path || null });
  }, []);
  const [leftOpen, setLeftOpen] = useState(storedPrefs.leftOpen);
  const [leftTab, setLeftTab] = useState<LeftTab>(storedPrefs.leftTab);
  const [focusMode, setFocusMode] = useState(storedPrefs.focusMode);
  const [theme, setTheme] = useState<Theme>(storedPrefs.theme);
  const [toast, setToast] = useState<string | null>(null);
  /** Clears the toast hide timer, including on unmount. */
  const toastTimerRef = useRef<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { ask: askText, dialog: promptDialog } = usePromptDialog();
  /** Current project path, read after an async prompt to catch a project switch. */
  const activeProjectPathRef = useRef("");
  /** Numbers project opens, so a slow open cannot replace a newer one. */
  const openRequestRef = useRef(0);
  /** Bumped when a backup restore replaces the database or reloads it. */
  const dataGenerationRef = useRef(0);
  /** True from the start of a restore until the restored project reloads or the restore fails. */
  const restoreInProgressRef = useRef(false);
  useEffect(() => { activeProjectPathRef.current = project?.projectPath ?? ""; }, [project]);
  useEffect(() => { activeItemIdRef.current = activeItemId; }, [activeItemId]);

  // The recovery dialog closes on Escape, like the other dialogs.
  useEffect(() => {
    if (!recoveryPath) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setRecoveryPath(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [recoveryPath]);

  const vaultFlatItems = useMemo(() => flattenVaultItems(vaultTree), [vaultTree]);
  // #196: only a wing can be a root node. Each other type needs its parent
  // level to exist somewhere in the tree before the root-row button works.
  const rootCreateAvailability = useMemo(() => {
    const wings = vaultTree.wings;
    const halls = wings.flatMap(w => w.halls);
    const rooms = halls.flatMap(h => h.rooms);
    const drawers = rooms.flatMap(r => r.drawers);
    return {
      wing: true,
      hall: wings.length > 0,
      room: halls.length > 0,
      drawer: rooms.length > 0,
      item: drawers.length > 0,
    } as const;
  }, [vaultTree]);
  const activeItem = useMemo(
    () => vaultFlatItems.find((i) => i.id === activeItemId) ?? vaultFlatItems[0] ?? null,
    [activeItemId, vaultFlatItems],
  );
  // Edits go to the live selected item only. A switch disables the editor
  // until the new item's stored copy has loaded.
  const editorLocked = !activeItem || loadedItemId !== activeItem.id || busyItemIds.has(loadedItemId);
  const canUseNative = tauriState === "awake" && project !== null;
  const editorWordCount = useMemo(() => countWords(editorContent), [editorContent]);

  // Toast helper
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3000);
  }, []);

  // A toast timer must not fire after the component unmounts.
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  // Refresh tree
  const refreshTree = useCallback(async (selectItemId?: string) => {
    if (!project) return;
    const projectPath = project.projectPath;
    const tree = await loadVaultTree(projectPath);
    // A slow read must not put an old project's tree into a new workspace.
    if (activeProjectPathRef.current !== projectPath) return;
    setVaultTree(tree);
    if (selectItemId) {
      setActiveItemId(selectItemId);
    } else if (!flattenVaultItems(tree).some((i) => i.id === activeItemIdRef.current)) {
      const first = flattenVaultItems(tree)[0];
      if (first) setActiveItemId(first.id);
      else {
        // No items are left, so keep no text from the item that is gone.
        setActiveItemId("");
        editorItemIdRef.current = "";
        loadedKeyRef.current = "";
        editorValuesRef.current = { title: "", content: "" };
        lastSavedRef.current = { itemId: "", title: "", content: "" };
        setLoadedItemId("");
        setEditorTitle("");
        setEditorContent("");
        setSaveState("idle");
        setSaveError(null);
      }
    }
  }, [project]);

  // ── Saving ──
  // Autosave waits, so a switch or a close can arrive while an edit is still
  // only in memory. pendingSavesRef holds those edits, one per item, and every
  // flush point writes them before it moves on.

  /** Holds a new edit. A newer edit always wins over an older one. */
  const recordEdit = (edit: Omit<PendingSave, "seq">) => {
    const key = pendingSaveKey(edit.itemId, edit.projectPath);
    const seq = nextEditRef.current + 1;
    nextEditRef.current = seq;
    latestEditRef.current.set(key, seq);
    pendingSavesRef.current.set(key, { ...edit, seq });
    dirtyItemsRef.current.add(key);
  };

  /** Drops an edit that is on disk, unless a newer edit replaced it. */
  const retireEdit = (pending: PendingSave) => {
    const key = pendingSaveKey(pending.itemId, pending.projectPath);
    if (latestEditRef.current.get(key) !== pending.seq) return false;
    dirtyItemsRef.current.delete(key);
    pendingSavesRef.current.delete(key);
    return true;
  };

  /** Holds a claimed write for one item, so a revert still gets written. */
  const claimSave = (key: string) => {
    claimedSavesRef.current.set(key, (claimedSavesRef.current.get(key) ?? 0) + 1);
  };

  /** Drops one claimed write for an item once it is written or abandoned. */
  const releaseSaveClaim = (key: string) => {
    const left = (claimedSavesRef.current.get(key) ?? 1) - 1;
    if (left > 0) claimedSavesRef.current.set(key, left);
    else claimedSavesRef.current.delete(key);
  };

  /** True while a claimed write for this item can still reach the disk. */
  const isSaveClaimed = (key: string) => (claimedSavesRef.current.get(key) ?? 0) > 0;

  /** Adds or removes one item from the busy set (archive or delete). */
  const markItemBusy = (itemId: string, busy: boolean) => {
    const next = new Set(busyIdsRef.current);
    if (busy) next.add(itemId);
    else next.delete(itemId);
    busyIdsRef.current = next;
    setBusyItemIds(next);
  };

  const writePendingSave = useCallback(async (pending: PendingSave) => {
    const key = pendingSaveKey(pending.itemId, pending.projectPath);
    // The editor can move to another item or project while the write runs. The
    // write still belongs to the old one, but "Saving…", "Saved" and the tree
    // now belong to the new one, so leave them alone.
    const stillInEditor = () =>
      editorItemIdRef.current === pending.itemId && activeProjectPathRef.current === pending.projectPath;
    writesInFlightRef.current += 1;
    runningItemsRef.current.add(key);
    if (stillInEditor()) setSaveState("saving");
    try {
      await updateVaultItem(pending.projectPath, pending.itemId, pending.title, pending.content);
      retireEdit(pending);
      if (!stillInEditor()) return;
      // Keep what the editor held, not the stored copy: the backend trims and
      // normalizes text, and comparing against that would look like a new edit.
      lastSavedRef.current = { itemId: pending.itemId, title: pending.title, content: pending.content };
      setSaveError(null);
      const values = editorValuesRef.current;
      setSaveState(
        values.title === pending.title && values.content === pending.content ? "saved" : "editing",
      );
      await refreshTree();
    } catch (error) {
      // Keep this edit for the next flush, but never replay it over a newer one.
      if (latestEditRef.current.get(key) === pending.seq) {
        pendingSavesRef.current.set(key, pending);
        dirtyItemsRef.current.add(key);
      }
      writesFailedRef.current = true;
      if (stillInEditor()) {
        setSaveError(describeError(error));
        setSaveState("failed");
      } else {
        showToast(`Could not save "${pending.title}". Your edit is kept and will be retried.`);
      }
      throw error;
    } finally {
      runningItemsRef.current.delete(key);
      releaseSaveClaim(key);
      writesInFlightRef.current -= 1;
      setSaveEpoch((value) => value + 1);
    }
  }, [refreshTree, showToast]);

  const writeAllPending = useCallback(async (entries: PendingSave[]) => {
    let failure: unknown = null;
    for (const entry of entries) {
      try {
        await writePendingSave(entry);
      } catch (error) {
        if (failure === null) failure = error;
      }
    }
    if (failure !== null) throw failure;
  }, [writePendingSave]);

  /** Writes every pending edit now. Writes run one at a time, in order. */
  const flushAutosave = useCallback(() => {
    const entries = Array.from(pendingSavesRef.current.values());
    pendingSavesRef.current.clear();
    // A claimed write can still land after a newer edit, so the edit effect must
    // know it exists (#122).
    for (const entry of entries) claimSave(pendingSaveKey(entry.itemId, entry.projectPath));
    // A write that is already running must finish first, even with nothing new
    // to write: the window can close only after it.
    const run = () => (entries.length ? writeAllPending(entries) : Promise.resolve());
    const next = saveChainRef.current.then(run, run);
    saveChainRef.current = next.catch(() => {});
    return next;
  }, [writeAllPending]);

  /** The newest flush function, for the close listener that registers once. */
  const flushRef = useRef(flushAutosave);
  useEffect(() => { flushRef.current = flushAutosave; }, [flushAutosave]);

  /** Switch the editor to another item, after the pending edit is claimed. */
  const selectItem = useCallback((itemId: string) => {
    activeItemIdRef.current = itemId;
    void flushAutosave();
    setActiveItemId(itemId);
  }, [flushAutosave]);

  /** Claims a project open. The newest claim is the only one that may publish. */
  const beginProjectOpen = useCallback(() => {
    const requestId = openRequestRef.current + 1;
    openRequestRef.current = requestId;
    return requestId;
  }, []);

  // Load project into workspace
  const loadProjectIntoWorkspace = useCallback(async (
    metadata: ProjectMetadata,
    options?: { strict?: boolean; restoreItemId?: string; requestId?: number },
  ): Promise<boolean> => {
    // Two opens can overlap: a manual choice and the launch restore. A newer
    // open wins, so a slow metadata or tree read cannot replace the project the
    // writer just chose (#138 review). A caller claims before its first await
    // and passes the claim here; an internal reload claims here.
    // True means this call published the workspace; false means a newer open
    // owns the screen. A caller that reports success must check it.
    const requestId = options?.requestId ?? beginProjectOpen();
    if (openRequestRef.current !== requestId) return false;
    // The editor must read the database behind this open, even when the path
    // and selected item did not change (recovery, restore).
    loadedKeyRef.current = "";
    void flushAutosave();
    // Read the tree before the view changes. A failed open then keeps the
    // picker and its reason on screen, never an empty workspace that looks
    // like nothing happened (#157).
    let tree: VaultTreeResponse | null = null;
    try {
      tree = await loadVaultTree(metadata.projectPath);
    } catch (error) {
      // A newer open owns the screen now: its result is the one on show.
      if (openRequestRef.current !== requestId) return false;
      // A project with no tree is valid. A strict caller needs the reason.
      if (options?.strict) throw error;
    }
    if (openRequestRef.current !== requestId) return false;
    setProject(metadata);
    setView("workspace");
    // A project opened, so any failure note from the last launch is stale.
    setRestoreError(null);
    try {
      recordRecentProject(metadata);
      setRecentProjects(getRecentProjects());
    } catch (error) {
      // The recent list is bookkeeping. A full or blocked store must not undo
      // a project that already has its tree (#138 review).
      console.warn("[Grimoire] could not update the recent projects list:", error);
    }
    // A quiet safety copy. Failure must not stop the writer from opening the
    // project; the Backups section in Settings shows any real error.
    void createSessionBackup(metadata.projectPath).catch((error) => {
      console.warn("[Grimoire] session backup failed:", error);
    });
    if (!tree) return true;
    setVaultTree(tree);
    const items = flattenVaultItems(tree);
    // Reopen the item the writer left off at, when it still exists (#138).
    const first = (options?.restoreItemId
      ? items.find((item) => item.id === options.restoreItemId)
      : undefined) ?? items[0];
    setActiveItemId(first?.id ?? "");
    if (!first) {
      // Keep no text from the project this one replaced.
      editorItemIdRef.current = "";
      loadedKeyRef.current = "";
      editorValuesRef.current = { title: "", content: "" };
      lastSavedRef.current = { itemId: "", title: "", content: "" };
      setLoadedItemId("");
      setEditorTitle("");
      setEditorContent("");
      setSaveState("idle");
      setSaveError(null);
    }
    return true;
  }, [beginProjectOpen, flushAutosave]);

  /** Claims the restore guard before a backup restore can replace a database. */
  const claimRestoreGuard = useCallback(() => {
    if (restoreInProgressRef.current) {
      throw new Error(RESTORE_BUSY_MESSAGE);
    }
    // Bump the generation before any restore work, so a Vault delete from the
    // old tree cannot run on the replacement database.
    dataGenerationRef.current += 1;
    restoreInProgressRef.current = true;
  }, []);

  /** Snapshot for panels that must not run a delete after a restore starts. */
  const getRestoreState = useCallback(() => ({
    generation: dataGenerationRef.current,
    restoring: restoreInProgressRef.current,
  }), []);

  /** Flush the last edits, then drop their queued state: a restore replaces them. */
  const prepareForRestore = useCallback(async () => {
    // The restore replaces the database behind the open workspace. Claim the
    // guard before the first await so a Vault delete from the old tree aborts,
    // and keep it until the restored project reloads or the restore fails.
    claimRestoreGuard();
    try {
      await flushAutosave();
      // A failed write can put its edit back, and a new edit can arrive while the
      // flush runs. Retry once; a second failure stops the restore.
      if (pendingSavesRef.current.size > 0) {
        await flushAutosave();
      }
    } catch (error) {
      restoreInProgressRef.current = false;
      throw error;
    }
    pendingSavesRef.current.clear();
    dirtyItemsRef.current.clear();
    latestEditRef.current.clear();
    skippedLoadsRef.current.clear();
    writesFailedRef.current = false;
  }, [claimRestoreGuard, flushAutosave]);

  /** Drops the workspace copy: the database behind it does not match the tree. */
  const clearWorkspaceView = useCallback(() => {
    setVaultTree({ itemCount: 0, wings: [] });
    setActiveItemId("");
    setLoadedItemId("");
    loadedKeyRef.current = "";
    editorItemIdRef.current = "";
    editorValuesRef.current = { title: "", content: "" };
    lastSavedRef.current = { itemId: "", title: "", content: "" };
    setEditorTitle("");
    setEditorContent("");
    setSaveState("idle");
    setSaveError(null);
  }, []);

  /** Reload the Vault tree after a restore, or clear the workspace if it cannot. */
  const reloadTreeOrClear = useCallback(async () => {
    const currentProject = project;
    if (!currentProject || activeProjectPathRef.current !== currentProject.projectPath) return;
    // The restore may have installed the backup even though it returned an
    // error. Make the editor and Story Plan read the database again, even when
    // the same item id is still selected.
    loadedKeyRef.current = "";
    setDataReloadToken((token) => token + 1);
    try {
      await refreshTree();
    } catch (error) {
      // A project switch during the read owns the screen now. Keep its view.
      if (activeProjectPathRef.current !== currentProject.projectPath) return;
      console.error("[Grimoire] Vault refresh after restore failed:", error);
      clearWorkspaceView();
      showToast(`The Vault could not reload: ${describeError(error)}`);
    }
  }, [clearWorkspaceView, project, refreshTree, showToast]);

  /** Keeps the guard closed until the tree matches the database again. */
  const reconcileAfterRestore = useCallback(() => {
    restoreInProgressRef.current = true;
    void reloadTreeOrClear()
      .catch((error) => {
        console.error("[Grimoire] Vault reconcile after restore failed:", error);
      })
      .finally(() => {
        restoreInProgressRef.current = false;
      });
  }, [reloadTreeOrClear]);

  /** Reload the project from the restored database. */
  const handleProjectRestored = useCallback(async () => {
    const restoredProject = project;
    try {
      if (!restoredProject) return;
      // A restore can outlive Settings. A late completion must not displace a
      // different project the writer opened in the meantime.
      if (activeProjectPathRef.current !== restoredProject.projectPath) {
        showToast("Backup restored. Open the project to see it.");
        return;
      }
      // The backup restore has replaced this project's database. Bump the
      // generation before the reload, so a delete confirmed against the old
      // tree cannot run on the restored copy.
      dataGenerationRef.current += 1;
      loadedKeyRef.current = "";
      setDataReloadToken((token) => token + 1);
      setSettingsOpen(false);
      try {
        const published = await loadProjectIntoWorkspace(restoredProject, { strict: true });
        if (!published) {
          // A newer open took the screen while the repaired tree was read. If it
          // is this same project, the tree on show predates the restore: drop it
          // rather than let stale item ids take edits.
          if (activeProjectPathRef.current === restoredProject.projectPath) {
            clearWorkspaceView();
          }
          showToast("Backup restored. Open the project to see it.");
          return;
        }
        if (activeProjectPathRef.current !== restoredProject.projectPath) {
          showToast("Backup restored. Open the project to see it.");
          return;
        }
        showToast("Project restored from backup.");
      } catch (error) {
        console.error("[Grimoire] restored project reload failed:", error);
        // The database on disk is restored, but the old tree is not evidence of
        // what it now holds. Clear it rather than show stale or demo data.
        clearWorkspaceView();
        showToast(`Backup restored, but the workspace did not reload: ${describeError(error)}`);
      }
    } finally {
      restoreInProgressRef.current = false;
    }
  }, [clearWorkspaceView, loadProjectIntoWorkspace, project, showToast]);

  /** A failed restore may still have changed the database: reconcile the workspace. */
  const handleRestoreFailed = useCallback(() => {
    // A failed restore can leave the database changed (the backend can put the
    // old project back, install the backup and fail to prepare it, or leave an
    // incomplete file). Reload the tree before Vault actions run again; clear
    // the workspace if it cannot be read.
    reconcileAfterRestore();
  }, [reconcileAfterRestore]);

  // Boot
  useEffect(() => {
    let cancelled = false;
    async function boot() {
      try {
        await invoke<string>("app_ping");
        if (!cancelled) setTauriState("awake");
      } catch (error) {
        // NEVER swallow this. If the IPC bridge is unreachable the whole app is
        // inert, and a silent catch turns that into "every button does nothing"
        // with no explanation. Surface it loudly instead.
        console.error("[Grimoire] app_ping failed — backend unreachable:", error);
        if (!cancelled) {
          setTauriState("browser");
          setBootError(describeError(error));
        }
      } finally {
        if (!cancelled) setProjectLoading(false);
      }
    }
    boot();
    return () => { cancelled = true; };
  }, []);

  // Reopen the last project once the backend is awake (#138). A failure keeps
  // the picker and says why: a moved or deleted folder must never block
  // startup. The stored path is dropped so the next launch does not ask again;
  // the recent list still holds the entry for a manual retry.
  const restoreTriedRef = useRef(false);
  useEffect(() => {
    if (tauriState !== "awake" || restoreTriedRef.current) return;
    restoreTriedRef.current = true;
    const lastPath = storedPrefs.lastProjectPath;
    if (!lastPath) return;
    // A writer can click the picker while the backend is still waking up. That
    // choice is newer than the stored one, so the automatic open stands down.
    if (openRequestRef.current !== 0) return;
    let cancelled = false;
    (async () => {
      try {
        // The backend checks that the folder still holds this project, and that
        // its database exists, before it migrates or creates anything (#138).
        const metadata = await openProject(lastPath, storedPrefs.lastProjectCreatedAt ?? undefined);
        // A manual open that started during the wait has raised the counter.
        if (cancelled || openRequestRef.current !== 0) return;
        // Claim the publish only now: a manual open that started during the
        // metadata wait has already raised the counter.
        const requestId = beginProjectOpen();
        await loadProjectIntoWorkspace(metadata, {
          strict: true,
          restoreItemId: storedPrefs.lastItemId ?? undefined,
          requestId,
        });
      } catch (error) {
        if (cancelled) return;
        console.warn("[Grimoire] last project did not open:", lastPath, error);
        saveUiPrefs({ lastProjectPath: null, lastItemId: null, lastProjectCreatedAt: null });
        setRestoreError(
          `Grimoire could not open your last project (${compactPath(lastPath)}). ${describeError(error)}`,
        );
      }
    })();
    return () => { cancelled = true; };
  }, [
    beginProjectOpen,
    loadProjectIntoWorkspace,
    storedPrefs.lastItemId,
    storedPrefs.lastProjectCreatedAt,
    storedPrefs.lastProjectPath,
    tauriState,
  ]);

  // Load active item
  useEffect(() => {
    if (!activeItem) return;
    const currentProject = project;
    const itemKey = pendingSaveKey(activeItem.id, currentProject?.projectPath ?? "");
    // A pending edit means the newest text is still in memory. Reloading the
    // same item now would put the older stored copy back. Remember the skipped
    // load: the write that settles the edit bumps saveEpoch, and this effect
    // runs again. If the write fails, the edit stays dirty and stays skipped.
    if (dirtyItemsRef.current.has(itemKey)) {
      skippedLoadsRef.current.add(itemKey);
      return;
    }
    // The editor already shows this item's stored copy.
    if (loadedKeyRef.current === itemKey && !skippedLoadsRef.current.delete(itemKey)) return;
    let cancelled = false;
    async function load() {
      try {
        const item = currentProject && tauriState === "awake"
          ? await getVaultItem(currentProject.projectPath, activeItem.id)
          : fallbackDetail(activeItem);
        if (cancelled) return;
        loadedKeyRef.current = itemKey;
        editorItemIdRef.current = item.id;
        editorValuesRef.current = { title: item.title ?? "", content: item.content ?? "" };
        setLoadedItemId(item.id);
        setEditorTitle(item.title ?? "");
        setEditorContent(item.content ?? "");
        setSaveState(currentProject && tauriState === "awake" ? "saved" : "preview");
        setSaveError(null);
        lastSavedRef.current = { itemId: item.id, title: item.title, content: item.content };
      } catch {
        if (cancelled) return;
        loadedKeyRef.current = itemKey;
        const fb = fallbackDetail(activeItem);
        editorItemIdRef.current = fb.id;
        editorValuesRef.current = { title: fb.title ?? "", content: fb.content ?? "" };
        setLoadedItemId(fb.id);
        setEditorTitle(fb.title ?? "");
        setEditorContent(fb.content ?? "");
        setSaveState("failed");
        setSaveError("Could not load item.");
        // Fallback text is display-only until the writer edits it or a later
        // load succeeds. Without this baseline, a failed restore reread could
        // queue that text and overwrite the stored item on switch or close.
        lastSavedRef.current = { itemId: fb.id, title: fb.title ?? "", content: fb.content ?? "" };
      }
    }
    load();
    return () => { cancelled = true; };
  }, [activeItem, dataReloadToken, project, saveEpoch, tauriState]);

  // Autosave: record the edit, then write it after a pause.
  useEffect(() => {
    if (!project || !activeItem || loadedItemId !== activeItem.id) return;
    const lastSaved = lastSavedRef.current;
    const dirty = !(
      lastSaved.itemId === activeItem.id &&
      lastSaved.title === editorTitle &&
      lastSaved.content === editorContent
    );
    const key = pendingSaveKey(activeItem.id, project.projectPath);
    // A write for this item is running. It re-runs this effect when it lands,
    // and it must not be given the same edit twice.
    if (runningItemsRef.current.has(key)) return;
    // An archive owns this item's text, so text equal to the stored copy is the
    // text the archive or delete already handled. A second copy would be
    // rejected by the archived row and hold the window open, so drop it (#118). An
    // edit that differs is still recorded: it must not be lost.
    if (!dirty && busyIdsRef.current.has(activeItem.id)) {
      // The copy needs no write. Keep the dirty mark while a claimed write can
      // still land, so a stored-copy load does not run behind it.
      pendingSavesRef.current.delete(key);
      if (!isSaveClaimed(key)) dirtyItemsRef.current.delete(key);
      return;
    }
    // A write for this item is queued behind another item. Text that matches the
    // last saved value is still a correction while that write waits: it must
    // reach the disk after the queued write, or the revert is lost (#122).
    if (dirty || isSaveClaimed(key)) {
      recordEdit({
        itemId: activeItem.id, projectPath: project.projectPath, title: editorTitle, content: editorContent,
      });
    } else {
      pendingSavesRef.current.delete(key);
      dirtyItemsRef.current.delete(key);
      setSaveState((prev) => (prev === "editing" ? "saved" : prev));
      return;
    }
    // A failed write is not retried on a timer: the error stays visible and the
    // edit is kept for the next switch or close.
    if (saveState === "failed") return;
    if (saveState !== "editing") setSaveState("editing");
    // A write that is still running re-runs this effect when it lands. It must
    // not also start a timer here.
    if (writesInFlightRef.current > 0) return;
    const timer = window.setTimeout(() => { void flushAutosave(); }, AUTOSAVE_DELAY_MS);
    return () => { window.clearTimeout(timer); };
  }, [activeItem, editorContent, editorTitle, flushAutosave, loadedItemId, project, saveEpoch, saveState]);

  // Close the window only after the last edit is written.
  useEffect(() => {
    if (tauriState !== "awake") return;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    (async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const appWindow = getCurrentWindow();
      const stop = await appWindow.onCloseRequested(async (event) => {
        // Always take over the close, also when there is nothing to write. The
        // default is window.destroy(), and the page has no permission for that
        // (#120), so the window would stay open.
        event.preventDefault();
        writesFailedRef.current = false;
        const hasUnsavedWork = () => dirtyItemsRef.current.size > 0 || writesInFlightRef.current > 0;
        // A write that is already running can fail and put its edit back, so
        // drain until nothing is dirty. The count stops a write that never ends.
        for (let attempt = 0; attempt < 20 && hasUnsavedWork(); attempt += 1) {
          await flushRef.current().catch(() => {});
          if (writesFailedRef.current) break;
        }
        if (writesFailedRef.current || dirtyItemsRef.current.size > 0) {
          // Keep the window, with the text in front of the writer, so the edit
          // is not lost.
          console.error("[Grimoire] window close stopped: the last edit did not save.");
          return;
        }
        try {
          // A Rust command, not the webview: the window-destroy permission is
          // not granted to the page (#120).
          await invoke("app_exit");
        } catch (error) {
          // The edit is safe. The window stays open so the writer can close it again.
          console.error("[Grimoire] window close failed:", error);
        }
      });
      if (disposed) stop();
      else unlisten = stop;
    })().catch((error) => {
      console.error("[Grimoire] close handler registration failed:", error);
    });
    return () => { disposed = true; unlisten?.(); };
  }, [tauriState]);

  // Project handlers
  const handleCreateProject = useCallback(async (name: string, parentDir?: string) => {
    if (!name.trim()) return false;
    // Claim before the first await, so a launch restore cannot publish over it.
    const requestId = beginProjectOpen();
    try {
      const metadata = await createProject(name.trim(), parentDir);
      await loadProjectIntoWorkspace(metadata, { requestId });
      return true;
    } catch (error) {
      // A dead button with no message is the worst possible failure mode.
      console.error("[Grimoire] project_create failed:", error);
      showToast(describeError(error));
      return false;
    }
  }, [beginProjectOpen, loadProjectIntoWorkspace, showToast]);

  const handleChooseProjectLocation = useCallback(async () => {
    try {
      const selected = await open({ directory: true, multiple: false, title: "Choose Project Location" });
      if (selected && typeof selected === "string") changeProjectLocation(selected);
    } catch (error) {
      console.error("[Grimoire] project location picker failed:", error);
      showToast(describeError(error));
    }
  }, [changeProjectLocation, showToast]);

  const handleOpenProject = useCallback(async () => {
    try {
      const selected = await open({ directory: true, multiple: false, title: "Open Grimoire Project" });
      if (selected && typeof selected === "string") {
        const requestId = beginProjectOpen();
        const metadata = await openProject(selected);
        await loadProjectIntoWorkspace(metadata, { requestId });
      }
    } catch (error) {
      console.error("[Grimoire] project_open failed:", error);
      showToast(describeError(error));
    }
  }, [beginProjectOpen, loadProjectIntoWorkspace, showToast]);

  const handleOpenRecentProject = useCallback(async (recent: RecentProject) => {
    const requestId = beginProjectOpen();
    try {
      await loadProjectIntoWorkspace(await openProject(recent.path), { requestId });
    } catch (error) {
      // Say WHY. A stale entry pointing at a moved or deleted folder is the
      // common case, and "Could not open project." alone left the writer guessing.
      console.error("[Grimoire] recent project open failed:", recent.path, error);
      showToast(describeError(error));
      removeRecentProject(recent.path);
      setRecentProjects(getRecentProjects());
    }
  }, [beginProjectOpen, loadProjectIntoWorkspace, showToast]);

  const handleRemoveRecentProject = useCallback((recent: RecentProject) => {
    removeRecentProject(recent.path);
    setRecentProjects(getRecentProjects());
    showToast(`Removed "${recent.name}" from recent projects.`);
  }, [showToast]);

  /** Pick a project folder for repair without opening its database. */
  const handleChooseRecoveryProject = useCallback(async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Choose a project folder to repair",
      });
      if (selected && typeof selected === "string") setRecoveryPath(selected);
    } catch (error) {
      console.error("[Grimoire] recovery folder picker failed:", error);
      showToast(describeError(error));
    }
  }, [showToast]);

  const handleRecoveryRestored = useCallback(async (projectPath: string) => {
    // The recovery restore has replaced the database. Bump the generation so a
    // Vault delete from the old tree cannot run on the restored copy.
    dataGenerationRef.current += 1;
    const requestId = beginProjectOpen();
    try {
      const metadata = await openProject(projectPath);
      await loadProjectIntoWorkspace(metadata, { strict: true, requestId });
      // Clear the panel only after the project opened, so a failure keeps the
      // repair controls in front of the writer.
      setRecoveryPath(null);
      showToast("Project restored from backup.");
    } catch (error) {
      console.error("[Grimoire] restored project open failed:", error);
      showToast(`Backup restored, but the project did not open: ${describeError(error)}`);
    } finally {
      restoreInProgressRef.current = false;
    }
  }, [beginProjectOpen, loadProjectIntoWorkspace, showToast]);

  /** Opens the demo. Resolves null on success, or the reason it failed. */
  const handleLoadDemo = useCallback(async (): Promise<string | null> => {
    // Each selection claims its own publish. The backend demo request is
    // shared, so a picker that remounted during an open cannot start a second
    // rebuild of a damaged demo. A selection that joins an old request still
    // publishes with its own, newer claim.
    const requestId = beginProjectOpen();
    let request = demoMetadataRef.current;
    if (!request) {
      request = openDemoProject();
      demoMetadataRef.current = request;
      const clear = () => {
        if (demoMetadataRef.current === request) demoMetadataRef.current = null;
      };
      void request.then(clear, clear);
    }
    try {
      const metadata = await request;
      // Strict: the demo is seeded, so a vault that does not load is a failure.
      // It must not open an empty workspace that looks like a broken button.
      const published = await loadProjectIntoWorkspace(metadata, { strict: true, requestId });
      if (!published) {
        // A newer open owns the screen. This selection must not report success
        // for a workspace it did not publish.
        return "Another project is opening. Click Load Demo again.";
      }
      return null;
    } catch (error) {
      console.error("[Grimoire] demo project open failed:", error);
      // The view stays on the picker until the demo is fully open, so the
      // reason and the retry stay in front of the writer (#157). The picker
      // shows the reason; the toast repeats it for the writer who misses it.
      const reason = describeError(error);
      showToast(`Load Demo failed: ${reason}`);
      return reason;
    }
  }, [beginProjectOpen, loadProjectIntoWorkspace, showToast]);

  // Search
  const handleSearch = useCallback(async () => {
    const query = searchQuery.trim();
    if (!query) { setSearchResults([]); return; }
    if (!project || tauriState !== "awake") {
      setSearchResults(vaultFlatItems
        .filter(i => `${i.title} ${i.content ?? ""}`.toLowerCase().includes(query.toLowerCase()))
        .slice(0, 8)
        .map(i => ({ id: i.id, title: i.title, snippet: (i.content ?? "").slice(0, 120) })));
      return;
    }
    try {
      const response = await searchChunks(project.projectPath, query, 8);
      setSearchResults(response.results.map(r => ({ id: r.itemId, title: r.title, snippet: r.snippet?.slice(0, 120) })));
    } catch { setSearchResults([]); }
  }, [searchQuery, project, tauriState, vaultFlatItems]);

  // Create vault node
  const handleCreateNode = useCallback(async (nodeType: "wing" | "hall" | "room" | "drawer" | "item") => {
    if (!project || tauriState !== "awake") { showToast("Open a project first."); return; }
    const projectPath = project.projectPath;
    const name = await askText({
      title: `New ${nodeType}`,
      label: "Name",
      placeholder: `Name this ${nodeType}`,
      confirmLabel: "Create",
    });
    if (!name) return;
    if (activeProjectPathRef.current !== projectPath) {
      showToast("Project changed. Nothing was created.");
      return;
    }
    const itemType = nodeType === "item" ? await askVaultItemType(askText) : "note";
    if (!itemType) return;
    if (activeProjectPathRef.current !== projectPath) {
      showToast("Project changed. Nothing was created.");
      return;
    }
    try {
      const response = await createVaultNode(projectPath, nodeType, name, undefined, undefined, itemType);
      if (activeProjectPathRef.current !== projectPath) {
        showToast("The item was added to the previous project.");
        return;
      }
      setVaultTree(response.tree);
      if (nodeType !== "item") setExpandedNodeIds(prev => new Set([...prev, response.id]));
      if (nodeType === "item") selectItem(response.id);
      showToast(`Created ${nodeType}: ${name}`);
    } catch (err) { showToast(describeError(err)); }
  }, [project, tauriState, showToast, askText, selectItem]);

  // Archive item (for VaultTree)
  const handleArchiveItem = useCallback(async (itemId: string) => {
    if (!project || tauriState !== "awake") return;
    const key = pendingSaveKey(itemId, project.projectPath);
    // The text the archive snapshot holds: the edit this flush writes, or the
    // copy the writer last saved for this item.
    const snapshot = pendingSavesRef.current.get(key)
      ?? (lastSavedRef.current.itemId === itemId
        ? { title: lastSavedRef.current.title, content: lastSavedRef.current.content }
        : null);
    // The editor takes no new edits while the archive runs, so the flush below
    // is the last word on this item. Keep one id per running archive: a second
    // archive must not clear the first item's lock (#118).
    markItemBusy(itemId, true);
    try {
      // Write the item before it is archived away.
      await flushAutosave();
      // A failed write puts its edit back, and a new edit can arrive while the
      // flush runs. An archived row refuses every later write, so that edit
      // would stay pending and hold the window open forever (#130). Stop here,
      // while the row is still live, so the writer can save the edit.
      if (dirtyItemsRef.current.has(key)) {
        showToast("The item was not archived. Its last edit is not saved yet.");
        return;
      }
      const tree = await archiveVaultItem(project.projectPath, itemId);
      // The row is archived, so the snapshot text is final. A pending copy of it
      // needs no write. Text the snapshot did not hold stays pending.
      const leftover = pendingSavesRef.current.get(key);
      if (snapshot && leftover && leftover.title === snapshot.title && leftover.content === snapshot.content) {
        pendingSavesRef.current.delete(key);
        dirtyItemsRef.current.delete(key);
      }
      setVaultTree(tree);
      if (activeItem?.id === itemId) {
        const items = flattenVaultItems(tree);
        selectItem(items[0]?.id ?? "");
      }
      showToast("Item archived");
    } catch (err) { showToast(describeError(err)); }
    finally { markItemBusy(itemId, false); }
  }, [project, tauriState, activeItem, showToast, selectItem, flushAutosave]);

  // Delete item (for VaultTree)
  const handleDeleteItem = useCallback(async (itemId: string) => {
    if (!project || tauriState !== "awake") return;
    if (busyIdsRef.current.has(itemId)) return;
    if (restoreInProgressRef.current) {
      showToast(RESTORE_REPLACED_MESSAGE);
      return;
    }
    const target = vaultFlatItems.find((item) => item.id === itemId);
    const projectPath = project.projectPath;
    // A backup restore replaces the database behind this path. A delete that
    // started against the old tree must not run on the restored copy.
    const generation = dataGenerationRef.current;
    const restoreReplacedDatabase = () =>
      restoreInProgressRef.current || dataGenerationRef.current !== generation;
    const key = pendingSaveKey(itemId, projectPath);
    // The editor takes no new edits while the delete runs, so the flush below
    // is the last word on this item. Hold the marker across the dialog too, so
    // a second click cannot open a second confirmation.
    markItemBusy(itemId, true);
    try {
      // The dialog plugin replaces window.confirm with an async function, so
      // ask it directly and wait for the writer's answer.
      const confirmed = await confirmDialog(
        `Delete "${target?.title ?? "this item"}"? This cannot be undone.`,
        { title: "Delete item", kind: "warning" },
      );
      if (!confirmed) return;
      if (activeProjectPathRef.current !== projectPath) {
        showToast("Project changed. The item was not deleted.");
        return;
      }
      if (restoreReplacedDatabase()) {
        showToast(RESTORE_REPLACED_MESSAGE);
        return;
      }
      await flushAutosave();
      if (activeProjectPathRef.current !== projectPath) {
        showToast("Project changed. The item was not deleted.");
        return;
      }
      if (restoreReplacedDatabase()) {
        showToast(RESTORE_REPLACED_MESSAGE);
        return;
      }
      if (dirtyItemsRef.current.has(key)) {
        showToast("The item was not deleted. Its last edit is not saved yet.");
        return;
      }
      const tree = await deleteVaultItem(projectPath, itemId);
      // The row is gone. Drop every queued fact about it, so a later flush
      // cannot write to a deleted id and hold the window open.
      pendingSavesRef.current.delete(key);
      dirtyItemsRef.current.delete(key);
      skippedLoadsRef.current.delete(key);
      latestEditRef.current.delete(key);
      // The request can finish after the writer opens another project. Keep
      // the old project's tree out of the new workspace.
      if (activeProjectPathRef.current !== projectPath) {
        showToast("The item was deleted in the previous project.");
        return;
      }
      // A backup restore can replace the database while the delete is running.
      // The old tree must not replace the restored one.
      if (restoreReplacedDatabase()) {
        if (!restoreInProgressRef.current) {
          // No restore handler will reload the tree now. Reconcile it before
          // Vault actions can run again: the delete may have finished on the
          // unchanged database after a failed restore.
          reconcileAfterRestore();
        }
        showToast(RESTORE_INTERRUPTED_DELETE_MESSAGE);
        return;
      }
      setVaultTree(tree);
      // The writer can select another item while the delete runs. Keep that
      // selection; change it only when it no longer exists in the new tree.
      const items = flattenVaultItems(tree);
      if (!items.some((item) => item.id === activeItemIdRef.current)) {
        selectItem(items[0]?.id ?? "");
        if (!items[0]) {
          // Keep no text from the deleted item in the disabled editor.
          editorItemIdRef.current = "";
          loadedKeyRef.current = "";
          editorValuesRef.current = { title: "", content: "" };
          lastSavedRef.current = { itemId: "", title: "", content: "" };
          setLoadedItemId("");
          setEditorTitle("");
          setEditorContent("");
          setSaveState("idle");
          setSaveError(null);
        }
      }
      showToast("Item deleted");
    } catch (err) { showToast(describeError(err)); }
    finally { markItemBusy(itemId, false); }
  }, [project, tauriState, vaultFlatItems, showToast, selectItem, flushAutosave, reconcileAfterRestore]);

  // Create node (for VaultTree — accepts parentId)
  const handleCreateVaultNode = useCallback(async (nodeType: "wing" | "hall" | "room" | "drawer" | "item", parentId?: string) => {
    if (!project || tauriState !== "awake") { showToast("Open a project first."); return; }
    const projectPath = project.projectPath;
    const name = await askText({
      title: `New ${nodeType}`,
      label: "Name",
      placeholder: `Name for new ${nodeType}`,
      confirmLabel: "Create",
    });
    if (!name) return;
    if (activeProjectPathRef.current !== projectPath) {
      showToast("Project changed. Nothing was created.");
      return;
    }
    const itemType = nodeType === "item" ? await askVaultItemType(askText) : "note";
    if (!itemType) return;
    if (activeProjectPathRef.current !== projectPath) {
      showToast("Project changed. Nothing was created.");
      return;
    }
    try {
      const response = await createVaultNode(projectPath, nodeType, name, parentId, undefined, itemType);
      if (activeProjectPathRef.current !== projectPath) {
        showToast("The item was added to the previous project.");
        return;
      }
      setVaultTree(response.tree);
      if (nodeType !== "item") setExpandedNodeIds(prev => new Set([...prev, response.id]));
      if (nodeType === "item") selectItem(response.id);
      showToast(`Created ${nodeType}: ${name}`);
    } catch (err) { showToast(describeError(err)); }
  }, [project, tauriState, showToast, askText, selectItem]);

  // Export item
  const handleExportItem = useCallback(async () => {
    if (!project || !activeItem || tauriState !== "awake") { showToast("Open a project with an active item first."); return; }
    try {
      const r = await exportItemMarkdown(project.projectPath, activeItem.id);
      showToast(`Exported to exports folder.`);
    } catch (err) { showToast(describeError(err)); }
  }, [project, activeItem, tauriState, showToast]);

  /** Holds an edit from the keystroke itself, before React runs the effect. */
  const recordPendingEdit = useCallback((values: { title: string; content: string }) => {
    const itemId = editorItemIdRef.current;
    const projectPath = project?.projectPath;
    if (!itemId || !projectPath) return;
    recordEdit({ itemId, projectPath, ...values });
  }, [project]);

  // Title/content changes
  const handleTitleChange = useCallback((v: string) => {
    // No item is open, so there is nothing to save the text to. The field is
    // disabled in that state; this guard only catches a stray change event.
    if (!activeItem) return;
    setEditorTitle(v);
    editorValuesRef.current = { ...editorValuesRef.current, title: v };
    if (canUseNative) {
      recordPendingEdit({ title: v, content: editorContent });
      setSaveState("editing"); setSaveError(null);
    } else setSaveState("preview");
  }, [activeItem, canUseNative, editorContent, recordPendingEdit]);

  const handleContentChange = useCallback((v: string) => {
    // Same rule as the title: text typed with no item open would be lost.
    if (!activeItem) return;
    setEditorContent(v);
    editorValuesRef.current = { ...editorValuesRef.current, content: v };
    if (canUseNative) {
      recordPendingEdit({ title: editorTitle, content: v });
      setSaveState("editing"); setSaveError(null);
    } else setSaveState("preview");
  }, [activeItem, canUseNative, editorTitle, recordPendingEdit]);

  // Toggle node
  const toggleNode = useCallback((nodeId: string) => {
    setExpandedNodeIds(prev => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId); else next.add(nodeId);
      return next;
    });
  }, []);

  // Co-Writer hook
  const coWriter = useCoWriter(
    project?.projectPath ?? null,
    tauriState,
    editorContent,
    searchResults.map(r => ({
      chunkId: r.id,
      itemId: r.id,
      title: r.title,
      itemType: "note" as const,
      vaultPath: r.title,
      snippet: r.snippet,
      score: 0,
      confidence: "high" as const,
    })),
    selectItem,
    // Take the newest text from the ref, so an insertion cannot land on a stale
    // render. This records the edit the same way a keystroke does: a switch or
    // a close that follows still writes it, even during a running save.
    (text) => handleContentChange(editorValuesRef.current.content + "\n\n" + text),
    showToast,
    // A busy item (archiving or deleting) or one still loading takes no
    // insertion (#118).
    editorLocked,
    // A restore replaces the database behind the same project path.
    dataReloadToken,
  );

  // Keep the shell preferences across launches (#138).
  useEffect(() => {
    saveUiPrefs({ theme, focusMode, leftOpen, leftTab, rightCollapsed: coWriter.rightCollapsed });
  }, [coWriter.rightCollapsed, focusMode, leftOpen, leftTab, theme]);

  // Keep the last session across launches (#138). A project is saved only once
  // it is open, so a failed open never hides the picker on the next start.
  useEffect(() => {
    if (!project) return;
    saveUiPrefs({
      lastProjectPath: project.projectPath,
      lastItemId: activeItemId,
      // The path can be reused by another project. This value tells them apart.
      lastProjectCreatedAt: project.createdAt,
    });
  }, [activeItemId, project]);

  // ── Shell class ──
  const shellClassName = [
    "app-shell",
    focusMode ? "focus-mode" : "",
    theme === "ivory" ? "theme-ivory" : "theme-dark",
    leftOpen ? "" : "left-collapsed",
  ].filter(Boolean).join(" ");

  // ── Render ──
  return (
    <main className={shellClassName}>
      {/* Top bar */}
      <header className="top-bar">
        <div className="brand-lockup">
          <BookOpenText size={22} aria-hidden="true" />
          <div>
            <p className="eyebrow">Witch Daddy Labs</p>
            <h1>Grimoire</h1>
          </div>
        </div>

        <div className="status-strip">
          <span className={`status-chip ${saveStateTone(saveState)}`} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            {saveState === "saving" ? <Loader2 size={12} className="animate-spin" /> : null}
            {saveStateLabel(saveState)}
          </span>
          {project && (
            <span className="status-chip success">{project.name}</span>
          )}
        </div>

        <div className="top-actions">
          <button className="icon-button" type="button" aria-label="Settings" title="Settings" onClick={() => setSettingsOpen(true)}>
            <Settings size={17} aria-hidden="true" />
          </button>
          <button
            className="icon-button"
            type="button"
            aria-label={theme === "ivory" ? "Switch to dark theme" : "Switch to light theme"}
            title={theme === "ivory" ? "Switch to dark theme" : "Switch to light theme"}
            onClick={() => setTheme(t => t === "ivory" ? "dark" : "ivory")}
          >
            {theme === "ivory" ? <Moon size={17} aria-hidden="true" /> : <SunMedium size={17} aria-hidden="true" />}
          </button>
          <button
            className="button button-primary" type="button"
            aria-pressed={focusMode}
            title={focusMode ? "Exit Focus mode" : "Enter Focus mode"}
            onClick={() => setFocusMode(v => !v)}
          >
            <Feather size={16} aria-hidden="true" />
            {focusMode ? "Exit Focus" : "Focus"}
          </button>
          {canUseNative && (
            <button className="icon-button" type="button" aria-label="New Project" title="New Project" onClick={() => setView("picker")}>
              <Plus size={17} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      {/* Project picker */}
      {view === "picker" && (
        <ProjectPicker
          bootError={bootError}
          restoreError={restoreError}
          recentProjects={recentProjects}
          pickerName={pickerName}
          pickerParentDir={pickerParentDir}
          onPickerNameChange={setPickerName}
          onPickerParentDirChange={changeProjectLocation}
          onCreateProject={handleCreateProject}
          onChooseLocation={handleChooseProjectLocation}
          onOpenProject={handleOpenProject}
          onChooseRecoveryProject={handleChooseRecoveryProject}
          onLoadDemo={handleLoadDemo}
          onOpenRecent={handleOpenRecentProject}
          onRemoveRecent={handleRemoveRecentProject}
        />
      )}

      {/* Recovery: list and restore a backup before the project database opens. */}
      {recoveryPath && (
        <div
          className="recovery-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setRecoveryPath(null);
          }}
        >
          <div className="recovery-panel" role="dialog" aria-modal="true" aria-labelledby="recovery-title">
            <div className="recovery-header">
              <div>
                <h2 id="recovery-title">Restore from backup</h2>
                <p className="recovery-path">{compactPath(recoveryPath)}</p>
              </div>
              <button
                className="icon-button"
                type="button"
                aria-label="Close restore dialog"
                onClick={() => setRecoveryPath(null)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <p className="tool-hint">
              Choose a backup below. This works even when the project database cannot open.
            </p>
            <ProjectBackups
              projectPath={recoveryPath}
              onBeforeRestore={async () => {
                // Recovering the project that is already loaded still has
                // edits in memory. Flush and drop them before the restore.
                if (project && recoveryPath === project.projectPath) {
                  await prepareForRestore();
                  return;
                }
                // Other project folders still need the guard, so a Vault
                // delete cannot run against a database the restore replaces.
                claimRestoreGuard();
              }}
              onRestored={() => {
                if (recoveryPath) return handleRecoveryRestored(recoveryPath);
              }}
              onRestoreFailed={handleRestoreFailed}
            />
          </div>
        </div>
      )}

      {/* Workspace */}
      {view === "workspace" && (
        <section className="workspace">
          {/* Left: Vault / Plan panel (collapsible, tabbed) */}
          {leftOpen ? (
            <div className="vault-panel panel">
              <div className="panel-header">
                <div className="panel-heading">
                  <div className="panel-icon">
                    {leftTab === "vault" ? <BookOpenText size={17} /> : <ScrollText size={17} />}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <h3 style={{ margin: 0, fontSize: 14 }}>{leftTab === "vault" ? "The Vault" : "Story Plan"}</h3>
                    <p style={{ margin: 0, fontSize: 11, color: "var(--parchment-muted)" }}>
                      {leftTab === "vault"
                        ? (project ? `${vaultFlatItems.length} items` : "Demo")
                        : "Structure that stays aligned"}
                    </p>
                  </div>
                </div>
                <button
                  className="icon-button panel-collapse-button"
                  type="button"
                  aria-label={`Collapse ${leftTab === "vault" ? "Vault" : "Story Plan"} panel`}
                  title={`Collapse ${leftTab === "vault" ? "Vault" : "Story Plan"} panel`}
                  onClick={() => setLeftOpen(false)}
                >
                  <ChevronLeft size={16} aria-hidden="true" />
                </button>
              </div>

              {/* Left rail tabs: Vault | Plan */}
              <div className="left-tabs" role="tablist" aria-label="Left panel">
                <button
                  role="tab" aria-selected={leftTab === "vault"}
                  className={`left-tab ${leftTab === "vault" ? "active" : ""}`}
                  type="button" onClick={() => setLeftTab("vault")}
                >
                  <BookOpenText size={13} /> Vault
                </button>
                <button
                  role="tab" aria-selected={leftTab === "plan"}
                  className={`left-tab ${leftTab === "plan" ? "active" : ""}`}
                  type="button" onClick={() => setLeftTab("plan")}
                >
                  <ScrollText size={13} /> Plan
                </button>
              </div>

              {leftTab === "vault" ? (
                <div className="panel-scroll" style={{ padding: "8px 12px" }}>
                  {/* Create buttons. Only a wing can be root (#196): every
                      other type needs a parent level to exist first, so the
                      button stays disabled with a hint instead of surfacing
                      a backend validation error after the dialog. */}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 8 }}>
                    {(["wing", "hall", "room", "drawer", "item"] as const).map(t => {
                      const label = `Create root ${t}`;
                      const available = rootCreateAvailability[t];
                      const parent = ROOT_CREATE_PARENT[t];
                      const disabledTitle = parent
                        ? `Create a ${parent} first — ${t}s live inside one.`
                        : label;
                      return (
                        <button
                          key={t}
                          className="text-button"
                          type="button"
                          aria-label={label}
                          title={available ? label : disabledTitle}
                          disabled={!available}
                          onClick={() => handleCreateNode(t)}
                        >
                          + {t.charAt(0).toUpperCase() + t.slice(1)}
                        </button>
                      );
                    })}
                  </div>

                  {/* Vault tree */}
                  <VaultTree
                    tree={vaultTree}
                    activeItemId={activeItem?.id ?? ""}
                    expandedNodeIds={expandedNodeIds}
                    onArchiveItem={handleArchiveItem}
                    onDeleteItem={handleDeleteItem}
                    onCreateNode={handleCreateVaultNode}
                    onToggle={toggleNode}
                    onSelectItem={selectItem}
                  />
                </div>
              ) : (
                project && tauriState === "awake" ? (
                  <StoryPlanPanel
                    key={`${project.projectPath}:${dataReloadToken}`}
                    projectPath={project.projectPath}
                    vaultItems={vaultFlatItems}
                    showToast={showToast}
                    onOpenLinkedItem={(itemId) => { selectItem(itemId); setLeftTab("vault"); }}
                    getRestoreState={getRestoreState}
                    providers={coWriter.providers}
                    activeProvider={coWriter.activeProvider}
                    providerSettings={coWriter.activeProviderSettings}
                    providerModels={coWriter.providerModels}
                    onProviderChange={coWriter.onProviderSelection}
                    onRefreshModels={coWriter.onRefreshProviderModels}
                  />
                ) : (
                  <div className="storyplan-empty"><span>Open a project to use Story Plans.</span></div>
                )
              )}
            </div>
          ) : (
            <button
              className="collapsed-rail left"
              type="button"
              onClick={() => setLeftOpen(true)}
              aria-label={`Open ${leftTab === "vault" ? "Vault" : "Story Plan"} panel`}
              title={`Open ${leftTab === "vault" ? "Vault" : "Story Plan"} panel`}
            >
              {leftTab === "vault" ? <BookOpenText size={18} aria-hidden="true" /> : <ScrollText size={18} aria-hidden="true" />}
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          )}

          {/* Center: Canvas */}
          <div className="canvas-panel">
            <div className="canvas-toolbar">
              <div style={{ minWidth: 0 }}>
                <p className="eyebrow">The Canvas</p>
                <p className="path-label" style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {activeItem?.path ?? project?.name ?? "Grimoire"}
                </p>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                <span style={{ fontSize: 12, color: "var(--parchment-muted)" }}>{editorWordCount} words</span>
                <span className={`status-chip ${saveStateTone(saveState)}`} style={{ fontSize: 11 }}>
                  {saveState === "saving" ? <Loader2 size={10} style={{ display: "inline", animation: "spin 1s linear infinite" }} /> : null}
                  {saveStateLabel(saveState)}
                </span>
              </div>
            </div>

            {project && !activeItem ? (
              <div className="canvas-empty" role="status">
                <Feather size={22} aria-hidden="true" />
                <h2>This project has no items yet</h2>
                <p>
                  Use the + Item button in the Vault panel to create your first item.
                  Its text appears here, and Grimoire saves it as you type.
                </p>
              </div>
            ) : null}

            <label className="sr-only" htmlFor="canvas-title">Title</label>
            <input
              id="canvas-title" className="title-input" value={editorTitle}
              onChange={e => handleTitleChange(e.target.value)}
              placeholder="Untitled"
              disabled={editorLocked}
            />

            <label className="sr-only" htmlFor="canvas-editor">Editor</label>
            <textarea
              id="canvas-editor" className="editor-surface editor-textarea"
              value={editorContent}
              onChange={e => handleContentChange(e.target.value)}
              placeholder={
                !project
                  ? "Create or open a project to start writing."
                  : !activeItem
                    ? "Create an item in the Vault panel to start writing."
                    : "Start writing your story…"
              }
              style={{ flex: 1, minHeight: 300 }}
              disabled={editorLocked}
            />

            {saveError && (
              <p className="inline-error" style={{ marginTop: 8 }}>
                <AlertTriangle size={14} /> {saveError}
              </p>
            )}

            <div className="canvas-actions" style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border-subtle)", display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button
                className="button button-secondary"
                type="button"
                disabled={!canUseNative || !activeItem}
                aria-label={!canUseNative || !activeItem ? "Open a project with an active item to export Markdown" : activeItem?.title ? `Export "${activeItem.title}" to Markdown` : "Export active item to Markdown"}
                title={!canUseNative || !activeItem ? "Open a project with an active item to export Markdown" : activeItem?.title ? `Export "${activeItem.title}" to Markdown` : "Export active item to Markdown"}
                onClick={handleExportItem}
              >
                <FileText size={14} aria-hidden="true" /> Export Markdown
              </button>
              <button
                className="button button-secondary"
                type="button"
                disabled={!canUseNative}
                aria-label={!canUseNative ? "Open a project to export project JSON" : project?.name ? `Export project "${project.name}" as JSON` : "Export project JSON"}
                title={!canUseNative ? "Open a project to export project JSON" : project?.name ? `Export project "${project.name}" as JSON` : "Export project JSON"}
                onClick={async () => {
                  if (!project || tauriState !== "awake") return;
                  try { await exportProjectJson(project.projectPath); showToast("Project exported."); }
                  catch (err) { showToast(describeError(err)); }
                }}
              >
                <Archive size={14} aria-hidden="true" /> Export Project
              </button>
              <button
                className="button button-secondary"
                type="button"
                disabled={!canUseNative}
                aria-label={!canUseNative ? "Open a project to export manuscript Markdown" : project?.name ? `Export manuscript for "${project.name}" as Markdown` : "Export manuscript Markdown"}
                title={!canUseNative ? "Open a project to export manuscript Markdown" : project?.name ? `Export manuscript for "${project.name}" as Markdown` : "Export manuscript Markdown"}
                onClick={async () => {
                  if (!project || tauriState !== "awake") return;
                  try { await manuscriptExport(project.projectPath, project.name, "markdown"); showToast("Manuscript exported."); }
                  catch (err) { showToast(describeError(err)); }
                }}
              >
                <Download size={14} aria-hidden="true" /> Export Manuscript
              </button>
            </div>
          </div>

          {/* Right: Co-Writer panel — hidden in focus mode.
              The wrapper is required, not cosmetic: CoWriterPanel returns a
              fragment (PanelHeader + .panel-scroll), so without it those two
              become SEPARATE workspace grid items. The header lands under the
              Vault, the tool content under the Canvas, and no responsive rule
              can position or height-bound them together (Codex P1 on PR #28).
              Vault and Canvas already use this same wrapper pattern. */}
          {!focusMode && (
            <div className={`cowriter-panel panel${coWriter.rightCollapsed ? " is-collapsed" : ""}`}>
            <CoWriterPanel
              rightCollapsed={coWriter.rightCollapsed}
              activeProvider={coWriter.activeProvider}
              selectedModel={coWriter.selectedModel}
              providerLabels={providerLabels}
              providerModels={coWriter.providerModels}
              activeProviderSettings={coWriter.activeProviderSettings}
              activeProviderIsCloud={coWriter.activeProviderIsCloud}
              openToolSectionSet={coWriter.openToolSectionSet}
              engineState={coWriter.engineState}
              engineStatus={coWriter.engineStatus}
              engineError={coWriter.engineError}
              modelDraft={coWriter.modelDraft}
              modelOptions={coWriter.modelOptions}
              apiKeyDraft={coWriter.apiKeyDraft}
              baseUrlDraft={coWriter.baseUrlDraft}
              cowriterPrompt={coWriter.cowriterPrompt}
              cowriterState={coWriter.cowriterState}
              cowriterStatus={coWriter.cowriterStatus}
              cowriterAnswer={coWriter.cowriterAnswer}
              cowriterError={coWriter.cowriterError}
              retrievalResults={coWriter.retrievalResults}
              answerWardHits={coWriter.answerWardHits}
              answerClicheHits={coWriter.answerClicheHits}
              wards={coWriter.wards}
              wardInput={coWriter.wardInput}
              wardSeverity={coWriter.wardSeverity}
              wardState={coWriter.wardState}
              wardStatus={coWriter.wardStatus}
              searchResults={coWriter.searchResults}
              onToggleToolSection={coWriter.onToggleToolSection}
              onRefreshEngine={coWriter.onRefreshEngine}
              onProviderTest={coWriter.onProviderTest}
              onProviderSelection={coWriter.onProviderSelection}
              onModelDraftChange={(v) => coWriter.setModelDraft(v)}
              onApiKeyDraftChange={(v) => coWriter.setApiKeyDraft(v)}
              onBaseUrlDraftChange={(v) => coWriter.setBaseUrlDraft(v)}
              onApiKeySave={coWriter.onApiKeySave}
              onApiKeyDelete={coWriter.onApiKeyDelete}
              onEngineSettingsSave={coWriter.onEngineSettingsSave}
              onCowriterPromptChange={(v) => coWriter.setCowriterPrompt(v)}
              onRunCowriter={coWriter.onRunCowriter}
              onInsertAnswer={coWriter.onInsertAnswer}
              insertDisabled={editorLocked}
              onCopyAnswer={coWriter.onCopyAnswer}
              onDiscardAnswer={coWriter.onDiscardAnswer}
              onRewriteClean={coWriter.onRewriteClean}
              onWardInputChange={(v) => coWriter.setWardInput(v)}
              onWardSeverityChange={(v) => coWriter.setWardSeverity(v)}
              onWardAdd={coWriter.onWardAdd}
              onWardRemove={coWriter.onWardRemove}
              onSelectItem={coWriter.onSelectItem}
              onExpandRight={coWriter.onExpandRight}
              onCollapseRight={coWriter.onCollapseRight}
            />
            </div>
          )}
        </section>
      )}

      {/* Toast */}
      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
          <button className="icon-button" type="button" aria-label="Close notification" title="Close notification" onClick={() => setToast(null)} style={{ marginLeft: 8 }}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Settings */}
      {/* In-app prompt. window.prompt returns null on macOS, so create flows use this. */}
      {promptDialog}

      <SettingsPanel
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        theme={theme}
        onThemeChange={setTheme}
        projectName={project?.name ?? ""}
        projectPath={project?.projectPath ?? ""}
        onBeforeRestore={prepareForRestore}
        onProjectRestored={handleProjectRestored}
        onRestoreFailed={handleRestoreFailed}
        ollamaUrl={coWriter.baseUrlDraft ?? "http://127.0.0.1:11434"}
        onOllamaUrlChange={coWriter.setBaseUrlDraft}
        activeProvider={coWriter.activeProvider}
        onProviderChange={(p) => { coWriter.onProviderSelection(p); }}
        apiKey={coWriter.apiKeyDraft}
        onApiKeyChange={coWriter.setApiKeyDraft}
        onApiKeySave={() => void coWriter.onApiKeySave()}
        onApiKeyDelete={() => { coWriter.onApiKeyDelete(); }}
        hasApiKey={coWriter.activeProviderSettings?.apiKeyPresent ?? false}
      />

      {/* Consent gate: no writing goes to a cloud provider until the user accepts (issue #99). */}
      {coWriter.pendingCloudProvider ? (
        <CloudDisclosureDialog
          provider={coWriter.pendingCloudProvider}
          copy={coWriter.cloudDisclosureCopy}
          busy={coWriter.cloudConsentBusy}
          error={coWriter.cloudConsentError}
          onAccept={coWriter.onAcceptCloudDisclosure}
          onCancel={coWriter.onCancelCloudDisclosure}
        />
      ) : null}
    </main>
  );
}


