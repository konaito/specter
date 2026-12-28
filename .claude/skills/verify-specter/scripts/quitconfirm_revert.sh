#!/bin/bash
# 終了の確認の決まりを1つずつ外す逆パッチ（scripts/quitconfirm/reverts）で、対応するテストが落ちることを確かめる。
source "$(dirname "$0")/lib.sh"
"$WT/scripts/quitconfirm/reverts.sh" "$WT/scripts/quitconfirm/reverts" "$OUT/quitconfirm-revert"
