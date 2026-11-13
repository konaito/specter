// Grok のセッション。プロセスの環境変数にはセッション ID が無いので、開いているファイルから探す。
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isPermissionMode, type PermissionMode, type SessionInfo } from "./host.ts";
import { ancestorPids, psArgs, psComm } from "./proc.ts";

export function parseGrokSessionFromLsof(text: string): { sessionId: string; sessionDir: string } | null {
  const re = /(\/\S*\/\.grok\/sessions\/[^/\s]+)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(\S+)/gi;
  const hits = [...text.matchAll(re)];
  if (hits.length === 0) return null;
  const preferred = hits.find((m) => m[3].startsWith("events.jsonl")) ?? hits[0];
  return { sessionDir: `${preferred[1]}/${preferred[2]}`, sessionId: preferred[2] };
}

export function grokAgentName(sessionId: string): string {
  return `grok-${sessionId.slice(0, 8)}`;
}

// 引数にモードが無ければ bypassPermissions。Grok は子の承認ダイアログに答えられない。
export function grokPermissionMode(args: string): PermissionMode {
  const m = args.match(/--permission-mode[ =](\S+)/);
  if (m && isPermissionMode(m[1])) return m[1];
  return "bypassPermissions";
}

function lsofText(pid: number): string {
  const r = spawnSync("/usr/sbin/lsof", ["-p", String(pid)], { encoding: "utf8", timeout: 20000 });
  return r.stdout ?? "";
}

function summaryOf(sessionDir: string): { id: string; cwd: string } | null {
  try {
    const s = JSON.parse(readFileSync(join(sessionDir, "summary.json"), "utf8")) as { info?: { id?: string; cwd?: string } };
    const cwd = s.info?.cwd;
    const id = s.info?.id;
    if (!cwd || !id) return null;
    return { id, cwd };
  } catch { return null; }
}

function sessionByPid(pid: number): SessionInfo | null {
  if (psComm(pid) !== "grok") return null;
  const found = parseGrokSessionFromLsof(lsofText(pid));
  if (!found) return null;
  const summary = summaryOf(found.sessionDir);
  if (!summary) return null;
  return {
    host: "grok",
    pid,
    sessionId: summary.id,
    cwd: summary.cwd,
    name: grokAgentName(summary.id),
    status: "idle",
  };
}

// 祖先に claude が無いとき、いちばん近い grok を自分とする。
export function findOwnGrok(startPid: number): SessionInfo | null {
  for (const pid of ancestorPids(startPid)) {
    const s = sessionByPid(pid);
    if (s) return s;
  }
  return null;
}

export function grokPermissionModeOf(pid: number): PermissionMode {
  return grokPermissionMode(psArgs(pid));
}
