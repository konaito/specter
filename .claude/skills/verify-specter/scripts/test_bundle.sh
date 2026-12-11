#!/bin/bash
# 試験用の Specter を背面で起動する、止める。本人の Specter（jp.fybe.specter）には触らない。
#
#   test_bundle.sh start [<ビルドした .app>]   写して bundle ID を jp.fybe.specter.verify に変え、ad-hoc で署名し、open -g -n で起動する。
#                                              最後の行に pid を出す。.app を省くと worktree の macos/build/ReleaseLocal/Ghostty.app。
#   test_bundle.sh stop <pid>                  pid を指定して止め、/tmp の複製を消す。
#   test_bundle.sh unregister                  worktree の macos/build と /tmp の複製の .app を LaunchServices から外す。
#
# Swift だけを直したときは、zig のビルドを省ける。本体の checkout の macos/GhosttyKit.xcframework と zig-out/share を
# worktree に写し（どちらも gitignore 済み）、macos で xcodebuild -configuration ReleaseLocal SYMROOT="$PWD/build" を走らせる。
# 写してよいのは、本体の xcframework を作った後に src、include、build.zig、pkg が変わっていないときだけ（git log で見る）。
# 素の xcodebuild は、bundle ID が jp.fybe.specter のままの macos/build/ReleaseLocal/Ghostty.app を LaunchServices に登録する
# （build-specter.sh は最後に外している）。試験が終わったら stop の後に `test_bundle.sh unregister` で外す。
source "$(dirname "$0")/lib.sh"
BUNDLE_ID=jp.fybe.specter.verify
DIR=/tmp/specter-verify-test-bundle

case "${1:-}" in
  start)
    SRC="${2:-$WT/macos/build/ReleaseLocal/Ghostty.app}"
    [ -d "$SRC" ] || { echo "ビルドした .app が無い: $SRC" >&2; exit 1; }
    if pgrep -f "$DIR/Specter.app/Contents/MacOS/ghostty" >/dev/null; then
      echo "試験用 app がもう動いている（pid $(pgrep -f "$DIR/Specter.app/Contents/MacOS/ghostty")）。stop してから start する" >&2
      exit 1
    fi
    rm -rf "$DIR" && mkdir -p "$DIR"
    cp -R "$SRC" "$DIR/Specter.app"
    /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $BUNDLE_ID" "$DIR/Specter.app/Contents/Info.plist"
    codesign --force --deep --sign - "$DIR/Specter.app" 2>/dev/null || { echo "署名に失敗した" >&2; exit 1; }
    F0=$(lsappinfo front)
    open -g -n "$DIR/Specter.app"
    for _ in $(seq 1 20); do
      PID=$(pgrep -f "$DIR/Specter.app/Contents/MacOS/ghostty" | head -1)
      [ -n "$PID" ] && break
      sleep 0.5
    done
    [ -n "${PID:-}" ] || { echo "試験用 app が起動しない" >&2; exit 1; }
    sleep 4 # 窓の復元を待つ
    F1=$(lsappinfo front)
    echo "front: $F0 -> $F1" >&2
    [ "$F0" = "$F1" ] || echo "警告: 起動で前面のアプリが変わった" >&2
    echo "$PID"
    ;;
  stop)
    PID="${2:-}"
    [[ "$PID" =~ ^[0-9]+$ ]] || { echo "stop には pid を渡す" >&2; exit 2; }
    # 渡された pid が試験用 app のものかを確かめてから止める
    ps -p "$PID" -o command= | grep -qF "$DIR/Specter.app/Contents/MacOS/ghostty" || { echo "pid $PID は試験用 app ではない" >&2; exit 1; }
    kill "$PID"
    for _ in $(seq 1 20); do ps -p "$PID" >/dev/null || break; sleep 0.5; done
    ps -p "$PID" >/dev/null && { echo "pid $PID が止まらない" >&2; exit 1; }
    rm -rf "$DIR"
    echo "stopped $PID" >&2
    ;;
  unregister)
    # worktree のビルド成果物と試験用の複製を LaunchServices から外す
    LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
    "$LSREGISTER" -dump 2>/dev/null | sed -nE 's/^path: +(.*\.app) \(0x[0-9a-f]+\)$/\1/p' | sort -u |
      grep -E "^($WT/macos/build/|/private$DIR/|$DIR/)" | while read -r app; do
        "$LSREGISTER" -u "$app" 2>/dev/null
        echo "unregistered: $app" >&2
      done
    ;;
  *)
    echo "使い方: $0 start [<.app>] | stop <pid> | unregister" >&2
    exit 2
    ;;
esac
