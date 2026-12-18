# 進捗バーのエージェントの状態

各ペインの上端のバー（高さ 2pt）に、そのペインで動く Claude Code の状態を色と動きで出す（konaito/specter#9 の §8）。情報源は2つある。claude が出す OSC 7501（Program Status Protocol rev 0.4）と、hook が書く状態ファイル（`~/.local/state/specter/agent-status/<source>-<sessionId>.json`、契約 v1.2）。どちらも無いペインは、これまでどおり OSC 9;4 の進捗を出す。

## Sub-features

- 青の往復: 7501 の根が working。状態ファイルの main が running なら「メイン稼働」、そうでなければ「詳細不明の稼働」
- 紫の往復: 根が working、ファイルが古くない、main が idle で turnId が同じ、背面の処理かサブエージェントが動いている
- 黄の静止: 根が blocked（許可、AskUserQuestion、Plan の承認）。根が無いペインでは、古くないファイルの attention が required のとき。落ち着きの待ち（0.3 秒）を飛ばしてすぐ出す
- 灰の往復: このターンの close-check が checking
- 灰の静止: 根が error、interrupted、根があるのにファイルが古い、close-check が ok でも緑の条件が欠けている
- 緑の静止: 根が idle か done、close-check が ok でこのターンのもの、サブエージェントと背面が空、attention が required でない、pid と procStart が生きて一致、ファイルが古くない、main が idle で同じターン
- 赤の静止: このターンの close-check が ng
- 何も出さない: ふつうの待機
- ファイルの照合: tty がペインの pty と一致、pid の制御端末（sysctl の e_tdev）が tty の st_rdev と一致、開始秒が procStart と一致
- 古さ: `main.updatedAt` が、そのペインで根が working か blocked に移った最後の時刻より新しいこと。`main.updatedAt` が無いファイルは古い
- 新しいプロンプト（OSC 133 A）とプロセスの終了で、working と blocked の記録を消す
- ホバー: 上端 18pt にポインタがあると、状態、件数、待ちの理由、close-check の理由を出す
- 設定 `agent-status-indicator = false` で、7501 の問い合わせに答えず、バーは OSC 9;4 だけになる

## How to get to it (user POV)

- Specter のペインで claude を動かす。応答中は青、許可や質問を待つと黄になる。
- hook が状態ファイルを書いていれば、背面だけが動くと紫、close-check の結果で緑か赤になる。
- 上端にポインタを置くと詳細が出る。

## Driving it with verify-specter

窓の要らない確認（run.sh に入っている）:

- `agentstatus`: `scripts/agentstatus/test.sh`。状態ファイルの読み取り、照合、色と優先順位の決め方の Swift Testing を swiftc で回す。33件
- `agentstatus-revert`: `scripts/agentstatus/reverts.sh`。緑の条件や照合の決まりを1つずつ外す逆パッチ8件で、対応するテストが落ちる。`agentstatus-revert/revert-check.tsv` が全部 yes
- `zig-program-status`（`--with zig`）: `src/termio/program_status.zig` と C の enum のテスト

窓が要る確認（run.sh には入れていない）:

1. `scripts/test_bundle.sh start` で試験用 app を背面に起動する。最後の行が pid。終了コード 3 は起動の間に前面が変わったことを示すので、原因を調べるまで先に進まない。
2. `uv run --with pillow --with numpy scripts/agent_live.py --pid <pid> --out <本体の checkout>/artifacts/<名前>`。最初の窓の選ばれたタブの先頭3枚のペインを使う。
   - 場面: OSC 9;4 の5状態、7501 だけの青と黄、9;4 の上に 7501 を重ねて外す、新しいプロンプトで黄が消える、状態ファイルの紫・青・緑・赤・灰（往復と静止）・優先順位、根が無いペインで緑にならない、障害の注入8通り、3枚のペインに紫・赤・黄を同時に出す
   - 判定: `checks.tsv` が全部 OK（2026-12-19 に 81件と、新しいプロンプトの場面を足した後の osc7501 で16件、claude-steps の14段階と monitor の6件）。終了コード 0
   - 表示までの時間: `latency.tsv`（tty に書いた時刻から `agent indicator tty=... phase=...` のログまで）
   - 前面: `front.tsv` の撮影ごとの `test_app_in_front` が全部 no
3. 本物の claude で確かめるときは `--phases claude` を付ける。3枚のペインで haiku を起動し、許可、AskUserQuestion、Plan の承認を出させる。`claude-timeline.tsv` に色の移り変わり、`checks.tsv` に青と黄を画面とログのどちらで見たか（screen+log、log-only）が残る。CLAUDE_CONFIG_DIR は走らせる環境の値を渡す。
4. §9 の観測テストの残りは `--phases claude-steps,monitor` で流す。
   - claude-steps: 1枚目のペインで haiku を起動し、通常の応答、長いツール（`sleep 6`、settings で許可済み）、許可（Enter）、取り消し（Esc）、Esc の中断と再開、許可待ちの最中の kill -9 を順に行う。`claude-steps.tsv` に段階ごとの PASS/FAIL と、操作から `agent indicator` のログまでの秒が残る（claude の応答の時間を含む）
   - monitor: 状態ファイルの置き場を別名に移して戻し、新しいファイルが表示に届くことを見る。本物の置き場を改名するので、hook が書いている間（Claude Code が動いている間）は流さない。置き場を作り直した後は、定期の見直し（rescanInterval 2秒）まで監視が付け直されないので、ログに closeNG が出るのを待ってから撮る
   - claude の debug ログは、終わるときに `programStatus=` の行だけを `*.status.log` に残して消す。設定や接続先の行が入るため
5. `scripts/test_bundle.sh stop <pid>` で止め、`scripts/test_bundle.sh unregister` を走らせる。台本は終わるときに自分が書いた `verify-specter-*.json` を消す。

障害の注入でどの理由で弾かれたかは、`log.txt` の `agent status file name=... match=...` と `rejected ... err=...` で見る。

## Gotchas

- 撮影の色は RGB で比べない。窓の撮影は色空間が変わる（9;4 の青は (52,120,246) に写った）。agent_bar.py は色相で分ける。
- 9;4 の割合のバーには薄い下地が無い。「一部だけ」はペインの幅と比べて判定する（校正で 9;4;1;100 を出してペインの位置と幅を測る）。
- AppleScript の window 1 の選ばれたタブと、CGWindowList の先頭の窓は一致しない。タブごとに別の窓になる。台本は校正のバーが出た窓を撮る。
- AppleScript の変数名は大文字小文字を区別しない。`TB` と `tb` はぶつかる。
- haiku の応答は速く、許可と質問のペインの青は 0.1〜0.6 秒しか出ない。撮影では拾えず、ログだけで見えることがある（log-only）。
- 青は 9;4 の不定の進捗と同じ色なので、根が working になってから落ち着きの待ち（0.3 秒）の間は 9;4 のバーが見えている。
- ホバーの詳細は、ポインタを動かさないと出ないので、背面の試験では確かめられない。
- `screencapture -l` が「could not create image from window」で失敗することがある（2026-12-19 に2回、窓は CGWindowList にあった）。撮り直すと撮れた。台本は1秒おきに5回まで撮り、撮れなければ `front.tsv` に `screen unavailable` と残す。claude の段はログで判定を続け、ほかの場面は NG にする。
- 試験の状態ファイルは本物の置き場（`~/.local/state/specter/agent-status/`）に書く。名前は `verify-specter-` で始める。hook が書く本物のファイルは、試験用 app のペインの tty と一致しないので、照合で落ちる。
- ペインのモデルの tty は、表面の作成の時点ではまだ空。照合のたびに取り直す（2026-12-19、作成の時点で取った値が nil のままで、状態ファイルが一度も照合されなかった）。
