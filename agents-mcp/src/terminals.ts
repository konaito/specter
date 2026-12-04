// Specter のペイン（terminal）の一覧を AppleScript で取る。
export type Term = { id: string; tty: string; title: string };

// 起動の確認と一覧を1回の osascript で行う。プロパティは「every terminal」へ一括で聞く
// （1枚ずつ聞くとペインの数×3回の Apple event になり、26枚で約1.3秒かかっていた）。
// 3つのリストは別々の Apple event なので、その間にペインが増減すると長さがずれる。そのときは MISMATCH を返し、呼び出し側が取り直す。
// 区切りは制御文字にする（ペインの名前にはカンマや改行が入りうる）。項目の間は US（31）、リストの間は RS（30）。
export function terminalsScript(bundleId: string): string {
  return `set US to character id 31
set RS to character id 30
if not (application id "${bundleId}" is running) then return "NOT_RUNNING"
tell application id "${bundleId}"
  set ids to id of every terminal
  set ttys to tty of every terminal
  set nms to name of every terminal
end tell
if ((count of ids) is not (count of ttys)) or ((count of ids) is not (count of nms)) then return "MISMATCH"
set AppleScript's text item delimiters to US
return ((count of ids) as text) & RS & (ids as text) & RS & (ttys as text) & RS & (nms as text)`;
}

export function parseTerminals(out: string): Term[] | "MISMATCH" {
  if (out === "MISMATCH") return "MISMATCH";
  const [n, ids = "", ttys = "", names = ""] = out.split("\u001e");
  const count = Number(n);
  if (!Number.isInteger(count)) throw new Error(`Specter のペインの一覧が読めない: ${out.slice(0, 200)}`);
  if (count === 0) return [];
  const idL = ids.split("\u001f"), ttyL = ttys.split("\u001f"), nmL = names.split("\u001f");
  if (idL.length !== count || ttyL.length !== count || nmL.length !== count) return "MISMATCH";
  return idL.map((id, i) => ({ id, tty: ttyL[i], title: nmL[i] }));
}
