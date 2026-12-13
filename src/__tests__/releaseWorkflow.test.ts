import { describe, expect, it } from "vitest";
import WORKFLOW from "../../.github/workflows/release.yml?raw";

// Issue #97: a tag run is the last gate before users download a build. A
// release that ships an Intel-less DMG, hides behind a prerelease flag or skips
// the test suites is a bug nobody sees until install time. This file runs in CI
// on the pull request that would break it.
const MACOS = "build-macos-dmg";
const WINDOWS = "build-windows";

/** The text of one job, from its header to the next job header. */
function job(name: string): string {
  const start = WORKFLOW.indexOf(`\n  ${name}:`);
  if (start === -1) throw new Error(`release.yml has no job named ${name}`);
  const rest = WORKFLOW.slice(start + 1);
  const next = rest.search(/\n {2}[a-z0-9-]+:\n/);
  return next === -1 ? rest : rest.slice(0, next);
}

describe("release workflow", () => {
  it("builds one universal macOS binary and checks both slices are inside", () => {
    const macos = job(MACOS);

    expect(macos).toContain("--target universal-apple-darwin");
    expect(macos).toContain("aarch64-apple-darwin,x86_64-apple-darwin");
    // The lipo check is what stops an arm64-only DMG from shipping.
    expect(macos).toContain("lipo -archs");
    expect(macos).toContain("x86_64");
  });

  it("runs the frontend and Rust tests before it packages", () => {
    for (const name of [MACOS, WINDOWS]) {
      const text = job(name);
      const packaging = text.indexOf("tauri -- build");

      expect(packaging, `${name} must build the app`).toBeGreaterThan(-1);
      expect(text.indexOf("npm test"), `${name} must run npm test`).toBeGreaterThan(-1);
      expect(text.indexOf("npm test")).toBeLessThan(packaging);
      expect(text.indexOf("cargo test"), `${name} must run cargo test`).toBeGreaterThan(-1);
      expect(text.indexOf("cargo test")).toBeLessThan(packaging);
    }
  });

  it("marks only a tag with a dash as prerelease", () => {
    expect(WORKFLOW).not.toMatch(/^\s*prerelease:\s*true\s*$/m);
    expect(WORKFLOW).toMatch(
      /^\s*prerelease:\s*\$\{\{\s*contains\(github\.ref_name,\s*'-'\)\s*\}\}\s*$/m,
    );
  });
});
