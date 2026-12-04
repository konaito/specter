// プロセスの親と引数。ホストの特定で使う。
import { spawnSync } from "node:child_process";

export function sh(cmd: string, args: string[], input?: string, timeoutMs = 20000): { ok: boolean; out: string; err: string; timedOut: boolean } {
  const r = spawnSync(cmd, args, { input, encoding: "utf8", timeout: timeoutMs });
  const timedOut = r.status === null && (r.signal === "SIGTERM" || (r.error as any)?.code === "ETIMEDOUT");
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim(), timedOut };
}

export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function parentPid(pid: number): number | null {
  const r = sh("/bin/ps", ["-o", "ppid=", "-p", String(pid)]);
  const next = Number(r.out);
  if (!r.ok || !next) return null;
  return next;
}

export function psArgs(pid: number): string {
  return sh("/bin/ps", ["-o", "args=", "-p", String(pid)]).out;
}

export function psComm(pid: number): string {
  return sh("/bin/ps", ["-o", "comm=", "-p", String(pid)]).out;
}

export function ttyOf(pid: number): string | null {
  const r = sh("/bin/ps", ["-o", "tty=", "-p", String(pid)]);
  if (!r.ok || !r.out || r.out.startsWith("?")) return null;
  return r.out.startsWith("/dev/") ? r.out : `/dev/${r.out}`;
}

// 祖先を start から maximum 段たどる。start 自身を含む。
export function ancestorPids(start: number, maximum = 8): number[] {
  const out: number[] = [];
  let pid = start;
  for (let i = 0; i < maximum && pid > 1; i++) {
    out.push(pid);
    const next = parentPid(pid);
    if (!next) break;
    pid = next;
  }
  return out;
}
