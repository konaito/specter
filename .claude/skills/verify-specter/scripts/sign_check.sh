#!/bin/bash
# 入れた Specter.app の署名を確かめ、証拠を OUT に残す。窓は開かない。
# 使い方: sign_check.sh [APP] [OUT]
#   APP 省略時 ~/Applications/Specter.app
#   OUT 省略時 <本体の checkout>/artifacts/sign-check/<時刻>/
# 終了コード: 落ちた判定の数（0 なら全部通った）
set -uo pipefail
APP="${1:-$HOME/Applications/Specter.app}"
here="$(cd "$(dirname "$0")" && pwd)"
main_checkout="$(cd "$here" && dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
OUT="${2:-$main_checkout/artifacts/sign-check/$(date +%Y%m%d-%H%M%S)}"
TEAM="${SPECTER_TEAM_ID:-T79674CM55}"
mkdir -p "$OUT"
fail=0
check() { # 名前 判定(0/1)
  if [ "$2" = 0 ]; then echo "OK   $1" | tee -a "$OUT/checks.txt"
  else echo "FAIL $1" | tee -a "$OUT/checks.txt"; fail=$((fail+1)); fi
}

codesign --verify --deep --strict --verbose=2 "$APP" > "$OUT/verify.txt" 2>&1
check "codesign --verify --deep --strict" $?

codesign -dvvv "$APP" > "$OUT/dvvv.txt" 2>&1
grep -q "^TeamIdentifier=$TEAM\$" "$OUT/dvvv.txt"; check "TeamIdentifier=$TEAM" $?

codesign -d -r- "$APP" 2>&1 | grep '^designated' > "$OUT/designated.txt"
! grep -q cdhash "$OUT/designated.txt" && grep -q "identifier \"jp.fybe.specter\"" "$OUT/designated.txt" \
  && grep -q "leaf\[subject.OU\] = $TEAM" "$OUT/designated.txt"
check "designated に cdhash が無く identifier と team で決まる" $?

grep '^CDHash=' "$OUT/dvvv.txt" > "$OUT/cdhash.txt"

# 入れ子のコード。全部同じ team で、hardened runtime が付いていること。
: > "$OUT/nested.txt"
SP="$APP/Contents/Frameworks/Sparkle.framework"
for p in "$SP" "$SP"/Versions/B/XPCServices/*.xpc "$SP/Versions/B/Autoupdate" "$SP/Versions/B/Updater.app"; do
  [ -e "$p" ] || continue
  info=$(codesign -dvv "$p" 2>&1)
  team=$(printf '%s\n' "$info" | sed -n 's/^TeamIdentifier=//p')
  flags=$(printf '%s\n' "$info" | sed -n 's/^CodeDirectory .*flags=\([^ ]*\).*/\1/p')
  echo "${p#$APP/}	team=$team	flags=$flags" >> "$OUT/nested.txt"
  [ "$team" = "$TEAM" ] && [[ "$flags" == *runtime* ]]; check "nested ${p#$APP/}" $?
done

codesign -d --entitlements - --xml "$APP" > "$OUT/entitlements.plist" 2>/dev/null
plutil -p "$OUT/entitlements.plist" > "$OUT/entitlements.txt" 2>&1

# LaunchServices に jp.fybe.specter で登録された .app が APP だけであること
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -dump \
  | awk '/^path:/{p=$0} /jp.fybe.specter/{print p}' | sort -u > "$OUT/lsregister.txt"
[ "$(wc -l < "$OUT/lsregister.txt" | tr -d ' ')" = 1 ] && grep -qF "$APP " "$OUT/lsregister.txt"
check "LaunchServices の登録が $APP だけ" $?

echo "fail=$fail" >> "$OUT/checks.txt"
echo "[sign-check] evidence: $OUT  fail=$fail" >&2
exit "$fail"
