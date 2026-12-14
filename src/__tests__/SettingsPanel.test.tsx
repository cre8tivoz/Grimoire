import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsPanel } from "../features/settings/SettingsPanel";

vi.mock("lucide-react", () => ({
  Settings: (props: any) => <span {...props} />,
  X: (props: any) => <span {...props} />,
  Moon: (props: any) => <span {...props} />,
  SunMedium: (props: any) => <span {...props} />,
  Globe: (props: any) => <span {...props} />,
  Key: (props: any) => <span {...props} />,
  Trash2: (props: any) => <span {...props} />,
  DatabaseBackup: (props: any) => <span {...props} />,
  HardDriveDownload: (props: any) => <span {...props} />,
  Loader2: (props: any) => <span {...props} />,
  RotateCcw: (props: any) => <span {...props} />,
  RefreshCw: (props: any) => <span {...props} />,
  ExternalLink: (props: any) => <span {...props} />,
}));

vi.mock("../app/backup", () => ({
  // These tests check the rest of Settings. A pending list keeps the backup
  // panel quiet, so it cannot update state outside the test's act() block.
  listProjectBackups: vi.fn(() => new Promise(() => {})),
  createProjectBackup: vi.fn(),
  restoreProjectBackup: vi.fn(),
}));

vi.mock("../app/updates", () => ({
  // The app version is a local invoke. Keep it pending so this test does not
  // update state outside its act() block.
  getAppVersion: vi.fn(() => new Promise(() => {})),
  checkForUpdates: vi.fn(),
  openReleasePage: vi.fn(),
}));

const defaults = {
  isOpen: true,
  onClose: vi.fn(),
  theme: "dark" as const,
  onThemeChange: vi.fn(),
  projectName: "My Project",
  projectPath: "/Users/test/Documents/My Project.grimoire",
  ollamaUrl: "http://127.0.0.1:11434",
  onOllamaUrlChange: vi.fn(),
  activeProvider: "ollama" as const,
  onProviderChange: vi.fn(),
  apiKey: "",
  onApiKeyChange: vi.fn(),
  onApiKeySave: vi.fn(),
  onApiKeyDelete: vi.fn(),
  hasApiKey: false,
  onBeforeRestore: vi.fn(async () => {}),
  onProjectRestored: vi.fn(async () => {}),
};

describe("SettingsPanel", () => {
  it("renders nothing when not open", () => {
    render(<SettingsPanel {...defaults} isOpen={false} />);
    expect(screen.queryByText("Settings")).not.toBeInTheDocument();
  });

  it("renders settings when open", () => {
    render(<SettingsPanel {...defaults} />);
    expect(screen.getByText("Settings")).toBeInTheDocument();
    expect(screen.getByText("Project Settings")).toBeInTheDocument();
  });

  it("shows the project name as read-only text", () => {
    render(<SettingsPanel {...defaults} />);
    expect(screen.getByText("My Project")).toBeInTheDocument();
    // No editable field: a rename command does not exist yet (issue #103).
    expect(screen.queryByDisplayValue("My Project")).not.toBeInTheDocument();
  });

  it("shows project path", () => {
    render(<SettingsPanel {...defaults} />);
    expect(screen.getByText(defaults.projectPath)).toBeInTheDocument();
  });

  it("renders all provider buttons", () => {
    render(<SettingsPanel {...defaults} />);
    expect(screen.getAllByText("Ollama").length).toBeGreaterThan(0);
    expect(screen.getByText("OpenAI")).toBeInTheDocument();
    expect(screen.getByText("OpenAI-compatible")).toBeInTheDocument();
    expect(screen.getByText("Google AI Studio")).toBeInTheDocument();
  });

  it("calls onProviderChange when provider clicked", async () => {
    const user = userEvent.setup();
    const onProviderChange = vi.fn();
    render(<SettingsPanel {...defaults} onProviderChange={onProviderChange} />);
    await user.click(screen.getByText("OpenAI"));
    expect(onProviderChange).toHaveBeenCalledWith("openAi");
  });

  it("shows Ollama URL when ollama is selected", () => {
    render(<SettingsPanel {...defaults} />);
    expect(screen.getByDisplayValue("http://127.0.0.1:11434")).toBeInTheDocument();
  });

  it("shows API key input for cloud providers", () => {
    render(<SettingsPanel {...defaults} activeProvider="openAi" />);
    expect(screen.getByPlaceholderText("Paste OpenAI API key")).toBeInTheDocument();
  });

  it("hides API key section for ollama", () => {
    render(<SettingsPanel {...defaults} activeProvider="ollama" />);
    expect(screen.queryByPlaceholderText("Paste Ollama API key")).not.toBeInTheDocument();
  });

  it("disables AI controls and says why when no project is open", () => {
    render(<SettingsPanel {...defaults} projectPath="" activeProvider="openAi" />);
    expect(
      screen.getByText("Open or create a project to choose an AI provider and save its API key."),
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "OpenAI" })).toBeDisabled();
    expect(screen.getByPlaceholderText("Paste OpenAI API key")).toBeDisabled();
    expect(screen.getByText("Save Key").closest("button")).toBeDisabled();
    expect(screen.getByText("Delete Key").closest("button")).toBeDisabled();
  });

  it("calls onClose when dismiss button clicked", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<SettingsPanel {...defaults} onClose={onClose} />);
    await user.click(screen.getByLabelText("Close settings"));
    expect(onClose).toHaveBeenCalled();
  });

  it("calls onClose when Escape key is pressed", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<SettingsPanel {...defaults} onClose={onClose} />);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose when clicking the backdrop", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<SettingsPanel {...defaults} onClose={onClose} />);
    const dialog = screen.getByRole("dialog");
    await user.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onThemeChange when theme button clicked and exposes aria-pressed state", async () => {
    const user = userEvent.setup();
    const onThemeChange = vi.fn();
    render(<SettingsPanel {...defaults} theme="dark" onThemeChange={onThemeChange} />);

    const darkBtn = screen.getByRole("button", { name: /Dark/i });
    const ivoryBtn = screen.getByRole("button", { name: /Ivory/i });

    expect(darkBtn).toHaveAttribute("aria-pressed", "true");
    expect(ivoryBtn).toHaveAttribute("aria-pressed", "false");

    await user.click(ivoryBtn);
    expect(onThemeChange).toHaveBeenCalledWith("ivory");
  });

  it("exposes AI provider selection as a radiogroup with aria-checked states", () => {
    render(<SettingsPanel {...defaults} activeProvider="ollama" />);

    const radioGroup = screen.getByRole("radiogroup", { name: "AI Provider" });
    expect(radioGroup).toBeInTheDocument();

    const ollamaRadio = screen.getByRole("radio", { name: "Ollama" });
    const openAiRadio = screen.getByRole("radio", { name: "OpenAI" });

    expect(ollamaRadio).toHaveAttribute("aria-checked", "true");
    expect(openAiRadio).toHaveAttribute("aria-checked", "false");
  });

  it("disables save key button when apiKey is empty and provides accessible aria-label and title", () => {
    render(<SettingsPanel {...defaults} activeProvider="openAi" apiKey="" />);
    const saveButton = screen.getByText("Save Key").closest("button");
    expect(saveButton).toBeDisabled();
    expect(saveButton).toHaveAttribute("aria-label", "Save API key (disabled: enter an API key first)");
    expect(saveButton).toHaveAttribute("title", "Enter an API key first to save");
  });

  it("enables save key button when apiKey has value and provides context-aware aria-label and title", () => {
    render(<SettingsPanel {...defaults} activeProvider="openAi" apiKey="sk-test" />);
    const saveButton = screen.getByText("Save Key").closest("button");
    expect(saveButton).not.toBeDisabled();
    expect(saveButton).toHaveAttribute("aria-label", "Save API key for OpenAI");
    expect(saveButton).toHaveAttribute("title", "Save API key for OpenAI");
  });

  it("provides accessible aria-label and title for delete key button in disabled and enabled states", () => {
    const { rerender } = render(<SettingsPanel {...defaults} activeProvider="openAi" hasApiKey={false} />);
    const disabledDeleteBtn = screen.getByText("Delete Key").closest("button");
    expect(disabledDeleteBtn).toBeDisabled();
    expect(disabledDeleteBtn).toHaveAttribute("aria-label", "Delete API key (disabled: no saved API key)");
    expect(disabledDeleteBtn).toHaveAttribute("title", "No saved API key to delete");

    rerender(<SettingsPanel {...defaults} activeProvider="openAi" hasApiKey={true} />);
    const enabledDeleteBtn = screen.getByText("Delete Key").closest("button");
    expect(enabledDeleteBtn).not.toBeDisabled();
    expect(enabledDeleteBtn).toHaveAttribute("aria-label", "Delete saved API key for OpenAI");
    expect(enabledDeleteBtn).toHaveAttribute("title", "Delete saved API key for OpenAI");
  });
});
