#!/bin/bash
# 公式アイコン（macos/Assets.xcassets/AppIconImage.imageset の 1024px）から
# 色反転版の macos/Specter.icns を作る。アプリ内で使う AppIconImage の PNG も反転する。
# 注意: AppIconImage の PNG は上書きされる。2回実行すると元の色に戻る。
set -euo pipefail
cd "$(dirname "$0")/.."
SRC=macos/Assets.xcassets/AppIconImage.imageset
WORK=$(mktemp -d)
cp "$SRC/macOS-AppIcon-1024px.png" "$WORK/base.png"
uv run -q --with pillow python -I scripts/invert-icon.py "$WORK/base.png"
mkdir -p "$WORK/Specter.iconset"
for s in 16 32 128 256 512; do
  sips -z $s $s "$WORK/base.png" --out "$WORK/Specter.iconset/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2))
  sips -z $d $d "$WORK/base.png" --out "$WORK/Specter.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$WORK/Specter.iconset" -o macos/Specter.icns
uv run -q --with pillow python -I scripts/invert-icon.py "$SRC"/*.png
rm -rf "$WORK"
echo "作成: macos/Specter.icns（反映には ./build-specter.sh --install）"
