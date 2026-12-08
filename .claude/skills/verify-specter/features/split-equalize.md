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

## Gotchas

- 幅が画面で実際にそろうかは、この台本では見ていない（窓が要る）。
- spawn_child と close_child の後の equalize_splits（AppleScript）は agents-mcp の側で、agents-mcp-fixes.md の 3dff95e と f178c55 で見ている。
