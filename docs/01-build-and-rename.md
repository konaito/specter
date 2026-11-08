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
- uv。アイコンを作り直すときだけ使う

手順
```sh
cd ~/Documents/specter
./build-specter.sh            # macos/build/Specter.app を作る
./build-specter.sh --install  # 作ったあと ~/Applications/Specter.app に置く
```

`build-specter.sh` は次の順に動く。
1. `zig build -Doptimize=ReleaseFast -Demit-macos-app=false` で中核のライブラリを作る
2. `xcodebuild` の ReleaseLocal でアプリを作る。Nix などの環境変数が混ざらないよう、`env -i` で空の環境から呼ぶ
3. `Ghostty.app` を `Specter.app` に複製する
4. `CFBundleName` を Specter に直す。Xcode が `PRODUCT_NAME`（Ghostty）で上書きするため
5. アイコンを `macos/Specter.icns` に差し替え、`CFBundleIconName` を消す。消さないと、Assets.car の中の元のアイコンが使われる
6. ad hoc で署名し直す。エンタイトルメントは `--preserve-metadata` で元のまま残す

`PRODUCT_NAME` 自体は Ghostty のままにしてある。変えると Swift のモジュール名と実行ファイル名まで変わり、影響の範囲を確かめきれないため。

起動中の Specter に反映するには、Specter を終了してから開き直す。

## 公式 Ghostty から Specter を起動しない

Claude Code のセッションの中から `open ~/Applications/Specter.app` を打つと、そのセッションの環境変数（`CLAUDE_CODE_SESSION_ID` など）が Specter に引き継がれる。すると、Specter の中で起動した Claude が、親の中の子セッションとして扱われる。Specter は Dock か Finder から起動する。コマンドで起動するときは、環境を空にしてから起動する。

```sh
env -i HOME=$HOME USER=$USER LOGNAME=$USER PATH=/usr/bin:/bin:/usr/sbin:/sbin /usr/bin/open ~/Applications/Specter.app
```

## upstream への追従

ベースは `v1.4.0` タグで、改名の変更はローカルブランチ `specter` にある。新しい版に追従する手順は次のとおり。

```sh
cd ~/Documents/specter
git fetch --unshallow --tags origin   # clone は --depth 1 なので、最初の1回は --unshallow が要る
git rebase --onto <新しいタグ> v1.4.0 specter
```

競合したら、上の「改名で変えた箇所」の表を見て直す。直したあとは次を確かめる。

- `grep -rnF "com.mitchellh.ghostty" src macos/Sources macos/*.plist macos/Ghostty.xcodeproj/project.pbxproj` で、残りがテスト・GTK 用・説明文だけか
- `build.zig.zon` の `minimum_zig_version` が、手元の `zig version` 以下か
- `~/Applications/Specter.app/Contents/MacOS/ghostty +show-config` が `~/.config/specter/config.ghostty` を読んでいるか
