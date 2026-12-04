#!/bin/bash
# SplitTree（分割の等分）の XCTest 相当と property test を、アプリを起動せずに swiftc で回す。
source "$(dirname "$0")/lib.sh"
"$WT/scripts/splittree/test.sh"
