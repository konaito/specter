// 人が開いたセッションの名前は Claude Code が「ディレクトリ名-16進2桁」で付けるので、同じディレクトリで重なりうる。
// 2026-12-07、~/Documents/meta の2つのセッションがどちらも meta-82 になり、片方の子が別の meta-82 に報告を送った。
// 名前が重なっても、根は自分が重なっていると分かり、子はどの親の子かを名前と依頼文で見分けられることを確かめる。
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createCore } from "./core.ts";
import { fakeWorld } from "./testing/fake-world.ts";

const SID_A = "69927515-9568-47bb-8e9d-69ba924dda28";
const SID_B = "36ef1f72-304a-4000-8000-000000000000";

// ~/Documents/meta で2つのセッションが開き、どちらも meta-82 と名付けられた
function twoRoots() {
  const f = fakeWorld();
  const a = f.openRoot("meta-82", SID_A);
  const b = f.openRoot("meta-82", SID_B);
  const coreA = createCore(f.worldAs(a));
  const coreB = createCore(f.worldAs(b));
  coreA.resolveSelf();
  coreB.resolveSelf();
  return { f, a, b, coreA, coreB };
}

test("名前の重なり: 同じ名前のセッションが別に動いていれば、両方の根の whoami に重なりと自分の sessionId の先頭8桁を出す", () => {
  const { coreA, coreB } = twoRoots();
  const wa = coreA.whoami(), wb = coreB.whoami();
  expect(wa).toContain("同じ名前「meta-82」のセッションがほかにも動いている");
  expect(wa).toContain("自分の sessionId: 69927515");
  expect(wb).toContain("同じ名前「meta-82」のセッションがほかにも動いている");
  expect(wb).toContain("自分の sessionId: 36ef1f72");
});

test("名前の重なり: 重なっていなければ whoami に警告を出さない。相手が終わった後も出さない", () => {
  const f = fakeWorld();
  const a = f.openRoot("meta-82", SID_A);
  const coreA = createCore(f.worldAs(a));
  expect(coreA.whoami()).not.toContain("同じ名前");
  const b = f.openRoot("meta-82", SID_B);
  createCore(f.worldAs(b)).resolveSelf();
  expect(coreA.whoami()).toContain("同じ名前");
  f.exitSession(b.sessionId);
  expect(coreA.whoami()).not.toContain("同じ名前");
});

test("名前の重なり: 子の依頼文の親の行と whoami の親の行に、親の sessionId の先頭8桁を添える", () => {
  const { f, coreA } = twoRoots();
  const kid = coreA.spawnChild(coreA.resolveSelf(), { title: "子", task: "x" }).rec;
  f.advance(1000);
  const sys = readFileSync(join(f.stateDir, "run", kid.sessionId, "system.md"), "utf8");
  expect(sys).toContain("- 親: meta-82（sessionId 69927515…、SendMessage の宛先）");
  const kidCore = createCore(f.worldAs(f.sessions.get(kid.sessionId)!));
  expect(kidCore.whoami()).toContain("親: meta-82（sessionId 69927515…、報告先）");
});

test("名前の重なり: 親の名前が別の動いているセッションと重なっていれば、子の名前に親の sessionId の先頭8桁を入れ、-2 で区別しない", () => {
  const { f, coreA, coreB } = twoRoots();
  const ka = coreA.spawnChild(coreA.resolveSelf(), { title: "子", task: "x" }).rec;
  f.advance(1000);
  const kb = coreB.spawnChild(coreB.resolveSelf(), { title: "子", task: "x" }).rec;
  f.advance(1000);
  expect(ka.name).toBe("meta-82-69927515.1");
  expect(kb.name).toBe("meta-82-36ef1f72.1");
  // 孫の名前も、どの根の系譜かが分かる
  const kaCore = createCore(f.worldAs(f.sessions.get(ka.sessionId)!));
  const ga = kaCore.spawnChild(kaCore.resolveSelf(), { title: "孫", task: "x" }).rec;
  expect(ga.name).toBe("meta-82-69927515.1.1");
});

test("名前の重なり: 親の名前が重なっていなければ、子の名前は今までどおり「親の名前.番号」", () => {
  const f = fakeWorld();
  const a = f.openRoot("meta-82", SID_A);
  const coreA = createCore(f.worldAs(a));
  expect(coreA.spawnChild(coreA.resolveSelf(), { title: "子", task: "x" }).rec.name).toBe("meta-82.1");
});
