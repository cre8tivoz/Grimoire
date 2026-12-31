import { describe, expect, it } from "vitest";
import RAW_MACOS from "../../scripts/release-local.sh?raw";
import RAW_WINDOWS from "../../scripts/release-windows.ps1?raw";

// Issue #97: the release build is the last gate before users download it. A
// release that ships an Intel-less DMG, hides behind a prerelease flag or skips
// the test suites is a bug nobody sees until install time. The builds moved from
// release.yml to local scripts, and the same rules hold there.
const MACOS = RAW_MACOS.replace(/\r\n/g, "\n");
const WINDOWS = RAW_WINDOWS.replace(/\r\n/g, "\n");

describe("release scripts", () => {
  it("builds one universal macOS binary and checks both slices are inside", () => {
    expect(MACOS).toContain("--target universal-apple-darwin");
    // The lipo check is what stops an arm64-only DMG from shipping.
    expect(MACOS).toContain("lipo -archs");
    expect(MACOS).toContain("ERROR: arm64 slice missing");
    expect(MACOS).toContain("ERROR: x86_64 slice missing");
  });

  it("runs the frontend and Rust tests before it packages", () => {
    for (const [name, text] of [["macOS", MACOS], ["Windows", WINDOWS]]) {
      const packaging = text.indexOf("tauri -- build");

      expect(packaging, `${name} must build the app`).toBeGreaterThan(-1);
      // Match the command at the start of a line, not a mention in a comment.
      for (const command of [/^\s*npm test/m, /^\s*(\(cd src-tauri && )?cargo test/m]) {
        const at = text.search(command);
        expect(at, `${name} must run ${command}`).toBeGreaterThan(-1);
        expect(at).toBeLessThan(packaging);
      }
    }
  });

  it("strips the build machine's paths and checks the finished program", () => {
    // The file paths Rust stores hold the user name of whoever ran the build.
    for (const [name, text, check] of [
      ["macOS", MACOS, "contains a path from this Mac"],
      ["Windows", WINDOWS, "contains a path from this PC"],
    ]) {
      const packaging = text.indexOf("tauri -- build");
      expect(text.indexOf("--remap-path-prefix="), name).toBeGreaterThan(-1);
      expect(text.indexOf("--remap-path-prefix="), name).toBeLessThan(packaging);
      expect(text.indexOf(check), name).toBeGreaterThan(packaging);
    }
  });

  it("marks only a tag with a dash as prerelease", () => {
    expect(MACOS).toMatch(/PRERELEASE=""\n\s*case "\$TAG" in\n\s*\*-\*\) PRERELEASE="--prerelease" ;;/);
  });

  it("publishes a Windows installer only for the matching version and commit", () => {
    expect(WINDOWS).toContain('if ($Tag -ne "v$version") { throw');
    expect(WINDOWS).toContain('if ((git rev-parse HEAD) -ne (git rev-parse "$Tag^{commit}")) { throw');
    // An older installer in the bundle folder must never be picked up.
    expect(WINDOWS).toContain('"Grimoire_${version}_x64-setup.exe"');
    expect(WINDOWS).not.toContain("*-setup.exe");
  });
});
