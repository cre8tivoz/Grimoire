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

  it("drops a late settings answer from the previous project", async () => {
    let answerA: (value: unknown) => void = () => {};
    api.getProviderSettings.mockImplementation((path: string) =>
      path === "/book-a.grimoire"
        ? new Promise((resolve) => { answerA = resolve; })
        : Promise.resolve({
          activeProvider: "ollama",
          providers: [settings("ollama", null)],
          cloudDisclosureCopy: "Copy B.",
        }),
    );

    const view = renderCoWriter("/book-a.grimoire");
    view.rerender({ path: "/book-b.grimoire" });
    await waitFor(() => expect(view.result.current.activeProvider).toBe("ollama"));

    // Book A answers very late. Its consent and provider must not land in book B.
    await act(async () => {
      answerA({
        activeProvider: "openAi",
        providers: [settings("openAi", "2026-12-01T00:00:00Z")],
        cloudDisclosureCopy: "Copy A.",
      });
    });

    expect(view.result.current.activeProvider).toBe("ollama");

    // No consent is known for book B, so it must ask before it selects.
    act(() => view.result.current.onProviderSelection("openAi"));
    expect(view.result.current.pendingCloudProvider).toBe("openAi");
    expect(api.selectProvider).not.toHaveBeenCalled();
  });

  it("resets the Co-Writer request when the project changes", async () => {
    api.getProviderSettings.mockResolvedValue({
      activeProvider: "openAi",
      providers: [settings("openAi", "2026-12-01T00:00:00Z")],
      cloudDisclosureCopy: "Copy.",
    });
    let answer: (value: unknown) => void = () => {};
    api.chatWithVault.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));

    const view = renderCoWriter("/book-a.grimoire");
    await waitFor(() => expect(view.result.current.selectedModel).toBe("gpt-5-mini"));

    act(() => view.result.current.setCowriterPrompt("What next?"));
    act(() => view.result.current.onRunCowriter());
    expect(view.result.current.cowriterState).toBe("working");

    // The switch drops book A's request, so Ask works again in book B.
    view.rerender({ path: "/book-b.grimoire" });
    expect(view.result.current.cowriterState).toBe("idle");

    await act(async () => {
      answer({ text: "A's answer", citations: [], wardHits: [] });
    });
    expect(view.result.current.cowriterState).toBe("idle");
    expect(view.result.current.cowriterAnswer).toBe("");
  });

  it("frees the consent dialog while the accepted answer runs", async () => {
    api.getProviderSettings.mockResolvedValue({
      activeProvider: "openAi",
      providers: [settings("openAi", null)],
      cloudDisclosureCopy: "Copy.",
    });
    api.acceptCloudDisclosure.mockResolvedValue({
      activeProvider: "openAi",
      providers: [settings("openAi", "2026-12-13T00:00:00Z")],
      cloudDisclosureCopy: "Copy.",
    });
    api.selectProvider.mockResolvedValue({
      activeProvider: "openAi",
      providers: [settings("openAi", "2026-12-13T00:00:00Z")],
      cloudDisclosureCopy: "Copy.",
    });
    let answer: (value: unknown) => void = () => {};
    api.chatWithVault.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));

    const view = renderCoWriter("/book-a.grimoire");
    await waitFor(() => expect(view.result.current.activeProvider).toBe("openAi"));

    act(() => view.result.current.setCowriterPrompt("What next?"));
    act(() => view.result.current.onRunCowriter());
    expect(view.result.current.pendingCloudProvider).toBe("openAi");

    act(() => { void view.result.current.onAcceptCloudDisclosure(); });
    expect(view.result.current.cloudConsentBusy).toBe(true);

    // The answer keeps running, but the consent question is free again.
    await waitFor(() => expect(view.result.current.cloudConsentBusy).toBe(false));
    expect(view.result.current.pendingCloudProvider).toBeNull();
    expect(view.result.current.cowriterState).toBe("working");
    expect(api.chatWithVault).toHaveBeenCalledTimes(1);

    await act(async () => {
      answer({ text: "ok", citations: [], wardHits: [] });
    });
    expect(view.result.current.cowriterState).toBe("success");
  });

  it("lets Ask work again when recording consent fails", async () => {
    api.getProviderSettings.mockResolvedValue({
      activeProvider: "openAi",
      providers: [settings("openAi", null)],
      cloudDisclosureCopy: "Copy.",
    });
    api.acceptCloudDisclosure.mockRejectedValue(new Error("disk full"));

    const view = renderCoWriter("/book-a.grimoire");
    await waitFor(() => expect(view.result.current.activeProvider).toBe("openAi"));

    act(() => view.result.current.setCowriterPrompt("What next?"));
    act(() => view.result.current.onRunCowriter());
    expect(view.result.current.pendingCloudProvider).toBe("openAi");

    await act(async () => { await view.result.current.onAcceptCloudDisclosure(); });

    expect(view.result.current.cloudConsentError).toContain("Could not record your consent");
    // No answer started, so Ask must not stay disabled after the failure.
    expect(view.result.current.cowriterState).toBe("idle");

    act(() => view.result.current.onCancelCloudDisclosure());
    expect(view.result.current.pendingCloudProvider).toBeNull();
    expect(view.result.current.cowriterState).toBe("idle");
    expect(api.chatWithVault).not.toHaveBeenCalled();
  });
});
