// agents.json のツリーの不変条件を、偽の World の上で操作の列を流して確かめる。
// - 乱数: 種を固定した fast-check で操作の列を作る
// - 網羅: 短い操作の列を全部流す
// - 反例: いまのコードで成り立たないものは test.failing で残す（直したら failing を外す）
import { expect, test } from "bun:test";
import fc from "fast-check";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCore, isLive, liveness, predecessors, type Core, type World } from "./core.ts";
import { registryStore, LOCK_WAIT_MS, type Registry } from "./registry.ts";
import { parseTerminals, realWorld } from "./world.ts";
import { fakeWorld } from "./testing/fake-world.ts";

fc.configureGlobal({ seed: 20261205 });

type Op =
  | { k: "spawn"; a: number; name?: string }
  | { k: "close"; a: number; t: number; rec: boolean }
  | { k: "exit"; a: number }
  | { k: "hand"; a: number }
  | { k: "resume"; a: number }
  | { k: "rename"; a: number; name: string }
  | { k: "root"; name: string }
  | { k: "status"; a: number }
  | { k: "wait"; ms: number }
  | { k: "fork"; a: number }
  | { k: "reopen"; a: number }
  | { k: "back"; a: number };

type Sim = ReturnType<typeof sim>;

// 操作を流す箱。エージェントごとに MCP（core）を分け、レジストリのファイルは共有する。
function sim(opts: { maxDepth?: number; maxChildren?: number } = {}) {
  const f = fakeWorld(opts);
  const cores = new Map<string, Core>();
  const reg = (): Registry => existsSync(join(f.stateDir, "agents.json"))
    ? JSON.parse(readFileSync(join(f.stateDir, "agents.json"), "utf8")) : { version: 1, agents: {} };
  const agents = () => Object.values(reg().agents).sort((x, y) => x.createdAt.localeCompare(y.createdAt) || x.sessionId.localeCompare(y.sessionId));
  const coreOf = (sid: string): Core | null => {
    const s = f.sessions.get(sid);
    if (!s || !f.alive.has(s.pid)) return null; // 動いていないエージェントは道具を呼ばない
    if (!cores.has(sid)) cores.set(sid, createCore(f.worldAs(s)));
    return cores.get(sid)!;
  };
  const pick = <T>(xs: T[], i: number) => (xs.length ? xs[i % xs.length] : undefined);
  const root0 = f.openRoot("root");
  coreOf(root0.sessionId)!.resolveSelf();

  function apply(op: Op) {
    const as = agents();
    try {
      switch (op.k) {
        case "spawn": { const a = pick(as, op.a); const c = a && coreOf(a.sessionId); if (c) c.spawnChild(c.resolveSelf(), { title: "t", task: "x", name: op.name }); break; }
        case "close": { const a = pick(as, op.a), t = pick(as, op.t); const c = a && coreOf(a.sessionId); if (c && t) c.closeChild({ name: t.name, recursive: op.rec }); break; }
        case "exit": { const a = pick(as, op.a); if (a) f.exitSession(a.sessionId); break; }
        case "hand": { const a = pick(as, op.a); if (a) f.closePaneByHand(a.terminalId); break; }
        case "resume": { const a = pick(as, op.a); if (a) f.resume(a.sessionId); break; }
        case "rename": { const a = pick(as, op.a); if (a) { f.rename(a.sessionId, op.name); coreOf(a.sessionId)?.resolveSelf(); } break; }
        case "root": { const s = f.openRoot(op.name); coreOf(s.sessionId)!.resolveSelf(); break; }
        case "status": { const a = pick(as, op.a); const c = a && coreOf(a.sessionId); if (c) c.setStatus({ state: "working", note: "n" }); break; }
        case "wait": f.advance(op.ms); break;
        // a のペインで fork したセッション（新しい sessionId。ペインは a のペインに解決する）が道具を呼ぶ
        case "fork": {
          const a = pick(as, op.a);
          if (!a || !f.terms.some((t) => t.id === a.terminalId)) break;
          const s = f.openFork(a.tty);
          coreOf(s.sessionId)!.resolveSelf();
          break;
        }
        // 親の交代: a の claude が利用上限などで終わり、同じペインで人が別の sessionId のセッションを開き、道具を呼ぶ。
        // 呼んだ後は、同じペインの終わった同じ深さの記録が残らない（子を引き継いだ）か、上限で断ったと案内している
        case "reopen": {
          const a = pick(as, op.a);
          if (!a || !f.terms.some((t) => t.id === a.terminalId)) break;
          f.exitSession(a.sessionId);
          const s = f.openFork(a.tty, `${a.name}-re`);
          const c = coreOf(s.sessionId)!;
          const me = c.resolveSelf().rec;
          const left = predecessors(c.store.load(), me, me.terminalId, f.world.sessions());
          if (left.length) expect(c.takeNotice()).toContain("上限");
          break;
        }
        // 終わった a が claude --resume で戻り（同じ sessionId、同じペイン）、道具を呼ぶ
        case "back": { const a = pick(as, op.a); if (a && f.resume(a.sessionId)) coreOf(a.sessionId)?.resolveSelf(); break; }
      }
    } catch (e) {
      // 上限・子孫でない・動いている子がいる、は道具が断る正しい失敗。それ以外は不具合として外に出す
      const msg = (e as Error).message;
      if (!/上限|子孫ではない|動いている子|ツリーに無い/.test(msg)) throw e;
    }
  }
  return { f, reg, agents, apply, maxDepth: f.world.maxDepth, maxChildren: f.world.maxChildren };
}

// ---------- 不変条件 ----------

function checkTree(s: Sim) {
  const { agents } = s.reg();
  for (const r of Object.values(agents)) {
    if (r.parent === null) {
      expect(r.depth).toBe(0); // I2: 根の深さは0
      continue;
    }
    const p = agents[r.parent];
    expect(p).toBeDefined(); // I3: 親の記録がある（孤児がいない）
    expect(p.children).toContain(r.sessionId); // I1: 親の children に自分がいる
    expect(r.depth).toBe(p.depth + 1); // I2: 深さは親 +1
    expect(r.depth).toBeLessThanOrEqual(s.maxDepth); // I4: 深さの上限
  }
  for (const r of Object.values(agents)) {
    for (const c of r.children) expect(agents[c]?.parent).toBe(r.sessionId); // I1: 子の parent は自分
    expect(new Set(r.children).size).toBe(r.children.length); // I1: 同じ子を2度持たない
    // I3: 根まで有限の段でたどれる（輪が無い）
    let cur = r, n = 0;
    while (cur.parent && n++ <= Object.keys(agents).length) cur = agents[cur.parent];
    expect(cur.parent).toBeNull();
  }
}

function liveKids(s: Sim, id: string): number {
  const { agents } = s.reg();
  const sessions = s.f.world.sessions();
  const terms = s.f.world.terminals();
  // 子の数はペインの数で数える。fork（I4）は同じペインで動く別のセッションで、人の操作なので MCP は断れない
  const live = agents[id].children.filter((c) => isLive(liveness(agents[c], sessions, (r) => terms.some((t) => t.id === r.terminalId), s.f.now()).state));
  return new Set(live.map((c) => agents[c].terminalId)).size;
}

function checkChildLimit(s: Sim) {
  for (const id of Object.keys(s.reg().agents)) expect(liveKids(s, id)).toBeLessThanOrEqual(s.maxChildren); // I5
}

function checkNamesUnique(s: Sim) {
  const names = s.agents().map((a) => a.name);
  expect(new Set(names).size).toBe(names.length); // I6
}

const opBase = (n: number) => fc.oneof(
  { arbitrary: fc.record({ k: fc.constant("spawn" as const), a: fc.nat(n) }), weight: 5 },
  fc.record({ k: fc.constant("close" as const), a: fc.nat(n), t: fc.nat(n), rec: fc.boolean() }),
  fc.record({ k: fc.constant("exit" as const), a: fc.nat(n) }),
  fc.record({ k: fc.constant("hand" as const), a: fc.nat(n) }),
  fc.record({ k: fc.constant("status" as const), a: fc.nat(n) }),
  fc.record({ k: fc.constant("wait" as const), ms: fc.constantFrom(1000, 31000) }),
  fc.record({ k: fc.constant("fork" as const), a: fc.nat(n) }),
  fc.record({ k: fc.constant("reopen" as const), a: fc.nat(n) }),
  fc.record({ k: fc.constant("back" as const), a: fc.nat(n) }),
) as fc.Arbitrary<Op>;

test("I1〜I5: spawn・close・終了・手で閉じる・状態・時間・fork・親の交代（開き直し、resume）の列を流しても、ツリーの形と上限が保たれる（乱数 300 列）", () => {
  fc.assert(fc.property(fc.array(opBase(8), { maxLength: 25 }), fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 4 }), (ops, maxDepth, maxChildren) => {
    const s = sim({ maxDepth, maxChildren });
    for (const op of ops) { s.apply(op); checkTree(s); checkChildLimit(s); }
  }), { numRuns: 300 });
}, 120000);

test("I1〜I5: 長さ3までの操作の列を全部流す（上限 深さ2・子2、エージェント3体まで）", () => {
  const alphabet: Op[] = [];
  for (let a = 0; a < 3; a++) {
    alphabet.push({ k: "spawn", a }, { k: "exit", a }, { k: "hand", a });
    for (const rec of [false, true]) alphabet.push({ k: "close", a, t: a + 1, rec });
  }
  alphabet.push({ k: "wait", ms: 31000 });
  let count = 0;
  const run = (prefix: Op[]) => {
    const s = sim({ maxDepth: 2, maxChildren: 2 });
    for (const op of prefix) { s.apply(op); checkTree(s); checkChildLimit(s); }
    count++;
  };
  const walk = (prefix: Op[], left: number) => {
    run(prefix);
    if (left === 0) return;
    for (const op of alphabet) walk([...prefix, op], left - 1);
  };
  walk([], 3);
  const n = alphabet.length;
  expect(count).toBe(1 + n + n ** 2 + n ** 3);
  console.log(`exhaustive sequences: ${count}`);
}, 600000);

// ---------- 反例（いまのコードで成り立たない） ----------

test("I5: claude が終わってペインが残っている子も上限に数えるので、claude -r で起こしても上限を超えない", () => {
  const s = sim({ maxChildren: 1 });
  const steps: Op[] = [
    { k: "spawn", a: 0 }, // 子 A
    { k: "exit", a: 1 }, // A の claude が終わる（ペインはシェルに戻る）
    { k: "wait", ms: 31000 }, // A は starting から exited になる
    { k: "spawn", a: 0 }, // 直す前は、A が動いていないので子 B を作れた。いまは A のペインが残っているので断る
    { k: "resume", a: 1 }, // 人が A のペインで claude -r する
  ];
  for (const op of steps) s.apply(op);
  checkChildLimit(s);
  expect(s.agents().length).toBe(2); // B は作られていない
});

test("I5: 終わった子を close_child で閉じれば、枠が空いて次の子を作れる。whoami の「あと作れる子」も同じ数え方", () => {
  const s = sim({ maxChildren: 1 });
  s.apply({ k: "spawn", a: 0 });
  s.apply({ k: "exit", a: 1 });
  s.apply({ k: "wait", ms: 31000 });
  const root = s.agents()[0];
  const core = createCore(s.f.worldAs(s.f.sessions.get(root.sessionId)!));
  const kid = s.agents()[1];
  expect(core.whoami()).toContain(`あと作れる子: 0人（claude が終わってペインが残っている子 ${kid.name} も数えている`);
  expect(() => core.spawnChild(core.resolveSelf(), { title: "t", task: "x" })).toThrow(new RegExp(`上限.*${kid.name.replace(/\./g, "\\.")}`));
  core.closeChild({ name: kid.name });
  expect(core.whoami()).toContain("あと作れる子: 1人");
  expect(core.spawnChild(core.resolveSelf(), { title: "t", task: "x" }).rec.depth).toBe(1);
});

test("I6: 名前が /rename や同じ名前の根で重なっても、親は自分の子を close_child できる", () => {
  const s = sim();
  s.apply({ k: "spawn", a: 0, name: "worker" });
  // 人が別のセッションを開いて同じ名前にする（Claude Code の /rename）
  s.apply({ k: "root", name: "worker" });
  const root = s.agents()[0];
  const kid = s.reg().agents[root.children[0]];
  expect(kid.name).toBe("worker");
  const core = createCore(s.f.worldAs(s.f.sessions.get(root.sessionId)!));
  // 直す前は、findByName が新しいほうの根を返し、「子孫ではない」で断られた
  expect(core.inspectAgent({ name: "worker" })).toContain("（子孫）");
  expect(core.closeChild({ name: "worker" })).toContain("閉じた: worker");
  expect(s.reg().agents[kid.sessionId].closedAt).toBeDefined();
});

test("I6（並行）: 別々の親が同じ名前で同時に spawn しても、名前はロックの中で決めるので重ならない", () => {
  const f = fakeWorld();
  const a = f.openRoot("a"), b = f.openRoot("b");
  const coreB = createCore(f.worldAs(b));
  coreB.resolveSelf();
  // a の MCP が分割している間に、b の MCP が同じ名前で spawn する（直す前は名前の空きをロックの外で決めていた）
  const wa: World = { ...f.worldAs(a), split: (p) => { coreB.spawnChild(coreB.resolveSelf(), { title: "t", task: "x", name: "worker" }); return f.world.split(p); } };
  const coreA = createCore(wa);
  coreA.spawnChild(coreA.resolveSelf(), { title: "t", task: "x", name: "worker" });
  const names = Object.values(coreA.store.load().agents).map((r) => r.name);
  expect(names.filter((n) => n === "worker").length).toBe(1);
  expect(names).toContain("worker-2");
});

test("I6: ペインを割れなかった spawn の予約は、閉じた記録として残り、ツリーの形も名前も壊さない", () => {
  const s = sim();
  const root = s.agents()[0];
  const w = s.f.worldAs(s.f.sessions.get(root.sessionId)!);
  const core = createCore({ ...w, split: () => { throw new Error("AppleScript が失敗した: x"); } });
  expect(() => core.spawnChild(core.resolveSelf(), { title: "t", task: "x", name: "worker" })).toThrow(/AppleScript/);
  const kid = s.reg().agents[s.reg().agents[root.sessionId].children[0]];
  expect(kid.name).toBe("worker");
  expect(kid.closedAt).toBeDefined();
  expect(kid.terminalId).toBe("");
  checkTree(s);
  checkChildLimit(s);
  // 次の spawn は予約された名前を避け、閉じた予約は子の数に入らない
  const c2 = createCore(w);
  expect(c2.spawnChild(c2.resolveSelf(), { title: "t", task: "x", name: "worker" }).rec.name).toBe("worker-2");
  expect(c2.listTree({}).split("\n").length).toBe(2);
});

test("I4: fork したセッションは、そのペインのエージェントと同じ親・同じ深さに登録され、深さの上限をすり抜けない", () => {
  const s = sim({ maxDepth: 2 });
  s.apply({ k: "spawn", a: 0 });
  s.apply({ k: "wait", ms: 1000 });
  s.apply({ k: "spawn", a: 1 }); // 孫（深さ2）
  s.apply({ k: "wait", ms: 1000 });
  const grand = s.agents().find((r) => r.depth === 2)!;
  // 孫のペインで fork したセッション（新しい sessionId、裏の pty。ペインは孫のペインに解決する）
  const fork = { host: "claude" as const, pid: 99999, sessionId: "fork0000-0000-4000-8000-000000000000", cwd: s.f.stateDir, name: "fork" };
  s.f.alive.add(fork.pid);
  s.f.sessions.set(fork.sessionId, fork);
  s.f.setPaneOf(fork.pid, grand.tty);
  const core = createCore(s.f.worldAs(fork));
  const me = core.resolveSelf().rec;
  // fork は孫のペインにいるので、深さ2より浅くは数えないはず（直す前は深さ0の根だった）
  expect(me.depth).toBeGreaterThanOrEqual(grand.depth);
  expect(me.parent).toBe(grand.parent);
  expect(() => core.spawnChild(core.resolveSelf(), { title: "t", task: "x" })).toThrow(/深さの上限/);
  checkTree(s);
  // fork は孫と同じペインなので、親の子の枠はペインの数で数え、増えない
  const kidRec = s.reg().agents[grand.parent!];
  const kidCore = createCore(s.f.worldAs(s.f.sessions.get(kidRec.sessionId)!));
  expect(kidCore.whoami()).toContain(`あと作れる子: ${s.maxChildren - 1}人`);
});

test("I4: 根のペインで fork したセッションは、今までどおり深さ0の根になる", () => {
  const s = sim();
  const root = s.agents()[0];
  const fork = { host: "claude" as const, pid: 99998, sessionId: "fork0001-0000-4000-8000-000000000000", cwd: s.f.stateDir, name: "fork" };
  s.f.alive.add(fork.pid);
  s.f.sessions.set(fork.sessionId, fork);
  s.f.setPaneOf(fork.pid, root.tty);
  const me = createCore(s.f.worldAs(fork)).resolveSelf().rec;
  expect(me.depth).toBe(0);
  expect(me.parent).toBeNull();
  checkTree(s);
});

test("I7: close_child は kill の待ちをロックの外で行い、他のエージェントのロック待ち（10秒）を超えて持たない", () => {
  const f = fakeWorld({ ignoreSigterm: true });
  const root = f.openRoot("p");
  f.actAs(root);
  const core = createCore(f.world);
  for (let i = 0; i < 2; i++) core.spawnChild(core.resolveSelf(), { title: "t", task: "x" });
  const kids = core.store.load().agents[root.sessionId].children;
  // 子の下に孫を3人ずつ作る（子として動かす）。SIGTERM で終わらないと3秒待つ。直す前は1体ずつロックの中で待ち、4体で12秒持っていた
  for (const k of kids) {
    const c = createCore(f.worldAs(f.sessions.get(k)!));
    for (let i = 0; i < 3; i++) c.spawnChild(c.resolveSelf(), { title: "g", task: "x" });
  }
  // ロックを持っている間に進んだ時間を数える
  let held = 0;
  const lockDir = join(f.stateDir, "agents.lock");
  const sleep = f.world.sleep;
  f.world.sleep = (ms) => { if (existsSync(lockDir)) held += ms; sleep(ms); };
  const name = core.store.load().agents[kids[0]].name;
  expect(core.closeChild({ name, recursive: true })).toContain("閉じた: ");
  expect(held).toBeLessThanOrEqual(LOCK_WAIT_MS);
  // 子と孫3人の4体に closedAt が付き、ペインも閉じた
  const reg = core.store.load();
  const closed = [kids[0], ...reg.agents[kids[0]].children].map((id) => reg.agents[id]);
  expect(closed.length).toBe(4);
  for (const r of closed) expect(r.closedAt).toBeDefined();
  expect(f.calls.filter((c) => c.op === "close").map((c) => c.id).sort()).toEqual(closed.map((r) => r.terminalId).sort());
  expect(reg.agents[kids[1]].closedAt).toBeUndefined();
});

test("I8: ロックを持ったまま MCP が落ちると agents.lock が残るが、古くなれば次の書き込みが消して取り直す", () => {
  const f = fakeWorld();
  mkdirSync(join(f.stateDir, "agents.lock")); // 落ちたプロセスが残したロック（持ち主のファイルが無い前の版の形）
  const store = registryStore(f.stateDir, (ms) => Bun.sleepSync(ms), 200);
  expect(() => store.update(() => 1)).not.toThrow();
  expect(existsSync(join(f.stateDir, "agents.lock"))).toBe(false);
});

// 終わったプロセスの pid（いま生きていないことが分かっている）
const deadPid = () => { const p = Bun.spawnSync(["/usr/bin/true"]); return p.pid; };

test("I8: 持ち主のプロセスが終わったロックは、待たずに奪う", () => {
  const f = fakeWorld();
  const lock = join(f.stateDir, "agents.lock");
  mkdirSync(lock);
  writeFileSync(join(lock, `owner-${deadPid()}-x`), "");
  const store = registryStore(f.stateDir, (ms) => Bun.sleepSync(ms), 5000);
  const t0 = Date.now();
  expect(store.update(() => 1)).toBe(1);
  expect(Date.now() - t0).toBeLessThan(1000);
  expect(existsSync(lock)).toBe(false);
});

test("I8: 生きている持ち主のロックは奪わず、期限で諦める", () => {
  const f = fakeWorld();
  const lock = join(f.stateDir, "agents.lock");
  mkdirSync(lock);
  writeFileSync(join(lock, `owner-${process.pid}-other`), "");
  const store = registryStore(f.stateDir, (ms) => Bun.sleepSync(ms), 200);
  expect(() => store.update(() => 1)).toThrow(/ロックが取れない/);
  expect(readdirSync(lock)).toEqual([`owner-${process.pid}-other`]);
});

test("I8: 落ちたと判定してから奪うまでに、別の待ち手が奪って持っていたら、そのロックは外さない", () => {
  const f = fakeWorld();
  const lock = join(f.stateDir, "agents.lock");
  mkdirSync(lock);
  writeFileSync(join(lock, `owner-${deadPid()}-x`), "");
  const b = registryStore(f.stateDir, (ms) => Bun.sleepSync(ms), 300);
  let inB = false, aThrew = false;
  // A が「落ちた」と判定した直後に、B が先に奪って書き込み中になる
  const a = registryStore(f.stateDir, (ms) => Bun.sleepSync(ms), 300, {
    beforeSteal: () => {
      if (inB) return;
      inB = true;
      b.update((reg) => {
        reg.agents.b = { name: "b" } as any;
        // B が持っている間に A は奪えず、期限で諦める
        try { a.update(() => 0); } catch { aThrew = true; }
        expect(readdirSync(lock).filter((n) => n.startsWith(`owner-${process.pid}-`)).length).toBe(1);
      });
    },
  });
  // A の1回目の rename は ENOENT（B が先に奪った）。B が放した後で A は普通に取れる
  expect(a.update((reg) => Object.keys(reg.agents))).toEqual(["b"]);
  expect(aThrew).toBe(true);
  expect(existsSync(lock)).toBe(false);
});

// 一覧の AppleScript を模す。4つの Apple event（ids、ttys、names、ids2）が、それぞれ states[0..3] の時点のペインを読む
const listing = (states: { id: string; tty: string; title: string }[][]): string => {
  const [a, b, c, d] = states;
  if (a.length !== b.length || a.length !== c.length) return "MISMATCH";
  return [String(a.length), a.map((t) => t.id).join("\u001f"), b.map((t) => t.tty).join("\u001f"), c.map((t) => t.title).join("\u001f"), d.map((t) => t.id).join("\u001f")].join("\u001e");
};

test("I9: 一覧の Apple event の間にペインが1枚閉じて1枚開くと、最後に聞き直した id が食い違い、MISMATCH になる", () => {
  // 41f94eea0 のときの反例: ids を聞いた後に B が閉じて C が開き、ttys と names はその後に聞いた
  const before = [{ id: "A", tty: "/dev/ttys001", title: "a" }, { id: "B", tty: "/dev/ttys002", title: "b" }];
  const after = [{ id: "A", tty: "/dev/ttys001", title: "a" }, { id: "C", tty: "/dev/ttys003", title: "c" }];
  expect(parseTerminals(listing([before, after, after, after]))).toBe("MISMATCH");
});

test("I9: Apple event の間にペインがどう開閉しても、読み取りは MISMATCH か、どこかの時点の正しい組（乱数 1000 件）", () => {
  let uid = 0;
  const pane = () => { const n = ++uid; return { id: `P${n}`, tty: `/dev/ttys${String(n % 7).padStart(3, "0")}`, title: `p${n}` }; };
  // 1歩: 1枚閉じる（何番目か）か、1枚開く（どこに入るか）か、何もしない
  const step = fc.oneof(fc.record({ k: fc.constant("close" as const), i: fc.nat() }), fc.record({ k: fc.constant("open" as const), i: fc.nat() }), fc.constant({ k: "none" as const, i: 0 }));
  fc.assert(fc.property(fc.nat(4), fc.array(fc.array(step, { maxLength: 3 }), { minLength: 3, maxLength: 3 }), (n0, gaps) => {
    uid = 0;
    let cur = Array.from({ length: n0 }, pane);
    const states = [cur];
    for (const g of gaps) {
      cur = [...cur];
      for (const s of g) {
        if (s.k === "close" && cur.length) cur.splice(s.i % cur.length, 1);
        if (s.k === "open") cur.splice(s.i % (cur.length + 1), 0, pane());
      }
      states.push(cur);
    }
    const got = parseTerminals(listing(states));
    if (got !== "MISMATCH") expect(states.some((st) => JSON.stringify(st) === JSON.stringify(got))).toBe(true);
  }), { numRuns: 1000 });
});

test("I10: 深さの上限の既定は、CLAUDE.md の「孫（深さ2）まで」に合う", () => {
  expect(realWorld({}).maxDepth).toBeLessThanOrEqual(2);
});

// ---------- ペイン一覧の読み取り ----------

const US = "\u001f", RS = "\u001e";
const fmt = (ts: { id: string; tty: string; title: string }[]) =>
  [String(ts.length), ts.map((t) => t.id).join(US), ts.map((t) => t.tty).join(US), ts.map((t) => t.title).join(US), ts.map((t) => t.id).join(US)].join(RS);
// 名前は US と RS を含まないと仮定する（Specter が名前の制御文字を落とすかは確かめていない）
const title = fc.string({ unit: "binary", maxLength: 30 }).filter((s) => !s.includes(US) && !s.includes(RS));
const termsArb = fc.array(fc.record({ id: fc.uuid(), tty: fc.integer({ min: 0, max: 999 }).map((n) => `/dev/ttys${String(n).padStart(3, "0")}`), title }), { maxLength: 30 });

test("I11: ペインの名前にタブ・改行・カンマがあっても、一覧の読み取りは元の組に戻る（乱数 1000 件）", () => {
  fc.assert(fc.property(termsArb, (ts) => { expect(parseTerminals(fmt(ts))).toEqual(ts); }), { numRuns: 1000 });
});

test.failing("I11 の反例（41f94eea0 の読み方）: 名前に改行かタブがあると、ペインの組を読み違える", () => {
  // 41f94eea0 の specterTerminals: 1枚ずつ id TAB tty TAB 名前 LF でつなぎ、LF と TAB で分ける
  const old = (out: string) => out.split("\n").filter(Boolean).map((l) => { const [id, tty, ...rest] = l.split("\t"); return { id, tty, title: rest.join("\t") }; });
  fc.assert(fc.property(termsArb, (ts) => {
    expect(old(ts.map((t) => `${t.id}\t${t.tty}\t${t.title}\n`).join(""))).toEqual(ts);
  }), { numRuns: 1000 });
});

// ---------- 速くするための記憶が答えを変えないこと ----------

test("I12: 閉じたペインを覚えた MCP と、何も覚えていない MCP の list_tree は同じ（乱数 200 列）", () => {
  const { rmSync } = require("node:fs");
  fc.assert(fc.property(fc.array(fc.oneof(opBase(8), fc.record({ k: fc.constant("resume" as const), a: fc.nat(8) }) as fc.Arbitrary<Op>), { maxLength: 25 }), (ops) => {
    const s = sim({ maxChildren: 3 });
    const rootSid = s.agents()[0].sessionId;
    const longLived = createCore(s.f.worldAs(s.f.sessions.get(rootSid)!));
    for (const op of ops) {
      s.apply(op);
      if (!s.f.alive.has(s.f.sessions.get(rootSid)!.pid)) return; // 根が終わったら見る人がいない
      const a = longLived.listTree({ include_closed: true });
      rmSync(join(s.f.stateDir, "gone-terminals"), { force: true });
      const b = createCore(s.f.worldAs(s.f.sessions.get(rootSid)!)).listTree({ include_closed: true });
      expect(a).toBe(b);
    }
  }), { numRuns: 200 });
}, 300000);
