// テスト用の偽の World。Specter のペイン、Claude のセッション、プロセス、時計を記憶の中で動かす。
// 本物の Specter・osascript・ps は呼ばない。レジストリだけは一時ディレクトリの本物のファイルに書く。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionInfo } from "../host.ts";
import { DEFAULT_MAX_DEPTH, type Term, type World } from "../core.ts";

export type FakeOptions = {
  maxDepth?: number;
  maxChildren?: number;
  startDelayMs?: number; // 子のセッションが見えるまでの時間（Infinity なら起動しない）
  ignoreSigterm?: boolean; // SIGTERM で終わらないプロセス
  closeDelayMs?: number; // close の後、ペインが一覧から消えるまでの時間
};

export type Call = { op: "split" | "equalize" | "close" | "focus"; id: string; at: number; terms: string[] };

// タブの分割木（Specter の SplitTree と同じ二分木）。h は左右、v は上下に並べる。比率は持たない。
export type Tree = { leaf: string } | { dir: "h" | "v"; a: Tree; b: Tree };
const leaves = (t: Tree): string[] => "leaf" in t ? [t.leaf] : [...leaves(t.a), ...leaves(t.b)];
// 根から id の葉までの道（"a" か "b" の列）。無ければ null
const pathTo = (t: Tree, id: string): string[] | null => {
  if ("leaf" in t) return t.leaf === id ? [] : null;
  const a = pathTo(t.a, id);
  if (a) return ["a", ...a];
  const b = pathTo(t.b, id);
  return b ? ["b", ...b] : null;
};
const replaceAt = (t: Tree, path: string[], f: (n: Tree) => Tree): Tree => {
  if (!path.length) return f(t);
  if ("leaf" in t) throw new Error("bad path");
  return path[0] === "a" ? { ...t, a: replaceAt(t.a, path.slice(1), f) } : { ...t, b: replaceAt(t.b, path.slice(1), f) };
};
// 葉を消す。兄弟が親の位置に入る（SplitTree.removing と同じ）
const removeLeaf = (t: Tree, id: string): Tree | null => {
  if ("leaf" in t) return t.leaf === id ? null : t;
  const a = removeLeaf(t.a, id), b = removeLeaf(t.b, id);
  if (!a) return b;
  if (!b) return a;
  return { ...t, a, b };
};
// 同じ向きの入れ子を平らにして文字列にする（h(h(a,b),c) と h(a,h(b,c)) は同じ見た目なので同じ文字列）
export function renderTree(t: Tree, name: (id: string) => string = (x) => x): string {
  if ("leaf" in t) return name(t.leaf);
  const run = (n: Tree): Tree[] => (!("leaf" in n) && n.dir === t.dir) ? [...run(n.a), ...run(n.b)] : [n];
  return `${t.dir}(${run(t).map((n) => renderTree(n, name)).join(",")})`;
}

// 作った一時ディレクトリは、テストのプロセスが終わるときにまとめて消す
const made: string[] = [];
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

export function fakeWorld(opts: FakeOptions = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), "sa-fake-"));
  made.push(stateDir);
  let now = Date.parse("2026-12-05T00:00:00.000Z");
  let nextPid = 1000, nextTerm = 1, nextUuid = 1;
  const terms: Term[] = [];
  const sessions = new Map<string, SessionInfo>(); // 生きているセッション
  const pending: { at: number; f: () => void }[] = []; // 時刻つきの出来事
  const alive = new Set<number>();
  const calls: Call[] = [];
  const trees: Tree[] = []; // タブごとの分割木。人が開いたペイン（openRoot）ごとに1つ
  const treeIndexOf = (id: string) => trees.findIndex((t) => pathTo(t, id) !== null);
  // anchor と span のうち同じ木にあるペインを全部含む最小の部分木を、direction の側で割る
  const splitTree = (anchor: string, span: string[], direction: "down" | "right", id: string) => {
    const i = treeIndexOf(anchor);
    if (i < 0) return;
    const paths = [anchor, ...span].map((x) => pathTo(trees[i], x)).filter((x): x is string[] => x !== null);
    const common: string[] = [];
    for (let k = 0; paths.every((p) => k < p.length && p[k] === paths[0][k]); k++) common.push(paths[0][k]);
    trees[i] = replaceAt(trees[i], common, (n) => ({ dir: direction === "down" ? "v" : "h", a: n, b: { leaf: id } }));
  };
  let own: SessionInfo | null = null;

  const tick = () => {
    pending.sort((a, b) => a.at - b.at);
    while (pending.length && pending[0].at <= now) pending.shift()!.f();
  };
  const at = (delay: number, f: () => void) => { if (Number.isFinite(delay)) pending.push({ at: now + delay, f }); };
  const termIds = () => terms.map((t) => t.id);

  const addPane = (title = "zsh"): Term => {
    const t = { id: `T${nextTerm}`, tty: `/dev/ttys${String(nextTerm).padStart(3, "0")}`, title };
    nextTerm++;
    terms.push(t);
    return t;
  };
  const removePane = (id: string) => {
    const i = terms.findIndex((t) => t.id === id);
    if (i >= 0) terms.splice(i, 1);
    const k = treeIndexOf(id);
    if (k >= 0) { const t = removeLeaf(trees[k], id); if (t) trees[k] = t; else trees.splice(k, 1); }
  };
  const startSession = (sessionId: string, name: string, cwd: string, tty: string): SessionInfo => {
    const pid = nextPid++;
    alive.add(pid);
    const s: SessionInfo = { host: "claude", pid, sessionId, cwd, name, status: "busy" };
    sessions.set(sessionId, s);
    paneOfPid.set(pid, tty);
    return s;
  };
  const paneOfPid = new Map<number, string>();
  const launched = new Map<string, string>(); // split で起こしたコマンドの sessionId → ペインの tty。セッションの開始より先に見える

  const world: World = {
    stateDir,
    maxDepth: opts.maxDepth ?? DEFAULT_MAX_DEPTH,
    maxChildren: opts.maxChildren ?? 4,
    inSpecter: true,
    findOwn: () => (own && sessions.get(own.sessionId)) ?? own,
    sessions: () => { tick(); return new Map([...sessions].filter(([, s]) => alive.has(s.pid))); },
    terminals: () => { tick(); return terms.map((t) => ({ ...t })); },
    findPane: (s, ts) => {
      const tty = paneOfPid.get(s.pid);
      const term = ts.find((t) => t.tty === tty);
      if (!term || !tty) throw new Error(`pane not found for pid ${s.pid}`);
      return { term, tty };
    },
    permissionMode: () => "bypassPermissions",
    split: (p) => {
      tick();
      if (!terms.some((t) => t.id === p.anchor)) throw new Error(`AppleScript が失敗した: no terminal ${p.anchor}`);
      const t = addPane();
      splitTree(p.anchor, (p as { span?: string[] }).span ?? [], p.direction, t.id);
      calls.push({ op: "split", id: t.id, at: now, terms: termIds() });
      calls.push({ op: "equalize", id: t.id, at: now, terms: termIds() });
      // コマンドの中の --session-id と --name から子のセッションを起動する
      const sid = /--session-id (\S+)/.exec(p.command)?.[1] ?? "";
      const name = /--name (\S+)/.exec(p.command)?.[1] ?? "";
      if (sid) launched.set(sid, t.tty);
      at(opts.startDelayMs ?? 300, () => { if (terms.some((x) => x.id === t.id)) startSession(sid, name, p.cwd, t.tty); });
      return { id: t.id, tty: t.tty, equalized: true };
    },
    launchedTty: (sid) => { tick(); const tty = launched.get(sid); return tty && terms.some((t) => t.tty === tty) ? tty : null; },
    equalize: (id) => { tick(); calls.push({ op: "equalize", id, at: now, terms: termIds() }); return terms.some((t) => t.id === id); },
    closeTerminal: (id) => {
      calls.push({ op: "close", id, at: now, terms: termIds() });
      // ペインが閉じると中のプロセスも終わる
      at(opts.closeDelayMs ?? 0, () => {
        removePane(id);
        const tty = `/dev/ttys${id.slice(1).padStart(3, "0")}`;
        for (const [pid, t] of paneOfPid) if (t === tty) alive.delete(pid);
      });
      tick();
    },
    focus: (id) => { calls.push({ op: "focus", id, at: now, terms: termIds() }); },
    childCommand: (p) => `claude --name ${p.name} --session-id ${p.sessionId} --permission-mode ${p.mode}${p.modelArg} --append-system-prompt "$(cat ${p.sysFile})" "$(cat ${p.promptFile})"`,
    transcript: () => ({ path: null, lines: [], turns: 0 }),
    nodeName: () => "testnode",
    pidAlive: (pid) => { tick(); return alive.has(pid); },
    ttyOf: (pid) => paneOfPid.get(pid) ?? null,
    kill: (pid) => { if (!opts.ignoreSigterm) at(100, () => alive.delete(pid)); },
    now: () => now,
    sleep: (ms) => { now += ms; tick(); },
    uuid: () => { const n = (nextUuid++).toString(16).padStart(8, "0"); return `${n}-0000-4000-8000-000000000000`; },
  };

  return {
    world, stateDir, calls, terms, sessions, alive,
    // 人がペインを開き、そこで claude を起動する（ツリーの根になる）
    openRoot(name: string, sessionId = world.uuid()): SessionInfo {
      const t = addPane(name);
      trees.push({ leaf: t.id });
      return startSession(sessionId, name, stateDir, t.tty);
    },
    // tty のペインで fork したセッション。Claude Code のデーモンの裏の pty で動き、ペインはそのペインに解決する
    openFork(tty: string, name = "fork"): SessionInfo {
      return startSession(world.uuid(), name, stateDir, tty);
    },
    // MCP を起動したのはこのセッション
    actAs(s: SessionInfo) { own = s; },
    // そのセッションの MCP から見た World（エージェントごとに MCP のプロセスは別）
    worldAs(s: SessionInfo): World { return { ...world, findOwn: () => sessions.get(s.sessionId) ?? s }; },
    // 終わった claude を同じペインで同じセッション ID のまま起動し直す（claude -r）
    resume(sessionId: string): boolean {
      const s = sessions.get(sessionId);
      if (!s || alive.has(s.pid)) return false;
      const tty = paneOfPid.get(s.pid);
      if (!tty || !terms.some((t) => t.tty === tty)) return false;
      startSession(sessionId, s.name ?? "", s.cwd, tty);
      return true;
    },
    // 子の claude が自分で終わる（ペインはシェルに戻る）
    exitSession(sessionId: string) { const s = sessions.get(sessionId); if (s) alive.delete(s.pid); },
    // 人がペインを閉じる
    closePaneByHand(terminalId: string) {
      const t = terms.find((x) => x.id === terminalId);
      removePane(terminalId);
      for (const [pid, tty] of paneOfPid) if (tty === t?.tty) alive.delete(pid);
    },
    // 本物のペイン（test/layout-live.ts）で、そのペインの tty に子のセッションを起こす
    startSessionAt: (sessionId: string, name: string, cwd: string, tty: string) => startSession(sessionId, name, cwd, tty),
    rename(sessionId: string, name: string) { const s = sessions.get(sessionId); if (s) s.name = name; },
    advance(ms: number) { now += ms; tick(); },
    paneOf: (pid: number) => paneOfPid.get(pid),
    setPaneOf: (pid: number, tty: string) => paneOfPid.set(pid, tty),
    now: () => now,
    // terminalId を含むタブの分割木（無ければ null）
    treeOf: (terminalId: string): Tree | null => trees[treeIndexOf(terminalId)] ?? null,
    leavesOf: (t: Tree) => leaves(t),
  };
}
