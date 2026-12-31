import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_UI_PREFS, UI_PREFS_KEY, loadUiPrefs, normaliseUiPrefs, saveUiPrefs,
} from "../app/prefs";

// Issue #138: the theme, the panels and the last project must survive a
// restart. The load path also has to survive a hand edit or an older record,
// because a damaged value must never stop the app from starting.

describe("ui preferences", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("returns the defaults when nothing is stored", () => {
    expect(loadUiPrefs()).toEqual(DEFAULT_UI_PREFS);
  });

  it("saves and loads every field", () => {
    saveUiPrefs({
      theme: "ivory",
      focusMode: true,
      leftOpen: false,
      leftTab: "plan",
      rightCollapsed: true,
      lastProjectPath: "/books/old_tale.grimoire",
      lastItemId: "item-7",
      lastProjectCreatedAt: "2026-01-02T03:04:05Z",
      projectLocation: "/books",
    });

    expect(loadUiPrefs()).toEqual({
      theme: "ivory",
      focusMode: true,
      leftOpen: false,
      leftTab: "plan",
      rightCollapsed: true,
      lastProjectPath: "/books/old_tale.grimoire",
      lastItemId: "item-7",
      lastProjectCreatedAt: "2026-01-02T03:04:05Z",
      projectLocation: "/books",
    });
  });

  it("keeps the keys a patch does not name", () => {
    // The shell effect and the last-session effect write different keys.
    saveUiPrefs({ theme: "ivory", lastProjectPath: "/books/a.grimoire" });
    saveUiPrefs({ leftTab: "plan" });
    saveUiPrefs({ lastItemId: "item-3" });

    expect(loadUiPrefs()).toMatchObject({
      theme: "ivory",
      leftTab: "plan",
      lastProjectPath: "/books/a.grimoire",
      lastItemId: "item-3",
    });
  });

  it("clears the last project without touching the other keys", () => {
    saveUiPrefs({
      theme: "ivory",
      lastProjectPath: "/books/a.grimoire",
      lastItemId: "item-3",
      lastProjectCreatedAt: "2026-01-02T03:04:05Z",
    });
    saveUiPrefs({ lastProjectPath: null, lastItemId: null, lastProjectCreatedAt: null });

    expect(loadUiPrefs()).toMatchObject({
      theme: "ivory",
      lastProjectPath: null,
      lastItemId: null,
      lastProjectCreatedAt: null,
    });
  });

  it("falls back to the defaults for a damaged record", () => {
    localStorage.setItem(UI_PREFS_KEY, "{not json");
    expect(loadUiPrefs()).toEqual(DEFAULT_UI_PREFS);

    localStorage.setItem(UI_PREFS_KEY, JSON.stringify({ theme: 12, leftOpen: "yes", lastProjectPath: 3 }));
    expect(loadUiPrefs()).toEqual(DEFAULT_UI_PREFS);
  });

  it("keeps the known values of a partial record", () => {
    localStorage.setItem(UI_PREFS_KEY, JSON.stringify({ theme: "ivory", focusMode: true }));

    expect(normaliseUiPrefs(JSON.parse(localStorage.getItem(UI_PREFS_KEY)!))).toEqual({
      ...DEFAULT_UI_PREFS,
      theme: "ivory",
      focusMode: true,
    });
  });
});
