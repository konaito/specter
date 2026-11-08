# つまずいた点と直し方

2026-11-08 の作業で実際に起きたことを、起きた順に書く。

## 子の Claude が ListAgents に出ず、会話記録も残らない

- 何が起きた: Specter の中で起動した Claude の画面に「Transcript saving is off — inherited CLAUDE_CODE_CHILD_SESSION marker」と出た。ListAgents にも出なかった
- 原因: Claude Code のセッションの中から `open` で Specter を起動したため、そのセッションの `CLAUDE_CODE_*` の環境変数が Specter に引き継がれた
- 直し方: Specter は Dock から起動するか、`env -i` で環境を空にして起動する。MCP は子を起動するときに `SCRUB_ENV` の変数を必ず外す

## Specter の中から AppleScript が応答しない

- 何が起きた: Specter の中の Claude が `whoami` を呼ぶと、AppleScript が25秒待っても返らなかった。外の Ghostty から同じ AppleScript を送ると、すぐ返った
- 原因: Specter の中のプロセスが Specter を操作するには、macOS のオートメーションの許可が要る。許可の確認が画面に出たまま、画面がロックされていた（確認ダイアログそのものは目で見ていない）
- 直し方: 本人が許可を押した。そのあとは1.9秒で返った。MCP は、15秒で時間切れになったときに許可の手順をエラーに書く

## ペインの一覧が読めず「Specter のターミナルではない」と出る

- 何が起きた: `whoami` が「tty /dev/ttys003 は Specter のターミナルではない」を返した
- 原因: AppleScript の `tell application id "jp.fybe.specter"` の中では、`tab` が Specter のタブのクラスとして解釈される。区切り文字のタブにならず、「tab」という3文字が出ていた
- 直し方: 区切り文字は `tell` の外で `set TB to character id 9` として作る（931f7e5）。今後 AppleScript を足すときも、`tell` の中で `tab` を区切りに使わない

## メニューバーのアプリ名が Ghostty のまま

- 原因: Info.plist に `CFBundleName` を書いても、Xcode が `PRODUCT_NAME` で上書きする
- 直し方: `build-specter.sh` でビルドのあとに `CFBundleName` を書き換え、署名し直す

## Dock タイルの通知に「Ghostty」と出る

- 何が起きた: 最初の起動で「1個の Dock タイル機能拡張が“Ghostty”によって追加されました」と通知が出た
- 原因: 調べていない
- 影響: 動作には影響していない

## Specter のウィンドウを撮影できない

- 何が起きた: `screencapture -l <ウィンドウ番号>` が「could not create image from window」で失敗した
- 原因: Specter のウィンドウが別のデスクトップ（Space）にあったためと見ている（未確認）
- 直し方: 未解決。配置は本人の目で確かめる

## 孫が途中で止まった

- 何が起きた: 孫の Claude が起動直後に「You've hit your 5-hour limit」で止まり、報告の連鎖が途切れた
- 原因: Claude の利用量の上限はアカウント全体にかかる。子や孫を増やすほど早く上限に当たる
- 直し方: 上限が戻ったあとに、止まった子へ SendMessage で再開を頼むと続きから進んだ

## 子を作るべき場面で作らなかった

- 何が起きた: 競輪モデルのセッション（keirin-model-f8）が「できることいっぱいやって」に対して、データ更新・ブレンド実験・レーティング実験・コメント欄の調査を1人で順番に進めた。学習の待ちの間も止まっていた。spawn_child も Agent ツールも使わなかった
- 原因: 指示文には「分けるときは spawn_child」「分けるのは独立した仕事だけ」しかなく、仕事を受けたときに分けるかを考える一文がなかった。spawn_child は遅延読み込みで、ToolSearch で読み込むまで見えなかった。同じ作業ツリーで子がぶつかる避け方も書いていなかった
- 直し方: `INSTRUCTIONS_SPECTER` を差し替えた（0c2fb88）。依頼を受けたら単位と依存関係を書き出し、分けるかを決めて人に1行で伝える。子を作る合図と自分でやる合図、ToolSearch での読み込み、git worktree、重い計算の同時実行の禁止を書いた。動いているセッションには効かないので、起動し直すか SendMessage で伝える
