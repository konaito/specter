# アイコンと配色

## アイコン

今のアイコンは、公式アイコンの1024px画像の RGB を反転したもの。青い背景は黄色に、白いおばけは焦げ茶になる。透明な部分はそのまま残る。

公式のアイコンは Icon Composer 形式（`images/Ghostty.icon`）で、複数の層をガラス効果や合成モードで重ねている。層ごとに反転すると見た目が崩れやすいので、完成した1枚の画像を反転している。

### 作り直す

```sh
cd ~/Documents/specter
./scripts/make-icon.sh        # macos/Specter.icns を作り、AppIconImage の PNG も反転する
./build-specter.sh --install  # アプリに反映する
```

`make-icon.sh` は `macos/Assets.xcassets/AppIconImage.imageset` の PNG を上書きする。2回続けて実行すると、アプリ内の画像（About 画面など）が元の色に戻る。元の色からやり直すときは、先に `git checkout v1.4.0 -- macos/Assets.xcassets/AppIconImage.imageset` で戻す。

### 別の加工にする

色の加工は `scripts/invert-icon.py` の中で行っている。反転以外にしたいときは、このファイルの `ImageOps.invert` の行を差し替える。色相を回したり、単色にしたりできる。

### 反映されたかの確かめ方

Finder や Dock のアイコンは、キャッシュで古いまま残ることがある。次の順に試す。

1. `touch ~/Applications/Specter.app`
2. `/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f ~/Applications/Specter.app`
3. `killall Dock`

macOS が割り当てたアイコンは、`NSWorkspace.shared.icon(forFile:)` で画像に書き出して確かめられる。2026-11-08 にはこの方法で反転版になっていることを確かめた。Dock の実物は目で見ていない。

## 配色

配色は `~/.config/specter/config.ghostty` で決める。公式 Ghostty の `~/.config/ghostty/config` とは別のファイルなので、片方を変えてももう片方には影響しない。

今の設定は次のとおり。

```
theme = GitHub Light Default
```

背景は `#ffffff`、文字は `#1f2328` になる。

### 変える

1. 使えるテーマを一覧する
   ```sh
   ~/Applications/Specter.app/Contents/MacOS/ghostty +list-themes --plain
   ```
2. `theme =` の値を差し替える。明るいテーマの候補には Xcode Light、Atom One Light、Catppuccin Latte、Builtin Light がある
3. Specter で ⌘⇧, を押すか、メニューの Reload Configuration で読み込み直す

`background =`、`foreground =`、`palette =` で色を1つずつ指定もできる。書き方は公式 Ghostty の設定と同じ。

### 効いているかの確かめ方

```sh
~/Applications/Specter.app/Contents/MacOS/ghostty +show-config | grep -E "^(theme|background|foreground) ="
```
