// セッションのプロセスから、そのセッションが映っている Specter のペインを引く。
//
// ふつうは claude（や grok）の tty がそのままペインの tty になる。
// Claude Code の fork（--fork-session）やバックグラウンドのセッションは、Claude Code のデーモン
// （claude daemon run → claude --bg-pty-host）が作った裏の pty で動くので、claude の tty は Specter の端末に無い。
// そのときは祖先をたどり、Specter の端末の tty を持つ最初の祖先（デーモンを起こした、人が見ているペインの claude）のペインとみなす。
// セッション（sessionId、名前、cwd、権限モード）は呼び出し側が claude 自身から取る。ここで決めるのはペインだけ。
import { ancestorPids, ttyOf } from "./proc.ts";

export class NotInSpecter extends Error {}

export type PaneTerm = { id: string; tty: string };

export type PaneProc = {
  ttyOf: (pid: number) => string | null;
  ancestorPids: (start: number) => number[];
};

// claude → bg-pty-host → daemon → 人のペインの claude → zsh → login → Specter で7段。入れ子の分を見込んで16段まで。
export const PANE_ANCESTOR_DEPTH = 16;

export const realProc: PaneProc = { ttyOf, ancestorPids: (start) => ancestorPids(start, PANE_ANCESTOR_DEPTH) };

export function findPane<T extends PaneTerm>(host: string, ownPid: number, terminals: T[], proc: PaneProc = realProc): { term: T; tty: string; pid: number } {
  const byTty = new Map(terminals.map((t) => [t.tty, t]));
  const seen: string[] = [];
  const pids = proc.ancestorPids(ownPid);
  if (pids[0] !== ownPid) pids.unshift(ownPid);
  for (const pid of pids) {
    const tty = proc.ttyOf(pid);
    seen.push(`pid ${pid} ${tty ?? "tty なし"}`);
    const term = tty ? byTty.get(tty) : undefined;
    if (term && tty) return { term, tty, pid };
  }
  const ownTty = proc.ttyOf(ownPid);
  throw new NotInSpecter(
    `${host}（pid ${ownPid}）の ${ownTty ? `tty ${ownTty}` : "tty（取れなかった）"} は Specter のターミナルではなく、`
    + `祖先にも Specter のターミナルの tty が無かった。たどった順: ${seen.join(" → ")}。`
    + `Specter のターミナル: ${terminals.map((t) => t.tty).join(", ") || "なし"}`,
  );
}
