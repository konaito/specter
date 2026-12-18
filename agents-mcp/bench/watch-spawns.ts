#!/usr/bin/env bun
// 本物の spawn_child を、外から見るだけで区間に分ける。Apple event も画面の操作もしない。
//
//   bun run bench/watch-spawns.ts --specter-pid <Specter.app の pid> --minutes 30 --out <file.jsonl>
//
// Specter.app が login を fork したら、その login の子のシェルの pid を追い、実行ファイルのパスが変わる時刻
// （zsh → env → bash（cam）→ claude）と、~/.claude/sessions/<pid>.json が出る時刻を記録する。
// zsh から claude までは exec の連なりで pid が変わらないので、プロセスの開始時刻は sysctl、exec は proc_pidpath で見る。
// claude に exec してからセッションファイルが出るまでは、ps の stat と wchan を間引いて取り、tty への書き込みで止まっているかを見る。
// 子のコマンドに SPECTER_AGENT_SESSION が入っている login だけを spawn_child のものとして数える。
import { dlopen, FFIType, ptr } from "bun:ffi";
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { "specter-pid": { type: "string" }, minutes: { type: "string" }, out: { type: "string" } } });
const specterPid = Number(values["specter-pid"]);
const until = Date.now() + Number(values.minutes ?? 30) * 60000;
const out = values.out ?? "";
if (!specterPid || !out) throw new Error("--specter-pid と --out が要る");

const libproc = dlopen("/usr/lib/libproc.dylib", {
  proc_pidpath: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  proc_listchildpids: { args: [FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
});
const libc = dlopen("/usr/lib/libSystem.B.dylib", {
  sysctl: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
});
const pathBuf = new Uint8Array(4096);
const exePath = (pid: number): string | null => {
  const n = libproc.symbols.proc_pidpath(pid, ptr(pathBuf), pathBuf.length);
  return n > 0 ? new TextDecoder().decode(pathBuf.subarray(0, n)) : null;
};
const kidBuf = new Int32Array(4096);
const children = (pid: number): number[] => {
  const n = libproc.symbols.proc_listchildpids(pid, ptr(kidBuf), kidBuf.byteLength);
  return n > 0 ? [...kidBuf.subarray(0, n)].filter((p) => p > 0) : [];
};
const kinfo = new Uint8Array(1024);
const startMs = (pid: number): number | null => {
  const mib = new Int32Array([1, 14, 1, pid]);
  const size = new BigUint64Array([BigInt(kinfo.length)]);
  if (libc.symbols.sysctl(ptr(mib), 4, ptr(kinfo), ptr(size), null, 0n) !== 0 || size[0] === 0n) return null;
  const dv = new DataView(kinfo.buffer);
  return Number(dv.getBigInt64(0, true)) * 1000 + dv.getInt32(8, true) / 1000;
};
const psLine = (pid: number, fmt: string) => Bun.spawnSync(["/bin/ps", "-ww", "-o", `${fmt}=`, "-p", String(pid)]).stdout.toString().trim();

const SESSIONS = join(homedir(), ".claude", "sessions");
const RUN = join(homedir(), ".specter", "run");
const now = () => performance.timeOrigin + performance.now();

type Track = {
  login: number; loginStart: number; sessionId: string | null; shell: number | null; shellStart: number | null;
  execs: { at: number; path: string }[]; fileAt: number | null; startedAt: number | null; waits: Record<string, number>;
  lastSample: number; doneAt: number | null;
};
const seen = new Set<number>(children(specterPid));
const tracks: Track[] = [];
console.error(`watching Specter pid ${specterPid}, ${seen.size} existing children`);

while (Date.now() < until) {
  for (const p of children(specterPid)) {
    if (seen.has(p)) continue;
    const exe = exePath(p);
    if (!exe) continue;
    if (exe !== "/usr/bin/login") { if (now() - (startMs(p) ?? 0) > 2000) seen.add(p); continue; }
    seen.add(p);
    const loginStart = startMs(p);
    const args = psLine(p, "command");
    if (!loginStart) continue;
    const sid = /SPECTER_AGENT_SESSION=([0-9a-f-]{36})/.exec(args)?.[1] ?? null;
    if (!sid) continue;
    tracks.push({ login: p, loginStart, sessionId: sid, shell: null, shellStart: null, execs: [], fileAt: null, startedAt: null, waits: {}, lastSample: 0, doneAt: null });
    console.error(`spawn seen: login ${p} session ${sid}`);
  }
  for (const t of tracks) {
    if (t.doneAt) continue;
    if (!t.shell) {
      const k = children(t.login)[0];
      if (k) { t.shell = k; t.shellStart = startMs(k); }
    }
    if (t.shell) {
      const e = exePath(t.shell);
      if (e && t.execs.at(-1)?.path !== e) t.execs.push({ at: now(), path: e });
      const claudeIn = t.execs.some((x) => /\/claude\/versions\//.test(x.path));
      if (!t.fileAt && existsSync(join(SESSIONS, `${t.shell}.json`))) {
        t.fileAt = now();
        try { t.startedAt = JSON.parse(readFileSync(join(SESSIONS, `${t.shell}.json`), "utf8")).startedAt ?? null; } catch {}
      }
      if (claudeIn && !t.fileAt && now() - t.lastSample > 40) {
        t.lastSample = now();
        const w = psLine(t.shell, "stat,wchan").replace(/\s+/g, " ");
        t.waits[w] = (t.waits[w] ?? 0) + 1;
      }
    }
    if ((t.fileAt && now() - t.fileAt > 500) || now() - t.loginStart > 30000) {
      t.doneAt = now();
      const pm = t.sessionId ? join(RUN, t.sessionId, "prompt.md") : "";
      const splitStart = pm && existsSync(pm) ? statSync(pm).mtimeMs : null;
      const rel = (x: number | null) => x === null ? null : Math.round(x - t.loginStart);
      const firstExec = (re: RegExp) => t.execs.find((x) => re.test(x.path))?.at ?? null;
      const rec = {
        sessionId: t.sessionId, login: t.login, shell: t.shell,
        splitStartToLogin: splitStart === null ? null : Math.round(t.loginStart - splitStart),
        loginToShell: rel(t.shellStart), shellToEnv: t.shellStart && firstExec(/\/usr\/bin\/env$/) ? Math.round(firstExec(/\/usr\/bin\/env$/)! - t.shellStart) : null,
        envToClaude: firstExec(/\/usr\/bin\/env$/) && firstExec(/\/claude\/versions\//) ? Math.round(firstExec(/\/claude\/versions\//)! - firstExec(/\/usr\/bin\/env$/)!) : null,
        claudeToStartedAt: firstExec(/\/claude\/versions\//) && t.startedAt ? Math.round(t.startedAt - firstExec(/\/claude\/versions\//)!) : null,
        loginToStartedAt: t.startedAt ? Math.round(t.startedAt - t.loginStart) : null,
        execs: t.execs.map((x) => `${rel(x.at)}:${x.path.replace(homedir(), "~")}`),
        waitsWhileClaudeInit: t.waits,
      };
      appendFileSync(out, JSON.stringify(rec) + "\n");
      console.error(JSON.stringify(rec));
    }
  }
  await Bun.sleep(3);
}
