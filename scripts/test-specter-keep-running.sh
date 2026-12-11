#!/bin/bash
# 再起動しないまま specter update を続けて走らせても、動いている Specter.app の bundle を消さないことを確かめる。
# 入れ先は一時ディレクトリ。ビルドは偽物で、いまのアプリの写しに SpecterCommit を書き、
# bundle ID を試験用（jp.fybe.specter.verify750）に変えて ad-hoc で署名する。
#  1. update で入れ、その .app を open -g -n で背面に起動する
#  2. 再起動せずに update を2回走らせる（SPECTER_FORCE=1 で同じコミットを入れ直す）
#  3. 動いているプロセスの実行ファイル（起動したときの inode）が previous に残っている
#  4. specter status が、前の版が動いていることを出す
#  5. 入っている版も起動して両方動いているときは、何も消さずに終了コード 1 で止まる
#  6. 試験用のアプリを止めた後の update では、previous がいつもどおり入れ替わる（previous に固定されたままにならない）
#  7. 試験用のアプリが前面に出ていない（本人が前面を切り替えることはあるので、開始時と終了時の一致は見ない）
# 試験用のプロセスは pid で止め、LaunchServices の登録を外す。KEEP=1 なら一時ディレクトリを残す。
#
#   SPECTER_TEST_APP_SRC   写すアプリ。既定 ~/Applications/Specter.app（読むだけ）
#   SPECTER_TEST_REF       ビルドする ref。既定 origin/<いまのブランチ>（この repo を file:// で clone する）
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SPECTER="$HERE/specter"
SRC_APP="${SPECTER_TEST_APP_SRC:-$HOME/Applications/Specter.app}"
TEST_BUNDLE_ID=jp.fybe.specter.verify750
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
REPO_GIT="$(cd "$HERE" && cd "$(git rev-parse --git-common-dir)" && pwd -P)"
REF="${SPECTER_TEST_REF:-origin/$(git -C "$HERE" branch --show-current)}"

[ -d "$SRC_APP" ] || { echo "FAIL: 写すアプリが無い: $SRC_APP" >&2; exit 1; }
T=$(cd "$(mktemp -d /tmp/specter-keep-running.XXXXXX)" && pwd -P)
PID=""
PID2=""
front_name() { lsappinfo info -only bundleid "$(lsappinfo front)" 2>/dev/null | sed -nE 's/.*"(.*)".*/\1/p'; }
stop_pid() {
  kill "$1"
  for _ in $(seq 1 20); do kill -0 "$1" 2>/dev/null || break; perl -e 'select(undef,undef,undef,0.25)'; done
  if kill -0 "$1" 2>/dev/null; then kill -9 "$1"; fi
}
cleanup() {
  local rc=$?
  if [ -n "$PID2" ] && kill -0 "$PID2" 2>/dev/null; then stop_pid "$PID2"; echo "後片付け: 試験用のアプリ pid $PID2 を止めた"; fi
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill "$PID"
    for _ in $(seq 1 20); do kill -0 "$PID" 2>/dev/null || break; perl -e 'select(undef,undef,undef,0.25)'; done
    kill -0 "$PID" 2>/dev/null && kill -9 "$PID"
    echo "後片付け: 試験用のアプリ pid $PID を止めた"
  fi
  local b
  for b in "$T/Applications/Specter.app" "$T/home/update/previous/Specter.app" "$T"/Applications/.Specter.app.staging-*; do
    [ -e "$b" ] && "$LSREGISTER" -u "$b" 2>/dev/null || true
  done
  echo "後片付け: LaunchServices に残った試験用の登録: $("$LSREGISTER" -dump | grep -c "$T" || true) 件"
  [ -n "${KEEP:-}" ] && echo "一時ディレクトリを残した: $T" || rm -rf "$T"
  echo "前面（開始時）: ${FRONT_BEFORE:-}  前面（終了時）: $(front_name)"
  exit "$rc"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
FRONT_BEFORE=$(front_name)
check_front() {
  local f; f=$(front_name)
  echo "前面（${1}）: $f"
  [ "$f" != "$TEST_BUNDLE_ID" ] || fail "試験用のアプリが前面に出た（${1}）"
}

# 偽のビルド: release の checkout の HEAD を SpecterCommit に書いたアプリの写しを macos/build に置く
mkdir -p "$T/stub" "$T/cfg"
cat >"$T/stub/fake-build.sh" <<EOF
#!/bin/bash
set -euo pipefail
out=macos/build/Specter.app
rm -rf "\$out"; mkdir -p macos/build
cp -R "$SRC_APP" "\$out"
pl="\$out/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $TEST_BUNDLE_ID" "\$pl"
for k in SpecterCommit SpecterDirty; do /usr/libexec/PlistBuddy -c "Delete :\$k" "\$pl" 2>/dev/null || true; done
/usr/libexec/PlistBuddy -c "Add :SpecterCommit string \$(git rev-parse HEAD)" "\$pl"
/usr/libexec/PlistBuddy -c "Add :SpecterDirty bool false" "\$pl"
codesign --force --deep --sign - "\$out"
EOF
chmod +x "$T/stub/fake-build.sh"
echo '{"mcpServers":{"specter-agents":{"command":"bun","args":["run","/nonexistent/agents-mcp/src/index.ts"]}}}' >"$T/cfg/test.claude.json"

export SPECTER_HOME="$T/home" SPECTER_APP_DIR="$T/Applications" \
  SPECTER_REPO_URL="file://$REPO_GIT" SPECTER_UPSTREAM_URL="file://$REPO_GIT" SPECTER_REF="$REF" \
  SPECTER_BUILD_CMD="$T/stub/fake-build.sh" SPECTER_CLAUDE_CONFIGS="$T/cfg/test.claude.json" \
  SPECTER_SKIP_UPSTREAM=1 SPECTER_CLI_LINK="$T/bin/specter"
APP="$T/Applications/Specter.app"
PREV="$T/home/update/previous/Specter.app"
echo "前面（開始時）: $FRONT_BEFORE"
echo "一時ディレクトリ: $T  ref: $REF"

echo "== 1. 入れて、背面で起動する"
"$SPECTER" update | sed "s#$T#\$T#g"
[ -d "$APP" ] || fail "入れた $APP が無い"
open -g -n "$APP"
for _ in $(seq 1 40); do
  PID=$(ps -axo pid=,comm= | awk -v e="$APP/Contents/MacOS/ghostty" '$2 == e && !p {print $1; p = 1}')
  [ -n "$PID" ] && break; perl -e 'select(undef,undef,undef,0.25)'
done
[ -n "$PID" ] || fail "試験用のアプリが起動しない"
INODE=$(stat -f %i "$APP/Contents/MacOS/ghostty")
echo "起動した: pid $PID  実行ファイルの inode $INODE"
check_front "起動の後"

echo "== 2. 再起動せずに update を2回走らせる"
for n in 1 2; do
  echo "-- update $n 回目"
  SPECTER_FORCE=1 "$SPECTER" update | sed "s#$T#\$T#g"
  kill -0 "$PID" 2>/dev/null || fail "試験用のアプリが止まった（update $n 回目の後）"
  check_front "update $n 回目の後"
done

echo "== 3. 動いているプロセスの bundle が残っている"
exe=$(lsof -a -p "$PID" -d txt -Fn | sed -n 's/^n//p' | grep '/Contents/MacOS/ghostty$' | head -1 || true)
echo "lsof が出す実行ファイル: ${exe/#$T/\$T}"
[ -f "$PREV/Contents/MacOS/ghostty" ] || fail "previous が無い: $PREV"
got=$(stat -f %i "$PREV/Contents/MacOS/ghostty")
echo "previous の実行ファイルの inode: ${got}（起動したときは ${INODE}）"
[ "$got" = "$INODE" ] || fail "動いているプロセスの bundle が previous に無い（消された）"
[ -f "$exe" ] && [ "$(stat -f %i "$exe")" = "$INODE" ] || fail "動いているプロセスの実行ファイルがディスクに無い"
echo "OK: 動いている bundle は ${PREV/#$T/\$T} に残っている"

echo "== 4. specter status が残した版を出す"
st=$("$SPECTER" status | sed "s#$T#\$T#g")
echo "$st"
grep -q "pid $PID" <<<"$st" || fail "status に試験用のアプリ（pid ${PID}）が出ない"
grep -q "previous/Specter.app.*動いている" <<<"$st" || fail "status に、前の版が動いていることが出ない"
check_front "status の後"

echo "== 5. 両方動いているときは何も消さずに止まる"
open -g -n "$APP"
for _ in $(seq 1 40); do
  PID2=$(ps -axo pid=,comm= | awk -v e="$APP/Contents/MacOS/ghostty" -v old="$PID" '$2 == e && $1 != old && !p {print $1; p = 1}')
  [ -n "$PID2" ] && break; perl -e 'select(undef,undef,undef,0.25)'
done
[ -n "$PID2" ] || fail "入っている版の試験用アプリが起動しない"
check_front "2つ目の起動の後"
app_inode=$(stat -f %i "$APP/Contents/MacOS/ghostty")
set +e; out=$(SPECTER_FORCE=1 "$SPECTER" update 2>&1); rc=$?; set -e
echo "$out" | sed "s#$T#\$T#g"
echo "終了コード: $rc"
[ "$rc" = 1 ] || fail "両方動いているのに終了コードが 1 ではなく $rc"
grep -q "両方が動いている" <<<"$out" || fail "両方動いていると出ない"
[ "$(stat -f %i "$APP/Contents/MacOS/ghostty")" = "$app_inode" ] || fail "入っている版が変わった"
[ "$(stat -f %i "$PREV/Contents/MacOS/ghostty")" = "$INODE" ] || fail "前の版が変わった"
[ -z "$(ls -d "$T"/Applications/.Specter.app.staging-* 2>/dev/null)" ] || fail "staging が残った"
stop_pid "$PID2"; echo "試験用のアプリ pid $PID2 を止めた"; PID2=""
check_front "2つ目を止めた後"
echo "OK: 両方動いているときは止まり、入っている版と前の版はそのまま"

echo "== 6. 試験用のアプリを止めた後の update では previous が入れ替わる"
kill "$PID"
for _ in $(seq 1 20); do kill -0 "$PID" 2>/dev/null || break; perl -e 'select(undef,undef,undef,0.25)'; done
kill -0 "$PID" 2>/dev/null && fail "試験用のアプリ pid $PID が止まらない"
echo "試験用のアプリ pid $PID を止めた"
PID=""
check_front "1つ目を止めた後"
app_inode=$(stat -f %i "$APP/Contents/MacOS/ghostty")
out=$(SPECTER_FORCE=1 "$SPECTER" update | sed "s#$T#\$T#g")
echo "$out"
[ "$(stat -f %i "$PREV/Contents/MacOS/ghostty")" = "$app_inode" ] || fail "止めた後の update で、入っていた版が previous に移っていない"
grep -q "前の版 .*動いていない" <<<"$out" || fail "status に、前の版が動いていないと出ない"
echo "OK: 入っていた版（inode ${app_inode}）が previous に移った"
check_front "最後"
echo "ALL OK"
