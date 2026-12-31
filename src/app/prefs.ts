/**
 * Small shell preferences and the last session, kept in localStorage.
 *
 * Issue #138: every launch used to start at the project picker with the theme,
 * focus mode and panel state reset. This module is the only place that reads or
 * writes those values, so the load, the save and the junk-value fallback have
 * one home and one test.
 *
 * The data is small and local: no server, no project file, no secrets.
 */

export type Theme = "dark" | "ivory";
export type LeftTab = "vault" | "plan";

export type UiPrefs = {
  theme: Theme;
  focusMode: boolean;
  leftOpen: boolean;
  leftTab: LeftTab;
  /** The Co-Writer panel is collapsed, not hidden. */
  rightCollapsed: boolean;
  /** The project the writer used last, reopened on the next launch. */
  lastProjectPath: string | null;
  /** The item the Canvas showed in that project. */
  lastItemId: string | null;
  /**
   * The creation time of that project. The path can be reused by a different
   * project, so this value proves the folder still holds the same one.
   */
  lastProjectCreatedAt: string | null;
  /** The folder the writer chose for new projects. Null means the system Documents folder. */
  projectLocation: string | null;
};

export const UI_PREFS_KEY = "grimoire.ui.prefs";

export const DEFAULT_UI_PREFS: UiPrefs = {
  theme: "dark",
  focusMode: false,
  leftOpen: true,
  leftTab: "vault",
  rightCollapsed: false,
  lastProjectPath: null,
  lastItemId: null,
  lastProjectCreatedAt: null,
  projectLocation: null,
};

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** A stored path must be a non-empty string. Anything else means "none". */
function readPath(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

/**
 * Turns any stored value into usable preferences.
 * An older version, a hand edit or a damaged value gets the default for that
 * key, never a crash and never a wrong theme.
 */
export function normaliseUiPrefs(raw: unknown): UiPrefs {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    theme: source.theme === "ivory" ? "ivory" : "dark",
    focusMode: readBoolean(source.focusMode, DEFAULT_UI_PREFS.focusMode),
    leftOpen: readBoolean(source.leftOpen, DEFAULT_UI_PREFS.leftOpen),
    leftTab: source.leftTab === "plan" ? "plan" : "vault",
    rightCollapsed: readBoolean(source.rightCollapsed, DEFAULT_UI_PREFS.rightCollapsed),
    lastProjectPath: readPath(source.lastProjectPath),
    lastItemId: readPath(source.lastItemId),
    lastProjectCreatedAt: readPath(source.lastProjectCreatedAt),
    projectLocation: readPath(source.projectLocation),
  };
}

/** Reads the stored preferences. A missing or damaged record gives the defaults. */
export function loadUiPrefs(): UiPrefs {
  try {
    const raw = localStorage.getItem(UI_PREFS_KEY);
    if (!raw) return { ...DEFAULT_UI_PREFS };
    return normaliseUiPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_UI_PREFS };
  }
}

/**
 * Writes the given keys and keeps every other stored key.
 *
 * The shell effect and the last-session effect write different keys, so a merge
 * is required: a theme change must not erase the project to reopen, and a new
 * project must not reset the panels.
 */
export function saveUiPrefs(patch: Partial<UiPrefs>): UiPrefs {
  const next = normaliseUiPrefs({ ...loadUiPrefs(), ...patch });
  try {
    localStorage.setItem(UI_PREFS_KEY, JSON.stringify(next));
  } catch {
    // A full or blocked store must not break the app. The session still works;
    // it just does not survive a restart.
  }
  return next;
}
