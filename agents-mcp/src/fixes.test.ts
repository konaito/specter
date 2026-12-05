// これまでに直した不具合を、種を固定した乱数の入力で確かめる（property test）。
// テスト名の先頭はコミットの短いハッシュ。修正を戻すと落ちることは test/revert-check.sh で確かめる。
import { expect, test } from "bun:test";
import fc from "fast-check";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NotInSpecter, findPane, type PaneProc } from "./pane.ts";
import { closeScript, equalizeScript, focusScript, osa, splitScript, terminalsScript } from "./world.ts";
import { claudeChildCommand } from "./claude-host.ts";
import { createCore } from "./core.ts";
import { fakeWorld } from "./testing/fake-world.ts";
import { decodeLiteral, tellBodies } from "./testing/applescript.ts";

fc.configureGlobal({ seed: 20261205, numRuns: 200 });

const anyText = fc.string({ unit: "binary", maxLength: 40 });
const scripts = fc.record({ anchor: anyText, cwd: anyText, command: anyText, id: anyText, direction: fc.constantFrom("down" as const, "right" as const) })
  .map((p) => [terminalsScript(), splitScript(p), equalizeScript(p.id), closeScript(p.id), focusScript(p.id)]);

// 931f7e5: tell application の中の tab は Specter の「タブ」クラスと解釈され、区切りが「tab」の3文字になっていた。
test("931f7e5: どの AppleScript も tell の中で tab と linefeed を区切りに使わない", () => {
  fc.assert(fc.property(scripts, (ss) => {
    for (const s of ss) for (const body of tellBodies(s)) {
      expect(body).not.toMatch(/\b(tab|linefeed)\b/);
    }
  }));
});

test("931f7e5: asStr で埋めた文字列は AppleScript の文字列として元に戻る", () => {
  fc.assert(fc.property(anyText, anyText, (cwd, command) => {
    const s = splitScript({ anchor: "A", direction: "down", cwd, command });
    const lits = [...s.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => decodeLiteral(m[1]));
    expect(lits).toContain(cwd);
    expect(lits).toContain(command);
  }));
});

// 931f7e5 の後半: 時間切れを「失敗」と区別し、オートメーションの許可の手順を返す。
test("931f7e5: osascript の時間切れは許可の手順つきのエラーになる", () => {
  expect(() => osa("delay 5", 300)).toThrow(/オートメーション/);
});

// 41f94ee: fork したセッションは裏の pty で動くので、自分の tty が Specter に無く NotInSpecter で止まっていた。
test("41f94ee: 自分から祖先へたどり、Specter の端末の tty を持つ最初のプロセスのペインを返す", () => {
  const ttyPool = ["/dev/ttys000", "/dev/ttys001", "/dev/ttys002", "/dev/ttys003", "/dev/ttys009", null] as const;
  const arb = fc.record({
    chain: fc.array(fc.constantFrom(...ttyPool), { minLength: 1, maxLength: 12 }),
    specter: fc.subarray(["/dev/ttys000", "/dev/ttys001", "/dev/ttys002", "/dev/ttys003"]),
  });
  fc.assert(fc.property(arb, ({ chain, specter }) => {
    const pids = chain.map((_, i) => 100 + i);
    const proc: PaneProc = { ttyOf: (pid) => chain[pid - 100] ?? null, ancestorPids: (start) => pids.slice(start - 100) };
    const terminals = specter.map((tty, i) => ({ id: `T${i}`, tty }));
    const want = chain.findIndex((t) => t !== null && specter.includes(t));
    if (want < 0) {
      expect(() => findPane("claude", 100, terminals, proc)).toThrow(NotInSpecter);
    } else {
      const got = findPane("claude", 100, terminals, proc);
      expect(got.pid).toBe(100 + want);
      expect(got.tty).toBe(chain[want]!);
    }
  }));
});

// f5b91d7: 子の最初の文に from 行が無く、Claude Town と ccn で親なしになっていた。
const CCN_LINE_RE = /^from (\S+) via (\S+)\s*$/;
test("f5b91d7: spawn_child の最初の文の1行目から、ccn の読み方で親の ID の先頭8文字が取れる", () => {
  const hex = fc.string({ unit: fc.constantFrom(..."0123456789abcdef"), minLength: 8, maxLength: 8 });
  const arb = fc.record({
    sid8: hex,
    task: fc.string({ minLength: 1, maxLength: 60 }).filter((t) => !t.startsWith("/")),
  });
  fc.assert(fc.property(arb, ({ sid8, task }) => {
    const f = fakeWorld();
    const root = f.openRoot("p", `${sid8}-1111-4111-8111-111111111111`);
    f.actAs(root);
    const core = createCore(f.world);
    const { rec } = core.spawnChild(core.resolveSelf(), { title: "t", task });
    const prompt = readFileSync(join(f.stateDir, "run", rec.sessionId, "prompt.md"), "utf8");
    const m = CCN_LINE_RE.exec(prompt.split("\n")[0]);
    expect(m).not.toBeNull();
    expect(m![1]).toBe(`agent:testnode/${sid8}/specter`);
    expect(prompt.split("\n").slice(2).join("\n").startsWith(task)).toBe(true);
  }), { numRuns: 60 });
});

// 3dff95e: 直前の子のペインを半分に割るので、子が4人だと幅が 4:2:1:1 になっていた。
test("3dff95e: 分割の AppleScript は、割った直後に新しいペインで equalize_splits を呼ぶ", () => {
  const arb = fc.record({ anchor: anyText, cwd: anyText, command: anyText, direction: fc.constantFrom("down" as const, "right" as const) });
  fc.assert(fc.property(arb, (p) => {
    // 埋めた文字列に改行が入りうるので、行の頭で見る
    const lines = splitScript(p).split("\n").map((l) => l.trim());
    const split = lines.findIndex((l) => /^set c to split t direction (down|right) with configuration cfg$/.test(l));
    const eq = lines.findIndex((l) => l === 'set eq to perform action "equalize_splits" on c');
    expect(split).toBeGreaterThanOrEqual(0);
    expect(eq).toBeGreaterThan(split);
  }));
});

// f178c55: 閉じた列の幅は隣が引き取るだけなので、4列の2列目を閉じると 1/4・3/8・3/8 になっていた。
test("f178c55: close_child は、閉じたペインが消えた後に親のペインで equalize_splits を呼ぶ", () => {
  const arb = fc.record({ kids: fc.integer({ min: 1, max: 4 }), pick: fc.nat(), closeDelayMs: fc.integer({ min: 0, max: 1800 }) });
  fc.assert(fc.property(arb, ({ kids, pick, closeDelayMs }) => {
    const f = fakeWorld({ closeDelayMs });
    const root = f.openRoot("p");
    f.actAs(root);
    const core = createCore(f.world);
    const recs = Array.from({ length: kids }, (_, i) => core.spawnChild(core.resolveSelf(), { title: `t${i}`, task: "x" }).rec);
    const target = recs[pick % kids];
    const before = f.calls.length;
    const out = core.closeChild({ name: target.name });
    const eq = f.calls.slice(before).filter((c) => c.op === "equalize");
    expect(eq.length).toBe(1);
    expect(eq[0].id).toBe(core.resolveSelf().rec.terminalId);
    expect(eq[0].terms).not.toContain(target.terminalId);
    expect(out).toContain("幅をそろえた");
  }), { numRuns: 60 });
});

// docs/04 の1件目（f28de85 の前に直した）: 親の CLAUDE_CODE_CHILD_SESSION などを引き継ぐと、子が一覧に出ず会話記録も残らなかった。
test("f28de85: 子を起動するコマンドは、親のセッションの印の環境変数を全部外す", () => {
  const MARKERS = ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_PID"];
  const cmd = claudeChildCommand({ sessionId: "s", parentSessionId: "p", name: "n", mode: "default", modelArg: "", sysFile: "/dev/null", promptFile: "/dev/null" });
  // コマンドの env の部分だけを本物の zsh で走らせ、子に渡る環境を読む
  const envPart = cmd.slice(0, cmd.indexOf(" SPECTER_AGENT_SESSION="));
  const env: Record<string, string> = { PATH: "/usr/bin:/bin" };
  for (const m of MARKERS) env[m] = "1";
  const r = Bun.spawnSync(["/bin/zsh", "-c", `${envPart} /usr/bin/env`], { env });
  const seen = r.stdout.toString().split("\n").map((l) => l.split("=")[0]);
  for (const m of MARKERS) expect(seen).not.toContain(m);
});

// 本物の Specter に一覧を聞く（読むだけ）。SPECTER_LIVE=1 のときだけ動く。
test.skipIf(process.env.SPECTER_LIVE !== "1")("931f7e5（本物）: Specter のペイン一覧の tty はすべて /dev/ttys で始まる", () => {
  const out = osa(terminalsScript());
  const parts = out.split("\u001e");
  const ttys = parts[2].split("\u001f");
  expect(Number(parts[0])).toBe(ttys.length);
  expect(parts[4]).toBe(parts[1]); // 最後に聞き直した id が最初の id と同じ
  for (const t of ttys) expect(t).toMatch(/^\/dev\/ttys\d+$/);
});
