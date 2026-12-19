// specter-agents の道具の中身。Specter・プロセス・時計は World として外から渡す（本物は world.ts、テストは偽物）。
import { join } from "node:path";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import type { HostKind, PermissionMode, SessionInfo, TranscriptSummary } from "./host.ts";
import { withFromLine } from "./from-line.ts";
import { NotInSpecter } from "./pane.ts";
import { registryStore, type AgentRecord, type Registry } from "./registry.ts";

// 深さの上限の既定。人が開いたセッションが0、子が1、孫が2。~/.claude/CLAUDE.md の「委譲」で、ひ孫（3）は作らない
export const DEFAULT_MAX_DEPTH = 2;

export type Term = { id: string; tty: string; title: string };
export type Direction = "down" | "right";

export type World = {
  stateDir: string;
  maxDepth: number;
  maxChildren: number;
  inSpecter: boolean;
  // MCP を起動したエージェント。pid を覚えておけるように、前に見つけた pid を渡す
  findOwn(knownClaudePid: number | null): SessionInfo | null;
  sessions(): Map<string, SessionInfo>; // 生きている Claude のセッション
  terminals(): Term[]; // Specter のペイン一覧。起動していなければ NotInSpecter
  findPane(own: SessionInfo, terms: Term[]): { term: Term; tty: string };
  permissionMode(own: SessionInfo): PermissionMode;
  // anchor のペインを割り、新しいペインで command を動かし、そのタブの分割をそろえる。
  // span があれば、anchor と span のペインを全部含む最小の部分木を割る（Specter の split … spanning）。
  // 古い Specter.app が spanning を知らず anchor のペイン1枚だけを割ったときは narrowed を true にする
  split(p: { anchor: string; direction: Direction; cwd: string; command: string; span?: string[] }): { id: string; tty: string; equalized: boolean; narrowed?: boolean };
  // 引数に --session-id <sessionId> を持つプロセスの tty（Apple event を使わない）。split が投げた後に、子が起動していたかを見る（konaito/specter#5）
  launchedTty(sessionId: string): string | null;
  equalize(terminalId: string): boolean;
  closeTerminal(terminalId: string): void;
  focus(terminalId: string): void;
  childCommand(p: { sessionId: string; parentSessionId: string; name: string; mode: string; modelArg: string; sysFile: string; promptFile: string }): string;
  transcript(sessionId: string, tail: number): TranscriptSummary;
  nodeName(): string;
  pidAlive(pid: number): boolean;
  // そのプロセスの tty（Apple event を使わない。MCP の起動時の案内に使う）
  ttyOf(pid: number): string | null;
  kill(pid: number): void;
  now(): number;
  sleep(ms: number): void;
  uuid(): string;
};

// ---------- ツリーの純粋な関数 ----------

export const GONE_AFTER_MS = 60000;

export type Liveness = "busy" | "idle" | "shell" | "starting" | "exited" | "closed";

export function hostOf(r: AgentRecord): HostKind {
  return r.host ?? "claude";
}

export function liveness(r: AgentRecord, sessions: Map<string, SessionInfo>, paneAlive: (r: AgentRecord) => boolean, now: number): { state: Liveness; session?: SessionInfo } {
  const s = sessions.get(r.sessionId);
  if (s) {
    const st = (s.status ?? "idle") as Liveness;
    return { state: ["busy", "idle", "shell"].includes(st) ? st : "idle", session: s };
  }
  // セッションが無いときだけペインの有無を見る（ここで初めて Apple event を送る）
  if (!paneAlive(r)) return { state: "closed" };
  // ペインはあるがセッションが無い: 起動直後か、claude が終わってシェルに戻った
  if (r.closedAt === undefined && now - Date.parse(r.createdAt) < 30000) return { state: "starting" };
  return { state: "exited" };
}

export function isLive(st: Liveness) { return st !== "closed" && st !== "exited"; }

// 次の子の anchor にする、いちばん後の子。terminalId が空の子（split が投げた後に起動し、記録がまだ直っていない子）は、
// 割ると -1719 で落ちるので飛ばす（konaito/specter#5）
export function lastWithPane(liveKids: AgentRecord[]): AgentRecord | undefined {
  return liveKids.filter((c) => c.terminalId).at(-1);
}

// 引き継ぐ相手: 自分と同じペインで、自分と同じ親・同じ深さにいて、閉じていない Claude の記録のうち、セッションが終わっているもの。
// 同じ親・同じ深さに限るので、子を移しても深さ（I2）は変わらず、輪もできない。
// spawn の直後でセッションがまだ見えない子（starting）は除かない。そのペインで動いているのは呼び出した自分なので、起動中の子とは重ならない。
export function predecessors(reg: Registry, me: { sessionId: string; parent: string | null; depth: number }, terminalId: string,
  sessions: Map<string, SessionInfo>): AgentRecord[] {
  return Object.values(reg.agents)
    .filter((x) => x.terminalId === terminalId && x.sessionId !== me.sessionId && x.closedAt === undefined && hostOf(x) === "claude"
      && x.depth === me.depth && x.parent === me.parent
      && !sessions.has(x.sessionId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.sessionId.localeCompare(b.sessionId));
}

// me から見た r の続き柄（ツリー上の位置を自分基準で言う）
export function relation(reg: Registry, meId: string, r: AgentRecord): string {
  if (r.sessionId === meId) return "あなた";
  const me = reg.agents[meId];
  if (!me) return "";
  // 何段上にいるか（見つからなければ -1）
  const stepsUp = (from: AgentRecord, to: string): number => {
    let cur = from.parent ? reg.agents[from.parent] : undefined, n = 1;
    while (cur && n <= 64) { if (cur.sessionId === to) return n; cur = cur.parent ? reg.agents[cur.parent] : undefined; n++; }
    return -1;
  };
  const a = stepsUp(me, r.sessionId);
  if (a > 0) return a === 1 ? "親" : a === 2 ? "親の親" : `${a}代上`;
  const d = stepsUp(r, meId);
  if (d > 0) return d === 1 ? "子" : d === 2 ? "孫" : d === 3 ? "ひ孫" : `${d}代下`;
  if (me.parent && r.parent === me.parent) return "兄弟";
  if (me.parent && r.sessionId !== me.parent && reg.agents[me.parent]?.parent === r.parent && r.parent) return "親の兄弟";
  return "";
}

export function lineage(reg: Registry, r: AgentRecord): AgentRecord[] {
  const out: AgentRecord[] = [];
  let cur: AgentRecord | undefined = r;
  while (cur) { out.unshift(cur); cur = cur.parent ? reg.agents[cur.parent] : undefined; }
  return out;
}

// 名前から記録を引く。名前は /rename や人が開いたセッションで重なりうる（I6）ので、
// meId を渡すと、自分の子孫、自分、それ以外の順に探す。同じ順位の中では、閉じていないもの、新しいものを選ぶ。
export function findByName(reg: Registry, name: string, meId?: string): AgentRecord | undefined {
  const rank = (a: AgentRecord) => !meId ? 0 : isDescendant(reg, meId, a) ? 0 : a.sessionId === meId ? 1 : 2;
  const hits = Object.values(reg.agents).filter((a) => a.name === name);
  return hits.sort((a, b) => rank(a) - rank(b)
    || Number(a.closedAt !== undefined) - Number(b.closedAt !== undefined)
    || Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
}

export function isDescendant(reg: Registry, ancestorId: string, r: AgentRecord): boolean {
  let cur = r.parent ? reg.agents[r.parent] : undefined;
  while (cur) { if (cur.sessionId === ancestorId) return true; cur = cur.parent ? reg.agents[cur.parent] : undefined; }
  return false;
}

export function descendants(reg: Registry, r: AgentRecord): AgentRecord[] {
  return r.children.map((id) => reg.agents[id]).filter((c): c is AgentRecord => !!c).flatMap((c) => [c, ...descendants(reg, c)]);
}

export function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "child";
}

// sessionId の先頭8桁。名前が重なったときに、どのセッションかを人とエージェントが見分けるのに使う
export function sid8(sessionId: string): string {
  return sessionId.slice(0, 8);
}

// 同じ名前で動いている別のセッション。人が開いたセッションの名前は Claude Code が「ディレクトリ名-16進2桁」で付けるので、
// 同じディレクトリで開くと重なる（2026-12-07、~/Documents/meta の2つが meta-82 になった）。
// 記録の closedAt は根には付かないので、終わった根と重ならないように、動いているセッションだけを見る。
export function sameNameSessions(name: string, sessionId: string, sessions: Map<string, SessionInfo>): SessionInfo[] {
  return [...sessions.values()].filter((s) => s.name === name && s.sessionId !== sessionId);
}

// 子の名前。指定が無ければ「親の名前.番号」。使われていれば -2, -3 … を付ける。
// 親の名前が別の動いているセッションと重なっているとき（parentClash）は、「親の名前-親の sessionId の先頭8桁.番号」にする。
// -2 では、重なった2つの親のどちらの子かが名前から分からないため。
export function childName(requested: string | undefined, parent: AgentRecord, taken: Set<string>, parentClash = false): string {
  const base = parentClash ? `${safeName(parent.name)}-${sid8(parent.sessionId)}` : safeName(parent.name);
  let name = requested ? safeName(requested) : `${base}.${parent.children.length + 1}`;
  if (taken.has(name)) { let i = 2; while (taken.has(`${name}-${i}`)) i++; name = `${name}-${i}`; }
  return name;
}

function ago(ms: number | undefined, now: number): string {
  if (!ms) return "?";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}秒前`;
  if (s < 3600) return `${Math.round(s / 60)}分前`;
  return `${(s / 3600).toFixed(1)}時間前`;
}

export const WATCH_CHILDREN_RULE = "子は報告せずに止まることがある（API エラー、利用上限）。spawn_child の直後に SendMessage(to=<子の名前>, notify_when_idle: true) で購読する。購読は1回きりなので、通知（期限切れの知らせも含む）を受けたら inspect_agent で子を見る。子が動いて（busy）いれば購読し直す。子が idle のまま何かを待っているなら、いま購読するとすぐ通知が来るので購読しない。子に指示を送るときは message と notify_when_idle: true を同じ呼び出しで渡す。通知が来たら inspect_agent で、報告・利用上限・API エラーのどれかを見る。利用上限なら close_child で閉じて新しい子を立て、API エラーなら同じ子に SendMessage で続けさせる。";

export function spawnContactLines(name: string, parentHost: HostKind): string[] {
  if (parentHost === "grok") return [`- 報告: 子は最後の返答に結論を書く。inspect_agent で「${name}」を読む。読み終わったら close_child で閉じる。追加の指示は新しい子に出す。`];
  return [
    `- 宛先: SendMessage の to に "${name}" を入れる。`,
    `- 見張り: 子は報告せずに止まることがある（API エラー、利用上限）。いますぐ SendMessage(to="${name}", notify_when_idle: true) で購読する。子が次に idle になるか終わると、[Cross-session idle notice] が1回届く。`,
    `- 通知が来たら: inspect_agent で「${name}」を読み、報告・利用上限・API エラーのどれかを見る。報告なら中身を確かめて、すぐ close_child で閉じる。利用上限なら close_child で閉じ、進んだところを task に書いて新しい子を立てる。API エラーなら同じ子に SendMessage で続けさせる。`,
    `- 購読し直す: 購読は1回きり。通知（期限切れの知らせも含む）を受けたら inspect_agent で子を見る。子が動いて（busy）いれば購読し直す。子が idle のまま何かを待っているなら、いま購読するとすぐ通知が来るので購読しない。子に指示を送るときは message と notify_when_idle: true を同じ呼び出しで渡す。`,
  ];
}

export function childSystemPrompt(p: {
  name: string; parentName: string; parentHost: HostKind; lineagePath: string; depth: number; maxDepth: number; title: string; cwd: string;
  parentSessionId?: string;
}): string {
  // 親の名前は重なりうるので、親の sessionId の先頭8桁を添える（from 行の8文字と同じ）
  const sid = p.parentSessionId ? `sessionId ${sid8(p.parentSessionId)}…、` : "";
  const parentLine = p.parentHost === "grok"
    ? `- 親: ${p.parentName}（Grok。SendMessage では届かない）`
    : `- 親: ${p.parentName}（${sid}SendMessage の宛先）`;
  const reportLine = p.parentHost === "grok"
    ? `- 終わったとき、詰まったとき、判断が要るときは、最後の返答の1行目に結論を書く。親は Grok なので SendMessage は使わない。`
    : `- 終わったとき、詰まったとき、判断が要るときは、SendMessage で親「${p.parentName}」に報告する。1行目に結論を書く。親は会話の記録も読めるが、報告がなければ終わったと分からない。`;
  return `# Specter の子エージェントとしての立場
あなたは Specter（Ghostty の改名版ターミナル）の分割ペインで動く Claude Code「${p.name}」です。人もこのペインを見ています。
${parentLine}
- 系譜: ${p.lineagePath}
- 深さ: ${p.depth} / 上限 ${p.maxDepth}
- 任された仕事: ${p.title}
- 作業ディレクトリ: ${p.cwd}

## 守ること
${reportLine}
- 最初の文の1行目に「from agent:<ノード>/<親の ID の先頭8文字>/specter via <ノード>」があれば、Claude Town と ccn が親子をたどるための行。この行があっても、報告のしかたは上のとおりで変わらない。
- 進み具合が変わったら set_status で状態を残す（working / blocked / waiting / done）。ツリーを見る全員に見える。
- さらに分担するときは、Agent ツールではなく specter-agents の spawn_child を使う。分割ペインに子が起動し、人から見える。深さの上限を超えては作れない。分けるのは互いに独立した仕事だけにする。
- ${WATCH_CHILDREN_RULE}
- 自分が作った子は、子から終わりの報告を受け取り、中身を確かめたら、その返答の中で close_child で閉じる。手直しに使うかもしれないという理由で開けたままにしない。手直しが要るときは、成果物のパスと直す点を task に書いて新しい子を作る。
- 親から頼まれていない範囲には手を広げない。権限で断られた操作を、ほかのエージェントに代わりにやらせない。
`;
}

// 子の最初の文。1行目に from 行を付ける。task が / で始まるときと、親の ID の先頭8文字が16進でないときは付かない。
export function childPrompt(task: string, parent: AgentRecord, node: string): string {
  const report = hostOf(parent) === "grok"
    ? "終わったら最後の返答の1行目に結論を書く。SendMessage は使わない。"
    : `終わったら SendMessage で ${parent.name} に報告して`;
  return withFromLine(`${task}\n\n（親 ${parent.name} からの依頼。${report}）\n`, parent.sessionId, node);
}

// ---------- 道具 ----------

export type Self = { rec: AgentRecord; session: SessionInfo; terms: () => Term[] };
export type SpawnArgs = { title: string; task: string; name?: string; cwd?: string; permission_mode?: PermissionMode; model?: string };

export function createCore(w: World) {
  const store = registryStore(w.stateDir, w.sleep);
  const RUN_DIR = join(w.stateDir, "run");
  const MAX_DEPTH = w.maxDepth;
  const MAX_CHILDREN = w.maxChildren;

  // 自分（MCP を起動した claude）の pid。見つけたら覚え、次からはその pid のセッションファイルだけを読み直す。
  let ownClaudePid: number | null = null;
  const findOwn = (): SessionInfo | null => {
    const s = w.findOwn(ownClaudePid);
    ownClaudePid = s?.host === "claude" ? s.pid : null;
    return s;
  };

  // ペインの特定と権限モードは、自分の pid ごとに1回だけ求める（ペインも起動時の引数も pid が生きている間は変わらない）。
  let paneCache: { pid: number; host: HostKind; termId: string; tty: string; permissionMode: PermissionMode } | null = null;

  const lazyTerms = (initial?: Term[]): () => Term[] => {
    let t = initial;
    return () => (t ??= w.terminals());
  };

  // 自分のペインと権限モードを求めて覚える。求めたときに取ったペイン一覧も返す
  function pane(own: SessionInfo): Term[] | undefined {
    if (paneCache && paneCache.pid === own.pid && paneCache.host === own.host) return undefined;
    const terminals = w.terminals();
    const { term, tty } = w.findPane(own, terminals);
    paneCache = { pid: own.pid, host: own.host, termId: term.id, tty, permissionMode: w.permissionMode(own) };
    return terminals;
  }

  // 起動直後に、自分とペインを先に求めておく（最初の道具の待ちを減らす）。レジストリには書かない
  function warm(): void {
    if (!w.inSpecter) return;
    const own = findOwn();
    if (own) pane(own);
    store.load();
  }

  function resolveSelf(): Self {
    if (!w.inSpecter) throw new NotInSpecter("このセッションは Specter の中で動いていない。分割ペインの操作は Specter の中でだけ使える");
    const own = findOwn();
    if (!own) throw new Error("この MCP を起動したエージェントのセッションが見つからない（claude の ~/.claude/sessions も、grok の開いているセッションファイルも無かった）");
    const terms = lazyTerms(pane(own));
    const { termId, tty, permissionMode } = paneCache!;

    // 記録が今の状態と同じで、引き継ぐ相手もいなければ、ロックを取って書き直さない
    const reg0 = store.load();
    const cur = reg0.agents[own.sessionId];
    // 引き継ぐ相手の候補（同じペインで閉じていない別の Claude の記録）がいるときだけ、生きているセッションを読む
    const paneMates = own.host === "claude" && Object.values(reg0.agents).some((x) => x.terminalId === termId && x.sessionId !== own.sessionId && x.closedAt === undefined && hostOf(x) === "claude");
    const sessions = paneMates ? w.sessions() : undefined;
    const now = w.now();
    if (cur && cur.closedAt === undefined && cur.host === own.host && cur.terminalId === termId && cur.tty === tty
      && (!own.name || cur.name === own.name)
      && !(sessions && toAdopt(reg0, cur, termId, sessions, now).length)) {
      return { rec: structuredClone(cur), session: own, terms };
    }
    // 子の数の上限を見るのにペインの一覧が要るので、ロックの外で先に取っておく
    if (sessions) terms();

    const rec = store.update((reg) => {
      let r = reg.agents[own.sessionId];
      if (!r) {
        // MCP から起動されていないセッション。
        // 自分のペインに閉じていない別の記録があれば、そのペインのエージェントの fork か、そのペインで人が開き直したセッション（I4）。
        // 深さの上限をすり抜けないように、そのエージェントと同じ親・同じ深さに登録する（記録が複数あれば、いちばん深いもの）。
        // 無ければ、人が開いたセッションとしてツリーの根にする。
        const owner = Object.values(reg.agents)
          .filter((x) => x.terminalId === termId && x.closedAt === undefined && x.sessionId !== own.sessionId)
          .sort((a, b) => b.depth - a.depth)[0];
        const parent = owner?.parent ? reg.agents[owner.parent] : undefined;
        r = {
          sessionId: own.sessionId, name: own.name ?? (owner ? `${owner.name}.fork` : "root"), parent: parent ? parent.sessionId : null, children: [],
          depth: parent ? parent.depth + 1 : 0, terminalId: termId, tty,
          title: owner ? `（${owner.name} のペインで始まったセッション）` : "（人が開いたセッション）", task: "",
          cwd: own.cwd, permissionMode, host: own.host, createdAt: new Date(w.now()).toISOString(),
        };
        reg.agents[r.sessionId] = r;
        parent?.children.push(r.sessionId);
      }
      // 名前は /rename で変わりうるので、今の名前に合わせる
      if (own.name) r.name = own.name;
      r.host = own.host;
      r.terminalId = termId;
      r.tty = tty;
      delete r.closedAt;
      if (sessions) adopt(reg, r, termId, sessions, terms, now);
      return structuredClone(r);
    });
    return { rec, session: own, terms };
  }

  // 親の交代（2026-12-02 meta-d8→meta-a1、2026-12-08 meta-7e9fa97b→meta-213b0bae）。
  // ペインの claude が利用上限などで終わり、同じペインで人が別の sessionId のセッションを開くと、前の持ち主の子孫が宙に浮く。
  // 前の持ち主のセッションが終わっているときだけ、その子を自分の子に移す（生きていれば fork なので I4 のまま何もしない）。
  // 移すので、どの子も2つの親の children に同時には入らない。前の持ち主には closedAt と adoptedBy を付ける。
  // 前の持ち主が後で claude --resume で戻っても子は戻らない。戻ったセッションがこの記録と同じペインに来て、
  // そのとき自分（引き継いだ側）が終わっていれば、同じ規則で引き継ぎ返す。
  // 子の数の上限（I5）を超えるときは、その相手からは移さない（whoami で知らせる）。
  // 子は system prompt に前の親の名前を持っているので、新しい宛先は人か新しい親が SendMessage で知らせる。MCP からは送れない。
  let notice: string | null = null;
  // 上限で断った相手と時刻。断った相手は閉じないので、覚えておかないと道具を呼ぶたびにロックを取って agents.json を書き直す。
  // close_child で枠が空いたとき（refused を空にする）か、REFUSE_RETRY_MS が過ぎたときに、もう一度試す。
  const refused = new Map<string, number>();
  const REFUSE_RETRY_MS = 60000;
  const toAdopt = (reg: Registry, r: AgentRecord, termId: string, sessions: Map<string, SessionInfo>, now: number) =>
    predecessors(reg, r, termId, sessions).filter((p) => !(refused.has(p.sessionId) && now - refused.get(p.sessionId)! < REFUSE_RETRY_MS));
  function adopt(reg: Registry, r: AgentRecord, termId: string, sessions: Map<string, SessionInfo>, terms: () => Term[], now: number): void {
    const at = new Date(now).toISOString();
    for (const p of toAdopt(reg, r, termId, sessions, now)) {
      const union = [...new Set([...r.children, ...p.children])];
      if (slotKids({ ...r, children: union }, reg, sessions, terms).kids.length > MAX_CHILDREN) {
        // 案内は最初に断ったときだけ出す
        if (!refused.has(p.sessionId)) notice = `前のセッション ${p.name}（sessionId ${sid8(p.sessionId)}…）の子を引き継ぐと、子の数の上限（${MAX_CHILDREN}）を超えるので引き継がなかった。終わった子を close_child で閉じてから、もう一度道具を呼ぶと引き継ぐ。`;
        refused.set(p.sessionId, now);
        continue;
      }
      refused.delete(p.sessionId);
      const moved = p.children.filter((id) => reg.agents[id]);
      for (const id of moved) {
        reg.agents[id].parent = r.sessionId;
        if (!r.children.includes(id)) r.children.push(id);
      }
      p.children = [];
      p.closedAt = at;
      p.adoptedBy = r.sessionId;
      (r.adoptedFrom ??= []).push({ sessionId: p.sessionId, name: p.name, at, children: moved });
      delete r.adoptedBy;
      notice = adoptionLines(reg, r, sessions, terms).join("\n") || null;
    }
  }

  // whoami と最初の道具の返り値に出す引き継ぎの案内
  function adoptionLines(reg: Registry, me: AgentRecord, sessions: Map<string, SessionInfo>, terms: () => Term[]): string[] {
    const out: string[] = [];
    for (const a of me.adoptedFrom ?? []) {
      const live = a.children.map((id) => reg.agents[id])
        .filter((c): c is AgentRecord => !!c && c.parent === me.sessionId && isLive(lv(c, sessions, terms).state));
      if (!live.length) continue;
      out.push(`引き継ぎ: 同じペインの前のセッション ${a.name}（sessionId ${sid8(a.sessionId)}…）が終わっていたので、その子 ${a.children.length}人を自分の子として引き継いだ（孫はその下のまま）。`
        + `子はまだ親を ${a.name} だと思っているので、SendMessage で「親は ${me.name}（sessionId ${sid8(me.sessionId)}…）に替わった。報告はこちらへ」と知らせる（MCP からは送れない）。知らせる相手: ${live.map((c) => c.name).join(", ")}`);
    }
    const by = me.adoptedBy ? reg.agents[me.adoptedBy] : undefined;
    if (by) out.push(`引き継がれた: このセッションが終わっている間に、同じペインで開いた ${by.name}（sessionId ${sid8(by.sessionId)}…）が子を引き継いだ。いまの子の親は ${by.name}。`);
    return out;
  }

  // 最初の道具の返り値に付ける案内を1回だけ渡す
  function takeNotice(): string | null { const n = notice; notice = null; return n; }

  // MCP の起動時（道具が呼ばれる前）に、このペインに引き継ぐべき前のセッションの子孫がいるかを、Apple event を使わずに見る。
  // ペインは tty で見る（tty は閉じたペインのものが使い回されうるので「かもしれない」と書き、確かめは whoami に任せる）。書き込まない。
  function startupHint(own: SessionInfo): string | null {
    if (own.host !== "claude") return null;
    const tty = w.ttyOf(own.pid);
    if (!tty) return null;
    const reg = store.load();
    if (reg.agents[own.sessionId]?.children.length) return null;
    const cands = Object.values(reg.agents).filter((x) => x.tty === tty && x.sessionId !== own.sessionId && x.closedAt === undefined && hostOf(x) === "claude" && x.children.length);
    if (!cands.length) return null;
    const sessions = w.sessions();
    for (const p of cands) {
      if (sessions.has(p.sessionId)) continue;
      const live = p.children.map((id) => reg.agents[id]).filter((c) => c && c.closedAt === undefined && sessions.has(c.sessionId)).map((c) => c!.name);
      if (!live.length) continue;
      return `注意: このペイン（${tty}）で前に動いていたセッション ${p.name}（sessionId ${sid8(p.sessionId)}…）は終わっていて、その子 ${live.join(", ")} がまだ動いている。`
        + `最初に specter-agents の whoami を呼ぶ（ToolSearch で select:mcp__specter-agents__whoami）と、同じペインなら、その子孫を自分の子として引き継ぐ。引き継いだら whoami の案内どおり、SendMessage で子に新しい親の名前を知らせる。`;
    }
    return null;
  }

  // 生きているセッション。Claude の子に加え、今の Grok 親がいれば idle として入れる。
  function liveSessions(self: Self): Map<string, SessionInfo> {
    const map = w.sessions();
    if (self.session.host === "grok" && w.pidAlive(self.session.pid)) {
      map.set(self.session.sessionId, { ...self.session, status: "idle" });
    }
    return map;
  }

  // close_child で閉じてから GONE_AFTER_MS より後に一覧に無いペインは、もう現れない（ペインの id は surface ごとの UUID）。
  // 覚えておき、次からは Specter に聞かない。ほかの MCP にも分かるようにファイルにも足す。
  // 閉じた直後は、Close Terminal の undo（undo-timeout、既定5秒）で同じ surface が戻りうるので覚えない。
  // closedAt の無い記録は、別のペインで起動し直して terminalId が変わることがあるので覚えない。
  const paneAlive = (terms: () => Term[]) => (r: AgentRecord): boolean => {
    if (!r.terminalId) return false; // spawn が予約したが、まだ（あるいはついに）ペインを割っていない記録
    const settled = r.closedAt !== undefined && w.now() - Date.parse(r.closedAt) > GONE_AFTER_MS;
    if (settled && store.isGone(r.terminalId)) return false;
    const alive = terms().some((t) => t.id === r.terminalId);
    if (!alive && settled) store.addGone(r.terminalId);
    return alive;
  };
  const lv = (r: AgentRecord, sessions: Map<string, SessionInfo>, terms: () => Term[]) => liveness(r, sessions, paneAlive(terms), w.now());
  // closedAt があってセッションの無い記録は closed か exited で、どちらも動いておらず上限にも数えない。
  // ペインの有無（osascript）を聞かずに決まるので、spawn の前に聞かない（konaito/specter#7）
  const closedWithoutSession = (r: AgentRecord, sessions: Map<string, SessionInfo>) => r.closedAt !== undefined && !sessions.has(r.sessionId);

  // 子の数の上限に数える子（I5）。動いている子に加え、claude が終わってもペインが残っていて close_child していない子も数える。
  // そのペインで人が claude -r すると動いている子に戻るので、spawn のときに空きとみなすと、起こしたときに上限を超える。
  // 同じペインに記録が2つあれば（fork、I4）、ペインの数で数える。
  function slotKids(me: AgentRecord, reg: Registry, sessions: Map<string, SessionInfo>, terms: () => Term[]): { kids: AgentRecord[]; idle: AgentRecord[] } {
    const kids: AgentRecord[] = [], idle: AgentRecord[] = [];
    const panes = new Set<string>();
    for (const id of me.children) {
      const c = reg.agents[id];
      if (!c || closedWithoutSession(c, sessions)) continue;
      const st = lv(c, sessions, terms).state;
      if (!(isLive(st) || (st === "exited" && c.closedAt === undefined))) continue;
      if (panes.has(c.terminalId)) continue;
      panes.add(c.terminalId);
      kids.push(c);
      if (!isLive(st)) idle.push(c);
    }
    return { kids, idle };
  }

  function whoami(): string {
    const self = resolveSelf();
    const reg = store.load();
    const me = reg.agents[self.rec.sessionId];
    const sessions = liveSessions(self);
    const parent = me.parent ? reg.agents[me.parent] : undefined;
    const kids = me.children.map((id) => reg.agents[id]).filter(Boolean) as AgentRecord[];
    const states = kids.map((k) => lv(k, sessions, self.terms).state);
    // 子の下に、閉じていない孫を1段だけ字下げして出す（自分から見た位置関係）
    const adopted = new Set((me.adoptedFrom ?? []).flatMap((a) => a.children));
    const kidLines = kids.flatMap((k, i) => {
      const st = store.statusOf(k);
      const from = adopted.has(k.sessionId) ? `（${me.adoptedFrom!.find((a) => a.children.includes(k.sessionId))!.name} から引き継いだ）` : "";
      const grands = k.children.map((id) => reg.agents[id]).filter((g): g is AgentRecord => !!g && g.closedAt === undefined)
        .map((g) => `      └ 孫 ${g.name} [${lv(g, sessions, self.terms).state}]「${g.title}」`);
      return [`  - ${k.name} [${states[i]}]「${k.title}」${from}${st ? ` 〔${st.state}: ${st.note}〕` : ""}`, ...grands];
    });
    const adoption = adoptionLines(reg, me, sessions, self.terms);
    const liveKids = kids.filter((_, i) => isLive(states[i]));
    const live = liveKids.length;
    const nextAnchor = lastWithPane(liveKids);
    const slots = slotKids(me, reg, sessions, self.terms);
    const canSpawn = me.depth + 1 > MAX_DEPTH ? 0 : Math.max(0, MAX_CHILDREN - slots.kids.length);
    const myStatus = store.statusOf(me);
    const siblings = parent ? parent.children.filter((id) => id !== me.sessionId).map((id) => reg.agents[id]?.name).filter(Boolean) : [];
    const clash = sameNameSessions(me.name, me.sessionId, sessions);
    return [
      self.session.host === "grok"
        ? `名前: ${me.name}（ホスト: grok。子の報告は inspect_agent で読む）`
        : `名前: ${me.name}（SendMessage の宛先）`,
      clash.length
        ? `注意: 同じ名前「${me.name}」のセッションがほかにも動いている（${clash.map((s) => `sessionId ${sid8(s.sessionId)}…`).join(", ")}）。自分の sessionId: ${sid8(me.sessionId)}…。名前だけでは宛先を見分けられないので、子の名前と依頼文には自分の sessionId の先頭8桁を入れる`
        : "",
      ...adoption,
      `役割: ${me.parent ? "子エージェント" : "根（人が開いたセッション）"}`,
      `系譜: ${lineage(reg, me).map((x) => x.name).join(" › ")}`,
      `深さ: ${me.depth} / 上限 ${MAX_DEPTH}`,
      `親: ${parent ? `${parent.name}（sessionId ${sid8(parent.sessionId)}…、報告先）` : "なし（人が親）"}`,
      siblings.length ? `兄弟: ${siblings.join(", ")}` : "兄弟: なし",
      `任された仕事: ${me.title || "-"}`,
      me.task ? `依頼文:\n${me.task}` : "",
      `自分の状態: ${self.session.status ?? "?"}${myStatus ? ` 〔${myStatus.state}: ${myStatus.note}〕` : ""}`,
      `権限モード（子に引き継ぐ既定値）: ${me.permissionMode}`,
      `子（${kids.length}人、動いているのは${live}人）:`,
      ...(kidLines.length ? kidLines : ["  なし"]),
      `あと作れる子: ${canSpawn}人${me.depth + 1 > MAX_DEPTH ? "（深さの上限なので作れない）" : slots.idle.length ? `（claude が終わってペインが残っている子 ${slots.idle.map((c) => c.name).join(", ")} も数えている。close_child で閉じると空く）` : ""}`,
      `次に子を作ると: ${nextAnchor ? `直前の子 ${nextAnchor.name} の右に分割` : "自分のペインの下に分割"}`,
    ].filter(Boolean).join("\n");
  }

  // r の子孫（閉じていない記録）のうち、いまペインがあるものの terminalId。r 自身のペインは含めない。
  // ペインの一覧は osascript なので、候補があるときだけ取る（konaito/specter#7）
  function descendantPanes(reg: Registry, r: AgentRecord, terms: () => Term[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>([r.sessionId]);
    let present: Set<string> | undefined;
    const isPresent = (id: string) => (present ??= new Set(terms().map((t) => t.id))).has(id);
    const walk = (x: AgentRecord) => {
      for (const id of x.children) {
        const c = reg.agents[id];
        if (!c || seen.has(id)) continue;
        seen.add(id);
        if (c.closedAt === undefined && c.terminalId && c.terminalId !== r.terminalId && !out.includes(c.terminalId) && isPresent(c.terminalId)) out.push(c.terminalId);
        walk(c);
      }
    };
    walk(r);
    return out;
  }

  function spawnChild(self: Self, a: SpawnArgs) {
    const sessions = liveSessions(self);
    const reg0 = store.load();
    const me = reg0.agents[self.rec.sessionId];

    if (me.depth + 1 > MAX_DEPTH) {
      throw new Error(`深さの上限（${MAX_DEPTH}）に達している。自分は深さ ${me.depth}。子は作れないので、自分でやるか親に返して`);
    }
    const liveKids = me.children
      .map((id) => reg0.agents[id])
      .filter((c): c is AgentRecord => !!c && !closedWithoutSession(c, sessions) && isLive(lv(c, sessions, self.terms).state));
    const slots = slotKids(me, reg0, sessions, self.terms);
    if (slots.kids.length >= MAX_CHILDREN) {
      const idle = slots.idle.length ? `claude が終わってペインが残っている子（${slots.idle.map((c) => c.name).join(", ")}）も、claude -r で戻りうるので数えている。` : "";
      throw new Error(`同時に動かせる子の上限（${MAX_CHILDREN}）に達している。${idle}終わった子を close_child で閉じてから作って`);
    }

    // 配置の規則: 最初の子は自分の下、2人目以降は直前の子の右。
    // 割るのは anchor のペイン1枚ではなく、anchor とその子孫のペインをまとめた範囲（span）。
    // こうすると各子が1つの列を持ち、孫はその親の列の中に並ぶ。孫を兄弟より先に作っても、兄弟は孫ごとの列の右に入る。
    const prev = lastWithPane(liveKids);
    const anchor = prev ?? me;
    const direction: Direction = prev ? "right" : "down";
    const span = descendantPanes(reg0, anchor, self.terms);

    const cwd = a.cwd ?? self.session.cwd;
    if (!existsSync(cwd)) throw new Error(`作業ディレクトリが無い: ${cwd}`);
    const mode: PermissionMode = a.permission_mode ?? (me.permissionMode as PermissionMode) ?? "default";
    const sessionId = w.uuid();

    // 名前はロックの中で決め、ペインを割る前に記録を予約する（I6）。
    // ロックの外で空きを見ると、別の親が同じ名前で同時に spawn したときに両方が同じ名前になる。
    // 予約した記録は terminalId が空なので、ペインを割るまでは closed に見える。
    const liveNames = [...sessions.values()].map((s) => s.name ?? "");
    const parentClash = sameNameSessions(me.name, me.sessionId, sessions).length > 0;
    const rec = store.update((reg) => {
      const parent = reg.agents[me.sessionId];
      const taken = new Set<string>([...Object.values(reg.agents).map((x) => x.name), ...liveNames]);
      const r: AgentRecord = {
        sessionId, name: childName(a.name, parent, taken, parentClash), parent: me.sessionId, children: [], depth: me.depth + 1, terminalId: "", tty: "",
        title: a.title, task: a.task, cwd, permissionMode: mode, host: "claude", createdAt: new Date(w.now()).toISOString(),
      };
      reg.agents[sessionId] = r;
      parent.children.push(sessionId);
      return structuredClone(r);
    });
    const name = rec.name;

    const lin = lineage(reg0, me).map((x) => x.name);
    const runDir = join(RUN_DIR, sessionId);
    mkdirSync(runDir, { recursive: true });
    const sysFile = join(runDir, "system.md");
    const promptFile = join(runDir, "prompt.md");
    writeFileSync(sysFile, childSystemPrompt({
      name, parentName: me.name, parentSessionId: me.sessionId, parentHost: hostOf(me), lineagePath: [...lin, name].join(" › "), depth: me.depth + 1, maxDepth: MAX_DEPTH, title: a.title, cwd,
    }));
    writeFileSync(promptFile, childPrompt(a.task, me, w.nodeName()));

    const modelArg = a.model ? ` --model ${safeName(a.model)}` : "";
    const inner = w.childCommand({ sessionId, parentSessionId: me.sessionId, name, mode, modelArg, sysFile, promptFile });
    const command = `/bin/zsh -lc '${inner}'`;

    // 直前の子のペインを半分に割るので、そのままだと子の幅が 4:2:1:1 になる。
    // 分割の直後に equalize_splits でタブ全体の比率を葉の数に合わせ、子の列を等幅にする。
    let split: ReturnType<World["split"]>;
    let recovered: string | undefined;
    try {
      split = w.split({ anchor: anchor.terminalId, direction, cwd, command, ...(span.length ? { span } : {}) });
    } catch (e) {
      const found = e instanceof NotInSpecter ? null : launchedPane(sessionId);
      if (!found) {
        // 割れなかった予約は閉じた記録として残す（記録は消さない）
        store.update((reg) => { const r = reg.agents[sessionId]; if (r) r.closedAt = new Date(w.now()).toISOString(); });
        throw e;
      }
      // 幅そろえは、まだ応答しない Specter にもう一度 osascript を送ることになるので試さない
      split = { ...found, equalized: false };
      recovered = e instanceof Error ? e.message : String(e);
    }
    const { id: terminalId, tty, equalized } = split;
    const narrowed = split.narrowed === true;
    rec.terminalId = terminalId;
    rec.tty = tty;
    store.update((reg) => {
      const r = reg.agents[sessionId];
      if (r) { r.terminalId = terminalId; r.tty = tty; }
    });

    // 起動を待つ（セッションファイルが出るまで）。20秒まで待つ。間隔を細かくして、セッションが出た直後に返す
    let started = false;
    for (let i = 0; i < 400; i++) {
      if (w.sessions().has(sessionId)) { started = true; break; }
      w.sleep(50);
    }
    return { rec, anchor, direction, started, equalized, span, narrowed, recovered };
  }

  // split が時間切れなどで投げても、Specter がペインを割って子のコマンドを起こしていることがある（konaito/specter#5、2026-12-11 iwate-lean）。
  // 探す途中で投げたとき（Specter がまだ応答しないなど）は見つからなかったことにして、呼び出し側が元のエラーを返す
  function launchedPane(sessionId: string): { id: string; tty: string } | null {
    try {
      const tty = w.launchedTty(sessionId);
      if (!tty) return null;
      const term = w.terminals().find((t) => t.tty === tty);
      return term ? { id: term.id, tty } : null;
    } catch { return null; }
  }

  // 閉じたペインの分の幅は隣が引き取るだけなので、子が残っていると幅が偏る
  // （4列の2列目を閉じると 1/4・3/8・3/8）。閉じたペインが消えるのを待ってから、残ったペインで equalize_splits を呼ぶ。
  function equalizeAfterClose(closedTerminalIds: string[], targets: string[]): boolean {
    let terms: Term[] = [];
    for (let i = 0; i < 20; i++) {
      terms = w.terminals();
      if (!terms.some((t) => closedTerminalIds.includes(t.id))) break;
      w.sleep(100);
    }
    // 閉じたペインが消えないうちにそろえても意味がないので、そろえたとは言わない
    if (terms.some((t) => closedTerminalIds.includes(t.id))) return false;
    const target = targets.find((id) => terms.some((t) => t.id === id));
    if (!target) return false;
    try { return w.equalize(target); } catch { return false; }
  }

  // 閉じる相手を、子孫から先に並べる（recursive のとき、もう閉じた子孫は飛ばす）
  function closeOrder(target: AgentRecord, recursive: boolean, reg: Registry): AgentRecord[] {
    const out: AgentRecord[] = [];
    if (recursive) {
      for (const cid of target.children) {
        const c = reg.agents[cid];
        if (c && !c.closedAt) out.push(...closeOrder(c, true, reg));
      }
    }
    out.push(target);
    return out;
  }

  function closeChild(a: { name: string; recursive?: boolean }): string {
    const self = resolveSelf();
    const sessions = liveSessions(self);
    // 1. 確かめて、閉じる相手を決める。読むだけなのでロックは取らない
    const reg = store.load();
    const r = findByName(reg, a.name, self.rec.sessionId);
    if (!r) throw new Error(`「${a.name}」はツリーに無い`);
    if (!isDescendant(reg, self.rec.sessionId, r)) throw new Error(`「${a.name}」は自分の子孫ではないので閉じられない`);
    const liveKids = r.children.map((c) => reg.agents[c]).filter((c) => c && isLive(lv(c, sessions, self.terms).state));
    if (liveKids.length && !a.recursive) {
      throw new Error(`「${a.name}」にはまだ動いている子がいる（${liveKids.map((c) => c!.name).join(", ")}）。まとめて閉じるなら recursive: true`);
    }
    const targets = closeOrder(r, !!a.recursive, reg).map((x) => ({ sessionId: x.sessionId, name: x.name, terminalId: x.terminalId }));
    const ids = [r, ...(a.recursive ? descendants(reg, r) : [])].map((x) => x.terminalId);
    const parentTerm = r.parent ? reg.agents[r.parent]?.terminalId : undefined;

    // 2. claude を終わらせてペインを閉じる。kill の待ちと osascript は長くかかりうるので、ロックの外で行う（I7）。
    // SIGTERM を全員に送ってから、まとめて3秒まで待つ。間隔を細かくして、全員が終わった直後に次へ進む
    const pids = targets.map((t) => sessions.get(t.sessionId)?.pid).filter((p): p is number => p !== undefined && w.pidAlive(p));
    for (const pid of pids) { try { w.kill(pid); } catch {} }
    for (let i = 0; i < 150 && pids.some((p) => w.pidAlive(p)); i++) w.sleep(20);
    for (const t of targets) {
      if (self.terms().some((x) => x.id === t.terminalId)) {
        try { w.closeTerminal(t.terminalId); } catch {}
      }
    }

    // 3. 閉じたことだけを、ロックの中で sessionId を指して書く
    const at = new Date(w.now()).toISOString();
    store.update((reg) => { for (const t of targets) { const x = reg.agents[t.sessionId]; if (x) x.closedAt = at; } });
    refused.clear(); // 枠が空いたので、上限で断った引き継ぎをもう一度試す
    const closed = { names: targets.map((t) => t.name), ids, parentTerm };
    // 閉じた子の親のペイン（無ければ自分のペイン）があるタブの幅をそろえる
    const equalized = equalizeAfterClose(closed.ids, [closed.parentTerm, self.rec.terminalId].filter((x): x is string => !!x));
    return `閉じた: ${closed.names.join(", ")}${equalized ? "（残ったペインの幅をそろえた）" : ""}`;
  }

  function renderTree(reg: Registry, rootId: string, meId: string, sessions: Map<string, SessionInfo>, terms: () => Term[], showClosed: boolean): string {
    const lines: string[] = [];
    const walk = (id: string, prefix: string, last: boolean, isRoot: boolean) => {
      const r = reg.agents[id];
      if (!r) return;
      const l = lv(r, sessions, terms);
      if (!showClosed && !isRoot && (l.state === "closed")) return;
      const ss = store.statusOf(r);
      const st = ss ? ` 〔${ss.state}: ${ss.note}・${ago(Date.parse(ss.at), w.now())}〕` : "";
      // 自分から見た続き柄（親、兄弟、子、孫など）を添える
      const rel = relation(reg, meId, r);
      const you = id === meId ? "  ← あなた" : rel ? `  （あなたの${rel}）` : "";
      const head = isRoot ? "" : prefix + (last ? "└─ " : "├─ ");
      lines.push(`${head}${r.name} [${l.state}] 深さ${r.depth}「${r.title || "-"}」${st}${you}`);
      const kids = r.children.filter((c) => reg.agents[c] && (showClosed || lv(reg.agents[c], sessions, terms).state !== "closed"));
      kids.forEach((c, i) => walk(c, isRoot ? "" : prefix + (last ? "   " : "│  "), i === kids.length - 1, false));
    };
    walk(rootId, "", true, true);
    return lines.join("\n");
  }

  function listTree(a: { include_closed?: boolean }): string {
    const self = resolveSelf();
    const reg = store.load();
    const sessions = liveSessions(self);
    const root = lineage(reg, reg.agents[self.rec.sessionId])[0];
    return renderTree(reg, root.sessionId, self.rec.sessionId, sessions, self.terms, !!a.include_closed);
  }

  function inspectAgent(a: { name: string; tail?: number }): string {
    const self = resolveSelf();
    const reg = store.load();
    const r = findByName(reg, a.name, self.rec.sessionId);
    if (!r) throw new Error(`「${a.name}」はツリーに無い。list_tree で名前を確かめて`);
    const sessions = liveSessions(self);
    const l = lv(r, sessions, self.terms);
    const t = w.transcript(r.sessionId, a.tail ?? 15);
    const ss = store.statusOf(r);
    const rel = r.sessionId === self.rec.sessionId ? "自分" : isDescendant(reg, self.rec.sessionId, r) ? "子孫" : "子孫ではない";
    return [
      `${r.name} [${l.state}]（${rel}）深さ${r.depth}「${r.title}」`,
      `親: ${r.parent ? reg.agents[r.parent]?.name : "なし"} / 子: ${r.children.map((c) => reg.agents[c]?.name).filter(Boolean).join(", ") || "なし"}`,
      ss ? `本人の申告: ${ss.state}: ${ss.note}（${ago(Date.parse(ss.at), w.now())}）` : "本人の申告: なし",
      `最後の動き: ${t.lastAt ? ago(Date.parse(t.lastAt), w.now()) : "記録なし"} / 終えたターン数: ${t.turns}`,
      t.path ? `会話記録: ${t.path}` : "会話記録: まだ無い",
      "",
      ...(t.lines.length ? t.lines : ["（記録なし）"]),
    ].join("\n");
  }

  function setStatus(a: { state: string; note: string }): string {
    const self = resolveSelf();
    store.writeStatus(self.rec.sessionId, { state: a.state, note: a.note, at: new Date(w.now()).toISOString() });
    return `状態を残した: ${a.state}: ${a.note}`;
  }

  function focusAgent(a: { name: string }): string {
    const self = resolveSelf();
    const r = findByName(store.load(), a.name, self.rec.sessionId);
    if (!r) throw new Error(`「${a.name}」はツリーに無い`);
    if (!self.terms().some((t) => t.id === r.terminalId)) throw new Error(`「${a.name}」のペインはもう無い`);
    w.focus(r.terminalId);
    return `${a.name} のペインにフォーカスした`;
  }

  return { store, warm, resolveSelf, whoami, spawnChild, closeChild, listTree, inspectAgent, setStatus, focusAgent, findOwn, takeNotice, startupHint };
}

export type Core = ReturnType<typeof createCore>;
