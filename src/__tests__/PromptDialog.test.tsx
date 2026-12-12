import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { usePromptDialog } from "../app/PromptDialog";

function Harness({ multiline = false }: { multiline?: boolean }) {
  const { ask, dialog } = usePromptDialog();
  const [result, setResult] = useState<string | null | undefined>(undefined);

  return (
    <div>
      <button
        type="button"
        onClick={async () => {
          setResult(await ask({
            title: multiline ? "New beat" : "New wing",
            label: multiline ? "What happens?" : "Name",
            multiline,
          }));
        }}
      >
        Open prompt
      </button>
      <output aria-label="result">{result === undefined ? "" : JSON.stringify(result)}</output>
      {dialog}
    </div>
  );
}

describe("PromptDialog", () => {
  it("keeps Tab inside the dialog and restores focus on Escape", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const trigger = screen.getByRole("button", { name: "Open prompt" });
    await user.click(trigger);
    await user.type(screen.getByLabelText("Name"), "North Wing");

    // Field -> Cancel -> Create -> wraps back to the close button.
    await user.tab();
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "Close dialog" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("submits a multiline prompt on Enter and keeps Shift+Enter as a newline", async () => {
    const user = userEvent.setup();
    render(<Harness multiline />);

    await user.click(screen.getByRole("button", { name: "Open prompt" }));
    const field = screen.getByLabelText("What happens?");
    await user.type(field, "Line one{Shift>}{Enter}{/Shift}Line two");
    expect(field).toHaveValue("Line one\nLine two");

    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("result")).toHaveTextContent(JSON.stringify("Line one\nLine two"));
  });
});
