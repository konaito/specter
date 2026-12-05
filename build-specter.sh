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

# 署名。ad-hoc だと designated requirement が cdhash になり、ビルドのたびに
# TCC（画面収録など）の許可が外れる。Developer ID で署名して、requirement を
# identifier と team で決まる形にする。
# SPECTER_SIGN_IDENTITY で identity（名前か SHA-1）を上書きできる。"-" で ad-hoc。
identities=$(security find-identity -v -p codesigning 2>/dev/null || true)
SIGN_ID="${SPECTER_SIGN_IDENTITY:-}"
if [ -z "$SIGN_ID" ]; then
  SIGN_ID=$(printf '%s\n' "$identities" | awk '/"Developer ID Application: /{print $2; exit}')
fi
if [ -n "$SIGN_ID" ] && [ "$SIGN_ID" != "-" ] && ! printf '%s\n' "$identities" | grep -qF -- "$SIGN_ID"; then
  echo "警告: 署名の identity が見つからない: $SIGN_ID" >&2
  SIGN_ID=""
fi
if [ -z "$SIGN_ID" ] || [ "$SIGN_ID" = "-" ]; then
  [ "$SIGN_ID" = "-" ] || echo "警告: Developer ID が無いので ad-hoc で署名する。ビルドのたびに TCC の許可が外れる" >&2
  SIGN_ID="-"
fi

# 内側から順に署名する。entitlements は各コードの今の値を保ち、hardened runtime を付ける。
sign() {
  codesign --force --sign "$SIGN_ID" --timestamp=none --options runtime \
    --preserve-metadata=entitlements "$1"
}
SPARKLE="$OUT/Contents/Frameworks/Sparkle.framework"
if [ -d "$SPARKLE" ]; then
  for p in "$SPARKLE"/Versions/B/XPCServices/*.xpc \
           "$SPARKLE/Versions/B/Autoupdate" \
           "$SPARKLE/Versions/B/Updater.app" \
           "$SPARKLE"; do
    if [ -e "$p" ]; then sign "$p"; fi
  done
fi
# Sparkle 以外の framework と dylib（今は無いが、増えたときのため）
find "$OUT/Contents/Frameworks" -maxdepth 1 \( -name '*.framework' -o -name '*.dylib' \) \
  ! -name Sparkle.framework 2>/dev/null | while read -r p; do sign "$p"; done
sign "$OUT"
echo "signed with: $SIGN_ID"
codesign -d -r- "$OUT" 2>&1 | grep '^designated'

for k in CFBundleIdentifier CFBundleName CFBundleDisplayName; do
  printf '%s = %s\n' "$k" "$(/usr/libexec/PlistBuddy -c "Print :$k" "$OUT/Contents/Info.plist")"
done

if [ "${1:-}" = "--install" ]; then
  mkdir -p "$HOME/Applications"
  rm -rf "$HOME/Applications/Specter.app"
  cp -R "$OUT" "$HOME/Applications/Specter.app"
  echo "installed: $HOME/Applications/Specter.app"
fi

# ビルド途中の .app を LaunchServices の登録から外す。jp.fybe.specter の .app が
# 複数登録されていると、システム設定（画面収録など）の一覧で名前が Ghostty と出る。
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
for app in "$PWD/$SRC" "$PWD/$OUT" "$PWD"/macos/build/*/Ghostty.app; do
  if [ -d "$app" ]; then "$LSREGISTER" -u "$app" 2>/dev/null || true; fi
done
if [ "${1:-}" = "--install" ]; then
  "$LSREGISTER" -f "$HOME/Applications/Specter.app"
fi
