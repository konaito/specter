// 子の最初の文の1行目に付ける from 行。Claude Town と ccn は、この行から親をたどる。
// 形は ccn（claude-code-nodes の src/identity/from-line.ts と agent-name.ts）と同じ
// `from agent:<ノード>/<親の sessionId の先頭8文字>/<役割> via <ノード>`。
import { readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

// 役割は固定。lobby は ccn の深さの数え方（src/api/depth.ts）が特別に扱うので使わない。
const ROLE = "specter";
const SID8 = /^[0-9a-f]{8}$/;

function sanitizeNode(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]/g, "-") || "local";
}

// ノード名。ccn.json の name を使い、無ければホスト名の最初の . より前を使う。
// ccn はノード名が自分と違うと peer へ深さを聞きに行くので、作り話の名前にしない。
export function nodeNameFrom(ccnJson: string | null, host: string): string {
  let name = "";
  if (ccnJson !== null) {
    try {
      const n = (JSON.parse(ccnJson) as { name?: unknown } | null)?.name;
      if (typeof n === "string") name = n.trim();
    } catch {}
  }
  return sanitizeNode(name || host.split(".")[0]);
}

// 設定は呼ばれたときに読む。読めなくても例外を外に出さない。
export function readNodeName(): string {
  let ccnJson: string | null = null;
  try { ccnJson = readFileSync(join(homedir(), ".config", "ccn", "ccn.json"), "utf8"); } catch {}
  let host = "";
  try { host = hostname(); } catch {}
  return nodeNameFrom(ccnJson, host);
}

// 親の sessionId の先頭8文字が小文字の16進でなければ null。
export function fromLine(parentSessionId: string, node: string): string | null {
  const sid8 = parentSessionId.slice(0, 8);
  if (!SID8.test(sid8)) return null;
  return `from agent:${node}/${sid8}/${ROLE} via ${node}`;
}

// 最初の文の先頭に from 行と空行を付ける。
// / で始まる文はスラッシュコマンドとして動くので、付けずにそのまま返す。
export function withFromLine(prompt: string, parentSessionId: string, node: string): string {
  if (prompt.startsWith("/")) return prompt;
  const line = fromLine(parentSessionId, node);
  return line === null ? prompt : `${line}\n\n${prompt}`;
}
