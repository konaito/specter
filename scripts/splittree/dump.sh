#!/bin/bash
# Build dump.swift against SplitTree.swift and print the result of every operation on
# the fixed set of trees. Compare two outputs with cmp to check that a change to
# SplitTree.swift keeps the behavior.
#
#   scripts/splittree/dump.sh [path/to/SplitTree.swift] > out.txt
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SRC="${1:-$ROOT/macos/Sources/Features/Splits/SplitTree.swift}"
BUILD="$(mktemp -d "${TMPDIR:-/tmp}/splittree-dump.XXXXXX")"
trap 'rm -rf "$BUILD"' EXIT
xcrun swiftc -O -o "$BUILD/dump" "$SRC" \
  "$ROOT/macos/Sources/Helpers/Extensions/Array+Extension.swift" \
  "$ROOT/scripts/splittree/dump.swift" >&2
"$BUILD/dump"
