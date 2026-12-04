// ~/.specter/agents.json（親子ツリーの記録）を読み書きする。書くときは mkdir のロックで排他する。
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmdirSync, statSync } from "node:fs";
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
};
export type Registry = { version: 1; agents: Record<string, AgentRecord> };
export type SelfStatus = NonNullable<AgentRecord["selfStatus"]>;

export const LOCK_WAIT_MS = 10000;

export function registryStore(stateDir: string, sleep: (ms: number) => void, lockWaitMs = LOCK_WAIT_MS) {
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
      const deadline = Date.now() + lockWaitMs;
      for (;;) {
        try { mkdirSync(lockDir); break; }
        catch {
          if (Date.now() > deadline) throw new Error(`${lockDir} のロックが取れない（残っていれば消して）`);
          sleep(50);
        }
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
        try { rmdirSync(lockDir); } catch {}
      }
    },
  };
}

export type RegistryStore = ReturnType<typeof registryStore>;
