import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CloudDisclosureDialog } from "../features/cowriter/CloudDisclosureDialog";

vi.mock("lucide-react", () => ({
  ShieldCheck: (props: any) => <span {...props} />,
}));

const copy = "Cloud model disclosure\n\nGrimoire will send your prompt and Vault excerpts.\n\nThat provider's privacy policy applies.";

function renderDialog(overrides: Partial<Parameters<typeof CloudDisclosureDialog>[0]> = {}) {
  const onAccept = vi.fn();
  const onCancel = vi.fn();
  render(
    <CloudDisclosureDialog
      provider="openAi"
      copy={copy}
      busy={false}
      error={null}
      onAccept={onAccept}
      onCancel={onCancel}
      {...overrides}
    />,
  );
  return { onAccept, onCancel };
}

describe("CloudDisclosureDialog", () => {
  it("shows the disclosure text and both choices", () => {
    renderDialog();
    expect(screen.getByRole("dialog", { name: "Send to OpenAI?" })).toBeInTheDocument();
    expect(screen.getByText("Grimoire will send your prompt and Vault excerpts.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send to OpenAI" })).toBeInTheDocument();
  });

  it("cancels on Escape and never accepts", async () => {
    const user = userEvent.setup();
    const { onAccept, onCancel } = renderDialog();

    await user.keyboard("{Escape}");

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onAccept).not.toHaveBeenCalled();
  });

  it("keeps Tab inside the dialog", async () => {
    const user = userEvent.setup();
    renderDialog();

    // Focus starts on the safe choice. Shift+Tab wraps to the last button.
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Send to OpenAI" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  it("cannot record consent when the disclosure text is missing", () => {
    renderDialog({ copy: "" });
    expect(screen.getByRole("button", { name: "Send to OpenAI" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("The disclosure text did not load");
  });
});
