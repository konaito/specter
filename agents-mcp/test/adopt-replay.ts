#!/usr/bin/env bun
// 親の交代を、本物のレジストリの写しで再生する（読むだけ。本物の ~/.specter には書かない）。
// 使い方: bun run test/adopt-replay.ts <写しを置いた stateDir> <セッションファイル(~/.claude/sessions/<pid>.json の写し)> <ペイン一覧の写し> [--tty /dev/ttysNNN]
// - ペイン一覧の写し: 1行目に id、2行目に tty を、US（\x1f）区切りで並べたもの
// - spawn・close・focus・equalize は呼ばれたら止める
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createCore, type Term, type World } from "../src/core.ts";
import { realWorld } from "../src/world.ts";
import { readClaudeSessions } from "../src/claude-host.ts";
import { ttyOf } from "../src/proc.ts";
import type { SessionInfo } from "../src/host.ts";

const [stateDir, sessionFile, termsFile] = process.argv.slice(2);
if (!stateDir || !sessionFile || !termsFile) { console.error("使い方: adopt-replay.ts <stateDir> <session.json> <terminals.txt> [--tty /dev/ttysNNN]"); process.exit(64); }
if (resolve(stateDir) === resolve(join(homedir(), ".specter"))) { console.error("本物の ~/.specter は使わない。写しを一時ディレクトリに置いて"); process.exit(2); }
if (!existsSync(join(stateDir, "agents.json"))) { console.error(`${stateDir}/agents.json が無い`); process.exit(2); }
const ti = process.argv.indexOf("--tty");

const s = JSON.parse(readFileSync(sessionFile, "utf8"));
const own: SessionInfo = { host: "claude", pid: s.pid, sessionId: s.sessionId, cwd: s.cwd, name: s.name, status: s.status };
const [ids, ttys] = readFileSync(termsFile, "utf8").split("\n");
const terms: Term[] = ids.split("\x1f").map((id, i) => ({ id, tty: ttys.split("\x1f")[i], title: "" }));
const myTty = ti > 0 ? process.argv[ti + 1] : ttyOf(own.pid);
const forbid = (what: string) => () => { throw new Error(`再生では ${what} を呼ばない`); };

const w: World = {
  ...realWorld({ SPECTER_AGENTS_STATE_DIR: stateDir }),
  stateDir,
  inSpecter: true,
  findOwn: () => own,
  sessions: () => { const m = readClaudeSessions(); m.set(own.sessionId, own); return m; },
  terminals: () => terms,
  findPane: () => {
    const term = terms.find((t) => t.tty === myTty);
    if (!term) throw new Error(`tty ${myTty} のペインが写しに無い`);
    return { term, tty: myTty! };
  },
  ttyOf: () => myTty,
  permissionMode: () => "bypassPermissions",
  split: forbid("split"), equalize: forbid("equalize"), closeTerminal: forbid("close"), focus: forbid("focus"), kill: forbid("kill"),
};

const core = createCore(w);
console.log(`== instructions の頭（起動時、道具を呼ぶ前） ==\n${core.startupHint(own) ?? "（なし）"}\n`);
const who = core.whoami();
const n = core.takeNotice();
console.log(`== 最初の道具の返り値の頭 ==\n${n ?? "（なし）"}\n`);
console.log(`== whoami（${own.name}、sessionId ${own.sessionId}） ==\n${who}\n`);
console.log(`== list_tree ==\n${core.listTree({})}`);
