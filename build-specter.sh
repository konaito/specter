#!/bin/bash
# Specter（Ghostty の改名版）をビルドして macos/build/Specter.app を作る。
# 使い方: ./build-specter.sh [--install]   --install で ~/Applications/Specter.app に置く
set -euo pipefail
cd "$(dirname "$0")"

zig build -Doptimize=ReleaseFast -Demit-macos-app=false

(cd macos && env -i HOME="$HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin \
  xcodebuild -project Ghostty.xcodeproj -scheme Ghostty -configuration ReleaseLocal \
  SYMROOT="$PWD/build" build | tail -3)

SRC=macos/build/ReleaseLocal/Ghostty.app
OUT=macos/build/Specter.app
[ -d "$SRC" ] || { echo "ビルド成果物がない: $SRC" >&2; exit 1; }
rm -rf "$OUT"
cp -R "$SRC" "$OUT"

# Xcode が CFBundleName を PRODUCT_NAME（Ghostty）で上書きするので、後から直す
/usr/libexec/PlistBuddy -c "Set :CFBundleName Specter" "$OUT/Contents/Info.plist"

# アプリアイコンを色反転版（macos/Specter.icns）にする。
# CFBundleIconName があると Assets.car 内の元アイコンが優先されるので消す。
cp macos/Specter.icns "$OUT/Contents/Resources/Ghostty.icns"
/usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "$OUT/Contents/Info.plist" 2>/dev/null || true

codesign --force --sign - --preserve-metadata=entitlements,requirements,flags,runtime "$OUT"

for k in CFBundleIdentifier CFBundleName CFBundleDisplayName; do
  printf '%s = %s\n' "$k" "$(/usr/libexec/PlistBuddy -c "Print :$k" "$OUT/Contents/Info.plist")"
done

if [ "${1:-}" = "--install" ]; then
  mkdir -p "$HOME/Applications"
  rm -rf "$HOME/Applications/Specter.app"
  cp -R "$OUT" "$HOME/Applications/Specter.app"
  echo "installed: $HOME/Applications/Specter.app"
fi
