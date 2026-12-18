#!/usr/bin/env bun
// 試験用の Specter（bundle ID を変えた複製）で、spawn_child の split を本物で行い、2つの版を交互に測る。
//
//   bun run bench/spawn-live-ab.ts --bundle jp.fybe.specter.verify --pid <試験用 app の pid> \
//     --label A=<agents-mcp> --label B=<agents-mcp> --rounds 9 --out <dir> [--registry <agents.json>] [--root <根にするペインの id>]
//
// 試験用 app の窓は前の試験から復元されて枚数が増えるので、幅そろえの時間はタブの枚数で変わる。--root で根のタブを選び、枚数を報告に書く。
//
// - 各版の agents-mcp は、src/world.ts の BUNDLE_ID を --bundle に置き換えた写しを渡す。本人の Specter（jp.fybe.specter）には送らない。
// - 子のペインでは claude を起こさない。依頼文を渡すと API を使い、SessionEnd の hook が会話の記録を外へ書くため。
import { dlopen, FFIType, ptr } from "bun:ffi";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";

const { values } = parseArgs({ options: {
  bundle: { type: "string" }, pid: { type: "string" }, label: { type: "string", multiple: true },
  rounds: { type: "string" }, out: { type: "string" }, registry: { type: "string" }, root: { type: "string" },
} });
const bundle = values.bundle ?? "";
if (!bundle || bundle === "jp.fybe.specter") throw new Error("--bundle に試験用の bundle ID を渡す（本人の Specter には送らない）");
const appPid = Number(values.pid);
const rounds = Number(values.rounds ?? 9);
const out = values.out ?? "";
if (!appPid || !out) throw new Error("--pid と --out が要る");
mkdirSync(out, { recursive: true });
const registry = values.registry ?? join(homedir(), ".specter", "agents.json");

const libproc = dlopen("/usr/lib/libproc.dylib", {
  proc_listchildpids: { args: [FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
});
const libc = dlopen("/usr/lib/libSystem.B.dylib", {
  sysctl: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
});
const kidBuf = new Int32Array(8192);
const children = (pid: number) => { const n = libproc.symbols.proc_listchildpids(pid, ptr(kidBuf), kidBuf.byteLength); return n > 0 ? [...kidBuf.subarray(0, n)] : []; };
const kinfo = new Uint8Array(1024);
const startEpochMs = (pid: number): number | null => {
  const mib = new Int32Array([1, 14, 1, pid]);
  const size = new BigUint64Array([BigInt(kinfo.length)]);
  if (libc.symbols.sysctl(ptr(mib), 4, ptr(kinfo), ptr(size), null, 0n) !== 0 || size[0] === 0n) return null;
  const dv = new DataView(kinfo.buffer);
  return Number(dv.getBigInt64(0, true)) * 1000 + dv.getInt32(8, true) / 1000;
};
const epoch = () => performance.timeOrigin + performance.now();
const front = () => Bun.spawnSync(["/usr/bin/lsappinfo", "front"]).stdout.toString().trim();
const frontName = () => Bun.spawnSync(["/usr/bin/lsappinfo", "info", "-only", "bundleid", front()]).stdout.toString();

type Side = { label: string; core: any; world: any; sessions: Map<string, any>; t: { splitStart: number; splitEnd: number }; closeScript: (id: string) => string; osa: (s: string) => string };
const sides: Side[] = [];
for (const spec of values.label ?? []) {
  const [label, d] = spec.split("=");
  const dir = resolve(d);
  const worldSrc = readFileSync(join(dir, "src", "world.ts"), "utf8");
  if (!worldSrc.includes(`export const BUNDLE_ID = "${bundle}";`)) throw new Error(`${dir}/src/world.ts の BUNDLE_ID が ${bundle} に置き換わっていない`);
  const { createCore } = await import(join(dir, "src", "core.ts"));
  const wm = await import(join(dir, "src", "world.ts"));
  const stateDir = mkdtempSync(join(tmpdir(), `i7-live-${label}-`));
  copyFileSync(registry, join(stateDir, "agents.json"));
  const sessions = new Map<string, any>();
  const root = { host: "claude", pid: process.pid, sessionId: randomUUID(), cwd: process.cwd(), name: `i7live-${label}-${randomUUID().slice(0, 6)}`, status: "busy" };
  sessions.set(root.sessionId, root);
  const w = wm.realWorld({ ...process.env, SPECTER_AGENTS_STATE_DIR: stateDir });
  const side: Side = { label, core: null, world: w, sessions, t: { splitStart: 0, splitEnd: 0 }, closeScript: wm.closeScript, osa: wm.osa };
  const realSplit = w.split;
  Object.assign(w, {
    inSpecter: true,
    findOwn: () => root,
    findPane: (_o: unknown, terms: { id: string; tty: string }[]) => {
      const term = values.root ? terms.find((t) => t.id === values.root) : terms[0];
      if (!term) throw new Error(`根のペイン ${values.root} が試験用 app に無い`);
      return { term, tty: term.tty };
    },
    permissionMode: () => "plan",
    sessions: () => new Map(sessions),
    childCommand: (p: { sessionId: string }) => `: i7live ${p.sessionId}; exec sleep 600`,
    split: (p: { command: string; cwd: string }) => {
      side.t.splitStart = epoch();
      const r = realSplit(p);
      side.t.splitEnd = epoch();
      const sid = /i7live (\S+);/.exec(p.command)?.[1];
      sessions.set(sid!, { host: "claude", pid: 0, sessionId: sid, cwd: p.cwd, name: sid, status: "idle" });
      return r;
    },
    focus: () => { throw new Error("focus は呼ばない"); },
    kill: () => {},
  });
  side.core = createCore(w);
  side.core.resolveSelf();
  sides.push(side);
}
if (sides.length < 2) throw new Error("--label を2つ以上");

const F0 = frontName();
type Row = { side: string; round: number; preSplit: number; splitOsa: number; callToChildProc: number | null; total: number; started: boolean };
const rows: Row[] = [];
const fronts: string[] = [];
for (let round = 0; round <= rounds; round++) {
  const order = sides.map((_, i) => sides[(i + round) % sides.length]);
  for (const s of order) {
    const before = new Set(children(appPid));
    const t0 = epoch();
    const r = s.core.spawnChild(s.core.resolveSelf(), { title: "bench", task: "計測用。何もしない。" });
    const t1 = epoch();
    let childStart: number | null = null;
    let login = 0;
    for (let i = 0; i < 100 && childStart === null; i++) {
      for (const p of children(appPid)) {
        if (before.has(p)) continue;
        const args = Bun.spawnSync(["/bin/ps", "-ww", "-o", "command=", "-p", String(p)]).stdout.toString();
        if (args.includes(r.rec.sessionId)) { childStart = startEpochMs(p); login = p; break; }
      }
      if (childStart === null) Bun.sleepSync(20);
    }
    // close_child と同じく、先に子のプロセスを止めてからペインを閉じる（動いているペインを閉じると確認が出る）
    if (login) for (const k of children(login)) { try { process.kill(k, "SIGTERM"); } catch {} }
    let gone = false;
    for (let i = 0; i < 30 && !gone; i++) { Bun.sleepSync(100); gone = !s.world.terminals().some((t: { id: string }) => t.id === r.rec.terminalId); }
    if (!gone) s.osa(s.closeScript(r.rec.terminalId));
    s.core.store.update((reg: any) => { reg.agents[r.rec.sessionId].closedAt = new Date().toISOString(); });
    s.sessions.delete(r.rec.sessionId);
    if (round > 0) rows.push({ side: s.label, round, preSplit: s.t.splitStart - t0, splitOsa: s.t.splitEnd - s.t.splitStart, callToChildProc: childStart === null ? null : childStart - t0, total: t1 - t0, started: r.started });
    const f = frontName();
    fronts.push(/bundleID="([^"]*)"/.exec(f)?.[1] ?? "?");
    if (f.includes(`"${bundle}"`)) throw new Error(`試験用 app が前面に出た: ${f}`);
    Bun.sleepSync(800);
  }
}

const stat = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); return { median: a[a.length >> 1], min: a[0], max: a.at(-1)!, n: a.length }; };
const fmt = (s: ReturnType<typeof stat>) => `median ${s.median.toFixed(0)} ms range ${s.min.toFixed(0)}-${s.max.toFixed(0)} n=${s.n}`;
const summary: Record<string, unknown> = {};
for (const s of sides) {
  const rs = rows.filter((r) => r.side === s.label);
  const child = rs.map((r) => r.callToChildProc).filter((x): x is number => x !== null);
  summary[s.label] = { preSplit: stat(rs.map((r) => r.preSplit)), splitOsa: stat(rs.map((r) => r.splitOsa)), callToChildProc: stat(child), total: stat(rs.map((r) => r.total)), missingChild: rs.length - child.length };
  console.log(`[${s.label}] pre-split ${fmt(stat(rs.map((r) => r.preSplit)))}\n  split osascript ${fmt(stat(rs.map((r) => r.splitOsa)))}\n  call→child process ${fmt(stat(child))} (missing ${rs.length - child.length})\n  return ${fmt(stat(rs.map((r) => r.total)))}`);
}
const frontSeen = [...new Set([/bundleID="([^"]*)"/.exec(F0)?.[1] ?? "?", ...fronts])];
console.log(`front bundle IDs seen at each check: ${frontSeen.join(", ")}`);
writeFileSync(join(out, "spawn-live-ab.json"), JSON.stringify({ bundle, rounds, summary, rows, frontSeen }, null, 2));
writeFileSync(join(out, "spawn-live-ab.tsv"), ["side\tround\tpreSplit\tsplitOsa\tcallToChildProc\ttotal\tstarted", ...rows.map((r) => `${r.side}\t${r.round}\t${r.preSplit.toFixed(1)}\t${r.splitOsa.toFixed(1)}\t${r.callToChildProc?.toFixed(1) ?? ""}\t${r.total.toFixed(1)}\t${r.started}`)].join("\n") + "\n");
