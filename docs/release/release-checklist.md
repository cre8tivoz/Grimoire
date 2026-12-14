# Release Checklist

> _Scoped to the macOS unsigned-DMG release path. The Windows release path (NSIS `.exe`) is tracked in [README](../../README.md)._

Use this checklist for each GitHub release.

## Before Tagging

- [ ] `npm install` has been run with a clean lockfile.
- [ ] `npm run verify` passes.
- [ ] `npm run package:mac` creates a DMG.
- [ ] `hdiutil verify <dmg>` passes.
- [ ] `docs/qa/release-qa.md` has current evidence.
- [ ] README install instructions match the release artifact.
- [ ] Release notes carry the unsigned warning below, word for word.
- [ ] Known limitations are listed honestly.

## Unsigned Release Notes

Every release is unsigned. Include this text in every release note:

```text
This DMG is unsigned and not notarized. macOS will block the first launch. To open Grimoire, drag it to Applications, try to open it once, then go to System Settings > Privacy & Security and choose Open Anyway. If macOS says the app is damaged, double-click Unlock-Grimoire.command in the DMG, or run: xattr -dr com.apple.quarantine /Applications/Grimoire.app
Only install if you trust this project and downloaded the DMG from the official GitHub release.
```

The `spctl` result for the artifact is `rejected` / `source=no usable signature`. That is the expected result for an ad-hoc signed build. Do not block the release on it.

## Tag And Release

Grimoire stays on the pre-release channel until 1.0. A tag with a dash
(`v0.4.0-beta.1`) publishes as a prerelease; a plain tag (`v1.0.0`) publishes as
the latest release. Use a dash tag for now.

```bash
git tag v0.4.0-beta.1
git push origin v0.4.0-beta.1
```

The release workflow should create a draft release with Apple Silicon and Intel DMGs plus SHA-256 checksums attached.

## Clean Install Smoke Test

- [ ] Download the DMG from the GitHub release.
- [ ] Open the DMG.
- [ ] Drag Grimoire to Applications.
- [ ] Launch from Finder.
- [ ] Complete or replay onboarding.
- [ ] Edit title/body.
- [ ] Confirm save state reaches saved.
- [ ] Export Markdown.
- [ ] Export project JSON.
- [ ] Confirm exports contain no secrets.
- [ ] If Ollama is installed, refresh models and run one Co-Writer request.

## Promote Release

- [ ] Draft release has correct version.
- [ ] DMG artifact is attached.
- [ ] SHA-256 checksum is attached or included.
- [ ] Install warning says the build is unsigned and gives the Open Anyway and `xattr` steps.
- [ ] Release is published.
