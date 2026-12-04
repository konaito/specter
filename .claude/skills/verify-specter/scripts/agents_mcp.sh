#!/bin/bash
# agents-mcp（specter-agents の MCP サーバー）の単体テスト・property test・不変条件と型検査。ペインは開かない。
source "$(dirname "$0")/lib.sh"
cd "$WT/agents-mcp"
[ -d node_modules ] || bun install --frozen-lockfile || exit 1
bun test; t=$?
bun run typecheck; c=$?
echo "bun test exit=$t  typecheck exit=$c"
[ $t -eq 0 ] && [ $c -eq 0 ]
