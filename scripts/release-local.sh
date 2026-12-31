#!/usr/bin/env bash
# Local release builder — replaces the GitHub Actions release workflow.
#
# GitHub runners never build Grimoire (macOS minutes are 10x, Windows 2x —
# both max out the monthly Actions allowance). Everything happens on the
# release Mac; artifacts are pushed to GitHub with the gh CLI.
#
# Usage:
#   scripts/release-local.sh vX.Y.Z            # test, build, package
#   scripts/release-local.sh vX.Y.Z --publish  # + create the GitHub release
#
# Windows installer: not built by this script. NSIS installers cannot be
# produced on macOS without a cross-compile toolchain. After publishing here,
# check out the tag on a Windows PC and run:
#   scripts/release-windows.ps1 vX.Y.Z -Publish

set -euo pipefail

TAG="${1:-}"
PUBLISH="${2:-}"
if [ -z "$TAG" ]; then
  echo "Usage: $0 vX.Y.Z [--publish]"
  exit 1
fi
cd "$(dirname "$0")/.."

echo "==> 1/5 Test gate (frontend + Rust)"
npm test
(cd src-tauri && cargo test)

echo "==> 2/5 Build universal app (ad-hoc signed)"
# Rust and C code store the path of each source file in the program, and those
# paths hold this Mac's user name. Replace them before anything is compiled.
CARGO_DIR="${CARGO_HOME:-$HOME/.cargo}"
SEP=$'\x1f'
CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$CARGO_DIR=cargo${SEP}--remap-path-prefix=$PWD=grimoire" \
CFLAGS="${CFLAGS:-} -ffile-prefix-map=$CARGO_DIR=cargo" \
  npm run tauri -- build --target universal-apple-darwin --bundles app --ci

APP_DIR="src-tauri/target/universal-apple-darwin/release/bundle/macos"
APP_PATH=$(find "$APP_DIR" -maxdepth 1 -name "*.app" -print -quit)
if [ -z "$APP_PATH" ]; then
  echo "ERROR: No .app found in $APP_DIR"
  exit 1
fi
APP_NAME=$(basename "$APP_PATH" .app)
BIN_PATH="$APP_PATH/Contents/MacOS/$APP_NAME"

echo "==> 3/5 Verify the app is universal"
ARCHS=$(lipo -archs "$BIN_PATH")
echo "Architectures: $ARCHS"
case " $ARCHS " in
  *" arm64 "*) ;;
  *) echo "ERROR: arm64 slice missing"; exit 1 ;;
esac
case " $ARCHS " in
  *" x86_64 "*) ;;
  *) echo "ERROR: x86_64 slice missing, so Intel Macs cannot run this build"; exit 1 ;;
esac

# Do not trust the flags: look for this Mac's paths in the finished program.
if LC_ALL=C grep -aqF -e "$HOME/" -e "$PWD/" "$BIN_PATH"; then
  echo "ERROR: the built program contains a path from this Mac"
  exit 1
fi

echo "==> 4/5 Create DMG with unlock helper"
STAGING="$(mktemp -d)"
cp -R "$APP_PATH" "$STAGING/${APP_NAME}.app"
ln -s /Applications "$STAGING/Applications"

SCRIPT_PATH="$STAGING/Unlock-${APP_NAME}.command"
cat > "$SCRIPT_PATH" << ENDSCRIPT
#!/bin/bash
xattr -dr com.apple.quarantine /Applications/${APP_NAME}.app 2>/dev/null
echo "✅ Gatekeeper quarantine removed."
echo "You can now open ${APP_NAME} from Applications."
open -a "${APP_NAME}" 2>/dev/null
ENDSCRIPT
chmod +x "$SCRIPT_PATH"

RELEASE_DIR="release-assets"
mkdir -p "$RELEASE_DIR"
DMG_NAME="${APP_NAME}_universal.dmg"
hdiutil create -srcfolder "$STAGING" -volname "$APP_NAME" -fs HFS+ -format UDZO -size 50m "$RELEASE_DIR/${DMG_NAME}"
rm -rf "$STAGING"

echo "==> 5/5 Checksums"
shasum -a 256 "$RELEASE_DIR/${DMG_NAME}" > "$RELEASE_DIR/grimoire-dmg-sha256.txt"

echo
echo "Done. Artifacts in $RELEASE_DIR/:"
ls -la "$RELEASE_DIR"

if [ "$PUBLISH" = "--publish" ]; then
  # A tag with a dash (v0.4.0-beta.1) is a prerelease (issue #97).
  PRERELEASE=""
  case "$TAG" in
    *-*) PRERELEASE="--prerelease" ;;
  esac
  echo "==> Publishing $TAG to GitHub"
  git tag -f "$TAG"
  git push origin "refs/tags/$TAG" --force
  gh release create "$TAG" \
    $PRERELEASE \
    --title "Grimoire $TAG" \
    --notes "See the installation instructions in the release assets. \`Grimoire_universal.dmg\` runs on Apple Silicon and Intel Macs: open the DMG, drag the app to Applications, then double-click \`Unlock-Grimoire.command\` in the DMG to remove the Gatekeeper flag.

This build is ad-hoc signed (no Apple Developer account) — the unlock script removes the quarantine flag. Only install it if you trust this project and downloaded it from the official release." \
    "$RELEASE_DIR/${DMG_NAME}" \
    "$RELEASE_DIR/grimoire-dmg-sha256.txt"
  echo "Released $TAG."
else
  echo "Dry run only. Publish with: scripts/release-local.sh $TAG --publish"
fi
