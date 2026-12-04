#!/bin/bash
# 走らせる前の確認。読むだけ。足りないものがあれば exit 1。
source "$(dirname "$0")/lib.sh"
ok=0
echo "worktree: $WT"
echo "main checkout: $MAIN"
echo "branch: $(git -C "$WT" branch --show-current)  HEAD: $(git -C "$WT" rev-parse --short HEAD)"
echo "dirty files: $(git -C "$WT" status --porcelain | wc -l | tr -d ' ')"
need() { command -v "$1" >/dev/null || { echo "NG: $1 が無い"; ok=1; }; }
need bun; need xcrun; need lockf; need patch; need git
echo "bun: $(bun --version 2>/dev/null)  swiftc: $(xcrun swiftc --version 2>&1 | head -1)"
free_gb=$(df -g "$HOME" | awk 'NR==2{print $4}')
echo "disk free: ${free_gb}GB"
[ "$free_gb" -ge 20 ] || { echo "NG: 空きが20GBを切った。止めて親に報告する"; ok=1; }
case "$WT" in "$HOME/Applications"*) echo "NG: インストール先の中で走らせない"; ok=1;; esac
git -C "$WT" diff --quiet -- agents-mcp/src macos/Sources || { echo "NG: agents-mcp/src か macos/Sources に未コミットの変更がある（逆パッチの確認が作業ツリーを使う）"; ok=1; }
if [ -n "${GHOSTTY_BIN_DIR:-}${__CFBundleIdentifier:-}" ]; then echo "Specter の中: GHOSTTY_BIN_DIR=${GHOSTTY_BIN_DIR:-} bundle=${__CFBundleIdentifier:-}"; else echo "Specter の外（mcp-drive は道具が出ないことだけを確かめる）"; fi
echo "load: $(sysctl -n vm.loadavg)"
[ $ok -eq 0 ] && echo "doctor: OK" || echo "doctor: NG"
exit $ok
