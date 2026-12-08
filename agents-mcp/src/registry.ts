// ~/.specter/agents.json（親子ツリーの記録）を読み書きする。書くときは mkdir のロックで排他する。
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { HostKind } from "./host.ts";

export type AgentRecord = {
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
  // 親の交代（core.ts の adopt）。どちらも任意のフィールドなので、知らない古い版の MCP は読み飛ばし、書き戻すときもそのまま残す。
  // adoptedBy: このセッションが終わった後、同じペインで開いたセッションが子を引き継いだ。引き継がれた記録には closedAt も付く
  adoptedBy?: string;
  // adoptedFrom: 同じペインの前のセッションから子を引き継いだ記録（古い順）
  adoptedFrom?: Adoption[];
};
export type Adoption = { sessionId: string; name: string; at: string; children: string[] };
export type Registry = { version: 1; agents: Record<string, AgentRecord> };
export type SelfStatus = NonNullable<AgentRecord["selfStatus"]>;

export const LOCK_WAIT_MS = 10000;

// ロックの持ち主は agents.lock/owner-<pid>-<token> というファイル名で表す。
// 落ちたプロセスのロックを奪うときは、持ち主のファイルを自分の名前に rename する。rename は1人しか勝てず、
// 判定してから rename するまでに別の待ち手が奪っていれば ENOENT になるので、生きている持ち主のロックは外さない。
const OWNER_RE = /^owner-(\d+)-/;

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

export type LockHooks = { beforeSteal?: () => void };

export function registryStore(stateDir: string, sleep: (ms: number) => void, lockWaitMs = LOCK_WAIT_MS, hooks: LockHooks = {}) {
  const file = join(stateDir, "agents.json");
  const lockDir = join(stateDir, "agents.lock");
  // set_status の状態はエージェントごとの小さなファイルに書く（agents.json は数 MB あり、書き直すと数十 ms かかる）。
  // 書くのはそのエージェントの MCP だけなのでロックは要らない。古い MCP が agents.json に書いた selfStatus とは、時刻の新しいほうを使う。
  const statusDir = join(stateDir, "status");

  // 読むだけの呼び出しのために、最後に読んだ（書いた）レジストリをファイルの同一性で覚えておく。
  // 書き込みは一時ファイルからの rename なので、書くたびに inode が変わる。inode・mtime・大きさが同じなら中身も同じとみなす。
  // 返すオブジェクトは共有なので、load の結果は書き換えない（書き換えは update の中だけ）。
  let cache: { key: string; reg: Registry } | null = null;
  const key = (): string | null => {
    try { const st = statSync(file, { bigint: true }); return `${st.ino}:${st.mtimeNs}:${st.size}`; }
    catch { return null; }
  };
  const parse = (): Registry => {
    if (!existsSync(file)) return { version: 1, agents: {} };
    try { return JSON.parse(readFileSync(file, "utf8")); }
    catch { throw new Error(`${file} が読めない。壊れていないか確かめて`); }
  };

  // 閉じたと分かったペインの id（1行に1つ、足すだけ）
  const goneFile = join(stateDir, "gone-terminals");
  let gone: Set<string> | null = null;
  const goneSet = () => (gone ??= new Set(existsSync(goneFile) ? readFileSync(goneFile, "utf8").split("\n").filter(Boolean) : []));

  const owners = (): string[] => { try { return readdirSync(lockDir).filter((n) => OWNER_RE.test(n)); } catch { return []; } };

  // ロックのディレクトリを作り、持ち主のファイルを書けたら取れた
  const tryLock = (me: string): boolean => {
    try { mkdirSync(lockDir); } catch { return false; }
    try { writeFileSync(join(lockDir, me), "", { flag: "wx" }); return true; }
    catch { try { rmdirSync(lockDir); } catch {} return false; }
  };

  // 持ち主のプロセスが終わっていれば、持ち主のファイルを自分の名前に rename して奪う。
  // 持ち主のファイルが無いロック（前の版の MCP が作ったもの、作った直後に落ちたもの）は、lockWaitMs より古ければ消す。
  // stolen: 奪えた。retry: 消せたか、もう無いか、奪い合いで持ち主が替わった（もう一度 mkdir から競う）。wait: 持ち主が生きている。
  const stealIfStale = (me: string): "stolen" | "retry" | "wait" => {
    const os = owners();
    if (os.length === 0) {
      let age = 0;
      try { age = Date.now() - statSync(lockDir).mtimeMs; } catch { return "retry"; } // もう無い
      if (age <= lockWaitMs) return "wait";
      hooks.beforeSteal?.();
      try { rmdirSync(lockDir); return "retry"; } catch { return "wait"; } // 空のときだけ消える
    }
    for (const o of os) {
      const pid = Number(OWNER_RE.exec(o)![1]);
      if (processAlive(pid)) return "wait";
      hooks.beforeSteal?.();
      try { renameSync(join(lockDir, o), join(lockDir, me)); return "stolen"; } catch { return "retry"; }
    }
    return "wait";
  };

  return {
    file, lockDir, statusDir,
    isGone(terminalId: string): boolean {
      if (goneSet().has(terminalId)) return true;
      gone = null; // ほかの MCP が足した分を読み直す
      return goneSet().has(terminalId);
    },
    addGone(terminalId: string): void {
      if (goneSet().has(terminalId)) return;
      goneSet().add(terminalId);
      mkdirSync(stateDir, { recursive: true });
      appendFileSync(goneFile, `${terminalId}\n`);
    },
    writeStatus(sessionId: string, st: SelfStatus): void {
      mkdirSync(statusDir, { recursive: true });
      const p = join(statusDir, `${sessionId}.json`);
      writeFileSync(`${p}.${process.pid}.tmp`, JSON.stringify(st));
      renameSync(`${p}.${process.pid}.tmp`, p);
    },
    statusOf(r: AgentRecord): SelfStatus | undefined {
      let f: SelfStatus | undefined;
      try { f = JSON.parse(readFileSync(join(statusDir, `${r.sessionId}.json`), "utf8")); } catch {}
      if (!f) return r.selfStatus;
      if (!r.selfStatus) return f;
      return Date.parse(r.selfStatus.at) > Date.parse(f.at) ? r.selfStatus : f;
    },
    load(): Registry {
      const k = key();
      if (k && cache?.key === k) return cache.reg;
      const reg = parse();
      // 読む前と後で同じファイルのときだけ覚える（読んでいる間に書き換わった分を取り違えない）
      if (k && key() === k) cache = { key: k, reg };
      return reg;
    },
    update<T>(fn: (reg: Registry) => T): T {
      mkdirSync(stateDir, { recursive: true });
      const me = `owner-${process.pid}-${randomUUID()}`;
      const mine = join(lockDir, me);
      const deadline = Date.now() + lockWaitMs;
      for (;;) {
        if (tryLock(me)) break;
        // 期限で諦める前に、持ち主が落ちていないかを見る
        const st = stealIfStale(me);
        if (st === "stolen") break;
        // 消せた、または奪い合いで持ち主が替わったときは、待たずに mkdir から取り直す
        if (st === "retry") continue;
        if (Date.now() > deadline) throw new Error(`${lockDir} のロックが取れない（${lockWaitMs / 1000}秒待った。持ち主: ${owners().join(", ") || "不明"}）`);
        sleep(50);
      }
      try {
        const reg = parse();
        const result = fn(reg);
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(reg, null, 2));
        renameSync(tmp, file);
        const k = key();
        cache = k ? { key: k, reg } : null;
        return result;
      } finally {
        // 自分の持ち主のファイルを消せたときだけ、ディレクトリを消す（奪われていたら相手のロックを残す）
        let ok = false;
        try { unlinkSync(mine); ok = true; } catch {}
        if (ok) try { rmdirSync(lockDir); } catch {}
      }
    },
  };
}

export type RegistryStore = ReturnType<typeof registryStore>;
