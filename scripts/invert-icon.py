"""PNG の RGB を反転する。透明度（アルファ）はそのまま残す。
使い方: uv run --with pillow python -I scripts/invert-icon.py <png> [<png> ...]
渡したファイルを上書きする。"""
import sys
from PIL import Image, ImageOps

for p in sys.argv[1:]:
    im = Image.open(p).convert("RGBA")
    r, g, b, a = im.split()
    inv = ImageOps.invert(Image.merge("RGB", (r, g, b)))
    Image.merge("RGBA", (*inv.split(), a)).save(p)
    print("inverted", p, im.size)
