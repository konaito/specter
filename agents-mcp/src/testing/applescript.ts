// AppleScript の文を読むテスト用の小道具。文字列リテラルの中身は空にしてから構文を見る。
const LIT = /"((?:[^"\\]|\\.)*)"/g;

export function decodeLiteral(body: string): string {
  return body.replace(/\\(.)/g, "$1");
}

// tell の中（ブロックの tell … end tell と、1行の tell … to …）を、文字列の中身を消した形で返す
export function tellBodies(script: string): string[] {
  const lines = script.replace(LIT, '""').split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!/^tell\b/.test(l)) continue;
    const oneLine = /^tell\b.*?\bto\b(.*)$/.exec(l);
    if (oneLine) { out.push(oneLine[1]); continue; }
    let depth = 1;
    const body: string[] = [];
    for (i++; i < lines.length; i++) {
      const t = lines[i].trim();
      if (/^tell\b/.test(t) && !/\bto\b/.test(t)) depth++;
      if (/^end tell\b/.test(t) && --depth === 0) break;
      body.push(lines[i]);
    }
    out.push(body.join("\n"));
  }
  return out;
}
