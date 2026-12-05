// 子孫は孫（深さ2）まで。~/.claude/CLAUDE.md の「委譲」（2026-11-13、2026-11-21）に合わせる。
// 偽の World の上限は、本物の既定（realWorld({}).maxDepth）をそのまま使う。偽物の既定を試さないため。
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createCore } from "./core.ts";
import { realWorld } from "./world.ts";
import { fakeWorld } from "./testing/fake-world.ts";

// 根 → 子 → 孫 を作り、それぞれの MCP から見た core を返す
function family() {
  const f = fakeWorld({ maxDepth: realWorld({}).maxDepth });
  const root = f.openRoot("root");
  const rootCore = createCore(f.worldAs(root));
  rootCore.spawnChild(rootCore.resolveSelf(), { title: "子", task: "x" });
  f.advance(1000);
  const kid = f.sessions.get(rootCore.store.load().agents[root.sessionId].children[0])!;
  const kidCore = createCore(f.worldAs(kid));
  kidCore.spawnChild(kidCore.resolveSelf(), { title: "孫", task: "x" });
  f.advance(1000);
  const grand = f.sessions.get(kidCore.store.load().agents[kid.sessionId].children[0])!;
  const grandCore = createCore(f.worldAs(grand));
  return { f, rootCore, grand, grandCore };
}

test("深さの上限の既定は2（孫まで）", () => {
  expect(realWorld({}).maxDepth).toBe(2);
});

test("環境変数 SPECTER_AGENTS_MAX_DEPTH で上限を上書きできる", () => {
  expect(realWorld({ SPECTER_AGENTS_MAX_DEPTH: "3" }).maxDepth).toBe(3);
});

test("子（深さ1）は孫（深さ2）を作れる", () => {
  const { grandCore } = family();
  expect(grandCore.resolveSelf().rec.depth).toBe(2);
});

test("孫（深さ2）はひ孫（深さ3）を作れない", () => {
  const { grandCore, f } = family();
  const before = Object.keys(grandCore.store.load().agents).length;
  expect(() => grandCore.spawnChild(grandCore.resolveSelf(), { title: "ひ孫", task: "x" })).toThrow("深さの上限（2）に達している。自分は深さ 2");
  expect(Object.keys(grandCore.store.load().agents).length).toBe(before);
  expect(f.calls.filter((c) => c.op === "split").length).toBe(2); // 子と孫の2回だけ分割した
});

test("whoami と子への案内は「深さ: n / 上限 2」と出す", () => {
  const { rootCore, grand, grandCore, f } = family();
  expect(rootCore.whoami()).toContain("深さ: 0 / 上限 2");
  const w = grandCore.whoami();
  expect(w).toContain("深さ: 2 / 上限 2");
  expect(w).toContain("あと作れる子: 0人（深さの上限なので作れない）");
  const sys = readFileSync(join(f.stateDir, "run", grand.sessionId, "system.md"), "utf8");
  expect(sys).toContain("- 深さ: 2 / 上限 2");
});
