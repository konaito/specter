// Claude Code のセッション。~/.claude/sessions/<pid>.json は公開された仕様ではない。
import { existsSync, readdirSync, readFileSync, openSync, readSync, fstatSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isPermissionMode, type PermissionMode, type SessionInfo, type TranscriptSummary } from "./host.ts";
import { ancestorPids, pidAlive, psArgs } from "./proc.ts";

const HOME = homedir();
const SESSIONS_DIR = join(HOME, ".claude", "sessions");
// cam のプロファイルは sessions と projects を ~/.claude へのリンクで共有するので、探す場所は ~/.claude だけでよい。
const PROJECTS_DIR = join(HOME, ".claude", "projects");
const CAM_BIN = join(HOME, ".cam", "bin", "cam");

// 子に引き継ぐと、子が「親の中の子セッション」とみなされて一覧に出ず会話記録も残らない変数。
const SCRUB_ENV = [
  "CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ID", "CLAUDE_PID", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_EXECPATH", "CODEX_COMPANION_SESSION_ID", "CLAUDE_EFFORT",
  // 親のアカウントを引き継がないように消す。cam auto が選んだコマンドが自分で付け直す。
  "CLAUDE_CONFIG_DIR",
];

type ClaudeSessionFile = {
  pid: number; sessionId: string; cwd: string; name?: string; status?: string;
  updatedAt?: number; statusUpdatedAt?: number; startedAt?: number;
};

function fromFile(s: ClaudeSessionFile): SessionInfo {
  return { host: "claude", ...s };
}

export function readClaudeSessions(): Map<string, SessionInfo> {
  const map = new Map<string, SessionInfo>();
  if (!existsSync(SESSIONS_DIR)) return map;
  for (const f of readdirSync(SESSIONS_DIR)) {
    if (!/^\d+\.json$/.test(f)) continue;
    try {
      const s = JSON.parse(readFileSync(join(SESSIONS_DIR, f), "utf8")) as ClaudeSessionFile;
      if (s.sessionId && pidAlive(s.pid)) map.set(s.sessionId, fromFile(s));
    } catch {}
  }
  return map;
}

export function claudeSessionByPid(pid: number): SessionInfo | null {
  const p = join(SESSIONS_DIR, `${pid}.json`);
  if (!existsSync(p)) return null;
  try {
    const s = JSON.parse(readFileSync(p, "utf8")) as ClaudeSessionFile;
    if (!s.sessionId) return null;
    return fromFile(s);
  } catch { return null; }
}

// MCP の祖先から、claude のセッションファイルがあるプロセスを探す。
export function findOwnClaude(startPid: number): SessionInfo | null {
  for (const pid of ancestorPids(startPid)) {
    const s = claudeSessionByPid(pid);
    if (s) return s;
  }
  return null;
}

export function claudePermissionMode(pid: number): PermissionMode {
  const args = psArgs(pid);
  if (/--dangerously-skip-permissions\b/.test(args)) return "bypassPermissions";
  const m = args.match(/--permission-mode[ =](\S+)/);
  if (m && isPermissionMode(m[1])) return m[1];
  try {
    const st = JSON.parse(readFileSync(join(HOME, ".claude", "settings.json"), "utf8"));
    const d = st?.permissions?.defaultMode;
    if (typeof d === "string" && isPermissionMode(d)) return d;
  } catch {}
  return "default";
}

export function claudeTranscriptPath(sessionId: string): string | null {
  if (!existsSync(PROJECTS_DIR)) return null;
  for (const d of readdirSync(PROJECTS_DIR)) {
    const p = join(PROJECTS_DIR, d, `${sessionId}.jsonl`);
    if (existsSync(p)) return p;
  }
  return null;
}

function readTail(path: string, bytes = 768 * 1024): string[] {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n").filter(Boolean);
    if (start > 0) lines.shift();
    return lines;
  } finally { closeSync(fd); }
}

export function summarizeClaudeTranscript(sessionId: string, tail: number): TranscriptSummary {
  const path = claudeTranscriptPath(sessionId);
  if (!path) return { path: null, lines: [], turns: 0 };
  const items: string[] = [];
  let lastAt: string | undefined;
  let turns = 0;
  for (const raw of readTail(path)) {
    let e: any;
    try { e = JSON.parse(raw); } catch { continue; }
    if (e.timestamp) lastAt = e.timestamp;
    if (e.type === "system" && e.subtype === "turn_duration") turns++;
    const content = e.message?.content;
    if (e.type === "assistant" && Array.isArray(content)) {
      for (const c of content) {
        if (c.type === "text" && c.text?.trim()) items.push(`[発言] ${c.text.trim().slice(0, 400)}`);
        if (c.type === "tool_use") {
          const inp = JSON.stringify(c.input ?? {});
          items.push(`[ツール] ${c.name} ${inp.slice(0, 160)}`);
        }
      }
    } else if (e.type === "user" && !e.isMeta) {
      if (typeof content === "string" && content.trim()) items.push(`[受信] ${content.trim().slice(0, 300)}`);
      else if (Array.isArray(content)) {
        for (const c of content) {
          if (c.type === "text" && c.text?.trim()) items.push(`[受信] ${c.text.trim().slice(0, 300)}`);
          if (c.type === "tool_result" && c.is_error) items.push(`[ツール失敗] ${JSON.stringify(c.content).slice(0, 200)}`);
        }
      }
    }
  }
  return { path, lines: items.slice(-tail), lastAt, turns };
}

// 子のペインで実行するコマンド。cam があれば 5時間枠の使用率がいちばん低いアカウントで起動する。
export function claudeChildCommand(p: {
  sessionId: string;
  parentSessionId: string;
  name: string;
  mode: string;
  modelArg: string;
  sysFile: string;
  promptFile: string;
}): string {
  const unset = SCRUB_ENV.map((v) => `-u ${v}`).join(" ");
  const launcher = existsSync(CAM_BIN) ? `${CAM_BIN} auto` : "claude";
  return `exec env ${unset} SPECTER_AGENT_SESSION=${p.sessionId} SPECTER_AGENT_PARENT=${p.parentSessionId} `
    + `${launcher} --name ${p.name} --session-id ${p.sessionId} --permission-mode ${p.mode}${p.modelArg} `
    + `--append-system-prompt "$(cat ${p.sysFile})" "$(cat ${p.promptFile})"`;
}
