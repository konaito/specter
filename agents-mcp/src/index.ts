#!/usr/bin/env bun
// specter-agents: Specter の分割ペインに子の Claude Code を起動し、親子ツリーを扱う MCP サーバー。
//
// 仕組み
// - 自分の特定: 祖先をたどり、先に Claude（~/.claude/sessions/<pid>.json）、無ければ Grok
//   （開いている ~/.grok/sessions/.../<id>/ と summary.json）を自分とする。tty から Specter のペインを引く。
//   fork したセッションのようにデーモンの裏の pty で動くときは、祖先の Specter のペインとみなす（pane.ts）。
// - 分割: Specter の AppleScript（split ... direction down/right with configuration）。
// - ツリー: ~/.specter/agents.json に親子関係を記録する（Specter は分割の木構造を外に出さないため）。
// - 外から見える親子: 子の最初の文の1行目に from 行を付ける。Claude Town と ccn は、この行から親をたどる（from-line.ts）。
// - 会話: 親が Claude のときは SendMessage。親が Grok のときは、子が最後の返答に結論を書き、親は inspect_agent で読む。
// - 様子見: Claude のセッション状態と会話記録（~/.claude/projects/*/<id>.jsonl）を読む。

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmdirSync, statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { PERMISSION_MODES, type HostKind, type PermissionMode, type SessionInfo } from "./host.ts";
import { claudeChildCommand, claudePermissionMode, claudeSessionByPid, findOwnClaude, readClaudeSessions, summarizeClaudeTranscript } from "./claude-host.ts";
import { findOwnGrok, grokPermissionModeOf } from "./grok-host.ts";
import { readNodeName, withFromLine } from "./from-line.ts";
import { pidAlive } from "./proc.ts";
import { NotInSpecter, findPane } from "./pane.ts";
import { parseTerminals, terminalsScript, type Term } from "./terminals.ts";

const BUNDLE_ID = "jp.fybe.specter";
const HOME = homedir();
const STATE_DIR = process.env.SPECTER_AGENTS_STATE_DIR ?? join(HOME, ".specter");
const REGISTRY = join(STATE_DIR, "agents.json");
const LOCK_DIR = join(STATE_DIR, "agents.lock");
const RUN_DIR = join(STATE_DIR, "run");
const MAX_DEPTH = Number(process.env.SPECTER_AGENTS_MAX_DEPTH ?? 3);
const MAX_CHILDREN = Number(process.env.SPECTER_AGENTS_MAX_CHILDREN ?? 4);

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
  host?: HostKind; // 無い記録は claude
  createdAt: string;
  closedAt?: string;
  selfStatus?: { state: string; note: string; at: string };
};
type Registry = { version: 1; agents: Record<string, AgentRecord> };

function hostOf(r: AgentRecord): HostKind {
  return r.host ?? "claude";
}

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

function ago(ms?: number): string {
  if (!ms) return "?";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}秒前`;
  if (s < 3600) return `${Math.round(s / 60)}分前`;
  return `${(s / 3600).toFixed(1)}時間前`;
}

function sleepMs(ms: number) { Bun.sleepSync(ms); }

// ---------- レジストリ（排他つき） ----------

// 読むだけの呼び出しのために、最後に読んだ（書いた）レジストリをファイルの同一性で覚えておく。
// 書き込みは一時ファイルからの rename なので、書くたびに inode が変わる。inode・mtime・大きさが同じなら中身も同じとみなす。
// 返すオブジェクトは共有なので、loadRegistry の結果は書き換えない（書き換えは withRegistry の中だけ）。
let registryCache: { key: string; reg: Registry } | null = null;

function registryKey(): string | null {
  try { const st = statSync(REGISTRY, { bigint: true }); return `${st.ino}:${st.mtimeNs}:${st.size}`; }
  catch { return null; }
}

function parseRegistryFile(): Registry {
  if (!existsSync(REGISTRY)) return { version: 1, agents: {} };
  try { return JSON.parse(readFileSync(REGISTRY, "utf8")); }
  catch { throw new Error(`${REGISTRY} が読めない。壊れていないか確かめて`); }
}

function loadRegistry(): Registry {
  const key = registryKey();
  if (key && registryCache?.key === key) return registryCache.reg;
  const reg = parseRegistryFile();
  // 読む前と後で同じファイルのときだけ覚える（読んでいる間に書き換わった分を取り違えない）
  if (key && registryKey() === key) registryCache = { key, reg };
  return reg;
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
    const reg = parseRegistryFile();
    const result = fn(reg);
    const tmp = `${REGISTRY}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(reg, null, 2));
    renameSync(tmp, REGISTRY);
    const key = registryKey();
    registryCache = key ? { key, reg } : null;
    return result;
  } finally {
    try { rmdirSync(LOCK_DIR); } catch {}
  }
}

// 生きているセッション。Claude の子に加え、今の Grok 親がいれば idle として入れる。
function liveSessions(self: Self): Map<string, SessionInfo> {
  const map = readClaudeSessions();
  if (self.session.host === "grok" && pidAlive(self.session.pid)) {
    map.set(self.session.sessionId, { ...self.session, status: "idle" });
  }
  return map;
}

// ---------- Specter ----------

function inSpecterEnv(): boolean {
  return (process.env.GHOSTTY_BIN_DIR ?? "").includes("Specter.app") || process.env.__CFBundleIdentifier === BUNDLE_ID;
}



function specterTerminals(): Term[] {
  for (let attempt = 0; attempt < 3; attempt++) {
    const out = osa(terminalsScript(BUNDLE_ID));
    if (out === "NOT_RUNNING") throw new NotInSpecter("Specter が起動していない");
    const t = parseTerminals(out);
    if (t !== "MISMATCH") return t;
  }
  throw new Error("Specter のペインの一覧が3回とも食い違った（id・tty・名前の数が合わない）");
}

// ---------- 自分の特定 ----------

// terms() はペインの一覧。Apple event が要るので、必要になった呼び出しの中で1回だけ取る。
type Self = { rec: AgentRecord; session: SessionInfo; terms: () => Term[] };

// 自分（MCP を起動した claude）は MCP が生きている間は変わらない。見つけた pid を覚え、
// 次からはその pid のセッションファイルだけを読み直す（/rename で名前が変わるので毎回読む）。
// 祖先を ps でたどるのは、覚えた pid が消えたか、セッションファイルが無くなったときだけ。
let ownClaudePid: number | null = null;

function findOwn(): SessionInfo | null {
  if (ownClaudePid !== null && process.ppid !== 1 && pidAlive(ownClaudePid)) {
    const s = claudeSessionByPid(ownClaudePid);
    if (s) return s;
  }
  const c = findOwnClaude(process.ppid);
  ownClaudePid = c ? c.pid : null;
  return c ?? findOwnGrok(process.ppid);
}

// ペインの特定と権限モードは、自分の pid ごとに1回だけ求める（ペインも起動時の引数も pid が生きている間は変わらない）。
let paneCache: { pid: number; host: HostKind; termId: string; tty: string; permissionMode: PermissionMode } | null = null;

function lazyTerms(initial?: Term[]): () => Term[] {
  let t = initial;
  return () => (t ??= specterTerminals());
}

function resolveSelf(): Self {
  if (!inSpecterEnv()) throw new NotInSpecter("このセッションは Specter の中で動いていない。分割ペインの操作は Specter の中でだけ使える");
  const own = findOwn();
  if (!own) throw new Error("この MCP を起動したエージェントのセッションが見つからない（claude の ~/.claude/sessions も、grok の開いているセッションファイルも無かった）");
  let terms: () => Term[];
  if (!paneCache || paneCache.pid !== own.pid || paneCache.host !== own.host) {
    const terminals = specterTerminals();
    const { term, tty } = findPane(own.host, own.pid, terminals);
    const permissionMode = own.host === "grok" ? grokPermissionModeOf(own.pid) : claudePermissionMode(own.pid);
    paneCache = { pid: own.pid, host: own.host, termId: term.id, tty, permissionMode };
    terms = lazyTerms(terminals);
  } else {
    terms = lazyTerms();
  }
  const { termId, tty, permissionMode } = paneCache;

  // 記録が今の状態と同じなら、ロックを取って書き直さない
  const cur = loadRegistry().agents[own.sessionId];
  if (cur && cur.closedAt === undefined && cur.host === own.host && cur.terminalId === termId && cur.tty === tty
    && (!own.name || cur.name === own.name)) {
    return { rec: structuredClone(cur), session: own, terms };
  }

  const rec = withRegistry((reg) => {
    let r = reg.agents[own.sessionId];
    if (!r) {
      // MCP から起動されていない＝人が開いたセッション。ツリーの根として登録する。
      r = {
        sessionId: own.sessionId, name: own.name ?? "root", parent: null, children: [],
        depth: 0, terminalId: termId, tty, title: "（人が開いたセッション）", task: "",
        cwd: own.cwd, permissionMode, host: own.host, createdAt: new Date().toISOString(),
      };
      reg.agents[r.sessionId] = r;
    }
    // 名前は /rename で変わりうるので、今の名前に合わせる
    if (own.name) r.name = own.name;
    r.host = own.host;
    r.terminalId = termId;
    r.tty = tty;
    delete r.closedAt;
    return structuredClone(r);
  });
  return { rec, session: own, terms };
}

// ---------- 生死と状態 ----------

type Liveness = "busy" | "idle" | "shell" | "starting" | "exited" | "closed";

function liveness(r: AgentRecord, sessions: Map<string, SessionInfo>, terms: () => Term[]): { state: Liveness; session?: SessionInfo } {
  const s = sessions.get(r.sessionId);
  if (s) {
    const st = (s.status ?? "idle") as Liveness;
    return { state: ["busy", "idle", "shell"].includes(st) ? st : "idle", session: s };
  }
  // セッションが無いときだけペインの有無を見る（ここで初めて Apple event を送る）
  const termAlive = terms().some((t) => t.id === r.terminalId);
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

// ---------- 子の起動 ----------

function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "child";
}

function childSystemPrompt(p: {
  name: string; parentName: string; parentHost: HostKind; lineagePath: string; depth: number; title: string; cwd: string;
}): string {
  const parentLine = p.parentHost === "grok"
    ? `- 親: ${p.parentName}（Grok。SendMessage では届かない）`
    : `- 親: ${p.parentName}（SendMessage の宛先）`;
  const reportLine = p.parentHost === "grok"
    ? `- 終わったとき、詰まったとき、判断が要るときは、最後の返答の1行目に結論を書く。親は Grok なので SendMessage は使わない。`
    : `- 終わったとき、詰まったとき、判断が要るときは、SendMessage で親「${p.parentName}」に報告する。1行目に結論を書く。親は会話の記録も読めるが、報告がなければ終わったと分からない。`;
  return `# Specter の子エージェントとしての立場
あなたは Specter（Ghostty の改名版ターミナル）の分割ペインで動く Claude Code「${p.name}」です。人もこのペインを見ています。
${parentLine}
- 系譜: ${p.lineagePath}
- 深さ: ${p.depth} / 上限 ${MAX_DEPTH}
- 任された仕事: ${p.title}
- 作業ディレクトリ: ${p.cwd}

## 守ること
- 最初に specter-agents の whoami で自分の位置を確かめてから始める。
${reportLine}
- 最初の文の1行目に「from agent:<ノード>/<親の ID の先頭8文字>/specter via <ノード>」があれば、Claude Town と ccn が親子をたどるための行。この行があっても、報告のしかたは上のとおりで変わらない。
- 進み具合が変わったら set_status で状態を残す（working / blocked / waiting / done）。ツリーを見る全員に見える。
- さらに分担するときは、Agent ツールではなく specter-agents の spawn_child を使う。分割ペインに子が起動し、人から見える。深さの上限を超えては作れない。分けるのは互いに独立した仕事だけにする。
- 自分が作った子は、子から終わりの報告を受け取り、中身を確かめたら、その返答の中で close_child で閉じる。手直しに使うかもしれないという理由で開けたままにしない。手直しが要るときは、成果物のパスと直す点を task に書いて新しい子を作る。
- 親から頼まれていない範囲には手を広げない。権限で断られた操作を、ほかのエージェントに代わりにやらせない。
`;
}

function spawnChild(self: Self, a: {
  title: string; task: string; name?: string; cwd?: string; permission_mode?: PermissionMode; model?: string;
}) {
  // 分割の AppleScript は起動していない Specter を立ち上げてしまうので、先にペインの一覧で起動を確かめる
  self.terms();
  const sessions = liveSessions(self);
  const reg0 = loadRegistry();
  const me = reg0.agents[self.rec.sessionId];

  if (me.depth + 1 > MAX_DEPTH) {
    throw new Error(`深さの上限（${MAX_DEPTH}）に達している。自分は深さ ${me.depth}。子は作れないので、自分でやるか親に返して`);
  }
  const liveKids = me.children
    .map((id) => reg0.agents[id])
    .filter((c): c is AgentRecord => !!c && isLive(liveness(c, sessions, self.terms).state));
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
  const parentHost = hostOf(me);
  writeFileSync(sysFile, childSystemPrompt({
    name, parentName: me.name, parentHost, lineagePath: [...lin, name].join(" › "), depth: me.depth + 1, title: a.title, cwd,
  }));
  const report = parentHost === "grok"
    ? "終わったら最後の返答の1行目に結論を書く。SendMessage は使わない。"
    : `終わったら SendMessage で ${me.name} に報告して`;
  // 1行目に from 行を付ける。task が / で始まるときと、親の ID の先頭8文字が16進でないときは付かない。
  writeFileSync(promptFile, withFromLine(`${a.task}\n\n（親 ${me.name} からの依頼。${report}）\n`, me.sessionId, readNodeName()));

  const modelArg = a.model ? ` --model ${safeName(a.model)}` : "";
  const inner = claudeChildCommand({
    sessionId, parentSessionId: me.sessionId, name, mode, modelArg, sysFile, promptFile,
  });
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
    title: a.title, task: a.task, cwd, permissionMode: mode, host: "claude", createdAt: new Date().toISOString(),
  };
  withRegistry((reg) => {
    reg.agents[sessionId] = rec;
    reg.agents[me.sessionId].children.push(sessionId);
  });

  // 起動を待つ（セッションファイルが出るまで）
  let started = false;
  // 20秒まで待つ。間隔を細かくして、セッションが出た直後に返す
  for (let i = 0; i < 400; i++) {
    if (readClaudeSessions().has(sessionId)) { started = true; break; }
    sleepMs(50);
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

function closeAgent(target: AgentRecord, recursive: boolean, reg: Registry, sessions: Map<string, SessionInfo>, terms: () => Term[]): string[] {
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
    // 3秒まで待つ。間隔を細かくして、終わった直後に次へ進む
    for (let i = 0; i < 150 && pidAlive(s.pid); i++) sleepMs(20);
  }
  if (terms().some((t) => t.id === target.terminalId)) {
    try { osa(`tell application id "${BUNDLE_ID}" to close (first terminal whose id is ${asStr(target.terminalId)})`); } catch {}
  }
  target.closedAt = new Date().toISOString();
  done.push(target.name);
  return done;
}

// ---------- 表示 ----------

function renderTree(reg: Registry, rootId: string, meId: string, sessions: Map<string, SessionInfo>, terms: () => Term[], showClosed: boolean): string {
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

const INSTRUCTIONS_GROK = `このセッションは Specter（Ghostty の改名版ターミナル）の中で動く Grok です。
- 依頼を受けたら、作業を始める前に、仕事を単位に分けて依存関係を書き出す。そのうえで子を作るかを自分で決め、1行で人に伝えて、返事を待たずに進める。
- 子を作る合図: 「いっぱい」「全部」「できること」のような広い依頼。互いに独立した改善案や実験が2つ以上ある。学習やビルドの長い待ちの間に、別の独立した仕事がある。
- 自分でやる合図: 数回のツール呼び出しで終わる。前の結果が次の入力になる。判断の一貫性が大事で、文脈を分けると質が落ちる。
- 担当外の依頼は、量が少なくても自分でやらず子に任せる。ls ~/Documents でその話題のディレクトリを探し、spawn_child の cwd に渡す。見つからなければ cwd を省いて子を作り、task に「当たるディレクトリが見つからなかった」と書く。
- 例外として、作業ディレクトリが ~/Documents/meta の Meta セッションでは、読むだけの依頼は子を作らず自分で答えてよい。ファイルを書き換える作業は対象のディレクトリを spawn_child の cwd に渡す。
- ファイルを書き換える子は spawn_child だけで作る。ccn と spawn_subagent は使わない。子は分割ペインの Claude Code で、人から見える。最初の子は自分の下、2人目以降は直前の子の右に並ぶ。
- リポジトリを書き換える子には、git worktree で別のブランチと作業ディレクトリを作り、spawn_child の cwd に渡す。
- 重い計算（学習など）を同時に2つ以上走らせない。
- 作業を分ける前に whoami で深さと子の数の上限を確かめる。子の報告は inspect_agent で最後の返答を読む。追加の指示は新しい子に出す。
- 子から終わりの報告を受け取り、中身を確かめたら close_child で閉じる。手直しは、成果物のパスと直す点を task に書いて新しい子を作る。`;

const INSTRUCTIONS_OUTSIDE = "このセッションは Specter の外で動いているので、specter-agents のツールは使えない。";

const ownAtStart = IN_SPECTER ? findOwn() : null;

const server = new McpServer(
  { name: "specter-agents", version: "0.1.0" },
  { instructions: !IN_SPECTER ? INSTRUCTIONS_OUTSIDE : ownAtStart?.host === "grok" ? INSTRUCTIONS_GROK : INSTRUCTIONS_SPECTER },
);

if (IN_SPECTER) {
  server.registerTool("whoami", {
    title: "自分の位置を確かめる",
    description: ownAtStart?.host === "grok"
      ? "ツリーの中での自分の位置を返す。名前、深さと上限、親、系譜、任された仕事、子の一覧と状態、あと何人子を作れるか。作業を分ける前に呼ぶ。"
      : "ツリーの中での自分の位置を返す。名前（SendMessage の宛先）、深さと上限、親、系譜、任された仕事、子の一覧と状態、あと何人子を作れるか。作業を分ける前と、親に報告する前に呼ぶ。",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => {
    try {
      const self = resolveSelf();
      const reg = loadRegistry();
      const me = reg.agents[self.rec.sessionId];
      const sessions = liveSessions(self);
      const parent = me.parent ? reg.agents[me.parent] : undefined;
      const kids = me.children.map((id) => reg.agents[id]).filter(Boolean) as AgentRecord[];
      const kidLines = kids.map((k) => {
        const lv = liveness(k, sessions, self.terms);
        return `  - ${k.name} [${lv.state}]「${k.title}」${k.selfStatus ? ` 〔${k.selfStatus.state}: ${k.selfStatus.note}〕` : ""}`;
      });
      const live = kids.filter((k) => isLive(liveness(k, sessions, self.terms).state)).length;
      const canSpawn = me.depth + 1 > MAX_DEPTH ? 0 : Math.max(0, MAX_CHILDREN - live);
      const siblings = parent ? parent.children.filter((id) => id !== me.sessionId).map((id) => reg.agents[id]?.name).filter(Boolean) : [];
      return text([
        self.session.host === "grok"
          ? `名前: ${me.name}（ホスト: grok。子の報告は inspect_agent で読む）`
          : `名前: ${me.name}（SendMessage の宛先）`,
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
        `次に子を作ると: ${live === 0 ? "自分のペインの下に分割" : `直前の子 ${kids.filter((k) => isLive(liveness(k, sessions, self.terms).state)).at(-1)?.name} の右に分割`}`,
      ].filter(Boolean).join("\n"));
    } catch (e) { return fail(e); }
  });

  server.registerTool("spawn_child", {
    title: "子エージェントを分割ペインに起動する",
    description: ownAtStart?.host === "grok"
      ? "Specter の分割ペインに子の Claude Code を起動する。最初の子は自分の下、2人目以降は直前の子の右に並ぶ。子は task を最初の依頼として受け取ってすぐ動き出す。報告は inspect_agent で子の最後の返答を読む。追加の指示は新しい子に出す。自分のプロジェクトの外の依頼は、そのプロジェクトのディレクトリを cwd にして子に任せる。"
      : "Specter の分割ペインに子の Claude Code を起動する。最初の子は自分の下、2人目以降は直前の子の右に並ぶ。子は task を最初の依頼として受け取ってすぐ動き出す。返り値の名前が子の SendMessage の宛先。子は終わると SendMessage で報告してくる。互いに独立した仕事だけを分けること。自分のプロジェクトの外の依頼は、そのプロジェクトのディレクトリを cwd にして子に任せる（既存のセッションへ SendMessage で渡さない）。",
    inputSchema: {
      title: z.string().min(1).max(80).describe("子の仕事の短い見出し（ツリー表示に使う）"),
      task: z.string().min(1).describe("子への依頼文。子はこの会話を知らないので、目的・対象のファイル・終わりの条件・報告してほしい内容を全部書く"),
      name: z.string().optional().describe("子の名前（英数字・.・_・-）。省くと「自分の名前.番号」"),
      cwd: z.string().optional().describe("子の作業ディレクトリ。省くと自分と同じ"),
      permission_mode: z.enum(PERMISSION_MODES).optional().describe(
        ownAtStart?.host === "grok"
          ? "子の権限モード。省くと自分のモードを引き継ぐ"
          : "子の権限モード。省くと自分のモードを引き継ぐ（違うモードだと SendMessage が人の承認待ちで止まることがある）",
      ),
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
        self.session.host === "grok"
          ? `- 報告: 子は最後の返答に結論を書く。inspect_agent で「${rec.name}」を読む。読み終わったら close_child で閉じる。追加の指示は新しい子に出す。`
          : `- 宛先: SendMessage の to に "${rec.name}" を入れれば追加の指示を送れる。終わったら子から報告が届く。報告を確かめたら、すぐ close_child で閉じる。`,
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
      const sessions = liveSessions(self);
      const root = lineage(reg, reg.agents[self.rec.sessionId])[0];
      return text(renderTree(reg, root.sessionId, self.rec.sessionId, sessions, self.terms, !!a.include_closed));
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
      const sessions = liveSessions(self);
      const lv = liveness(r, sessions, self.terms);
      const t = summarizeClaudeTranscript(r.sessionId, a.tail ?? 15);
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
      const sessions = liveSessions(self);
      const closed = withRegistry((reg) => {
        const r = findByName(reg, a.name);
        if (!r) throw new Error(`「${a.name}」はツリーに無い`);
        if (!isDescendant(reg, self.rec.sessionId, r)) throw new Error(`「${a.name}」は自分の子孫ではないので閉じられない`);
        const liveKids = r.children.map((c) => reg.agents[c]).filter((c) => c && isLive(liveness(c, sessions, self.terms).state));
        if (liveKids.length && !a.recursive) {
          throw new Error(`「${a.name}」にはまだ動いている子がいる（${liveKids.map((c) => c!.name).join(", ")}）。まとめて閉じるなら recursive: true`);
        }
        const ids = [r, ...(a.recursive ? descendants(reg, r) : [])].map((x) => x.terminalId);
        const parentTerm = r.parent ? reg.agents[r.parent]?.terminalId : undefined;
        return { names: closeAgent(r, !!a.recursive, reg, sessions, self.terms), ids, parentTerm };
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
      if (!self.terms().some((t) => t.id === r.terminalId)) return fail(`「${a.name}」のペインはもう無い`);
      osa(`tell application id "${BUNDLE_ID}" to focus (first terminal whose id is ${asStr(r.terminalId)})`);
      return text(`${a.name} のペインにフォーカスした`);
    } catch (e) { return fail(e); }
  });
}

await server.connect(new StdioServerTransport());
