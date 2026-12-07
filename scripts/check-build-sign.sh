#!/bin/bash
# build-specter.sh の署名の段を、ビルドせずに確かめる（--check-sign だけを走らせる）。
# 使い方: scripts/check-build-sign.sh [build-specter.sh のパス]
# 偽の security と codesign は空の一時ディレクトリに置き、PATH の先頭にあることを確かめてから使う。
# 期待どおりでない件があれば 1 で終わる。
set -uo pipefail

BUILD="${1:-$(cd "$(dirname "$0")/.." && pwd)/build-specter.sh}"
[ -x "$BUILD" ] || { echo "build-specter.sh が無い: $BUILD" >&2; exit 2; }
fails=0

run_case() { # 名前 期待（ok|fail） 偽のbinディレクトリ（空なら無し） [env...]
  local name="$1" want="$2" fake="$3" out code
  shift 3
  echo "=== ${name}（期待: ${want}）"
  if [ -n "$fake" ]; then
    out=$(cd "$fake" && env PATH="$fake:$PATH" "$@" "$BUILD" --check-sign 2>&1)
  else
    out=$(env "$@" "$BUILD" --check-sign 2>&1)
  fi
  code=$?
  printf '%s\n' "$out" | sed 's/^/  | /'
  echo "  exit=$code"
  if { [ "$want" = ok ] && [ "$code" -ne 0 ]; } || { [ "$want" = fail ] && [ "$code" -eq 0 ]; }; then
    echo "  => 期待と違う"
    fails=$((fails + 1))
  fi
}

make_fake() { # 名前 中身 → 空の一時ディレクトリに偽のコマンドを置き、そのディレクトリを出す
  local d
  d=$(mktemp -d)
  printf '%s\n' "$2" >"$d/$1"
  chmod +x "$d/$1"
  if [ "$(cd "$d" && PATH="$d:$PATH" command -v "$1")" != "$d/$1" ]; then
    echo "偽の $1 が PATH の先頭に無いので中断する" >&2
    exit 2
  fi
  echo "$d"
}

# 偽のコマンドの中身なので、$ はここで展開しない
# shellcheck disable=SC2016
NO_ID=$(make_fake security '#!/bin/sh
echo "     0 valid identities found"') || exit 2
# shellcheck disable=SC2016
CDHASH=$(make_fake codesign '#!/bin/sh
for a in "$@"; do [ "$a" = "-d" ] && { echo "designated => cdhash H\"0000000000000000000000000000000000000000\""; exit 0; }; done
exec /usr/bin/codesign "$@"') || exit 2
# shellcheck disable=SC2016
NO_OU=$(make_fake codesign '#!/bin/sh
for a in "$@"; do [ "$a" = "-d" ] && { echo "designated => identifier \"x\" and anchor apple generic"; exit 0; }; done
exec /usr/bin/codesign "$@"') || exit 2
# 同じ証明書が2つのキーチェーンにあると、find-identity が同じ行を2回出すことがある
DEVID_REAL=$(security find-identity -v -p codesigning | grep -m1 '"Developer ID Application: ' || true)
DUP=$(make_fake security "#!/bin/sh
echo '$DEVID_REAL'
echo '$DEVID_REAL'
echo '     2 valid identities found'") || exit 2
trap 'rm -rf "$NO_ID" "$CDHASH" "$NO_OU" "$DUP"' EXIT

run_case "存在しない identity を指定" fail "" SPECTER_SIGN_IDENTITY=NoSuchIdentity
run_case "名前の一部だけを指定（部分一致で通さない）" fail "" SPECTER_SIGN_IDENTITY=KOUTA
run_case "Developer ID が1つも無い（偽の security）" fail "$NO_ID"
run_case "署名後の requirement が cdhash（偽の codesign -d）" fail "$CDHASH"
run_case "署名後の requirement に subject.OU が無い（偽の codesign -d）" fail "$NO_OU"
run_case "既定（キーチェーンの Developer ID）" ok ""
run_case "同じ Developer ID が2行出る（偽の security）" ok "$DUP"
DEVID_LINE=$(security find-identity -v -p codesigning | grep -m1 '"Developer ID Application: ' || true)
if [ -n "$DEVID_LINE" ]; then
  DEVID_SHA=$(printf '%s\n' "$DEVID_LINE" | awk '{print $2}')
  DEVID_NAME=$(printf '%s\n' "$DEVID_LINE" | sed -E 's/^[^"]*"(.*)"$/\1/')
  run_case "Developer ID を名前の全体で指定" ok "" "SPECTER_SIGN_IDENTITY=$DEVID_NAME"
  run_case "Developer ID を SHA-1 で指定" ok "" "SPECTER_SIGN_IDENTITY=$DEVID_SHA"
fi
run_case "ad-hoc を明示（SPECTER_SIGN_IDENTITY=-）" ok "" SPECTER_SIGN_IDENTITY=-

echo "期待と違った件数: $fails"
[ "$fails" -eq 0 ]
