// セッションのプロセスから Specter のペインを引く。プロセスの木と Specter の端末一覧は差し替える。
import { expect, test } from "bun:test";
import { NotInSpecter, findPane, type PaneProc } from "./pane.ts";

type P = { ppid: number; tty: string | null };

function fakeProc(tree: Record<number, P>): PaneProc {
  return {
    ttyOf: (pid) => tree[pid]?.tty ?? null,
    ancestorPids: (start) => {
      const out: number[] = [];
      for (let pid = start; pid > 1 && tree[pid]; pid = tree[pid].ppid) out.push(pid);
      return out;
    },
  };
}

// 2026-12-03 に ps で見た並び。fork したセッション（66413）は Claude Code のデーモンが作った裏の pty（ttys009）で動き、
// 人が見ている Specter のペイン（ttys000）はデーモンを起こした claude（85962）の側にある。
const FORKED: Record<number, P> = {
  66413: { ppid: 65847, tty: "/dev/ttys009" }, // claude --fork-session（~/.claude/sessions/66413.json がある）
  65847: { ppid: 65830, tty: null }, // claude --bg-pty-host
  65830: { ppid: 85962, tty: null }, // claude daemon run
  85962: { ppid: 90712, tty: "/dev/ttys000" }, // 人が見ているペインの claude
  90712: { ppid: 90711, tty: "/dev/ttys000" }, // -zsh
  90711: { ppid: 70770, tty: "/dev/ttys000" }, // login
  70770: { ppid: 1, tty: null }, // Specter.app
};

const TERMINALS = ["007", "000", "005", "003", "002", "004"].map((n, i) => ({ id: `term-${i}`, tty: `/dev/ttys${n}` }));

test("claude の tty が Specter の端末なら、そのペインを返す", () => {
  const tree: Record<number, P> = {
    500: { ppid: 400, tty: "/dev/ttys005" },
    400: { ppid: 70770, tty: "/dev/ttys005" },
    70770: { ppid: 1, tty: null },
  };
  const got = findPane("claude", 500, TERMINALS, fakeProc(tree));
  expect(got.tty).toBe("/dev/ttys005");
  expect(got.term.id).toBe("term-2");
});

test("fork したセッションはデーモンの裏の pty で動くので、祖先の Specter のペインを返す", () => {
  const got = findPane("claude", 66413, TERMINALS, fakeProc(FORKED));
  expect(got.tty).toBe("/dev/ttys000");
  expect(got.term.id).toBe("term-1");
});

test("祖先のどれも Specter の端末でなければ、たどった tty を添えて NotInSpecter", () => {
  const tree: Record<number, P> = {
    66413: { ppid: 65847, tty: "/dev/ttys009" },
    65847: { ppid: 65830, tty: null },
    65830: { ppid: 1, tty: null }, // 人のペインから切り離されたデーモン
  };
  let err: unknown;
  try { findPane("claude", 66413, TERMINALS, fakeProc(tree)); } catch (e) { err = e; }
  expect(err).toBeInstanceOf(NotInSpecter);
  const msg = (err as Error).message;
  expect(msg).toContain("/dev/ttys009");
  expect(msg).toContain("pid 66413");
  expect(msg).toContain("pid 65830");
});

test("自分に tty が無くても、祖先が Specter の端末ならそのペインを返す", () => {
  const tree: Record<number, P> = {
    700: { ppid: 600, tty: null },
    600: { ppid: 70770, tty: "/dev/ttys003" },
    70770: { ppid: 1, tty: null },
  };
  const got = findPane("claude", 700, TERMINALS, fakeProc(tree));
  expect(got.term.id).toBe("term-3");
});
