#!/bin/bash
# Specter（Ghostty の改名版）をビルドして macos/build/Specter.app を作る。
# 使い方: ./build-specter.sh [--install | --check-sign | --clean-ls]
#   --install     ビルドしたあと ~/Applications/Specter.app に置く
#   --check-sign  署名の identity を決めて試しの署名と requirement の確認だけ行い、ビルドせずに終わる
#   --clean-ls    LaunchServices に残った jp.fybe.specter の古い登録を外して確かめるだけ行い、ビルドせずに終わる
set -euo pipefail
cd "$(dirname "$0")"

MODE="${1:-}"
case "$MODE" in
  "" | --install | --check-sign | --clean-ls) ;;
  *) echo "使い方: $0 [--install | --check-sign | --clean-ls]" >&2; exit 2 ;;
esac

# ---- LaunchServices の登録 ----
# jp.fybe.specter の .app が ~/Applications/Specter.app 以外にも登録されていると、macOS が
# そちらの名前を使うことがある。ビルド途中の macos/build/ReleaseLocal/Ghostty.app が残っていたため、
# システム設定の一覧や「ログイン項目とバックグラウンド」のダイアログに Ghostty と出ていた（2026-12-11）。
# ビルドの終わりに -u で外していたが、後から登録し直されていた（何が登録したかは未確認）。
# ビルド途中の Ghostty.app は Specter.app へ mv して残さず、登録は dump から拾って外す。
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
INSTALLED="$HOME/Applications/Specter.app"

specter_ls_paths() { # LaunchServices に jp.fybe.specter として登録されている .app のパスを1行ずつ出す
  "$LSREGISTER" -dump 2>/dev/null | awk '
    /^-{20,}/ { p = "" }
    /^path:/ { sub(/^path: +/, ""); sub(/ \(0x[0-9a-f]+\)$/, ""); p = $0 }
    /^identifier: +jp\.fybe\.specter$/ { if (p != "") print p }' | sort -u
}

clean_ls() { # ~/Applications/Specter.app 以外の登録を外し、残っていれば 1 を返す
  local p left
  while IFS= read -r p; do
    [ -n "$p" ] && [ "$p" != "$INSTALLED" ] || continue
    "$LSREGISTER" -u "$p" 2>/dev/null || true
    echo "LaunchServices の登録を外した: $p"
  done < <(specter_ls_paths)
  if [ -d "$INSTALLED" ]; then "$LSREGISTER" -f "$INSTALLED"; fi
  left=$(specter_ls_paths | grep -vxF "$INSTALLED" || true)
  if [ -n "$left" ]; then
    echo "エラー: jp.fybe.specter の登録が ${INSTALLED} 以外に残っている:" >&2
    printf '  %s\n' "$left" >&2
    return 1
  fi
  echo "LaunchServices の jp.fybe.specter: $(specter_ls_paths | tr '\n' ' ')"
}

if [ "$MODE" = "--clean-ls" ]; then
  clean_ls
  exit $?
fi

# ---- 署名の identity を決める（重いビルドより前）----
# ad-hoc だと designated requirement が cdhash になり、ビルドのたびに TCC（画面収録、
# アクセシビリティなど）の許可が外れる。Developer ID で署名して、requirement を
# identifier と team で決まる形にする。identity が見つからなければビルドせずに止まる。
# SPECTER_SIGN_IDENTITY で identity（引用符の中の名前か SHA-1）を指定できる。
# "-" を指定したときだけ ad-hoc で署名する。

sign_fail() {
  {
    echo "エラー: $1"
    echo "ビルドを止めた。直し方:"
    echo "  - キーチェーンがロックされていれば外す: security unlock-keychain ~/Library/Keychains/login.keychain-db"
    echo "  - 証明書が無ければ、Developer ID Application の証明書と秘密鍵をログインキーチェーンに入れる"
    echo "    （Xcode の Settings > Accounts > Manage Certificates、または developer.apple.com）"
    echo "  - TCC の許可が外れてよいときだけ、SPECTER_SIGN_IDENTITY=- で ad-hoc を明示する"
    echo "  使える identity の一覧: security find-identity -v -p codesigning"
  } >&2
  exit 1
}

# find-identity の行（ 2) <SHA-1> "名前"）を「SHA-1<TAB>名前」にする。
# 同じ証明書が複数のキーチェーンにあると同じ行が出るので、重なりを除く
list_identities() {
  security find-identity -v -p codesigning 2>/dev/null |
    sed -nE 's/^ *[0-9]+\) ([0-9A-Fa-f]{40}) "(.*)"$/\1	\2/p' | sort -u || true
}

SIGN_ID=""     # codesign に渡す値（SHA-1 か "-"）
SIGN_NAME=""   # 表示用の名前
SIGN_TEAM=""   # Developer ID のときのチーム ID
resolve_sign_identity() {
  local want="${SPECTER_SIGN_IDENTITY:-}" ids matches n
  if [ "$want" = "-" ]; then
    SIGN_ID="-"
    SIGN_NAME="ad-hoc"
    echo "警告: SPECTER_SIGN_IDENTITY=- なので ad-hoc で署名する。designated requirement が cdhash になり、" >&2
    echo "      インストールし直すたびに TCC（画面収録、アクセシビリティなど）の許可が外れる" >&2
    return
  fi
  ids=$(list_identities)
  if [ -n "$want" ]; then
    matches=$(printf '%s\n' "$ids" | awk -F'\t' -v w="$want" \
      'NF == 2 && (toupper($1) == toupper(w) || $2 == w)')
    [ -n "$matches" ] || sign_fail "SPECTER_SIGN_IDENTITY に指定した identity が見つからない: $want"
  else
    matches=$(printf '%s\n' "$ids" | awk -F'\t' 'NF == 2 && index($2, "Developer ID Application: ") == 1')
    [ -n "$matches" ] || sign_fail "署名に使える Developer ID Application の identity が見つからない"
  fi
  n=$(printf '%s\n' "$matches" | wc -l | tr -d ' ')
  if [ "$n" != 1 ]; then
    sign_fail "identity が ${n} 件に当たって1つに決まらない。SPECTER_SIGN_IDENTITY に SHA-1 で指定する:
$matches"
  fi
  SIGN_ID=$(printf '%s\n' "$matches" | cut -f1)
  SIGN_NAME=$(printf '%s\n' "$matches" | cut -f2)
  case "$SIGN_NAME" in
    "Developer ID Application: "*"("*")")
      SIGN_TEAM="${SIGN_NAME##*(}"
      SIGN_TEAM="${SIGN_TEAM%)}"
      ;;
  esac
}

# 内側から順に署名する。entitlements は各コードの今の値を保ち、hardened runtime を付ける。
sign() {
  codesign --force --sign "$SIGN_ID" --timestamp=none --options runtime \
    --preserve-metadata=entitlements "$1"
}

# 署名したコードの designated requirement を確かめる。cdhash で決まる形なら止める。
check_designated() {
  local dr
  dr=$(codesign -d -r- "$1" 2>&1 | grep -E '^(# )?designated => ' || true)
  if [ -z "$dr" ]; then
    echo "エラー: designated requirement を読めない: $1" >&2
    return 1
  fi
  if [ "$SIGN_ID" = "-" ]; then
    echo "警告: ad-hoc なので requirement は cdhash で決まる: $dr" >&2
    return 0
  fi
  case "$dr" in
    *cdhash*)
      echo "エラー: designated requirement に cdhash が入っている（TCC の許可が外れる）: $dr" >&2
      return 1
      ;;
  esac
  if [ -n "$SIGN_TEAM" ] && ! printf '%s\n' "$dr" | grep -qF "certificate leaf[subject.OU] = $SIGN_TEAM"; then
    echo "エラー: designated requirement にチーム ID（subject.OU = ${SIGN_TEAM}）が無い: $dr" >&2
    return 1
  fi
  printf '%s\n' "$dr"
}

resolve_sign_identity
echo "署名の identity: $SIGN_NAME ($SIGN_ID)"

# キーチェーンのロックなどで署名できないことを、ビルドの前に小さいファイルで見つける
PREFLIGHT_DIR=$(mktemp -d)
trap 'rm -rf "$PREFLIGHT_DIR"' EXIT
cp /usr/bin/true "$PREFLIGHT_DIR/specter-sign-check"
if ! sign "$PREFLIGHT_DIR/specter-sign-check" 2>"$PREFLIGHT_DIR/err"; then
  cat "$PREFLIGHT_DIR/err" >&2
  sign_fail "試しの署名に失敗した: $SIGN_NAME"
fi
check_designated "$PREFLIGHT_DIR/specter-sign-check" >/dev/null ||
  sign_fail "試しの署名の designated requirement が想定と違う: $SIGN_NAME"
echo "試しの署名: OK"

if [ "$MODE" = "--check-sign" ]; then
  exit 0
fi

# ---- ビルド ----
zig build -Doptimize=ReleaseFast -Demit-macos-app=false

(cd macos && env -i HOME="$HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin \
  xcodebuild -project Ghostty.xcodeproj -scheme Ghostty -configuration ReleaseLocal \
  SYMROOT="$PWD/build" build | tail -3)

SRC=macos/build/ReleaseLocal/Ghostty.app
OUT=macos/build/Specter.app
[ -d "$SRC" ] || { echo "ビルド成果物がない: $SRC" >&2; exit 1; }
rm -rf "$OUT"
# cp でなく mv にして、名前が Ghostty の .app をディスクに残さない（上の LaunchServices の説明）
mv "$SRC" "$OUT"

# Xcode が CFBundleName を PRODUCT_NAME（Ghostty）で上書きするので、後から直す
/usr/libexec/PlistBuddy -c "Set :CFBundleName Specter" "$OUT/Contents/Info.plist"

# アプリアイコンを色反転版（macos/Specter.icns）にする。
# CFBundleIconName があると Assets.car 内の元アイコンが優先されるので消す。
cp macos/Specter.icns "$OUT/Contents/Resources/Ghostty.icns"
/usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "$OUT/Contents/Info.plist" 2>/dev/null || true

# どのコミットから作ったかを Info.plist に書く（署名より前に書かないと署名が壊れる）。
# GhosttyCommit は About の表示に使われる短い形、SpecterCommit は完全な形。
# 追跡しているファイルに変更があれば SpecterDirty を true にする（specter update は汚れた checkout ではビルドしない）。
COMMIT=$(git rev-parse HEAD)
if git diff --quiet HEAD -- 2>/dev/null; then DIRTY=false; else DIRTY=true; fi
PLIST="$OUT/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :GhosttyCommit ${COMMIT:0:9}" "$PLIST"
for kv in "SpecterCommit string $COMMIT" "SpecterDirty bool $DIRTY" \
          "SpecterBuiltAt string $(date -u +%Y-%m-%dT%H:%M:%SZ)"; do
  set -- $kv
  /usr/libexec/PlistBuddy -c "Delete :$1" "$PLIST" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Add :$1 $2 $3" "$PLIST"
done

# ---- 署名（identity は最初に決めた SIGN_ID）----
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
echo "signed with: $SIGN_NAME ($SIGN_ID)"
check_designated "$OUT" || { echo "エラー: 署名の確認に失敗したのでインストールしない" >&2; exit 1; }

for k in CFBundleIdentifier CFBundleName CFBundleDisplayName GhosttyCommit SpecterCommit SpecterDirty; do
  printf '%s = %s\n' "$k" "$(/usr/libexec/PlistBuddy -c "Print :$k" "$OUT/Contents/Info.plist")"
done

if [ "$MODE" = "--install" ]; then
  mkdir -p "$HOME/Applications"
  rm -rf "$HOME/Applications/Specter.app"
  cp -R "$OUT" "$HOME/Applications/Specter.app"
  echo "installed: $HOME/Applications/Specter.app"
fi

# ビルド途中の .app の登録を外す（上の LaunchServices の説明）。--install でないときは
# ~/Applications/Specter.app も入れ替えていないので、残っている登録の確認だけ失敗にしない
if [ "$MODE" = "--install" ]; then
  clean_ls
else
  clean_ls || echo "警告: LaunchServices の登録が残っている。./build-specter.sh --clean-ls で外す" >&2
fi
