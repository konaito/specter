#!/bin/bash
# 直した不具合を入れ直す逆パッチ（agents-mcp/test/reverts）を当て、対応する property test が落ちることを確かめる。
source "$(dirname "$0")/lib.sh"
"$WT/agents-mcp/test/revert-check.sh" "$OUT/mcp-revert"
