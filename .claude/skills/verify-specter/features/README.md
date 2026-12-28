# Specter の独自部分の確かめ方の地図

この地図は、Specter で独自に足した部分を、窓を開かずに確かめる手順の正本です。台本を走らせる前に読み、合う機能のファイルを手順として使います。

## 基準の状態

- worktree の中で、`scripts/doctor.sh` の最後の行が `doctor: OK` になっている。
- Specter のペインの中の Claude Code から走らせる（mcp-drive が自分のペインを特定するため）。外から走らせた mcp-drive は、道具が出ないことだけを確かめる。
- 動いている Specter と、本体の checkout の agents-mcp（いま動いている specter-agents）には触らない。

## 進め方の決まり

- 判定は終了コード、テストの件数、逆パッチで落ちたか、応答の1行目と副作用のファイルで行う。
- 不具合を直したら、その不具合を入れ直す逆パッチを agents-mcp/test/reverts か scripts/splittree/reverts に足す。パッチの1行目は `# test: <テスト名>`。

## 証拠と飛ばしたものの書き方

- 証拠はコマンド、終了コード、OUT のパスで示す。
- 窓やペインが要る動きは、この台本では確かめられない。報告では「確かめていない」と書く。

## 機能のファイルの形

各ファイルは H1 と1段落の説明で始め、`Sub-features`、`How to get to it (user POV)`、`Driving it with verify-specter`、`Gotchas` の4つの H2 をこの順に置きます。

## 機能

- [specter-agents の道具](./agents-mcp-tools.md): whoami、list_tree、set_status、inspect_agent（と、呼ばない spawn_child・close_child・focus_agent）
- [直した不具合と不変条件](./agents-mcp-fixes.md): property test、逆パッチ、ツリーの不変条件と反例
- [分割の等分](./split-equalize.md): new_split・閉じた後の等分（SplitTree）
- [全高の列を足す ctrl+d](./new-split-root.md): new_split_root
- [AppleScript の split のフォーカス](./script-split-focus.md): spawn_child の split で新しいペインにフォーカスを移さない（窓が要る、試験用 bundle）
- [進捗バーのエージェントの状態](./agent-status.md): OSC 7501 と状態ファイルから、ペインの上端のバーに Claude Code の状態を色と動きで出す（単体テストと逆パッチは run.sh、見た目は試験用 bundle）
- [終了の確認](./quit-confirm.md): 動いているセッションがあるときの終了のダイアログ（キーと判定は run.sh、実物は試験用 bundle）

## この台本で確かめられないもの

本物の spawn_child・close_child（ペインが開く、閉じる）、幅が実際にそろうか、ctrl+d を押したときの見た目、アプリのビルドと .app の中身（build-specter.sh）、エージェントの状態のバーの見た目とホバーの詳細。どれも窓を開くか、重いビルドが要る。
