# 未実装の設計案と未確認のこと

## 未実装の設計案

2026-11-08 に設計だけ出して、作るかどうかは本人の判断待ち。

### ペインの実物を見る（Specter 本体の改造が要る）

今の MCP は、自分の記録と「ターミナルの一覧に ID があるか」しか見ていない。ペインが画面のどこにあり、何を映しているかは分からない。Specter 本体の中には材料があり、AppleScript に出していないだけである。

| 材料 | 場所 |
|---|---|
| 見えている範囲の文字 | `macos/Sources/Ghostty/Surface View/SurfaceView_AppKit.swift` の `cachedVisibleContents`（`ghostty_surface_read_text` を使う） |
| 分割の木構造 | `macos/Sources/Features/Splits/SplitTree.swift` の `Node` |
| ペインの位置と大きさ | 各ペインの NSView の frame |

これらを AppleScript で取れるようにしたうえで、MCP に次を足す案がある。

- `perceive`: 自分のタブの配置を文字の図で返し、上下左右に隣接するペインを名前で返す
- `look_at`: ペインの画面の文字を読み、利用上限・権限の確認待ち・エラーを拾う
- `spawn_child` と `close_child` が、実物の配置で結果を確かめてから返すようにする

### 分けるかどうかの判断を MCP で強制する

- `decide_delegation`: 仕事の単位と依存関係を受け取り、自分でやるか、何人に任せるかを判定して記録する。`spawn_child` はこの判定が無いと断る
- `finish`: 終わりの条件の点検、子を閉じたかの確認、done の記録、報告の形を返す

### Specter 内の Claude 向けの規則

`agents-mcp/CLAUDE.specter.md` に書き、`~/.claude/CLAUDE.md` から読み込んでいた（bb75709）。14:17〜14:19 に作業ツリーで消され、読み込みの行も消された。中身は bb75709 に残っている。

```sh
git -C ~/Documents/specter show bb75709:agents-mcp/CLAUDE.specter.md
```

## まだ確かめていないこと

- 画面上の配置が図のとおりか。子2人と孫1人を作ったときに、子1が左下、孫がその下、子2が右下の全部になるか
- `close_child` のあと、ペインが画面から消えたか。確かめたのは、AppleScript のターミナル一覧から消えたことだけ
- 公式 Ghostty の中のセッションで、specter-agents のツールが出ないか。確かめたのは、MCP に直接つないで tools/list が空になることだけ
- Dock に出ているアイコンが反転版か
- upstream の新しいタグへの rebase。手順は書いたが、まだ試していない
- 改名していない識別子のうち、公式 Ghostty と共有になりうるもの。選択範囲用のペーストボード `com.mitchellh.ghostty.selection`（`macos/Sources/Helpers/Extensions/NSPasteboard+Extension.swift`）と、ドラッグ用の型 `com.mitchellh.ghosttySurfaceId`（`macos/Ghostty-Info.plist`）。両方を同時に使ったときに、選択範囲が混ざるかは試していない
