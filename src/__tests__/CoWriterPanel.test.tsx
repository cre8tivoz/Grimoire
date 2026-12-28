import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CoWriterPanel } from "../features/cowriter/CoWriterPanel";
import { providerLabels } from "../app/ai";
import type { ToolSectionId } from "../components/types";

vi.mock("lucide-react", () => ({
  BrainCircuit: (props: any) => <span {...props} />,
  ChevronRight: (props: any) => <span {...props} />,
  ChevronDown: (props: any) => <span {...props} />,
  Loader2: (props: any) => <span {...props} />,
  Search: (props: any) => <span {...props} />,
  Sparkles: (props: any) => <span {...props} />,
  WandSparkles: (props: any) => <span {...props} />,
  Copy: (props: any) => <span {...props} />,
  Check: (props: any) => <span {...props} />,
  X: (props: any) => <span {...props} />,
  ShieldCheck: (props: any) => <span {...props} />,
  Trash2: (props: any) => <span {...props} />,
  Info: (props: any) => <span {...props} />,
  Plus: (props: any) => <span {...props} />,
}));

const allSections = new Set<ToolSectionId>(["retrieval", "engine", "cowriter", "wards", "about"]);

const defaultProps = {
  rightCollapsed: false,
  activeProvider: "openAi" as const,
  selectedModel: "gpt-4o",
  providerLabels,
  providerModels: null,
  activeProviderSettings: {
    provider: "openAi" as const,
    displayName: "OpenAI",
    baseUrl: null,
    selectedModel: "gpt-4o",
    apiKeyPresent: true,
    disclosureAcceptedAt: null,
    enabled: true,
  },
  activeProviderIsCloud: true,
  openToolSectionSet: allSections,

  engineState: "idle" as const,
  engineStatus: "",
  engineError: null,
  modelDraft: "gpt-4o",
  modelOptions: ["gpt-4o", "gpt-4o-mini"],
  apiKeyDraft: "",
  baseUrlDraft: "",

  cowriterPrompt: "",
  cowriterState: "idle" as const,
  cowriterStatus: "",
  cowriterAnswer: "",
  cowriterError: null,
  retrievalResults: [],
  answerWardHits: [],
  answerClicheHits: [],

  wards: [],
  wardInput: "",
  wardSeverity: "warn" as const,
  wardState: "idle" as const,
  wardStatus: "",

  searchResults: [],

  onToggleToolSection: vi.fn(),
  onRefreshEngine: vi.fn(),
  onProviderTest: vi.fn(),
  onProviderSelection: vi.fn(),
  onModelDraftChange: vi.fn(),
  onApiKeyDraftChange: vi.fn(),
  onBaseUrlDraftChange: vi.fn(),
  onApiKeySave: vi.fn(),
  onApiKeyDelete: vi.fn(),
  onEngineSettingsSave: vi.fn(),
  onCowriterPromptChange: vi.fn(),
  onRunCowriter: vi.fn(),
  onInsertAnswer: vi.fn(),
  onCopyAnswer: vi.fn(),
  onDiscardAnswer: vi.fn(),
  onRewriteClean: vi.fn(),
  onWardInputChange: vi.fn(),
  onWardSeverityChange: vi.fn(),
  onWardAdd: vi.fn(),
  onWardRemove: vi.fn(),
  onSelectItem: vi.fn(),
  onExpandRight: vi.fn(),
  onCollapseRight: vi.fn(),
};

describe("CoWriterPanel Accessibility", () => {
  it("does not render the unfinished Feed import controls", () => {
    render(<CoWriterPanel {...defaultProps} />);
    expect(screen.queryByText("Feed")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Import title")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Import content")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Upload files")).not.toBeInTheDocument();
  });

  it("renders accessible ARIA labels for engine inputs", () => {
    render(<CoWriterPanel {...defaultProps} />);
    expect(screen.getByLabelText("Select AI model")).toBeInTheDocument();
    expect(screen.getByLabelText("OpenAI API key")).toBeInTheDocument();
    expect(screen.getByLabelText("Model ID")).toBeInTheDocument();
  });

  it("renders accessible ARIA label for OpenAI compatible base URL when active", () => {
    render(<CoWriterPanel {...defaultProps} activeProvider="openAiCompatible" />);
    expect(screen.getByLabelText("Base URL")).toBeInTheDocument();
  });

  it("renders accessible ARIA label for Co-Writer prompt", () => {
    render(<CoWriterPanel {...defaultProps} />);
    expect(screen.getByLabelText("Co-Writer question prompt")).toBeInTheDocument();
  });

  it("renders accessible ARIA labels for ward input and severity select", () => {
    render(<CoWriterPanel {...defaultProps} />);
    expect(screen.getByLabelText("Ward phrase")).toBeInTheDocument();
    expect(screen.getByLabelText("Ward severity")).toBeInTheDocument();
  });

  it("disables async operation buttons and sets aria-busy when in working state", () => {
    render(
      <CoWriterPanel
        {...defaultProps}
        engineState="working"
        cowriterState="working"
      />
    );

    const refreshBtn = screen.getByRole("button", { name: /refresh models/i });
    expect(refreshBtn).toBeDisabled();
    expect(refreshBtn).toHaveAttribute("aria-busy", "true");

    const askBtn = screen.getByRole("button", { name: /asking co-writer/i });
    expect(askBtn).toBeDisabled();
    expect(askBtn).toHaveAttribute("aria-busy", "true");
  });

  it("renders answer card insert button with context-aware aria-label and title", () => {
    render(
      <CoWriterPanel
        {...defaultProps}
        cowriterAnswer="The hero enters the dark forest."
      />
    );

    const insertBtn = screen.getByLabelText("Insert answer into Canvas");
    expect(insertBtn).toBeInTheDocument();
    expect(insertBtn).toHaveAttribute("title", "Insert answer into Canvas");
  });

  it("renders search result item buttons with accessible aria-label and title", () => {
    render(
      <CoWriterPanel
        {...defaultProps}
        searchResults={[
          {
            chunkId: "chunk-1",
            itemId: "item-1",
            title: "Dark Forest",
            itemType: "note",
            vaultPath: "Main Wing / Dark Forest",
            snippet: "Trees towering over...",
            score: 0.9,
            confidence: "high",
          },
        ]}
      />
    );

    const resultBtn = screen.getByLabelText('Open "Dark Forest" in Canvas');
    expect(resultBtn).toBeInTheDocument();
    expect(resultBtn).toHaveAttribute("title", 'Open "Dark Forest" in Canvas');
  });
});

describe("Co-Writer header opens the chat (#197)", () => {
  it("renders the heading title/subtitle block as a labelled button", () => {
    render(<CoWriterPanel {...defaultProps} />);
    const headerButton = screen.getByRole("button", { name: "Open the Co-Writer chat" });
    expect(headerButton).toBeInTheDocument();
    expect(screen.getByText("The Co-Writer")).toBeInTheDocument();
  });

  it("opens the closed Co-Writer section when the header is clicked", async () => {
    const onToggleToolSection = vi.fn();
    const closedSections = new Set<ToolSectionId>(["retrieval", "engine", "wards", "about"]);
    render(
      <CoWriterPanel
        {...defaultProps}
        openToolSectionSet={closedSections}
        onToggleToolSection={onToggleToolSection}
      />
    );
    expect(screen.queryByLabelText("Co-Writer question prompt")).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open the Co-Writer chat" }));

    expect(onToggleToolSection).toHaveBeenCalledWith("cowriter");
  });

  it("focuses the chat prompt when the header is clicked and the section is already open", async () => {
    const onToggleToolSection = vi.fn();
    render(
      <CoWriterPanel
        {...defaultProps}
        onToggleToolSection={onToggleToolSection}
      />
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open the Co-Writer chat" }));

    // The toggle must not fire: closing an open section would hide the chat
    // the click is trying to reach.
    expect(onToggleToolSection).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByLabelText("Co-Writer question prompt")).toHaveFocus());
  });
});

