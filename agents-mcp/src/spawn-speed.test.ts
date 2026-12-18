// konaito/specter#7: spawn_child は split の前にペインの一覧（osascript、10枚で約155ms）を取っていた。
// split の前の待ちは子の起動も遅らせるので、一覧は要るときだけ取る。Specter が起動していないときに split の文が Specter を立ち上げないことは、
// 一覧の代わりに split の osascript の頭で確かめる。
import { expect, test } from "bun:test";
import { createCore } from "./core.ts";
import { NotInSpecter } from "./pane.ts";
import { fakeWorld } from "./testing/fake-world.ts";
import { realWorld, splitIfRunning, splitScript } from "./world.ts";

function counted() {
  const f = fakeWorld({ maxChildren: 4 });
  let lists = 0;
  const listsAtSplit: number[] = [];
  const terminals = f.world.terminals;
  const split = f.world.split;
  f.world.terminals = () => { lists++; return terminals(); };
  f.world.split = (p) => { listsAtSplit.push(lists); return split(p); };
  const root = f.openRoot("root");
  const core = createCore(f.worldAs(root));
  core.resolveSelf();
  return { f, core, root, listsAtSplit, reset: () => { lists = 0; listsAtSplit.length = 0; }, lists: () => lists };
}

test("spawn の速さ: 子孫のペインもセッションの無い子もいなければ、spawn_child はペインの一覧を取らない", () => {
  const c = counted();
  c.reset();
  const r = c.core.spawnChild(c.core.resolveSelf(), { title: "a", task: "x", name: "a" });
  expect(r.started).toBe(true);
  expect(c.listsAtSplit).toEqual([0]);
  expect(c.lists()).toBe(0);
  c.f.advance(1000);
  c.reset();
  const r2 = c.core.spawnChild(c.core.resolveSelf(), { title: "b", task: "x", name: "b" });
  expect(r2.anchor.name).toBe("a");
  expect(r2.direction).toBe("right");
  expect(c.lists()).toBe(0);
});

test("spawn の速さ: 閉じていない孫のペインがあるときは、一覧を1回だけ取って span を決める", () => {
  const c = counted();
  const a = c.core.spawnChild(c.core.resolveSelf(), { title: "a", task: "x", name: "a" });
  c.f.advance(1000);
  const ca = createCore(c.f.worldAs(c.f.sessions.get(a.rec.sessionId)!));
  const g = ca.spawnChild(ca.resolveSelf(), { title: "g", task: "x", name: "g" });
  c.f.advance(1000);
  c.reset();
  const b = c.core.spawnChild(c.core.resolveSelf(), { title: "b", task: "x", name: "b" });
  expect(b.anchor.name).toBe("a");
  expect(b.span).toEqual([g.rec.terminalId]);
  expect(c.listsAtSplit).toEqual([1]);
  expect(c.lists()).toBe(1);
});

test("spawn の速さ: 閉じた孫のペインは span に入れず、一覧も取らない", () => {
  const c = counted();
  const a = c.core.spawnChild(c.core.resolveSelf(), { title: "a", task: "x", name: "a" });
  c.f.advance(1000);
  const ca = createCore(c.f.worldAs(c.f.sessions.get(a.rec.sessionId)!));
  ca.spawnChild(ca.resolveSelf(), { title: "g", task: "x", name: "g" });
  c.f.advance(1000);
  ca.closeChild({ name: "g" });
  c.f.advance(1000);
  c.reset();
  const b = c.core.spawnChild(c.core.resolveSelf(), { title: "b", task: "x", name: "b" });
  expect(b.span).toEqual([]);
  expect(c.lists()).toBe(0);
});

test("spawn の速さ: split の osascript は、tell の外で起動を確かめてから、前と1バイトも変わらない split の文を送る", () => {
  const p = { anchor: "A", direction: "down" as const, cwd: "/w", command: "/bin/zsh -lc 'x'", span: ["S1"] };
  const sent: string[] = [];
  splitIfRunning(p, (s) => { sent.push(s); return "T9\t/dev/ttys009\ttrue"; });
  expect(sent).toHaveLength(1);
  const [guard, ...rest] = sent[0].split("\n");
  expect(guard).toBe('if not (application id "jp.fybe.specter" is running) then return "NOT_RUNNING"');
  expect(rest.join("\n")).toBe(splitScript(p));
});

test("spawn の速さ: Specter が起動していなければ、split は NotInSpecter で止まる", () => {
  const p = { anchor: "A", direction: "down" as const, cwd: "/w", command: "x" };
  expect(() => splitIfRunning(p, () => "NOT_RUNNING")).toThrow(NotInSpecter);
});

test("spawn の速さ: split が NotInSpecter で止まったら、予約した記録は閉じた記録として残る", () => {
  const c = counted();
  c.f.world.split = () => { throw new NotInSpecter("Specter が起動していない"); };
  const core = createCore(c.f.worldAs(c.root));
  expect(() => core.spawnChild(core.resolveSelf(), { title: "a", task: "x", name: "a" })).toThrow(NotInSpecter);
  const rec = Object.values(core.store.load().agents).find((r) => r.name === "a")!;
  expect(rec.closedAt).toBeDefined();
  expect(rec.terminalId).toBe("");
});

test("spawn の速さ: 本物の World の split は、起動を確かめる文を通して送る", () => {
  const sent: string[] = [];
  const w = realWorld({ HOME: "/nonexistent" }, (s) => { sent.push(s); return "NOT_RUNNING"; });
  expect(() => w.split({ anchor: "A", direction: "down", cwd: "/w", command: "x" })).toThrow(NotInSpecter);
  expect(sent).toHaveLength(1);
  expect(sent[0].startsWith('if not (application id "jp.fybe.specter" is running) then return "NOT_RUNNING"\n')).toBe(true);
});

test("spawn の速さ: close_child した直後の子（closedAt があってセッションが無い）は、一覧を見ずに数えない", () => {
  const c = counted();
  c.core.spawnChild(c.core.resolveSelf(), { title: "a", task: "x", name: "a" });
  c.f.advance(1000);
  c.core.closeChild({ name: "a" });
  c.f.advance(1000);
  c.reset();
  const b = c.core.spawnChild(c.core.resolveSelf(), { title: "b", task: "x", name: "b" });
  expect(b.anchor.name).toBe("root");
  expect(b.direction).toBe("down");
  expect(c.lists()).toBe(0);
});

test("spawn の速さ: closedAt の無い、セッションの無い子（claude が終わってペインが残る）は、今までどおり一覧を見て上限に数える", () => {
  const f = fakeWorld({ maxChildren: 1 });
  const root = f.openRoot("root");
  const core = createCore(f.worldAs(root));
  const a = core.spawnChild(core.resolveSelf(), { title: "a", task: "x", name: "a" });
  f.advance(40000);
  f.exitSession(a.rec.sessionId);
  expect(() => core.spawnChild(core.resolveSelf(), { title: "b", task: "x", name: "b" })).toThrow(/上限/);
});
