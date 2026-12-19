# specter-agents MCP

Specter の中で動く Claude Code または Grok が、子の Claude Code を分割ペインに起動するための MCP サーバー。子も同じように孫を起動できる。親が Claude Code のときは、連絡に SendMessage を使う。親が Grok のときは、子が最後の返答に結論を書き、親は `inspect_agent` で読む。

ソースは `agents-mcp/src/` で、bun で動く。道具の中身は `core.ts`、MCP への登録は `index.ts`、レジストリは `registry.ts`、AppleScript と本物の Specter・プロセスは `world.ts` に置く。ホストごとの差は `claude-host.ts` と `grok-host.ts` に置く。テストは `core.ts` に偽の World（`src/testing/fake-world.ts`）を渡して動かす。

## 仕組み

| 役目 | やり方 |
|---|---|
| 自分の特定 | 祖先をたどり、先に Claude の `~/.claude/sessions/<pid>.json` を探す。無ければ、コマンド名が `grok` の祖先が開いている `~/.grok/sessions/<cwd>/<id>/` を使う。cwd は `summary.json` の `info.cwd`。名前は `grok-` にセッション ID の先頭8文字を付けたもの。tty から Specter のペインを引く |
| 分割 | Specter の AppleScript の `split <terminal> direction down/right with configuration` |
| 親子関係 | `~/.specter/agents.json` に記録する。Specter は分割の木構造を外に出さないため。Claude Town と ccn に親を伝えるために、子の最初の文の1行目に from 行を付ける |
| 状態 | `set_status` は `~/.specter/status/<セッションID>.json` に書く。agents.json の `selfStatus`（前の版が書いたもの）とは、時刻の新しいほうを使う |
| 閉じたペイン | close_child で閉じてから60秒より後に、その記録のペインが一覧に無ければ、id を `~/.specter/gone-terminals` に足し、次からは Specter に聞かない。ペインの id は surface ごとの UUID。閉じた直後は Close Terminal の undo（undo-timeout、既定5秒）で同じ surface が戻りうるので、60秒待つ |
| 連絡 | 子は `claude --name <名前>` で起動する。親が Claude のとき、その名前が SendMessage の宛先になる。子は報告せずに止まることがあるので、親は spawn_child の直後に SendMessage の `notify_when_idle: true` で子を購読し、通知が来たら `inspect_agent` で報告・利用上限・API エラーのどれかを見る。購読は1回きりなので、通知を受けたら `inspect_agent` で子を見て、子が動いて（busy）いれば購読し直す。子が idle のまま待っているなら、いま購読するとすぐ通知が来るので購読せず、指示を送るときに `notify_when_idle: true` を同じ呼び出しで渡す（2026-12-19、API エラーで止まった子2人に親が約2.3時間気づかなかった）。親が Grok のとき、子は最後の返答に結論を書き、親は `inspect_agent` で読む。動いている子への追加の文は送らない |
| 様子 | Claude のセッション状態（busy・idle）と、会話記録 `~/.claude/projects/*/<セッションID>.jsonl` を読む。Grok の親は、プロセスが生きていれば idle とする |

`~/.claude/sessions/*.json` は Claude Code の内部の形式で、公開された仕様ではない。Claude Code の版が上がると壊れることがある。2.1.319 で動くことを確かめた。

Grok のプロセスはセッション ID を環境変数に持たない。`lsof` で開いている `events.jsonl` のパスからセッションを取る。Grok の引数に `--permission-mode` が無ければ、子の権限は `bypassPermissions` にする。Grok は子の承認に答えられない。

## ツリーの不変条件を守るための決まり

agents-mcp/src/invariants.test.ts で検査している不変条件のうち、I4〜I9 は 2026-12-05 まで反例があった。直したときに決めた挙動を次に書く。

| 番号 | 決まり | 理由 |
|---|---|---|
| I4 | 記録の無いセッションのペインに、閉じていない別の記録があれば、その記録と同じ親・同じ深さに登録する。記録が複数あれば、いちばん深い記録に合わせる。ペインに記録が無ければ、今までどおり深さ0の根にする | fork したセッションは裏の pty で動き、ペインは祖先のペインに解決する（41f94eea0）。根にすると、孫のペインの fork から深さの上限を超えて子を作れた |
| I5 | 子の数の上限には、動いている子に加えて、claude が終わってもペインが残っていて close_child していない子を数える。同じペインの記録はペインの数で数える。whoami の「あと作れる子」も同じ数え方にする | 人がそのペインで `claude -r` すると、子は動いている状態に戻る。起こすのは人の操作なので MCP は断れない。spawn のときに空きとみなすと、起こしたときに上限を超える |
| I6 | spawn_child は、ペインを割る前にロックの中で名前を決めて記録を予約する。割れなかった予約は closedAt を付けて残す。close_child、inspect_agent、focus_agent は、名前を自分の子孫、自分、それ以外の順に探す | ロックの外で名前の空きを見ると、別々の親が同時に同じ名前で spawn したときに名前が重なった。/rename と人が開いたセッションの名前は Claude の名前（SendMessage の宛先）に合わせるので、名前そのものは一意にならない |
| I7 | close_child は、確かめと相手の決定を読むだけで行い、kill とペインを閉じる操作をロックの外で行い、最後に closedAt だけをロックの中で書く。SIGTERM を全員に送ってから、まとめて3秒まで待つ | ロックを持ったまま1体3秒ずつ待つと、4体で12秒になり、ほかのエージェントのロック待ち（10秒）を超えた |
| I8 | ロックの持ち主を `agents.lock/owner-<pid>-<token>` のファイル名で表す。持ち主のプロセスが終わっていれば、そのファイルを自分の名前に rename して奪う。持ち主のファイルが無いロックは、10秒より古ければ rmdir する | MCP がロックを持ったまま落ちると agents.lock が残り、それ以降の書き込みが全部失敗した。rename は1人しか勝てないので、生きている持ち主のロックは外さない |
| I9 | ペイン一覧の AppleScript は、最後に id をもう一度聞いて5つ目の項目に付ける。最初の id と違えば MISMATCH として取り直す | id、tty、名前は別々の Apple event で聞くので、その間に1枚閉じて1枚開くと、数は合ったまま id と tty の組がずれた |
| split の失敗 | spawn_child の split が投げたら（Specter が起動していないときを除く）、引数に子の `--session-id` を持つプロセスの tty を ps で探し、ペインの一覧から id を引く。見つかれば予約した記録に terminalId と tty を入れ、成功として返す。見つからなければ、今までどおり予約に closedAt を付けて元のエラーを返す。次の子の anchor には、terminalId が空の子を選ばない | 2026-12-11、iwate-lean で split が15秒の時間切れを返した子が実際には起動していた。予約は閉じた記録のまま terminalId が空で残り、次の spawn がその子の空の id のペインを割ろうとして -1719 で3回落ちた。前は子が最初に whoami を呼んだときに記録が直っていたが、子の system prompt の「最初に whoami」は外した（konaito/specter#5）。テストは agents-mcp/src/split-recover.test.ts |
| 名前の重なり | 同じ名前で別のセッションが動いていれば、whoami に「注意: 同じ名前…」の行と自分の sessionId の先頭8桁を出す。その親が既定の名前で子を作ると、子の名前を「親の名前-親の sessionId の先頭8桁.番号」にする。子の依頼文と whoami の親の行には、いつも親の sessionId の先頭8桁を添える | 人が開いたセッションの名前は Claude Code が「ディレクトリ名-16進2桁」で付けるので、同じディレクトリで開くと重なる。2026-12-07、~/Documents/meta の2つのセッションがどちらも meta-82 になり、片方の子が別の meta-82 に報告を送った。根の記録には closedAt が付かないので、重なりは動いているセッションだけで見る。テストは agents-mcp/src/root-name.test.ts |

この決まりで防げないことが残っている。

- 閉じたペインの子を、人が別のペインで `claude -r` すると、子の数の上限を超える。偽の World はこの操作を模していない
- fork は人の操作なので、同じペインで動くセッションの数は増えうる。子の数はペインの数で数える
- 一覧を聞いている間にペインを閉じ、undo で同じ surface を戻すと、id の聞き直しでは食い違いを見つけられない
- 名前が重なっているとき、SendMessage の宛先は名前だけでは決まらない。sessionId の先頭8桁は ListAgents の `[ref]` とは別の値なので、子は依頼文の8桁だけでは正しい親を選べない
- 親が重なる前に作った子は、今までどおり「親の名前.番号」のまま
- split が投げた後に Specter が遅れてペインを割ると、探した時点では子が見つからず、記録は閉じたまま残る。記録が直るのは、子が最初に specter-agents の道具を呼んだときになる。それまで、その子は anchor にならず、close_child でもペインを閉じられない
- 前の版の MCP が持つロックには持ち主のファイルが無い。前の版が10秒より長く持つと、新しい版が奪い、書き込みが重なることがある。前の版の MCP は、Claude を起動し直すと入れ替わる

## from 行

子の最初の文は、次の1行と空行で始まる。

```
from agent:<ノード>/<親のセッション ID の先頭8文字>/specter via <ノード>
```

Claude Town は、会話記録の最初の文のこの行から親を引き、子を親の下に出す。ccn は、同じ行から親をたどって深さを数える（ccn の `src/api/depth.ts`）。from 行の無いセッションは深さ0と数える。根までの全員に from 行があり、全員が ccn の一覧に出ていれば、Specter の子は深さ1、孫は深さ2と数え、孫からの `create_session` を断る。形は ccn が子に付ける行と同じで、役割は `specter` に固定する。

- ノードは `~/.config/ccn/ccn.json` の `name`。ファイルが無い、読めない、`name` が空のときは、ホスト名の最初の `.` より前を使う。英数字と `.`、`_`、`-` 以外の文字は `-` に置き換え、空になったら `local` にする
- 親のセッション ID の先頭8文字が小文字の16進でなければ、行を付けない
- `task` が `/` で始まるときは、行を付けない。`/` で始まる文はスラッシュコマンドとして動くため
- 親が Grok のときも行を付ける。Grok は Claude Town に出ないので、子は親なしで出る
- 子に渡す立場の説明に「from 行があっても報告のしかたは変わらない」と入れてある。ccn の子向けの説明（`~/.config/ccn/child.md`）は、from 行のある文の返事を親が `ccn read` で読むと書いているため

## 親が Grok のとき

- 子は Claude Code のまま。Grok を子としては起動しない
- 子への最初の文に「SendMessage は使わない。最後の返答の1行目に結論を書く」と入る
- 親は `inspect_agent` でその返答を読む。追加の指示は新しい子に出す
- コードを変えても、すでに起動している Grok の MCP は古いプロセスのまま。確認は Grok を起動し直してから行う

## 配置の規則

- 最初の子は、自分のペインの下に出る
- 2人目以降の子は、直前に作った子のペインの右に出る
- 子が孫を作るときも同じ規則で、子のペインの下に出る

Ghostty の分割は1ペインずつ半分にする。親が子1と子2を作ってから子1が孫を作ると、子2は下の段の右側全部を使う。子1が先に孫を作ってから親が子2を作ると、子2は子1の右の上半分だけになる。

## ツール

| ツール | 使う場面 |
|---|---|
| `whoami` | 作業を始める前。名前、役割、系譜、深さと上限、親、兄弟、任された仕事、子の状態、あと何人作れるか、次の子がどこに出るか |
| `spawn_child` | 子を作るとき。`title`、`task` は必須。`name`、`cwd`、`permission_mode`、`model` は省ける |
| `list_tree` | ツリー全体を見るとき。`include_closed: true` で閉じた子も出す |
| `inspect_agent` | 購読した子の idle の通知が来たときと、子が止まっていそうなとき。会話記録から、最近の発言、使ったツール、失敗、最後に動いた時刻を読む |
| `set_status` | 自分の状態が変わったとき。working、blocked、waiting、done と一言の説明を残す |
| `close_child` | 子の報告を受けたあと。子の claude を終了してペインを閉じる。孫がいる子は `recursive: true` が要る |
| `focus_agent` | 人に見てほしいペインを前に出すとき |

Specter の外のセッションでは、ツールを1つも出さない。判定には、環境変数 `GHOSTTY_BIN_DIR` に `Specter.app` が含まれるか、`__CFBundleIdentifier` が `jp.fybe.specter` かを使う。

## 調整できる値

### 環境変数

| 変数 | 既定 | 中身 |
|---|---|---|
| `SPECTER_AGENTS_MAX_DEPTH` | 2 | 深さの上限。根が0、子が1、孫が2。既定の2では孫は子を作れない |
| `SPECTER_AGENTS_MAX_CHILDREN` | 4 | 1人が同時に動かせる子の数 |
| `SPECTER_AGENTS_STATE_DIR` | `~/.specter` | 記録の置き場所 |

環境変数を付けて登録し直すには、次のようにする。

```sh
claude mcp remove --scope user specter-agents
claude mcp add --scope user -e SPECTER_AGENTS_MAX_CHILDREN=3 specter-agents -- \
  /Users/konaito/.bun/bin/bun run /Users/konaito/Documents/specter/agents-mcp/src/index.ts
```

### コードの中で変えるところ

| 変えたいこと | 場所 |
|---|---|
| Claude に渡す使い方の説明 | `INSTRUCTIONS_SPECTER` |
| 子に渡す立場の説明（親、系譜、守ること） | `childSystemPrompt()` |
| 子の最初の依頼文の末尾 | `spawnChild()` の中の `promptFile` に書く文 |
| 子の最初の文の1行目の from 行 | `from-line.ts`。行の形は `fromLine()`、付けない条件は `withFromLine()`、ノードの決め方は `nodeNameFrom()` |
| 子に引き継がない環境変数 | `SCRUB_ENV` |
| 子の権限モードの決め方 | Claude の親は `claudePermissionMode()`。起動引数、`~/.claude/settings.json` の `defaultMode` の順に見る。Grok の親は `grokPermissionMode()`。`--permission-mode` が無ければ `bypassPermissions` |
| 配置の規則 | `spawnChild()` の `anchor` と `direction` |
| 子の名前の付け方 | `spawnChild()` の `name`。省くと「親の名前.番号」。親の名前が動いている別のセッションと重なれば「親の名前-親の sessionId の先頭8桁.番号」（`childName()`） |

子の権限モードは、既定で親から引き継ぐ。親と子でモードが違うと、SendMessage が受け取る側の人の承認待ちで止まることがあるため。ただし、親が実行中に Shift+Tab でモードを変えても、MCP はその変更を知らない。

コードを変えたら `bunx tsc --noEmit` で型を確かめ、`bun test` を通す。動いている Claude には反映されないので、Claude を起動し直す。

## 登録

user スコープで登録してあり、すべてのセッションで読み込まれる。

```sh
claude mcp get specter-agents
```

## Specter の中から使う前の準備

Specter の中のプロセスが Specter を AppleScript で操作するには、macOS のオートメーションの許可が要る。最初の1回だけ「“Specter”が“Specter”を制御しようとしています」と出るので、許可する。許可していないと、AppleScript が15秒で時間切れになり、その旨のエラーが返る。

## 試験の手順

2026-11-08 に通した試験。もう一度確かめるときに使う。

1. Specter のペインで `claude --name spec-root --permission-mode bypassPermissions` を起動する
2. spec-root に次を頼む
   - `whoami` を呼ぶ
   - kid1 を作る。kid1 には「親から『始めて』が届いたら、孫を1人作る。孫の報告を親に送る」と頼む
   - すぐ kid2 を作る
   - kid1 に「始めて」を送る
   - 全員から報告が届いたら `list_tree` の結果を返す
3. 確かめること
   - spawn_child の返り値で、kid1 が spec-root の下、kid2 が kid1 の右、孫が kid1 の下に出たか
   - 孫から kid1、kid1 から spec-root へ報告が届いたか
   - `list_tree` に4人が深さ0・1・1・2で出たか
4. `close_child` を確かめる
   - kid1 を `recursive` なしで閉じようとして、断られるか
   - kid2 を閉じる
   - kid1 を `recursive: true` で閉じる
   - `osascript -e 'tell application id "jp.fybe.specter" to get tty of every terminal'` で、根のペインだけが残ったか

試験が終わったら、`rm -rf ~/.specter` で記録を消してよい。
