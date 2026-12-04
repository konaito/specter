#!/usr/bin/env bun
// specter-agents の MCP ツールの応答時間を、stdio の MCP クライアントから測る。
//
// 使い方:
//   bun run bench/mcp-latency.ts --label A=<index.ts> --label B=<index.ts> [--rounds 10] [--registry <agents.json>] [--out <file.json>]
//
// - 各サーバーは、--registry の写しを入れた一時ディレクトリを SPECTER_AGENTS_STATE_DIR にして起動する。
//   本物の ~/.specter/agents.json には書かない。
// - ツールは whoami、list_tree、set_status、inspect_agent を順に呼ぶ。spawn_child と close_child と focus_agent は呼ばない
//   （ペインが開く、フォーカスが動く）。
// - サイドは1ラウンドごとに交互に呼ぶ（A, B, A, B）。ウォームアップの1ラウンドは記録しない。
// - 失敗（isError）の数と、応答の1行目を数える。
// - このスクリプトは Specter のペインの中の claude の子孫として走らせる（自分の特定が祖先をたどるため）。
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const labels: { label: string; entry: string }[] = [];
let rounds = 10;
let registry = join(homedir(), ".specter", "agents.json");
let out = "";
let inspectName = "";
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--label") { const [l, e] = argv[++i].split("="); labels.push({ label: l, entry: e }); }
  else if (a === "--rounds") rounds = Number(argv[++i]);
  else if (a === "--registry") registry = argv[++i];
  else if (a === "--out") out = argv[++i];
  else if (a === "--inspect") inspectName = argv[++i];
}
if (!labels.length) throw new Error("--label NAME=path/to/index.ts を1つ以上");

type Side = { label: string; client: Client; stateDir: string };
const sides: Side[] = [];
for (const { label, entry } of labels) {
  const stateDir = mkdtempSync(join(tmpdir(), `sa-bench-${label}-`));
  copyFileSync(registry, join(stateDir, "agents.json"));
  const env = { ...process.env, SPECTER_AGENTS_STATE_DIR: stateDir } as Record<string, string>;
  const transport = new StdioClientTransport({ command: process.execPath, args: ["run", entry], env, stderr: "inherit" });
  const client = new Client({ name: "sa-bench", version: "0" });
  const t0 = performance.now();
  await client.connect(transport);
  console.error(`[${label}] connect ${(performance.now() - t0).toFixed(0)} ms (${entry})`);
  sides.push({ label, client, stateDir });
}

const TOOLS: { name: string; args: () => Record<string, unknown> }[] = [
  { name: "whoami", args: () => ({}) },
  { name: "list_tree", args: () => ({}) },
  { name: "set_status", args: () => ({ state: "working", note: `bench round ${curRound}` }) },
  { name: "inspect_agent", args: () => ({ name: inspectName || "__self__", tail: 15 }) },
];

type Row = { side: string; round: number; tool: string; ms: number; error: boolean; head: string };
const rows: Row[] = [];
let curRound = 0;
// 「3秒前」のような時刻の表示は測った瞬間で変わるので、比べる前にならす
const norm = (s: string) => s.replace(/\d+(\.\d+)?(秒|分|時間)前/g, "N前");
let mismatches = 0;

// inspect の宛先が無ければ whoami の名前を使う
if (!inspectName) {
  const r: any = await sides[0].client.callTool({ name: "whoami", arguments: {} });
  const m = /名前: ([^\s（]+)/.exec(r.content?.[0]?.text ?? "");
  inspectName = m?.[1] ?? "root";
}

for (let round = 0; round <= rounds; round++) {
  curRound = round;
  const order = round % 2 === 0 ? sides : [...sides].reverse();
  for (const tool of TOOLS) {
    const texts = new Map<string, string>();
    for (const s of order) {
      const t0 = performance.now();
      const r: any = await s.client.callTool({ name: tool.name, arguments: tool.args() });
      const ms = performance.now() - t0;
      const full = String(r.content?.[0]?.text ?? "");
      texts.set(s.label, norm(full));
      const head = full.split("\n")[0].slice(0, 120);
      if (round > 0) rows.push({ side: s.label, round, tool: tool.name, ms, error: !!r.isError, head });
      else if (r.isError) console.error(`[${s.label}] warmup ${tool.name} error: ${head}`);
    }
    // 全サイドの応答の全文が一致するか
    const vals = [...texts.values()];
    if (vals.some((v) => v !== vals[0])) {
      mismatches++;
      if (mismatches <= 3) {
        console.error(`MISMATCH round ${round} ${tool.name}`);
        for (const [l, v] of texts) console.error(`--- ${l}\n${v.slice(0, 1500)}`);
      }
    }
  }
}

// set_status が書いた後のレジストリを比べる（selfStatus.at の時刻は除く）
const regs = sides.map((s) => {
  const j = JSON.parse(readFileSync(join(s.stateDir, "agents.json"), "utf8"));
  // set_status をエージェントごとのファイル（status/<id>.json）に書く版は、比べる前に記録へ戻す
  for (const [id, a] of Object.entries<any>(j.agents)) {
    try { a.selfStatus = JSON.parse(readFileSync(join(s.stateDir, "status", `${id}.json`), "utf8")); } catch {}
  }
  for (const a of Object.values<any>(j.agents)) if (a.selfStatus) a.selfStatus.at = "T";
  return JSON.stringify(j);
});
const registryMatch = regs.every((r) => r === regs[0]);

function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
  return { n: s.length, median: q(0.5), min: s[0], max: s[s.length - 1], p90: q(0.9) };
}

const summary: Record<string, Record<string, ReturnType<typeof stats> & { errors: number }>> = {};
for (const s of sides) {
  summary[s.label] = {};
  for (const t of TOOLS) {
    const rs = rows.filter((r) => r.side === s.label && r.tool === t.name);
    summary[s.label][t.name] = { ...stats(rs.map((r) => r.ms)), errors: rs.filter((r) => r.error).length };
  }
}
for (const t of TOOLS) {
  const line = sides.map((s) => {
    const x = summary[s.label][t.name];
    return `${s.label}: median ${x.median.toFixed(1)} ms [${x.min.toFixed(1)}–${x.max.toFixed(1)}] err ${x.errors}`;
  }).join(" | ");
  console.log(`${t.name.padEnd(14)} ${line}`);
}
console.log(`response mismatches: ${mismatches} / ${(rounds + 1) * TOOLS.length} (tool × round)  registry after: ${registryMatch ? "identical" : "DIFFERENT"}`);
if (out) writeFileSync(out, JSON.stringify({ labels, rounds, registry, inspectName, summary, mismatches, registryMatch, rows }, null, 2));
for (const s of sides) { await s.client.close(); rmSync(s.stateDir, { recursive: true, force: true }); }
process.exit(0);
