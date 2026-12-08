// 子と孫のペインの配置。作る順番によらず「各子が1つの列を持ち、孫はその親の列の中に並ぶ」。
// 2026-12-09 の sotsuron で、launch の孫 rebrand を兄弟 lp・drive より先に作ると、
// lp が launch のペイン1枚だけを割り、rebrand と legal が下の段の全幅に残った。
import { expect, test } from "bun:test";
import fc from "fast-check";
import { createCore } from "./core.ts";
import { fakeWorld, renderTree } from "./testing/fake-world.ts";
import { decodeLiteral, tellBodies } from "./testing/applescript.ts";
import { splitScript, splitWith } from "./world.ts";

// 根 root、子 launch・lp・drive、launch の子 rebrand・legal、drive の子 drive-ui
const PARENT: Record<string, string> = { launch: "root", lp: "root", drive: "root", rebrand: "launch", legal: "launch", "drive-ui": "drive" };
const WANT = "v(root,h(v(launch,h(rebrand,legal)),lp,v(drive,drive-ui)))";

function family() {
  const f = fakeWorld({ maxChildren: 4 });
  const root = f.openRoot("root");
  const cores = new Map([["root", createCore(f.worldAs(root))]]);
  const spawn = (name: string) => {
    const pc = cores.get(PARENT[name])!;
    const { rec } = pc.spawnChild(pc.resolveSelf(), { title: name, task: "x", name });
    expect(rec.name).toBe(name);
    f.advance(1000);
    cores.set(name, createCore(f.worldAs(f.sessions.get(rec.sessionId)!)));
  };
  const shape = () => {
    const reg = cores.get("root")!.store.load();
    const byTerm = new Map(Object.values(reg.agents).map((r) => [r.terminalId, r.name]));
    const rootTerm = reg.agents[root.sessionId].terminalId;
    return renderTree(f.treeOf(rootTerm)!, (id) => byTerm.get(id) ?? id);
  };
  return { f, cores, spawn, shape };
}

test("配置: 孫を兄弟より後に作ると、各子が1列を持ち、孫は親の列の中に並ぶ", () => {
  const { spawn, shape } = family();
  for (const n of ["launch", "lp", "drive", "rebrand", "legal", "drive-ui"]) spawn(n);
  expect(shape()).toBe(WANT);
});

test("配置: 孫を兄弟より先に作っても同じ形になる（2026-12-09 sotsuron）", () => {
  const { spawn, shape } = family();
  for (const n of ["launch", "rebrand", "legal", "lp", "drive", "drive-ui"]) spawn(n);
  expect(shape()).toBe(WANT);
});

test("配置: 親が先・兄弟は名前の順という条件の下で、どの順番で作っても同じ形になる", () => {
  // 兄弟の中の順（launch→lp→drive、rebrand→legal）と、親が子より先、だけを守った並べ方
  const arb = fc.array(fc.nat(), { minLength: 6, maxLength: 6 }).map((keys) => {
    const pending = [["launch", "lp", "drive"], ["rebrand", "legal"], ["drive-ui"]];
    const made = new Set(["root"]);
    const out: string[] = [];
    for (let i = 0; out.length < 6; i++) {
      const ready = pending.filter((q) => q.length && made.has(PARENT[q[0]]));
      const n = ready[keys[i % 6] % ready.length].shift()!;
      made.add(n);
      out.push(n);
    }
    return out;
  });
  fc.assert(fc.property(arb, (order) => {
    const { spawn, shape } = family();
    for (const n of order) spawn(n);
    expect(shape()).toBe(WANT);
  }), { numRuns: 40 });
});

test("配置: 子を閉じた後に兄弟を足しても、孫は親の列の中に残る", () => {
  const { spawn, shape, cores } = family();
  for (const n of ["launch", "rebrand", "legal", "lp"]) spawn(n);
  cores.get("root")!.closeChild({ name: "lp" });
  expect(shape()).toBe("v(root,launch,h(rebrand,legal))"); // 同じ向きの入れ子は平らに書く
  spawn("drive");
  expect(shape()).toBe("v(root,h(v(launch,h(rebrand,legal)),drive))");
});

// ---------- AppleScript（split … spanning） ----------

const anyText = fc.string({ unit: "binary", maxLength: 40 });
const spanArb = fc.record({
  anchor: anyText, cwd: anyText, command: anyText,
  direction: fc.constantFrom("down" as const, "right" as const),
  span: fc.array(anyText, { minLength: 1, maxLength: 5 }),
});

test("spanning: span が無いか空なら、文は span を渡さないときと1バイトも変わらない", () => {
  fc.assert(fc.property(spanArb, (p) => {
    const base = { anchor: p.anchor, direction: p.direction, cwd: p.cwd, command: p.command };
    expect(splitScript({ ...base, span: [] })).toBe(splitScript(base));
    expect(splitScript({ ...base, span: undefined })).toBe(splitScript(base));
  }));
});

test("spanning: span のペインを1枚ずつ try で集め、spanning で割った直後に equalize_splits を呼ぶ（3dff95e）", () => {
  fc.assert(fc.property(spanArb, (p) => {
    const s = splitScript(p);
    const lines = s.replace(/"((?:[^"\\]|\\.)*)"/g, '""').split("\n").map((l) => l.trim());
    const split = lines.findIndex((l) => /^set c to split t direction (down|right) spanning sp with configuration cfg$/.test(l));
    const eq = lines.findIndex((l) => l === 'set eq to perform action "" on c'); // 文字列の中身は空にしてある
    expect(split).toBeGreaterThanOrEqual(0);
    expect(eq).toBeGreaterThan(split);
    expect(s).toContain('set eq to perform action "equalize_splits" on c');
    expect(lines.filter((l) => l === 'set end of sp to (first terminal whose id is "")').length).toBe(p.span.length);
    expect(lines.filter((l) => l === "try").length).toBe(p.span.length + 1); // span の数と equalize の1つ
    const lits = [...s.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => decodeLiteral(m[1]));
    for (const id of p.span) expect(lits).toContain(id);
  }));
});

test("spanning: tell の中で tab と linefeed を区切りに使わない（931f7e5）", () => {
  fc.assert(fc.property(spanArb, (p) => {
    for (const body of tellBodies(splitScript(p))) expect(body).not.toMatch(/\b(tab|linefeed)\b/);
  }));
});

// 古い Specter.app は spanning を知らないので、文のコンパイルで落ちる（実物の osascript の文言、2026-12-09 に Finder で確かめた）
const OLD_APP_ERROR = "AppleScript が失敗した: 74:82: syntax error: end of lineがあるべきところですがidentifierが見つかりました。 (-2741)";

test("spanning: 古い Specter.app で構文エラーになったときだけ、span なしで割り直して narrowed を返す", () => {
  const scripts: string[] = [];
  const old = (s: string) => { scripts.push(s); if (s.includes("spanning")) throw new Error(OLD_APP_ERROR); return "T9\t/dev/ttys009\ttrue"; };
  const p = { anchor: "A", direction: "right" as const, cwd: "/", command: "c", span: ["B", "C"] };
  expect(splitWith(p, old)).toEqual({ id: "T9", tty: "/dev/ttys009", equalized: true, narrowed: true });
  expect(scripts.length).toBe(2);
  expect(scripts[1]).toBe(splitScript({ ...p, span: [] }));

  // 新しいアプリなら1回で済み、narrowed は false
  const fresh = (s: string) => { scripts.push(s); return "T9\t/dev/ttys009\ttrue"; };
  scripts.length = 0;
  expect(splitWith(p, fresh).narrowed).toBe(false);
  expect(scripts).toEqual([splitScript(p)]);

  // 実行時のエラー（ペインが無いなど）は割り直さない。割り直すと2枚割れうる
  const runtime = () => { throw new Error("AppleScript が失敗した: 112:150: execution error: terminal id \"A\" を取り出すことはできません。 (-1728)"); };
  expect(() => splitWith(p, runtime)).toThrow(/-1728/);
  // osacompile や英語の文言でも、コンパイルエラーの番号で見分ける（2026-12-09、本人の Specter.app の用語で osacompile した出力）
  const english = "AppleScript が失敗した: /tmp/span.applescript:11: error: Expected end of line, etc. but found identifier. (-2741)";
  scripts.length = 0;
  expect(splitWith(p, (s) => { scripts.push(s); if (s.includes("spanning")) throw new Error(english); return "T9\t/dev/ttys009\ttrue"; }).narrowed).toBe(true);
  // 実行時の -2753（未定義の変数）は割り直さない
  expect(() => splitWith(p, () => { throw new Error("AppleScript が失敗した: 1:2: execution error: 変数 sp は定義されていません。 (-2753)"); })).toThrow(/-2753/);
  // span が無いときの構文エラーも割り直さない
  expect(() => splitWith({ ...p, span: [] }, () => { throw new Error(OLD_APP_ERROR); })).toThrow(/-2741/);
});

test("spanning: 割り直したことを spawn の返り値で返す", () => {
  const f = fakeWorld();
  const root = f.openRoot("root");
  const rc = createCore(f.worldAs(root));
  rc.spawnChild(rc.resolveSelf(), { title: "a", task: "x", name: "a" });
  f.advance(1000);
  const a = f.sessions.get(rc.store.load().agents[root.sessionId].children[0])!;
  const ac = createCore(f.worldAs(a));
  ac.spawnChild(ac.resolveSelf(), { title: "g", task: "x", name: "g" });
  f.advance(1000);
  const w = f.worldAs(root);
  const old = createCore({ ...w, split: (p) => ({ ...w.split({ ...p, span: [] }), narrowed: (p.span?.length ?? 0) > 0 }) });
  const r = old.spawnChild(old.resolveSelf(), { title: "b", task: "x", name: "b" });
  expect(r.span.length).toBe(1);
  expect(r.narrowed).toBe(true);
  expect(r.anchor.name).toBe("a");
});
