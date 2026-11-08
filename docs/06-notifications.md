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

| もの | 場所 |
|---|---|
| hook のスクリプト | `~/.claude/hooks/notify-done.sh` |
| 登録 | `~/.claude/settings.json` の `hooks.Stop` の `CC_PID=$PPID /Users/konaito/.claude/hooks/notify-done.sh # notify-done` |

スクリプトは次の順に動く。

1. `claude -p` などの非対話の実行なら、何もしない
2. 最後の発言の先頭200バイトを本文にし、作業ディレクトリの名前をタイトルにする
3. `TERM_PROGRAM` が `ghostty` なら、claude のプロセスの tty に OSC 777 を書く。制御文字は消し、タイトルの `;` は空白にする
4. それ以外のターミナルでは、terminal-notifier で通知する。この通知はアプリを前に出すだけで、ペインまではフォーカスしない

## 通知が出ないとき

Ghostty と Specter は、macOS の通知の許可が無いと、エラーを出さずに通知を捨てる。システム設定 > 通知 で、Specter と Ghostty の通知がオンになっているかを見る。2026-11-08 には両方オフで、オンにしたら出るようになった。

手で試すときは、試したいペインの tty に直接書く。

```sh
printf '\033]777;notify;%s;%s\007' "テスト" "クリックでこのペインに移る" > /dev/ttys003
```

自分が見ているペインに送ると、通知は出ない。別のペインの tty を使う。
