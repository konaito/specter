// 本物の World。Specter は AppleScript（osascript）で、セッションは Claude / Grok のファイルとプロセスで扱う。
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { claudeChildCommand, claudePermissionMode, claudeSessionByPid, findOwnClaude, readClaudeSessions, summarizeClaudeTranscript } from "./claude-host.ts";
import { findOwnGrok, grokPermissionModeOf } from "./grok-host.ts";
import { readNodeName } from "./from-line.ts";
import { launchedTty, pidAlive, sh, ttyOf } from "./proc.ts";
import { NotInSpecter, findPane } from "./pane.ts";
import { DEFAULT_MAX_DEPTH, type Direction, type Term, type World } from "./core.ts";

export const BUNDLE_ID = "jp.fybe.specter";

export function inSpecterEnv(env: Record<string, string | undefined> = process.env): boolean {
  return (env.GHOSTTY_BIN_DIR ?? "").includes("Specter.app") || env.__CFBundleIdentifier === BUNDLE_ID;
}

// ---------- AppleScript ----------
// tell application の中の tab と linefeed は、Specter の「タブ」クラスなどと解釈される（931f7e5）。区切り文字は tell の外で作る。

export function asStr(s: string): string {
  return '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

const tellSpecter = (bundleId: string) => `tell application id "${bundleId}"`;

// 起動の確認と一覧を1回の osascript で行う。プロパティは「every terminal」へ一括で聞く
// （1枚ずつ聞くとペインの数×3回の Apple event になり、26枚で約1.3秒かかっていた）。
// 3つのリストは別々の Apple event なので、その間にペインが増減すると長さがずれる。そのときは MISMATCH を返し、呼び出し側が取り直す。
// 1枚閉じて1枚開くと長さは合ったまま id と tty の組がずれるので、最後に id をもう一度聞いて5つ目に付け、
// 最初の id と食い違えば parseTerminals が MISMATCH にする。ペインの id は surface ごとの UUID なので、開いたペインは必ず新しい id になる。
// 区切りは制御文字にする（ペインの名前にはカンマや改行が入りうる）。項目の間は US（31）、リストの間は RS（30）。
export function terminalsScript(bundleId = BUNDLE_ID): string {
  return `set US to character id 31
set RS to character id 30
if not (application id "${bundleId}" is running) then return "NOT_RUNNING"
${tellSpecter(bundleId)}
  set ids to id of every terminal
  set ttys to tty of every terminal
  set nms to name of every terminal
  set ids2 to id of every terminal
end tell
if ((count of ids) is not (count of ttys)) or ((count of ids) is not (count of nms)) then return "MISMATCH"
set AppleScript's text item delimiters to US
return ((count of ids) as text) & RS & (ids as text) & RS & (ttys as text) & RS & (nms as text) & RS & (ids2 as text)`;
}

export function parseTerminals(out: string): Term[] | "MISMATCH" {
  if (out === "MISMATCH") return "MISMATCH";
  const [n, ids = "", ttys = "", names = "", ids2] = out.split("\u001e");
  const count = Number(n);
  if (!Number.isInteger(count)) throw new Error(`Specter のペインの一覧が読めない: ${out.slice(0, 200)}`);
  // 最後に聞き直した id が無いか、最初の id と違えば、聞いている間にペインが入れ替わった
  if (ids2 !== ids) return "MISMATCH";
  if (count === 0) return [];
  const idL = ids.split("\u001f"), ttyL = ttys.split("\u001f"), nmL = names.split("\u001f");
  if (idL.length !== count || ttyL.length !== count || nmL.length !== count) return "MISMATCH";
  return idL.map((id, i) => ({ id, tty: ttyL[i], title: nmL[i] }));
}

// 分割して新しいペインでコマンドを動かし、続けて equalize_splits でタブの分割をそろえる（3dff95e）。失敗しても子の起動は止めない。
// span があれば `spanning` で、anchor と span のペインを全部含む最小の部分木を割る。span のペインは1枚ずつ try で探し、
// 一覧を取った後に閉じたペインは飛ばす（1枚消えただけで spawn を落とさない）。span が無いときの文は前と同じ。
export function splitScript(p: { anchor: string; direction: Direction; cwd: string; command: string; span?: string[] }, bundleId = BUNDLE_ID): string {
  const span = p.span ?? [];
  const spanLines = span.length
    ? "  set sp to {}\n" + span.map((id) => `  try\n    set end of sp to (first terminal whose id is ${asStr(id)})\n  end try\n`).join("")
    : "";
  return `set TB to character id 9
${tellSpecter(bundleId)}
  set t to first terminal whose id is ${asStr(p.anchor)}
${spanLines}  set cfg to new surface configuration
  set initial working directory of cfg to ${asStr(p.cwd)}
  set command of cfg to ${asStr(p.command)}
  set c to split t direction ${p.direction}${span.length ? " spanning sp" : ""} with configuration cfg
  set eq to false
  try
    set eq to perform action "equalize_splits" on c
  end try
  return (id of c) & TB & (tty of c) & TB & (eq as text)
end tell`;
}

// 1枚のペインへの1行の命令（equalize_splits、close、focus）
const onTerminal = (verb: string) => (terminalId: string, bundleId = BUNDLE_ID) =>
  `${tellSpecter(bundleId)} to ${verb} (first terminal whose id is ${asStr(terminalId)})`;
export const equalizeScript = onTerminal('perform action "equalize_splits" on');
export const closeScript = onTerminal("close");
export const focusScript = onTerminal("focus");

// split の本体。run は osascript（テストでは偽物）。
// spanning を知らない古い Specter.app では、文のコンパイルで構文エラー（-2741 など）になり、何も割られていない。
// そのときだけ spanning なしで anchor のペイン1枚を割り直し、narrowed を返す。実行時のエラーは割り直さない。
export function splitWith(p: Parameters<World["split"]>[0], run: (script: string) => string, bundleId = BUNDLE_ID): ReturnType<World["split"]> {
  let out: string;
  let narrowed = false;
  try {
    out = run(splitScript(p, bundleId));
  } catch (e) {
    if (!p.span?.length || !isSyntaxError(e)) throw e;
    out = run(splitScript({ ...p, span: [] }, bundleId));
    narrowed = true;
  }
  const [id, tty, eq] = out.split("\t");
  return { id, tty, equalized: eq === "true", narrowed };
}

// tell application は起動していない Specter を立ち上げてしまうので、tell の外で先に確かめる
export function splitIfRunning(p: Parameters<World["split"]>[0], run: (script: string) => string, bundleId = BUNDLE_ID): ReturnType<World["split"]> {
  return splitWith(p, (script) => {
    const out = run(`if not (application id "${bundleId}" is running) then return "NOT_RUNNING"\n${script}`);
    if (out === "NOT_RUNNING") throw new NotInSpecter("Specter が起動していない");
    return out;
  }, bundleId);
}

// 文のコンパイルで落ちた（何も実行されていない）。文言は osascript と osacompile、言語で変わるので、番号で見る。
// -2740 は errOSASyntaxError、-2741 は errOSASyntaxTypeError。-2753（未定義の変数）などの実行時のエラーは含めない。
// 例: "68:77: syntax error: …が見つかりました。 (-2741)"、"…:11: error: Expected end of line, etc. but found identifier. (-2741)"
export function isSyntaxError(e: unknown): boolean {
  return /\(-274[01]\)\s*$/m.test(e instanceof Error ? e.message : String(e));
}

export function osa(script: string, timeoutMs = 15000): string {
  const r = sh("/usr/bin/osascript", ["-"], script, timeoutMs);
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

function specterTerminals(): Term[] {
  for (let attempt = 0; attempt < 3; attempt++) {
    const out = osa(terminalsScript());
    if (out === "NOT_RUNNING") throw new NotInSpecter("Specter が起動していない");
    const t = parseTerminals(out);
    if (t !== "MISMATCH") return t;
  }
  throw new Error("Specter のペインの一覧が3回とも食い違った（id・tty・名前の数が合わない）");
}

export function realWorld(env: Record<string, string | undefined> = process.env, run: (script: string) => string = osa): World {
  return {
    stateDir: env.SPECTER_AGENTS_STATE_DIR ?? join(homedir(), ".specter"),
    maxDepth: Number(env.SPECTER_AGENTS_MAX_DEPTH ?? DEFAULT_MAX_DEPTH),
    maxChildren: Number(env.SPECTER_AGENTS_MAX_CHILDREN ?? 4),
    inSpecter: inSpecterEnv(env),
    findOwn(known) {
      // 覚えた pid が生きていれば、そのセッションファイルだけを読み直す（/rename で名前が変わるので毎回読む）。
      // 祖先を ps でたどるのは、覚えた pid が消えたか、セッションファイルが無くなったときだけ。
      if (known !== null && process.ppid !== 1 && pidAlive(known)) {
        const s = claudeSessionByPid(known);
        if (s) return s;
      }
      return findOwnClaude(process.ppid) ?? findOwnGrok(process.ppid);
    },
    sessions: readClaudeSessions,
    terminals: specterTerminals,
    findPane: (own, terms) => findPane(own.host, own.pid, terms),
    permissionMode: (own) => own.host === "grok" ? grokPermissionModeOf(own.pid) : claudePermissionMode(own.pid),
    split: (p) => splitIfRunning(p, run),
    launchedTty,
    equalize: (id) => osa(equalizeScript(id)) === "true",
    closeTerminal: (id) => { osa(closeScript(id)); },
    focus: (id) => { osa(focusScript(id)); },
    childCommand: claudeChildCommand,
    transcript: summarizeClaudeTranscript,
    nodeName: readNodeName,
    pidAlive,
    ttyOf,
    kill: (pid) => process.kill(pid, "SIGTERM"),
    now: Date.now,
    sleep: (ms) => Bun.sleepSync(ms),
    uuid: randomUUID,
  };
}
