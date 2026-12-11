# AppleScript の split のフォーカス

AppleScript の `split`（spawn_child が子のペインを作るときに使う）は、新しいペインにフォーカスを移さない。split の前に first responder だったペインへフォーカスを戻す。キー操作の分割（⌘D、new_split のアクション）は、これまでどおり新しいペインへフォーカスを移す（da325eede、BaseTerminalController.newSplit の `focus`）。

## Sub-features

- 割られるペインにフォーカスがある: split の後も割られたペインのまま
- 同じタブの別のペインにフォーカスがある: そのペインのまま
- 選ばれていないタブのペインを割る: 選ばれたタブ、両方のタブのフォーカス、前面のアプリが変わらない
- new_split のアクション: 新しいペインへフォーカスが移る
- undo と redo は、AppleScript の split では割られたペインへフォーカスを移さない（台本では見ていない）

## How to get to it (user POV)

- 親の Claude Code が spawn_child で子を作ったとき、親のペインで打っている文字が親のペインに入り続ける。
- 本人が ⌘D で割ったときは、新しいペインに入力が移る。

## Driving it with verify-specter

Preconditions:

- 窓が要る。run.sh には入れていない。
- worktree でビルドした .app がある。Swift だけを直したときの省き方は scripts/test_bundle.sh の先頭に書いた。
- 台本を走らせるプロセス（Specter のペインの bun）に、アクセシビリティとオートメーション（Specter から試験用 app）の許可がある。初めての bundle では許可ダイアログが本人の画面に出るので、走らせる前に親か本人に伝える。
- 試験用 app の最初の窓に、タブが2つ以上ある（場面 c）。前の試験の窓が復元されていれば足りる。

手順:

1. `scripts/test_bundle.sh start` で試験用 app を背面に起動する。最後の行が pid。
2. `cd agents-mcp && bun run test/focus-live.ts --bundle jp.fybe.specter.verify --pid <pid> --out <本体の checkout>/artifacts/<名前>`。
3. 終了コード 0 で、`<out>/checks.tsv` が全部 OK。`focus-log.tsv` に各場面のペインの id、フォーカス、前面のアプリが残る。
4. `scripts/test_bundle.sh stop <pid>` で止める。

フォーカスは2通りで判定する。AppleScript の `focused terminal`（controller.focusedSurface）と、AX のアプリの AXFocusedUIElement（key window の first responder）。後者は各ペインに `PANE=<id>` を表示させて、その文字で見分ける（agents-mcp/test/axfocus.swift）。

## Gotchas

- `focused terminal` だけでは足りない。focusedSurface は SwiftUI の FocusedValue から入り、nil を無視するので、first responder がペインから外れても前の値が残る。AX の判定を外さない。
- AX の AXWindows は、背面の試験用 app では空の配列を返した。AXFocusedUIElement は取れる。
- `new tab` と `new window` は試験用 app を前面に出す。`new tab` で前面が変わったことは lsappinfo front で測った（TerminalController.newTab が NSApp.activate を呼ぶ）。`new window` は同じ呼び出しがあることをコードで読んだだけで、測っていない。focus-live.ts はどちらも呼ばない。layout-live.ts は `new window` を呼ぶ。
- 試験用 app は背面で動かすので、Specter が前面で本人が打鍵している最中の split は見ていない。
- 試験用 app の窓は終了しても復元され、回すたびにペインとタブが増える。台本は最初の窓の選ばれたタブだけを使う。
