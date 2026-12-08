// 実機の Specter（試験用に bundle ID を変えた複製）で、spawn_child の配置を確かめる。
// セッションとレジストリは偽物（fake-world、一時ディレクトリ）、ペインの一覧・分割・equalize・close だけを本物の AppleScript で行う。
// 子のペインでは claude を起動せず、名前と `stty size` を表示し、`<OUT>/<順番>/<名前>.size` に書き続ける。
//
//   bun run test/layout-live.ts --bundle jp.fybe.specter.verify --out <dir> --order after|before
//
// after:  launch, lp, drive, rebrand, legal, drive-ui（孫を兄弟より後に作る）
// before: launch, rebrand, legal, lp, drive, drive-ui（孫を兄弟より先に作る。2026-12-09 sotsuron の順）
// 本人の Specter（jp.fybe.specter）には送らない。--bundle に jp.fybe.specter を渡すと止まる。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createCore, type Term } from "../src/core.ts";
import { fakeWorld } from "../src/testing/fake-world.ts";
import { asStr, closeScript, equalizeScript, osa, parseTerminals, splitWith, terminalsScript } from "../src/world.ts";

const { values } = parseArgs({ options: { bundle: { type: "string" }, out: { type: "string" }, order: { type: "string" } } });
const bundle = values.bundle ?? "";
if (!bundle || bundle === "jp.fybe.specter") throw new Error("--bundle に試験用の bundle ID を渡す（本人の Specter には送らない）");
const ORDERS: Record<string, string[]> = {
  after: ["launch", "lp", "drive", "rebrand", "legal", "drive-ui"],
  before: ["launch", "rebrand", "legal", "lp", "drive", "drive-ui"],
};
const order = ORDERS[values.order ?? ""];
if (!order) throw new Error("--order は after か before");
const out = join(values.out ?? "", values.order!);
mkdirSync(out, { recursive: true });
const PARENT: Record<string, string> = { launch: "root", lp: "root", drive: "root", rebrand: "launch", legal: "launch", "drive-ui": "drive" };

// 名前と大きさを出し続けるだけのコマンド。core が /bin/zsh -lc '…' で包むので、一重引用符を使わない
const paneLoop = (name: string) => `while true; do printf "\\033[2J\\033[H%s\\n" ${name}; stty size | tee ${out}/${name}.size; sleep 1; done`;

const realTerms = (): Term[] => {
  const t = parseTerminals(osa(terminalsScript(bundle)));
  if (t === "MISMATCH") throw new Error("ペインの一覧が食い違った");
  return t;
};

// 試験用の app に新しい窓を開き、その最初のペインを根にする
const before = new Set(realTerms().map((t) => t.id));
osa(`tell application id "${bundle}" to new window`);
Bun.sleepSync(1500);
const rootTerm = realTerms().find((t) => !before.has(t.id));
if (!rootTerm) throw new Error("新しい窓のペインが見つからない");
// input text は貼り付けなので、改行は send key で確定させる（シェルの bracketed paste で改行が確定しないことがある）
osa(`tell application id "${bundle}" to input text ${asStr(paneLoop("root"))} to (first terminal whose id is ${asStr(rootTerm.id)})`);
osa(`tell application id "${bundle}" to send key "enter" to (first terminal whose id is ${asStr(rootTerm.id)})`);

const f = fakeWorld({ maxChildren: 4 });
const fakeSleep = f.world.sleep;
Object.assign(f.world, {
  terminals: realTerms,
  childCommand: (p: { sessionId: string; name: string }) => `: --session-id ${p.sessionId} --name ${p.name} ; ${paneLoop(p.name)}`,
  split: (p: Parameters<typeof f.world.split>[0]) => {
    const r = splitWith(p, osa, bundle);
    const sid = /--session-id (\S+)/.exec(p.command)![1];
    const name = /--name (\S+)/.exec(p.command)![1];
    f.startSessionAt(sid, name, p.cwd, r.tty);
    return r;
  },
  equalize: (id: string) => osa(equalizeScript(id, bundle)) === "true",
  closeTerminal: (id: string) => { osa(closeScript(id, bundle)); },
  focus: () => {}, // 前面を奪わない
  sleep: (ms: number) => { Bun.sleepSync(Math.min(ms, 100)); fakeSleep(ms); },
});
const root = f.openFork(rootTerm.tty, "root");
const cores = new Map([["root", createCore(f.worldAs(root))]]);
const log: string[] = [];
for (const name of order) {
  const pc = cores.get(PARENT[name])!;
  const r = pc.spawnChild(pc.resolveSelf(), { title: name, task: "x", name });
  log.push(`${name}\tanchor=${r.anchor.name}\tdirection=${r.direction}\tspan=${r.span.length}\tnarrowed=${r.narrowed}\tequalized=${r.equalized}`);
  cores.set(name, createCore(f.worldAs(f.sessions.get(r.rec.sessionId)!)));
  Bun.sleepSync(500);
}
Bun.sleepSync(2500); // 各ペインが stty size を書くのを待つ
writeFileSync(join(out, "spawn.tsv"), log.join("\n") + "\n");
const reg = cores.get("root")!.store.load();
writeFileSync(join(out, "terminals.tsv"), Object.values(reg.agents).map((a) => `${a.name}\t${a.terminalId}\t${a.tty}`).join("\n") + "\n");
console.log(log.join("\n"));
console.log(`root terminal: ${rootTerm.id}`);

// ---------- 判定（stty size の 行 桁） ----------
const { readFileSync } = await import("node:fs");
const size = (n: string) => { const [rows, cols] = readFileSync(join(out, `${n}.size`), "utf8").trim().split("\n").at(-1)!.split(/\s+/).map(Number); return { rows, cols }; };
const s = Object.fromEntries(["root", ...order].map((n) => [n, size(n)]));
const near = (a: number, b: number, tol = 3) => Math.abs(a - b) <= tol;
const checks: [string, boolean, string][] = [
  ["子の3列が同じ幅", near(s.launch.cols, s.lp.cols) && near(s.lp.cols, s.drive.cols), `${s.launch.cols} ${s.lp.cols} ${s.drive.cols}`],
  ["rebrand と legal は launch の列の中で半分ずつ", near(s.rebrand.cols + s.legal.cols, s.launch.cols) && near(s.rebrand.cols, s.legal.cols), `${s.rebrand.cols}+${s.legal.cols} vs ${s.launch.cols}`],
  ["lp は launch の列の高さ全体（launch＋孫の段）", near(s.lp.rows, s.launch.rows + s.rebrand.rows), `${s.lp.rows} vs ${s.launch.rows}+${s.rebrand.rows}`],
  ["drive と drive-ui で lp と同じ高さ", near(s.drive.rows + s["drive-ui"].rows, s.lp.rows), `${s.drive.rows}+${s["drive-ui"].rows} vs ${s.lp.rows}`],
  ["root は全幅", near(s.root.cols, s.launch.cols + s.lp.cols + s.drive.cols, 4), `${s.root.cols} vs ${s.launch.cols}+${s.lp.cols}+${s.drive.cols}`],
];
writeFileSync(join(out, "sizes.tsv"), Object.entries(s).map(([n, v]) => `${n}\t${v.rows}\t${v.cols}`).join("\n") + "\n");
writeFileSync(join(out, "checks.tsv"), checks.map(([n, ok, d]) => `${n}\t${ok ? "OK" : "NG"}\t${d}`).join("\n") + "\n");
for (const [n, ok, d] of checks) console.log(`${ok ? "OK" : "NG"}  ${n}  (${d})`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
