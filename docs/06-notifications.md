# Claude Code の完了通知

Claude Code のターンが終わると、macOS の通知が出る。Ghostty か Specter の中なら、通知をクリックするとその Claude のペインにフォーカスが移る。2026-11-08 に本人がクリックして確かめた。

## 仕組み

Ghostty（Specter も同じコード）は、ターミナルに書かれた OSC 777 を受けて、ペインにひも付いた通知を出す。

```
ESC ] 777;notify;タイトル;本文 BEL
```

- 通知をクリックすると、そのウィンドウを前に出し、そのペインにフォーカスする（`macos/Sources/Ghostty/Surface View/SurfaceView_AppKit.swift` の `handleUserNotification`）
- そのペインを見ている最中は、通知を出さない（`macos/Sources/Ghostty/Ghostty.App.swift` の `shouldPresentNotification`）
- タイトルは最初の `;` までで切れる。本文には `;` を含めてよい

Ghostty 本体には手を入れていない。Claude Code の Stop hook が、claude のペインの tty に OSC 777 を書く。

## 置き場所

スキル `pane-notify` にまとめた。terminal-notifier は 2026-11-08 にアンインストールした。

| もの | 場所 |
|---|---|
| スキル | `~/.agents/skills/pane-notify/SKILL.md`（`~/.claude/skills/pane-notify` から相対リンク） |
| 通知を出す | `~/.agents/skills/pane-notify/scripts/notify.sh [-t タイトル] 本文` |
| Stop hook | `~/.agents/skills/pane-notify/scripts/stop-hook.sh`。`~/.claude/settings.json` の `hooks.Stop` に `CC_PID=$PPID $HOME/.agents/skills/pane-notify/scripts/stop-hook.sh # pane-notify` で登録 |

`notify.sh` は次の順に動く。

1. 祖先のプロセスから claude を探し、その tty を送り先にする。`--tty` で別のペインも指定できる
2. `TERM_PROGRAM` が `ghostty` なら、その tty に OSC 777 を書く。制御文字は消し、タイトルの `;` は空白にする
3. それ以外のターミナルでは、`osascript` の display notification で出す。この通知はペインにもアプリにもひも付かない

`stop-hook.sh` は、最後の発言の先頭を本文にして `notify.sh` を呼ぶ。`claude -p` などの非対話の実行では通知しない。

## 通知が出ないとき

Ghostty と Specter は、macOS の通知の許可が無いと、エラーを出さずに通知を捨てる。システム設定 > 通知 で、Specter と Ghostty の通知がオンになっているかを見る。2026-11-08 には両方オフで、オンにしたら出るようになった。

手で試すときは、試したいペインの tty に直接書く。

```sh
~/.agents/skills/pane-notify/scripts/notify.sh --tty /dev/ttys003 -t テスト "クリックでこのペインに移る"
```

自分が見ているペインに送ると、通知は出ない。別のペインの tty を使う。
