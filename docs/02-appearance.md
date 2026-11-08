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

今は色の行を書いていないので、公式 Ghostty と同じ既定の色になる。背景は `#282c34`、文字は `#ffffff` である。

2026-11-08 の途中までは `theme = GitHub Light Default`（背景 `#ffffff`、文字 `#1f2328`）を使っていた。本人の依頼で公式と同じ色に戻した。

## 公式 Ghostty から移した設定

2026-11-08 に、公式 Ghostty の2つの設定ファイルの中身を `~/.config/specter/config.ghostty` に写した。

- `~/.config/ghostty/config` から、フォント（Moralerspace Neon、14）、ペイン移動のキー4つ、`term = xterm-256color`
- `~/Library/Application Support/com.mitchellh.ghostty/config` から、`clipboard-paste-protection = false`、ペイン移動のキー2つ、`super+l` の下への分割、`cmd+shift+d` と `cmd+enter` の解除

写したあとに、公式と Specter の `+show-config` を比べた。違いは `auto-update-channel` の1行だけだった。Specter は自動更新を止めているので、この違いは影響しない。

今後、公式の設定を変えても Specter には写らない。両方に効かせたい設定は、両方のファイルに書く。比べるときは次を使う。

```sh
diff <(/Applications/Ghostty.app/Contents/MacOS/ghostty +show-config) \
     <(~/Applications/Specter.app/Contents/MacOS/ghostty +show-config)
```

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
