#!/bin/bash
# Check that each quit confirmation test fails when the rule it guards is taken out, and passes
# when it is back.
#
#   scripts/quitconfirm/reverts.sh [PATCH_DIR] [LOG_DIR]
#
# Each <name>.patch in PATCH_DIR removes one rule from macos/Sources/Features/Quit Confirmation.
# Its first line is `# test: <regex>`, the Swift Testing filter for the tests that must fail.
# The script applies one patch at a time, runs scripts/quitconfirm/test.sh with that filter,
# restores the sources from a copy, and finally runs every test with no patch applied.
#
# A patch that does not apply, or a build that fails, is an error, not a failing test.
# Exit code: 0 when every patch makes its tests fail and the clean run passes; 1 otherwise;
# 2 on errors.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PATCH_DIR="${1:-$ROOT/scripts/quitconfirm/reverts}"
LOG_DIR="${2:-$HOME/Documents/specter/artifacts/issue19/quitconfirm-reverts}"
SRC="macos/Sources/Features/Quit Confirmation"
BUILD="${TMPDIR:-/tmp}/quitconfirm-reverts.$$"
BACKUP="$BUILD/backup"
mkdir -p "$LOG_DIR" "$BACKUP"
cd "$ROOT" || exit 2
cp -R "$SRC/." "$BACKUP/" || exit 2
[ -n "$(ls -A "$BACKUP")" ] || { echo "backup of $SRC is empty" >&2; exit 2; }

restore() {
  rm -rf "${SRC:?}/"*
  cp -R "$BACKUP/." "$SRC/"
}
trap restore EXIT

rc_all=0
printf 'patch\ttests\treverted_exit\tfailed_as_expected\n' > "$LOG_DIR/revert-check.tsv"
for patch in "$PATCH_DIR"/*.patch; do
  name="$(basename "$patch" .patch)"
  filter="$(sed -n '1s/^# test: //p' "$patch")"
  [ -n "$filter" ] || { echo "$name: first line must be '# test: <regex>'" >&2; exit 2; }
  patch -p1 --dry-run -s < "$patch" > /dev/null || { echo "$name: patch does not apply" >&2; exit 2; }
  patch -p1 -s < "$patch" > /dev/null
  "$ROOT/scripts/quitconfirm/test.sh" --build-dir "$BUILD/$name" --filter "$filter" > "$LOG_DIR/$name.reverted.log" 2>&1
  rc=$?
  restore
  if [ "$rc" = 2 ]; then echo "$name: build failed (see $LOG_DIR/$name.reverted.log)" >&2; exit 2; fi
  if [ "$rc" != 0 ] && [ "$rc" != 1 ]; then echo "$name: tests crashed with $rc (see $LOG_DIR/$name.reverted.log)" >&2; exit 2; fi
  ok=no; [ "$rc" = 1 ] && ok=yes
  [ "$ok" = yes ] || rc_all=1
  printf '%s\t%s\t%s\t%s\n' "$name" "$filter" "$rc" "$ok" >> "$LOG_DIR/revert-check.tsv"
done

"$ROOT/scripts/quitconfirm/test.sh" --build-dir "$BUILD/clean" > "$LOG_DIR/clean.log" 2>&1
clean=$?
printf 'clean\t(all)\t%s\t%s\n' "$clean" "$([ "$clean" = 0 ] && echo pass || echo FAIL)" >> "$LOG_DIR/revert-check.tsv"
[ "$clean" = 0 ] || rc_all=1
column -t -s $'\t' "$LOG_DIR/revert-check.tsv"
exit $rc_all
