# specter-agents MCP

Specter の中で動く Claude Code または Grok が、子の Claude Code を分割ペインに起動するための MCP サーバー。子も同じように孫を起動できる。親が Claude Code のときは、連絡に SendMessage を使う。親が Grok のときは、子が最後の返答に結論を書き、親は `inspect_agent` で読む。

ソースは `agents-mcp/src/` で、bun で動く。ホストごとの差は `claude-host.ts` と `grok-host.ts` に置く。

## 仕組み

| 役目 | やり方 |
|---|---|
| 自分の特定 | 祖先をたどり、先に Claude の `~/.claude/sessions/<pid>.json` を探す。無ければ、コマンド名が `grok` の祖先が開いている `~/.grok/sessions/<cwd>/<id>/` を使う。cwd は `summary.json` の `info.cwd`。名前は `grok-` にセッション ID の先頭8文字を付けたもの。tty から Specter のペインを引く |
| 分割 | Specter の AppleScript の `split <terminal> direction down/right with configuration` |
| 親子関係 | `~/.specter/agents.json` に記録する。Specter は分割の木構造を外に出さないため |
| 連絡 | 子は `claude --name <名前>` で起動する。親が Claude のとき、その名前が SendMessage の宛先になる。親が Grok のとき、子は最後の返答に結論を書き、親は `inspect_agent` で読む。動いている子への追加の文は送らない |
| 様子 | Claude のセッション状態（busy・idle）と、会話記録 `~/.claude/projects/*/<セッションID>.jsonl` を読む。Grok の親は、プロセスが生きていれば idle とする |

`~/.claude/sessions/*.json` は Claude Code の内部の形式で、公開された仕様ではない。Claude Code の版が上がると壊れることがある。2.1.319 で動くことを確かめた。

Grok のプロセスはセッション ID を環境変数に持たない。`lsof` で開いている `events.jsonl` のパスからセッションを取る。Grok の引数に `--permission-mode` が無ければ、子の権限は `bypassPermissions` にする。Grok は子の承認に答えられない。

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
| `inspect_agent` | 子が止まっていそうなとき。会話記録から、最近の発言、使ったツール、失敗、最後に動いた時刻を読む |
| `set_status` | 自分の状態が変わったとき。working、blocked、waiting、done と一言の説明を残す |
| `close_child` | 子の報告を受けたあと。子の claude を終了してペインを閉じる。孫がいる子は `recursive: true` が要る |
| `focus_agent` | 人に見てほしいペインを前に出すとき |

Specter の外のセッションでは、ツールを1つも出さない。判定には、環境変数 `GHOSTTY_BIN_DIR` に `Specter.app` が含まれるか、`__CFBundleIdentifier` が `jp.fybe.specter` かを使う。

## 調整できる値

### 環境変数

| 変数 | 既定 | 中身 |
|---|---|---|
| `SPECTER_AGENTS_MAX_DEPTH` | 3 | 深さの上限。根が0、子が1 |
| `SPECTER_AGENTS_MAX_CHILDREN` | 4 | 1人が同時に動かせる子の数 |
| `SPECTER_AGENTS_STATE_DIR` | `~/.specter` | 記録の置き場所 |

環境変数を付けて登録し直すには、次のようにする。

```sh
claude mcp remove --scope user specter-agents
claude mcp add --scope user -e SPECTER_AGENTS_MAX_DEPTH=2 specter-agents -- \
  /Users/konaito/.bun/bin/bun run /Users/konaito/Documents/specter/agents-mcp/src/index.ts
```

### コードの中で変えるところ

| 変えたいこと | 場所 |
|---|---|
| Claude に渡す使い方の説明 | `INSTRUCTIONS_SPECTER` |
| 子に渡す立場の説明（親、系譜、守ること） | `childSystemPrompt()` |
| 子の最初の依頼文の末尾 | `spawnChild()` の中の `promptFile` に書く文 |
| 子に引き継がない環境変数 | `SCRUB_ENV` |
| 子の権限モードの決め方 | Claude の親は `claudePermissionMode()`。起動引数、`~/.claude/settings.json` の `defaultMode` の順に見る。Grok の親は `grokPermissionMode()`。`--permission-mode` が無ければ `bypassPermissions` |
| 配置の規則 | `spawnChild()` の `anchor` と `direction` |
| 子の名前の付け方 | `spawnChild()` の `name`。省くと「親の名前.番号」 |

子の権限モードは、既定で親から引き継ぐ。親と子でモードが違うと、SendMessage が受け取る側の人の承認待ちで止まることがあるため。ただし、親が実行中に Shift+Tab でモードを変えても、MCP はその変更を知らない。

コードを変えたら `bunx tsc --noEmit` で型を確かめる。動いている Claude には反映されないので、Claude を起動し直す。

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
