# AppleScript の split のフォーカス

AppleScript の `split`（spawn_child が子のペインを作るときに使う）は、新しいペインにフォーカスを移さない。split の前に first responder だったペインへフォーカスを戻す。キー操作の分割（⌘D、new_split のアクション）は、これまでどおり新しいペインへフォーカスを移す（BaseTerminalController.newSplit の `focus`）。

## Sub-features

- 割られるペインにフォーカスがある: split の後も割られたペインのまま
- 同じタブの別のペインにフォーカスがある: そのペインのまま
- 選ばれていないタブのペインを割る: 選ばれたタブ、両方のタブのフォーカス、前面のアプリが変わらない
- new_split のアクション: 新しいペインへフォーカスが移る
- AppleScript の split を undo、redo しても、フォーカスは split の前のペインに戻る。undo で新しいペインが消えたとき、first responder が窓に落ちない

## How to get to it (user POV)

- 親の Claude Code が spawn_child で子を作ったとき、親のペインで打っている文字が親のペインに入り続ける。
- 本人が ⌘D で割ったときは、新しいペインに入力が移る。

## Driving it with verify-specter

Preconditions:

- 窓が要る。run.sh には入れていない。
- worktree でビルドした .app がある。Swift だけを直したときの省き方は scripts/test_bundle.sh の先頭に書いた。
- 台本を走らせるプロセス（Specter のペインの bun）に、アクセシビリティとオートメーション（Specter から試験用 app）の許可がある。初めての bundle では許可ダイアログが本人の画面に出るので、走らせる前に親か本人に伝える。
- 試験用 app の最初の窓に、タブが2つ以上ある（場面 c）。前の試験の窓が復元されていれば足りる。無いときは、本人がいないときに `perform action "new_tab"` か ⌘T で作る。new tab は試験用 app を前面に出すので、本人の作業中には作らない。
  - 2026-12-19 に試験用 app の署名を ad-hoc から Developer ID に変えたとき、保存された窓は引き継がれなかった（AppKit のログが `hasPersistentStateToRestore=0`）。そのとき作り直したのは窓1つとペイン3枚だけで、タブは1つしかない。この場面を流す前に、本人に試験用 app で ⌘T を1回押してもらう

手順:

1. `scripts/test_bundle.sh start` で試験用 app を背面に起動する。最後の行が pid。
2. `cd agents-mcp && bun run test/focus-live.ts --bundle jp.fybe.specter.verify --pid <pid> --out <本体の checkout>/artifacts/<名前>`。
3. 終了コード 0 で、`<out>/checks.tsv` が全部 OK（19件）。`focus-log.tsv` に各場面のペインの id、フォーカス、前面のアプリが残る。前面の判定は「試験用 app が前面に出ていない」で見る（本人が別のアプリへ移っても落ちない）。
4. `scripts/test_bundle.sh stop <pid>` で止め、`scripts/test_bundle.sh unregister` で LaunchServices の登録を外す。

窓なしのテストが無いので、逆パッチは置いていない。代わりに、修正のコミットを `git show <commit> -- macos/Sources | git apply -R` で戻してビルドし、この台本が a・b・c で落ち、d が通ることを確かめた（場面 e と今の前面の判定を足す前の台本で、2026-12-11）。場面 e は、undo のフォーカスを戻す前の修正で落ちることを確かめた（first responder が AXWindow になった）。

フォーカスは2通りで判定する。AppleScript の `focused terminal`（controller.focusedSurface）と、AX のアプリの AXFocusedUIElement（key window の first responder）。後者は各ペインに `PANE=<id>` を表示させて、その文字で見分ける（agents-mcp/test/axfocus.swift）。

## Gotchas

- `focused terminal` だけでは足りない。focusedSurface は SwiftUI の FocusedValue から入り、nil を無視するので、first responder がペインから外れても前の値が残る。AX の判定を外さない。
- AX の AXWindows は、背面の試験用 app では空の配列を返した。AXFocusedUIElement は取れる。
- `new tab` と `new window` は試験用 app を前面に出す。`new tab` で前面が変わったことは lsappinfo front で測った（TerminalController.newTab が NSApp.activate を呼ぶ）。`new window` は同じ呼び出しがあることをコードで読んだだけで、測っていない。focus-live.ts はどちらも呼ばない。layout-live.ts は `new window` を呼ぶ。
- 試験用 app は背面で動かすので、Specter が前面で本人が打鍵している最中の split は見ていない。
- 試験用 app の窓は終了しても復元され、回すたびにペインとタブが増える。台本は最初の窓の選ばれたタブだけを使う。
- `lsappinfo front` と `lsappinfo find` は ASN の書式が違う（`ASN:0x0-0x2d25d23:` と `ASN:0x0-0x5e14e0f-"Specter":`）。そのまま比べると、前面の判定がいつも通る。台本は `ASN:0x..-0x..` だけを取り出して比べる。
- undo のフォーカスは、`newSplit` が `moveFocusFrom` にも split の前のペインを渡すことで戻している。`Ghostty.moveFocus` は from と to が同じときは resign しない。
