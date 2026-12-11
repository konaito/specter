# 改名・設定の分離・ビルド

## 改名で変えた箇所

公式の Ghostty と同時に動かすには、bundle ID と設定の置き場所を分ける必要がある。変えた箇所は次のとおり。

| 目的 | ファイル | 変更 |
|---|---|---|
| bundle ID | `macos/Ghostty.xcodeproj/project.pbxproj` | `com.mitchellh.ghostty` を `jp.fybe.specter` に、Debug 版は `jp.fybe.specter.debug` に、Dock タイルは `jp.fybe.specter-dock-tile` に |
| 表示名 | 同上 | `INFOPLIST_KEY_CFBundleDisplayName` を `Specter` に |
| メニューの文言 | `macos/Sources/App/MainMenu.xib` | About・Hide・Quit・既定のターミナルにする、の4項目とアプリ名を Specter に |
| Zig 側の bundle ID | `src/build_config.zig` | `bundle_id` を `jp.fybe.specter` に。`~/Library/Application Support/<bundle ID>` の場所がこれで決まる |
| 翻訳のドメイン | `src/build/GhosttyI18n.zig` | `domain` を bundle ID に合わせる |
| 設定ファイル | `src/config/file_load.zig` | XDG の `ghostty/config.ghostty` と `ghostty/config` を `specter/...` に |
| テーマの置き場所 | `src/config/theme.zig` | `~/.config/ghostty/themes` を `~/.config/specter/themes` に |
| クラッシュの記録 | `src/crash/dir.zig`、`src/crash/sentry.zig` | `ghostty/` を `specter/` に |
| Dock タイル | `macos/Sources/Features/Custom App Icon/DockTilePlugin.swift` ほか | UserDefaults のスイート名と通知名を `jp.fybe.specter` に |

`src/build_config.zig` のコメントにあるとおり、bundle ID を変えるにはこの変数だけでは足りない。上の箇所をそろえて変える。

## 自動更新の停止

Ghostty は Sparkle で公式の配布先から更新を取る。そのままだと、Specter が公式版で上書きされる。次の2か所で止めている。

- `macos/Sources/App/AppDelegate.swift` の `updateController.startUpdater()` をコメントにした
- `macos/Sources/Features/Update/UpdateDelegate.swift` の配布先 URL を返さないようにした

メニューの「Check for Updates...」は残っているが、押しても更新は取れない。

## ビルドと再インストール

必要なもの
- Zig 0.17.0 以上。`build.zig.zon` の `minimum_zig_version` で決まる。今は Homebrew の zig 0.17.1 を使っている
- Xcode。Xcode 27.0 で ReleaseLocal のビルドが通った
- Xcode の Metal Toolchain。シェーダー（`src/renderer/shaders/shaders.metal`）を作るときに要る。Xcode 26 以降は別に入れる部品で、`xcodebuild -showComponent MetalToolchain` で入っているかを見られ、`xcodebuild -downloadComponent MetalToolchain` で入る。`.zig-cache` に前に作ったシェーダーが残っていると要らないので、新しい checkout（`specter update` の release）で初めて落ちることがある
- uv。アイコンを作り直すときだけ使う

手順
```sh
cd ~/Documents/specter
./build-specter.sh            # macos/build/Specter.app を作る
./build-specter.sh --install  # 作ったあと ~/Applications/Specter.app に置く
./build-specter.sh --check-sign  # 署名の identity と試しの署名だけを確かめる。ビルドしない
```

`build-specter.sh` は次の順に動く。
1. 署名の identity を決め、`/usr/bin/true` の複製に試しに署名して designated requirement を確かめる。identity が見つからない、または署名できないときは、ここで止まる
2. `zig build -Doptimize=ReleaseFast -Demit-macos-app=false` で中核のライブラリを作る
3. `xcodebuild` の ReleaseLocal でアプリを作る。Nix などの環境変数が混ざらないよう、`env -i` で空の環境から呼ぶ
4. `Ghostty.app` を `Specter.app` に複製する
5. `CFBundleName` を Specter に直す。Xcode が `PRODUCT_NAME`（Ghostty）で上書きするため
6. アイコンを `macos/Specter.icns` に差し替え、`CFBundleIconName` を消す。消さないと、Assets.car の中の元のアイコンが使われる
7. 1で決めた identity で内側から署名し直す。エンタイトルメントは `--preserve-metadata` で元のまま残す。署名のあと designated requirement をもう一度確かめ、想定と違えばインストールせずに止まる

`PRODUCT_NAME` 自体は Ghostty のままにしてある。変えると Swift のモジュール名と実行ファイル名まで変わり、影響の範囲を確かめきれないため。

起動中の Specter に反映するには、Specter を終了してから開き直す。

## 署名の決まり

Specter は Developer ID Application の証明書で署名する。ad hoc で署名すると designated requirement が cdhash になり、ビルドし直すたびに画面収録やアクセシビリティなどの TCC の許可が外れる。Developer ID で署名すると requirement は bundle ID とチーム ID（`subject.OU`）で決まり、ビルドし直しても許可は残る。

- 既定では、キーチェーンにある Developer ID Application の identity を1つ選ぶ。見つからないとき、2つ以上あって決まらないときは、ビルドの前に止まる
- 別の identity を使うときは `SPECTER_SIGN_IDENTITY` に、`security find-identity -v -p codesigning` に出る名前の全体か SHA-1 を入れる。名前の一部では選ばない
- ad hoc は `SPECTER_SIGN_IDENTITY=-` と書いたときだけ使う。そのときは許可が外れると警告を出す
- 署名のあと、designated requirement に cdhash が入っていれば止まる。Developer ID のときは `certificate leaf[subject.OU] = <チーム ID>` の行も確かめる
- 署名の段だけを確かめるときは `scripts/check-build-sign.sh` を走らせる。ビルドはせず、identity が無いときや requirement が違うときに止まることを、偽の `security` と `codesign` を使って確かめる

許可が外れたときは、システム設定のプライバシーとセキュリティで、画面収録とシステムオーディオ録音、アクセシビリティなど該当する項目を開く。一覧の Specter を「−」で外し、「＋」で `~/Applications/Specter.app` を足し直して入にする。いまの署名は `codesign -d -r- ~/Applications/Specter.app` で見られる。

## 公式 Ghostty から Specter を起動しない

Claude Code のセッションの中から `open ~/Applications/Specter.app` を打つと、そのセッションの環境変数（`CLAUDE_CODE_SESSION_ID` など）が Specter に引き継がれる。すると、Specter の中で起動した Claude が、親の中の子セッションとして扱われる。Specter は Dock か Finder から起動する。コマンドで起動するときは、環境を空にしてから起動する。

```sh
env -i HOME=$HOME USER=$USER LOGNAME=$USER PATH=/usr/bin:/bin:/usr/sbin:/sbin /usr/bin/open ~/Applications/Specter.app
```

## upstream への追従

本家からはリリースのタグだけを、rebase ではなくマージで取り込む。手順と `specter update` の動きは [07-update.md](07-update.md) にある。

競合したら、上の「改名で変えた箇所」の表を見て直す。直したあとは次を確かめる。

- 上の「改名で変えた箇所」の表の各行が、新しい版でも変わったままか。`grep -rnF "com.mitchellh.ghostty"` を打つと、アプリの中だけで使う通知名や識別子が40か所以上出る。これらは改名していないので、出ても問題ない
- `build.zig.zon` の `minimum_zig_version` が、手元の `zig version` 以下か
- `~/Applications/Specter.app/Contents/MacOS/ghostty +show-config` が `~/.config/specter/config.ghostty` を読んでいるか
