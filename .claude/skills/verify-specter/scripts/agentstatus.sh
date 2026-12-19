#!/bin/bash
# 進捗バーのエージェントの状態（状態ファイルの読み取り、照合、色と優先順位の決め方）のテストを、アプリを起動せずに swiftc で回す。
source "$(dirname "$0")/lib.sh"
"$WT/scripts/agentstatus/test.sh"
