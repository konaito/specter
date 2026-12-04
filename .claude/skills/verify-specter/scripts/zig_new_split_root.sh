#!/bin/bash
# new_split_root（ctrl+d）の Zig 側のテストだけを回す。重いので既定では走らせない（run.sh --with zig）。
source "$(dirname "$0")/lib.sh"
cd "$WT"
lockf -k "$LOCK" zig build test -Dtest-filter=new_split_root --summary all
