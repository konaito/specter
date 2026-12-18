#!/bin/bash
# 試験用の Specter を背面で起動する、止める。本人の Specter（jp.fybe.specter）には触らない。
#
#   test_bundle.sh start [<ビルドした .app>] [-- <設定の引数>...]
#                                              写して bundle ID を jp.fybe.specter.verify に変え、build-specter.sh と同じ identity で署名し、
#                                              open -g -n で起動する。最後の行に pid を出す。.app を省くと worktree の macos/build/ReleaseLocal/Ghostty.app。
#                                              `--` の後ろは `open --args` で渡す（例: -- --agent-status-indicator=false）。
#                                              App Support の設定の置き場はビルド時の bundle ID で決まり、本人の Specter と同じファイルを読むので、
#                                              試験だけの設定はファイルに書かずにこの引数で渡す。
#                                              起動から WATCH_SECONDS 秒（既定 8）、0.2 秒おきに前面のアプリを見る。変わったら終了コード 3（pid は出す）。
#   test_bundle.sh stop <pid>                  pid を指定して止め、/tmp の複製を消す。
#   test_bundle.sh unregister                  worktree の macos/build と /tmp の複製の .app を LaunchServices から外す。
#
# Swift だけを直したときは、zig のビルドを省ける。本体の checkout の macos/GhosttyKit.xcframework と zig-out/share を
# worktree に写し（どちらも gitignore 済み）、macos で xcodebuild -configuration ReleaseLocal SYMROOT="$PWD/build" を走らせる。
# 写してよいのは、本体の xcframework を作った後に src、include、build.zig、pkg が変わっていないときだけ（git log で見る）。
# 素の xcodebuild は、bundle ID が jp.fybe.specter のままの macos/build/ReleaseLocal/Ghostty.app を LaunchServices に登録する
# （build-specter.sh は最後に外している）。試験が終わったら stop の後に `test_bundle.sh unregister` で外す。
#
# ad-hoc で署名すると designated requirement が cdhash になり、ビルドし直すたびに TCC の許可が外れる。復元されたペインのシェルが
# ~/Documents に入ると、書類フォルダへのアクセスの確認が本人の画面に出て前面を取った（2026-12-19、tccd の AUTHREQ_PROMPTING
# service=kTCCServiceSystemPolicyDocumentsFolder、起動から約1.3秒後）。identity は `build-specter.sh --check-sign` で決める。
# SPECTER_SIGN_IDENTITY=- のときだけ ad-hoc になる。
source "$(dirname "$0")/lib.sh"
BUNDLE_ID=jp.fybe.specter.verify
DIR=/tmp/specter-verify-test-bundle

case "${1:-}" in
  start)
    shift
    SRC="$WT/macos/build/ReleaseLocal/Ghostty.app"
    if [ $# -gt 0 ] && [ "$1" != "--" ]; then SRC="$1"; shift; fi
    [ "${1:-}" = "--" ] && shift
    APP_ARGS=("$@")
    [ -d "$SRC" ] || { echo "ビルドした .app が無い: $SRC" >&2; exit 1; }
    if pgrep -f "$DIR/Specter.app/Contents/MacOS/ghostty" >/dev/null; then
      echo "試験用 app がもう動いている（pid $(pgrep -f "$DIR/Specter.app/Contents/MacOS/ghostty")）。stop してから start する" >&2
      exit 1
    fi
    rm -rf "$DIR" && mkdir -p "$DIR"
    cp -R "$SRC" "$DIR/Specter.app"
    /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $BUNDLE_ID" "$DIR/Specter.app/Contents/Info.plist"
    SIGN_ID=$("$WT/build-specter.sh" --check-sign 2>&1 | sed -nE 's/^署名の identity: .* \(([0-9A-Fa-f]{40}|-)\)$/\1/p')
    [ -n "$SIGN_ID" ] || { echo "署名の identity が決まらない（$WT/build-specter.sh --check-sign を見る）" >&2; exit 1; }
    sign() { codesign --force --sign "$SIGN_ID" --timestamp=none --options runtime --preserve-metadata=entitlements "$1"; }
    APP="$DIR/Specter.app"
    SPARKLE="$APP/Contents/Frameworks/Sparkle.framework"
    for p in "$SPARKLE"/Versions/B/XPCServices/*.xpc "$SPARKLE/Versions/B/Autoupdate" "$SPARKLE/Versions/B/Updater.app" "$SPARKLE"; do
      if [ -e "$p" ]; then sign "$p" 2>/dev/null || { echo "署名に失敗した: $p" >&2; exit 1; }; fi
    done
    sign "$APP" 2>/dev/null || { echo "署名に失敗した: $APP" >&2; exit 1; }
    DR=$(codesign -d -r- "$APP" 2>&1 | grep -E '^(# )?designated => ')
    echo "designated: $DR" >&2
    if [ "$SIGN_ID" != "-" ]; then
      case "$DR" in *cdhash*|"") echo "designated requirement が cdhash で決まっている。止める" >&2; exit 1;; esac
    fi
    asn() { lsappinfo front | grep -oE 'ASN:0x[0-9a-f]+-0x[0-9a-f]+'; }
    F0=$(asn)
    T0=$(perl -MTime::HiRes=time -e 'printf "%.1f", time')
    if [ ${#APP_ARGS[@]} -gt 0 ]; then
      echo "args: ${APP_ARGS[*]}" >&2
      open -g -n "$APP" --args "${APP_ARGS[@]}"
    else
      open -g -n "$APP"
    fi
    CHANGES=""
    LAST="$F0"
    PID=""
    END=$(( $(date +%s) + ${WATCH_SECONDS:-8} ))
    while [ "$(date +%s)" -lt "$END" ]; do
      [ -n "$PID" ] || PID=$(pgrep -f "$APP/Contents/MacOS/ghostty" | head -1)
      F=$(asn)
      if [ "$F" != "$LAST" ]; then
        LAST="$F"
        dt=$(perl -MTime::HiRes=time -e "printf '%.1f', time - $T0")
        CHANGES="$CHANGES +${dt}s:$F($(lsappinfo info -only bundleid "$F" 2>/dev/null | sed -nE 's/.*="([^"]*)".*/\1/p'))"
      fi
      sleep 0.2
    done
    [ -n "$PID" ] || { echo "試験用 app が起動しない" >&2; exit 1; }
    echo "front: $F0 -> $(asn) (${WATCH_SECONDS:-8}s, 0.2s ごと)" >&2
    if [ -n "$CHANGES" ]; then
      echo "NG: 起動の間に前面が変わった:$CHANGES" >&2
      echo "$PID"
      exit 3
    fi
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
    echo "使い方: $0 start [<.app>] [-- <設定の引数>...] | stop <pid> | unregister" >&2
    exit 2
    ;;
esac
