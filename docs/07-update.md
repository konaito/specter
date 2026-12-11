# 運用と specter update

Specter の正本は GitHub の [konaito/specter](https://github.com/konaito/specter) の main にする。`~/Applications/Specter.app` と specter-agents MCP は、`specter update` で main の同じコミットにそろえる。

## 開発の流れ

1. `~/Documents/specter`（開発用の checkout）で main からブランチを切る。並行する作業は `~/Documents/specter.wt/<名前>` の worktree で行う
2. 変更をコミットし、konaito/specter に PR を出す。main へ直接は push しない
3. PR をマージしたら `specter update` を走らせる
4. Specter を開き直すと、新しい版が動く。`specter update` は動いている Specter を再起動しない

konaito/specter では GitHub Actions を無効にしてある。本家の `.github/workflows` は本家の secrets と配布先を前提にしていて fork では動かないため、main から消した。

## remote

開発用の checkout の remote は次のとおり。

| 名前 | URL | 使い方 |
|---|---|---|
| origin | `https://github.com/konaito/specter.git` | 正本。ブランチを push して PR にする |
| upstream | `https://github.com/ghostty-org/ghostty.git` | 本家。fetch はリリースのタグ（`+refs/tags/v*:refs/tags/v*`）だけ。push 先は無効な値にしてある |

## 本家への追従

本家からはリリースのタグ（`v*`）だけを取り込む。rebase ではなくマージにする。main の履歴を書き換えず、force push をしないため。

`specter update` と `specter upstream` は、本家の最新の安定版タグ（`vX.Y.Z`）が main に入っているかを確かめる。入っていなければ次のように動く。

1. release の checkout で、main からブランチ `upstream/<タグ>` を切り、タグをマージする
2. 本家が `.github/workflows` を変えていれば、消す側で解く。新しく足された workflow も消す
3. それ以外で衝突したら、PR を出さずに終了コード 3 で止まる。手でマージする
4. 衝突が無ければブランチを push し、main に向けた PR を出す。ビルドと動作を確かめてから、人がマージする

手でマージするときは、開発用の checkout で同じことをする。

```sh
cd ~/Documents/specter
git fetch upstream            # v* のタグだけ取る
git switch -c upstream/v1.5.0 origin/main
git merge --no-ff v1.5.0
git rm -r -q --ignore-unmatch .github/workflows   # 本家の workflow は消したままにする
```

衝突を直すときは [01-build-and-rename.md](01-build-and-rename.md) の「改名で変えた箇所」の表を見る。

## specter update

```sh
specter update             # origin/main をビルドして、アプリと MCP を入れ替える
specter update --dry-run   # 何も書き換えずに、何をするかだけ出す
specter update --status    # 入っている版、動いている版、origin/main、MCP、本家のタグを並べる（specter status も同じ）
specter upstream           # 本家タグの確認と PR だけ
specter install-cli        # ~/.local/bin/specter を置く
```

スクリプトの本体は `scripts/specter` にある。`specter install-cli` は、本体を `~/.specter/bin/specter` に写し、`~/.local/bin/specter` からシンボリックリンクで指す。`specter update` は、入れ替えのたびに release の checkout の版で写し直す。

### 手順

1. `~/.specter/release` に konaito/specter を clone する。開発用の checkout とは別の、きれいな checkout にする
2. `git fetch` のあと、origin/main に detached で合わせる。作業ツリーが汚れていれば止まる
3. `build-specter.sh` でビルドする。Xcode の Metal Toolchain が要る（[01-build-and-rename.md](01-build-and-rename.md) の「必要なもの」）。`build-specter.sh` は、署名の前に Info.plist の `GhosttyCommit`（短い形）、`SpecterCommit`（完全な形）、`SpecterDirty`、`SpecterBuiltAt` を書く
4. 組み上げた版の `SpecterCommit` が対象のコミットと同じか、`SpecterDirty` が false か、署名が通るかを確かめる。ビルドかこの確認が失敗したら、何も入れ替えない
5. `git archive` で agents-mcp を `~/.specter/mcp/<コミット>` に出し、`bun install --frozen-lockfile` をかける。MCP を起動して initialize に応答するかを確かめる
6. 組み上げた版を `~/Applications/.Specter.app.staging-<コミット>` に置き、`~/Applications/Specter.app` を `~/.specter/update/previous/Specter.app` へ移してから、組み上げた版をその名前に移す。前の版は1つだけ残す。動いている Specter の bundle は消さない（下の「動いている版を残す」）
7. `~/.specter/mcp/current` を新しいコミットに向ける
8. `~/.claude.json` と `~/.cam/profiles/*/.claude.json` の `mcpServers["specter-agents"].args` を `~/.specter/mcp/current/src/index.ts` に向ける。値がすでに同じなら書かない
9. 本家のタグを確かめる（上の「本家への追従」）

MCP は `current` を指すので、`.claude.json` の書き換えは最初の1回だけで済む。MCP を release の checkout に直に向けないのは、次の update がビルドの前に checkout を動かすため。直に向けると、ビルドが失敗したときに MCP だけ新しくなる。

### .claude.json の書き換え

`.claude.json` は、動いている Claude Code が書き続けているファイルなので、次のように書く。

- 書く前に `~/.specter/update/backup/<日時>/` へ写す
- jq で同じディレクトリの一時ファイルに書き、読んだときから mtime と中身が変わっていなければ rename で置き換える。変わっていたら読み直す。3回続けて変わったら止まる
- 書いたあとに読み戻し、args が新しいパスか、env（`SPECTER_AGENTS_MAX_DEPTH` など）が前と同じかを確かめる
- 最上位の `mcpServers` 以外（`projects` の中など）に同じパスがあれば、書き換えずに止まる

元に戻すときは、退避したファイルを元の場所に写す。

### 失敗の扱い

- ビルド、成果物の確認、MCP の確認のどれかが失敗したら、アプリも MCP も入れ替えない。終了コードは 1
- ネットワークの操作（clone、fetch、ls-remote、bun install、push、PR の作成）は、認証切れ、権限、名前解決（ENOTFOUND）、404、利用上限なら1回で止まる。timeout や接続の切断などの一時的なエラーは、2秒、4秒、8秒あけて3回まで試し直す。どちらとも分からないエラーは止まる
- 失敗の回数と最後のエラーは `~/.specter/update/state.json` に残り、`specter status` に出る
- 同時に2つ走らないよう、`~/.specter/update/lock` で排他する。前の実行が落ちて残ったときは、動いていないことを確かめてから消す
- ログは `~/.specter/update/update.log`（1MB を超えたら `.1` に回す）、ビルドのログは `~/.specter/update/build.log`

### 動いている版を残す

`specter update` は Specter を再起動しないので、再起動しないまま2回走らせると、動いている版は previous に入っている。入れ替えの直前（組み上げた版を staging に写して署名を確かめた後）に、動いている Specter のプロセスがどの bundle で動いているかを調べ、その bundle は消さない。

- 調べ方: `ps -o comm=` が `…/Contents/MacOS/ghostty` で終わるプロセスごとに、`lsof -d txt` で実行ファイルを引く。実行ファイルの inode を、`~/Applications/Specter.app` と previous の実行ファイルの inode と比べる。`ps -o comm=` と `lsappinfo` は起動したときのパスのままで、bundle を移した後の場所を出さないので、場所の判定には使わない（2026-12-11 に試験用の bundle で実測した）
- previous が動いていない場合は、previous を消し、入っている版を previous へ移す（いつもの入れ替え）
- previous が動いていて、入っている版は動いていない場合は、previous を残し、入っている版を消す。入っている版は、前の update で入れた版で、いま動いていない
- 両方動いている場合は、何も消さずに止まる。終了コードは 1。この判定はビルドの後に行う。どちらかの Specter を閉じてから走らせ直す
- 生きているプロセスの実行ファイルを lsof で引けない場合も、何も消さずに止まる

どちらを残したかは、update の出力（「前の版 … は動いている（pid …）ので残した。入っていた版 … は動いていないので消した」）と、`specter status` の「前の版」の行に出る。`state.json` の `previous_commit` には、入れ替えた後の previous の中身のコミットを書く。

`scripts/test-specter-keep-running.sh` で確かめられる。入れ先を一時ディレクトリにし、いまのアプリの写しを試験用の bundle ID（`jp.fybe.specter.verify750`）で入れて `open -g -n` で背面に起動する。再起動せずに update を2回走らせて、動いているプロセスの実行ファイル（起動したときの inode）が previous に残ることを見る。両方動いているときに止まること、試験用のアプリを止めた後は previous がいつもどおり入れ替わることも見る。試験用のアプリは pid で止め、LaunchServices の登録を外す。

### 再起動待ち

`specter status` は、入れた時刻（`state.json` の記録。無ければ bundle の mtime）と、動いている Specter の起動時刻を比べる。起動のほうが前なら「再起動待ち: はい」と出す。previous で動いているプロセスがあれば、起動時刻によらず「はい」と出す。各プロセスが入っている版と前の版のどちらで動いているかも出す。Specter を開き直すと新しい版が動く。

アプリと MCP は同じ時点で切り替わる。再起動するまでの間、新しく起動した Claude Code の MCP は新しい版、アプリは古い版で動く。MCP が新しいアプリの機能を前提にする変更を入れたときは、update のあと早めに開き直す。

### 試験用の環境変数

入れ先を一時ディレクトリに変えて、本番と同じ手順を最後まで走らせられる。

| 変数 | 既定 | 中身 |
|---|---|---|
| `SPECTER_HOME` | `~/.specter` | release の checkout、MCP、前の版、退避、状態の置き場 |
| `SPECTER_APP_DIR` | `~/Applications` | この下の `Specter.app` を入れ替える。既定のときだけ LaunchServices に登録する |
| `SPECTER_REPO_URL` | `https://github.com/konaito/specter.git` | clone 元 |
| `SPECTER_UPSTREAM_URL` | `https://github.com/ghostty-org/ghostty.git` | 本家 |
| `SPECTER_REF` | `origin/main` | ビルドする ref。PR のブランチを試すときは `origin/<ブランチ>` |
| `SPECTER_CLAUDE_CONFIGS` | `~/.claude.json` と `~/.cam/profiles/*/.claude.json` | 書き換える .claude.json（コロン区切り） |
| `SPECTER_BUILD_CMD` | `./build-specter.sh` | ビルドのコマンド。`false` にすると失敗の経路を試せる |
| `SPECTER_FORCE` | 0 | 1 なら、入っている版と同じコミットでもビルドし直す |
| `SPECTER_SKIP_UPSTREAM` | 0 | 1 なら本家タグを確かめない |
| `SPECTER_NO_PR` | 0 | 1 なら本家タグのマージまで行い、push と PR は出さない |

本家タグのマージは `scripts/test-specter-upstream.sh` で確かめられる。小さな偽の repo を作り、workflow の衝突を消す側で解くこと、それ以外の衝突で終了コード 3 になること、取り込み済みなら何もしないことを見る。
