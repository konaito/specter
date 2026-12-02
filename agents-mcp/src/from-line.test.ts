import { expect, test } from "bun:test";
import { fromLine, nodeNameFrom, withFromLine } from "./from-line.ts";

const PARENT = "bf47e898-1dc1-47e4-95ba-ed867660409e";
const NODE = "konaito-pro";
const BODY = "ok とだけ返して終わる\n\n（親 meta-76 からの依頼。終わったら SendMessage で meta-76 に報告して）\n";

// Claude Town の src-tauri/src/native/sessions.rs の caller_of と同じ規則。
function townCallerOf(text: string): string | null {
  const first = text.split("\n")[0] ?? "";
  if (!first.startsWith("from ")) return null;
  const parts = first.slice("from ".length).split(/\s+/).filter(Boolean);
  return parts.length >= 3 && parts[1] === "via" ? parts[0] : null;
}

// Claude Town の src-tauri/src/lib.rs の agent_sid8 と同じ規則。
function townAgentSid8(caller: string): string | null {
  if (!caller.startsWith("agent:")) return null;
  const body = caller.slice("agent:".length);
  const i = body.indexOf("/");
  if (i < 0) return null;
  const node = body.slice(0, i);
  const rest = body.slice(i + 1);
  const j = rest.indexOf("/");
  if (j < 0) return null;
  const sid = rest.slice(0, j);
  const role = rest.slice(j + 1);
  return node !== "" && /^[0-9a-f]{8}$/.test(sid) && role !== "" ? sid : null;
}

// ccn の src/identity/from-line.ts の PROMPT_RE と、先頭行を読む RE。
const CCN_PROMPT_RE = /^from (\S+) via (\S+)(?:\s|$)/;
const CCN_LINE_RE = /^from (\S+) via (\S+)\s*$/m;

// ccn の src/identity/agent-name.ts の parseAgent と同じ規則。
function ccnParseAgent(id: string): { node: string; sid?: string; role: string } | undefined {
  if (!id.startsWith("agent:")) return undefined;
  const body = id.slice("agent:".length);
  const i = body.indexOf("/");
  if (i <= 0 || i === body.length - 1) return undefined;
  const node = body.slice(0, i);
  const rest = body.slice(i + 1);
  const j = rest.indexOf("/");
  if (j > 0 && /^[0-9a-f]{8}$/.test(rest.slice(0, j)) && j < rest.length - 1) return { node, sid: rest.slice(0, j), role: rest.slice(j + 1) };
  return { node, role: rest };
}

test("from 行は agent:<ノード>/<親の sid 先頭8>/specter via <ノード>", () => {
  expect(fromLine(PARENT, NODE)).toBe("from agent:konaito-pro/bf47e898/specter via konaito-pro");
});

test("最初の文は from 行、空行、元の文の順になる", () => {
  expect(withFromLine(BODY, PARENT, NODE)).toBe(`from agent:konaito-pro/bf47e898/specter via konaito-pro\n\n${BODY}`);
});

test("Claude Town が最初の文から親の sid 先頭8を引ける", () => {
  const caller = townCallerOf(withFromLine(BODY, PARENT, NODE));
  expect(caller).toBe("agent:konaito-pro/bf47e898/specter");
  expect(townAgentSid8(caller!)).toBe("bf47e898");
  expect(PARENT.startsWith(townAgentSid8(caller!)!)).toBe(true);
});

test("ccn が最初の文から呼び手を読める（改行のままでも、空白に潰れていても）", () => {
  const prompt = withFromLine(BODY, PARENT, NODE);
  for (const text of [prompt, prompt.replace(/\n/g, " ")]) {
    const m = CCN_PROMPT_RE.exec(text);
    expect(m?.[1]).toBe("agent:konaito-pro/bf47e898/specter");
    expect(m?.[2]).toBe("konaito-pro");
  }
  const first = prompt.split("\n", 1)[0];
  expect(CCN_LINE_RE.exec(first)?.[1]).toBe("agent:konaito-pro/bf47e898/specter");
  expect(ccnParseAgent("agent:konaito-pro/bf47e898/specter")).toEqual({ node: "konaito-pro", sid: "bf47e898", role: "specter" });
});

test("親の sid 先頭8が小文字の16進でなければ付けない", () => {
  for (const sid of ["BF47E898-1dc1-47e4-95ba-ed867660409e", "root", "", "bf47e89", "bf47-898-1dc1", "ｂf47e898-1dc1"]) {
    expect(fromLine(sid, NODE)).toBeNull();
    expect(withFromLine(BODY, sid, NODE)).toBe(BODY);
  }
});

test("/ で始まる文には付けない（スラッシュコマンドのまま渡す）", () => {
  const slash = "/close-check\n\n（親 meta-76 からの依頼。終わったら SendMessage で meta-76 に報告して）\n";
  expect(withFromLine(slash, PARENT, NODE)).toBe(slash);
});

test("親が Grok でも、sessionId の先頭8文字が16進なので付く", () => {
  expect(fromLine("01a1d4a3-7764-7123-8cd9-43fcf64ebbca", NODE)).toBe("from agent:konaito-pro/01a1d4a3/specter via konaito-pro");
});

test("ノード名は ccn.json の name", () => {
  expect(nodeNameFrom(JSON.stringify({ name: "konaito-pro", port: 8787 }), "MacBooks.local")).toBe("konaito-pro");
});

test("ccn.json が無い、読めない、name が空ならホスト名の最初の . より前", () => {
  expect(nodeNameFrom(null, "MacBooks.local")).toBe("MacBooks");
  expect(nodeNameFrom("{ 壊れた json", "MacBooks.local")).toBe("MacBooks");
  expect(nodeNameFrom("null", "MacBooks.local")).toBe("MacBooks");
  expect(nodeNameFrom(JSON.stringify({ port: 8787 }), "MacBooks.local")).toBe("MacBooks");
  expect(nodeNameFrom(JSON.stringify({ name: "" }), "MacBooks.local")).toBe("MacBooks");
  expect(nodeNameFrom(JSON.stringify({ name: "  " }), "MacBooks.local")).toBe("MacBooks");
  expect(nodeNameFrom(JSON.stringify({ name: 42 }), "MacBooks.local")).toBe("MacBooks");
  expect(nodeNameFrom(null, "mini")).toBe("mini");
});

test("ノード名の使えない文字は - に置き換え、空になったら local", () => {
  expect(nodeNameFrom(JSON.stringify({ name: "my node/1" }), "h")).toBe("my-node-1");
  expect(nodeNameFrom(null, "内藤のMac.local")).toBe("---Mac");
  expect(nodeNameFrom(null, "")).toBe("local");
  expect(nodeNameFrom(null, ".local")).toBe("local");
});

test("置き換えたノード名でも、Town と ccn が読める行になる", () => {
  const node = nodeNameFrom(JSON.stringify({ name: "my node/1" }), "h");
  const prompt = withFromLine(BODY, PARENT, node);
  expect(townAgentSid8(townCallerOf(prompt)!)).toBe("bf47e898");
  expect(ccnParseAgent(CCN_PROMPT_RE.exec(prompt)![1])).toEqual({ node: "my-node-1", sid: "bf47e898", role: "specter" });
});
