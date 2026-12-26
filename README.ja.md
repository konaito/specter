# Specter

Specterは、Ghostty v1.4.0を改名したmacOSのターミナルで、Claude Codeと一緒に使うために作っている。親のClaude Codeは、子のClaude Codeを人から見える分割ペインに起動する。

English: [README.md](README.md)

- Specterは非公式で、Ghosttyの開発元ともAnthropicとも関係がない
- GitHubではforkと表示されないが、[ghostty-org/ghostty](https://github.com/ghostty-org/ghostty)のv1.4.0（MIT）を元にしている
- Specterの不具合や要望は本家に出さず、[konaito/specterのissue](https://github.com/konaito/specter/issues)に出す
- 確かめたのは作者のmacOSの環境だけで、手順のうち通していないものには「未確認」と書いてある

## 考え方

Specterで決めたことを、理由が残っているものは理由と一緒に並べる。

### 子は人から見えるペインで動かす

親のClaude Codeは、子を自分のプロセスの中のサブエージェントとして作らず、分割ペインに別のClaude Codeとして起動する。子がペインで動くので、人は子の様子をそのまま見られる。

### ペインの並び方を決めておく

最初の子は親のペインの下に出る。2人目以降の子は、直前の子の右に出る。孫も同じ規則で、自分の親の列の中に並ぶ。孫を兄弟より先に作っても後に作っても、同じ形になる。孫を兄弟より先に作ると、孫が親の列に入らず、下の段の全幅に残っていたためである。

### エージェントが自分の位置を確かめられる

各エージェントは`whoami`で、自分の名前、深さ、親、子の状態、あと何人子を作れるかを確かめる。`list_tree`はツリー全体を返す。Specterは分割の木構造を外に出さないので、親子関係はMCPサーバーが`~/.specter/agents.json`に記録する。

### ツリーを浅く保つ

深さの上限は2で、人が開いたセッションが深さ0、子が1、孫が2になる。孫は子を作れない。1人が同時に持てる子は4人までである。上限があるのは、子や孫が増えすぎると、人が子を見る気をなくすためである。どちらの上限も環境変数で変えられる。

### 終わった子は閉じる

親は、子の終わりの報告を受けて中身を確かめたら、その返答の中で`close_child`を呼んで子を閉じる。手直しが要るときは、成果物の場所と直す点を書いて新しい子を作る。同じ子に手直しを続けさせないのは、会話が長くなるほど答えの質が落ちるためである。Chromaの調査「[Context Rot](https://www.trychroma.com/research/context-rot)」（2025年7月）は、入力が長くなるほどモデルの性能が落ちると報告している。Claude Codeが終わってもペインが残っている子は、子の数の上限に数える。

### 状態はペインに出し、確かめられないときは緑にしない

各ペインの上端のバーに、そのペインのClaude Codeの状態を色で出す。出すのは、動いているか、人の操作を待っているか、閉じてよいかである。緑の「閉じてOK」は、条件を全部確かめられたときだけ出す。閉じてよいという判定が届いていても、ほかの条件が1つでも欠けていれば緑にせず、灰色の「判定できない」にして、欠けた条件を理由として持つ。複数のセッションを同時に動かすときに、どのペインを閉じてよいかを正しく知るためである。見た目よりも、判定の正しさを優先している。閉じてよいかの表示には、このリポジトリの外のhookが書く状態ファイルが要る。

### スクリプトの分割でフォーカスを移さない

AppleScriptの`split`で作ったペインには、フォーカスを移さない。`spawn_child`が子のペインを作るたびに、人が打っているペインから新しいペインへフォーカスが移っていたためである。キー操作の分割は、本家と同じく新しいペインへ移る。フォーカスを移す道具は、`focus_agent`として別に用意してある。

### 更新で動いているSpecterを再起動しない

`specter update`は、アプリを入れ替えても、動いているSpecterを再起動しない。再起動すると、中で動いているClaude Codeのセッションが全部終わるためである。新しい版は、次にSpecterを開き直したときに動く。

### 本家のGhosttyと並べて使えるようにする

bundle IDと設定の置き場を本家と分けてあり、公式のGhosttyと同時に起動できる。公式のGhosttyでSpecterが上書きされないよう、自動更新は止めてある。

## Claude Codeとの連携

連携は、このリポジトリだけで動くものと、リポジトリの外の設定が要るものに分かれる。

### このリポジトリだけで動くもの

#### specter-agents

[agents-mcp/](agents-mcp/)にあるMCPサーバーで、bunで動く。Specterの中で動くClaude Codeに、次の7つのツールを出す。Specterの外のセッションには、ツールを1つも出さない。中か外かは、環境変数の`GHOSTTY_BIN_DIR`と`__CFBundleIdentifier`で見分ける。

| ツール | すること |
|---|---|
| `whoami` | ツリーの中の自分の位置を返す。名前、深さと上限、親、系譜、任された仕事、子の一覧と状態、あと何人子を作れるか |
| `spawn_child` | 分割ペインに子のClaude Codeを起動する。`title`と`task`は必須で、`name`、`cwd`、`permission_mode`、`model`は省ける |
| `list_tree` | 自分が属するツリーを根から表示する。`include_closed: true`で閉じた子も出す |
| `inspect_agent` | エージェントの会話記録から、最近の発言、使ったツール、失敗したツール、最後に動いた時刻を読む |
| `set_status` | 自分の状態（working、blocked、waiting、done）と一言の説明をツリーに残す |
| `close_child` | 子のClaude Codeを終了させ、ペインを閉じる。孫がいる子は`recursive: true`を付けないと断る |
| `focus_agent` | 指定したエージェントのペインにフォーカスを移す |

中か外かの判定は、環境変数だけを見る。別の端末アプリがSpecterのペインからこの環境変数を受け継ぐと、その中のClaude Codeにもツールが出る。ツールが呼ばれると、MCPサーバーはそのClaude Codeと祖先のプロセスのttyを、Specterのペインのttyと比べる。同じttyが無ければ、Specterのターミナルではないというエラーを返す。祖先に同じttyがあれば、そのttyのペインのセッションとして扱う。以上はコードから読んだ動きで、別の端末アプリを使った動作は未確認である。

子が動き出すまでの流れは次のとおり。

- 親が`spawn_child`を呼ぶと、MCPサーバーはAppleScriptの`split`でペインを割り、そのペインで`claude --name <名前> --session-id <ID> --permission-mode <モード>`を起動する
- 子には、親の名前、系譜、深さ、報告のしかたを書いたシステムプロンプトを足す
- 子は`task`を最初の依頼として受け取り、すぐ動き出す
- 親と子の連絡には、Claude Codeのセッション間のSendMessageを使う。宛先は子の名前である。SendMessageを使えるかは、Claude Codeの版と設定による。作者の環境の外では未確認である
- 子の権限モードは、指定しなければ親のモードを引き継ぐ
- 子の名前は、指定しなければ「親の名前.番号」になる

ペインは次のように並ぶ。`root`が人の開いたセッション、`root.1`から`root.3`が子、`root.1.1`などが孫である。図は並び方を示すもので、大きさの比は実際と違う。

```
+-----------------------------------------------------------------+
| root                                                            |
+---------------------+---------------------+---------------------+
| root.1              | root.2              | root.3              |
+----------+----------+                     +---------------------+
| root.1.1 | root.1.2 |                     | root.3.1            |
+----------+----------+---------------------+---------------------+
```

この形は、偽のSpecterを使うテスト（[agents-mcp/src/layout.test.ts](agents-mcp/src/layout.test.ts)）で確かめている。

上限と記録の置き場は、MCPサーバーの環境変数で変えられる。

| 変数 | 既定 | 中身 |
|---|---|---|
| `SPECTER_AGENTS_MAX_DEPTH` | 2 | 深さの上限 |
| `SPECTER_AGENTS_MAX_CHILDREN` | 4 | 1人が同時に持てる子の数 |
| `SPECTER_AGENTS_STATE_DIR` | `~/.specter` | 記録の置き場 |

MCPサーバーには、作者の環境を前提にした箇所がある。

- `~/.cam/bin/cam`という実行ファイルがあれば、子を`cam auto`で起動する。作者の環境にある、Claude Codeのアカウントを選ぶ道具で、このリポジトリには無い。無ければ`claude`で起動する
- MCPサーバーがClaude Codeに渡す案内文は日本語で、作者の運用が入っている。例として、`~/Documents`の下からプロジェクトのディレクトリを探す決まりがある。自分の環境で使うときは、[agents-mcp/src/index.ts](agents-mcp/src/index.ts)の`INSTRUCTIONS_SPECTER`を書き換える
- 子の最初の依頼文の1行目に、`from agent:`で始まる行を付ける。作者のほかの道具が親子をたどるための行である

親がGrokのときの経路もある。子はClaude Codeのままで、中身は[docs/03-agents-mcp.md](docs/03-agents-mcp.md)にある。

#### ペインごとの状態表示

本家のv1.4.0は、OSC 7501（Program Status Protocol）を読み取るが、アプリの側では何もしない。Specterは次のことを足した。

- OSC 7501の対応の問い合わせに答える
- プログラムが報告した状態の記録を、ペインごとに持つ
- 各ペインの上端のバー（高さ2pt）に、状態を色と動きで出す
- `~/.local/state/specter/agent-status/`にある状態ファイルを読む

Claude Codeは、自分の状態をOSC 7501で報告する。Specterは、hookの設定が無くても、報告された状態を次のように出す。

| 報告された状態 | バー |
|---|---|
| working | 青が左右に動く |
| blocked。許可や質問への答えなど、人の操作を待っている | 黄で止まる |
| error | 灰で止まる |

本物のClaude Codeで出るのを確かめたのは、青と黄である（2.1.352）。idleとdoneのときは何も出さない。状態の情報が無いペインは、本家と同じくOSC 9;4の進捗を出す。新しいプロンプト（OSC 133 A）が出たときと、プロセスが終わったときは、workingとblockedの記録を消す。

設定の`agent-status-indicator = false`で、この表示と問い合わせへの返事を止められる。既定は`true`である。

上端の18ptにポインタを置くと状態の詳細を出すコードがあるが、実物での表示は未確認である。

#### AppleScriptの`split`

本家のAppleScriptの`split`に、2つの変更を入れた。

1つ目は、`spanning`という引数である。同じタブのほかのターミナルを渡すと、割るターミナルとそれらを全部含むいちばん小さい分割のまとまりの隣に、新しいペインを置く。`spawn_child`は、子とその子孫のペインをまとめて1つの列として扱うために使う。

2つ目は、フォーカスである。スクリプトからの`split`は、新しいペインにフォーカスを移さない。

### リポジトリの外の設定が要るもの

次の3つは、このリポジトリを入れただけでは動かない。

#### 状態ファイルを書くhook

Specterは`~/.local/state/specter/agent-status/`の状態ファイルを読むだけで、書かない。書くのはClaude Codeのhookで、作者の個人設定にあり、このリポジトリには無い。状態ファイルがあると、バーに次の表示が加わる。

| バー | 意味 |
|---|---|
| 紫が左右に動く | メインは止まっていて、背面の処理かサブエージェントだけが動いている |
| 灰が左右に動く | 閉じてよいかを判定している |
| 緑で止まる | 閉じてよい |
| 赤で止まる | 閉じないほうがよい |
| 灰で止まる | 判定できない。中断された、状態ファイルが古い、判定がエラーになった、緑の条件が欠けている、のどれか |

Specterが読む項目は[AgentStatusFile.swift](macos/Sources/Features/Agent%20Status/AgentStatusFile.swift)に、色の決め方は[AgentIndicator.swift](macos/Sources/Features/Agent%20Status/AgentIndicator.swift)にある。

#### 完了通知からペインに戻る

Claude Codeのターンが終わると通知が出て、通知をクリックするとそのペインにフォーカスが移る。この動きは、本家にもあるOSC 777の通知と、Claude CodeのStop hookでできている。Stop hookは作者の個人設定にあり、このリポジトリには無い。仕組みは[docs/06-notifications.md](docs/06-notifications.md)に書いてある。

#### 運用の決まり

いつ子に分けるか、子をどう見張るかの決まりは、一部がMCPサーバーの案内文に入っている。残りは作者の個人のClaude Codeの設定にあり、このリポジトリには無い。

## 本家のGhostty v1.4.0から変えた点

mainの37e41af12の時点で、`git diff --stat v1.4.0`は194ファイルの差を出す。追加が137、変更が42、削除が15である。

| 変えた点 | 中身 | 主なファイル |
|---|---|---|
| 名前とbundle ID | 表示名とメニューの文言をSpecterにした。bundle IDは`jp.fybe.specter`、Debug版は`jp.fybe.specter.debug`、Dockタイルは`jp.fybe.specter-dock-tile` | `project.pbxproj`、`MainMenu.xib`、`src/build_config.zig` |
| 設定の置き場 | 設定ファイルは`~/.config/specter/config.ghostty`、テーマは`~/.config/specter/themes`。`~/Library/Application Support`の下の置き場もbundle IDで分かれる | `src/config/file_load.zig`、`src/config/theme.zig` |
| クラッシュの記録の置き場 | XDGの下の`ghostty/`を`specter/`にした | `src/crash/` |
| 自動更新 | Sparkleの更新の確認を起動せず、配布先のURLも返さない。メニューのCheck for Updates...は残っている | `AppDelegate.swift`、`UpdateDelegate.swift` |
| アイコン | 本家のアイコンの色を反転した | `macos/Specter.icns`、`scripts/make-icon.sh` |
| `new_split_root` | タブの分割全体の端に、全高か全幅のペインを足すアクションを足した。既定で`ctrl+d`に`new_split_root:right`を割り当てた | `src/input/Binding.zig`、`src/config/Config.zig`、`SplitTree.swift` |
| 分割の等分 | ペインを分割したあとと閉じたあとに、同じ向きに並んだペインを等分する | `SplitTree.swift`、`BaseTerminalController.swift` |
| AppleScript | `split`に`spanning`を足し、スクリプトの`split`ではフォーカスを移さない | `macos/Ghostty.sdef`、`ScriptTerminal.swift` |
| OSC 7501と状態表示 | 問い合わせへの返事、記録の保持、記録を読むC API、バーの表示、設定`agent-status-indicator`を足した | `src/termio/program_status.zig`、`src/termio/stream_handler.zig`、`include/ghostty.h`、`macos/Sources/Features/Agent Status/` |
| specter-agents | 子のClaude Codeを分割ペインに起動するMCPサーバーを足した | `agents-mcp/` |
| ビルドと更新の道具 | ビルド、改名、アイコンの差し替え、署名をまとめた`build-specter.sh`と、アプリとMCPサーバーをmainにそろえる`scripts/specter`を足した | `build-specter.sh`、`scripts/` |
| GitHub Actions | 本家の`.github/workflows`の15ファイルを消した。本家のsecretsと配布先を前提にしているためである | `.github/workflows/` |
| 文書と検証 | Specterの文書、AGENTS.mdのissueとPRの決まり、テストと検証の台本を足した | `docs/`、`AGENTS.md`、`macos/Tests/`、`.claude/skills/verify-specter/` |

表の右の列で、`macos/`の下のSwiftのファイルなどは名前だけを書いた。どの名前も、ツリーの中で1つに決まる。

`new_split_root`、分割の等分、状態表示のバー、AppleScriptの変更は、macOSのアプリにだけ実装してある。

## 入れ方

対象はmacOSである。作者は、ビルド用のきれいなcloneから`specter update`で入れている。下の手順を手で打って、きれいなcloneで最初から最後まで通すことは未確認である。手順は上から順に進める。

必要なものは次のとおり。

- Zig 0.17.0以上
- XcodeとMetal Toolchain。Metal Toolchainは`xcodebuild -downloadComponent MetalToolchain`で入る
- bun
- Claude Code
- 署名に使うDeveloper ID Applicationの証明書。無いときは、下のとおりad hocの署名を明示する

### ビルドして入れる

```sh
git clone https://github.com/konaito/specter.git
cd specter
./build-specter.sh --install
```

`~/Applications/Specter.app`に入る。`build-specter.sh`は、キーチェーンにあるDeveloper ID Applicationの証明書を1つ選んで署名する。証明書が無いとき、2つ以上あって決まらないときは、ビルドの前に止まる。

証明書が無いときは、ad hocの署名を明示する。

```sh
SPECTER_SIGN_IDENTITY=- ./build-specter.sh --install
```

ad hocで署名すると、ビルドし直すたびに、画面収録やアクセシビリティなどのmacOSの許可が外れる。ad hocで確かめたのは署名の段だけで、ビルドとインストールの通しは未確認である。

署名の段だけを先に確かめるには、`./build-specter.sh --check-sign`を使う。ビルドはしない。

### MCPサーバーを登録する

```sh
cd agents-mcp
bun install --frozen-lockfile
claude mcp add --scope user specter-agents -- "$(command -v bun)" run "$PWD/src/index.ts"
```

`bun install`とMCPサーバーの起動は、mainから取り出した`agents-mcp/`で確かめた。`claude mcp add`の行は書式を確かめただけで、この形のまま実行することは未確認である。

### Specterを開く

SpecterはFinderかDockから開く。Claude Codeのセッションの中から`open`で開くと、そのセッションの環境変数がSpecterに引き継がれる。そうなると、Specterの中で起動したClaude Codeが、元のセッションの中の子セッションとして扱われる。

### オートメーションを許可する

Specterの中のClaude Codeが初めてspecter-agentsのツールを呼ぶと、macOSが「“Specter”が“Specter”を制御しようとしています」と確認を出すので、許可する。許可していないと、AppleScriptが15秒で時間切れになる。

### 試す

Specterのペインで`claude`を起動し、`whoami`を呼ばせてから、子を1人作らせる。子が下のペインに出れば動いている。通しの試験の手順は[docs/03-agents-mcp.md](docs/03-agents-mcp.md)にある。

### specter update

`scripts/specter`は、作者の環境を前提にした道具である。ほかの環境で動かすことは未確認である。

- GitHubのmainを`~/.specter/release`にcloneしてビルドし、`~/Applications/Specter.app`と`~/.specter/mcp/current`を同じコミットにそろえる
- `~/.claude.json`と`~/.cam/profiles/*/.claude.json`にあるspecter-agentsの登録を、`~/.specter/mcp/current/src/index.ts`に向ける。登録が無いファイルは飛ばす
- 本家の新しい安定版のタグがあれば、マージしたブランチを作ってPRを出す

中身は[docs/07-update.md](docs/07-update.md)にある。

## 使う前に知っておくこと

- `ctrl+d`は、既定で`new_split_root:right`に割り当ててある。そのままではシェルのEOFに使えない。戻すには、`~/.config/specter/config.ghostty`に`keybind = ctrl+d=unbind`と書く
- ペインを分割するたび、閉じるたびに、同じ向きに並んだペインは等分に戻る
- 自動更新は無い。新しい版にするには、ビルドし直す
- 設定は`~/.config/specter/config.ghostty`に書く。公式のGhosttyの設定は読まない
- 改名していないものが残っている。実行ファイルは`Specter.app/Contents/MacOS/ghostty`で、`TERM_PROGRAM`は`ghostty`、`+version`の表示は`Ghostty`になる。macOSの許可の確認には「within Ghostty」と出る
- 選択範囲用のペーストボードなど、公式のGhosttyと同じ名前のままの識別子がある。両方を同時に使ったときに混ざるかは未確認である
- specter-agentsは、Claude Codeの公開されていない形式を読む。`~/.claude/sessions/<pid>.json`と、`~/.claude/projects/`の下の会話記録である。Claude Codeの版が上がると動かなくなることがある
- 確かめたClaude Codeの版は次のとおり。子の起動、セッションのファイルの読み取り、会話記録の読み取りは2.1.358（2026-12-27）。OSC 7501の状態表示は2.1.352
- 子と孫は、それぞれ別のClaude Codeとして動く。利用量の上限はアカウント全体にかかるので、子を増やすほど早く上限に当たる
- macOS以外は未確認である。specter-agentsはAppleScriptを使うので、macOSでしか動かない

## 本家との関係

本家から取り込むのは、リリースのタグ（`v*`）だけである。rebaseせずにマージする。mainの履歴を書き換えず、force pushをしないためである。いま入っている本家のタグはv1.4.0で、本家の最新の安定版もv1.4.0である（2026-12-27）。次のタグの取り込みは、まだ実物では行っていない。

本家の`.github/workflows`は消してあり、取り込みのときも消したままにする。本家にはissueもPRも出さず、pushもしない。

ライセンスはMITのままで、[LICENSE](LICENSE)の本家の著作権表示を残している。`CONTRIBUTING.md`、`HACKING.md`、`AI_POLICY.md`、`PACKAGING.md`は本家の文書がそのまま残っているもので、Specterの決まりではない。

## 文書

| ファイル | 中身 |
|---|---|
| [docs/01-build-and-rename.md](docs/01-build-and-rename.md) | 改名の箇所、設定の分離、自動更新の停止、ビルド、署名 |
| [docs/02-appearance.md](docs/02-appearance.md) | アイコンと配色 |
| [docs/03-agents-mcp.md](docs/03-agents-mcp.md) | specter-agentsの仕組み、調整できる値、試験の手順 |
| [docs/04-troubleshooting.md](docs/04-troubleshooting.md) | つまずいた点と直し方 |
| [docs/05-open-items.md](docs/05-open-items.md) | 未実装の設計案と、まだ確かめていないこと |
| [docs/06-notifications.md](docs/06-notifications.md) | 完了通知をクリックしてペインに戻る仕組み |
| [docs/07-update.md](docs/07-update.md) | 開発の流れ、本家タグの取り込み、`specter update` |

docs/には書いた時点のままの記述が残っている。このREADMEと食い違うときは、コードを見て確かめる。

## ライセンス

MIT。[LICENSE](LICENSE)を参照。
