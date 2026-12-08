// 親の交代: ペインの claude が利用上限などで終わり、同じペインで人が別の sessionId のセッションを開き直したとき、
// 新しいセッションが前の持ち主の子孫を引き継ぐ（2026-12-02 meta-d8→meta-a1、2026-12-08 meta-7e9fa97b→meta-213b0bae）。
import { expect, test } from "bun:test";
import { createCore } from "./core.ts";
import { fakeWorld } from "./testing/fake-world.ts";

// 根 → 子 → 孫 を作り、根の claude を終わらせて、同じペインで新しいセッションを開く
function scenario() {
  const f = fakeWorld();
  const root = f.openRoot("meta-old");
  const rootCore = createCore(f.worldAs(root));
  const kid = rootCore.spawnChild(rootCore.resolveSelf(), { title: "kid", task: "x", name: "kid" }).rec;
  f.advance(1000);
  const kidCore = createCore(f.worldAs(f.sessions.get(kid.sessionId)!));
  const grand = kidCore.spawnChild(kidCore.resolveSelf(), { title: "grand", task: "x", name: "grand" }).rec;
  f.advance(1000);
  const rootRec = rootCore.resolveSelf().rec;
  f.exitSession(root.sessionId); // 利用上限で終わる
  f.advance(60000);
  const fresh = f.openFork(rootRec.tty, "meta-new"); // 同じペインで cam を打ち直した新しいセッション
  return { f, root, rootRec, kid, grand, fresh, kidCore };
}

test("引き継ぎ: 根が終わった同じペインで開いた新しいセッションは、前の根の子と孫を自分の下に持つ", () => {
  const { f, kid, grand, fresh, kidCore } = scenario();
  const core = createCore(f.worldAs(fresh));
  const who = core.whoami();
  expect(who).toContain("名前: meta-new");
  expect(who).toMatch(/子（1人/);
  expect(who).toContain("  - kid [");
  const tree = core.listTree({});
  expect(tree.split("\n")[0]).toContain("meta-new");
  expect(tree).toContain("kid [");
  expect(tree).toContain("grand [");
  // 子から見ても、親と系譜が新しい根になる
  const kw = kidCore.whoami();
  expect(kw).toContain("親: meta-new");
  expect(kw).toContain("系譜: meta-new › kid");
  const reg = core.store.load();
  expect(reg.agents[kid.sessionId].parent).toBe(fresh.sessionId);
  expect(reg.agents[grand.sessionId].parent).toBe(kid.sessionId);
  // 新しい根から子孫を閉じられる（12-02 は close_child も inspect_agent も断られた）
  expect(core.inspectAgent({ name: "grand" })).toContain("（子孫）");
  expect(core.closeChild({ name: "kid", recursive: true })).toContain("閉じた: grand, kid");
});

test("引き継ぎ: 最初の道具の返り値に、前のセッションの名前と、新しい宛先を知らせる子の名前を出す（1回だけ）", () => {
  const { f, fresh } = scenario();
  const core = createCore(f.worldAs(fresh));
  core.setStatus({ state: "working", note: "n" });
  const n = core.takeNotice();
  expect(n).toContain("前のセッション meta-old");
  expect(n).toContain("SendMessage");
  expect(n).toContain("知らせる相手: kid");
  expect(core.takeNotice()).toBeNull();
  // whoami にも同じ案内が出る（子が動いている間）
  expect(core.whoami()).toContain("知らせる相手: kid");
});

test("引き継ぎ: 前の根が生きていれば（fork）、子は移さない（I4 のまま）", () => {
  const f = fakeWorld();
  const root = f.openRoot("meta-old");
  const rootCore = createCore(f.worldAs(root));
  const kid = rootCore.spawnChild(rootCore.resolveSelf(), { title: "kid", task: "x", name: "kid" }).rec;
  f.advance(60000);
  const fork = f.openFork(rootCore.resolveSelf().rec.tty, "fork");
  const core = createCore(f.worldAs(fork));
  expect(core.resolveSelf().rec.children).toEqual([]);
  const reg = core.store.load();
  expect(reg.agents[kid.sessionId].parent).toBe(root.sessionId);
  expect(reg.agents[root.sessionId].closedAt).toBeUndefined();
  expect(core.takeNotice()).toBeNull();
});

test("引き継ぎ: 前の根が後で claude --resume で戻っても、子は2つの親に入らない。引き継いだ側が終わっていれば同じペインで引き継ぎ返す", () => {
  const { f, root, kid, fresh } = scenario();
  const core = createCore(f.worldAs(fresh));
  core.resolveSelf();
  // 前の根が戻る（同じ sessionId）。引き継いだ側は生きている
  expect(f.resume(root.sessionId)).toBe(true);
  const oldCore = createCore(f.worldAs(f.sessions.get(root.sessionId)!));
  const back = oldCore.resolveSelf().rec;
  expect(back.children).toEqual([]);
  expect(oldCore.whoami()).toContain("引き継がれた: ");
  const owners = (id: string) => Object.values(oldCore.store.load().agents).filter((a) => a.children.includes(id)).map((a) => a.sessionId);
  expect(owners(kid.sessionId)).toEqual([fresh.sessionId]);
  // 引き継いだ側が終わってから、前の根が同じペインで道具を呼ぶと、引き継ぎ返す
  f.exitSession(fresh.sessionId);
  f.advance(1000);
  expect(oldCore.resolveSelf().rec.children).toEqual([kid.sessionId]);
  expect(owners(kid.sessionId)).toEqual([root.sessionId]);
  const reg = oldCore.store.load();
  expect(reg.agents[fresh.sessionId].adoptedBy).toBe(root.sessionId);
  expect(reg.agents[root.sessionId].adoptedBy).toBeUndefined();
});

// 古い版の MCP: 引き継ぎを入れる前（733bf61a4）の core.ts を取り出して、同じレジストリの上で動かす。
// 起動中のセッションの MCP は起動したときのコードのまま動き続けるので、新旧が同じ agents.json を読み書きする。
const OLD = "733bf61a4";
async function oldCreateCore(): Promise<typeof createCore> {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "sa-old-"));
  const r = Bun.spawnSync(["/bin/sh", "-c", `git -C "$(git -C "${import.meta.dir}" rev-parse --show-toplevel)" archive ${OLD}:agents-mcp/src | tar -x -C "${dir}"`]);
  if (r.exitCode !== 0) throw new Error(`古い版を取り出せない: ${r.stderr.toString()}`);
  return (await import(join(dir, "core.ts"))).createCore;
}

test("古い版の MCP: 新しいセッションが古い版で先に登録されていても、新しい版で道具を呼べば引き継ぐ", async () => {
  const oldCore = await oldCreateCore();
  const { f, kid, fresh } = scenario();
  // 古い版は子を移さず、子なしの根として登録する（今日の meta-213b0bae が道具を呼んだときの形）
  expect(oldCore(f.worldAs(fresh)).resolveSelf().rec.children).toEqual([]);
  // 新しい版は記録があっても（早い戻りの前に）引き継ぐ相手を見る
  expect(createCore(f.worldAs(fresh)).resolveSelf().rec.children).toEqual([kid.sessionId]);
});

test("古い版の MCP: 引き継いだ後の記録を古い版が読み書きしても、子は2つの親に入らず、新しいフィールドも消えない", async () => {
  const oldCore = await oldCreateCore();
  const { f, root, kid, fresh, grand } = scenario();
  createCore(f.worldAs(fresh)).resolveSelf();
  // 子の MCP が古い版: 親と系譜は新しい根になる
  const kw = oldCore(f.worldAs(f.sessions.get(kid.sessionId)!)).whoami();
  expect(kw).toContain("親: meta-new");
  expect(kw).toContain("系譜: meta-new › kid");
  // 前の根が古い版のまま claude --resume で戻る: closedAt は外れるが、子は空のまま
  f.resume(root.sessionId);
  const back = oldCore(f.worldAs(f.sessions.get(root.sessionId)!)).resolveSelf().rec;
  expect(back.children).toEqual([]);
  const reg = createCore(f.worldAs(fresh)).store.load();
  for (const id of [kid.sessionId, grand.sessionId]) {
    expect(Object.values(reg.agents).filter((a) => a.children.includes(id)).length).toBe(1);
  }
  expect(reg.agents[fresh.sessionId].adoptedFrom?.[0].sessionId).toBe(root.sessionId);
  expect(reg.agents[root.sessionId].adoptedBy).toBe(fresh.sessionId);
  // 新しい版の list_tree も壊れない
  expect(createCore(f.worldAs(fresh)).listTree({})).toContain("grand [");
});

test("起動時の案内: 道具を呼ぶ前でも、同じペインの前のセッションの子が動いていれば instructions に出す。根が生きていれば出さない", () => {
  const { f, fresh } = scenario();
  const hint = createCore(f.worldAs(fresh)).startupHint(fresh);
  expect(hint).toContain("meta-old");
  expect(hint).toContain("kid");
  expect(hint).toContain("whoami");
  // 書き込まない
  expect(createCore(f.worldAs(fresh)).store.load().agents[fresh.sessionId]).toBeUndefined();

  const g = fakeWorld();
  const root = g.openRoot("r");
  const rc = createCore(g.worldAs(root));
  rc.spawnChild(rc.resolveSelf(), { title: "k", task: "x" });
  g.advance(60000);
  const fork = g.openFork(rc.resolveSelf().rec.tty);
  expect(createCore(g.worldAs(fork)).startupHint(fork)).toBeNull();
});

test("位置関係: list_tree は各エージェントに、自分から見た続き柄（親・兄弟・子・孫）を添える", () => {
  const { f, fresh, kidCore } = scenario();
  createCore(f.worldAs(fresh)).resolveSelf();
  const t = kidCore.listTree({});
  expect(t).toMatch(/meta-new .*（あなたの親）/);
  expect(t).toMatch(/kid .*← あなた/);
  expect(t).toMatch(/grand .*（あなたの子）/);
  const w = createCore(f.worldAs(fresh)).whoami();
  expect(w).toMatch(/└ 孫 grand \[/);
});

test("引き継ぎ: 子の数の上限を超えるときは引き継がず、案内は1回だけ。断った後は道具を呼んでも agents.json を書き直さない。close_child で枠が空けば引き継ぐ", () => {
  const { statSync } = require("node:fs") as typeof import("node:fs");
  const { join } = require("node:path") as typeof import("node:path");
  const f = fakeWorld({ maxChildren: 1 });
  const root = f.openRoot("meta-old");
  const rootCore = createCore(f.worldAs(root));
  const k1 = rootCore.spawnChild(rootCore.resolveSelf(), { title: "k1", task: "x", name: "k1" }).rec;
  f.advance(60000);
  // 根が生きている間に同じペインで開いたセッション（fork）が、自分の子を1人作る
  const fresh = f.openFork(rootCore.resolveSelf().rec.tty, "meta-new");
  const core = createCore(f.worldAs(fresh));
  const k2 = core.spawnChild(core.resolveSelf(), { title: "k2", task: "x", name: "k2" }).rec;
  f.advance(60000);
  f.exitSession(root.sessionId);
  // 引き継ぐと2人になり、上限1を超えるので断る
  expect(core.resolveSelf().rec.children).toEqual([k2.sessionId]);
  expect(core.takeNotice()).toContain("上限");
  const file = join(f.stateDir, "agents.json");
  const before = statSync(file, { bigint: true });
  core.whoami();
  core.setStatus({ state: "working", note: "n" });
  expect(core.takeNotice()).toBeNull();
  const after = statSync(file, { bigint: true });
  expect(`${after.ino}:${after.mtimeNs}`).toBe(`${before.ino}:${before.mtimeNs}`);
  // どの子も2つの親に入っていない
  const reg = core.store.load();
  for (const id of [k1.sessionId, k2.sessionId]) expect(Object.values(reg.agents).filter((a) => a.children.includes(id)).length).toBe(1);
  // 自分の子を閉じると枠が空き、次の呼び出しで引き継ぐ
  core.closeChild({ name: "k2" });
  expect(core.resolveSelf().rec.children).toContain(k1.sessionId);
  expect(core.store.load().agents[k1.sessionId].parent).toBe(fresh.sessionId);
});
