# Specter の変更と調整の手順

Specter は Ghostty v1.4.0（MIT）を改名したターミナルで、公式の Ghostty と同時に起動できる。このディレクトリには、2026-11-08 に入れた変更と、その変え方・調整の仕方をまとめる。

## 文書

| ファイル | 中身 |
|---|---|
| [01-build-and-rename.md](01-build-and-rename.md) | 改名の箇所、設定の分離、自動更新の停止、ビルドと再インストール、upstream への追従 |
| [02-appearance.md](02-appearance.md) | アイコンの色反転と配色テーマの変え方 |
| [03-agents-mcp.md](03-agents-mcp.md) | 子の Claude Code を分割ペインに起動する specter-agents MCP の仕組み、調整できる値、試験の手順 |
| [04-troubleshooting.md](04-troubleshooting.md) | 今回つまずいた点と直し方 |
| [05-open-items.md](05-open-items.md) | 未実装の設計案と、まだ確かめていないこと |
| [06-notifications.md](06-notifications.md) | Claude Code の完了通知をクリックして、そのペインにフォーカスさせる仕組み |
| [07-update.md](07-update.md) | 開発の流れ、本家タグの取り込み、`specter update` でアプリと MCP を main にそろえる手順 |

## 場所の一覧

| もの | 場所 |
|---|---|
| 正本 | GitHub の [konaito/specter](https://github.com/konaito/specter) の main |
| 開発用の checkout | `~/Documents/specter`。ブランチを切って PR にする |
| ビルド用の checkout | `~/.specter/release`。`specter update` が使う。手で変えない |
| インストール先 | `~/Applications/Specter.app`。前の版は `~/.specter/update/previous/Specter.app` |
| 設定ファイル | `~/.config/specter/config.ghostty` |
| MCP サーバー | `~/.specter/mcp/current`（入っているアプリと同じコミットの agents-mcp）。ソースは `agents-mcp/` |
| MCP の記録 | `~/.specter/agents.json`、状態は `~/.specter/status/<セッションID>.json`、閉じたペインは `~/.specter/gone-terminals`、子に渡した文は `~/.specter/run/<セッションID>/` |

## コミット

| コミット | 中身 |
|---|---|
| 27dbe74 | 改名、設定の分離、自動更新の停止、`build-specter.sh` |
| 9d8c2e8 | アイコンを色反転版にする |
| f28de85 | specter-agents MCP を追加 |
| 931f7e5 | AppleScript の区切り文字の不具合を直す、時間切れのエラーを区別する |
| bb75709 | Specter 内の Claude 向けの規則 `CLAUDE.specter.md` を追加、深さの上限を2にする |

bb75709 の2つの変更は、14:17〜14:19 に作業ツリーで元に戻された。規則ファイルは消え、`~/.claude/CLAUDE.md` の読み込みの行も無い。深さの上限は3に戻っている。この戻しはまだコミットされていない。この文書は戻したあとの状態で書いている。

2026-12-05 に、深さの上限の既定を2に直した（ブランチ depth-limit）。~/.claude/CLAUDE.md の「委譲」が子孫を孫（深さ2）までと決めているためで、孫は子を作れない。`SPECTER_AGENTS_MAX_DEPTH` で上書きできる。
