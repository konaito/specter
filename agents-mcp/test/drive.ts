#!/usr/bin/env bun
// specter-agents の MCP サーバーを、エージェントが使うのと同じ stdio で起動して道具を呼ぶ（verify-specter の drive）。
// 使い方: bun run test/drive.ts <証拠のディレクトリ> [--registry <agents.json>]
// - レジストリは写しを一時ディレクトリに置く。本物の ~/.specter/agents.json には書かない（前後の mtime を残して確かめる）。
// - 呼ぶのは whoami・list_tree・set_status・inspect_agent だけ。spawn_child・close_child・focus_agent はペインやフォーカスが動くので呼ばない。
// - Specter のペインの中の claude の子孫として走らせる（自分の特定が祖先をたどるため）。外で走らせると道具が出ないことだけを確かめる。
// 判定（どれかが外れたら exit 1）:
//   中: 4つとも isError でない／whoami の1行目が「名前: 」で始まる／set_status の後に状態のファイルができ、中身が送った値／本物の ~/.specter/status に送った値が無い
//   外: tools/list が出ない（tools の機能を名乗らない）
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const out = process.argv[2];
if (!out) { console.error("使い方: drive.ts <証拠のディレクトリ> [--registry <agents.json>]"); process.exit(64); }
const ri = process.argv.indexOf("--registry");
const real = join(homedir(), ".specter", "agents.json");
const registry = ri > 0 ? process.argv[ri + 1] : real;
mkdirSync(out, { recursive: true });

const inSpecter = (process.env.GHOSTTY_BIN_DIR ?? "").includes("Specter.app") || process.env.__CFBundleIdentifier === "jp.fybe.specter";
const stateDir = mkdtempSync(join(tmpdir(), "verify-specter-state."));
writeFileSync(join(out, ".scratch-state"), stateDir);
if (existsSync(registry)) copyFileSync(registry, join(stateDir, "agents.json"));
let lastNote = "\u0000none";

const checks: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => { checks.push({ name, ok, detail }); console.log(`${ok ? "OK" : "NG"} ${name}${detail ? `: ${detail}` : ""}`); };

const client = new Client({ name: "verify-specter", version: "0" });
const env = { ...process.env, SPECTER_AGENTS_STATE_DIR: stateDir } as Record<string, string>;
await client.connect(new StdioClientTransport({ command: process.execPath, args: ["run", join(import.meta.dir, "..", "src", "index.ts")], env, stderr: "inherit" }));

if (!inSpecter) {
  check("outside: tools を名乗らない", !client.getServerCapabilities()?.tools, `instructions=${client.getInstructions()?.slice(0, 60)}`);
} else {
  const note = `verify-specter ${new Date().toISOString()}`;
  lastNote = note;
  const call = async (name: string, args: Record<string, unknown>) => {
    const t0 = performance.now();
    const r: any = await client.callTool({ name, arguments: args });
    const ms = performance.now() - t0;
    const text = String(r.content?.[0]?.text ?? "");
    writeFileSync(join(out, `${name}.txt`), text);
    check(`${name}: isError でない`, !r.isError, `${ms.toFixed(1)}ms 1行目「${text.split("\n")[0].slice(0, 60)}」`);
    return text;
  };
  const who = await call("whoami", {});
  check("whoami: 1行目が「名前: 」", who.startsWith("名前: "));
  const me = /^名前: ([^\s（]+)/.exec(who)?.[1] ?? "";
  await call("list_tree", {});
  await call("set_status", { state: "working", note });
  // 状態はエージェントごとのファイルに書く。書いた値が読めること（副作用の確認）
  const sid = Object.values<any>(JSON.parse(readFileSync(join(stateDir, "agents.json"), "utf8")).agents).find((a) => a.name === me)?.sessionId;
  const stFile = join(stateDir, "status", `${sid}.json`);
  const st = existsSync(stFile) ? JSON.parse(readFileSync(stFile, "utf8")) : null;
  check("set_status: 状態のファイルに送った値がある", st?.note === note && st?.state === "working", stFile);
  const insp = await call("inspect_agent", { name: me, tail: 5 });
  check("inspect_agent: 自分の申告に送った値が出る", insp.includes(note));
}
await client.close();

// 本物の ~/.specter は他の MCP も書くので mtime では見ない。送った値が本物の状態のファイルに無いことを見る
const realStatus = join(homedir(), ".specter", "status");
const leaked = existsSync(realStatus) && Bun.spawnSync(["/usr/bin/grep", "-rl", "--", lastNote, realStatus]).stdout.toString().trim();
check("本物の ~/.specter に書いていない", !leaked, leaked || "");
writeFileSync(join(out, "checks.tsv"), "check\tok\tdetail\n" + checks.map((c) => `${c.name}\t${c.ok}\t${c.detail}`).join("\n") + "\n");
rmSync(stateDir, { recursive: true, force: true });
const bad = checks.filter((c) => !c.ok).length;
console.log(`drive: ${checks.length - bad}/${checks.length} OK (${inSpecter ? "Specter の中" : "Specter の外"})`);
process.exit(bad ? 1 : 0);
