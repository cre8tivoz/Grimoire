import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { UpdateCheck } from "../features/settings/UpdateCheck";
import {
  checkForUpdates,
  getAppVersion,
  openReleasePage,
} from "../app/updates";

vi.mock("../app/updates", () => ({
  getAppVersion: vi.fn(),
  checkForUpdates: vi.fn(),
  openReleasePage: vi.fn(),
}));

vi.mock("lucide-react", () => ({
  RefreshCw: (props: any) => <span {...props} />,
  Loader2: (props: any) => <span {...props} />,
  ExternalLink: (props: any) => <span {...props} />,
}));

const releaseUrl = "https://github.com/cre8tivoz/Grimoire/releases/tag/v1.2.0";

describe("UpdateCheck", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAppVersion).mockResolvedValue("1.0.0");
  });

  it("shows the current version and does not call GitHub before a click", async () => {
    render(<UpdateCheck />);

    expect(await screen.findByText("Grimoire 1.0.0")).toBeInTheDocument();
    expect(checkForUpdates).not.toHaveBeenCalled();
  });

  it("reports when the app is up to date", async () => {
    const user = userEvent.setup();
    vi.mocked(checkForUpdates).mockResolvedValue({
      currentVersion: "1.0.0",
      latestVersion: "1.0.0",
      releaseUrl: "https://github.com/cre8tivoz/Grimoire/releases/tag/v1.0.0",
      updateAvailable: false,
    });
    render(<UpdateCheck />);

    await user.click(screen.getByRole("button", { name: "Check for Updates" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Grimoire 1.0.0 is up to date.",
    );
    expect(checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it("reports a newer version and opens the release page", async () => {
    const user = userEvent.setup();
    vi.mocked(checkForUpdates).mockResolvedValue({
      currentVersion: "1.0.0",
      latestVersion: "1.2.0",
      releaseUrl,
      updateAvailable: true,
    });
    render(<UpdateCheck />);

    await user.click(screen.getByRole("button", { name: "Check for Updates" }));

    expect(await screen.findByText("Version 1.2.0 is available.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Open release page/ }));
    expect(openReleasePage).toHaveBeenCalledWith(releaseUrl);
  });

  it("clears an old open error when a retry succeeds", async () => {
    const user = userEvent.setup();
    vi.mocked(checkForUpdates).mockResolvedValue({
      currentVersion: "1.0.0",
      latestVersion: "1.2.0",
      releaseUrl,
      updateAvailable: true,
    });
    vi.mocked(openReleasePage)
      .mockRejectedValueOnce(new Error("Could not open the release page."))
      .mockResolvedValueOnce(undefined);
    render(<UpdateCheck />);

    await user.click(screen.getByRole("button", { name: "Check for Updates" }));
    await screen.findByText("Version 1.2.0 is available.");

    await user.click(screen.getByRole("button", { name: /Open release page/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not open the release page.",
    );

    await user.click(screen.getByRole("button", { name: /Open release page/ }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("shows an offline error", async () => {
    const user = userEvent.setup();
    vi.mocked(checkForUpdates).mockRejectedValue(
      new Error("Could not reach GitHub. Check your internet connection and try again."),
    );
    render(<UpdateCheck />);

    await user.click(screen.getByRole("button", { name: "Check for Updates" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not reach GitHub. Check your internet connection and try again.",
    );
  });

  it("shows a rate-limit error", async () => {
    const user = userEvent.setup();
    vi.mocked(checkForUpdates).mockRejectedValue(
      new Error("GitHub is limiting update checks right now. Try again later."),
    );
    render(<UpdateCheck />);

    await user.click(screen.getByRole("button", { name: "Check for Updates" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "GitHub is limiting update checks right now. Try again later.",
    );
  });
});
