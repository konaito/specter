#!/bin/bash
# 終了の確認ダイアログのキー操作と、動いているプロセスの判定のテストを、アプリを起動せずに swiftc で回す。
source "$(dirname "$0")/lib.sh"
"$WT/scripts/quitconfirm/test.sh"
