// ~/.specter/agents.json（親子ツリーの記録）を読み書きする。書くときは mkdir のロックで排他する。
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmdirSync, statSync } from "node:fs";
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

export const LOCK_WAIT_MS = 10000;

export function registryStore(stateDir: string, sleep: (ms: number) => void, lockWaitMs = LOCK_WAIT_MS) {
  const file = join(stateDir, "agents.json");
  const lockDir = join(stateDir, "agents.lock");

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

  return {
    file, lockDir,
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
