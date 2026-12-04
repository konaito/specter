#!/bin/bash
# MCP サーバーを stdio で起動し、エージェントと同じ道で whoami・list_tree・set_status・inspect_agent を呼ぶ。
# レジストリは一時ディレクトリの写し。spawn_child・close_child・focus_agent は呼ばない。
source "$(dirname "$0")/lib.sh"
cd "$WT/agents-mcp"
bun run test/drive.ts "$OUT/mcp-drive"
