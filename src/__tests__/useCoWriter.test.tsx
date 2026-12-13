import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const api = vi.hoisted(() => ({
  getProviderSettings: vi.fn(),
  selectProvider: vi.fn(),
  acceptCloudDisclosure: vi.fn(),
  listProviderModels: vi.fn(),
  setProviderApiKey: vi.fn(),
  deleteProviderApiKey: vi.fn(),
  saveProviderSettings: vi.fn(),
  chatWithVault: vi.fn(),
}));

vi.mock("../app/ai", () => ({
  providerLabels: {
    ollama: "Ollama",
    openAi: "OpenAI",
    openAiCompatible: "OpenAI-compatible",
    anthropic: "Anthropic",
    googleAiStudio: "Google AI Studio",
  },
  cloudProvider: (provider: string) => provider !== "ollama",
  ...api,
}));

vi.mock("../app/vault", () => ({
  listWards: vi.fn(() => Promise.resolve([])),
  addWard: vi.fn(),
  removeWard: vi.fn(),
}));

import { useCoWriter } from "../features/cowriter/useCoWriter";

function settings(provider: "ollama" | "openAi", acceptedAt: string | null) {
  return {
    provider,
    displayName: provider === "openAi" ? "OpenAI" : "Ollama",
    baseUrl: null,
    selectedModel: "gpt-5-mini",
    apiKeyPresent: true,
    disclosureAcceptedAt: acceptedAt,
    enabled: true,
  };
}

function renderCoWriter(projectPath: string) {
  return renderHook(
    ({ path }: { path: string }) => useCoWriter(path, "awake", "", [], vi.fn(), vi.fn(), vi.fn()),
    { initialProps: { path: projectPath } },
  );
}

describe("useCoWriter cloud consent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("asks again for a new project while its settings are still loading", async () => {
    api.getProviderSettings.mockResolvedValueOnce({
      activeProvider: "openAi",
      providers: [settings("openAi", "2026-12-01T00:00:00Z")],
      cloudDisclosureCopy: "Cloud model disclosure\n\nCopy.",
    });

    const view = renderCoWriter("/book-a.grimoire");
    await waitFor(() => expect(view.result.current.activeProvider).toBe("openAi"));

    // Book B answers late, so book A's accepted provider is the only list in hand.
    let answerB: (value: unknown) => void = () => {};
    api.getProviderSettings.mockImplementationOnce(() => new Promise((resolve) => { answerB = resolve; }));
    view.rerender({ path: "/book-b.grimoire" });

    act(() => view.result.current.onProviderSelection("openAi"));

    // The dialog opens and nothing is recorded against book B.
    expect(view.result.current.pendingCloudProvider).toBe("openAi");
    expect(api.selectProvider).not.toHaveBeenCalled();
    expect(api.acceptCloudDisclosure).not.toHaveBeenCalled();

    await act(async () => {
      answerB({ activeProvider: "ollama", providers: [settings("ollama", null)], cloudDisclosureCopy: "Copy." });
    });
  });
});
