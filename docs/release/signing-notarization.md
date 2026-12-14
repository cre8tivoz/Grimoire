# Unsigned macOS Install

> _Scoped to the macOS unsigned-DMG release path. The Windows installer path (NSIS `.exe`) is covered in [README](../../README.md#windows)._
>
> The file name is historical. Grimoire ships unsigned builds only, so this page describes that path and nothing else.

## Status: Signing Is Out Of Scope

Grimoire has no Apple Developer account. Signing and notarization will not happen.

Do not ask for these, and do not open a task for them:

- a Developer ID certificate
- an Apple Team ID
- notarization credentials
- CI signing secrets

The macOS build is **ad-hoc signed**. That is enough for the app to run on this Mac. It is not enough to pass Gatekeeper for a downloaded file, so each user clears the quarantine flag one time. The steps below do that.

## Build

Local single-arch build:

```bash
npm run package:mac
```

This writes a DMG to:

```text
src-tauri/target/release/bundle/dmg/Grimoire_<version>_<arch>.dmg
```

Release build (universal, via the tag workflow):

```bash
npm run tauri -- build --target universal-apple-darwin --bundles app --ci
```

The release job then packs the `.app`, an `Applications` shortcut and the unlock helper into this file:

```text
src-tauri/target/release/bundle/dmg/Grimoire_universal.dmg
```

The job also writes `grimoire-dmg-sha256.txt`.

## What The User Sees

The download works. The first launch does not. macOS shows a dialog that says the app cannot be opened because Apple cannot check it for malicious software, or that the app is damaged. This is normal for an ad-hoc signed app that came from the internet.

## Install Steps

1. Download `Grimoire_universal.dmg` from the latest [GitHub release](https://github.com/cre8tivoz/Grimoire/releases).
2. Open the DMG.
3. Drag **Grimoire** to the **Applications** folder.
4. Try to open Grimoire from Applications. macOS blocks it once.
5. Open **System Settings > Privacy & Security**.
6. Find the line about Grimoire near the bottom of the Security section.
7. Click **Open Anyway**.
8. Confirm with Touch ID or your password.
9. Open Grimoire again from Applications.

The app opens now, and later launches work as normal.

### Fallback 1: the unlock helper in the DMG

The DMG holds a file named **Unlock-Grimoire.command**. Double-click it after step 3. It removes the quarantine flag from `/Applications/Grimoire.app` and then opens the app.

Gatekeeper can block the helper too. If that happens, use Fallback 2.

### Fallback 2: remove the quarantine flag by hand

Run this once after you move the app to Applications:

```bash
xattr -dr com.apple.quarantine /Applications/Grimoire.app
open -a Grimoire
```

If you see "Operation not permitted", the path is wrong or the app is not in `/Applications` yet.

## Check The Artifact

Check the disk image itself:

```bash
hdiutil verify src-tauri/target/release/bundle/dmg/Grimoire_universal.dmg
```

Check the signature state. For an ad-hoc signed app this shows no authority:

```bash
codesign -dv /Applications/Grimoire.app
spctl -a -vvv /Applications/Grimoire.app
```

Expected `spctl` result for this release path:

```text
rejected
source=no usable signature
```

`rejected` is the documented, correct result here. Do not treat it as a build failure, and do not try to fix it with a certificate.

## If macOS Says "Damaged And Can't Be Opened"

The quarantine flag is still set. Run Fallback 2. On macOS 15 and later you can also open **System Settings > Privacy & Security**, scroll to Security, and click **Open Anyway** there.
