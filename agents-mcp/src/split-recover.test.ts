// konaito/specter#5: spawn_child の split が時間切れや AppleScript のエラーで投げても、子が起動していることがある（2026-12-11 iwate-lean）。
// 予約の記録が閉じたまま terminalId が空で残ると、子が最初に whoami を呼ぶまで記録が直らず、次の spawn がその子の空の id のペインを割ろうとして -1719 で落ちた。
import { expect, test } from "bun:test";
import { childSystemPrompt, createCore } from "./core.ts";
import { launchedTtyIn } from "./proc.ts";
import { fakeWorld } from "./testing/fake-world.ts";

const TIMEOUT = "Specter が15秒以内に AppleScript に応答しなかった。";

// split を実行してから投げる World。failNext を下ろすと、次からは投げない
function splitThenThrow(opts: Parameters<typeof fakeWorld>[0] = {}) {
  const f = fakeWorld({ maxChildren: 4, ...opts });
  const state = { failNext: true };
  const split = f.world.split;
  f.world.split = (p) => {
    const r = split(p);
    if (state.failNext) { state.failNext = false; throw new Error(TIMEOUT); }
    return r;
  };
  return { f, state };
}

const recOf = (core: ReturnType<typeof createCore>, name: string) => Object.values(core.store.load().agents).find((r) => r.name === name)!;

test("split が投げても子が起動していれば、spawn_child が返った時点で記録は閉じておらず、terminalId と tty が埋まっている", () => {
  const { f } = splitThenThrow();
  const root = f.openRoot("root");
  const core = createCore(f.worldAs(root));
  let err: unknown;
  let r: ReturnType<typeof core.spawnChild> | undefined;
  try { r = core.spawnChild(core.resolveSelf(), { title: "a", task: "x", name: "a" }); } catch (e) { err = e; }
  const pane = f.terms.at(-1)!;
  const rec = recOf(core, "a");
  expect({ closedAt: rec.closedAt ?? null, terminalId: rec.terminalId, tty: rec.tty }).toEqual({ closedAt: null, terminalId: pane.id, tty: pane.tty });
  expect(err).toBeUndefined();
  expect(r!.rec.terminalId).toBe(pane.id);
  expect(r!.started).toBe(true);
  expect(r!.recovered).toContain(TIMEOUT);
});

test("split が投げて子が起動していた場面で、子が道具を1つも呼ばなくても、親の list_tree に出て、close_child でそのペインを閉じられる", () => {
  const { f } = splitThenThrow();
  const root = f.openRoot("root");
  const core = createCore(f.worldAs(root));
  try { core.spawnChild(core.resolveSelf(), { title: "a", task: "x", name: "a" }); } catch {}
  const pane = f.terms.at(-1)!;
  expect(core.listTree({})).toContain("└─ a [busy]");
  f.advance(1000);
  core.closeChild({ name: "a" });
  expect(f.calls.filter((c) => c.op === "close").map((c) => c.id)).toEqual([pane.id]);
  expect(f.terms.some((t) => t.id === pane.id)).toBe(false);
});

test("split が投げて子が起動していた場面で、セッションがまだ見えなくても、親の list_tree に起動中として出る", () => {
  const { f } = splitThenThrow({ startDelayMs: Infinity });
  const root = f.openRoot("root");
  const core = createCore(f.worldAs(root));
  try { core.spawnChild(core.resolveSelf(), { title: "a", task: "x", name: "a" }); } catch {}
  expect(core.listTree({})).toContain("└─ a [starting]");
});

test("split が投げて子のプロセスも見つからなければ、今と同じく元のエラーを投げ、閉じた予約の記録を残す", () => {
  const f = fakeWorld({ maxChildren: 4 });
  f.world.split = () => { throw new Error("AppleScript が失敗した: … (-1719)"); };
  const root = f.openRoot("root");
  const core = createCore(f.worldAs(root));
  expect(() => core.spawnChild(core.resolveSelf(), { title: "a", task: "x", name: "a" })).toThrow("(-1719)");
  const rec = recOf(core, "a");
  expect(rec.closedAt).toBeDefined();
  expect(rec.terminalId).toBe("");
});

test("split が投げてプロセスの tty が見つかっても、ペインの一覧が取れなければ、元のエラーを投げ、閉じた予約の記録を残す", () => {
  const { f } = splitThenThrow();
  const root = f.openRoot("root");
  const core0 = createCore(f.worldAs(root));
  core0.resolveSelf();
  f.world.terminals = () => { throw new Error("一覧も時間切れ"); };
  const core = createCore({ ...f.worldAs(root) });
  expect(() => core.spawnChild(core0.resolveSelf(), { title: "a", task: "x", name: "a" })).toThrow(TIMEOUT);
  const rec = recOf(core, "a");
  expect(rec.closedAt).toBeDefined();
  expect(rec.terminalId).toBe("");
});

test("terminalId が空のまま動いている子（探しても見つからなかった子）は anchor にせず、次の spawn は空の id のペインを割らない", () => {
  const { f, state } = splitThenThrow();
  f.world.launchedTty = () => null;
  const root = f.openRoot("root");
  const core = createCore(f.worldAs(root));
  expect(() => core.spawnChild(core.resolveSelf(), { title: "a", task: "x", name: "a" })).toThrow(TIMEOUT);
  f.advance(1000);
  expect(recOf(core, "a").terminalId).toBe("");
  expect(core.listTree({})).toContain("└─ a [busy]");
  expect(core.whoami()).toContain("次に子を作ると: 自分のペインの下に分割");
  state.failNext = false;
  const anchors: string[] = [];
  const split = f.world.split;
  const core2 = createCore({ ...f.worldAs(root), split: (p) => { anchors.push(p.anchor); return split(p); } });
  const b = core2.spawnChild(core2.resolveSelf(), { title: "b", task: "x", name: "b" });
  expect(anchors).toEqual([recOf(core2, "root").terminalId]);
  expect(b.anchor.name).toBe("root");
  expect(b.direction).toBe("down");
});

test("子の system prompt に、最初に whoami を呼ぶ決まりが無い（記録は spawn_child の中で直る）", () => {
  for (const parentHost of ["claude", "grok"] as const) {
    const got = childSystemPrompt({ name: "c", parentName: "p", parentHost, lineagePath: "r › p › c", depth: 1, maxDepth: 2, title: "t", cwd: "/w" });
    expect(got).not.toContain("whoami");
  }
});

test("ps の出力から、--session-id を引数に持ち tty のあるプロセスの tty を引く", () => {
  const sid = "a3134d6c-c8ac-4eb0-b39e-c7e6fc28c264";
  const out = [
    "??       /usr/bin/some-daemon --session-id " + sid,
    "ttys010  /usr/bin/login -flp u /bin/bash --noprofile --norc -c exec -l /bin/zsh -lc 'exec env -u CLAUDECODE SPECTER_AGENT_SESSION=" + sid + " cam auto --name c --session-id " + sid + " --permission-mode default'",
    "ttys010  claude --name c --session-id " + sid + " --permission-mode default",
  ].join("\n");
  expect(launchedTtyIn(out, sid)).toBe("/dev/ttys010");
  expect(launchedTtyIn(out, "00000000-0000-4000-8000-000000000000")).toBeNull();
  expect(launchedTtyIn("??  claude --session-id " + sid, sid)).toBeNull();
});
