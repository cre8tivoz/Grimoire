import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  BookOpenText, ChevronLeft, ChevronRight, Feather,
  Loader2, Moon, SunMedium, Plus, Archive, FileText,
  AlertTriangle, X, Search, Settings, Download, ScrollText, FolderOpen,
} from "lucide-react";
import {
  createProject, createDemoProject, openDemoProject, openProject,
  recordRecentProject, getRecentProjects, removeRecentProject, compactPath,
  describeError, type ProjectMetadata, type RecentProject,
} from "./project";
import {
  loadVaultTree, getVaultItem, updateVaultItem, importText,
  createVaultNode, archiveVaultItem, deleteVaultItem,
  searchChunks, exportItemMarkdown, exportProjectJson,
  exportVaultItemsJson, fallbackVaultTree, flattenVaultItems, manuscriptExport,
  type VaultItemNode, type VaultTreeResponse, type VaultItemDetail,
} from "./vault";
import { useCoWriter } from "../features/cowriter/useCoWriter";
import { CoWriterPanel } from "../features/cowriter/CoWriterPanel";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SettingsPanel } from "../features/settings/SettingsPanel";
import { VaultTree } from "../features/vault/VaultTree";
import { StoryPlanPanel } from "../features/storyplan/StoryPlanPanel";
import { providerLabels } from "./ai";
import { usePromptDialog } from "./PromptDialog";

// ── Types ──
type TauriState = "checking" | "awake" | "browser";
type SaveState = "idle" | "editing" | "saving" | "saved" | "failed" | "preview";
type AppView = "picker" | "workspace";
type LeftTab = "vault" | "plan";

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

const IMPORT_WORD_LIMIT = 10_000;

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

function prepareImportContent(content: string) {
  const wordCount = countWords(content);
  if (wordCount <= IMPORT_WORD_LIMIT) return { content, wordCount, originalWordCount: wordCount, truncated: false };
  let seenWords = 0, endIndex = content.length;
  for (const match of content.matchAll(/\S+/g)) {
    seenWords += 1;
    if (seenWords === IMPORT_WORD_LIMIT) { endIndex = (match.index ?? 0) + match[0].length; break; }
  }
  return { content: content.slice(0, endIndex), wordCount: IMPORT_WORD_LIMIT, originalWordCount: wordCount, truncated: true };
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
  const [expandedNodeIds, setExpandedNodeIds] = useState<Set<string>>(new Set());
  const [editorTitle, setEditorTitle] = useState("");
  const [editorContent, setEditorContent] = useState("");
  const [loadedItemId, setLoadedItemId] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const lastSavedRef = useRef({ itemId: "", title: "", content: "" });

  // Search
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<{ id: string; title: string; snippet: string }[]>([]);

  // Project picker state
  const [pickerName, setPickerName] = useState("");
  const [pickerParentDir, setPickerParentDir] = useState("");

  // UI prefs
  const [leftOpen, setLeftOpen] = useState(true);
  const [leftTab, setLeftTab] = useState<LeftTab>("vault");
  const [focusMode, setFocusMode] = useState(false);
  const [theme, setTheme] = useState<"dark" | "ivory">("dark");
  const [toast, setToast] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { ask: askText, dialog: promptDialog } = usePromptDialog();
  /** Current project path, read after an async prompt to catch a project switch. */
  const activeProjectPathRef = useRef("");
  useEffect(() => { activeProjectPathRef.current = project?.projectPath ?? ""; }, [project]);

  const vaultFlatItems = useMemo(() => flattenVaultItems(vaultTree), [vaultTree]);
  const activeItem = useMemo(
    () => vaultFlatItems.find((i) => i.id === activeItemId) ?? vaultFlatItems[0] ?? null,
    [activeItemId, vaultFlatItems],
  );
  const canUseNative = tauriState === "awake" && project !== null;
  const editorWordCount = useMemo(() => countWords(editorContent), [editorContent]);

  // Toast helper
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3000);
  }, []);

  // Refresh tree
  const refreshTree = useCallback(async (selectItemId?: string) => {
    if (!project) return;
    const tree = await loadVaultTree(project.projectPath);
    setVaultTree(tree);
    if (selectItemId) {
      setActiveItemId(selectItemId);
    } else if (!flattenVaultItems(tree).some((i) => i.id === activeItemId)) {
      const first = flattenVaultItems(tree)[0];
      if (first) setActiveItemId(first.id);
    }
  }, [project, activeItemId]);

  // Load project into workspace
  const loadProjectIntoWorkspace = useCallback(async (metadata: ProjectMetadata) => {
    setProject(metadata);
    setView("workspace");
    recordRecentProject(metadata);
    setRecentProjects(getRecentProjects());
    try {
      const tree = await loadVaultTree(metadata.projectPath);
      setVaultTree(tree);
      const first = flattenVaultItems(tree)[0];
      if (first) setActiveItemId(first.id);
    } catch { /* empty project */ }
  }, []);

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

  // Load active item
  useEffect(() => {
    if (!activeItem) return;
    const currentProject = project;
    let cancelled = false;
    async function load() {
      try {
        const item = currentProject && tauriState === "awake"
          ? await getVaultItem(currentProject.projectPath, activeItem.id)
          : fallbackDetail(activeItem);
        if (cancelled) return;
        setLoadedItemId(item.id);
        setEditorTitle(item.title ?? "");
        setEditorContent(item.content ?? "");
        setSaveState(currentProject && tauriState === "awake" ? "saved" : "preview");
        setSaveError(null);
        lastSavedRef.current = { itemId: item.id, title: item.title, content: item.content };
      } catch {
        if (cancelled) return;
        const fb = fallbackDetail(activeItem);
        setLoadedItemId(fb.id);
        setEditorTitle(fb.title ?? "");
        setEditorContent(fb.content ?? "");
        setSaveState("failed");
        setSaveError("Could not load item.");
      }
    }
    load();
    return () => { cancelled = true; };
  }, [activeItem, project, tauriState]);

  // Autosave
  useEffect(() => {
    if (!project || !activeItem || loadedItemId !== activeItem.id || saveState !== "editing") return;
    const lastSaved = lastSavedRef.current;
    if (lastSaved.itemId === activeItem.id && lastSaved.title === editorTitle && lastSaved.content === editorContent) {
      setSaveState("saved");
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        setSaveState("saving");
        const saved = await updateVaultItem(project.projectPath, activeItem.id, editorTitle, editorContent);
        if (cancelled) return;
        lastSavedRef.current = { itemId: saved.id, title: saved.title, content: saved.content };
        setSaveError(null);
        setSaveState("saved");
        await refreshTree(saved.id);
      } catch (err) {
        if (cancelled) return;
        setSaveError(describeError(err));
        setSaveState("failed");
      }
    }, 850);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [activeItem, editorContent, editorTitle, loadedItemId, project, refreshTree, saveState]);

  // Project handlers
  const handleCreateProject = useCallback(async (name: string, parentDir?: string) => {
    if (!name.trim()) return false;
    try {
      const metadata = await createProject(name.trim(), parentDir);
      await loadProjectIntoWorkspace(metadata);
      return true;
    } catch (error) {
      // A dead button with no message is the worst possible failure mode.
      console.error("[Grimoire] project_create failed:", error);
      showToast(describeError(error));
      return false;
    }
  }, [loadProjectIntoWorkspace, showToast]);

  const handleChooseProjectLocation = useCallback(async () => {
    try {
      const selected = await open({ directory: true, multiple: false, title: "Choose Project Location" });
      if (selected && typeof selected === "string") setPickerParentDir(selected);
    } catch (error) {
      console.error("[Grimoire] project location picker failed:", error);
      showToast(describeError(error));
    }
  }, [showToast]);

  const handleOpenProject = useCallback(async () => {
    try {
      const selected = await open({ directory: true, multiple: false, title: "Open Grimoire Project" });
      if (selected && typeof selected === "string") {
        const metadata = await openProject(selected);
        await loadProjectIntoWorkspace(metadata);
      }
    } catch (error) {
      console.error("[Grimoire] project_open failed:", error);
      showToast(describeError(error));
    }
  }, [loadProjectIntoWorkspace, showToast]);

  const handleLoadDemo = useCallback(async () => {
    try {
      const metadata = await createDemoProject();
      await loadProjectIntoWorkspace(metadata);
    } catch (error) {
      // A demo from an earlier run already exists: open it, do not report a collision.
      if (String(error).includes("already exists")) {
        try {
          const metadata = await openDemoProject();
          await loadProjectIntoWorkspace(metadata);
          return;
        } catch (openError) {
          console.error("[Grimoire] demo project open failed:", openError);
          showToast(describeError(openError));
          return;
        }
      }
      console.error("[Grimoire] demo project creation failed:", error);
      showToast(describeError(error));
    }
  }, [loadProjectIntoWorkspace, showToast]);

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
      if (nodeType === "item") setActiveItemId(response.id);
      showToast(`Created ${nodeType}: ${name}`);
    } catch (err) { showToast(describeError(err)); }
  }, [project, tauriState, showToast, askText]);

  // Archive item (for VaultTree)
  const handleArchiveItem = useCallback(async (itemId: string) => {
    if (!project || tauriState !== "awake") return;
    try {
      const tree = await archiveVaultItem(project.projectPath, itemId);
      setVaultTree(tree);
      if (activeItem?.id === itemId) {
        const items = flattenVaultItems(tree);
        setActiveItemId(items[0]?.id ?? "");
      }
      showToast("Item archived");
    } catch (err) { showToast(describeError(err)); }
  }, [project, tauriState, activeItem, showToast]);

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
      if (nodeType === "item") setActiveItemId(response.id);
      showToast(`Created ${nodeType}: ${name}`);
    } catch (err) { showToast(describeError(err)); }
  }, [project, tauriState, showToast, askText]);

  // Export item
  const handleExportItem = useCallback(async () => {
    if (!project || !activeItem || tauriState !== "awake") { showToast("Open a project with an active item first."); return; }
    try {
      const r = await exportItemMarkdown(project.projectPath, activeItem.id);
      showToast(`Exported to exports folder.`);
    } catch (err) { showToast(describeError(err)); }
  }, [project, activeItem, tauriState, showToast]);

  // Title/content changes
  const handleTitleChange = useCallback((v: string) => {
    setEditorTitle(v);
    if (canUseNative) { setSaveState("editing"); setSaveError(null); }
    else setSaveState("preview");
  }, [canUseNative]);

  const handleContentChange = useCallback((v: string) => {
    setEditorContent(v);
    if (canUseNative) { setSaveState("editing"); setSaveError(null); }
    else setSaveState("preview");
  }, [canUseNative]);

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
    setActiveItemId,
    (text) => setEditorContent(prev => prev + "\n\n" + text),
    showToast,
  );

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
        <section className="project-picker" role="dialog" aria-label="Open or create project">
          <div className="project-picker-inner">
            <div className="project-picker-header">
              <BookOpenText size={32} style={{ color: "var(--accent-bronze-bright)" }} />
              <h2>Welcome to Grimoire</h2>
              <p className="project-picker-subtitle">
                Local-first writing studio with Vault memory.
              </p>
            </div>

            {bootError && (
              <div className="project-picker-error" role="alert">
                <AlertTriangle size={15} aria-hidden="true" />
                <div>
                  <strong>The desktop backend is unreachable.</strong>
                  <span>{bootError}</span>
                  <span className="project-picker-error-hint">
                    Project actions are disabled until this is resolved.
                  </span>
                </div>
              </div>
            )}

            <div className="project-picker-actions">
              <div className="project-picker-create">
                <div className="project-picker-location">
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => void handleChooseProjectLocation()}
                  >
                    <FolderOpen size={15} aria-hidden="true" /> Choose location
                  </button>
                  <span
                    className="project-picker-location-path"
                    title={pickerParentDir || "Documents/Grimoire Projects"}
                  >
                    {pickerParentDir ? compactPath(pickerParentDir) : "Default: Documents/Grimoire Projects"}
                  </span>
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (pickerName.trim()) {
                      const created = await handleCreateProject(pickerName.trim(), pickerParentDir || undefined);
                      // Keep the name and location so a retry uses the same folder.
                      if (created) {
                        setPickerName("");
                        setPickerParentDir("");
                      }
                    }
                  }}
                >
                  <input
                    className="input"
                    type="text"
                    placeholder="Project name"
                    value={pickerName}
                    onChange={e => setPickerName(e.target.value)}
                  />
                  <button className="button button-primary" type="submit">
                    <Plus size={16} /> Create New Project
                  </button>
                </form>
              </div>

              <button className="button button-secondary" type="button" onClick={handleOpenProject}>
                <Archive size={16} /> Open Existing Project
              </button>
              <button className="button button-secondary" type="button" onClick={handleLoadDemo}>
                <FileText size={16} /> Load Demo
              </button>
            </div>

            {recentProjects.length > 0 && (
              <div className="project-picker-recent">
                <h3>Recent Projects</h3>
                <ul className="recent-list">
                  {recentProjects.map(rp => (
                    <li key={rp.path} className="recent-project-item">
                      <button className="recent-project-button" type="button" onClick={async () => {
                        try { await loadProjectIntoWorkspace(await openProject(rp.path)); }
                        catch (error) {
                          // Say WHY. A stale entry pointing at a moved or
                          // deleted folder is the common case, and "Could not
                          // open project." alone left the writer guessing.
                          console.error("[Grimoire] recent project open failed:", rp.path, error);
                          showToast(describeError(error));
                          removeRecentProject(rp.path);
                          setRecentProjects(getRecentProjects());
                        }
                      }}>
                        <FileText size={14} aria-hidden="true" />
                        <div>
                          <span className="recent-name">{rp.name}</span>
                          <span className="recent-path">{compactPath(rp.path)}</span>
                        </div>
                      </button>
                      <button
                        className="icon-button recent-remove-button"
                        type="button"
                        aria-label={`Remove "${rp.name}" from recent projects`}
                        title={`Remove "${rp.name}" from recent projects`}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeRecentProject(rp.path);
                          setRecentProjects(getRecentProjects());
                          showToast(`Removed "${rp.name}" from recent projects.`);
                        }}
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>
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
                  {/* Create buttons */}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 8 }}>
                    {(["wing", "hall", "room", "drawer", "item"] as const).map(t => {
                      const label = `Create root ${t}`;
                      return (
                        <button
                          key={t}
                          className="text-button"
                          type="button"
                          aria-label={label}
                          title={label}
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
                    onCreateNode={handleCreateVaultNode}
                    onToggle={toggleNode}
                    onSelectItem={setActiveItemId}
                  />
                </div>
              ) : (
                project && tauriState === "awake" ? (
                  <StoryPlanPanel
                    projectPath={project.projectPath}
                    vaultItems={vaultFlatItems}
                    showToast={showToast}
                    onOpenLinkedItem={(itemId) => { setActiveItemId(itemId); setLeftTab("vault"); }}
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

            <label className="sr-only" htmlFor="canvas-title">Title</label>
            <input
              id="canvas-title" className="title-input" value={editorTitle}
              onChange={e => handleTitleChange(e.target.value)}
              placeholder="Untitled"
            />

            <label className="sr-only" htmlFor="canvas-editor">Editor</label>
            <textarea
              id="canvas-editor" className="editor-surface editor-textarea"
              value={editorContent}
              onChange={e => handleContentChange(e.target.value)}
              placeholder={canUseNative ? "Start writing your story…" : "Create or open a project to start writing."}
              style={{ flex: 1, minHeight: 300 }}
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
              importTitle={coWriter.importTitle}
              importBody={coWriter.importBody}
              importState={coWriter.importState}
              importStatus={coWriter.importStatus}
              importProgress={coWriter.importProgress}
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
              wards={coWriter.wards}
              wardInput={coWriter.wardInput}
              wardSeverity={coWriter.wardSeverity}
              wardState={coWriter.wardState}
              wardStatus={coWriter.wardStatus}
              searchResults={coWriter.searchResults}
              onToggleToolSection={coWriter.onToggleToolSection}
              onImportTitleChange={(v) => coWriter.setImportTitle(v)}
              onImportBodyChange={(v) => coWriter.setImportBody(v)}
              onPasteImport={(e) => { e.preventDefault(); showToast("Use the Co-Writer Vault chat instead of paste import."); }}
              onFileImport={() => { showToast("Use the Co-Writer Vault chat to import files."); }}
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
        onProjectNameChange={() => {}}
        ollamaUrl={coWriter.baseUrlDraft ?? "http://127.0.0.1:11434"}
        onOllamaUrlChange={coWriter.setBaseUrlDraft}
        activeProvider={coWriter.activeProvider}
        onProviderChange={(p) => { coWriter.onProviderSelection(p); }}
        apiKey={coWriter.apiKeyDraft}
        onApiKeyChange={coWriter.setApiKeyDraft}
        onApiKeySave={() => { coWriter.onApiKeySave(new Event('submit') as any); }}
        onApiKeyDelete={() => { coWriter.onApiKeyDelete(); }}
        hasApiKey={coWriter.activeProviderSettings?.apiKeyPresent ?? false}
      />
    </main>
  );
}


