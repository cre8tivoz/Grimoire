import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirm as confirmDialog } from "@tauri-apps/plugin-dialog";
import { StoryPlanPanel } from "../features/storyplan/StoryPlanPanel";
import * as storyplanApp from "../app/storyplan";

vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn() }));

// Mock storyplan bridge functions
vi.mock("../app/storyplan", async () => {
  const actual = await vi.importActual("../app/storyplan");
  return {
    ...actual,
    listStoryPlans: vi.fn(),
    getStoryPlan: vi.fn(),
    listStoryCandidates: vi.fn().mockResolvedValue([]),
    createStoryPlan: vi.fn(),
    createStoryBeat: vi.fn(),
    updateStoryPlan: vi.fn(),
    deleteStoryScene: vi.fn(),
  };
});

// Mock lucide-react to avoid SVG rendering issues in jsdom
vi.mock("lucide-react", () => ({
  ArrowDown: (props: any) => <span data-testid="arrow-down" {...props} />,
  ArrowUp: (props: any) => <span data-testid="arrow-up" {...props} />,
  ChevronDown: (props: any) => <span data-testid="chevron-down" {...props} />,
  ChevronRight: (props: any) => <span data-testid="chevron-right" {...props} />,
  Film: (props: any) => <span data-testid="film" {...props} />,
  Pencil: (props: any) => <span data-testid="pencil" {...props} />,
  Link2: (props: any) => <span data-testid="link2" {...props} />,
  Plus: (props: any) => <span data-testid="plus" {...props} />,
  ScrollText: (props: any) => <span data-testid="scroll-text" {...props} />,
  Shield: (props: any) => <span data-testid="shield" {...props} />,
  ShieldCheck: (props: any) => <span data-testid="shield-check" {...props} />,
  ShieldAlert: (props: any) => <span data-testid="shield-alert" {...props} />,
  ShieldOff: (props: any) => <span data-testid="shield-off" {...props} />,
  Trash2: (props: any) => <span data-testid="trash2" {...props} />,
  X: (props: any) => <span data-testid="x" {...props} />,
  RefreshCw: (props: any) => <span data-testid="refresh-cw" {...props} />,
  Loader2: (props: any) => <span data-testid="loader2" {...props} />,
  Send: (props: any) => <span data-testid="send" {...props} />,
  History: (props: any) => <span data-testid="history" {...props} />,
  Copy: (props: any) => <span data-testid="copy" {...props} />,
  Check: (props: any) => <span data-testid="check" {...props} />,
}));

const noop = () => {};

describe("StoryPlanPanel accessibility", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(storyplanApp.listStoryCandidates).mockResolvedValue([]);
  });

  it("renders scene and beat action buttons with context-aware aria-labels and titles", async () => {
    const user = userEvent.setup();

    const mockPlanDetail: storyplanApp.StoryPlanDetail = {
      id: "plan_1",
      projectName: "Test Project",
      logline: "Test logline",
      synopsis: "Test synopsis",
      status: "draft",
      createdAt: "",
      updatedAt: "",
      scenes: [
        {
          id: "scene_1",
          planId: "plan_1",
          title: "The Meeting",
          setting: "Cafe",
          summary: "Two characters talk",
          sortOrder: 0,
          createdAt: "",
          updatedAt: "",
          linkedItemId: "item_1",
          beats: [
            {
              id: "beat_1",
              sceneId: "scene_1",
              content: "Alice orders coffee.",
              beatType: "action",
              locked: false,
              characters: ["Alice"],
              sortOrder: 0,
              createdAt: "",
              updatedAt: "",
            },
          ],
        },
      ],
    };

    vi.mocked(storyplanApp.listStoryPlans).mockResolvedValue({
      plans: [{ id: "plan_1", projectName: "Test Project", logline: "Test logline", synopsis: "Test synopsis", status: "draft", createdAt: "", updatedAt: "" }],
    });
    vi.mocked(storyplanApp.getStoryPlan).mockResolvedValue(mockPlanDetail);

    render(
      <StoryPlanPanel
        projectPath="/test/project.grimoire"
        vaultItems={[]}
        showToast={noop}
        onOpenLinkedItem={noop}
        providers={["ollama"]}
        activeProvider="ollama"
        providerSettings={null}
        providerModels={null}
        onProviderChange={noop}
        onRefreshModels={noop}
      />
    );

    // Wait for plan detail to load
    const sceneTitle = await screen.findByText("The Meeting");
    expect(sceneTitle).toBeInTheDocument();

    // Verify scene action buttons have context-aware aria-labels and matching titles
    const editSceneBtn = screen.getByLabelText('Edit scene "The Meeting"');
    expect(editSceneBtn).toHaveAttribute("title", 'Edit scene "The Meeting"');

    const deleteSceneBtn = screen.getByLabelText('Delete scene "The Meeting"');
    expect(deleteSceneBtn).toHaveAttribute("title", 'Delete scene "The Meeting"');

    const moveSceneUpBtn = screen.getByLabelText('Move scene "The Meeting" up');
    expect(moveSceneUpBtn).toHaveAttribute("title", 'Move scene "The Meeting" up');

    const moveSceneDownBtn = screen.getByLabelText('Move scene "The Meeting" down');
    expect(moveSceneDownBtn).toHaveAttribute("title", 'Move scene "The Meeting" down');

    const linkedVaultItemBtn = screen.getByLabelText('Open linked Vault item for "The Meeting"');
    expect(linkedVaultItemBtn).toHaveAttribute("title", 'Open linked Vault item for "The Meeting"');

    // Expand scene to reveal beats
    await user.click(sceneTitle);

    // Verify beat action buttons have context-aware aria-labels and matching titles
    const editBeatBtn = screen.getByLabelText("Edit beat 1");
    expect(editBeatBtn).toHaveAttribute("title", "Edit beat 1");

    const deleteBeatBtn = screen.getByLabelText("Delete beat 1");
    expect(deleteBeatBtn).toHaveAttribute("title", "Delete beat 1");

    const moveBeatUpBtn = screen.getByLabelText("Move beat 1 up");
    expect(moveBeatUpBtn).toHaveAttribute("title", "Move beat 1 up");

    const moveBeatDownBtn = screen.getByLabelText("Move beat 1 down");
    expect(moveBeatDownBtn).toHaveAttribute("title", "Move beat 1 down");

    const pinBeatBtn = screen.getByLabelText("Pin beat 1 — pinned beats will not drift");
    expect(pinBeatBtn).toHaveAttribute("title", "Pin beat 1 — pinned beats will not drift");

    const newBeatBtn = screen.getByLabelText('New beat in "The Meeting"');
    expect(newBeatBtn).toHaveAttribute("title", 'New beat in "The Meeting"');

    const newSceneBtn = screen.getByLabelText('New scene in "Test Project"');
    expect(newSceneBtn).toHaveAttribute("title", 'New scene in "Test Project"');
  });

  it("renders RegeneratePanel controls with explicit label associations and accessible aria traits", async () => {
    const mockPlanDetail: storyplanApp.StoryPlanDetail = {
      id: "plan_1",
      projectName: "Test Project",
      logline: "Test logline",
      synopsis: "Test synopsis",
      status: "draft",
      createdAt: "",
      updatedAt: "",
      scenes: [],
    };

    vi.mocked(storyplanApp.listStoryPlans).mockResolvedValue({
      plans: [{ id: "plan_1", projectName: "Test Project", logline: "Test logline", synopsis: "Test synopsis", status: "draft", createdAt: "", updatedAt: "" }],
    });
    vi.mocked(storyplanApp.getStoryPlan).mockResolvedValue(mockPlanDetail);

    render(
      <StoryPlanPanel
        projectPath="/test/project.grimoire"
        vaultItems={[]}
        showToast={noop}
        onOpenLinkedItem={noop}
        providers={["ollama"]}
        activeProvider="ollama"
        providerSettings={null}
        providerModels={{ provider: "ollama", reachable: true, message: "", selectedModel: "llama3", models: [{ name: "llama3", modifiedAt: "", size: 0 }] }}
        onProviderChange={noop}
        onRefreshModels={noop}
      />
    );

    const scanWardsCheckbox = await screen.findByRole("checkbox", { name: "Scan wards" });
    expect(scanWardsCheckbox).toBeInTheDocument();
    expect(scanWardsCheckbox).toHaveAttribute("id", "regen-scan-wards-plan-plan_1");

    const generateBtn = screen.getByRole("button", { name: "Generate variants for plan" });
    expect(generateBtn).toBeInTheDocument();
    expect(generateBtn).toHaveAttribute("title", "Generate variants for plan");
    expect(generateBtn).toHaveAttribute("aria-busy", "false");
  });

  it("creates a plan through the in-app prompt dialog", async () => {
    const user = userEvent.setup();

    vi.mocked(storyplanApp.listStoryPlans).mockResolvedValue({ plans: [] });
    vi.mocked(storyplanApp.getStoryPlan).mockResolvedValue({
      id: "plan_new",
      projectName: "Act One",
      logline: null,
      synopsis: null,
      status: "draft",
      createdAt: "",
      updatedAt: "",
      scenes: [],
    });
    vi.mocked(storyplanApp.createStoryPlan).mockResolvedValue({
      id: "plan_new",
      projectName: "Act One",
      logline: null,
      synopsis: null,
      status: "draft",
      createdAt: "",
      updatedAt: "",
      scenes: [],
    });

    render(
      <StoryPlanPanel
        projectPath="/test/project.grimoire"
        vaultItems={[]}
        showToast={noop}
        onOpenLinkedItem={noop}
        providers={["ollama"]}
        activeProvider="ollama"
        providerSettings={null}
        providerModels={null}
        onProviderChange={noop}
        onRefreshModels={noop}
      />
    );

    await user.click(await screen.findByRole("button", { name: "New story plan" }));
    expect(screen.getByRole("dialog", { name: "New story plan" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Name"), "Act One");
    await user.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(storyplanApp.createStoryPlan).toHaveBeenCalledWith("/test/project.grimoire", "Act One");
    });
    expect(screen.queryByRole("dialog", { name: "New story plan" })).not.toBeInTheDocument();
  });

  it("keeps an unsaved plan draft when a beat is added", async () => {
    const user = userEvent.setup();
    const plan: storyplanApp.StoryPlanDetail = {
      id: "plan_1",
      projectName: "Test Project",
      logline: "Test logline",
      synopsis: "Test synopsis",
      status: "draft",
      createdAt: "",
      updatedAt: "",
      scenes: [{
        id: "scene_1",
        planId: "plan_1",
        title: "The Meeting",
        setting: "Cafe",
        summary: "Two characters talk",
        sortOrder: 0,
        createdAt: "",
        updatedAt: "",
        linkedItemId: null,
        beats: [],
      }],
    };

    vi.mocked(storyplanApp.listStoryPlans).mockResolvedValue({ plans: [plan] });
    vi.mocked(storyplanApp.getStoryPlan).mockResolvedValue(plan);
    vi.mocked(storyplanApp.createStoryBeat).mockResolvedValue({
      ...plan,
      scenes: [{
        ...plan.scenes[0],
        beats: [{
          id: "beat_new",
          sceneId: "scene_1",
          content: "Alice enters.",
          beatType: "action",
          locked: false,
          characters: null,
          sortOrder: 0,
          createdAt: "",
          updatedAt: "",
        }],
      }],
    });

    render(
      <StoryPlanPanel
        projectPath="/test/project.grimoire"
        vaultItems={[]}
        showToast={noop}
        onOpenLinkedItem={noop}
        providers={["ollama"]}
        activeProvider="ollama"
        providerSettings={null}
        providerModels={null}
        onProviderChange={noop}
        onRefreshModels={noop}
      />
    );

    // Open the plan form and type a name that is not saved yet.
    await user.click(await screen.findByRole("button", { name: /^Test Project/ }));
    const nameInput = screen.getByLabelText("Name");
    await user.clear(nameInput);
    await user.type(nameInput, "Unsaved title");

    // Add a beat; the refreshed detail must not reset the plan draft.
    await user.click(screen.getByText("The Meeting"));
    await user.click(screen.getByRole("button", { name: 'New beat in "The Meeting"' }));
    await user.type(screen.getByLabelText("What happens?"), "Alice enters.");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(storyplanApp.createStoryBeat).toHaveBeenCalled());
    expect(await screen.findByText("Alice enters.")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Unsaved title");
  });

  it("adopts a refreshed synopsis when the writer restored their edit", async () => {
    const user = userEvent.setup();
    const plan: storyplanApp.StoryPlanDetail = {
      id: "plan_1",
      projectName: "Test Project",
      logline: "Test logline",
      synopsis: "Original synopsis",
      status: "draft",
      createdAt: "",
      updatedAt: "",
      scenes: [{
        id: "scene_1",
        planId: "plan_1",
        title: "The Meeting",
        setting: "Cafe",
        summary: "Two characters talk",
        sortOrder: 0,
        createdAt: "",
        updatedAt: "",
        linkedItemId: null,
        beats: [],
      }],
    };

    vi.mocked(storyplanApp.listStoryPlans).mockResolvedValue({ plans: [plan] });
    vi.mocked(storyplanApp.getStoryPlan).mockResolvedValue(plan);
    vi.mocked(storyplanApp.createStoryBeat).mockResolvedValue({
      ...plan,
      synopsis: "Accepted synopsis",
      scenes: [{
        ...plan.scenes[0],
        beats: [{
          id: "beat_new",
          sceneId: "scene_1",
          content: "Alice enters.",
          beatType: "action",
          locked: false,
          characters: null,
          sortOrder: 0,
          createdAt: "",
          updatedAt: "",
        }],
      }],
    });

    render(
      <StoryPlanPanel
        projectPath="/test/project.grimoire"
        vaultItems={[]}
        showToast={noop}
        onOpenLinkedItem={noop}
        providers={["ollama"]}
        activeProvider="ollama"
        providerSettings={null}
        providerModels={null}
        onProviderChange={noop}
        onRefreshModels={noop}
      />
    );

    await user.click(await screen.findByRole("button", { name: /^Test Project/ }));
    const synopsisInput = screen.getByLabelText("Synopsis");
    await user.click(synopsisInput);
    await user.type(synopsisInput, " edited");
    await user.clear(synopsisInput);
    await user.type(synopsisInput, "Original synopsis");

    await user.click(screen.getByText("The Meeting"));
    await user.click(screen.getByRole("button", { name: 'New beat in "The Meeting"' }));
    await user.type(screen.getByLabelText("What happens?"), "Alice enters.");
    await user.keyboard("{Enter}");

    expect(await screen.findByText("Alice enters.")).toBeInTheDocument();
    expect(screen.getByLabelText("Synopsis")).toHaveValue("Accepted synopsis");
  });

  it("rebaselines after a save so a restored draft is not overwritten", async () => {
    const user = userEvent.setup();
    const plan: storyplanApp.StoryPlanDetail = {
      id: "plan_1",
      projectName: "Test Project",
      logline: "Test logline",
      synopsis: "Original synopsis",
      status: "draft",
      createdAt: "",
      updatedAt: "",
      scenes: [{
        id: "scene_1",
        planId: "plan_1",
        title: "The Meeting",
        setting: "Cafe",
        summary: "Two characters talk",
        sortOrder: 0,
        createdAt: "",
        updatedAt: "",
        linkedItemId: null,
        beats: [],
      }],
    };

    vi.mocked(storyplanApp.listStoryPlans).mockResolvedValue({ plans: [plan] });
    vi.mocked(storyplanApp.getStoryPlan).mockResolvedValue(plan);
    vi.mocked(storyplanApp.updateStoryPlan).mockResolvedValue({ ...plan, synopsis: "Saved synopsis" });
    vi.mocked(storyplanApp.createStoryBeat).mockResolvedValue({
      ...plan,
      synopsis: "Accepted synopsis",
      scenes: [{
        ...plan.scenes[0],
        beats: [{
          id: "beat_new",
          sceneId: "scene_1",
          content: "Alice enters.",
          beatType: "action",
          locked: false,
          characters: null,
          sortOrder: 0,
          createdAt: "",
          updatedAt: "",
        }],
      }],
    });

    render(
      <StoryPlanPanel
        projectPath="/test/project.grimoire"
        vaultItems={[]}
        showToast={noop}
        onOpenLinkedItem={noop}
        providers={["ollama"]}
        activeProvider="ollama"
        providerSettings={null}
        providerModels={null}
        onProviderChange={noop}
        onRefreshModels={noop}
      />
    );

    await user.click(await screen.findByRole("button", { name: /^Test Project/ }));
    const synopsisInput = screen.getByLabelText("Synopsis");
    await user.clear(synopsisInput);
    await user.type(synopsisInput, "Saved synopsis");
    await user.click(screen.getByRole("button", { name: "Save Plan" }));
    await waitFor(() => expect(storyplanApp.updateStoryPlan).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Save Plan" })).not.toBeDisabled());

    // Restore the pre-save text: that is a new edit against the saved value.
    await user.clear(synopsisInput);
    await user.type(synopsisInput, "Original synopsis");

    await user.click(screen.getByText("The Meeting"));
    await user.click(screen.getByRole("button", { name: 'New beat in "The Meeting"' }));
    await user.type(screen.getByLabelText("What happens?"), "Alice enters.");
    await user.keyboard("{Enter}");

    expect(await screen.findByText("Alice enters.")).toBeInTheDocument();
    expect(screen.getByLabelText("Synopsis")).toHaveValue("Original synopsis");
  });

  it("asks the dialog plugin before deleting a scene", async () => {
    const user = userEvent.setup();
    const plan: storyplanApp.StoryPlanDetail = {
      id: "plan_1",
      projectName: "Test Project",
      logline: "Test logline",
      synopsis: "Test synopsis",
      status: "draft",
      createdAt: "",
      updatedAt: "",
      scenes: [{
        id: "scene_1",
        planId: "plan_1",
        title: "The Meeting",
        setting: "Cafe",
        summary: "Two characters talk",
        sortOrder: 0,
        createdAt: "",
        updatedAt: "",
        linkedItemId: null,
        beats: [],
      }],
    };
    vi.mocked(storyplanApp.listStoryPlans).mockResolvedValue({ plans: [plan] });
    vi.mocked(storyplanApp.getStoryPlan).mockResolvedValue(plan);
    vi.mocked(storyplanApp.deleteStoryScene).mockResolvedValue(plan);
    vi.mocked(confirmDialog).mockResolvedValue(true);

    render(
      <StoryPlanPanel
        projectPath="/test/project.grimoire"
        vaultItems={[]}
        showToast={noop}
        onOpenLinkedItem={noop}
        providers={["ollama"]}
        activeProvider="ollama"
        providerSettings={null}
        providerModels={null}
        onProviderChange={noop}
        onRefreshModels={noop}
      />
    );

    await user.click(await screen.findByLabelText('Delete scene "The Meeting"'));
    expect(confirmDialog).toHaveBeenCalledWith(
      'Delete scene "The Meeting" and its beats?',
      expect.objectContaining({ kind: "warning" }),
    );
    await waitFor(() => expect(storyplanApp.deleteStoryScene).toHaveBeenCalledWith(
      "/test/project.grimoire",
      "scene_1",
    ));
  });

  it("does not delete a scene when a backup restore starts while the dialog is open", async () => {
    const user = userEvent.setup();
    const plan: storyplanApp.StoryPlanDetail = {
      id: "plan_1",
      projectName: "Test Project",
      logline: "Test logline",
      synopsis: "Test synopsis",
      status: "draft",
      createdAt: "",
      updatedAt: "",
      scenes: [{
        id: "scene_1",
        planId: "plan_1",
        title: "The Meeting",
        setting: "Cafe",
        summary: "Two characters talk",
        sortOrder: 0,
        createdAt: "",
        updatedAt: "",
        linkedItemId: null,
        beats: [],
      }],
    };
    let resolveConfirm: (value: boolean) => void = () => {};
    vi.mocked(confirmDialog).mockReturnValue(
      new Promise<boolean>((resolve) => { resolveConfirm = resolve; }),
    );
    vi.mocked(storyplanApp.listStoryPlans).mockResolvedValue({ plans: [plan] });
    vi.mocked(storyplanApp.getStoryPlan).mockResolvedValue(plan);
    let generation = 0;
    const getRestoreState = vi.fn(() => ({ generation, restoring: false }));

    render(
      <StoryPlanPanel
        projectPath="/test/project.grimoire"
        vaultItems={[]}
        showToast={noop}
        onOpenLinkedItem={noop}
        providers={["ollama"]}
        activeProvider="ollama"
        providerSettings={null}
        providerModels={null}
        onProviderChange={noop}
        onRefreshModels={noop}
        getRestoreState={getRestoreState}
      />
    );

    await user.click(await screen.findByLabelText('Delete scene "The Meeting"'));
    expect(confirmDialog).toHaveBeenCalled();
    // A backup restore replaced the workspace while the dialog waited.
    generation = 1;
    await act(async () => { resolveConfirm(true); });
    await waitFor(() => expect(getRestoreState.mock.calls.length).toBeGreaterThan(1));
    expect(storyplanApp.deleteStoryScene).not.toHaveBeenCalled();
  });

  it("drops a stale plan list when the project changes mid-request", async () => {
    const user = userEvent.setup();
    const created: storyplanApp.StoryPlanDetail = {
      id: "plan_new",
      projectName: "Act One",
      logline: null,
      synopsis: null,
      status: "draft",
      createdAt: "",
      updatedAt: "",
      scenes: [],
    };
    const otherDetail: storyplanApp.StoryPlanDetail = { ...created, projectName: "Other Project" };
    let resolveStaleList: (value: storyplanApp.StoryPlanListResponse) => void = () => {};
    const staleList = new Promise<storyplanApp.StoryPlanListResponse>((resolve) => {
      resolveStaleList = resolve;
    });
    let firstProjectLoads = 0;

    vi.mocked(storyplanApp.listStoryPlans).mockImplementation((path) => {
      if (path === "/test/project.grimoire") {
        firstProjectLoads += 1;
        // First call is the initial load; the second is the refresh after create.
        return firstProjectLoads === 1 ? Promise.resolve({ plans: [] }) : staleList;
      }
      return Promise.resolve({ plans: [] });
    });
    vi.mocked(storyplanApp.getStoryPlan).mockImplementation((path) =>
      Promise.resolve(path === "/test/project.grimoire" ? created : otherDetail));
    vi.mocked(storyplanApp.createStoryPlan).mockResolvedValue(created);

    const props = {
      vaultItems: [],
      showToast: noop,
      onOpenLinkedItem: noop,
      providers: ["ollama" as const],
      activeProvider: "ollama" as const,
      providerSettings: null,
      providerModels: null,
      onProviderChange: noop,
      onRefreshModels: noop,
    };

    const { rerender } = render(<StoryPlanPanel projectPath="/test/project.grimoire" {...props} />);

    await user.click(await screen.findByRole("button", { name: "New story plan" }));
    await user.type(screen.getByLabelText("Name"), "Act One");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(storyplanApp.listStoryPlans).toHaveBeenCalledTimes(2));

    // Switch projects while the previous project's plan list is still pending.
    rerender(<StoryPlanPanel projectPath="/test/other.grimoire" {...props} />);
    await waitFor(() => expect(storyplanApp.listStoryPlans).toHaveBeenCalledWith("/test/other.grimoire"));

    await act(async () => {
      resolveStaleList({
        plans: [{
          id: "stale_plan",
          projectName: "Stale Plan",
          logline: null,
          synopsis: null,
          status: "draft",
          createdAt: "",
          updatedAt: "",
        }],
      });
      await Promise.resolve();
    });

    expect(screen.queryByText("Stale Plan")).not.toBeInTheDocument();
  });
});
