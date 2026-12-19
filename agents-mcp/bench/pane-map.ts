#!/usr/bin/env bun
// 生きている Claude Code のセッションごとに、pid・開始時刻・tty・前面のプロセスグループから Specter のペインを引けるかを測る（#9 の調査）。
// Specter には「id・tty・pid of every terminal」を読む Apple event を1回だけ送る。書き込み、分割、フォーカスはしない。
//
//   bun run bench/pane-map.ts --out <dir> [--bundle jp.fybe.specter]
//
// <dir>/pane-map.json と pane-map.tsv に、セッションごとの対応と、ペインごとのセッションの数を書く。
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { findPane, NotInSpecter, realProc } from "../src/pane.ts";
import { osa } from "../src/world.ts";
import { spawnSync } from "node:child_process";
import { pidAlive } from "../src/proc.ts";

const { values } = parseArgs({ options: { out: { type: "string" }, bundle: { type: "string" } } });
const out = values.out ?? "";
const bundle = values.bundle ?? "jp.fybe.specter";
if (!out) throw new Error("--out が要る");
mkdirSync(out, { recursive: true });

type SessionFile = { pid: number; sessionId: string; name?: string; kind?: string; entrypoint?: string; status?: string; procStart?: string; startedAt?: number; cwd?: string };

const sessionsDir = join(homedir(), ".claude", "sessions");
const sessions: SessionFile[] = readdirSync(sessionsDir)
  .filter((f) => /^\d+\.json$/.test(f))
  .flatMap((f) => { try { return [JSON.parse(readFileSync(join(sessionsDir, f), "utf8")) as SessionFile]; } catch { return []; } });

const US = "\u001f", RS = "\u001e";
const script = `set US to character id 31
set RS to character id 30
if not (application id "${bundle}" is running) then return "NOT_RUNNING"
tell application id "${bundle}"
  set ids to id of every terminal
  set ttys to tty of every terminal
  set pids to pid of every terminal
  set ids2 to id of every terminal
end tell
set AppleScript's text item delimiters to US
return (ids as text) & RS & (ttys as text) & RS & (pids as text) & RS & (ids2 as text)`;
const t0 = performance.now();
const raw = osa(script);
const osaMs = Math.round(performance.now() - t0);
if (raw === "NOT_RUNNING") throw new NotInSpecter(`${bundle} が起動していない`);
const [idsS, ttysS, pidsS, ids2S] = raw.split(RS);
if (idsS !== ids2S) throw new Error("一覧を取っている間にペインが入れ替わった。もう一度走らせる");
const ids = idsS.split(US), ttys = ttysS.split(US), fgPids = pidsS.split(US).map(Number);
const terms = ids.map((id, i) => ({ id, tty: ttys[i], fgPid: fgPids[i] }));

// セッションファイルの procStart は UTC の lstart の書式で書かれている（2026-12-19 に 26151.json で確かめた）
function ps(pid: number, fields: string): string {
  const r = spawnSync("/bin/ps", ["-o", `${fields}=`, "-p", String(pid)], { encoding: "utf8", env: { ...process.env, TZ: "UTC" } });
  return (r.stdout ?? "").trim();
}

const registryFile = join(process.env.SPECTER_AGENTS_STATE_DIR ?? join(homedir(), ".specter"), "agents.json");
const registry = existsSync(registryFile) ? JSON.parse(readFileSync(registryFile, "utf8")).agents as Record<string, { name: string; terminalId: string; tty: string; closedAt?: string; parent: string | null }> : {};

const rows = sessions.map((s) => {
  const alive = pidAlive(s.pid);
  const lstart = alive ? ps(s.pid, "lstart") : "";
  const sameProcess = alive && lstart.replace(/\s+/g, " ") === (s.procStart ?? "").replace(/\s+/g, " ");
  const tty = alive ? ps(s.pid, "tty") : "";
  const pgid = alive ? Number(ps(s.pid, "pgid")) : 0;
  const tpgid = alive ? Number(ps(s.pid, "tpgid")) : 0;
  let paneId = "", paneTty = "", via = "", hops = -1;
  if (alive) {
    try {
      const chain = realProc.ancestorPids(s.pid);
      const r = findPane("claude", s.pid, terms, realProc);
      paneId = r.term.id; paneTty = r.tty; via = r.pid === s.pid ? "own-tty" : `ancestor ${r.pid} (${ps(r.pid, "comm").split("/").pop()})`;
      hops = chain.indexOf(r.pid);
    } catch (e) { via = e instanceof NotInSpecter ? "not-in-specter" : `error: ${(e as Error).message.slice(0, 80)}`; }
  }
  const term = terms.find((t) => t.id === paneId);
  const rec = registry[s.sessionId];
  return {
    pid: s.pid, sessionId: s.sessionId.slice(0, 8), name: s.name ?? "", kind: s.kind ?? "", entrypoint: s.entrypoint ?? "", status: s.status ?? "",
    alive, sameProcess, tty, pgid, tpgid, isForeground: alive && pgid === tpgid,
    paneId: paneId.slice(0, 8), paneTty, via, hops,
    paneFgPid: term?.fgPid ?? 0, paneFgIsClaude: term ? term.fgPid === s.pid || term.fgPid === pgid : false,
    registry: rec ? { name: rec.name, terminalId: rec.terminalId.slice(0, 8), matches: rec.terminalId === paneId, closed: !!rec.closedAt } : null,
  };
});

const perPane = new Map<string, number>();
for (const r of rows) if (r.paneId) perPane.set(r.paneId, (perPane.get(r.paneId) ?? 0) + 1);
const shared = [...perPane].filter(([, n]) => n > 1).map(([id, n]) => ({ paneId: id, sessions: n, who: rows.filter((r) => r.paneId === id).map((r) => `${r.name || r.sessionId}(${r.kind},${r.via})`) }));

const summary = {
  at: new Date().toISOString(), bundle, osaMs, terminals: terms.length, sessionFiles: sessions.length,
  alive: rows.filter((r) => r.alive).length,
  sameProcess: rows.filter((r) => r.sameProcess).length,
  mapped: rows.filter((r) => r.paneId).length,
  mappedOwnTty: rows.filter((r) => r.via === "own-tty").length,
  mappedViaAncestor: rows.filter((r) => r.via.startsWith("ancestor")).length,
  notInSpecter: rows.filter((r) => r.via === "not-in-specter").length,
  paneFgIsClaude: rows.filter((r) => r.paneFgIsClaude).length,
  registryKnown: rows.filter((r) => r.registry).length,
  registryMatches: rows.filter((r) => r.registry?.matches).length,
  panesWithMoreThanOneSession: shared,
};
writeFileSync(join(out, "pane-map.json"), JSON.stringify({ summary, rows }, null, 2));
const cols = ["pid", "sessionId", "name", "kind", "entrypoint", "status", "alive", "sameProcess", "tty", "pgid", "tpgid", "isForeground", "paneId", "paneTty", "via", "hops", "paneFgPid", "paneFgIsClaude"] as const;
writeFileSync(join(out, "pane-map.tsv"), [cols.join("\t") + "\tregistry", ...rows.map((r) => cols.map((c) => String(r[c])).join("\t") + "\t" + (r.registry ? `${r.registry.name}/${r.registry.terminalId}/${r.registry.matches ? "match" : "MISMATCH"}${r.registry.closed ? "/closed" : ""}` : "-"))].join("\n") + "\n");
console.log(JSON.stringify(summary, null, 2));
