#!/bin/bash
# Check that each SplitTree bug test fails with its fix reverted and passes without.
#
#   scripts/splittree/reverts.sh [PATCH_DIR] [LOG_DIR]
#
# PATCH_DIR holds <commit>.patch files that put a fixed bug back into SplitTree.swift
# (default: scripts/splittree/reverts, committed next to this script). For each patch this script
# applies it, runs the property tests, records which bug tests failed, and reverts the
# patch. Logs and a matrix (patch x bug test) go to LOG_DIR
# (default: ~/Documents/specter/artifacts/own/swift/reverts).
#
# A patch that does not apply, or a build that fails, is an error, not a failing test.
# Exit code: 0 when the bug tests pass without patches, every patch makes its own bug
# test fail, and the working tree is clean at the end; 1 otherwise; 2 on errors.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PATCH_DIR="${1:-$ROOT/scripts/splittree/reverts}"
LOG_DIR="${2:-$HOME/Documents/specter/artifacts/own/swift/reverts}"
BUILD="${TMPDIR:-/tmp}/splittree-reverts.$$"
mkdir -p "$LOG_DIR"
cd "$ROOT" || exit 2

# Fix commit -> the test that the fix made pass.
COMMITS=(6844c8ed3 9544b4158 23df7df1c)
test_for() {
  case "$1" in
    6844c8ed3) echo bug6844InsertingEqualizedEvensTheRun ;;
    9544b4158) echo bug9544RemovingEqualizedEvensTheSiblingRun ;;
    23df7df1c) echo bug23dfRemovingEqualizedEvensTheMergedRun ;;
  esac
}

if ! git diff --quiet; then
  echo "working tree has changes; commit or set them aside first" >&2
  exit 2
fi

APPLIED=""
cleanup() {
  if [[ -n "$APPLIED" ]]; then git apply -R "$APPLIED" && APPLIED=""; fi
}
trap cleanup EXIT

# Prints "passed", "failed" or "missing" for the test in the log.
result_of() {
  local log="$1" name="$2"
  local plain
  plain="$(sed 's/\x1b\[[0-9;]*m//g' "$log")"
  if grep -q "Test ${name}() failed" <<<"$plain"; then echo failed
  elif grep -q "Test ${name}() passed" <<<"$plain"; then echo passed
  else echo missing
  fi
}

run_suite() {
  local label="$1"
  local log="$LOG_DIR/$label.log"
  "$ROOT/scripts/splittree/test.sh" --build-dir "$BUILD" --filter SplitTreePropertyTests >"$log" 2>&1
  local code=$?
  if [[ $code -eq 2 ]]; then
    echo "build failed for $label (see $log)" >&2
    exit 2
  fi
  echo "$code"
}

MATRIX="$LOG_DIR/matrix.tsv"
printf 'patch\ttest\tresult\tsuite_exit\n' >"$MATRIX"
ok=1

code="$(run_suite none)" || exit 2
for c in "${COMMITS[@]}"; do
  t="$(test_for "$c")"
  r="$(result_of "$LOG_DIR/none.log" "$t")"
  printf 'none\t%s\t%s\t%s\n' "$t" "$r" "$code" >>"$MATRIX"
  [[ "$r" == passed ]] || ok=0
done

for c in "${COMMITS[@]}"; do
  patch="$PATCH_DIR/$c.patch"
  if ! git apply --check "$patch" 2>"$LOG_DIR/$c.apply.err"; then
    echo "patch $patch does not apply (see $LOG_DIR/$c.apply.err)" >&2
    exit 2
  fi
  git apply "$patch" && APPLIED="$patch"
  code="$(run_suite "$c")" || exit 2
  git apply -R "$patch" && APPLIED=""
  for c2 in "${COMMITS[@]}"; do
    t="$(test_for "$c2")"
    r="$(result_of "$LOG_DIR/$c.log" "$t")"
    printf '%s\t%s\t%s\t%s\n' "$c" "$t" "$r" "$code" >>"$MATRIX"
    if [[ "$c2" == "$c" && "$r" != failed ]]; then ok=0; fi
  done
done

if ! git diff --quiet; then
  echo "working tree is not clean after reverting the patches" >&2
  exit 2
fi

echo "git diff --quiet: clean"
column -t -s $'\t' "$MATRIX"
rm -rf "$BUILD"
[[ $ok -eq 1 ]] && exit 0 || exit 1
