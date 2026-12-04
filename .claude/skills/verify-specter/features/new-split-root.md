# 全高の列を足す ctrl+d

new_split_root はツリー全体の根を包む分割を作り、新しいペインを全高（全幅）にします。macOS の既定キーで ctrl+d が new_split_root:right です（src/input/Binding.zig、src/config/Config.zig、SplitTree.insertingAtRoot）。

## Sub-features

- キー設定の `new_split_root:<向き>` を読める（Zig の parse テスト）
- insertingAtRoot の新しいペインが根の直下に入り、列がそろう（Swift のテスト、splits の中）

## How to get to it (user POV)

- Specter のペインで ctrl+d を押すと、右端に全高の列が1本増える。

## Driving it with verify-specter

Preconditions:

- zig がある。初回は全体のコンパイルで長い（ロック待ちも入る）。

- **Zig のテスト。** `scripts/run.sh --with zig` か `scripts/zig_new_split_root.sh`。終了コード 0。
- **Swift のテスト。** `scripts/splits.sh`（insertingAtRoot のテストを含む）。

## Gotchas

- ctrl+d はシェルの EOF に届かなくなる（本人が了承済み）。
- 機械が混んでいると Zig のテストは長い。既定の run.sh では走らせず、summary.tsv に `not-run` と残す。
