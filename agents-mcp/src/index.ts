#!/usr/bin/env bun
// specter-agents: Specter の分割ペインに子の Claude Code を起動し、親子ツリーを扱う MCP サーバー。
//
// 仕組み
// - 自分の特定: MCP プロセスの祖先から claude のプロセスを探し、~/.claude/sessions/<pid>.json
//   （名前・セッションID・状態）と、そのプロセスの tty を得る。tty から Specter のターミナルを引く。
// - 分割: Specter の AppleScript（split ... direction down/right with configuration）。
// - ツリー: ~/.specter/agents.json に親子関係を記録する（Specter は分割の木構造を外に出さないため）。
// - 会話: Claude Code の SendMessage を使う。子は --name で決まった名前で起動するので宛先が固定になる。
// - 様子見: 子のセッション状態（busy/idle）と会話記録（~/.claude/projects/*/<id>.jsonl）を読む。

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, rmdirSync,
  openSync, readSync, fstatSync, closeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const BUNDLE_ID = "jp.fybe.specter";
const HOME = homedir();
const STATE_DIR = process.env.SPECTER_AGENTS_STATE_DIR ?? join(HOME, ".specter");
const REGISTRY = join(STATE_DIR, "agents.json");
const LOCK_DIR = join(STATE_DIR, "agents.lock");
const RUN_DIR = join(STATE_DIR, "run");
const SESSIONS_DIR = join(HOME, ".claude", "sessions");
// cam のプロファイルは sessions と projects を ~/.claude へのリンクで共有するので、探す場所は ~/.claude だけでよい。
const CAM_BIN = join(HOME, ".cam", "bin", "cam");
const PROJECTS_DIR = join(HOME, ".claude", "projects");
const MAX_DEPTH = Number(process.env.SPECTER_AGENTS_MAX_DEPTH ?? 3);
const MAX_CHILDREN = Number(process.env.SPECTER_AGENTS_MAX_CHILDREN ?? 4);

// 子に引き継ぐと、子が「親の中の子セッション」とみなされて一覧に出ず会話記録も残らない変数。
const SCRUB_ENV = [
  "CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ID", "CLAUDE_PID", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_EXECPATH", "CODEX_COMPANION_SESSION_ID", "CLAUDE_EFFORT",
  // 親のアカウントを引き継がないように消す。cam auto が選んだコマンドが自分で付け直す。
  "CLAUDE_CONFIG_DIR",
];

const PERMISSION_MODES = ["default", "acceptEdits", "plan", "auto", "bypassPermissions"] as const;
type PermissionMode = (typeof PERMISSION_MODES)[number];

// ---------- 型 ----------

type AgentRecord = {
  sessionId: string;
  name: string; // 起動時の名前（SendMessage の宛先）
  parent: string | null; // 親の sessionId
  children: string[]; // 子の sessionId（作った順）
  depth: number;
  terminalId: string;
  tty: string;
  title: string;
  task: string;
  cwd: string;
  permissionMode: string;
  createdAt: string;
  closedAt?: string;
  selfStatus?: { state: string; note: string; at: string };
};
type Registry = { version: 1; agents: Record<string, AgentRecord> };

type SessionInfo = {
  pid: number; sessionId: string; cwd: string; name?: string; status?: string;
  updatedAt?: number; statusUpdatedAt?: number; startedAt?: number;
};

// ---------- 小道具 ----------

function sh(cmd: string, args: string[], input?: string, timeoutMs = 20000): { ok: boolean; out: string; err: string; timedOut: boolean } {
  const r = spawnSync(cmd, args, { input, encoding: "utf8", timeout: timeoutMs });
  const timedOut = r.status === null && (r.signal === "SIGTERM" || (r.error as any)?.code === "ETIMEDOUT");
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim(), timedOut };
}

function asStr(s: string): string {
  return '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

function osa(script: string): string {
  const r = sh("/usr/bin/osascript", ["-"], script, 15000);
  if (r.timedOut) {
    throw new Error(
      "Specter が15秒以内に AppleScript に応答しなかった。Specter の中から Specter を操作するには、"
      + "macOS の「オートメーション」で Specter に Specter の制御を許可する必要がある。"
      + "画面に「“Specter”が“Specter”を制御しようとしています」の確認が出ていたら「許可」を押してもらう。"
      + "出ていなければ、システム設定 > プライバシーとセキュリティ > オートメーション を人に確かめてもらう。",
    );
  }
  if (!r.ok) throw new Error(`AppleScript が失敗した: ${r.err || r.out || "（出力なし）"}`);
  return r.out;
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function ago(ms?: number): string {
  if (!ms) return "?";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}秒前`;
  if (s < 3600) return `${Math.round(s / 60)}分前`;
  return `${(s / 3600).toFixed(1)}時間前`;
}

function sleepMs(ms: number) { Bun.sleepSync(ms); }

// ---------- レジストリ（排他つき） ----------

function loadRegistry(): Registry {
  if (!existsSync(REGISTRY)) return { version: 1, agents: {} };
  try { return JSON.parse(readFileSync(REGISTRY, "utf8")); }
  catch { throw new Error(`${REGISTRY} が読めない。壊れていないか確かめて`); }
}

function withRegistry<T>(fn: (reg: Registry) => T): T {
  mkdirSync(STATE_DIR, { recursive: true });
  const deadline = Date.now() + 10000;
  for (;;) {
    try { mkdirSync(LOCK_DIR); break; }
    catch {
      if (Date.now() > deadline) throw new Error(`${LOCK_DIR} のロックが取れない（残っていれば消して）`);
      sleepMs(50);
    }
  }
  try {
    const reg = loadRegistry();
    const result = fn(reg);
    const tmp = `${REGISTRY}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(reg, null, 2));
    renameSync(tmp, REGISTRY);
    return result;
  } finally {
    try { rmdirSync(LOCK_DIR); } catch {}
  }
}

// ---------- Claude Code のセッション ----------

function readSessions(): Map<string, SessionInfo> {
  const map = new Map<string, SessionInfo>();
  if (!existsSync(SESSIONS_DIR)) return map;
  for (const f of readdirSync(SESSIONS_DIR)) {
    if (!/^\d+\.json$/.test(f)) continue;
    try {
      const s = JSON.parse(readFileSync(join(SESSIONS_DIR, f), "utf8")) as SessionInfo;
      if (s.sessionId && pidAlive(s.pid)) map.set(s.sessionId, s);
    } catch {}
  }
  return map;
}

function sessionByPid(pid: number): SessionInfo | null {
  const p = join(SESSIONS_DIR, `${pid}.json`);
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; }
}

/** この MCP を起動した claude のプロセスを祖先からたどって探す。 */
function findOwnClaude(): { pid: number; session: SessionInfo } | null {
  let pid = process.ppid;
  for (let i = 0; i < 8 && pid > 1; i++) {
    const s = sessionByPid(pid);
    if (s) return { pid, session: s };
    const r = sh("/bin/ps", ["-o", "ppid=", "-p", String(pid)]);
    const next = Number(r.out);
    if (!r.ok || !next) break;
    pid = next;
  }
  return null;
}

function ttyOf(pid: number): string | null {
  const r = sh("/bin/ps", ["-o", "tty=", "-p", String(pid)]);
  if (!r.ok || !r.out || r.out.startsWith("?")) return null;
  return r.out.startsWith("/dev/") ? r.out : `/dev/${r.out}`;
}

function permissionModeOf(pid: number): PermissionMode {
  const args = sh("/bin/ps", ["-o", "args=", "-p", String(pid)]).out;
  if (/--dangerously-skip-permissions\b/.test(args)) return "bypassPermissions";
  const m = args.match(/--permission-mode[ =](\S+)/);
  if (m && (PERMISSION_MODES as readonly string[]).includes(m[1])) return m[1] as PermissionMode;
  try {
    const st = JSON.parse(readFileSync(join(HOME, ".claude", "settings.json"), "utf8"));
    const d = st?.permissions?.defaultMode;
    if ((PERMISSION_MODES as readonly string[]).includes(d)) return d;
  } catch {}
  return "default";
}

function transcriptPath(sessionId: string): string | null {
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

// ---------- Specter ----------

function inSpecterEnv(): boolean {
  return (process.env.GHOSTTY_BIN_DIR ?? "").includes("Specter.app") || process.env.__CFBundleIdentifier === BUNDLE_ID;
}

function specterRunning(): boolean {
  // `tell application id` は起動していないアプリを立ち上げてしまうので、先に確かめる。
  return sh("/usr/bin/osascript", ["-e", `application id "${BUNDLE_ID}" is running`]).out === "true";
}

type Term = { id: string; tty: string; title: string };

function specterTerminals(): Term[] {
  // tell の中の tab は Specter の「タブ」クラスと解釈されるので、区切り文字は tell の外で作る
  const out = osa(`set TB to character id 9
set LF to character id 10
tell application id "${BUNDLE_ID}"
  set acc to ""
  repeat with t in every terminal
    set acc to acc & (id of t) & TB & (tty of t) & TB & (name of t) & LF
  end repeat
  return acc
end tell`);
  return out.split("\n").filter(Boolean).map((l) => {
    const [id, tty, ...rest] = l.split("\t");
    return { id, tty, title: rest.join("\t") };
  });
}

// ---------- 自分の特定 ----------

type Self = { rec: AgentRecord; session: SessionInfo; claudePid: number; terminals: Term[] };

class NotInSpecter extends Error {}

function resolveSelf(): Self {
  if (!inSpecterEnv()) throw new NotInSpecter("このセッションは Specter の中で動いていない。分割ペインの操作は Specter の中でだけ使える");
  if (!specterRunning()) throw new NotInSpecter("Specter が起動していない");
  const own = findOwnClaude();
  if (!own) throw new Error("この MCP を起動した claude のセッションが見つからない（~/.claude/sessions を確かめて）");
  const tty = ttyOf(own.pid);
  if (!tty) throw new Error(`claude（pid ${own.pid}）の tty が取れない`);
  const terminals = specterTerminals();
  const term = terminals.find((t) => t.tty === tty);
  if (!term) throw new NotInSpecter(`tty ${tty} は Specter のターミナルではない`);

  const rec = withRegistry((reg) => {
    let r = reg.agents[own.session.sessionId];
    if (!r) {
      // MCP から起動されていない＝人が開いたセッション。ツリーの根として登録する。
      r = {
        sessionId: own.session.sessionId, name: own.session.name ?? "root", parent: null, children: [],
        depth: 0, terminalId: term.id, tty, title: "（人が開いたセッション）", task: "",
        cwd: own.session.cwd, permissionMode: permissionModeOf(own.pid), createdAt: new Date().toISOString(),
      };
      reg.agents[r.sessionId] = r;
    }
    // 名前は /rename で変わりうるので、今の名前に合わせる
    if (own.session.name) r.name = own.session.name;
    r.terminalId = term.id;
    r.tty = tty;
    delete r.closedAt;
    return structuredClone(r);
  });
  return { rec, session: own.session, claudePid: own.pid, terminals };
}

// ---------- 生死と状態 ----------

type Liveness = "busy" | "idle" | "shell" | "starting" | "exited" | "closed";

function liveness(r: AgentRecord, sessions: Map<string, SessionInfo>, terms: Term[]): { state: Liveness; session?: SessionInfo } {
  const termAlive = terms.some((t) => t.id === r.terminalId);
  const s = sessions.get(r.sessionId);
  if (s) {
    const st = (s.status ?? "idle") as Liveness;
    return { state: ["busy", "idle", "shell"].includes(st) ? st : "idle", session: s };
  }
  if (!termAlive) return { state: "closed" };
  // ペインはあるがセッションが無い: 起動直後か、claude が終わってシェルに戻った
  if (r.closedAt === undefined && Date.now() - Date.parse(r.createdAt) < 30000) return { state: "starting" };
  return { state: "exited" };
}

function isLive(st: Liveness) { return st !== "closed" && st !== "exited"; }

function lineage(reg: Registry, r: AgentRecord): AgentRecord[] {
  const out: AgentRecord[] = [];
  let cur: AgentRecord | undefined = r;
  while (cur) { out.unshift(cur); cur = cur.parent ? reg.agents[cur.parent] : undefined; }
  return out;
}

function findByName(reg: Registry, name: string): AgentRecord | undefined {
  const hits = Object.values(reg.agents).filter((a) => a.name === name);
  return hits.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
}

function isDescendant(reg: Registry, ancestorId: string, r: AgentRecord): boolean {
  let cur = r.parent ? reg.agents[r.parent] : undefined;
  while (cur) { if (cur.sessionId === ancestorId) return true; cur = cur.parent ? reg.agents[cur.parent] : undefined; }
  return false;
}

function descendants(reg: Registry, r: AgentRecord): AgentRecord[] {
  return r.children.map((id) => reg.agents[id]).filter((c): c is AgentRecord => !!c).flatMap((c) => [c, ...descendants(reg, c)]);
}

// ---------- 会話記録の要約 ----------

function summarizeTranscript(sessionId: string, tail: number): { path: string | null; lines: string[]; lastAt?: string; turns: number } {
  const path = transcriptPath(sessionId);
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

// ---------- 子の起動 ----------

function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "child";
}

function childSystemPrompt(p: {
  name: string; parentName: string; lineagePath: string; depth: number; title: string; cwd: string;
}): string {
  return `# Specter の子エージェントとしての立場
あなたは Specter（Ghostty の改名版ターミナル）の分割ペインで動く Claude Code「${p.name}」です。人もこのペインを見ています。
- 親: ${p.parentName}（SendMessage の宛先）
- 系譜: ${p.lineagePath}
- 深さ: ${p.depth} / 上限 ${MAX_DEPTH}
- 任された仕事: ${p.title}
- 作業ディレクトリ: ${p.cwd}

## 守ること
- 最初に specter-agents の whoami で自分の位置を確かめてから始める。
- 終わったとき、詰まったとき、判断が要るときは、SendMessage で親「${p.parentName}」に報告する。1行目に結論を書く。親は会話の記録も読めるが、報告がなければ終わったと分からない。
- 進み具合が変わったら set_status で状態を残す（working / blocked / waiting / done）。ツリーを見る全員に見える。
- さらに分担するときは、Agent ツールではなく specter-agents の spawn_child を使う。分割ペインに子が起動し、人から見える。深さの上限を超えては作れない。分けるのは互いに独立した仕事だけにする。
- 自分が作った子は、子から終わりの報告を受け取り、中身を確かめたら、その返答の中で close_child で閉じる。手直しに使うかもしれないという理由で開けたままにしない。手直しが要るときは、成果物のパスと直す点を task に書いて新しい子を作る。
- 親から頼まれていない範囲には手を広げない。権限で断られた操作を、ほかのエージェントに代わりにやらせない。
`;
}

function spawnChild(self: Self, a: {
  title: string; task: string; name?: string; cwd?: string; permission_mode?: PermissionMode; model?: string;
}) {
  const sessions = readSessions();
  const reg0 = loadRegistry();
  const me = reg0.agents[self.rec.sessionId];

  if (me.depth + 1 > MAX_DEPTH) {
    throw new Error(`深さの上限（${MAX_DEPTH}）に達している。自分は深さ ${me.depth}。子は作れないので、自分でやるか親に返して`);
  }
  const liveKids = me.children
    .map((id) => reg0.agents[id])
    .filter((c): c is AgentRecord => !!c && isLive(liveness(c, sessions, self.terminals).state));
  if (liveKids.length >= MAX_CHILDREN) {
    throw new Error(`同時に動かせる子の上限（${MAX_CHILDREN}）に達している。終わった子を close_child で閉じてから作って`);
  }

  // 配置の規則: 最初の子は自分の下、2人目以降は直前の子の右
  const anchor = liveKids.length === 0 ? me : liveKids[liveKids.length - 1];
  const direction = liveKids.length === 0 ? "down" : "right";

  const taken = new Set<string>([...Object.values(reg0.agents).map((x) => x.name), ...[...sessions.values()].map((s) => s.name ?? "")]);
  let name = a.name ? safeName(a.name) : `${safeName(me.name)}.${me.children.length + 1}`;
  if (taken.has(name)) { let i = 2; while (taken.has(`${name}-${i}`)) i++; name = `${name}-${i}`; }

  const sessionId = randomUUID();
  const cwd = a.cwd ?? self.session.cwd;
  if (!existsSync(cwd)) throw new Error(`作業ディレクトリが無い: ${cwd}`);
  const mode: PermissionMode = a.permission_mode ?? (me.permissionMode as PermissionMode) ?? "default";

  const lin = lineage(reg0, me).map((x) => x.name);
  const runDir = join(RUN_DIR, sessionId);
  mkdirSync(runDir, { recursive: true });
  const sysFile = join(runDir, "system.md");
  const promptFile = join(runDir, "prompt.md");
  writeFileSync(sysFile, childSystemPrompt({
    name, parentName: me.name, lineagePath: [...lin, name].join(" › "), depth: me.depth + 1, title: a.title, cwd,
  }));
  writeFileSync(promptFile, `${a.task}\n\n（親 ${me.name} からの依頼。終わったら SendMessage で ${me.name} に報告して）\n`);

  const unset = SCRUB_ENV.map((v) => `-u ${v}`).join(" ");
  const modelArg = a.model ? ` --model ${safeName(a.model)}` : "";
  // 子は cam auto で、5時間枠の使用率がいちばん低いアカウントで起動する。cam が無ければ claude。
  const launcher = existsSync(CAM_BIN) ? `${CAM_BIN} auto` : "claude";
  const inner = `exec env ${unset} SPECTER_AGENT_SESSION=${sessionId} SPECTER_AGENT_PARENT=${me.sessionId} `
    + `${launcher} --name ${name} --session-id ${sessionId} --permission-mode ${mode}${modelArg} `
    + `--append-system-prompt "$(cat ${sysFile})" "$(cat ${promptFile})"`;
  const command = `/bin/zsh -lc '${inner}'`;

  // 直前の子のペインを半分に割るので、そのままだと子の幅が 4:2:1:1 になる。
  // 分割の直後に equalize_splits でタブ全体の比率を葉の数に合わせ、子の列を等幅にする。
  // （人が手で変えた比率も戻る。失敗しても子の起動は止めない）
  const out = osa(`set TB to character id 9
tell application id "${BUNDLE_ID}"
  set t to first terminal whose id is ${asStr(anchor.terminalId)}
  set cfg to new surface configuration
  set initial working directory of cfg to ${asStr(cwd)}
  set command of cfg to ${asStr(command)}
  set c to split t direction ${direction} with configuration cfg
  set eq to false
  try
    set eq to perform action "equalize_splits" on c
  end try
  return (id of c) & TB & (tty of c) & TB & (eq as text)
end tell`);
  const [terminalId, tty, eq] = out.split("\t");
  const equalized = eq === "true";

  const rec: AgentRecord = {
    sessionId, name, parent: me.sessionId, children: [], depth: me.depth + 1, terminalId, tty,
    title: a.title, task: a.task, cwd, permissionMode: mode, createdAt: new Date().toISOString(),
  };
  withRegistry((reg) => {
    reg.agents[sessionId] = rec;
    reg.agents[me.sessionId].children.push(sessionId);
  });

  // 起動を待つ（セッションファイルが出るまで）
  let started = false;
  for (let i = 0; i < 40; i++) {
    if (readSessions().has(sessionId)) { started = true; break; }
    sleepMs(500);
  }
  return { rec, anchor, direction, started, equalized };
}

// 閉じたペインの分の幅は隣が引き取るだけなので、子が残っていると幅が偏る
// （4列の2列目を閉じると 1/4・3/8・3/8）。閉じたペインが消えるのを待ってから、残ったペインで equalize_splits を呼ぶ。
function equalizeAfterClose(closedTerminalIds: string[], targets: string[]): boolean {
  let terms: Term[] = [];
  for (let i = 0; i < 20; i++) {
    terms = specterTerminals();
    if (!terms.some((t) => closedTerminalIds.includes(t.id))) break;
    sleepMs(100);
  }
  // 閉じたペインが消えないうちにそろえても意味がないので、そろえたとは言わない
  if (terms.some((t) => closedTerminalIds.includes(t.id))) return false;
  const target = targets.find((id) => terms.some((t) => t.id === id));
  if (!target) return false;
  try {
    return osa(`tell application id "${BUNDLE_ID}" to perform action "equalize_splits" on (first terminal whose id is ${asStr(target)})`) === "true";
  } catch { return false; }
}

function closeAgent(target: AgentRecord, recursive: boolean, reg: Registry, sessions: Map<string, SessionInfo>, terms: Term[]): string[] {
  const done: string[] = [];
  if (recursive) {
    for (const cid of target.children) {
      const c = reg.agents[cid];
      if (c && !c.closedAt) done.push(...closeAgent(c, true, reg, sessions, terms));
    }
  }
  const s = sessions.get(target.sessionId);
  if (s && pidAlive(s.pid)) {
    try { process.kill(s.pid, "SIGTERM"); } catch {}
    for (let i = 0; i < 20 && pidAlive(s.pid); i++) sleepMs(150);
  }
  if (terms.some((t) => t.id === target.terminalId)) {
    try { osa(`tell application id "${BUNDLE_ID}" to close (first terminal whose id is ${asStr(target.terminalId)})`); } catch {}
  }
  target.closedAt = new Date().toISOString();
  done.push(target.name);
  return done;
}

// ---------- 表示 ----------

function renderTree(reg: Registry, rootId: string, meId: string, sessions: Map<string, SessionInfo>, terms: Term[], showClosed: boolean): string {
  const lines: string[] = [];
  const walk = (id: string, prefix: string, last: boolean, isRoot: boolean) => {
    const r = reg.agents[id];
    if (!r) return;
    const lv = liveness(r, sessions, terms);
    if (!showClosed && !isRoot && (lv.state === "closed")) return;
    const st = r.selfStatus ? ` 〔${r.selfStatus.state}: ${r.selfStatus.note}・${ago(Date.parse(r.selfStatus.at))}〕` : "";
    const you = id === meId ? "  ← あなた" : "";
    const head = isRoot ? "" : prefix + (last ? "└─ " : "├─ ");
    lines.push(`${head}${r.name} [${lv.state}] 深さ${r.depth}「${r.title || "-"}」${st}${you}`);
    const kids = r.children.filter((c) => reg.agents[c] && (showClosed || liveness(reg.agents[c], sessions, terms).state !== "closed"));
    kids.forEach((c, i) => walk(c, isRoot ? "" : prefix + (last ? "   " : "│  "), i === kids.length - 1, false));
  };
  walk(rootId, "", true, true);
  return lines.join("\n");
}

function text(s: string) { return { content: [{ type: "text" as const, text: s }] }; }
function fail(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  return { content: [{ type: "text" as const, text: `失敗: ${msg}` }], isError: true };
}

// ---------- MCP ----------

const IN_SPECTER = inSpecterEnv();

const INSTRUCTIONS_SPECTER = `このセッションは Specter（Ghostty の改名版ターミナル）の中で動いている。
- 依頼を受けたら、作業を始める前に、仕事を単位に分けて依存関係を書き出す。そのうえで子を作るかを自分で決め、1行で人に伝えて、返事を待たずに進める。CLAUDE.md の session-inbox の「立てる前に提案して返事を待つ」は別の機械の子の規則で、spawn_child には当てはまらない（例:「データ更新は自分、ブレンド実験とレーティング実験を子2人に任せる」「全部が直列なので自分でやる」）。
- 子を作る合図: 「いっぱい」「全部」「できること」のような広い依頼。互いに独立した改善案や実験が2つ以上ある。学習やビルドの長い待ちの間に、別の独立した仕事がある。
- 自分でやる合図: 数回のツール呼び出しで終わる。前の結果が次の入力になる。判断の一貫性が大事で、文脈を分けると質が落ちる。
- 担当外の依頼は、量が少なくても自分でやらず子に任せる。担当外とは、自分の作業ディレクトリのプロジェクトとは別のプロジェクト、コミュニティ、サービスについての調べものや作業を指す（例: sidenote のセッションで、AI木曜会に出す投稿文を AI木曜会を調べて書く）。ls ~/Documents でその話題のディレクトリを探し（例: ~/Documents/aimokuyokai）、spawn_child の cwd に渡して子を作る。見つからなければ cwd を省いて子を作り、task に「当たるディレクトリが見つからなかった」と書く。
- 担当外の依頼を、ListAgents に出てくる既存のセッションへ SendMessage で渡さない。同じ話題のセッションが開いていても、新しく子を作る。既存のセッションに送るのは、人がそのセッションを名指しして送れと言ったときだけ。
- 例外として、作業ディレクトリが ~/Documents/meta の Meta セッションでは、読むだけの依頼（git log、ファイルの中身、プロセスや PR の状態を見て答える）は子を作らず自分で答えてよい。Meta はプロジェクトを持たず、どの依頼も担当外になるため。ファイルを書き換える作業は、これまでどおり対象のディレクトリを spawn_child の cwd に渡して子に任せる。
- 子を作るときは、ToolSearch で select:mcp__specter-agents__spawn_child,mcp__specter-agents__whoami を読み込み、Agent ツールではなく spawn_child を使う。子は分割ペインに Claude Code として起動し、人から見える。最初の子は自分の下、2人目以降は直前の子の右に並ぶ。
- リポジトリを書き換える子には、git worktree で別のブランチと作業ディレクトリを作り、spawn_child の cwd に渡す。データの準備など全員の前提になる仕事は、子を作る前に自分で済ませる。
- 重い計算（学習など）を同時に2つ以上走らせない。
- 作業を分ける前に whoami で自分の深さと子の数の上限を確かめる。子への追加の指示と子からの報告は SendMessage で行い、宛先は spawn_child が返す名前を使う。子の様子は list_tree と inspect_agent で見る。
- 子から終わりの報告を受け取り、中身を確かめたら、その返答の中で close_child で閉じる。手直しに使うかもしれないという理由で開けたままにしない。手直しが要るときは、成果物のパスと直す点を task に書いて新しい子を作る。`;

const INSTRUCTIONS_OUTSIDE = "このセッションは Specter の外で動いているので、specter-agents のツールは使えない。";

const server = new McpServer(
  { name: "specter-agents", version: "0.1.0" },
  { instructions: IN_SPECTER ? INSTRUCTIONS_SPECTER : INSTRUCTIONS_OUTSIDE },
);

if (IN_SPECTER) {
  server.registerTool("whoami", {
    title: "自分の位置を確かめる",
    description: "ツリーの中での自分の位置を返す。名前（SendMessage の宛先）、深さと上限、親、系譜、任された仕事、子の一覧と状態、あと何人子を作れるか。作業を分ける前と、親に報告する前に呼ぶ。",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => {
    try {
      const self = resolveSelf();
      const reg = loadRegistry();
      const me = reg.agents[self.rec.sessionId];
      const sessions = readSessions();
      const parent = me.parent ? reg.agents[me.parent] : undefined;
      const kids = me.children.map((id) => reg.agents[id]).filter(Boolean) as AgentRecord[];
      const kidLines = kids.map((k) => {
        const lv = liveness(k, sessions, self.terminals);
        return `  - ${k.name} [${lv.state}]「${k.title}」${k.selfStatus ? ` 〔${k.selfStatus.state}: ${k.selfStatus.note}〕` : ""}`;
      });
      const live = kids.filter((k) => isLive(liveness(k, sessions, self.terminals).state)).length;
      const canSpawn = me.depth + 1 > MAX_DEPTH ? 0 : Math.max(0, MAX_CHILDREN - live);
      const siblings = parent ? parent.children.filter((id) => id !== me.sessionId).map((id) => reg.agents[id]?.name).filter(Boolean) : [];
      return text([
        `名前: ${me.name}（SendMessage の宛先）`,
        `役割: ${me.parent ? "子エージェント" : "根（人が開いたセッション）"}`,
        `系譜: ${lineage(reg, me).map((x) => x.name).join(" › ")}`,
        `深さ: ${me.depth} / 上限 ${MAX_DEPTH}`,
        `親: ${parent ? `${parent.name}（報告先）` : "なし（人が親）"}`,
        siblings.length ? `兄弟: ${siblings.join(", ")}` : "兄弟: なし",
        `任された仕事: ${me.title || "-"}`,
        me.task ? `依頼文:\n${me.task}` : "",
        `自分の状態: ${self.session.status ?? "?"}${me.selfStatus ? ` 〔${me.selfStatus.state}: ${me.selfStatus.note}〕` : ""}`,
        `権限モード（子に引き継ぐ既定値）: ${me.permissionMode}`,
        `子（${kids.length}人、動いているのは${live}人）:`,
        ...(kidLines.length ? kidLines : ["  なし"]),
        `あと作れる子: ${canSpawn}人${me.depth + 1 > MAX_DEPTH ? "（深さの上限なので作れない）" : ""}`,
        `次に子を作ると: ${live === 0 ? "自分のペインの下に分割" : `直前の子 ${kids.filter((k) => isLive(liveness(k, sessions, self.terminals).state)).at(-1)?.name} の右に分割`}`,
      ].filter(Boolean).join("\n"));
    } catch (e) { return fail(e); }
  });

  server.registerTool("spawn_child", {
    title: "子エージェントを分割ペインに起動する",
    description: "Specter の分割ペインに子の Claude Code を起動する。最初の子は自分の下、2人目以降は直前の子の右に並ぶ。子は task を最初の依頼として受け取ってすぐ動き出す。返り値の名前が子の SendMessage の宛先。子は終わると SendMessage で報告してくる。互いに独立した仕事だけを分けること。自分のプロジェクトの外の依頼は、そのプロジェクトのディレクトリを cwd にして子に任せる（既存のセッションへ SendMessage で渡さない）。",
    inputSchema: {
      title: z.string().min(1).max(80).describe("子の仕事の短い見出し（ツリー表示に使う）"),
      task: z.string().min(1).describe("子への依頼文。子はこの会話を知らないので、目的・対象のファイル・終わりの条件・報告してほしい内容を全部書く"),
      name: z.string().optional().describe("子の名前（英数字・.・_・-）。省くと「自分の名前.番号」"),
      cwd: z.string().optional().describe("子の作業ディレクトリ。省くと自分と同じ"),
      permission_mode: z.enum(PERMISSION_MODES).optional().describe("子の権限モード。省くと自分のモードを引き継ぐ（違うモードだと SendMessage が人の承認待ちで止まることがある）"),
      model: z.string().optional().describe("子のモデル（例: sonnet, opus）。省くと既定"),
    },
  }, async (a) => {
    try {
      const self = resolveSelf();
      const { rec, anchor, direction, started, equalized } = spawnChild(self, a);
      return text([
        `子「${rec.name}」を起動した。`,
        `- 置き場所: ${anchor.sessionId === self.rec.sessionId ? "自分" : `子 ${anchor.name}`} のペインを${direction === "down" ? "下" : "右"}に分割${equalized ? "し、タブ内の分割の幅をそろえた" : "（幅をそろえる equalize_splits は失敗した）"}`,
        `- 深さ: ${rec.depth} / 上限 ${MAX_DEPTH}`,
        `- 権限モード: ${rec.permissionMode}`,
        `- 起動: ${started ? "セッションの開始を確認した" : "まだセッションが見えない（list_tree で確かめて）"}`,
        `- 宛先: SendMessage の to に "${rec.name}" を入れれば追加の指示を送れる。終わったら子から報告が届く。報告を確かめたら、すぐ close_child で閉じる。`,
        `- 様子: inspect_agent で会話記録の最新部分を読める。`,
      ].join("\n"));
    } catch (e) { return fail(e); }
  });

  server.registerTool("list_tree", {
    title: "ツリー全体を見る",
    description: "自分が属するツリーを根から表示する。各エージェントの名前、状態（busy=作業中、idle=待機中、starting=起動中、exited=claude が終了、closed=ペインが閉じた）、深さ、仕事の見出し、本人が set_status で残した状態。",
    inputSchema: {
      include_closed: z.boolean().optional().describe("閉じたエージェントも表示する"),
    },
    annotations: { readOnlyHint: true },
  }, async (a) => {
    try {
      const self = resolveSelf();
      const reg = loadRegistry();
      const sessions = readSessions();
      const root = lineage(reg, reg.agents[self.rec.sessionId])[0];
      return text(renderTree(reg, root.sessionId, self.rec.sessionId, sessions, self.terminals, !!a.include_closed));
    } catch (e) { return fail(e); }
  });

  server.registerTool("inspect_agent", {
    title: "エージェントの様子を見る",
    description: "ツリー内のエージェント（主に自分の子孫）の様子を、会話記録から読む。最近の発言、使ったツール、受け取った文、失敗したツール、最後に動いた時刻、状態。報告を待つ間に進み具合や詰まりを確かめるのに使う。",
    inputSchema: {
      name: z.string().describe("見るエージェントの名前"),
      tail: z.number().int().min(1).max(60).optional().describe("最新から何件見るか（既定 15）"),
    },
    annotations: { readOnlyHint: true },
  }, async (a) => {
    try {
      const self = resolveSelf();
      const reg = loadRegistry();
      const r = findByName(reg, a.name);
      if (!r) return fail(`「${a.name}」はツリーに無い。list_tree で名前を確かめて`);
      const sessions = readSessions();
      const lv = liveness(r, sessions, self.terminals);
      const t = summarizeTranscript(r.sessionId, a.tail ?? 15);
      const rel = r.sessionId === self.rec.sessionId ? "自分" : isDescendant(reg, self.rec.sessionId, r) ? "子孫" : "子孫ではない";
      return text([
        `${r.name} [${lv.state}]（${rel}）深さ${r.depth}「${r.title}」`,
        `親: ${r.parent ? reg.agents[r.parent]?.name : "なし"} / 子: ${r.children.map((c) => reg.agents[c]?.name).filter(Boolean).join(", ") || "なし"}`,
        r.selfStatus ? `本人の申告: ${r.selfStatus.state}: ${r.selfStatus.note}（${ago(Date.parse(r.selfStatus.at))}）` : "本人の申告: なし",
        `最後の動き: ${t.lastAt ? ago(Date.parse(t.lastAt)) : "記録なし"} / 終えたターン数: ${t.turns}`,
        t.path ? `会話記録: ${t.path}` : "会話記録: まだ無い",
        "",
        ...(t.lines.length ? t.lines : ["（記録なし）"]),
      ].join("\n"));
    } catch (e) { return fail(e); }
  });

  server.registerTool("set_status", {
    title: "自分の状態を残す",
    description: "自分がいま何をしていて、どこで止まっているかをツリーに残す。親や兄弟が list_tree と inspect_agent で見る。状態が変わったときに呼ぶ。",
    inputSchema: {
      state: z.enum(["working", "blocked", "waiting", "done"]).describe("working=作業中、blocked=詰まっている、waiting=返事待ち、done=終わった"),
      note: z.string().min(1).max(200).describe("一言の説明（何をしているか、何に詰まっているか、何を待っているか）"),
    },
  }, async (a) => {
    try {
      const self = resolveSelf();
      withRegistry((reg) => {
        reg.agents[self.rec.sessionId].selfStatus = { state: a.state, note: a.note, at: new Date().toISOString() };
      });
      return text(`状態を残した: ${a.state}: ${a.note}`);
    } catch (e) { return fail(e); }
  });

  server.registerTool("close_child", {
    title: "子を閉じる",
    description: "自分の子孫の Claude Code を終了させ、そのペインを閉じる。閉じる前に、報告を受け取ったか inspect_agent で確かめること。子がさらに子を持っているときは recursive を true にしないと断る。",
    inputSchema: {
      name: z.string().describe("閉じる子の名前"),
      recursive: z.boolean().optional().describe("その子の子孫もまとめて閉じる"),
    },
    annotations: { destructiveHint: true },
  }, async (a) => {
    try {
      const self = resolveSelf();
      const sessions = readSessions();
      const closed = withRegistry((reg) => {
        const r = findByName(reg, a.name);
        if (!r) throw new Error(`「${a.name}」はツリーに無い`);
        if (!isDescendant(reg, self.rec.sessionId, r)) throw new Error(`「${a.name}」は自分の子孫ではないので閉じられない`);
        const liveKids = r.children.map((c) => reg.agents[c]).filter((c) => c && isLive(liveness(c, sessions, self.terminals).state));
        if (liveKids.length && !a.recursive) {
          throw new Error(`「${a.name}」にはまだ動いている子がいる（${liveKids.map((c) => c!.name).join(", ")}）。まとめて閉じるなら recursive: true`);
        }
        const ids = [r, ...(a.recursive ? descendants(reg, r) : [])].map((x) => x.terminalId);
        const parentTerm = r.parent ? reg.agents[r.parent]?.terminalId : undefined;
        return { names: closeAgent(r, !!a.recursive, reg, sessions, self.terminals), ids, parentTerm };
      });
      // 閉じた子の親のペイン（無ければ自分のペイン）があるタブの幅をそろえる
      const equalized = equalizeAfterClose(closed.ids, [closed.parentTerm, self.rec.terminalId].filter((x): x is string => !!x));
      return text(`閉じた: ${closed.names.join(", ")}${equalized ? "（残ったペインの幅をそろえた）" : ""}`);
    } catch (e) { return fail(e); }
  });

  server.registerTool("focus_agent", {
    title: "ペインに注目を移す",
    description: "指定したエージェントのペインに Specter のフォーカスを移す。人に見てほしいペインを前に出すときに使う。",
    inputSchema: { name: z.string().describe("フォーカスするエージェントの名前") },
  }, async (a) => {
    try {
      const self = resolveSelf();
      const r = findByName(loadRegistry(), a.name);
      if (!r) return fail(`「${a.name}」はツリーに無い`);
      if (!self.terminals.some((t) => t.id === r.terminalId)) return fail(`「${a.name}」のペインはもう無い`);
      osa(`tell application id "${BUNDLE_ID}" to focus (first terminal whose id is ${asStr(r.terminalId)})`);
      return text(`${a.name} のペインにフォーカスした`);
    } catch (e) { return fail(e); }
  });
}

await server.connect(new StdioServerTransport());
