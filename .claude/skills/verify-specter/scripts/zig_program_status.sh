#!/bin/bash
# OSC 7501 の記録（src/termio/program_status.zig）と C の enum の Zig 側のテストだけを回す。重いので既定では走らせない（run.sh --with zig）。
source "$(dirname "$0")/lib.sh"
cd "$WT"
lockf -k "$LOCK" zig build test -Dtest-filter="program status" -Dtest-filter="ghostty.h ProgramStatus" --summary all
