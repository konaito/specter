# 分割の等分

Specter は、new_split の後と、ペインを閉じた後に、同じ向きに並んだペインの幅（高さ）をそろえます（SplitTree.insertingEqualized、removingEqualized）。アプリを起動せずに、SplitTree.swift を swiftc で単体でコンパイルして確かめます。

## Sub-features

- ⌘D を2回押しても 2:1:1 にならず 1:1:1（6844c8e）
- 1:1:1 の真ん中を閉じても 1:2 にならず 1:1（9544b41）
- 違う向きの並びに合流したら、その並びもそろえる（23df7df）
- 分割の木の不変条件（葉の集合の保存、ratio の範囲、範囲外の比率が変わらない、冪等）
- AppleScript の `split … spanning {terminal, …}`: 割るペインと spanning のペインを全部含む最小の部分木の隣に新しいペインを入れる（SplitTree.inserting(view:at:spanning:direction:)）。spawn_child は兄弟を足すとき、直前の子とその子孫のペインを spanning で渡す

## How to get to it (user POV)

- Specter のペインで ⌘D（右に分割）、⌘⇧D（下に分割）、⌘W（閉じる）。

## Driving it with verify-specter

Preconditions:

- xcrun swiftc がある（Xcode のコマンドラインツール）。

- **テスト。** `scripts/splits.sh`。終了コード 0。
- **逆パッチ。** `OUT=<dir> scripts/splits_revert.sh`。終了コード 0。
- **spanning のテストだけ。** `scripts/splittree/test.sh --filter insertingSpanning`。5件が通る。spanning の逆パッチは splits_revert.sh に入っていない（あれは SplitTreePropertyTests だけを回す）。

- **spawn_child の配置を実機で（窓が要る、台本の run.sh には入れていない）。** `build-specter.sh`（`--install` なし）の `macos/build/Specter.app` を `scripts/test_bundle.sh start macos/build/Specter.app` で写して背面に起動する（bundle ID を `jp.fybe.specter.verify` に変え、ad-hoc で署名し直す）。`cd agents-mcp && bun run test/layout-live.ts --bundle jp.fybe.specter.verify --out <dir> --order before`（と `--order after`）。終了コード 0 で、`<dir>/<順番>/checks.tsv` が全部 OK、`sizes.tsv` が2つの順番で同じ。最初の AppleScript でオートメーションの許可ダイアログが本人の画面に出るので、走らせる前に親か本人に伝える。終わったら `scripts/test_bundle.sh stop <pid>` で止める（/tmp の複製も消す）。layout-live.ts は `new window` を呼ぶので、試験用 app が前面に出ることがある（script-split-focus.md の Gotchas）。本人の Specter（jp.fybe.specter）には送らない（台本が止める）。

## Gotchas

- 幅が画面で実際にそろうかは、run.sh では見ていない（窓が要る）。spawn_child の配置だけは上の layout-live.ts で見られる。
- spawn_child と close_child の後の equalize_splits（AppleScript）は agents-mcp の側で、agents-mcp-fixes.md の 3dff95e と f178c55 で見ている。
