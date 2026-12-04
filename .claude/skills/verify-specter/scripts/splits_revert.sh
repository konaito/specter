#!/bin/bash
# 等分の不具合3件（6844c8e・9544b41・23df7df）を入れ直す逆パッチで、対応するテストが落ちることを確かめる。
source "$(dirname "$0")/lib.sh"
"$WT/scripts/splittree/reverts.sh" "$WT/scripts/splittree/reverts" "$OUT/splits-revert"
