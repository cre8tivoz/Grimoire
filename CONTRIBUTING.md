# Contributing

Thanks for helping improve Grimoire.

## Local Setup

Requirements:

- Node.js 22.22.2+ (22.x), 24.15+ (24.x), or 26+ and npm
- Rust 1.89+ with `cargo`
- Tauri macOS prerequisites (Xcode Command Line Tools)

Install dependencies:

```bash
npm install
```

Run the desktop app:

```bash
npm run tauri dev
```

Build a local macOS DMG:

```bash
npm run tauri build
```

Run checks before committing:

```bash
npm run build    # frontend type-check + build
cargo check      # Rust backend
```

## Development Notes

- Keep Grimoire local-first by default. No telemetry, no analytics.
- The Grimoire Vault lives inside the `.grimoire` project bundle — never write to external or random paths on the user's machine.
- "Palace" is legacy terminology from the Codex genesis sprints. All new code uses "Vault" (`GrimoireVault`, `VaultWingNode`, `db_get_vault_tree`, etc.).
- Do not store API keys in SQLite, project exports, logs, or screenshots.
- Keep cloud providers user-owned-key only and behind explicit disclosure.
- Add focused Rust tests for pure helpers and provider request builders.
- Update docs when changing user-facing behavior.

## Project Creation Lock

A create claim is an OS file lock (`fs2`) on `.creating.lock` inside the
project folder. The file holds no data. The lock is the fence between two
creators, and it ends when the owning process closes the file. These limits
are known and accepted (#114, #115):

- **Network shares.** File locks are advisory. SMB, NFS and some NAS mounts do
  not pass locks between machines, or ignore them. Two machines can claim the
  same folder. The usual result is one extra empty project.
- **A deleted lock file.** The fence is the file itself. If someone removes it
  while a creation runs, a second creator makes a new file and claims the same
  folder. Both then write one empty project.
- **An upgrade between versions.** A build that still uses the old 60-second
  stale rule takes over an unlocked lock file, and it removes the file when it
  releases. During an upgrade, an older and a newer Grimoire can both claim one
  unfinished folder.

The create path writes one empty project, and the normal case is one creator
on one machine. These limits are low severity for that reason.

## Pull Requests

Branch pattern: `sprintN/description` → PR → review → merge. No direct pushes to `main`.

Before opening a pull request, run:

```bash
npm run build && cargo check
```

For release or packaging changes, also run:

```bash
npm run tauri build
```

Include a short note about what you tested manually.
