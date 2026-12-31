import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirm as confirmDialog, open } from "@tauri-apps/plugin-dialog";

const mockInvoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: any[]) => mockInvoke(...args) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), confirm: vi.fn() }));

// The close handler is captured so a test can fire a window close request.
const windowMock = vi.hoisted(() => ({
  unlisten: vi.fn(),
  handlers: [] as Array<(event: { preventDefault: () => void }) => Promise<void>>,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (handler: (event: { preventDefault: () => void }) => Promise<void>) => {
      windowMock.handlers.push(handler);
      return windowMock.unlisten;
    },
  }),
}));

import { App } from "../app/App";
import { loadUiPrefs, saveUiPrefs } from "../app/prefs";

/** A vault tree with one chapter left, for archive tests that keep an item. */
function treeWithOneItem(id: string, title: string) {
  return {
    itemCount: 1,
    wings: [
      {
        id: "wing-1",
        name: "Main Wing",
        halls: [
          {
            id: "hall-1",
            name: "Main Hall",
            rooms: [
              {
                id: "room-1",
                name: "Main Room",
                drawers: [
                  {
                    id: "drawer-1",
                    name: "Main Drawer",
                    items: [
                      {
                        id,
                        title,
                        itemType: "chapter",
                        wordCount: 80,
                        path: `Main Wing / Main Hall / Main Room / Main Drawer / ${title}`,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

describe("App Header and Panel Accessibility", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    windowMock.handlers.length = 0;
    // A saved session would reopen a project before a test clicks anything.
    localStorage.clear();
    mockInvoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === "app_ping") return Promise.resolve("pong");
      if (cmd === "project_create" || cmd === "project_demo_open") return Promise.resolve({
        name: "Grimoire Demo",
        appVersion: "0.4.0-beta.1",
        schemaVersion: 1,
        projectPath: "/test/demo.grimoire",
        databasePath: "/test/demo.grimoire/db.sqlite",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      if (cmd === "db_get_vault_tree") return Promise.resolve({
        wings: [
          {
            id: "wing-1",
            name: "Main Wing",
            halls: [
              {
                id: "hall-1",
                name: "Main Hall",
                rooms: [
                  {
                    id: "room-1",
                    name: "Main Room",
                    drawers: [
                      {
                        id: "drawer-1",
                        name: "Main Drawer",
                        items: [
                          {
                            id: "item-1",
                            title: "Chapter 1",
                            itemType: "chapter",
                            wordCount: 120,
                            path: "Main Wing / Main Hall / Main Room / Main Drawer / Chapter 1",
                          },
                          {
                            id: "item-2",
                            title: "Chapter 2",
                            itemType: "chapter",
                            wordCount: 80,
                            path: "Main Wing / Main Hall / Main Room / Main Drawer / Chapter 2",
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
        itemCount: 2,
      });
      if (cmd === "db_get_item") {
        const itemId = (args as { itemId?: string } | undefined)?.itemId;
        const second = itemId === "item-2";
        return Promise.resolve({
          id: itemId,
          title: second ? "Chapter 2" : "Chapter 1",
          itemType: "chapter",
          content: second ? "Second body" : "First body",
          plainText: second ? "Second body" : "First body",
          wordCount: 2,
          path: "Main Wing / Main Hall / Main Room / Main Drawer",
          updatedAt: new Date().toISOString(),
        });
      }
      if (cmd === "db_update_item") {
        const request = (args as { request: { itemId: string; title: string; content: string } }).request;
        return Promise.resolve({
          ...request,
          id: request.itemId,
          itemType: "chapter",
          plainText: request.content,
          wordCount: request.content.split(/\s+/).filter(Boolean).length,
          path: "Main Wing / Main Hall / Main Room / Main Drawer",
          updatedAt: new Date().toISOString(),
        });
      }
      if (cmd === "storyplan_list") return Promise.resolve({ plans: [] });
      if (cmd === "storyplan_candidate_list") return Promise.resolve([]);
      if (cmd === "db_create_vault_node") return Promise.resolve({
        id: "wing-2",
        nodeType: "wing",
        tree: { wings: [], itemCount: 0 },
      });
      if (cmd === "get_ai_engine_status") return Promise.resolve({ provider: "ollama", activeModel: "llama3" });
      if (cmd === "ai_get_provider_settings") return Promise.resolve({
        activeProvider: "ollama",
        providers: [{
          provider: "ollama",
          displayName: "Ollama",
          baseUrl: null,
          selectedModel: "llama3",
          apiKeyPresent: false,
          disclosureAcceptedAt: null,
          enabled: true,
        }],
        cloudDisclosureCopy: "",
      });
      if (cmd === "chat_with_vault") return Promise.resolve({
        provider: "ollama",
        model: "llama3",
        text: "New insight",
        citations: [],
        wardHits: [],
        requestId: null,
      });
      if (cmd === "list_banned_words") return Promise.resolve([]);
      return Promise.resolve([]);
    });
  });

  it("renders top bar buttons with accessible aria-labels and matching titles", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Settings button
    const settingsBtn = screen.getByLabelText("Settings");
    expect(settingsBtn).toHaveAttribute("title", "Settings");

    // Theme toggle button
    const themeBtn = screen.getByLabelText("Switch to light theme");
    expect(themeBtn).toHaveAttribute("title", "Switch to light theme");

    // Toggle theme to ivory
    await user.click(themeBtn);
    expect(screen.getByLabelText("Switch to dark theme")).toHaveAttribute("title", "Switch to dark theme");

    // Focus mode button
    const focusBtn = screen.getByRole("button", { name: "Focus" });
    expect(focusBtn).toHaveAttribute("title", "Enter Focus mode");

    await user.click(focusBtn);
    const exitFocusBtn = screen.getByRole("button", { name: "Exit Focus" });
    expect(exitFocusBtn).toHaveAttribute("title", "Exit Focus mode");
  });

  it("renders side panel collapse and expand buttons with context-aware labels based on active tab", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Click "Load Demo" to enter workspace
    const loadDemoBtn = screen.getByRole("button", { name: /Load Demo/i });
    await user.click(loadDemoBtn);

    // Default active tab is Vault
    const collapseVaultBtn = screen.getByLabelText("Collapse Vault panel");
    expect(collapseVaultBtn).toHaveAttribute("title", "Collapse Vault panel");

    // Switch left tab to Story Plan
    const planTab = screen.getByRole("tab", { name: /Plan/i });
    await user.click(planTab);

    const collapsePlanBtn = screen.getByLabelText("Collapse Story Plan panel");
    expect(collapsePlanBtn).toHaveAttribute("title", "Collapse Story Plan panel");

    // Collapse the left panel
    await user.click(collapsePlanBtn);

    // Verify expand rail button context-aware label
    const openPlanBtn = screen.getByLabelText("Open Story Plan panel");
    expect(openPlanBtn).toHaveAttribute("title", "Open Story Plan panel");

    // Expand panel again and switch back to Vault
    await user.click(openPlanBtn);
    const vaultTab = screen.getByRole("tab", { name: /Vault/i });
    await user.click(vaultTab);

    // Collapse again to verify Vault rail label
    const collapseVaultBtn2 = screen.getByLabelText("Collapse Vault panel");
    await user.click(collapseVaultBtn2);

    const openVaultBtn = screen.getByLabelText("Open Vault panel");
    expect(openVaultBtn).toHaveAttribute("title", "Open Vault panel");
  });

  it("renders Vault root create buttons and Canvas export buttons with accessible labels and disabled states", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Click "Load Demo" to enter workspace
    const loadDemoBtn = screen.getByRole("button", { name: /Load Demo/i });
    await user.click(loadDemoBtn);

    // Vault root creation buttons
    const createWingBtn = screen.getByLabelText("Create root wing");
    expect(createWingBtn).toHaveAttribute("title", "Create root wing");

    const createHallBtn = screen.getByLabelText("Create root hall");
    expect(createHallBtn).toHaveAttribute("title", "Create root hall");

    // Canvas export buttons with context-specific titles
    const exportMarkdownBtn = screen.getByLabelText('Export "Chapter 1" to Markdown');
    expect(exportMarkdownBtn).toHaveAttribute("title", 'Export "Chapter 1" to Markdown');
    expect(exportMarkdownBtn).not.toBeDisabled();

    const exportProjectBtn = screen.getByLabelText('Export project "Grimoire Demo" as JSON');
    expect(exportProjectBtn).toHaveAttribute("title", 'Export project "Grimoire Demo" as JSON');
    expect(exportProjectBtn).not.toBeDisabled();

    const exportManuscriptBtn = screen.getByLabelText('Export manuscript for "Grimoire Demo" as Markdown');
    expect(exportManuscriptBtn).toHaveAttribute("title", 'Export manuscript for "Grimoire Demo" as Markdown');
    expect(exportManuscriptBtn).not.toBeDisabled();
  });

  it("keeps root create buttons enabled when the full hierarchy exists (#196)", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));

    for (const t of ["wing", "hall", "room", "drawer", "item"] as const) {
      const btn = screen.getByLabelText(`Create root ${t}`);
      expect(btn).not.toBeDisabled();
      expect(btn).toHaveAttribute("title", `Create root ${t}`);
    }
  });

  it("disables root create buttons whose parent level does not exist yet (#196)", async () => {
    const user = userEvent.setup();
    // One wing only: halls become possible, deeper levels stay disabled.
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "db_get_vault_tree") {
        return { itemCount: 0, wings: [{ id: "wing-1", name: "Lone Wing", halls: [] }] };
      }
      return defaultImpl(cmd, args);
    });
    render(<App />);
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));

    const wing = screen.getByLabelText("Create root wing");
    expect(wing).not.toBeDisabled();

    const hall = screen.getByLabelText("Create root hall");
    expect(hall).not.toBeDisabled();

    expect(screen.getByLabelText("Create root room")).toBeDisabled();
    expect(screen.getByLabelText("Create root drawer")).toBeDisabled();
    expect(screen.getByLabelText("Create root item")).toBeDisabled();
  });

  it("disables every root create button except wing on an empty vault (#196)", async () => {
    const user = userEvent.setup();
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "db_get_vault_tree") return { wings: [], itemCount: 0 };
      return defaultImpl(cmd, args);
    });
    render(<App />);
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));

    const wing = screen.getByLabelText("Create root wing");
    expect(wing).not.toBeDisabled();
    expect(wing).toHaveAttribute("title", "Create root wing");

    const hall = screen.getByLabelText("Create root hall");
    expect(hall).toBeDisabled();
    expect(hall).toHaveAttribute("title", "Create a wing first — halls live inside one.");

    const room = screen.getByLabelText("Create root room");
    expect(room).toBeDisabled();
    expect(room).toHaveAttribute("title", "Create a hall first — rooms live inside one.");

    const drawer = screen.getByLabelText("Create root drawer");
    expect(drawer).toBeDisabled();
    expect(drawer).toHaveAttribute("title", "Create a room first — drawers live inside one.");

    const item = screen.getByLabelText("Create root item");
    expect(item).toBeDisabled();
    expect(item).toHaveAttribute("title", "Create a drawer first — items live inside one.");
  });

  it("renders accessible remove button for recent projects and removes project on click", async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      "grimoire.recent.projects",
      JSON.stringify([
        {
          name: "Old Tale",
          path: "/test/old_tale.grimoire",
          lastOpenedAt: new Date().toISOString(),
        },
      ]),
    );

    render(<App />);

    const removeBtn = screen.getByLabelText('Remove "Old Tale" from recent projects');
    expect(removeBtn).toHaveAttribute("title", 'Remove "Old Tale" from recent projects');

    await user.click(removeBtn);

    expect(screen.queryByText("Old Tale")).not.toBeInTheDocument();
    expect(screen.getByText('Removed "Old Tale" from recent projects.')).toBeInTheDocument();
    expect(localStorage.getItem("grimoire.recent.projects")).toBe("[]");
  });

  it("creates a Vault node through the in-app prompt dialog", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: /Load Demo/i }));
    await user.click(screen.getByRole("button", { name: "Create root wing" }));

    expect(await screen.findByRole("dialog", { name: "New wing" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Name"), "North Wing");
    await user.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      const call = mockInvoke.mock.calls.find(([cmd]) => cmd === "db_create_vault_node");
      expect(call?.[1]).toMatchObject({
        request: {
          projectPath: "/test/demo.grimoire",
          nodeType: "wing",
          name: "North Wing",
          itemType: "note",
        },
      });
    });
    expect(screen.queryByRole("dialog", { name: "New wing" })).not.toBeInTheDocument();
    expect(screen.getByText("Created wing: North Wing")).toBeInTheDocument();
  });

  it("creates a project in the chosen location", async () => {
    const user = userEvent.setup();
    vi.mocked(open).mockResolvedValue("/test/Projects");

    render(<App />);

    await user.type(screen.getByPlaceholderText("Project name"), "Second Book");
    await user.click(screen.getByRole("button", { name: /Choose location/i }));
    expect(await screen.findByText("/test/Projects")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Create New Project/i }));

    await waitFor(() => {
      const call = mockInvoke.mock.calls.find(([cmd]) => cmd === "project_create");
      expect(call?.[1]).toEqual({
        request: {
          name: "Second Book",
          parentDir: "/test/Projects",
        },
      });
    });
  });

  it("remembers the chosen location until the writer goes back to the default", async () => {
    const user = userEvent.setup();
    saveUiPrefs({ projectLocation: "/test/Projects" });
    render(<App />);

    expect(await screen.findByText("/test/Projects")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Use default" }));
    expect(screen.getByText("Default: Documents/Grimoire Projects")).toBeInTheDocument();
    expect(loadUiPrefs().projectLocation).toBeNull();

    // With no choice the app sends no folder, so the system one is used.
    await user.type(screen.getByPlaceholderText("Project name"), "Second Book");
    await user.click(screen.getByRole("button", { name: /Create New Project/i }));
    await waitFor(() => {
      const call = mockInvoke.mock.calls.find(([cmd]) => cmd === "project_create");
      expect(call?.[1]).toEqual({ request: { name: "Second Book", parentDir: null } });
    });
  });

  it("keeps the chosen location when project creation fails", async () => {
    const user = userEvent.setup();
    vi.mocked(open).mockResolvedValue("/test/Projects");
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === "project_create") return Promise.reject("Could not create project folder");
      return defaultImpl(cmd, args);
    });

    render(<App />);

    await user.type(screen.getByPlaceholderText("Project name"), "Second Book");
    await user.click(screen.getByRole("button", { name: /Choose location/i }));
    await user.click(screen.getByRole("button", { name: /Create New Project/i }));

    expect(await screen.findByText("Could not create project folder")).toBeInTheDocument();
    expect(screen.getByText("/test/Projects")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Project name")).toHaveValue("Second Book");
  });

  it("opens the demo with one command, without creating a project", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("project_demo_open");
    });
    expect(mockInvoke).not.toHaveBeenCalledWith("project_create", expect.anything());
    expect(await screen.findByRole("button", { name: "Create root wing" })).toBeInTheDocument();
  });

  it("keeps a Load Demo failure on the picker with a retry", async () => {
    const user = userEvent.setup();
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "project_demo_open") throw new Error("database is locked");
      return defaultImpl(cmd, args);
    });

    render(<App />);
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));

    // The toast can sit under the Dock. The reason stays on the picker.
    expect(await screen.findByText("Load Demo failed.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("database is locked");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    // The toast repeats the reason for the writer who misses the panel.
    expect(screen.getByText("Load Demo failed: database is locked")).toBeInTheDocument();
  });

  it("retries Load Demo from the picker panel", async () => {
    const user = userEvent.setup();
    const defaultImpl = mockInvoke.getMockImplementation()!;
    let attempts = 0;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "project_demo_open") {
        attempts += 1;
        if (attempts === 1) throw new Error("database is locked");
      }
      return defaultImpl(cmd, args);
    });

    render(<App />);
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));
    await user.click(await screen.findByRole("button", { name: "Try again" }));

    // The second attempt opens the demo and clears the panel.
    expect(await screen.findByRole("button", { name: "Create root wing" })).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("keeps the picker when the demo opens but its vault does not load", async () => {
    const user = userEvent.setup();
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "db_get_vault_tree") throw new Error("vault tree is unreadable");
      return defaultImpl(cmd, args);
    });

    render(<App />);
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));

    // An empty workspace with no message is the reported failure. The reason
    // and the retry must stay on the picker instead (#157).
    expect(await screen.findByRole("alert")).toHaveTextContent("vault tree is unreadable");
    expect(screen.getByRole("button", { name: /Load Demo/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create root wing" })).not.toBeInTheDocument();
  });

  async function openDemoWithTwoItems(user: ReturnType<typeof userEvent.setup>) {
    render(<App />);
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));
    for (const label of ["Main Wing", "Main Hall", "Main Room", "Main Drawer"]) {
      await user.click(await screen.findByLabelText(`Expand ${label}`));
    }
    const editor = await screen.findByLabelText("Editor");
    await waitFor(() => expect(editor).toHaveValue("First body"));
    return editor;
  }

  /** Holds every item write until release(), and reads back what it wrote. */
  function holdWrites(extra?: (cmd: string, args?: unknown) => unknown) {
    const defaultImpl = mockInvoke.getMockImplementation()!;
    const stored: Record<string, string> = { "item-1": "First body", "item-2": "Second body" };
    const updates: Array<{ itemId: string; content: string }> = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "db_update_item") {
        const request = (args as { request: { itemId: string; title: string; content: string } }).request;
        updates.push({ itemId: request.itemId, content: request.content });
        await gate;
        stored[request.itemId] = request.content;
        return {
          ...request,
          id: request.itemId,
          itemType: "chapter",
          plainText: request.content,
          wordCount: 2,
          path: "Main Wing / Main Hall / Main Room / Main Drawer",
          updatedAt: new Date().toISOString(),
        };
      }
      if (cmd === "db_get_item") {
        const itemId = (args as { itemId?: string }).itemId ?? "item-1";
        const base = (await defaultImpl(cmd, args)) as { content: string; plainText: string };
        const content = stored[itemId] ?? base.content;
        return { ...base, content, plainText: content };
      }
      const handled = extra?.(cmd, args);
      if (handled !== undefined) return handled;
      return defaultImpl(cmd, args);
    });
    return { release, updates };
  }

  it("loads the item again after its write, when the load was skipped", async () => {
    const user = userEvent.setup();
    const editor = await openDemoWithTwoItems(user);
    const writes = holdWrites();

    await user.clear(editor);
    await user.type(editor, "The last line");
    // The autosave pause ends and the write starts, but it does not finish.
    await waitFor(() => expect(writes.updates).toHaveLength(1), { timeout: 3000 });

    // Leave the item and come back while its write is still running.
    await user.click(screen.getByTitle("Chapter 2"));
    await user.click(screen.getByTitle("Chapter 1"));
    expect(screen.getByLabelText("Editor")).toHaveValue("Second body");

    await act(async () => { writes.release(); });

    // The write lands, so the skipped load runs and the Canvas shows the text
    // of the selected item again.
    await waitFor(
      () => expect(screen.getByLabelText("Editor")).toHaveValue("The last line"),
      { timeout: 3000 },
    );
  });

  it("keeps a Co-Writer insertion that arrives during a running save", async () => {
    const user = userEvent.setup();
    const editor = await openDemoWithTwoItems(user);
    const writes = holdWrites();

    await user.clear(editor);
    await user.type(editor, "First line");
    await waitFor(() => expect(writes.updates).toHaveLength(1), { timeout: 3000 });

    // Co-Writer adds text while the save for this item is still running.
    await user.type(screen.getByLabelText("Co-Writer question prompt"), "What next?");
    await user.click(screen.getByRole("button", { name: /Ask Co-Writer/i }));
    await user.click(await screen.findByLabelText("Insert answer into Canvas"));

    // The switch flushes the insertion, after the running write.
    await user.click(screen.getByTitle("Chapter 2"));
    await act(async () => { writes.release(); });

    await waitFor(
      () => expect(writes.updates.at(-1)).toMatchObject({ itemId: "item-1", content: "First line\n\nNew insight" }),
      { timeout: 3000 },
    );
  });

  /** Answers the cloud provider commands the consent gate calls. */
  function mockCloudProvider({ active = false }: { active?: boolean } = {}) {
    const defaultImpl = mockInvoke.getMockImplementation()!;
    let accepted = false;
    const providers = () => [{
      provider: "openAi",
      displayName: "OpenAI",
      baseUrl: null,
      selectedModel: "gpt-5-mini",
      apiKeyPresent: true,
      disclosureAcceptedAt: accepted ? "2026-12-13T00:00:00Z" : null,
      enabled: true,
    }];
    const disclosureCopy = "Cloud model disclosure\n\nGrimoire will send your prompt and Vault excerpts to the selected provider.";
    mockInvoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === "ai_get_provider_settings") {
        return Promise.resolve({
          activeProvider: active ? "openAi" : "ollama",
          providers: providers(),
          cloudDisclosureCopy: disclosureCopy,
        });
      }
      if (cmd === "ai_select_provider") {
        return Promise.resolve({ activeProvider: "openAi", providers: providers(), cloudDisclosureCopy: disclosureCopy });
      }
      if (cmd === "ai_accept_cloud_disclosure") {
        accepted = true;
        return Promise.resolve({ activeProvider: "openAi", providers: providers(), cloudDisclosureCopy: disclosureCopy });
      }
      return defaultImpl(cmd, args);
    });
  }

  it("keeps the cloud provider unselected and records no consent when the user cancels", async () => {
    const user = userEvent.setup();
    mockCloudProvider();
    render(<App />);
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));
    await user.click(await screen.findByRole("button", { name: "Expand Engine section" }));

    await user.click(screen.getByRole("radio", { name: "OpenAI BYOK cloud" }));

    // The disclosure appears with the provider's name, and the old provider stays.
    const dialog = await screen.findByRole("dialog", { name: "Send to OpenAI?" });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Ollama Local" })).toHaveAttribute("aria-checked", "true");

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog", { name: "Send to OpenAI?" })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "OpenAI BYOK cloud" })).toHaveAttribute("aria-checked", "false");
    expect(mockInvoke).not.toHaveBeenCalledWith("ai_accept_cloud_disclosure", expect.anything());
    expect(mockInvoke).not.toHaveBeenCalledWith("ai_select_provider", expect.anything());
  });

  it("selects the cloud provider and records consent only when the user accepts", async () => {
    const user = userEvent.setup();
    mockCloudProvider();
    render(<App />);
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));
    await user.click(await screen.findByRole("button", { name: "Expand Engine section" }));
    await user.click(screen.getByRole("radio", { name: "OpenAI BYOK cloud" }));

    expect(await screen.findByRole("dialog", { name: "Send to OpenAI?" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send to OpenAI" }));

    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("ai_accept_cloud_disclosure", {
      request: { projectPath: "/test/demo.grimoire", provider: "openAi" },
    }));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("ai_select_provider", {
      request: { projectPath: "/test/demo.grimoire", provider: "openAi" },
    }));
    expect(screen.queryByRole("dialog", { name: "Send to OpenAI?" })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "OpenAI BYOK cloud" })).toHaveAttribute("aria-checked", "true"),
    );
  });

  it("asks for consent before it sends a Co-Writer question to a cloud provider", async () => {
    const user = userEvent.setup();
    mockCloudProvider({ active: true });
    render(<App />);
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));

    await user.type(await screen.findByLabelText("Co-Writer question prompt"), "What next?");
    await user.click(screen.getByRole("button", { name: /Ask Co-Writer/i }));

    // The question waits: no text leaves the machine before the user accepts.
    expect(await screen.findByRole("dialog", { name: "Send to OpenAI?" })).toBeInTheDocument();
    expect(mockInvoke).not.toHaveBeenCalledWith("chat_with_vault", expect.anything());
    expect(mockInvoke).not.toHaveBeenCalledWith("ai_accept_cloud_disclosure", expect.anything());

    await user.click(screen.getByRole("button", { name: "Send to OpenAI" }));

    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("ai_accept_cloud_disclosure", {
      request: { projectPath: "/test/demo.grimoire", provider: "openAi" },
    }));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("chat_with_vault", expect.anything()));
  });

  it("writes the last edit before switching to another item", async () => {
    const user = userEvent.setup();
    const editor = await openDemoWithTwoItems(user);

    await user.clear(editor);
    await user.type(editor, "The last line");
    // Switch well inside the 850 ms autosave pause.
    await user.click(screen.getByTitle("Chapter 2"));

    await waitFor(() => {
      const call = mockInvoke.mock.calls.find(([cmd]) => cmd === "db_update_item");
      expect(call?.[1]).toMatchObject({ request: { itemId: "item-1", content: "The last line" } });
    });
    expect(await screen.findByLabelText("Editor")).toHaveValue("Second body");
  });

  it("writes a reverted value after the write it was queued behind", async () => {
    const user = userEvent.setup();
    const editor = await openDemoWithTwoItems(user);
    const writes = holdWrites();

    // Item 2's write holds the chain, so item 1's write can only queue.
    await user.click(screen.getByTitle("Chapter 2"));
    await waitFor(() => expect(editor).toHaveValue("Second body"));
    await user.clear(editor);
    await user.type(editor, "Second edit");
    await waitFor(() => expect(writes.updates).toHaveLength(1), { timeout: 3000 });

    // Edit item 1 and claim its write with a click on its own row.
    await user.click(screen.getByTitle("Chapter 1"));
    await waitFor(() => expect(editor).toHaveValue("First body"));
    await user.clear(editor);
    await user.type(editor, "One more sentence");
    await user.click(screen.getByTitle("Chapter 1"));

    // The writer takes the edit back before the queued write reaches the disk.
    await user.clear(editor);
    await user.type(editor, "First body");

    // Leave the item. The queued write still lands, so the revert must follow it.
    await user.click(screen.getByTitle("Chapter 2"));
    await act(async () => { writes.release(); });
    await waitFor(() => expect(writes.updates).toHaveLength(3), { timeout: 3000 });
    expect(writes.updates).toEqual([
      { itemId: "item-2", content: "Second edit" },
      { itemId: "item-1", content: "One more sentence" },
      { itemId: "item-1", content: "First body" },
    ]);

    // The stored copy is the reverted text, not the queued one.
    await user.click(screen.getByTitle("Chapter 1"));
    await waitFor(() => expect(editor).toHaveValue("First body"), { timeout: 3000 });
  });

  it("keeps the editor locked until each archive ends", async () => {
    const user = userEvent.setup();
    const editor = await openDemoWithTwoItems(user);
    let releaseArchives: () => void = () => {};
    const gate = new Promise<void>((resolve) => { releaseArchives = resolve; });
    const archived: string[] = [];
    holdWrites((cmd, args) => {
      if (cmd !== "db_archive_item") return undefined;
      archived.push((args as { request: { itemId: string } }).request.itemId);
      return gate.then(() => ({ wings: [], itemCount: 0 }));
    });

    await user.click(screen.getByLabelText("Archive Chapter 1"));
    await waitFor(() => expect(screen.getByLabelText("Editor")).toBeDisabled());

    // A second archive must not unlock the first item's editor.
    await user.click(screen.getByLabelText("Archive Chapter 2"));
    expect(screen.getByLabelText("Editor")).toBeDisabled();

    await act(async () => { releaseArchives(); });
    await waitFor(() => expect(archived).toEqual(["item-1", "item-2"]));
    // Both items are archived, so the project is empty. The editor stays off
    // and the canvas says how to add an item: text typed with no item open has
    // nowhere to go and used to be dropped without a word.
    await waitFor(() =>
      expect(screen.getByText("This project has no items yet")).toBeInTheDocument(),
    );
    expect(screen.getByLabelText("Editor")).toBeDisabled();
  });

  it("unlocks the editor after an archive that leaves another item", async () => {
    const user = userEvent.setup();
    await openDemoWithTwoItems(user);
    const remainingTree = treeWithOneItem("item-2", "Chapter 2");
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "db_archive_item") return remainingTree;
      return defaultImpl(cmd, args);
    });

    await user.click(screen.getByLabelText("Archive Chapter 1"));
    // The archive ends with an item still in the project, so the editor comes
    // back and shows that item.
    await waitFor(() => expect(screen.getByLabelText("Editor")).toBeEnabled());
    expect(await screen.findByDisplayValue("Chapter 2")).toBeInTheDocument();
  });

  it("deletes an item after confirmation and moves the editor to the next one", async () => {
    const user = userEvent.setup();
    vi.mocked(confirmDialog).mockResolvedValue(true);
    const remainingTree = treeWithOneItem("item-2", "Chapter 2");
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "db_delete_item") return remainingTree;
      return defaultImpl(cmd, args);
    });

    await openDemoWithTwoItems(user);
    await user.click(screen.getByLabelText("Delete Chapter 1"));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("db_delete_item", {
        request: { projectPath: "/test/demo.grimoire", itemId: "item-1" },
      });
    });
    expect(confirmDialog).toHaveBeenCalledWith(
      expect.stringContaining("Chapter 1"),
      expect.objectContaining({ kind: "warning" }),
    );
    expect(await screen.findByText("Item deleted")).toBeInTheDocument();
    expect(screen.queryByLabelText("Delete Chapter 1")).not.toBeInTheDocument();
    expect(await screen.findByDisplayValue("Chapter 2")).toBeInTheDocument();
  });

  it("does not delete when the confirmation is cancelled", async () => {
    const user = userEvent.setup();
    vi.mocked(confirmDialog).mockResolvedValue(false);
    await openDemoWithTwoItems(user);

    await user.click(screen.getByLabelText("Delete Chapter 1"));

    expect(confirmDialog).toHaveBeenCalledWith(
      expect.stringContaining("Chapter 1"),
      expect.objectContaining({ kind: "warning" }),
    );
    expect(mockInvoke).not.toHaveBeenCalledWith("db_delete_item", expect.anything());
    expect(screen.getByLabelText("Delete Chapter 1")).toBeInTheDocument();
  });

  it("clears the editor when the last item is deleted", async () => {
    const user = userEvent.setup();
    vi.mocked(confirmDialog).mockResolvedValue(true);
    const oneItemTree = treeWithOneItem("item-1", "Chapter 1");
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "db_get_vault_tree") return oneItemTree;
      if (cmd === "db_delete_item") return { wings: [], itemCount: 0 };
      return defaultImpl(cmd, args);
    });

    render(<App />);
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));
    for (const label of ["Main Wing", "Main Hall", "Main Room", "Main Drawer"]) {
      await user.click(await screen.findByLabelText(`Expand ${label}`));
    }
    expect(await screen.findByDisplayValue("Chapter 1")).toBeInTheDocument();

    await user.click(screen.getByLabelText("Delete Chapter 1"));

    // No stale text from the deleted row stays in the disabled editor.
    expect(await screen.findByText("This project has no items yet")).toBeInTheDocument();
    expect(screen.getByLabelText("Editor")).toBeDisabled();
    expect(screen.getByLabelText("Editor")).toHaveValue("");
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("");
  });

  it("does not delete an item when a backup restore replaced its database", async () => {
    const user = userEvent.setup();
    let confirmDelete: (value: boolean) => void = () => {};
    vi.mocked(confirmDialog).mockReturnValue(
      new Promise<boolean>((resolve) => { confirmDelete = resolve; }),
    );
    const backups = [{
      fileName: "grimoire-1700000000-manual.sqlite",
      createdAt: "1700000000",
      sizeBytes: 2048,
      kind: "manual",
    }];
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "project_backups_list") return backups;
      return defaultImpl(cmd, args);
    });

    await openDemoWithTwoItems(user);
    await user.click(screen.getByLabelText("Delete Chapter 1"));
    expect(confirmDialog).toHaveBeenCalled();

    // The writer starts a restore while the delete dialog waits for an answer.
    await user.click(screen.getByLabelText("Settings"));
    await user.click(await screen.findByRole("button", { name: /Restore backup from/ }));
    const warning = await screen.findByText(/Restoring replaces the current project data/);
    const confirmingRow = warning.closest("li");
    expect(confirmingRow).not.toBeNull();
    await user.click(
      within(confirmingRow as HTMLElement).getByRole("button", { name: /Restore backup from/ }),
    );
    expect(await screen.findByText("Project restored from backup.")).toBeInTheDocument();

    // The answer arrives after the restore. It must not delete from the
    // restored database.
    await act(async () => { confirmDelete(true); });
    expect(await screen.findByText("A backup restore changed the database. The item was not deleted.")).toBeInTheDocument();
    expect(mockInvoke).not.toHaveBeenCalledWith("db_delete_item", expect.anything());
    expect(screen.getByLabelText("Delete Chapter 1")).toBeInTheDocument();
  });

  it("does not delete while a backup restore is still running", async () => {
    const user = userEvent.setup();
    vi.mocked(confirmDialog).mockResolvedValue(true);
    let releaseRestore: () => void = () => {};
    const restoreGate = new Promise<void>((resolve) => { releaseRestore = resolve; });
    const backups = [{
      fileName: "grimoire-1700000000-manual.sqlite",
      createdAt: "1700000000",
      sizeBytes: 2048,
      kind: "manual",
    }];
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "project_backups_list") return backups;
      if (cmd === "project_backup_restore") {
        await restoreGate;
        return { restoredFrom: backups[0].fileName, safetyBackup: null };
      }
      return defaultImpl(cmd, args);
    });

    await openDemoWithTwoItems(user);
    await user.click(screen.getByLabelText("Settings"));
    await user.click(await screen.findByRole("button", { name: /Restore backup from/ }));
    const warning = await screen.findByText(/Restoring replaces the current project data/);
    const confirmingRow = warning.closest("li");
    expect(confirmingRow).not.toBeNull();
    await user.click(
      within(confirmingRow as HTMLElement).getByRole("button", { name: /Restore backup from/ }),
    );
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("project_backup_restore", expect.anything()),
    );

    // The writer closes Settings and clicks delete while the restore runs.
    await user.click(screen.getByLabelText("Close settings"));
    await user.click(screen.getByLabelText("Delete Chapter 1"));

    expect(await screen.findByText("A backup restore changed the database. The item was not deleted.")).toBeInTheDocument();
    expect(mockInvoke).not.toHaveBeenCalledWith("db_delete_item", expect.anything());
    expect(confirmDialog).not.toHaveBeenCalled();

    await act(async () => { releaseRestore(); });
    expect(await screen.findByText("Project restored from backup.")).toBeInTheDocument();
  });

  it("refuses an overlapping restore and keeps the delete guard until the first ends", async () => {
    const user = userEvent.setup();
    vi.mocked(confirmDialog).mockResolvedValue(true);
    let releaseRestore: () => void = () => {};
    const restoreGate = new Promise<void>((resolve) => { releaseRestore = resolve; });
    let restoreCalls = 0;
    const backups = [{
      fileName: "grimoire-1700000000-manual.sqlite",
      createdAt: "1700000000",
      sizeBytes: 2048,
      kind: "manual",
    }];
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "project_backups_list") return backups;
      if (cmd === "project_backup_restore") {
        restoreCalls += 1;
        await restoreGate;
        return { restoredFrom: backups[0].fileName, safetyBackup: null };
      }
      if (cmd === "db_delete_item") return treeWithOneItem("item-2", "Chapter 2");
      return defaultImpl(cmd, args);
    });

    await openDemoWithTwoItems(user);
    await user.click(screen.getByLabelText("Settings"));
    await user.click(await screen.findByRole("button", { name: /Restore backup from/ }));
    const firstWarning = await screen.findByText(/Restoring replaces the current project data/);
    const firstRow = firstWarning.closest("li");
    expect(firstRow).not.toBeNull();
    await user.click(
      within(firstRow as HTMLElement).getByRole("button", { name: /Restore backup from/ }),
    );
    await waitFor(() => expect(restoreCalls).toBe(1));

    // Reopen Settings while the first restore is still running.
    await user.click(screen.getByLabelText("Close settings"));
    await user.click(screen.getByLabelText("Settings"));
    await user.click(await screen.findByRole("button", { name: /Restore backup from/ }));
    const secondWarning = await screen.findByText(/Restoring replaces the current project data/);
    const secondRow = secondWarning.closest("li");
    expect(secondRow).not.toBeNull();
    await user.click(
      within(secondRow as HTMLElement).getByRole("button", { name: /Restore backup from/ }),
    );

    // The second attempt is refused before it can touch the database.
    expect(await screen.findByText("A backup restore is already running. Wait for it to finish.")).toBeInTheDocument();
    expect(restoreCalls).toBe(1);

    // The delete guard stays closed for the first restore.
    await user.click(screen.getByLabelText("Close settings"));
    await user.click(screen.getByLabelText("Delete Chapter 1"));
    expect(await screen.findByText("A backup restore changed the database. The item was not deleted.")).toBeInTheDocument();
    expect(mockInvoke).not.toHaveBeenCalledWith("db_delete_item", expect.anything());
    expect(confirmDialog).not.toHaveBeenCalled();

    // When the first restore ends, the guard opens again.
    await act(async () => { releaseRestore(); });
    expect(await screen.findByText("Project restored from backup.")).toBeInTheDocument();
    await user.click(screen.getByLabelText("Delete Chapter 1"));
    expect(await screen.findByText("Item deleted")).toBeInTheDocument();
  });

  it("reloads the Vault when a failed restore drops an in-flight delete result", async () => {
    const user = userEvent.setup();
    vi.mocked(confirmDialog).mockResolvedValue(true);
    let releaseDelete: () => void = () => {};
    const deleteGate = new Promise<void>((resolve) => { releaseDelete = resolve; });
    let failRestore: () => void = () => {};
    const restoreGate = new Promise<void>((resolve) => { failRestore = resolve; });
    let deleted = false;
    const backups = [{
      fileName: "grimoire-1700000000-manual.sqlite",
      createdAt: "1700000000",
      sizeBytes: 2048,
      kind: "manual",
    }];
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "project_backups_list") return backups;
      if (cmd === "project_backup_restore") {
        await restoreGate;
        throw new Error("The backup is damaged.");
      }
      if (cmd === "db_delete_item") {
        await deleteGate;
        deleted = true;
        return treeWithOneItem("item-2", "Chapter 2");
      }
      if (cmd === "db_get_vault_tree" && deleted) {
        return treeWithOneItem("item-2", "Chapter 2");
      }
      return defaultImpl(cmd, args);
    });

    await openDemoWithTwoItems(user);
    await user.click(screen.getByLabelText("Delete Chapter 1"));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("db_delete_item", expect.anything()),
    );

    // Start a restore while the delete is still running, then let it fail.
    await user.click(screen.getByLabelText("Settings"));
    await user.click(await screen.findByRole("button", { name: /Restore backup from/ }));
    const warning = await screen.findByText(/Restoring replaces the current project data/);
    const confirmingRow = warning.closest("li");
    expect(confirmingRow).not.toBeNull();
    await user.click(
      within(confirmingRow as HTMLElement).getByRole("button", { name: /Restore backup from/ }),
    );
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("project_backup_restore", expect.anything()),
    );

    // The delete finishes during the restore. Its old tree is dropped; the
    // restore failure must reload the tree so the deleted item does not stay.
    await act(async () => { releaseDelete(); });
    expect(await screen.findByText("A backup restore interrupted the delete. The Vault will refresh.")).toBeInTheDocument();

    await act(async () => { failRestore(); });
    expect(await screen.findByText("The backup is damaged.")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByLabelText("Delete Chapter 1")).not.toBeInTheDocument(),
    );
    expect(screen.getByLabelText("Delete Chapter 2")).toBeInTheDocument();
  });

  it("reloads the editor after a failed restore that installed the backup", async () => {
    const user = userEvent.setup();
    let restored = false;
    const backups = [{
      fileName: "grimoire-1700000000-manual.sqlite",
      createdAt: "1700000000",
      sizeBytes: 2048,
      kind: "manual",
    }];
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "project_backups_list") return backups;
      if (cmd === "project_backup_restore") {
        restored = true;
        throw new Error("The backup was restored, but the project could not be prepared.");
      }
      if (cmd === "db_get_item" && restored) {
        const base = (await defaultImpl(cmd, args)) as Record<string, unknown>;
        return { ...base, content: "Restored body", plainText: "Restored body" };
      }
      return defaultImpl(cmd, args);
    });

    await openDemoWithTwoItems(user);
    await user.click(screen.getByLabelText("Settings"));
    await user.click(await screen.findByRole("button", { name: /Restore backup from/ }));
    const warning = await screen.findByText(/Restoring replaces the current project data/);
    const confirmingRow = warning.closest("li");
    expect(confirmingRow).not.toBeNull();
    await user.click(
      within(confirmingRow as HTMLElement).getByRole("button", { name: /Restore backup from/ }),
    );

    expect(await screen.findByText("The backup was restored, but the project could not be prepared.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Editor")).toHaveValue("Restored body"));
  });

  it("does not treat fallback text as an edit when a failed restore detail read fails", async () => {
    const user = userEvent.setup();
    let restoreFailed = false;
    const backups = [{
      fileName: "grimoire-1700000000-manual.sqlite",
      createdAt: "1700000000",
      sizeBytes: 2048,
      kind: "manual",
    }];
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "project_backups_list") return backups;
      if (cmd === "project_backup_restore") {
        restoreFailed = true;
        throw new Error("The backup is damaged.");
      }
      if (cmd === "db_get_item" && restoreFailed) {
        const itemId = (args as { itemId?: string } | undefined)?.itemId;
        if (itemId === "item-1") throw new Error("vault item is unreadable");
      }
      return defaultImpl(cmd, args);
    });

    await openDemoWithTwoItems(user);
    await user.click(screen.getByLabelText("Settings"));
    await user.click(await screen.findByRole("button", { name: /Restore backup from/ }));
    const warning = await screen.findByText(/Restoring replaces the current project data/);
    const confirmingRow = warning.closest("li");
    expect(confirmingRow).not.toBeNull();
    await user.click(
      within(confirmingRow as HTMLElement).getByRole("button", { name: /Restore backup from/ }),
    );

    expect(await screen.findByText("The backup is damaged.")).toBeInTheDocument();
    // The forced reread of item-1 failed, so the editor shows the tree fallback.
    expect(await screen.findByText("Could not load item.")).toBeInTheDocument();
    expect(mockInvoke).not.toHaveBeenCalledWith("db_update_item", expect.anything());

    // Leaving the item flushes autosave. The fallback text must not be written.
    await user.click(screen.getByLabelText("Close settings"));
    await user.click(screen.getByTitle("Chapter 2"));
    await waitFor(() => expect(screen.getByLabelText("Editor")).toHaveValue("Second body"));
    expect(mockInvoke).not.toHaveBeenCalledWith("db_update_item", expect.anything());
  });

  it("does not archive an item whose queued write fails", async () => {
    const user = userEvent.setup();
    const editor = await openDemoWithTwoItems(user);

    let releaseWrites: () => void = () => {};
    const gate = new Promise<void>((resolve) => { releaseWrites = resolve; });
    const updates: Array<{ itemId: string; content: string }> = [];
    const archived: string[] = [];
    let failItemOne = true;
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "db_update_item") {
        const request = (args as { request: { itemId: string; title: string; content: string } }).request;
        updates.push({ itemId: request.itemId, content: request.content });
        await gate;
        if (request.itemId === "item-1" && failItemOne) {
          failItemOne = false;
          throw "Could not write the item";
        }
        return {
          ...request,
          id: request.itemId,
          itemType: "chapter",
          plainText: request.content,
          wordCount: 2,
          path: "Main Wing / Main Hall / Main Room / Main Drawer",
          updatedAt: new Date().toISOString(),
        };
      }
      if (cmd === "db_archive_item") {
        archived.push((args as { request: { itemId: string } }).request.itemId);
        return { wings: [], itemCount: 1 };
      }
      return defaultImpl(cmd, args);
    });

    // Item 2's write holds the chain, so item 1's write can only queue.
    await user.click(screen.getByTitle("Chapter 2"));
    await waitFor(() => expect(editor).toHaveValue("Second body"));
    await user.clear(editor);
    await user.type(editor, "Second edit");
    await waitFor(() => expect(updates).toHaveLength(1), { timeout: 3000 });

    // Claim item 1's write behind the held one.
    await user.click(screen.getByTitle("Chapter 1"));
    await waitFor(() => expect(editor).toHaveValue("First body"));
    await user.clear(editor);
    await user.type(editor, "First edit");
    await user.click(screen.getByTitle("Chapter 1"));

    // The archive flushes, and that queued write fails after the snapshot.
    await user.click(screen.getByLabelText("Archive Chapter 1"));
    await waitFor(() => expect(screen.getByLabelText("Editor")).toBeDisabled());
    await act(async () => { releaseWrites(); });

    // The row is still live, so no archive may run and the edit is kept.
    expect(await screen.findByText("The item was not archived. Its last edit is not saved yet.")).toBeInTheDocument();
    expect(archived).toEqual([]);
    await waitFor(() => expect(screen.getByLabelText("Editor")).toBeEnabled());

    // The next flush writes the kept edit to the live item. Count first: the
    // failed attempt already recorded its own request.
    const attempts = updates.length;
    await user.click(screen.getByTitle("Chapter 2"));
    await waitFor(() => expect(updates.length).toBeGreaterThan(attempts));
    expect(updates.at(-1)).toEqual({ itemId: "item-1", content: "First edit" });
    expect(archived).toEqual([]);
  });

  it("keeps the Co-Writer answer when the active item is archiving", async () => {
    const user = userEvent.setup();
    await openDemoWithTwoItems(user);

    // An answer is ready in the Co-Writer panel.
    await user.type(screen.getByLabelText("Co-Writer question prompt"), "What next?");
    await user.click(screen.getByRole("button", { name: /Ask Co-Writer/i }));
    await screen.findByText("New insight");

    let releaseArchive: () => void = () => {};
    const gate = new Promise<void>((resolve) => { releaseArchive = resolve; });
    holdWrites((cmd) => {
      if (cmd !== "db_archive_item") return undefined;
      // Chapter 2 stays, so the answer can be inserted after the archive.
      return gate.then(() => treeWithOneItem("item-2", "Chapter 2"));
    });

    await user.click(screen.getByLabelText("Archive Chapter 1"));
    await waitFor(() => expect(screen.getByLabelText("Editor")).toBeDisabled());

    // The Canvas takes no insertion, and the answer stays for the writer.
    const insert = () => screen.getByRole("button", { name: /insert/i });
    expect(insert()).toBeDisabled();
    expect(screen.getByText("New insight")).toBeInTheDocument();

    await act(async () => { releaseArchive(); });
    await waitFor(() => expect(insert()).toBeEnabled());
    expect(insert()).toHaveAccessibleName("Insert answer into Canvas");
    expect(screen.getByText("New insight")).toBeInTheDocument();
  });

  it("closes the window when there is nothing to save", async () => {
    render(<App />);
    await waitFor(() => expect(windowMock.handlers.length).toBeGreaterThan(0));

    const preventDefault = vi.fn();
    await windowMock.handlers.at(-1)!({ preventDefault });

    // Without preventDefault the Tauri wrapper calls window.destroy(), which the
    // page has no permission for (#120). The window then never closes.
    expect(preventDefault).toHaveBeenCalled();
    expect(mockInvoke).toHaveBeenCalledWith("app_exit");
  });

  it("writes the last edit before the window closes", async () => {
    const user = userEvent.setup();
    const editor = await openDemoWithTwoItems(user);

    await user.clear(editor);
    await user.type(editor, "One more sentence");

    await waitFor(() => expect(windowMock.handlers.length).toBeGreaterThan(0));
    const preventDefault = vi.fn();
    await act(async () => {
      await windowMock.handlers.at(-1)!({ preventDefault });
    });

    expect(preventDefault).toHaveBeenCalled();
    const call = mockInvoke.mock.calls.find(([cmd]) => cmd === "db_update_item");
    expect(call?.[1]).toMatchObject({ request: { itemId: "item-1", content: "One more sentence" } });
    // The close goes through a Rust command, not a webview window destroy.
    expect(mockInvoke).toHaveBeenCalledWith("app_exit");
  });

  it("reopens the last project, its item and the shell state on launch", async () => {
    localStorage.setItem("grimoire.ui.prefs", JSON.stringify({
      theme: "ivory",
      focusMode: false,
      leftOpen: true,
      leftTab: "plan",
      rightCollapsed: false,
      lastProjectPath: "/test/demo.grimoire",
      lastItemId: "item-2",
    }));
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === "project_open") return Promise.resolve({
        name: "Grimoire Demo",
        appVersion: "0.4.0-beta.1",
        schemaVersion: 1,
        projectPath: "/test/demo.grimoire",
        databasePath: "/test/demo.grimoire/db.sqlite",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      return defaultImpl(cmd, args);
    });

    render(<App />);

    // No picker: the project and the item left off at are back in the Canvas.
    // Wait for the vault tree first: the editor is on screen a render before it.
    await waitFor(() =>
      expect(screen.getByLabelText("Editor")).toHaveValue("Second body"),
      { timeout: 3000 },
    );
    expect(screen.queryByRole("button", { name: /Load Demo/i })).not.toBeInTheDocument();
    expect(mockInvoke).toHaveBeenCalledWith("project_open", {
      projectPath: "/test/demo.grimoire",
      expectedCreatedAt: null,
    });
    // The theme and the left tab come back with it.
    expect(document.querySelector(".app-shell")).toHaveClass("theme-ivory");
    expect(screen.getByRole("tab", { name: /Plan/i })).toHaveAttribute("aria-selected", "true");
  });

  it("shows the picker with a reason when the last project folder is gone", async () => {
    localStorage.setItem("grimoire.ui.prefs", JSON.stringify({
      theme: "dark",
      lastProjectPath: "/test/gone.grimoire",
      lastItemId: "item-1",
    }));
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === "project_open") {
        return Promise.reject("The project folder does not exist: /test/gone.grimoire");
      }
      return defaultImpl(cmd, args);
    });

    render(<App />);

    // Startup is not blocked: the picker is on screen with the reason.
    expect(await screen.findByText("Your last project did not open.")).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("does not exist");
    expect(screen.getByRole("button", { name: /Load Demo/i })).toBeInTheDocument();
    // The path is dropped, so the next launch starts at the picker with no warning.
    await waitFor(() => expect(JSON.parse(localStorage.getItem("grimoire.ui.prefs")!)).toMatchObject({
      lastProjectPath: null,
      lastItemId: null,
    }));
  });

  it("asks the backend to prove the last folder still holds the same project", async () => {
    localStorage.setItem("grimoire.ui.prefs", JSON.stringify({
      theme: "dark",
      lastProjectPath: "/test/reused.grimoire",
      lastItemId: "item-1",
      lastProjectCreatedAt: "2026-01-01T00:00:00Z",
    }));
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation((cmd: string, args?: unknown) => {
      // The backend refuses before it migrates or creates a database.
      if (cmd === "project_open") {
        return Promise.reject("The folder holds a different project now.");
      }
      return defaultImpl(cmd, args);
    });

    render(<App />);

    // The path is the same, the project is not. Nothing of it is shown or saved.
    expect(await screen.findByText("Your last project did not open.")).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("holds a different project");
    expect(screen.queryByRole("button", { name: "Create root wing" })).not.toBeInTheDocument();
    expect(mockInvoke).toHaveBeenCalledWith("project_open", {
      projectPath: "/test/reused.grimoire",
      expectedCreatedAt: "2026-01-01T00:00:00Z",
    });
  });

  it("does not let a slow launch restore replace a project the writer opened", async () => {
    const user = userEvent.setup();
    localStorage.setItem("grimoire.ui.prefs", JSON.stringify({
      theme: "dark",
      lastProjectPath: "/test/old_tale.grimoire",
      lastItemId: "item-2",
    }));
    const defaultImpl = mockInvoke.getMockImplementation()!;
    let releaseTree: () => void = () => {};
    const gate = new Promise<void>((resolve) => { releaseTree = resolve; });
    let held = false;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "project_open") return {
        name: "Old Tale",
        appVersion: "0.4.0-beta.1",
        schemaVersion: 1,
        projectPath: "/test/old_tale.grimoire",
        databasePath: "/test/old_tale.grimoire/db.sqlite",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      };
      if (cmd === "db_get_vault_tree" && !held) {
        held = true;
        await gate;
      }
      return defaultImpl(cmd, args);
    });

    render(<App />);
    // The launch restore waits on its tree read.
    await waitFor(() => expect(held).toBe(true));

    // The writer opens the demo in the meantime.
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));
    expect(await screen.findByRole("button", { name: "Create root wing" })).toBeInTheDocument();
    expect(screen.getByText("Grimoire Demo")).toBeInTheDocument();

    // The old read finishes late. It must not take the screen back.
    await act(async () => { releaseTree(); });
    await waitFor(() => expect(screen.getByText("Grimoire Demo")).toBeInTheDocument());
    expect(screen.queryByText("Old Tale")).not.toBeInTheDocument();
  });

  it("does not publish a restore whose metadata arrives after a newer open", async () => {
    const user = userEvent.setup();
    localStorage.setItem("grimoire.ui.prefs", JSON.stringify({
      theme: "dark",
      lastProjectPath: "/test/old_tale.grimoire",
      lastItemId: "item-2",
    }));
    const defaultImpl = mockInvoke.getMockImplementation()!;
    let releaseOpen: () => void = () => {};
    const gate = new Promise<void>((resolve) => { releaseOpen = resolve; });
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "project_open") {
        await gate;
        return {
          name: "Old Tale",
          appVersion: "0.4.0-beta.1",
          schemaVersion: 1,
          projectPath: "/test/old_tale.grimoire",
          databasePath: "/test/old_tale.grimoire/db.sqlite",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        };
      }
      return defaultImpl(cmd, args);
    });

    render(<App />);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("project_open", expect.anything()));

    // The writer picks the demo while the restore still waits for metadata.
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));
    expect(await screen.findByRole("button", { name: "Create root wing" })).toBeInTheDocument();
    expect(screen.getByText("Grimoire Demo")).toBeInTheDocument();

    // The restore's metadata arrives late. It must not take the screen back.
    await act(async () => { releaseOpen(); });
    await waitFor(() => expect(screen.getByText("Grimoire Demo")).toBeInTheDocument());
    expect(screen.queryByText("Old Tale")).not.toBeInTheDocument();
  });

  it("saves the project, the item and the panel state for the next launch", async () => {
    const user = userEvent.setup();
    await openDemoWithTwoItems(user);
    await user.click(screen.getByTitle("Chapter 2"));
    await waitFor(() => expect(screen.getByLabelText("Editor")).toHaveValue("Second body"));

    await user.click(screen.getByLabelText("Collapse Co-Writer"));
    await user.click(screen.getByLabelText("Switch to light theme"));
    await user.click(screen.getByLabelText("Collapse Vault panel"));

    // The save half of #138: a regression here would leave the reopen tests
    // green while the app forgot everything on quit.
    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem("grimoire.ui.prefs") ?? "{}");
      expect(stored).toMatchObject({
        theme: "ivory",
        focusMode: false,
        leftOpen: false,
        leftTab: "vault",
        rightCollapsed: true,
        lastProjectPath: "/test/demo.grimoire",
        lastItemId: "item-2",
        lastProjectCreatedAt: expect.any(String),
      });
    });
  });

  it("stands down when the writer clicks before the backend wakes", async () => {
    const user = userEvent.setup();
    localStorage.setItem("grimoire.ui.prefs", JSON.stringify({
      theme: "dark",
      lastProjectPath: "/test/old_tale.grimoire",
      lastItemId: "item-2",
    }));
    const defaultImpl = mockInvoke.getMockImplementation()!;
    let releasePing: () => void = () => {};
    const pingGate = new Promise<void>((resolve) => { releasePing = resolve; });
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "app_ping") {
        await pingGate;
        return "Grimoire desktop scaffold awake";
      }
      if (cmd === "project_open") return {
        name: "Old Tale",
        appVersion: "0.4.0-beta.1",
        schemaVersion: 1,
        projectPath: "/test/old_tale.grimoire",
        databasePath: "/test/old_tale.grimoire/db.sqlite",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      };
      return defaultImpl(cmd, args);
    });

    render(<App />);
    // The backend is still waking, so the picker can take a click.
    await user.click(screen.getByRole("button", { name: /Load Demo/i }));
    expect(await screen.findByRole("button", { name: "Create root wing" })).toBeInTheDocument();

    // The backend wakes late. The stored project must not replace the click.
    await act(async () => { releasePing(); });
    await waitFor(() => expect(screen.getByText("Grimoire Demo")).toBeInTheDocument());
    expect(screen.queryByText("Old Tale")).not.toBeInTheDocument();
  });

  it("opens the project even when the recent list cannot be written", async () => {
    const user = userEvent.setup();
    const original = Storage.prototype.setItem.bind(localStorage);
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key: string, value: string) => {
      if (key === "grimoire.recent.projects") throw new Error("QuotaExceededError");
      return original(key, value);
    });
    try {
      render(<App />);
      await user.click(screen.getByRole("button", { name: /Load Demo/i }));

      // The recent list is bookkeeping. Its failure must not keep the picker.
      expect(await screen.findByRole("button", { name: "Create root wing" })).toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps the window open when the last edit fails to save", async () => {
    const user = userEvent.setup();
    const editor = await openDemoWithTwoItems(user);
    const defaultImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation((cmd: string, args?: unknown) =>
      cmd === "db_update_item"
        ? Promise.reject("Could not write the item")
        : defaultImpl(cmd, args),
    );

    await user.clear(editor);
    await user.type(editor, "Text that cannot be saved");

    await waitFor(() => expect(windowMock.handlers.length).toBeGreaterThan(0));
    await act(async () => {
      await windowMock.handlers.at(-1)!({ preventDefault: vi.fn() });
    });

    expect(mockInvoke).not.toHaveBeenCalledWith("app_exit");
    expect(screen.getByText(/Could not write the item/)).toBeInTheDocument();
    expect(screen.getByLabelText("Editor")).toHaveValue("Text that cannot be saved");
  });
});
