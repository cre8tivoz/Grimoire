import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProjectBackups } from "../features/settings/ProjectBackups";
import {
  createProjectBackup,
  listProjectBackups,
  restoreProjectBackup,
  type ProjectBackup,
} from "../app/backup";

vi.mock("../app/backup", () => ({
  listProjectBackups: vi.fn(),
  createProjectBackup: vi.fn(),
  restoreProjectBackup: vi.fn(),
}));

vi.mock("lucide-react", () => ({
  DatabaseBackup: (props: any) => <span {...props} />,
  HardDriveDownload: (props: any) => <span {...props} />,
  Loader2: (props: any) => <span {...props} />,
  RotateCcw: (props: any) => <span {...props} />,
}));

const backups: ProjectBackup[] = [
  {
    fileName: "grimoire-0000000001700000000-manual.sqlite",
    createdAt: "1700000000",
    sizeBytes: 2048,
    kind: "manual",
  },
  {
    fileName: "grimoire-0000000001600000000-session.sqlite",
    createdAt: "1600000000",
    sizeBytes: 1024,
    kind: "session",
  },
];

const props = {
  projectPath: "/Users/test/My Project.grimoire",
  onBeforeRestore: vi.fn(async () => {}),
  onRestored: vi.fn(async () => {}),
};

describe("ProjectBackups", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listProjectBackups).mockResolvedValue(backups);
  });

  it("lists backups with kind and size", async () => {
    render(<ProjectBackups {...props} projectPath={props.projectPath} />);

    expect(await screen.findByRole("list", { name: "Project backups" })).toBeInTheDocument();
    expect(screen.getByText("Manual · 2.0 KB")).toBeInTheDocument();
    expect(screen.getByText("Automatic · 1.0 KB")).toBeInTheDocument();
    expect(listProjectBackups).toHaveBeenCalledWith(props.projectPath);
  });

  it("creates a backup and refreshes the list", async () => {
    const user = userEvent.setup();
    vi.mocked(createProjectBackup).mockResolvedValue(backups[0]);
    render(<ProjectBackups {...props} />);
    await screen.findByRole("list", { name: "Project backups" });

    await user.click(screen.getByRole("button", { name: "Back up this project now" }));

    await waitFor(() => expect(createProjectBackup).toHaveBeenCalledWith(props.projectPath));
    expect(await screen.findByText("Backup created.")).toBeInTheDocument();
    expect(listProjectBackups).toHaveBeenCalledTimes(2);
  });

  it("flushes, restores and reloads only after confirmation", async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    vi.mocked(props.onBeforeRestore).mockImplementation(async () => {
      order.push("flush");
    });
    vi.mocked(restoreProjectBackup).mockImplementation(async () => {
      order.push("restore");
      return { restoredFrom: backups[0].fileName, safetyBackup: "safety.sqlite" };
    });
    vi.mocked(props.onRestored).mockImplementation(() => {
      order.push("reload");
    });

    render(<ProjectBackups {...props} />);
    await screen.findByRole("list", { name: "Project backups" });

    await user.click(screen.getAllByRole("button", { name: /Restore backup from/ })[0]);
    expect(restoreProjectBackup).not.toHaveBeenCalled();
    const warning = screen.getByText(/Restoring replaces the current project data/);
    expect(warning).toBeInTheDocument();

    const confirmingRow = warning.closest("li");
    expect(confirmingRow).not.toBeNull();
    await user.click(
      within(confirmingRow as HTMLElement).getByRole("button", {
        name: /Restore backup from/,
      }),
    );

    await waitFor(() =>
      expect(restoreProjectBackup).toHaveBeenCalledWith(
        props.projectPath,
        backups[0].fileName,
      ),
    );
    expect(order).toEqual(["flush", "restore", "reload"]);
  });

  it("shows an error and does not reload when a restore fails", async () => {
    const user = userEvent.setup();
    vi.mocked(restoreProjectBackup).mockRejectedValue(new Error("The backup is damaged."));

    render(<ProjectBackups {...props} />);
    await screen.findByRole("list", { name: "Project backups" });

    await user.click(screen.getAllByRole("button", { name: /Restore backup from/ })[0]);
    const warning = screen.getByText(/Restoring replaces the current project data/);
    const confirmingRow = warning.closest("li");
    expect(confirmingRow).not.toBeNull();
    await user.click(
      within(confirmingRow as HTMLElement).getByRole("button", {
        name: /Restore backup from/,
      }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("The backup is damaged.");
    expect(props.onRestored).not.toHaveBeenCalled();
  });

  it("does not report a rejected preparation as a failed restore", async () => {
    const user = userEvent.setup();
    const onRestoreFailed = vi.fn();
    vi.mocked(props.onBeforeRestore).mockRejectedValueOnce(
      new Error("A backup restore is already running. Wait for it to finish."),
    );

    render(<ProjectBackups {...props} onRestoreFailed={onRestoreFailed} />);
    await screen.findByRole("list", { name: "Project backups" });

    await user.click(screen.getAllByRole("button", { name: /Restore backup from/ })[0]);
    const warning = screen.getByText(/Restoring replaces the current project data/);
    const confirmingRow = warning.closest("li");
    expect(confirmingRow).not.toBeNull();
    await user.click(
      within(confirmingRow as HTMLElement).getByRole("button", {
        name: /Restore backup from/,
      }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("A backup restore is already running.");
    expect(restoreProjectBackup).not.toHaveBeenCalled();
    expect(onRestoreFailed).not.toHaveBeenCalled();
  });
});
