#!/usr/bin/env bun
// 起動直後の1回目の呼び出しを測る（子は起動してすぐ whoami を1回呼ぶので、実際に多いのはこちら）。
// 使い方: bun run bench/mcp-cold.ts --label A=<index.ts> --label B=<index.ts> [--runs 7] [--delay ms] [--tool whoami] [--registry <agents.json>] [--out <file.json>]
// サイドは交互（A, B, B, A, …）。毎回サーバーを立て直し、レジストリの写しも毎回作り直す。本物の ~/.specter には書かない。
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, homedir, loadavg } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const labels: { label: string; entry: string }[] = [];
const extras: string[] = []; // 状態のディレクトリに一緒に置くファイル（例: 前の MCP が残した gone-terminals）
let runs = 7, delay = 0, tool = "whoami", out = "", registry = join(homedir(), ".specter", "agents.json");
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--label") { const [l, e] = argv[++i].split("="); labels.push({ label: l, entry: e }); }
  else if (a === "--runs") runs = Number(argv[++i]);
  else if (a === "--tool") tool = argv[++i];
  else if (a === "--out") out = argv[++i];
  else if (a === "--registry") registry = argv[++i];
  else if (a === "--delay") delay = Number(argv[++i]);
  else if (a === "--extra") extras.push(argv[++i]);
}
const args: Record<string, Record<string, unknown>> = { whoami: {}, list_tree: {}, set_status: { state: "working", note: "bench" } };

type Row = { side: string; run: number; connectMs: number; firstMs: number; secondMs: number; error: boolean; head: string; load1: number };
const rows: Row[] = [];
for (let run = 0; run < runs; run++) {
  const order = run % 2 === 0 ? labels : [...labels].reverse();
  for (const { label, entry } of order) {
    const stateDir = mkdtempSync(join(tmpdir(), `sa-cold-${label}-`));
    copyFileSync(registry, join(stateDir, "agents.json"));
    for (const e of extras) copyFileSync(e, join(stateDir, e.split("/").pop()!));
    const env = { ...process.env, SPECTER_AGENTS_STATE_DIR: stateDir } as Record<string, string>;
    const client = new Client({ name: "sa-cold", version: "0" });
    const t0 = performance.now();
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ["run", entry], env, stderr: "inherit" }));
    // 子は起動から最初の whoami までにモデルの思考が入る。その間をまねて待つ（既定 0）
    if (delay) await Bun.sleep(delay);
    const t1 = performance.now();
    const r: any = await client.callTool({ name: tool, arguments: args[tool] ?? {} });
    const t2 = performance.now();
    await client.callTool({ name: tool, arguments: args[tool] ?? {} });
    const t3 = performance.now();
    await client.close();
    rmSync(stateDir, { recursive: true, force: true });
    const head = String(r.content?.[0]?.text ?? "").split("\n")[0].slice(0, 80);
    rows.push({ side: label, run, connectMs: t1 - t0, firstMs: t2 - t1, secondMs: t3 - t2, error: !!r.isError, head, load1: loadavg()[0] });
  }
}
const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
for (const { label } of labels) {
  const rs = rows.filter((r) => r.side === label);
  const f = rs.map((r) => r.firstMs), c = rs.map((r) => r.connectMs), s2 = rs.map((r) => r.secondMs);
  console.log(`${label} ${tool} delay=${delay}: first median ${med(f).toFixed(1)} ms [${Math.min(...f).toFixed(1)}–${Math.max(...f).toFixed(1)}] | second ${med(s2).toFixed(1)} ms | connect ${med(c).toFixed(0)} ms | errors ${rs.filter((r) => r.error).length}/${rs.length} | head「${rs[0].head}」`);
}
console.log(`load1 during runs: ${Math.min(...rows.map((r) => r.load1)).toFixed(0)}–${Math.max(...rows.map((r) => r.load1)).toFixed(0)}`);
if (out) writeFileSync(out, JSON.stringify({ labels, runs, delay, tool, registry, rows }, null, 2));
process.exit(0);
