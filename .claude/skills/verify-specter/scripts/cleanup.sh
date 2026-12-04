#!/bin/bash
# この走行が作った一時ディレクトリだけを消す。証拠（$OUT）は残す。
# 使い方: cleanup.sh <OUT>
OUT="$1"
f="$OUT/mcp-drive/.scratch-state"
if [ -f "$f" ]; then
  s=$(cat "$f")
  case "$s" in */verify-specter-state.*) rm -rf "$s"; echo "removed scratch $s";; esac
  rm -f "$f"
fi
[ -f "$OUT/summary.tsv" ] && echo "evidence kept: $OUT"
