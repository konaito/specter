---
name: verify-specter
description: Specter（Ghostty v1.4.0 の macOS 専用 fork、bundle ID jp.fybe.specter）で独自に足した部分を、窓を開かず、動いている Specter と specter-agents に触らずに確かめる台本。specter-agents の MCP サーバー（agents-mcp）のテスト・不具合の逆パッチ・stdio での道具の呼び出し、分割の等分（SplitTree）のテストと逆パッチ、進捗バーのエージェントの状態（OSC 7501 と状態ファイル）のテストと逆パッチ、new_split_root と OSC 7501 の記録の Zig テストを1本で走らせ、証拠を本体の checkout の artifacts/ に残す。agents-mcp や SplitTree を直した・削った・速くした後に「壊していない」を判定するときに使う。
---

# verify-specter

Specter の独自部分（`git log --author=konaito` の差分）を確かめる。判定は終了コード、テストの件数、逆パッチで落ちたか、MCP の応答の1行目と副作用のファイルで行う。画面の文言では判定しない。

## 前提と禁止

- worktree の中で走らせる。台本は自分の場所から worktree の根と本体の checkout を割り出す。
- agents-mcp/src と macos/Sources に未コミットの変更が無いこと（逆パッチの確認が作業ツリーに当てて戻すため。doctor が見る）。
- 本物の spawn_child・close_child・focus_agent は呼ばない。ペインが開き、人の画面とフォーカスが動く。mcp-drive も呼ばない。
- 本物の ~/.specter/agents.json には書かない。mcp-drive は写しを一時ディレクトリに置き、SPECTER_AGENTS_STATE_DIR で向ける。
- `build-specter.sh --install` と ~/Applications/Specter.app の置き換えはしない。この台本はアプリを作らない。
- 重い処理（zig build test）は `lockf -k /tmp/specter-heavy.lock` で包む（台本の中で包んである）。

## Launch

```bash
.claude/skills/verify-specter/scripts/run.sh [--out DIR] [--skip mcp,revert,drive,splits,splits-revert,agentstatus,agentstatus-revert,quitconfirm,quitconfirm-revert] [--with zig]
```

- `--out` を省くと `<本体の checkout>/artifacts/verify-specter/<ブランチ>-<時刻>/` に置く。
- 終わりの合図は標準エラーの `[verify-specter] evidence: <OUT>  failed_steps=<数>`。終了コードは落ちた手順の数（0 なら全部通った）。
- `--skip` で飛ばした手順は summary.tsv に `skipped`、`--with zig` を付けなかった Zig の手順は `not-run` と残る。飛ばした手順を確かめたと報告しない。
- サーバーを立てっぱなしにする手順は無い。mcp-drive は自分で起動した MCP サーバーを呼び終わったら閉じる。

| 手順 | スクリプト | 通る条件 |
|---|---|---|
| doctor | scripts/doctor.sh | bun・xcrun・lockf・patch がある、空きが 20GB 以上、agents-mcp/src と macos/Sources がきれい。最後の行が `doctor: OK` |
| agents-mcp | scripts/agents_mcp.sh | `bun test`（property test・不変条件・反例の test.failing を含む）と `bun run typecheck` が 0 |
| mcp-revert | scripts/mcp_revert.sh | agents-mcp/test/reverts の逆パッチ17件それぞれで対応するテストが落ち、戻すと通る。`mcp-revert/revert-check.tsv` が全部 yes |
| mcp-drive | scripts/mcp_drive.sh | features/agents-mcp-tools.md の判定が全部 OK（`mcp-drive/checks.tsv`） |
| splits | scripts/splits.sh | scripts/splittree/test.sh（SplitTree の XCTest 相当と property test を swiftc で回す）が 0 |
| splits-revert | scripts/splits_revert.sh | scripts/splittree/reverts.sh が 0（逆パッチ3件それぞれで対応するテストが落ちる） |
| agentstatus | scripts/agentstatus.sh | scripts/agentstatus/test.sh（状態ファイルの読み取り、照合、色と優先順位の Swift Testing を swiftc で回す）が 0 |
| agentstatus-revert | scripts/agentstatus_revert.sh | scripts/agentstatus/reverts.sh が 0（逆パッチ9件それぞれで対応するテストが落ち、戻すと全部通る）。`agentstatus-revert/revert-check.tsv` が全部 yes |
| quitconfirm | scripts/quitconfirm.sh | scripts/quitconfirm/test.sh（終了の確認のキー操作と、動いているプロセスの判定を swiftc で回す）が 0 |
| quitconfirm-revert | scripts/quitconfirm_revert.sh | scripts/quitconfirm/reverts.sh が 0（逆パッチ4件それぞれで対応するテストが落ち、戻すと全部通る） |
| zig-new-split-root | scripts/zig_new_split_root.sh | `--with zig` のときだけ。`zig build test -Dtest-filter=new_split_root` が 0 |
| zig-program-status | scripts/zig_program_status.sh | `--with zig` のときだけ。OSC 7501 の記録と C の enum の Zig テストが 0 |

## Doctor

```bash
.claude/skills/verify-specter/scripts/doctor.sh
```

読むだけ。worktree、本体の checkout、ブランチ、未コミットの数、ツールの版、空き、Specter の中か外か、load average を出す。最後の行が `doctor: OK` でなければ走らせない。空きが 20GB を切っていたら止めて親に報告する。

## Drive

機能ごとの手順は features/ にある。まず features/README.md を読む。

- 道具の応答の速さや中身を前の版と比べるときは、`agents-mcp/bench/mcp-latency.ts`（warm、応答の全文とレジストリを比べる）と `agents-mcp/bench/mcp-cold.ts`（起動直後の1回目）を使う。どちらもレジストリの写しを一時ディレクトリに置く。比べ方は features/agents-mcp-tools.md の Gotchas にある。

## Evidence

`<OUT>/` に残るもの:

- `meta.txt`: worktree、ブランチ、HEAD、未コミットの数、開始と終了の時刻、load average、落ちた手順の数
- `summary.tsv`: 手順ごとの終了コード、秒数、コマンド
- `<手順>.log`: 各手順の出力そのまま
- `mcp-revert/revert-check.tsv` と `mcp-revert/<パッチ>.reverted.log|.clean.log`
- `mcp-drive/checks.tsv` と各道具の応答（`whoami.txt` など）
- `splits-revert/` の下に reverts.sh のログ
- `agentstatus-revert/revert-check.tsv` と各パッチの `<名前>.reverted.log`、`clean.log`

報告には、走らせたコマンド、終了コード、OUT のパスを書く。確かめた方法（単体テスト、逆パッチ、stdio での呼び出し）を書き分ける。窓とペインが要るもの（spawn_child・close_child の本物の動き、幅が実際にそろうか、ctrl+d の見た目）は、この台本では確かめていないと書く。

## Cleanup

```bash
.claude/skills/verify-specter/scripts/cleanup.sh <OUT>
```

run.sh は最後に自分で呼ぶ。消すのは mcp-drive が作った `verify-specter-state.*`（一時ディレクトリのレジストリの写し）だけ。証拠の OUT は残す。プロセス名で止めない。この台本が起動するのは mcp-drive の MCP サーバー（stdio の子、呼び終わると閉じる）と swiftc で作ったテストの実行ファイルだけ。

## Helpers

| スクリプト | 使い方 |
|---|---|
| scripts/run.sh | `run.sh [--out DIR] [--skip ...] [--with zig]` 全手順 |
| scripts/doctor.sh | `doctor.sh` 走らせる前の確認 |
| scripts/agents_mcp.sh | `agents_mcp.sh` bun test と typecheck |
| scripts/mcp_revert.sh | `OUT=<dir> mcp_revert.sh` agents-mcp の逆パッチ |
| scripts/mcp_drive.sh | `OUT=<dir> mcp_drive.sh` stdio で道具を呼ぶ |
| scripts/splits.sh | `splits.sh` SplitTree のテスト |
| scripts/splits_revert.sh | `OUT=<dir> splits_revert.sh` SplitTree の逆パッチ |
| scripts/zig_new_split_root.sh | `zig_new_split_root.sh` Zig 側のテスト（重い） |
| scripts/agentstatus.sh | `agentstatus.sh` エージェントの状態の Swift のテスト |
| scripts/agentstatus_revert.sh | `OUT=<dir> agentstatus_revert.sh` エージェントの状態の逆パッチ |
| scripts/quitconfirm.sh | `quitconfirm.sh` 終了の確認のテスト |
| scripts/quitconfirm_revert.sh | `OUT=<dir> quitconfirm_revert.sh` 終了の確認の逆パッチ |
| scripts/quit_confirm_live.py | `python3 quit_confirm_live.py --out <dir> [--app <.app>] [--claude]` 試験用 bundle に終了を頼み、ダイアログの出方を AX で判定する（features/quit-confirm.md） |
| scripts/quit_drive.swift | quit_confirm_live.py が swiftc で組む。試験用 bundle だけに終了の要求とボタン操作を送る |
| scripts/zig_program_status.sh | `zig_program_status.sh` OSC 7501 の記録の Zig テスト（重い） |
| scripts/agent_live.py | `uv run --with pillow --with numpy agent_live.py --pid <pid> --out <dir> [--phases osc94,osc7501,files,faults,multi,claude,claude-steps,monitor,disabled] [--claude <claude の実行ファイル>]` 試験用 bundle のペインに OSC と状態ファイルを入れ、撮影とログでバーを判定する（features/agent-status.md） |
| scripts/agent_hooks_live.py | `uv run --with pillow --with numpy agent_hooks_live.py --pid <pid> --out <dir> --hooks-repo <claude-config の worktree> [--claude <claude の実行ファイル>] [--scenes ...] [--real-max N] [--fake-close-check] [--stop-hook-delay 秒]` 本物の claude に claude-config の hook を入れて試験用 bundle のペインで動かし、hook の状態ファイルと 7501 の両方からバーを判定する（features/agent-status.md の「hook との通し」） |
| scripts/agent_bar.py | `uv run --with pillow --with numpy agent_bar.py <label> <png>...` 撮影からバーの色と動きを出す |
| scripts/agent_state.py | `agent_state.py write <dir> <name> <pid> <tty> <case>` 試験用の状態ファイル（契約 v1.3）を書く |
| scripts/winlist.swift | agent_live.py が swiftc で組む。pid の窓の CGWindowID と位置を出す |
| scripts/cleanup.sh | `cleanup.sh <OUT>` |
| scripts/test_bundle.sh | `test_bundle.sh start [<.app>] [-- <設定の引数>...]` / `stop <pid>` / `unregister` 試験用 bundle（jp.fybe.specter.verify）を背面で起動する、止める。窓が要る手順（features/script-split-focus.md、split-equalize.md の layout-live、agent-status.md）で使う。署名は `build-specter.sh --check-sign` の identity。start は起動から8秒、0.2秒おきに前面を見て、変わったら終了コード 3。`--` の後ろは `open --args` で試験用 app だけに渡す（設定ファイルは本人の Specter と共有なので書かない） |
| agents-mcp/test/revert-check.sh | `revert-check.sh [ログの置き場]` 逆パッチを1件ずつ当てる。パッチの1行目 `# test: <テスト名の正規表現>` |
| agents-mcp/test/drive.ts | `bun run test/drive.ts <証拠の置き場> [--registry <agents.json>]` |
