# verify-specter の共通部品。各スクリプトが source する。
set -uo pipefail
WT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"          # worktree の根
MAIN="$(cd "$(git -C "$WT" rev-parse --git-common-dir)/.." && pwd)"     # 本体の checkout（証拠の置き場がある）
LOCK=/tmp/specter-heavy.lock                                          # 同じ機械の子と共有する重い処理のロック

# step <名前> <コマンド...>: 実行して、ログ・終了コード・秒数を $OUT に残す
step() {
  local name="$1"; shift
  local t0=$(date +%s)
  echo "[verify-specter] >>> $name: $*" >&2
  "$@" > "$OUT/$name.log" 2>&1
  local rc=$?
  local dt=$(( $(date +%s) - t0 ))
  printf '%s\t%s\t%s\t%s\n' "$name" "$rc" "$dt" "$*" >> "$OUT/summary.tsv"
  echo "[verify-specter] <<< $name exit=$rc ${dt}s" >&2
  return $rc
}
