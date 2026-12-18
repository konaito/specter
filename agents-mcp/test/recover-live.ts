// 実機の Specter（試験用に bundle ID を変えた複製）で、split が投げた後に子を見つける道を確かめる（konaito/specter#5）。
// ペインの一覧・分割・close は本物の AppleScript、子のプロセスの tty は本物の ps（proc.ts の launchedTty）で引く。セッションとレジストリは偽物。
// 子のペインでは claude を起こさず、--session-id を引数に持つだけのシェルを15秒動かす（閉じ損ねてもペインは自分で消える）。
//
//   bun run test/recover-live.ts --bundle jp.fybe.specter.verify --out <dir> [--root <割るペインの id>]
//
// 新しい窓とタブは開かない（前面に出るため）。既存のペインを割り、作ったペインは最後に閉じる。本人の Specter（jp.fybe.specter）には送らない。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createCore, type Term } from "../src/core.ts";
import { launchedTty, sh } from "../src/proc.ts";
import { fakeWorld } from "../src/testing/fake-world.ts";
import { closeScript, equalizeScript, osa, parseTerminals, splitWith, terminalsScript } from "../src/world.ts";

const { values } = parseArgs({ options: { bundle: { type: "string" }, out: { type: "string" }, root: { type: "string" } } });
const bundle = values.bundle ?? "";
if (!bundle || bundle === "jp.fybe.specter") throw new Error("--bundle に試験用の bundle ID を渡す（本人の Specter には送らない）");
const out = values.out ?? "";
if (!out) throw new Error("--out が要る");
mkdirSync(out, { recursive: true });

const realTerms = (): Term[] => {
  const t = parseTerminals(osa(terminalsScript(bundle)));
  if (t === "MISMATCH") throw new Error("ペインの一覧が食い違った");
  return t;
};
// lsappinfo front と find は ASN の書式が違うので、ASN:0x..-0x.. だけを取り出して比べる（features/script-split-focus.md の Gotchas）
const asn = (s: string) => /ASN:0x[0-9a-f]+-0x[0-9a-f]+/.exec(s)?.[0] ?? "?";
const front = () => asn(sh("/usr/bin/lsappinfo", ["front"]).out);
const testApp = asn(sh("/usr/bin/lsappinfo", ["find", `bundleid=${bundle}`]).out);
const fronts = [front()];

const terms0 = realTerms();
const rootTerm = values.root ? terms0.find((t) => t.id === values.root) : terms0[0];
if (!rootTerm) throw new Error("割るペインが無い");

const TIMEOUT = "（試験）Specter が15秒以内に AppleScript に応答しなかった。";
const mode = { throwAfterSplit: true, searchable: true, emptyAnchor: false };
const created: string[] = [];
const f = fakeWorld({ maxChildren: 4 });
const fakeSleep = f.world.sleep;
Object.assign(f.world, {
  terminals: realTerms,
  childCommand: (p: { sessionId: string; name: string }) => `: --session-id ${p.sessionId} --name ${p.name} ; sleep 15`,
  split: (p: Parameters<typeof f.world.split>[0]) => {
    const r = splitWith(mode.emptyAnchor ? { ...p, anchor: "" } : p, osa, bundle);
    created.push(r.id);
    const sid = /--session-id (\S+)/.exec(p.command)![1];
    const name = /--name (\S+)/.exec(p.command)![1];
    f.startSessionAt(sid, name, p.cwd, r.tty);
    fronts.push(front());
    if (mode.throwAfterSplit) throw new Error(TIMEOUT);
    return r;
  },
  launchedTty: (sid: string) => mode.searchable ? launchedTty(sid) : null,
  equalize: (id: string) => osa(equalizeScript(id, bundle)) === "true",
  closeTerminal: (id: string) => { osa(closeScript(id, bundle)); },
  focus: () => {},
  sleep: (ms: number) => { Bun.sleepSync(Math.min(ms, 100)); fakeSleep(ms); },
});
const root = f.openFork(rootTerm.tty, "root");
const core = createCore(f.worldAs(root));
const checks: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail: string) => { checks.push([name, ok, detail]); console.log(`${ok ? "OK" : "NG"}  ${name}  (${detail})`); };
const rec = (name: string) => Object.values(core.store.load().agents).find((r) => r.name === name)!;
const attempt = <T>(fn: () => T): { value?: T; error?: string } => { try { return { value: fn() }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; } };

try {
  // a: split は割ってから投げる。ps で子を見つけ、記録を埋めて成功として返す
  const a = attempt(() => core.spawnChild(core.resolveSelf(), { title: "a", task: "x", name: "a" }));
  const ra = rec("a");
  const paneA = realTerms().find((t) => t.id === created[0]);
  check("a: spawn_child は投げずに返る", !a.error, a.error ?? `recovered=${a.value?.recovered}`);
  check("a: 記録は閉じておらず、terminalId と tty が本物の新しいペインと同じ", ra.closedAt === undefined && !!paneA && ra.terminalId === paneA.id && ra.tty === paneA.tty,
    `closedAt=${ra.closedAt ?? null} terminalId=${ra.terminalId} tty=${ra.tty} pane=${paneA?.id} ${paneA?.tty}`);
  check("a: 割ったのは root のペイン", a.value?.anchor.name === "root" && !terms0.some((t) => t.id === created[0]), `anchor=${a.value?.anchor.name}`);
  check("a: 親の list_tree に出る", core.listTree({}).includes("└─ a [busy]"), core.listTree({}).split("\n").slice(1).join(" / "));
  core.closeChild({ name: "a" });
  Bun.sleepSync(500);
  check("a: close_child で本物のペインが消える", !realTerms().some((t) => t.id === created[0]), `closed=${created[0]}`);

  // b: split が何も割らずに投げる（本物の -1719）。見つからないので、今と同じく閉じた予約を残して元のエラーを投げる
  mode.emptyAnchor = true;
  const b = attempt(() => core.spawnChild(core.resolveSelf(), { title: "b", task: "x", name: "b" }));
  mode.emptyAnchor = false;
  const rb = rec("b");
  check("b: 本物の -1719 をそのまま投げる", !!b.error && b.error.includes("-1719"), b.error ?? "投げなかった");
  check("b: 閉じた予約の記録が残り、terminalId は空", rb.closedAt !== undefined && rb.terminalId === "", `closedAt=${rb.closedAt} terminalId=${JSON.stringify(rb.terminalId)}`);

  // c1: 割ってから投げ、探しても見つからなかったことにする。c2 は c1 の空の id を割らずに root を割る
  mode.searchable = false;
  const c1 = attempt(() => core.spawnChild(core.resolveSelf(), { title: "c1", task: "x", name: "c1" }));
  mode.searchable = true;
  mode.throwAfterSplit = false;
  check("c1: 見つからないので元のエラーを投げ、記録は空の id", !!c1.error && rec("c1").terminalId === "", c1.error ?? "投げなかった");
  const c2 = attempt(() => core.spawnChild(core.resolveSelf(), { title: "c2", task: "x", name: "c2" }));
  check("c2: 空の id の c1 を anchor にせず、root のペインを下に割る", !c2.error && c2.value?.anchor.name === "root" && c2.value?.direction === "down",
    c2.error ?? `anchor=${c2.value?.anchor.name} direction=${c2.value?.direction}`);
} finally {
  for (const id of created) if (realTerms().some((t) => t.id === id)) { try { osa(closeScript(id, bundle)); } catch {} }
  Bun.sleepSync(500);
  const left = realTerms().filter((t) => created.includes(t.id)).map((t) => t.id);
  check("後片付け: 作ったペインが残っていない", left.length === 0, `created=${created.join(",")} left=${left.join(",")}`);
  fronts.push(front());
  check("試験用 app が前面に出ていない（split の直後と最後）", testApp !== "?" && !fronts.includes(testApp), `test=${testApp} fronts=${fronts.join(",")}`);
  writeFileSync(join(out, "checks.tsv"), checks.map(([n, ok, d]) => `${n}\t${ok ? "OK" : "NG"}\t${d}`).join("\n") + "\n");
  writeFileSync(join(out, "registry.json"), JSON.stringify(core.store.load(), null, 2));
}
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
