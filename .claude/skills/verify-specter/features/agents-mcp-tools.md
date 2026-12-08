# specter-agents の道具

specter-agents は、Specter の中の Claude Code に、分割ペインへ子を起動する道具と親子ツリーを見る道具を出す MCP サーバーです（agents-mcp/src/index.ts）。エージェントと同じ stdio の道でサーバーを起動し、読む道具と set_status を呼びます。

## Sub-features

- `whoami`: 名前、深さと上限、親、子と孫、あと何人作れるか。同じペインの前のセッションから子を引き継いだときは、その案内と、新しい宛先を知らせる子の名前
- `list_tree`: ツリー全体と各エージェントの状態（busy、idle、starting、exited、closed）と、自分から見た続き柄（親、兄弟、子、孫など）
- MCP の instructions: 起動時に、同じペインの前のセッションの子が動いていれば、頭に「whoami を呼ぶ」案内が付く（道具を呼ぶ前でも分かるように）
- `set_status`: 自分の状態を残す（status/<sessionId>.json に書く）
- `inspect_agent`: 会話記録の最新部分と本人の申告
- 呼ばないもの: `spawn_child`、`close_child`、`focus_agent`

## How to get to it (user POV)

- Specter のペインの中の Claude Code が `mcp__specter-agents__whoami` などを呼ぶ。

## Driving it with verify-specter

Preconditions:

- Specter のペインの中の Claude Code から走らせる。
- bun と agents-mcp/node_modules がある（agents_mcp.sh が無ければ入れる）。

- **stdio で4つの道具を呼ぶ。** `OUT=<dir> scripts/mcp_drive.sh`。`<dir>/mcp-drive/checks.tsv` が全部 true で、最後の行が `drive: 12/12 OK (Specter の中)`。
  - whoami の1行目が `名前: ` で始まる
  - set_status で送った値が、一時ディレクトリの `status/<自分の sessionId>.json` にある（副作用）
  - inspect_agent の「本人の申告」に、その値が出る
  - 本物の `~/.specter/status` に、その値が無い
- **親の交代（同じ drive の後半）。** 自分のペインに終わった根 `verify-old-root` と、その子 `verify-kid`（動いている別のセッションの sessionId）を置いた合成のレジストリで、MCP をもう1つ stdio で起こす。`checks.tsv` の `adopt:` の4行が true。
  - instructions の頭が `注意: ` で、`verify-old-root` がある（`mcp-drive/adopt-instructions.txt`）
  - 1回目の set_status の返り値の頭が `引き継ぎ: ` で、`知らせる相手: verify-kid` がある（`mcp-drive/adopt-first-call.txt`）。2回目には付かない
  - 合成のレジストリで、子の parent が自分になり、前の根は子なしで閉じている

## Gotchas

- mcp-drive の whoami は、本物の Specter に AppleScript でペインの一覧を聞く（読むだけ。フォーカスは動かない）。Specter の外では道具が出ないので、`tools を名乗らない` だけを確かめる。
- 前の版と速さを比べるときは、`bun run bench/mcp-latency.ts --label A=<前の index.ts> --label B=<今の index.ts> --registry <写し>` を `lockf -k /tmp/specter-heavy.lock` で包む。`response mismatches: 0` と `registry after: identical` を見る。前の版は `git archive <rev> agents-mcp | tar -x -C <dir>` で出し、node_modules はリンクする。
- spawn_child・close_child は偽の World（agents-mcp/src/testing/fake-world.ts）の上で、bun test の中で確かめている。本物のペインでは確かめていない。
