#!/bin/bash
# verify-specter の全手順を順に走らせる。どれかが落ちても最後まで走らせ、落ちた数を終了コードにする。
# 使い方: run.sh [--out DIR] [--skip mcp,revert,drive,splits,splits-revert,agentstatus,agentstatus-revert,quitconfirm,quitconfirm-revert] [--with zig]
source "$(dirname "$0")/lib.sh"
S="$(cd "$(dirname "$0")" && pwd)"
OUT=""; SKIP=""; WITH=""
while [ $# -gt 0 ]; do case "$1" in
  --out) OUT="$2"; shift 2;;
  --skip) SKIP=",$2,"; shift 2;;
  --with) WITH=",$2,"; shift 2;;
  *) echo "unknown arg $1" >&2; exit 64;;
esac; done
[ -n "$OUT" ] || OUT="$MAIN/artifacts/verify-specter/$(git -C "$WT" branch --show-current)-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT"; export OUT
printf 'step\texit\tseconds\tcommand\n' > "$OUT/summary.tsv"
{ echo "worktree=$WT"; echo "branch=$(git -C "$WT" branch --show-current)"; echo "head=$(git -C "$WT" rev-parse HEAD)";
  echo "dirty=$(git -C "$WT" status --porcelain | wc -l | tr -d ' ')"; echo "started=$(date -Iseconds)"; echo "load=$(sysctl -n vm.loadavg)"; } > "$OUT/meta.txt"
skip() { case "$SKIP" in *",$1,"*) printf '%s\tskipped\t0\t-\n' "$1" >> "$OUT/summary.tsv"; return 0;; esac; return 1; }
failed=0
step doctor "$S/doctor.sh" || { echo "doctor が NG。止める" >&2; exit 1; }
skip mcp           || step agents-mcp "$S/agents_mcp.sh" || failed=$((failed+1))
skip revert        || step mcp-revert "$S/mcp_revert.sh" || failed=$((failed+1))
skip drive         || step mcp-drive "$S/mcp_drive.sh" || failed=$((failed+1))
skip splits        || step splits "$S/splits.sh" || failed=$((failed+1))
skip splits-revert || step splits-revert "$S/splits_revert.sh" || failed=$((failed+1))
skip agentstatus   || step agentstatus "$S/agentstatus.sh" || failed=$((failed+1))
skip agentstatus-revert || step agentstatus-revert "$S/agentstatus_revert.sh" || failed=$((failed+1))
skip quitconfirm   || step quitconfirm "$S/quitconfirm.sh" || failed=$((failed+1))
skip quitconfirm-revert || step quitconfirm-revert "$S/quitconfirm_revert.sh" || failed=$((failed+1))
case "$WITH" in
  *",zig,"*)
    step zig-new-split-root "$S/zig_new_split_root.sh" || failed=$((failed+1))
    step zig-program-status "$S/zig_program_status.sh" || failed=$((failed+1));;
  *) printf 'zig-new-split-root\tnot-run\t0\t(--with zig で走る)\nzig-program-status\tnot-run\t0\t(--with zig で走る)\n' >> "$OUT/summary.tsv";;
esac
echo "finished=$(date -Iseconds)" >> "$OUT/meta.txt"
echo "failed_steps=$failed" >> "$OUT/meta.txt"
column -t -s $'\t' "$OUT/summary.tsv" >&2
echo "[verify-specter] evidence: $OUT  failed_steps=$failed" >&2
"$S/cleanup.sh" "$OUT"
exit $failed
