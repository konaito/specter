// index.ts を stdio で実際に起動し、initialize と tools/list が返ることを確かめる。
// 登録された MCP は index.ts を直接読むので、起動時に落ちると全部のセッションで specter-agents が使えなくなる。
// 型の検査とほかのテストは index.ts を起動しないので、この失敗を拾えない。
import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { join } from "node:path";

// StdioClientTransport は HOME や PATH など一部の環境変数だけを引き継ぐ。Specter の中かどうかは env で決める。
// 道具を1つも登録しないサーバーは tools の機能を名乗らず、tools/list に Method not found を返す。名乗ったときだけ聞く。
async function start(env: Record<string, string>): Promise<{ name?: string; instructions?: string; tools: string[] | null }> {
  const client = new Client({ name: "startup-test", version: "0.0.0" });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: ["run", join(import.meta.dir, "index.ts")], env, stderr: "pipe",
    }));
    const tools = client.getServerCapabilities()?.tools
      ? (await client.listTools()).tools.map((t) => t.name).sort()
      : null;
    return { name: client.getServerVersion()?.name, instructions: client.getInstructions(), tools };
  } finally {
    await client.close();
  }
}

test("Specter の中では起動して7つの道具を出す", async () => {
  const got = await start({ __CFBundleIdentifier: "jp.fybe.specter" });
  expect(got.name).toBe("specter-agents");
  expect(got.tools).toEqual(["close_child", "focus_agent", "inspect_agent", "list_tree", "set_status", "spawn_child", "whoami"]);
}, 30000);

test("Specter の外では起動して道具を出さない", async () => {
  const got = await start({});
  expect(got.name).toBe("specter-agents");
  expect(got.instructions).toContain("Specter の外");
  expect(got.tools).toBeNull();
}, 30000);
