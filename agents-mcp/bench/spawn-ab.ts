#!/usr/bin/env bun
// spawn_child の MCP の中の時間（呼ばれてから split を始めるまで、返るまで）を、2つの版で交互に測る。
//
//   bun run bench/spawn-ab.ts --label A=<agents-mcp のディレクトリ> --label B=<…> --rounds 9 --out <dir> [--registry <agents.json>]
//
// - ペインの一覧（terminals）は本物の osascript で、いま動いている Specter に読むだけで送る（whoami と同じ）。
// - split は偽物で、Apple event を送らない。ペインは割れず、子も起動しない。子のセッションは split の直後に出たことにする。
//   本物の split の osascript に足した起動の確かめの時間は入らないので、別に測る（--guard）。
// - レジストリは --registry の写し（既定は ~/.specter/agents.json）を版ごとの一時ディレクトリに置く。本物には書かない。
// - 根のペインは一覧に無い偽の id にする（写しの記録と同じペインだと、親の交代で本物の子を引き取る）。
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";

const { values } = parseArgs({ options: {
  label: { type: "string", multiple: true }, rounds: { type: "string" }, out: { type: "string" }, registry: { type: "string" }, guard: { type: "boolean" },
} });
const rounds = Number(values.rounds ?? 9);
const out = values.out ?? "";
if (!out) throw new Error("--out が要る");
mkdirSync(out, { recursive: true });
const registry = values.registry ?? join(homedir(), ".specter", "agents.json");
const now = () => performance.now();

type Side = { label: string; dir: string; core: any; split: { at: number | null }; lists: number; sessions: Map<string, any>; root: any };
const sides: Side[] = [];
for (const spec of values.label ?? []) {
  const [label, d] = spec.split("=");
  const dir = resolve(d);
  const { createCore } = await import(join(dir, "src", "core.ts"));
  const { realWorld } = await import(join(dir, "src", "world.ts"));
  const stateDir = mkdtempSync(join(tmpdir(), `i7-ab-${label}-`));
  copyFileSync(registry, join(stateDir, "agents.json"));
  const sessions = new Map<string, any>();
  const root = { host: "claude", pid: process.pid, sessionId: randomUUID(), cwd: process.cwd(), name: `i7ab-${label}-${randomUUID().slice(0, 6)}`, status: "busy" };
  sessions.set(root.sessionId, root);
  const side: Side = { label, dir, core: null, split: { at: null }, lists: 0, sessions, root };
  const w = realWorld({ ...process.env, SPECTER_AGENTS_STATE_DIR: stateDir });
  const realTerminals = w.terminals;
  let n = 0;
  Object.assign(w, {
    inSpecter: true,
    findOwn: () => root,
    terminals: () => { side.lists++; return realTerminals(); },
    findPane: () => ({ term: { id: `I7ROOT-${label}`, tty: `/dev/i7root-${label}`, title: "root" }, tty: `/dev/i7root-${label}` }),
    permissionMode: () => "plan",
    sessions: () => new Map(sessions),
    split: (p: { command: string; cwd: string }) => {
      side.split.at = now();
      const sid = /--session-id (\S+)/.exec(p.command)?.[1];
      if (!sid) throw new Error("子のコマンドに --session-id が無い");
      n++;
      sessions.set(sid, { host: "claude", pid: 900000 + n, sessionId: sid, cwd: p.cwd, name: `c${n}`, status: "idle" });
      return { id: `I7FAKE-${label}-${n}`, tty: `/dev/i7fake${n}`, equalized: true, narrowed: false };
    },
    equalize: () => { throw new Error("equalize は呼ばない"); },
    closeTerminal: () => { throw new Error("closeTerminal は呼ばない"); },
    focus: () => { throw new Error("focus は呼ばない"); },
    kill: () => {},
  });
  side.core = createCore(w);
  side.core.resolveSelf();
  sides.push(side);
}
if (sides.length < 2) throw new Error("--label を2つ以上");

type Row = { side: string; round: number; preSplit: number; total: number; lists: number; started: boolean };
const rows: Row[] = [];
for (let round = 0; round <= rounds; round++) {
  const order = sides.map((_, i) => sides[(i + round) % sides.length]);
  for (const s of order) {
    s.lists = 0; s.split.at = null;
    const t0 = now();
    const self = s.core.resolveSelf();
    const r = s.core.spawnChild(self, { title: "bench", task: "計測用。何もしない。" });
    const t1 = now();
    if (s.split.at === null) throw new Error("split が呼ばれていない");
    s.core.store.update((reg: any) => { reg.agents[r.rec.sessionId].closedAt = new Date().toISOString(); });
    s.sessions.delete(r.rec.sessionId);
    if (round > 0) rows.push({ side: s.label, round, preSplit: s.split.at - t0, total: t1 - t0, lists: s.lists, started: r.started });
  }
}

let guard: { plain: number[]; guarded: number[] } | null = null;
if (values.guard) {
  const { osa } = await import(join(sides[0].dir, "src", "world.ts"));
  guard = { plain: [], guarded: [] };
  for (let i = 0; i <= rounds; i++) {
    const a = now(); osa("return 1"); const b = now();
    osa('if not (application id "jp.fybe.specter" is running) then return "NOT_RUNNING"\nreturn 1'); const c = now();
    if (i > 0) { guard.plain.push(b - a); guard.guarded.push(c - b); }
  }
}

const stat = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); return { median: a[a.length >> 1], min: a[0], max: a.at(-1)!, n: a.length }; };
const fmt = (s: ReturnType<typeof stat>) => `median ${s.median.toFixed(1)} ms range ${s.min.toFixed(1)}-${s.max.toFixed(1)} n=${s.n}`;
const summary: Record<string, unknown> = {};
for (const s of sides) {
  const rs = rows.filter((r) => r.side === s.label);
  summary[s.label] = { dir: s.dir, preSplit: stat(rs.map((r) => r.preSplit)), total: stat(rs.map((r) => r.total)), lists: [...new Set(rs.map((r) => r.lists))], notStarted: rs.filter((r) => !r.started).length };
  console.log(`[${s.label}] pre-split ${fmt(stat(rs.map((r) => r.preSplit)))} | return ${fmt(stat(rs.map((r) => r.total)))} | terminals calls ${JSON.stringify([...new Set(rs.map((r) => r.lists))])} | not started ${rs.filter((r) => !r.started).length}`);
}
if (guard) {
  summary.guard = { plain: stat(guard.plain), guarded: stat(guard.guarded) };
  console.log(`[guard] osascript "return 1" ${fmt(stat(guard.plain))} | with running check ${fmt(stat(guard.guarded))}`);
}
writeFileSync(join(out, "spawn-ab.json"), JSON.stringify({ registry, rounds, summary, rows }, null, 2));
writeFileSync(join(out, "spawn-ab.tsv"), ["side\tround\tpreSplit\ttotal\tlists\tstarted", ...rows.map((r) => `${r.side}\t${r.round}\t${r.preSplit.toFixed(1)}\t${r.total.toFixed(1)}\t${r.lists}\t${r.started}`)].join("\n") + "\n");
