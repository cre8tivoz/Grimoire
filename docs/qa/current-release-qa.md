# Current Release QA

Status: **IN PROGRESS**. The release workflow built and tested the macOS and
Windows installers on GitHub runners. The human click-through is not done yet,
so issue #141 stays open.

Build under test: `0.4.0-beta.1`.

## Evidence Rules

- Every line needs a result: `PASS`, `FAIL`, or `NOT RUN`.
- Add the date, the OS and the version beside each result.
- A `PASS` needs evidence: a command, a file, a hash or a screenshot in the
  issue or the pull request.
- A `FAIL` gets its own issue.
- `NOT RUN` is honest. Do not mark a line `PASS` because another line passed.

## Automated Baseline

Run on 2026-12-14; the built-app test ran on 2026-12-15. Mac: macOS 15.8.3,
Apple Silicon (`arm64`). This is a developer Mac, not a clean machine.

| Check | Result | Evidence |
| --- | --- | --- |
| Frontend type-check and build (`npm run build`) | PASS | Vite built the client in 164 ms |
| Frontend tests (`npm test`) | PASS | 21 files, 173 tests |
| Rust formatting (`cargo fmt --all --check`) | PASS | No output |
| Rust tests (`cargo test`) | PASS | 207 passed, 0 failed |
| Rust lints (`cargo clippy --all-targets -- -D warnings`) | PASS | No warnings |
| Built-app Load Demo test (`npm run test:e2e`) | PASS | 2 passing (6 s); 15 s total. 2026-12-15, macOS 15.8.3 (`arm64`), app `0.4.0-beta.1`. PR #180. |

## Release Workflow Run

Tag `v0.4.0-beta.1` at commit `de53ece` (main), 2026-12-24. Workflow run
[51485346013](https://github.com/cre8tivoz/Grimoire/actions/runs/51485346013)
("Build & Release DMG").

The first run at this tag (run 51469408475, commit `02ccdd9`) failed in the
Windows job: one Rust test
(`a_record_with_a_live_database_does_not_block_the_next_open`) failed with
`The file exists. (os error 80)` because two parallel tests got the same clock
value. PR #193 (`5b03c11`) makes `timestamp_nanos()` unique in each process.
The tag moved to `de53ece`, and the second run passed.

| Check | Result | Evidence |
| --- | --- | --- |
| macOS job: frontend tests (`npm test`) | PASS | 21 files, 173 tests |
| macOS job: Rust tests (`cargo test`) | PASS | 208 passed, 0 failed |
| macOS job: universal build | PASS | `lipo -archs`: `Architectures: x86_64 arm64` |
| macOS job: DMG with unlock helper | PASS | `Grimoire_universal.dmg` |
| Windows job: frontend tests (`npm test`) | PASS | 21 files, 173 tests |
| Windows job: Rust tests (`cargo test`) | PASS | 203 passed, 0 failed (5 tests are Unix-only) |
| Windows job: NSIS installer | PASS | `Grimoire_0.4.0-beta.1_x64-setup.exe` |
| Checksums | PASS | `grimoire-dmg-sha256.txt`, `grimoire-exe-sha256.txt` |

## Published Release Assets

Release `v0.4.0-beta.1` (prerelease):
https://github.com/cre8tivoz/Grimoire/releases/tag/v0.4.0-beta.1

| File | Size (bytes) | SHA-256 |
| --- | --- | --- |
| `Grimoire_universal.dmg` | 16565742 | `a3e52bbc3a800b1d7f69d05edcd8cbe8a8c4861aed0b81d35a1f5682f1ad9ca3` |
| `Grimoire_0.4.0-beta.1_x64-setup.exe` | 4904640 | `7529176df5a61ca9a465fc841dfc5688d359d2afcb814c35a02c0c9489190be6` |
| `grimoire-dmg-sha256.txt` | 125 | Matches the DMG hash above |
| `grimoire-exe-sha256.txt` | 66 | Matches the EXE hash above |

The automated release build and tests pass on the GitHub runners. This does not
cover the human click-through below.

## Packaged macOS Artifact

| Check | Result | Evidence |
| --- | --- | --- |
| `npm run tauri build -- --bundles dmg` | PASS | Release profile built; final bundle 6.99 MiB |
| DMG exists | PASS | `src-tauri/target/release/bundle/dmg/Grimoire_0.4.0-beta.1_aarch64.dmg`, 7.0 MB |
| `hdiutil verify` | PASS | `checksum ... is VALID` |
| App bundle version | PASS | `CFBundleShortVersionString` and `CFBundleVersion` are `0.4.0-beta.1` |
| App architecture | PASS | `lipo -archs` reports `arm64` (local build; the release DMG is universal) |
| SHA-256 | PASS | `fd5d298b6cd7234dc50e17604e658c4c1d10def29527cc164b5111f95b47dd6c` |
| `spctl` result | PASS (expected rejection) | Exit 1, `code has no resources but signature indicates they must be present`; the build is unsigned |
| DMG mounts and shows `Grimoire.app` | PASS | Mounted read-only and detached cleanly |

This evidence is for an Apple Silicon local build. It does not replace the
release DMG from GitHub, and it does not cover Windows.

## Human Click-Through

Run the macOS part on a macOS 13 or later machine, and the Windows part on a
clean Windows 10 or 11 machine. Use the published release file, not a local
build folder.

### Install

| Check | Result | Evidence |
| --- | --- | --- |
| macOS: install the DMG from the release | NOT RUN | |
| macOS: Gatekeeper copy is clear | NOT RUN | |
| Windows: run the NSIS installer from the release | NOT RUN | |
| Windows: SmartScreen copy is clear | NOT RUN | |

### Core Writing Flow

| Check | Result | Evidence |
| --- | --- | --- |
| Create a project | NOT RUN | |
| Open an existing project | NOT RUN | |
| Load Demo | NOT RUN | |
| Restart the app | NOT RUN | |
| Edit a title and a body | NOT RUN | |
| Switch items | NOT RUN | |
| Close the window and reopen | NOT RUN | |
| The last edit is saved | NOT RUN | |
| Archive an item; confirm the UI and the tree | NOT RUN | |
| Delete a Vault item; confirm the dialog and the tree | NOT RUN | The delete control exists with a confirmation step; needs the human click-through. |

The Vault tree now has a delete control with a confirmation step. The human
pass still needs to confirm the item leaves the UI and the database.

### Exports

| Check | Result | Evidence |
| --- | --- | --- |
| Export Markdown; confirm the file | NOT RUN | |
| Export the manuscript; confirm the file | NOT RUN | |
| Export project JSON; confirm the file | NOT RUN | |
| No API keys, prompts or raw provider responses in any export | NOT RUN | |

### Backup and Restore

| Check | Result | Evidence |
| --- | --- | --- |
| Save a project backup | NOT RUN | |
| Restore that backup | NOT RUN | |
| The restored project opens with its data | NOT RUN | |

### Providers

| Check | Result | Evidence |
| --- | --- | --- |
| Ollama off: the app still writes and exports | NOT RUN | |
| Ollama with one model: the model is selected | NOT RUN | |
| Ollama with many models: the writer picks one | NOT RUN | |
| Cloud provider with no key: the missing-key copy is clear | NOT RUN | |
| Cloud provider with a fake key: the invalid-key copy is clear | NOT RUN | |
| Cloud provider with a real key: one request succeeds | NOT RUN | |
| Restart after saving a key; no repeated credential prompts | NOT RUN | |

### Wards

| Check | Result | Evidence |
| --- | --- | --- |
| Add a ward and scan output that contains it | NOT RUN | |
| Cliché output shows a cliché-list warning, separate from wards | NOT RUN | |
| The Wards panel says the list is not an AI style check and voice drift is not measured | NOT RUN | |

## Sign-Off

| Release version | macOS result | Windows result | Date | Tester |
| --- | --- | --- | --- | --- |
| 0.4.0-beta.1 | PENDING | PENDING | | |
