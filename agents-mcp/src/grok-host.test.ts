import { expect, test } from "bun:test";
import { grokAgentName, grokPermissionMode, parseGrokSessionFromLsof } from "./grok-host.ts";

const LSOF_LINE = "grok-maco 7224 konaito   26w      REG               1,16    243296           158296450 /Users/konaito/.grok/sessions/%2FUsers%2Fkonaito%2FDocuments%2Fmeta/01a1d4a3-7764-7123-8cd9-43fcf64ebbca/events.jsonl";

test("lsof の行からセッションのディレクトリと ID を取る", () => {
  const got = parseGrokSessionFromLsof(LSOF_LINE + "\n");
  expect(got?.sessionId).toBe("01a1d4a3-7764-7123-8cd9-43fcf64ebbca");
  expect(got?.sessionDir).toBe("/Users/konaito/.grok/sessions/%2FUsers%2Fkonaito%2FDocuments%2Fmeta/01a1d4a3-7764-7123-8cd9-43fcf64ebbca");
});

test("セッションのパスが無い出力は null", () => {
  expect(parseGrokSessionFromLsof("grok 1 txt REG /tmp/plain.txt")).toBeNull();
});

test("名前は grok- とセッション ID の先頭8文字", () => {
  expect(grokAgentName("01a1d4a3-7764-7123-8cd9-43fcf64ebbca")).toBe("grok-01a1d4a3");
});

test("権限モードは引数にあればそれを使い、無ければ bypassPermissions", () => {
  expect(grokPermissionMode("grok")).toBe("bypassPermissions");
  expect(grokPermissionMode("grok --yolo")).toBe("bypassPermissions");
  expect(grokPermissionMode("grok --permission-mode plan")).toBe("plan");
  expect(grokPermissionMode("grok --permission-mode acceptEdits")).toBe("acceptEdits");
});
