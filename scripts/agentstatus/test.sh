#!/bin/bash
# Build the Foundation-only agent status files as a module named Ghostty and run the
# Swift Testing tests in macos/Tests/AgentStatus against it, without xcodebuild and
# without launching the app.
#
#   scripts/agentstatus/test.sh [--build-dir DIR] [swift-testing args, e.g. --filter purple]
#
# Exit code: the test run's exit code (0 = all passed), or 2 when the build fails.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BUILD="${TMPDIR:-/tmp}/agentstatus-test.$$"
if [[ "${1:-}" == "--build-dir" ]]; then BUILD="$2"; shift 2; fi
mkdir -p "$BUILD"

DEV="$(xcode-select -p)"
FW="$DEV/Platforms/MacOSX.platform/Developer/Library/Frameworks"
PLUGINS="$DEV/Toolchains/XcodeDefault.xctoolchain/usr/lib/swift/host/plugins/testing"
SRC="$ROOT/macos/Sources/Features/Agent Status"

(
  cd "$BUILD" &&
  xcrun swiftc -emit-library -emit-module -module-name Ghostty -enable-testing -O \
    "$SRC/AgentStatusFile.swift" \
    "$SRC/AgentIndicator.swift" \
    -o libGhostty.dylib -Xlinker -install_name -Xlinker @rpath/libGhostty.dylib &&
  xcrun swiftc -parse-as-library -O -I . -L . -lGhostty \
    -F "$FW" -framework Testing -plugin-path "$PLUGINS" \
    -Xlinker -rpath -Xlinker "$FW" -Xlinker -rpath -Xlinker "$BUILD" \
    "$ROOT"/macos/Tests/AgentStatus/*.swift "$ROOT/scripts/agentstatus/runner.swift" \
    -o agentstatus-tests
) || { echo "BUILD FAILED" >&2; exit 2; }

"$BUILD/agentstatus-tests" "$@"
