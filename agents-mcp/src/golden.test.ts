// 本物で呼べない spawn_child・close_child・focus_agent が Specter に送る文を、41f94eea0（分ける前の index.ts）の文面と突き合わせる。
// 期待値は 41f94eea0 の index.ts のテンプレートを同じ入力で埋めたもの。
import { expect, test } from "bun:test";
import { closeScript, equalizeScript, focusScript, splitScript } from "./world.ts";
import { childSystemPrompt } from "./core.ts";
import { claudeChildCommand } from "./claude-host.ts";

const B = "jp.fybe.specter";
const ID = 'ABC-"q"\\x', CWD = "/tmp/a b/\"c\"", CMD = `/bin/zsh -lc 'exec env "x"'`;
const asStr = (s: string) => '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';

test("golden: 分割の AppleScript が 41f94eea0 と同じ", () => {
  expect(splitScript({ anchor: ID, direction: "right", cwd: CWD, command: CMD })).toBe(`set TB to character id 9
tell application id "${B}"
  set t to first terminal whose id is ${asStr(ID)}
  set cfg to new surface configuration
  set initial working directory of cfg to ${asStr(CWD)}
  set command of cfg to ${asStr(CMD)}
  set c to split t direction right with configuration cfg
  set eq to false
  try
    set eq to perform action "equalize_splits" on c
  end try
  return (id of c) & TB & (tty of c) & TB & (eq as text)
end tell`);
});

test("golden: equalize・close・focus の AppleScript が 41f94eea0 と同じ", () => {
  expect(equalizeScript(ID)).toBe(`tell application id "${B}" to perform action "equalize_splits" on (first terminal whose id is ${asStr(ID)})`);
  expect(closeScript(ID)).toBe(`tell application id "${B}" to close (first terminal whose id is ${asStr(ID)})`);
  expect(focusScript(ID)).toBe(`tell application id "${B}" to focus (first terminal whose id is ${asStr(ID)})`);
});

test("golden: 子の system prompt が 41f94eea0 と同じ（親が claude と grok）", () => {
  for (const parentHost of ["claude", "grok"] as const) {
    const got = childSystemPrompt({ name: "c", parentName: "p", parentHost, lineagePath: "r › p › c", depth: 2, maxDepth: 3, title: "t", cwd: "/w" });
    expect(got).toContain(`- 深さ: 2 / 上限 3`);
    expect(got).toContain(parentHost === "grok" ? "- 親: p（Grok。SendMessage では届かない）" : "- 親: p（SendMessage の宛先）");
    expect(got.startsWith("# Specter の子エージェントとしての立場\nあなたは Specter（Ghostty の改名版ターミナル）の分割ペインで動く Claude Code「c」です。")).toBe(true);
  }
});

test("golden: 子を起動するコマンドの形", () => {
  const inner = claudeChildCommand({ sessionId: "s", parentSessionId: "p", name: "n", mode: "plan", modelArg: " --model opus", sysFile: "/r/system.md", promptFile: "/r/prompt.md" });
  expect(inner).toMatch(/^exec env (-u \S+ )+SPECTER_AGENT_SESSION=s SPECTER_AGENT_PARENT=p \S+( auto)? --name n --session-id s --permission-mode plan --model opus --append-system-prompt "\$\(cat \/r\/system.md\)" "\$\(cat \/r\/prompt.md\)"$/);
});

test("warm は自分とペインを求めるだけで、レジストリにも状態にも書かない", async () => {
  const { fakeWorld } = await import("./testing/fake-world.ts");
  const { createCore } = await import("./core.ts");
  const { existsSync } = await import("node:fs");
  const { join } = await import("node:path");
  const f = fakeWorld();
  f.actAs(f.openRoot("p"));
  createCore(f.world).warm();
  expect(existsSync(join(f.stateDir, "agents.json"))).toBe(false);
  expect(existsSync(join(f.stateDir, "status"))).toBe(false);
});
