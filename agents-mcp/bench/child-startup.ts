#!/usr/bin/env bun
// spawn_child の子のペインで動くコマンド（/bin/zsh -lc 'exec env … cam auto … claude'）の起動を、Specter を使わず PTY の中で測る。
//
//   bun run bench/child-startup.ts --src <agents-mcp のディレクトリ> --runs 7 --out <dir> [--cwd <子の作業ディレクトリ>]
//
// - 子のコマンドは --src の claudeChildCommand で作り、依頼文の引数（最後の "$(cat <prompt.md>)"）だけを外す。
//   依頼文を渡すと claude が API を呼び、SessionEnd の hook が会話の記録を外へ書くため（2026-12-18、親の条件）。
// - 区間: PTY を開いてから zsh が -c の文を始めるまで（zsh -l）、そこから claude の実行ファイルに exec するまで（env と cam auto）、
//   そこからセッションファイル（~/.claude/sessions/<pid>.json）が出るまで、そこから入力欄が出るまで。
//   zsh から claude までは exec の連なりで pid が変わらないので、その pid の実行ファイルのパスが変わる時刻を proc_pidpath で見る。
// - 入力欄が出たら（または 30 秒たったら）その pid に SIGTERM を送り、SessionEnd の hook が走るようにする。kill -9 は使わない。
// - 終わった後に、その sessionId の会話記録、~/.claude/sessions、~/.family-computing/state が残っていないかを数える（消さない）。
import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { randomUUID, createHash } from "node:crypto";

const { values } = parseArgs({ options: {
  src: { type: "string" }, runs: { type: "string" }, out: { type: "string" }, cwd: { type: "string" },
  "env-from": { type: "string" }, login: { type: "boolean" }, mode: { type: "string" }, "system-from": { type: "string" },
} });
const src = resolve(values.src ?? ".");
const runs = Number(values.runs ?? 7);
const out = values.out ?? "";
if (!out) throw new Error("--out が要る");
mkdirSync(out, { recursive: true });
const cwd = values.cwd ?? process.cwd();

const { claudeChildCommand } = await import(join(src, "src", "claude-host.ts"));

// --env-from <Specter.app の pid>: ペインは Specter.app の環境（launchd 由来の最小限）に、ターミナルの変数を足して始まる
const paneEnv = (pid: string): Record<string, string> => {
  const r = Bun.spawnSync(["/bin/ps", "-wwE", "-o", "command=", "-p", pid]);
  const env: Record<string, string> = {};
  let last = "";
  for (const tok of r.stdout.toString().trim().split(" ")) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(tok);
    if (m) { env[m[1]] = m[2]; last = m[1]; } else if (last) env[last] += ` ${tok}`;
  }
  if (!env.HOME || !env.PATH) throw new Error(`pid ${pid} の環境が読めない`);
  for (const [k, v] of Object.entries(process.env)) if (/^(TERM|TERM_PROGRAM|TERM_PROGRAM_VERSION|COLORTERM|TERMINFO|GHOSTTY_.*)$/.test(k) && v) env[k] = v;
  return env;
};
const baseEnv = values["env-from"] ? paneEnv(values["env-from"]) : process.env as Record<string, string>;

const libproc = dlopen("/usr/lib/libproc.dylib", {
  proc_pidpath: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
});
const pathBuf = new Uint8Array(4096);
const exePath = (pid: number): string | null => {
  const n = libproc.symbols.proc_pidpath(pid, ptr(pathBuf), pathBuf.length);
  return n > 0 ? new TextDecoder().decode(pathBuf.subarray(0, n)) : null;
};

const HOME = homedir();
const SESSIONS = join(HOME, ".claude", "sessions");
const PROJECTS = join(HOME, ".claude", "projects");
const FC_STATE = join(HOME, ".family-computing", "state");
const CAM = join(HOME, ".cam", "bin", "cam");
const epochMs = () => performance.timeOrigin + performance.now();
const camHash = () => { try { return createHash("sha1").update(readFileSync(CAM)).digest("hex").slice(0, 12); } catch { return "none"; } };

type Row = {
  run: number; sessionId: string; pid: number; cam: string;
  zsh: number; camAuto: number; claudeToFile: number; fileToPrompt: number | null; total: number;
  started: boolean; promptSeen: boolean; exited: boolean; exitMs: number; leftovers: string[]; exes: string;
};
const rows: Row[] = [];
const work = mkdtempSync(join(tmpdir(), "i7-child-"));

for (let run = 1; run <= runs; run++) {
  const sessionId = randomUUID();
  const runDir = join(work, sessionId);
  mkdirSync(runDir);
  const sysFile = join(runDir, "system.md");
  const promptFile = join(runDir, "prompt.md");
  writeFileSync(sysFile, values["system-from"] ? readFileSync(values["system-from"], "utf8") : "計測用のセッション。何もしない。\n");
  writeFileSync(promptFile, "");
  const full: string = claudeChildCommand({ sessionId, parentSessionId: "00000000-0000-0000-0000-000000000000", name: `i7bench-${run}-${sessionId.slice(0, 4)}`, mode: values.mode ?? "plan", modelArg: "", sysFile, promptFile });
  const promptArg = ` "$(cat ${promptFile})"`;
  if (!full.endsWith(promptArg) || full.split(promptArg).length !== 2) throw new Error(`依頼文の引数が見つからない（想定外の形なので止める）: ${full}`);
  const inner = full.slice(0, -promptArg.length);
  const marker = join(runDir, "zsh");
  const cmd = `zmodload zsh/datetime; print -r -- "$$ $EPOCHREALTIME" > ${marker}; ${inner}`;
  if (cmd.includes("'")) throw new Error("コマンドに一重引用符が入った");

  const known = new Set(existsSync(SESSIONS) ? readdirSync(SESSIONS) : []);
  let output = "";
  let promptAt: number | null = null;
  const t0 = epochMs();
  const argv = values.login
    ? ["/usr/bin/login", "-flp", baseEnv.USER ?? process.env.USER!, "/bin/bash", "--noprofile", "--norc", "-c", `exec -l /bin/zsh -lc '${cmd}'`]
    : ["/bin/zsh", "-lc", cmd];
  const proc = Bun.spawn(argv, {
    cwd,
    env: baseEnv,
    terminal: { cols: 160, rows: 48, data(_t: unknown, d: Uint8Array) { output += new TextDecoder().decode(d); if (promptAt === null && /for shortcuts|\? for|❯/.test(output)) promptAt = epochMs(); } },
  } as any);

  let pid = 0, zshAt = 0, claudeAt = 0, fileAt = 0, startedAt = 0;
  const exes: string[] = [];
  let lastExe = "";
  const deadline = t0 + 30000;
  while (epochMs() < deadline) {
    if (!pid && existsSync(marker)) {
      const [p, ts] = readFileSync(marker, "utf8").trim().split(" ");
      pid = Number(p); zshAt = Number(ts) * 1000;
    }
    if (pid) {
      const e = exePath(pid);
      if (e && lastExe !== e) { lastExe = e; exes.push(`${(epochMs() - t0).toFixed(0)}:${e.replace(HOME, "~")}`); }
      if (e && !claudeAt && /\/claude\/versions\//.test(e)) claudeAt = epochMs();
    }
    if (!fileAt && existsSync(SESSIONS)) {
      for (const f of readdirSync(SESSIONS)) {
        if (known.has(f) || !/^\d+\.json$/.test(f)) continue;
        try {
          const s = JSON.parse(readFileSync(join(SESSIONS, f), "utf8"));
          if (s.sessionId === sessionId) { fileAt = epochMs(); startedAt = s.startedAt; }
        } catch {}
      }
    }
    if (fileAt && promptAt !== null) break;
    await Bun.sleep(2);
  }

  // SessionEnd の hook が走るように SIGTERM で止める
  const tk = epochMs();
  if (pid) { try { process.kill(pid, "SIGTERM"); } catch {} }
  const exited = await Promise.race([proc.exited.then(() => true), Bun.sleep(20000).then(() => false)]);
  const exitMs = epochMs() - tk;
  writeFileSync(join(out, `run${run}.pty.txt`), output);

  // 残りを数える（消さない）
  await Bun.sleep(1500);
  const leftovers: string[] = [];
  if (pid && existsSync(join(SESSIONS, `${pid}.json`))) leftovers.push(`sessions/${pid}.json`);
  if (existsSync(join(FC_STATE, `${sessionId}.json`))) leftovers.push(`family-computing/state/${sessionId}.json`);
  for (const d of existsSync(PROJECTS) ? readdirSync(PROJECTS) : []) {
    const p = join(PROJECTS, d, `${sessionId}.jsonl`);
    if (existsSync(p)) leftovers.push(`projects/${d}/${sessionId}.jsonl (${statSync(p).size}B)`);
  }

  const r: Row = {
    run, sessionId, pid, cam: camHash(),
    zsh: zshAt - t0, camAuto: claudeAt - zshAt, claudeToFile: fileAt - claudeAt, fileToPrompt: promptAt !== null && fileAt ? promptAt - fileAt : null,
    total: fileAt - t0, started: fileAt > 0, promptSeen: promptAt !== null, exited, exitMs, leftovers, exes: exes.join(" → "),
  };
  rows.push(r);
  console.error(`run ${run}: zsh ${r.zsh.toFixed(0)} cam ${r.camAuto.toFixed(0)} claude→file ${r.claudeToFile.toFixed(0)} file→prompt ${r.fileToPrompt?.toFixed(0) ?? "-"} total ${r.total.toFixed(0)} ms started=${r.started} exited=${exited} (${exitMs.toFixed(0)} ms) startedAt-claude ${(startedAt - claudeAt).toFixed(0)} leftovers=${leftovers.length}`);
  await Bun.sleep(1000);
}

const stat = (xs: number[]) => {
  const a = xs.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  return a.length ? { median: a[a.length >> 1], min: a[0], max: a.at(-1)!, n: a.length } : null;
};
const keys = ["zsh", "camAuto", "claudeToFile", "fileToPrompt", "total"] as const;
const summary = Object.fromEntries(keys.map((k) => [k, stat(rows.map((r) => r[k] as number))]));
const failures = rows.filter((r) => !r.started || !r.exited).length;
writeFileSync(join(out, "child-startup.json"), JSON.stringify({ src, cwd, runs, failures, summary, rows }, null, 2));
writeFileSync(join(out, "child-startup.tsv"), ["run\tsessionId\tpid\tcam\tzsh\tcamAuto\tclaudeToFile\tfileToPrompt\ttotal\tstarted\texited\texitMs\tleftovers\texes",
  ...rows.map((r) => [r.run, r.sessionId, r.pid, r.cam, r.zsh.toFixed(1), r.camAuto.toFixed(1), r.claudeToFile.toFixed(1), r.fileToPrompt?.toFixed(1) ?? "", r.total.toFixed(1), r.started, r.exited, r.exitMs.toFixed(0), r.leftovers.join(";"), r.exes].join("\t"))].join("\n") + "\n");
for (const k of keys) { const s = summary[k]; console.log(`${k.padEnd(13)} ${s ? `median ${s.median.toFixed(0)} ms range ${s.min.toFixed(0)}-${s.max.toFixed(0)} n=${s.n}` : "-"}`); }
console.log(`failures ${failures}, leftovers ${rows.reduce((n, r) => n + r.leftovers.length, 0)}`);
process.exit(failures ? 1 : 0);
