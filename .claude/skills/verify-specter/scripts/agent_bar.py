#!/usr/bin/env python3
"""窓の撮影から、ペインの上端のバー（高さ 2pt）を探し、色と動きを出す。

  uv run --with pillow --with numpy agent_bar.py <label> <png> [<png> ...]

同じ窓を 0.3〜0.5 秒おきに撮った2〜3枚を渡す。1行に1本のバーを出す:
  <label>  y=<上端の行>  x=<左>-<右>  <色>  <動き>
色は色相で分ける（blue、purple、yellow、orange、green、red、gray）。窓の撮影は色空間が変わるので、RGB の値では比べない。
動きは、濃い区間が全幅で動かなければ steady、枚ごとに動けば bounce、動かずに一部だけなら partial（OSC 9;4 の割合の表示）。
バーが1本も無ければ `<label>  none` を出す。
"""
import sys

import numpy as np
from PIL import Image

TINTS = ["none", "blue", "purple", "yellow", "green", "red", "gray", "orange"]
MIN_RUN = 40
MIN_ROWS, MAX_ROWS = 3, 6


def classify(path):
    im = Image.open(path).convert("RGB")
    hsv = np.asarray(im.convert("HSV")).astype(np.int32)
    h = hsv[..., 0] * 360 // 255
    s = hsv[..., 1] / 255
    v = hsv[..., 2] / 255
    rows, cols = v.shape
    bg_v = float(np.median(v[rows - 8 : rows - 2, :]))
    tint = np.zeros(v.shape, dtype=np.int8)
    colored = (s >= 0.35) & (v >= 0.25)
    tint[colored & ((h < 20) | (h >= 340))] = 5
    tint[colored & (h >= 20) & (h < 35)] = 7
    tint[colored & (h >= 35) & (h < 70)] = 3
    tint[colored & (h >= 90) & (h < 170)] = 4
    tint[colored & (h >= 190) & (h < 250)] = 1
    tint[colored & (h >= 260) & (h < 320)] = 2
    tint[(s < 0.15) & (v >= bg_v + 0.25)] = 6
    bright = (v >= 0.6) | (tint == 6)
    return tint, bright


def row_runs(row):
    out = []
    x = 0
    n = len(row)
    while x < n:
        t = row[x]
        if t == 0:
            x += 1
            continue
        x1 = x
        while x1 + 1 < n and row[x1 + 1] == t:
            x1 += 1
        if x1 - x + 1 >= MIN_RUN:
            out.append((x, x1, int(t)))
        x = x1 + 1
    return out


def bars(path):
    tint, bright = classify(path)
    open_bars = []
    done = []
    for y in range(tint.shape[0]):
        runs = row_runs(tint[y])
        still = []
        for b in open_bars:
            hit = next((r for r in runs if r[2] == b["t"] and r[0] <= b["x1"] and r[1] >= b["x0"]), None)
            if hit:
                b["rows"].append((y, hit[0], hit[1]))
                runs.remove(hit)
                still.append(b)
            else:
                done.append(b)
        for r in runs:
            still.append({"t": r[2], "x0": r[0], "x1": r[1], "rows": [(y, r[0], r[1])]})
        open_bars = still
    done.extend(open_bars)
    out = []
    for b in done:
        n = len(b["rows"])
        if not (MIN_ROWS <= n <= MAX_ROWS):
            continue
        y, x0, x1 = b["rows"][n // 2]
        xs = np.nonzero(bright[y, x0 : x1 + 1])[0]
        if len(xs) == 0:
            continue
        out.append({"y": b["rows"][0][0], "x0": x0, "x1": x1, "tint": TINTS[b["t"]],
                    "b0": x0 + int(xs[0]), "b1": x0 + int(xs[-1]), "frac": len(xs) / (x1 - x0 + 1)})
    return out


def main():
    label, paths = sys.argv[1], sys.argv[2:]
    frames = [bars(p) for p in paths]
    matched = []
    for b in frames[0]:
        group = [b]
        for other in frames[1:]:
            m = next((o for o in other if o["tint"] == b["tint"] and abs(o["y"] - b["y"]) <= 2
                      and (b["tint"] == "gray" or (o["x0"] <= b["x1"] and o["x1"] >= b["x0"]))), None)
            if m:
                group.append(m)
        matched.append(group)
    if not matched:
        print(f"{label}\tnone")
    for g in matched:
        b = g[0]
        moved = any(abs(o["b0"] - b["b0"]) >= 8 or abs(o["b1"] - b["b1"]) >= 8 for o in g[1:])
        if moved or (b["tint"] == "gray" and len(g) < len(frames)):
            shape = "bounce"
        elif all(o["frac"] >= 0.95 for o in g):
            shape = "steady"
        else:
            shape = "partial"
        x0 = min(o["x0"] for o in g)
        x1 = max(o["x1"] for o in g)
        print(f"{label}\ty={b['y']}\tx={x0}-{x1}\t{b['tint']}\t{shape}")


if __name__ == "__main__":
    main()
