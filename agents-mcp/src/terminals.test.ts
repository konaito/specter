import { expect, test } from "bun:test";
import { parseTerminals } from "./world.ts";

const RS = "\u001e", US = "\u001f";

test("一覧を id・tty・名前の組にする。名前のカンマ、タブ、改行はそのまま残す", () => {
  const out = ["2", ["A", "B"].join(US), ["/dev/ttys001", "/dev/ttys002"].join(US), ["a, b\tc", "x\ny"].join(US), ["A", "B"].join(US)].join(RS);
  expect(parseTerminals(out)).toEqual([
    { id: "A", tty: "/dev/ttys001", title: "a, b\tc" },
    { id: "B", tty: "/dev/ttys002", title: "x\ny" },
  ]);
});

test("ペインが無ければ空", () => {
  expect(parseTerminals(["0", "", "", "", ""].join(RS))).toEqual([]);
});

test("数が合わなければ MISMATCH（取り直させる）", () => {
  expect(parseTerminals(["2", "A", "/dev/ttys001", "a", "A"].join(RS))).toBe("MISMATCH");
  // 最後に聞き直した id が無い（前の版の AppleScript の出力）
  expect(parseTerminals(["1", "A", "/dev/ttys001", "a"].join(RS))).toBe("MISMATCH");
  expect(parseTerminals("MISMATCH")).toBe("MISMATCH");
});

test("読めない出力は投げる", () => {
  expect(() => parseTerminals("garbage")).toThrow();
});
