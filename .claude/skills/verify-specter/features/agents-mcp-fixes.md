# 直した不具合と不変条件（agents-mcp）

これまでに直した specter-agents の不具合を property test にしたものと、親子ツリーの不変条件の検査です（agents-mcp/src/fixes.test.ts、agents-mcp/src/invariants.test.ts）。台帳は本体の checkout の artifacts/own/fixes.tsv と invariants-ts.tsv にあります。

## Sub-features

- 不具合7件の property test（931f7e5 が2件、41f94ee、f5b91d7、3dff95e、f178c55、f28de85）と、名前の重なり（c6622d7）の例のテスト（src/root-name.test.ts）
- 親の交代（src/adopt.test.ts）。ペインの claude が終わった後、同じペインで開いた別の sessionId のセッションが、前のセッションの子を引き継ぐ。前のセッションが生きていれば fork として扱い、引き継がない。古い版（733bf61a4）の core.ts を git から取り出して、同じレジストリを読み書きさせる互換のテストも入る
- 逆パッチ17件（agents-mcp/test/reverts/*.patch）で、それぞれのテストが落ちること。引き継ぎの3件（adopt、adopt-fastpath、adopt-refused）、子孫のペインの範囲ごと割る配置の1件（subtree-span）、spawn_child の速さの3件（7-spawn-terms、7-split-guard、7-closed-kids）、split の失敗の2件（5-split-recover、5-anchor-pane）を含む
- ツリーの不変条件（I1〜I12）の乱数・網羅の検査。I1〜I5 の乱数の列には fork と親の交代（開き直しと resume）も入る
- spawn_child の速さ（agents-mcp/src/spawn-speed.test.ts、konaito/specter#7）。子孫のペインもセッションの無い子もいなければ、split の前にペインの一覧（osascript）を取らない。Specter が起動しているかは、split の osascript の頭（tell の外）で確かめる。split の文そのものは golden.test.ts の文面のまま。close_child した子（closedAt があってセッションが無い）は、ペインの有無を聞かずに数えない
- split の失敗（agents-mcp/src/split-recover.test.ts、konaito/specter#5）。split が投げても子のコマンドが起動していれば、ps で見つけた tty からペインの id を引き、記録を埋めて成功として返す。子が道具を1つも呼ばなくても、親の list_tree に出て、close_child でそのペインを閉じられる。見つからなければ今までどおり閉じた予約を残して元のエラーを返す。terminalId が空の子は次の anchor にしない。子の system prompt に「最初に whoami」は無い
- 深さの上限（agents-mcp/src/depth.test.ts）。既定は2で、孫（深さ2）の spawn_child は断られる。whoami は「深さ: n / 上限 2」と出す
- I4〜I9 は 2026-12-05 に直し、反例を再現するテストを test に戻した。直し方は docs/03-agents-mcp.md の「ツリーの不変条件を守るための決まり」にある
- 成り立たない不変条件（I11 の旧版、41f94eea0 の読み方）の反例。test.failing で残してある

## How to get to it (user POV)

- 開発者が agents-mcp を直した後に回す。利用者から直接は見えない。

## Driving it with verify-specter

Preconditions:

- agents-mcp/src に未コミットの変更が無い。

- **テスト。** `scripts/agents_mcp.sh`。最後の行が `bun test exit=0  typecheck exit=0`。
- **逆パッチ。** `OUT=<dir> scripts/mcp_revert.sh`。`<dir>/mcp-revert/revert-check.tsv` の reverted_fails と clean_passes が全部 yes、最後の行が `patches=17`。

- **split が投げた後に子を見つける道の実機（窓が要る、run.sh には入れていない）。** `scripts/test_bundle.sh start` で試験用 app を背面に起動し、`cd agents-mcp && bun run test/recover-live.ts --bundle jp.fybe.specter.verify --out <本体の checkout>/artifacts/<名前> [--root <割るペインの id>]`。終了コード 0 で、`<out>/checks.tsv` が全部 OK（11件）。既存のペインを割るだけで、新しい窓とタブは開かない。子のペインでは claude を起こさない。逆パッチ（5-split-recover と 5-anchor-pane）を当てると5件が NG になり、次の spawn が本物の -1719 で落ちる（2026-12-19）

## Gotchas

- test.failing の反例テストが「passed」で落ちたら、反例が直った印。テストの failing を外し、台帳の分類を書き換える。
- 逆パッチが当たらなくなったら（コードを動かした）、同じ不具合を入れ直す形でパッチを作り直す。`git diff --relative` を agents-mcp の中で取り、1行目に `# test: <テスト名>` を足す。
- I1〜I5 の網羅（長さ3まで、4,369列）は数十秒かかる。
- 引き継ぎを本物のレジストリの写しで再生するときは `agents-mcp/test/adopt-replay.ts` を使う。stateDir が `~/.specter` なら止まる。spawn・close・focus は呼ばれたら止まる。
- 古い版との互換のテストは git の履歴（733bf61a4）を読む。浅い clone では落ちる。
