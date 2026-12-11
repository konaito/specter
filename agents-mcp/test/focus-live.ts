// 実機の Specter（試験用に bundle ID を変えた複製）で、AppleScript の split がフォーカスを動かさないことを確かめる。
// キー操作の分割（new_split のアクション）は、これまでどおり新しいペインへフォーカスを移すことも確かめる。
//
//   bun run test/focus-live.ts --bundle jp.fybe.specter.verify --pid <試験用 app の pid> --out <dir>
//
// フォーカスは2通りで見る。
// - AppleScript の focused terminal（controller.focusedSurface。SwiftUI の FocusedValue から入り、nil にはならない）
// - AX のアプリの AXFocusedUIElement（key window の first responder）。各ペインに PANE=<id> を表示させ、その文字で見分ける（test/axfocus.swift）
//   first responder がペインから外れた（窓そのものになった）ときは、AppleScript の値が残っていてもこちらで落ちる。
// 試験用の app は `open -g -n` で背面に起動しておく。最初の窓だけを使い、new window は呼ばない（new window は app を前面に出そうとする）。
// 場面 c は最初の窓にある、選ばれていないタブを割る（タブが2つ以上要る）。new tab は app を前面に出すので呼ばない。
// 背面の app で測るので、Specter が前面で打鍵している最中の split はこの台本では見ていない。
// 本人の Specter（jp.fybe.specter）には送らない。--bundle に jp.fybe.specter を渡すと止まる。
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { asStr, osa } from "../src/world.ts";

const { values } = parseArgs({ options: { bundle: { type: "string" }, pid: { type: "string" }, out: { type: "string" } } });
const bundle = values.bundle ?? "";
if (!bundle || bundle === "jp.fybe.specter") throw new Error("--bundle に試験用の bundle ID を渡す（本人の Specter には送らない）");
const pid = values.pid ?? "";
if (!/^\d+$/.test(pid)) throw new Error("--pid に試験用 app の pid を渡す");
const out = values.out ?? "";
if (!out) throw new Error("--out に証拠の置き場を渡す");
mkdirSync(out, { recursive: true });

// AX の probe を作る
const axBin = join(mkdtempSync(join(tmpdir(), "focus-live-")), "axfocus");
const cc = Bun.spawnSync(["xcrun", "swiftc", "-O", join(import.meta.dir, "axfocus.swift"), "-o", axBin]);
if (cc.exitCode !== 0) throw new Error(`axfocus.swift のビルドに失敗した: ${cc.stderr.toString()}`);
const axFocused = () => {
  const r = Bun.spawnSync([axBin, pid]);
  const [role, mark] = r.stdout.toString().trim().split("\t");
  if (role === "untrusted") throw new Error("このプロセスにアクセシビリティの許可が無い");
  return { role, mark };
};

const tell = (body: string) => osa(`tell application id "${bundle}"\n${body}\nend tell`);
const term = (id: string) => `(first terminal whose id is ${asStr(id)})`;
const front = () => Bun.spawnSync(["lsappinfo", "front"]).stdout.toString().trim();
const settle = () => Bun.sleepSync(1000); // moveFocus は main の async と 50ms 刻みの再試行で動くので待つ
const markPane = (id: string) => {
  tell(`input text ${asStr(`printf "PANE=%s\\n" ${id}`)} to ${term(id)}\nsend key "enter" to ${term(id)}`);
};

const windowIds = tell("get id of every window").split(", ").filter(Boolean);
if (windowIds.length === 0) throw new Error("試験用 app に窓が無い");
const win = `(first window whose id is ${asStr(windowIds[0])})`;
const tabOf = (tabId: string) => `(first tab of ${win} whose id is ${asStr(tabId)})`;
const focusedIn = (tabId: string) => tell(`get id of focused terminal of ${tabOf(tabId)}`);
const selectedTab = () => tell(`get id of selected tab of ${win}`);
const terminalsIn = (tabId: string) => tell(`get id of every terminal of ${tabOf(tabId)}`).split(", ").filter(Boolean);
const split = (id: string) => {
  const n = tell(`get id of (split ${term(id)} direction right)`);
  markPane(n);
  return n;
};
const action = (id: string, a: string) => tell(`perform action ${asStr(a)} on ${term(id)}`);

const log: string[] = [];
const checks: [string, boolean, string][] = [];
const note = (s: string) => { log.push(s); console.log(s); };
const check = (name: string, ok: boolean, detail: string) => { checks.push([name, ok, detail]); console.log(`${ok ? "OK" : "NG"}  ${name}  (${detail})`); };
const axStr = (a: { role: string; mark: string }) => `${a.role}:${a.mark}`;

const front0 = front();
note(`front0\t${front0}`);
const tab1 = selectedTab();
for (const id of terminalsIn(tab1)) markPane(id);
Bun.sleepSync(2000);
{
  const f = focusedIn(tab1);
  const ax = axFocused();
  note(`tab1\t${tab1}\tfocused\t${f}\tax\t${axStr(ax)}`);
  check("前提: AX の first responder が focused terminal と同じペイン", ax.mark === f, `focused=${f} ax=${axStr(ax)}`);
}

// a. 割られるペインにフォーカスがある → split 後も割られたペインのまま
{
  const before = focusedIn(tab1);
  const fBefore = front();
  const t2 = split(before);
  settle();
  const after = focusedIn(tab1);
  const ax = axFocused();
  note(`a\tsplit\t${before}\t->new\t${t2}\tfocused\t${after}\tax\t${axStr(ax)}`);
  check("a: 割られたペインにフォーカスが残る（focused terminal）", after === before, `before=${before} new=${t2} after=${after}`);
  check("a: 割られたペインにフォーカスが残る（AX の first responder）", ax.mark === before, `before=${before} ax=${axStr(ax)}`);
  check("a: 前面のアプリが変わらない", front() === fBefore, `${fBefore} -> ${front()}`);
}

// b. 同じタブの別ペインにフォーカスがある → そのペインのまま
{
  // フォーカスを今と違うペインへ動かす（goto_split は前面を変えない）。動かした先を割らずに、もう一方を割る
  const was = focusedIn(tab1);
  action(was, "goto_split:next");
  settle();
  const focused = focusedIn(tab1);
  const target = terminalsIn(tab1).filter((id) => id !== focused)[0];
  const fBefore = front();
  const t3 = split(target);
  settle();
  const after = focusedIn(tab1);
  const ax = axFocused();
  note(`b\tgoto_split\t${was}->${focused}\tsplit\t${target}\t->new\t${t3}\tfocused\t${after}\tax\t${axStr(ax)}`);
  check("b: 前提 goto_split でフォーカスが割る先と別のペインにある", focused !== target && focused !== was, `was=${was} focused=${focused} target=${target}`);
  check("b: 別のペインのフォーカスが動かない（focused terminal）", after === focused, `before=${focused} new=${t3} after=${after}`);
  check("b: 別のペインのフォーカスが動かない（AX の first responder）", ax.mark === focused, `before=${focused} ax=${axStr(ax)}`);
  check("b: 前面のアプリが変わらない", front() === fBefore, `${fBefore} -> ${front()}`);
}

// c. 別のタブ（選ばれていないタブ）のペインを割る → 選ばれたタブ、両方のタブのフォーカス、前面のアプリが変わらない
// new tab は app を前面に出す（TerminalController.newTab が NSApp.activate を呼ぶ）ので使わない。同じ窓にある別のタブを使う
{
  const sel0 = selectedTab();
  const tabs = tell(`get id of every tab of ${win}`).split(", ").filter(Boolean);
  const tab2 = sel0;
  const other = tabs.find((t) => t !== sel0);
  if (!other) throw new Error("場面 c には、最初の窓にタブが2つ以上要る（new tab は前面を奪うので台本では作らない）");
  note(`c	tabs	${tabs.join(",")}	selected	${sel0}	split_in	${other}`);
  const tab1 = other;
  for (const id of terminalsIn(tab2)) markPane(id);
  Bun.sleepSync(2000);
  const sel = selectedTab();
  const f1 = focusedIn(tab1);
  const f2 = focusedIn(tab2);
  const ax0 = axFocused();
  const fBefore = front();
  const t4 = split(f1);
  settle();
  const sel2 = selectedTab();
  const f1b = focusedIn(tab1);
  const f2b = focusedIn(tab2);
  const ax = axFocused();
  note(`c\tsplit\t${f1}\t->new\t${t4}\tselected\t${sel} -> ${sel2}\ttab1\t${f1} -> ${f1b}\ttab2\t${f2} -> ${f2b}\tax\t${axStr(ax0)} -> ${axStr(ax)}`);
  check("c: 前提 AX の first responder が選ばれたタブの focused terminal", sel === tab2 && ax0.mark === f2, `selected=${sel} tab2=${tab2} ax=${axStr(ax0)} f2=${f2}`);
  check("c: 選ばれたタブが変わらない", sel2 === sel, `${sel} -> ${sel2}`);
  check("c: 選ばれたタブのフォーカスが動かない（focused terminal）", f2b === f2, `${f2} -> ${f2b}`);
  check("c: 選ばれたタブのフォーカスが動かない（AX の first responder）", ax.mark === f2, `${f2} -> ${axStr(ax)}`);
  check("c: 割ったタブのフォーカスが動かない（focused terminal）", f1b === f1, `${f1} -> ${f1b} new=${t4}`);
  check("c: split の前後で前面のアプリが変わらない", front() === fBefore, `${fBefore} -> ${front()}`);

  // d. キー操作の分割（new_split のアクション）→ 新しいペインへフォーカスが移る
  const ids = new Set(terminalsIn(tab2));
  action(f2b, "new_split:right");
  settle();
  const newIds = terminalsIn(tab2).filter((id) => !ids.has(id));
  for (const id of newIds) markPane(id);
  Bun.sleepSync(2000);
  const after = focusedIn(tab2);
  const axd = axFocused();
  note(`d\tnew_split\t${f2b}\tnew\t${newIds.join(",")}\tfocused\t${after}\tax\t${axStr(axd)}`);
  check("d: new_split で新しいペインへフォーカスが移る（focused terminal）", newIds.length === 1 && after === newIds[0], `new=${newIds.join(",")} focused=${after}`);
  check("d: new_split で新しいペインへフォーカスが移る（AX の first responder）", newIds.length === 1 && axd.mark === newIds[0], `new=${newIds.join(",")} ax=${axStr(axd)}`);
}

note(`front_end\t${front()}`);
check("全体: 前面のアプリが最初と同じ", front() === front0, `${front0} -> ${front()}`);
writeFileSync(join(out, "focus-log.tsv"), log.join("\n") + "\n");
writeFileSync(join(out, "checks.tsv"), checks.map(([n, ok, d]) => `${n}\t${ok ? "OK" : "NG"}\t${d}`).join("\n") + "\n");
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
