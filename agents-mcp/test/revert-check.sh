#!/bin/zsh
# 直した不具合を入れ直す逆パッチ（test/reverts/*.patch）を1つずつ当て、対応するテストが落ちることを確かめる。
# 当てる → 落ちるのを確認 → 戻す → 作業ツリーが元どおりか確認 → 同じテストがいまのコードで通るのを確認。
# 使い方: test/revert-check.sh [ログの置き場]。1件でも想定と違えば終了コード 1。
set -u
cd "${0:A:h}/.."
LOG_DIR="${1:-$(mktemp -d /tmp/revert-check.XXXX)}"
mkdir -p "$LOG_DIR"
if ! git diff --quiet -- src; then echo "src に未コミットの変更がある。先にコミットして" >&2; exit 2; fi
bad=0; n=0
printf "patch\ttest\treverted_fails\tclean_passes\n" > "$LOG_DIR/revert-check.tsv"
for p in test/reverts/*.patch; do
  n=$((n+1))
  name=${p:t:r}
  pat=$(sed -n '1s/^# test: //p' "$p")
  git apply "$p" || { echo "当たらない: $p"; bad=1; continue; }
  bun test src -t "$pat" > "$LOG_DIR/$name.reverted.log" 2>&1; rc_rev=$?
  git apply -R "$p"
  git diff --quiet -- src || { echo "戻せなかった: $p"; exit 3; }
  bun test src -t "$pat" > "$LOG_DIR/$name.clean.log" 2>&1; rc_clean=$?
  ran=$(grep -cE '^\(fail\)|^\(pass\)' "$LOG_DIR/$name.reverted.log")
  fails=$([ $rc_rev -ne 0 ] && [ "$ran" -gt 0 ] && echo yes || echo no)
  passes=$([ $rc_clean -eq 0 ] && echo yes || echo no)
  printf "%s\t%s\t%s\t%s\n" "$name" "$pat" "$fails" "$passes" >> "$LOG_DIR/revert-check.tsv"
  [ "$fails" = yes ] && [ "$passes" = yes ] || bad=1
done
column -t -s $'\t' "$LOG_DIR/revert-check.tsv"
echo "patches=$n log=$LOG_DIR"
exit $bad
