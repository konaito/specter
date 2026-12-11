#!/bin/bash
# specter upstream（本家タグのマージ）を、小さな偽の repo で確かめる。ネットワークと GitHub は使わない。
#  1. 本家のタグが .github/workflows を変え、新しい workflow を足していても、消す側で解いてマージできる
#  2. .github/workflows 以外で衝突したら、PR を出さず終了コード 3 で止まり、ブランチを残さない
#  3. 取り込み済みのタグでは何もしない
set -euo pipefail
SPECTER="$(cd "$(dirname "$0")" && pwd)/specter"
T=$(mktemp -d)
trap '[ -n "${KEEP:-}" ] || rm -rf "$T"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
fail() { echo "FAIL: $*" >&2; exit 1; }
g() { git -C "$1" "${@:2}"; }

# 偽の本家: v1.0.0
mkdir -p "$T/up/.github/workflows"; g "$T/up" init -q -b main
echo "name: test" >"$T/up/.github/workflows/test.yml"
printf 'line1\nline2\n' >"$T/up/src.txt"; echo a >"$T/up/other.txt"
g "$T/up" add -A; g "$T/up" commit -qm v1.0.0; g "$T/up" tag v1.0.0

# 偽の origin: v1.0.0 から workflow を消し、src.txt の1行目を変えた main
git clone -q "$T/up" "$T/work"; g "$T/work" checkout -q -b specter v1.0.0
g "$T/work" rm -rq .github/workflows; printf 'specter\nline2\n' >"$T/work/src.txt"
g "$T/work" commit -qam "fork"
git init -q --bare -b main "$T/origin.git"; g "$T/work" push -q "$T/origin.git" specter:main

# 本家 v1.1.0: workflow を変え、新しい workflow を足し、other.txt を変える（衝突しない変更）
echo "name: test2" >"$T/up/.github/workflows/test.yml"; echo "name: new" >"$T/up/.github/workflows/new.yml"
echo b >"$T/up/other.txt"; g "$T/up" add -A; g "$T/up" commit -qm v1.1.0; g "$T/up" tag v1.1.0

export SPECTER_HOME="$T/home" SPECTER_REPO_URL="file://$T/origin.git" SPECTER_UPSTREAM_URL="file://$T/up" SPECTER_NO_PR=1
R="$T/home/release"

echo "== 1. workflow の衝突を消す側で解く"
"$SPECTER" upstream
g "$R" rev-parse -q --verify refs/heads/upstream/v1.1.0 >/dev/null || fail "ブランチ upstream/v1.1.0 が無い"
[ -z "$(g "$R" ls-tree -r --name-only upstream/v1.1.0 -- .github/workflows)" ] || fail ".github/workflows が戻っている"
[ "$(g "$R" show upstream/v1.1.0:other.txt)" = b ] || fail "other.txt が本家の版になっていない"
[ "$(g "$R" show upstream/v1.1.0:src.txt | head -1)" = specter ] || fail "src.txt の fork の変更が消えた"
g "$R" merge-base --is-ancestor v1.1.0 upstream/v1.1.0 || fail "v1.1.0 がマージされていない"
echo "OK: upstream/v1.1.0 は v1.1.0 を含み、.github/workflows は無い"

echo "== 2. workflow 以外で衝突したら終了コード 3"
printf 'upstream\nline2\n' >"$T/up/src.txt"; g "$T/up" commit -qam v1.2.0; g "$T/up" tag v1.2.0
set +e; "$SPECTER" upstream; rc=$?; set -e
[ "$rc" = 3 ] || fail "終了コードが 3 ではなく $rc"
! g "$R" rev-parse -q --verify refs/heads/upstream/v1.2.0 >/dev/null || fail "衝突したのにブランチが残った"
[ "$(g "$R" worktree list | wc -l | tr -d ' ')" = 1 ] || fail "マージ用の worktree が残った"
echo "OK: 終了コード 3、ブランチと worktree は残っていない"

echo "== 3. 取り込み済みなら何もしない"
g "$T/work" fetch -q "$T/up" refs/tags/v1.2.0:refs/tags/v1.2.0
g "$T/work" merge -q --no-commit v1.2.0 >/dev/null 2>&1 || true
g "$T/work" rm -rqf --ignore-unmatch .github/workflows; g "$T/work" checkout -q --ours src.txt; g "$T/work" add src.txt
g "$T/work" commit -qm "v1.2.0 をマージ"; g "$T/work" push -q "$T/origin.git" specter:main
out=$("$SPECTER" upstream)
echo "$out"
grep -q "取り込み済み" <<<"$out" || fail "取り込み済みと出ない"
echo "OK: 取り込み済み"
echo "ALL OK"
