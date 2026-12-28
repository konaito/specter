#!/bin/bash
# Build the quit confirmation files as a module named Ghostty and run the
# Swift Testing tests in macos/Tests/QuitConfirmation against it, without xcodebuild and
# without launching the app. The dialog is shown with alpha 0 and gets its keys in-process.
#
#   scripts/quitconfirm/test.sh [--build-dir DIR] [swift-testing args, e.g. --filter escape]
#
# Exit code: the test run's exit code (0 = all passed), or 2 when the build fails.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BUILD="${TMPDIR:-/tmp}/quitconfirm-test.$$"
if [[ "${1:-}" == "--build-dir" ]]; then BUILD="$2"; shift 2; fi
mkdir -p "$BUILD"

DEV="$(xcode-select -p)"
FW="$DEV/Platforms/MacOSX.platform/Developer/Library/Frameworks"
PLUGINS="$DEV/Toolchains/XcodeDefault.xctoolchain/usr/lib/swift/host/plugins/testing"
SRC="$ROOT/macos/Sources/Features/Quit Confirmation"

(
  cd "$BUILD" &&
  xcrun swiftc -emit-library -emit-module -module-name Ghostty -enable-testing -O \
    "$SRC/ForegroundProcess.swift" \
    "$SRC/QuitConfirmation.swift" \
    -o libGhostty.dylib -Xlinker -install_name -Xlinker @rpath/libGhostty.dylib &&
  xcrun swiftc -parse-as-library -O -I . -L . -lGhostty \
    -F "$FW" -framework Testing -plugin-path "$PLUGINS" \
    -Xlinker -rpath -Xlinker "$FW" -Xlinker -rpath -Xlinker "$BUILD" \
    "$ROOT"/macos/Tests/QuitConfirmation/*.swift "$ROOT/scripts/quitconfirm/runner.swift" \
    -o quitconfirm-tests
) || { echo "BUILD FAILED" >&2; exit 2; }

"$BUILD/quitconfirm-tests" "$@"
