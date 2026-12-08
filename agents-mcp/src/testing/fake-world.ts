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
  const removePane = (id: string) => { const i = terms.findIndex((t) => t.id === id); if (i >= 0) terms.splice(i, 1); };
  const startSession = (sessionId: string, name: string, cwd: string, tty: string): SessionInfo => {
    const pid = nextPid++;
    alive.add(pid);
    const s: SessionInfo = { host: "claude", pid, sessionId, cwd, name, status: "busy" };
    sessions.set(sessionId, s);
    paneOfPid.set(pid, tty);
    return s;
  };
  const paneOfPid = new Map<number, string>();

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
      calls.push({ op: "split", id: t.id, at: now, terms: termIds() });
      calls.push({ op: "equalize", id: t.id, at: now, terms: termIds() });
      // コマンドの中の --session-id と --name から子のセッションを起動する
      const sid = /--session-id (\S+)/.exec(p.command)?.[1] ?? "";
      const name = /--name (\S+)/.exec(p.command)?.[1] ?? "";
      at(opts.startDelayMs ?? 300, () => { if (terms.some((x) => x.id === t.id)) startSession(sid, name, p.cwd, t.tty); });
      return { id: t.id, tty: t.tty, equalized: true };
    },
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
    rename(sessionId: string, name: string) { const s = sessions.get(sessionId); if (s) s.name = name; },
    advance(ms: number) { now += ms; tick(); },
    paneOf: (pid: number) => paneOfPid.get(pid),
    setPaneOf: (pid: number, tty: string) => paneOfPid.set(pid, tty),
    now: () => now,
  };
}
