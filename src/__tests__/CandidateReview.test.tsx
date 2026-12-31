import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirm as confirmDialog } from "@tauri-apps/plugin-dialog";
import { CandidateReview } from "../features/storyplan/CandidateReview";
import * as storyplanApp from "../app/storyplan";

vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn() }));

vi.mock("../app/storyplan", () => ({
  listStoryCandidates: vi.fn(),
  resolveStoryCandidate: vi.fn(),
}));

vi.mock("lucide-react", () => ({
  Check: (props: any) => <span data-testid="check-icon" {...props} />,
  Copy: (props: any) => <span data-testid="copy-icon" {...props} />,
  History: (props: any) => <span {...props} />,
  ShieldAlert: (props: any) => <span {...props} />,
  ShieldCheck: (props: any) => <span {...props} />,
  ShieldOff: (props: any) => <span {...props} />,
  X: (props: any) => <span {...props} />,
}));

const mockCandidates = [
  {
    id: "cand-1",
    targetKind: "scene" as const,
    targetId: "sc-1",
    candidateIndex: 0,
    content: "Sample candidate text",
    provider: "ollama",
    model: "llama3",
    instruction: "More action",
    promptSummary: "Summary",
    status: "pending" as const,
    wardScanned: true,
    wardScan: [],
    createdAt: "2025-01-01T00:00:00Z",
    updatedAt: "2025-01-01T00:00:00Z",
  },
];

describe("CandidateReview", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(storyplanApp.listStoryCandidates).mockResolvedValue(mockCandidates);
  });

  it("renders review toggle button with aria-controls", () => {
    render(
      <CandidateReview
        projectPath="/test"
        targetKind="scene"
        targetId="sc-1"
        showToast={vi.fn()}
        onSelectItem={vi.fn()}
        refreshKey={0}
      />,
    );
    const toggleBtn = screen.getByRole("button", { name: /Review Candidates/i });
    expect(toggleBtn).toBeInTheDocument();
    expect(toggleBtn).toHaveAttribute("aria-controls", "candidate-body-scene-sc-1");
  });

  it("shows how many candidates are stored while collapsed", async () => {
    render(
      <CandidateReview
        projectPath="/test"
        targetKind="scene"
        targetId="sc-1"
        showToast={vi.fn()}
        onSelectItem={vi.fn()}
        refreshKey={0}
      />,
    );
    expect(await screen.findByText("1 stored")).toBeInTheDocument();
    expect(screen.queryByText("Sample candidate text")).not.toBeInTheDocument();
  });

  it("shows candidate list when opened", async () => {
    const user = userEvent.setup();
    render(
      <CandidateReview
        projectPath="/test"
        targetKind="scene"
        targetId="sc-1"
        showToast={vi.fn()}
        onSelectItem={vi.fn()}
        refreshKey={0}
      />,
    );
    await user.click(screen.getByText("Review Candidates"));
    expect(await screen.findByText("Sample candidate text")).toBeInTheDocument();
  });

  it("asks the dialog plugin before sending accepted text to the Canvas", async () => {
    const user = userEvent.setup();
    const onSelectItem = vi.fn();
    vi.mocked(confirmDialog).mockResolvedValue(true);
    vi.mocked(storyplanApp.resolveStoryCandidate).mockResolvedValue(undefined as never);

    render(
      <CandidateReview
        projectPath="/test"
        targetKind="scene"
        targetId="sc-1"
        linkedItemId="item-1"
        showToast={vi.fn()}
        onSelectItem={onSelectItem}
        refreshKey={0}
      />,
    );

    await user.click(screen.getByText("Review Candidates"));
    await user.click(
      await screen.findByRole("button", { name: "Accept & Send to Canvas for candidate #1" }),
    );

    await waitFor(() => expect(confirmDialog).toHaveBeenCalledWith(
      "Send the accepted text to the Canvas (the linked Vault item)?",
      expect.objectContaining({ title: "Send to Canvas" }),
    ));
    expect(onSelectItem).toHaveBeenCalledWith("item-1");
  });

  it("reloads the candidates when the Canvas prompt rejects after acceptance", async () => {
    const user = userEvent.setup();
    const onSelectItem = vi.fn();
    vi.mocked(confirmDialog).mockRejectedValue(new Error("The dialog failed."));
    vi.mocked(storyplanApp.resolveStoryCandidate).mockResolvedValue(undefined as never);

    render(
      <CandidateReview
        projectPath="/test"
        targetKind="scene"
        targetId="sc-1"
        linkedItemId="item-1"
        showToast={vi.fn()}
        onSelectItem={onSelectItem}
        refreshKey={0}
      />,
    );

    await user.click(screen.getByText("Review Candidates"));
    await screen.findByText("Sample candidate text");
    expect(storyplanApp.listStoryCandidates).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", { name: "Accept & Send to Canvas for candidate #1" }));

    await waitFor(() => expect(storyplanApp.listStoryCandidates).toHaveBeenCalledTimes(3));
    expect(onSelectItem).not.toHaveBeenCalled();
  });

  it("shows check icon on copy button when copy is clicked", async () => {
    const user = userEvent.setup();
    const showToast = vi.fn();
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
      writable: true,
    });

    render(
      <CandidateReview
        projectPath="/test"
        targetKind="scene"
        targetId="sc-1"
        showToast={showToast}
        onSelectItem={vi.fn()}
        refreshKey={0}
      />,
    );

    await user.click(screen.getByText("Review Candidates"));
    await screen.findByText("Sample candidate text");

    const copyBtn = screen.getByTitle("Copy candidate #1 text");
    expect(copyBtn).toBeInTheDocument();

    await user.click(copyBtn);

    expect(writeTextMock).toHaveBeenCalledWith("Sample candidate text");
    expect(showToast).toHaveBeenCalledWith("Copied to clipboard.");
    expect(screen.getByTitle("Copied candidate #1 text")).toBeInTheDocument();
  });
});
