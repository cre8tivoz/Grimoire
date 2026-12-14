import { describe, expect, it } from "vitest";
import RAW_WORKFLOW from "../../.github/workflows/ci.yml?raw";

// A Windows checkout can turn every line ending into CRLF. The patterns below
// are written with \n, so normalise first: the workflow rules are the same on
// every platform, and this test must not fail on one of them.
const WORKFLOW = RAW_WORKFLOW.replace(/\r\n/g, "\n");

// Issue #158: a push to main used to get no checks at all, so a direct push or
// a merge made while checks were red was invisible on main. This test runs on
// every pull request, so a trigger removed by accident fails before it lands.

/** The `on:` block, from its key to the next top-level key. */
function triggerBlock(): string {
  const start = WORKFLOW.indexOf("\non:");
  const end = WORKFLOW.indexOf("\nconcurrency:");
  if (start === -1 || end === -1) throw new Error("ci.yml has no on: or concurrency: block");
  return WORKFLOW.slice(start, end);
}

const TRIGGERS = triggerBlock();

describe("ci workflow triggers", () => {
  it("runs verify on every push to main", () => {
    const push = TRIGGERS.slice(TRIGGERS.indexOf("\n  push:"), TRIGGERS.indexOf("\n  workflow_dispatch:"));
    expect(push).toContain("branches: [main]");
    expect(push).toContain("tags: ['v*']");
  });

  it("keeps doc-only changes off the runner", () => {
    // One paths-ignore per event. GitHub rejects paths and paths-ignore for
    // the same event, so this also guards the shape of the trigger block.
    const ignores = TRIGGERS.match(/paths-ignore:/g) ?? [];
    expect(ignores.length).toBe(2);
    expect(TRIGGERS).not.toContain("\n    paths:");
    expect(TRIGGERS).toContain("- '**/*.md'");
    expect(TRIGGERS).toContain("- 'docs/**'");
  });

  it("keeps the verify job on the cheap Linux runner", () => {
    expect(WORKFLOW).toMatch(/\n  verify:\n/);
    expect(WORKFLOW).toContain("runs-on: ubuntu-latest");
    // No macOS runner on a pull request or a merge: that is the cost policy.
    expect(WORKFLOW).not.toContain("runs-on: macos-");
  });

  it("runs one Windows compile check, and only when the Rust side changed", () => {
    // Issue #143: a Windows-only break must fail the pull request, not the tag.
    expect(WORKFLOW).toMatch(/\n  windows-check:\n/);
    expect(WORKFLOW).toContain("runs-on: windows-latest");
    expect(WORKFLOW).toContain("needs: scope");
    expect(WORKFLOW).toContain("if: needs.scope.outputs.windows == 'true'");
    expect(WORKFLOW).toContain("working-directory: src-tauri");
    expect(WORKFLOW).toContain("timeout-minutes: 20");

    // The scope job diffs against the pull request base and runs on PRs only.
    expect(WORKFLOW).toMatch(/\n  scope:\n/);
    expect(WORKFLOW).toContain("if: github.event_name == 'pull_request'");
    expect(WORKFLOW).toContain("^(src-tauri/|\\.github/workflows/)");
    expect(WORKFLOW).toContain('echo "windows=false" >> "$GITHUB_OUTPUT"');
  });
});
