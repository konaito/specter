#!/bin/bash
# 緑の条件や照合の決まりを1つずつ外す逆パッチ（scripts/agentstatus/reverts）で、対応するテストが落ちることを確かめる。
source "$(dirname "$0")/lib.sh"
"$WT/scripts/agentstatus/reverts.sh" "$WT/scripts/agentstatus/reverts" "$OUT/agentstatus-revert"
