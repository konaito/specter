#!/usr/bin/env bun
// specter-agents: Specter の分割ペインに子の Claude Code を起動し、親子ツリーを扱う MCP サーバー。
//
// 仕組み
// - 自分の特定: 祖先をたどり、先に Claude（~/.claude/sessions/<pid>.json）、無ければ Grok
//   （開いている ~/.grok/sessions/.../<id>/ と summary.json）を自分とする。tty から Specter のペインを引く。
//   fork したセッションのようにデーモンの裏の pty で動くときは、祖先の Specter のペインとみなす（pane.ts）。
// - 分割: Specter の AppleScript（split ... direction down/right with configuration）。world.ts
// - ツリー: ~/.specter/agents.json に親子関係を記録する（Specter は分割の木構造を外に出さないため）。registry.ts
// - 外から見える親子: 子の最初の文の1行目に from 行を付ける。Claude Town と ccn は、この行から親をたどる（from-line.ts）。
// - 会話: 親が Claude のときは SendMessage。親が Grok のときは、子が最後の返答に結論を書き、親は inspect_agent で読む。
// - 様子見: Claude のセッション状態と会話記録（~/.claude/projects/*/<id>.jsonl）を読む。
// - 道具の中身は core.ts。ここは MCP への登録だけ。

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { PERMISSION_MODES } from "./host.ts";
import { createCore } from "./core.ts";
import { realWorld } from "./world.ts";

const world = realWorld();
const core = createCore(world);
const MAX_DEPTH = world.maxDepth;
const IN_SPECTER = world.inSpecter;

function text(s: string) { return { content: [{ type: "text" as const, text: s }] }; }
function fail(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  return { content: [{ type: "text" as const, text: `失敗: ${msg}` }], isError: true };
}
// 道具を呼んだ中で親の交代（前のセッションの子の引き継ぎ）が起きたら、その案内を返り値の頭に1回だけ付ける
function run(f: () => string) {
  try {
    const out = f();
    const n = core.takeNotice();
    return text(n && !out.includes(n) ? `${n}\n\n${out}` : out);
  } catch (e) { return fail(e); }
}

const INSTRUCTIONS_SPECTER = `このセッションは Specter（Ghostty の改名版ターミナル）の中で動いている。
- 依頼を受けたら、作業を始める前に、仕事を単位に分けて依存関係を書き出す。そのうえで子を作るかを自分で決め、1行で人に伝えて、返事を待たずに進める。CLAUDE.md の session-inbox の「立てる前に提案して返事を待つ」は別の機械の子の規則で、spawn_child には当てはまらない（例:「データ更新は自分、ブレンド実験とレーティング実験を子2人に任せる」「全部が直列なので自分でやる」）。
- 子を作る合図: 「いっぱい」「全部」「できること」のような広い依頼。互いに独立した改善案や実験が2つ以上ある。学習やビルドの長い待ちの間に、別の独立した仕事がある。
- 自分でやる合図: 数回のツール呼び出しで終わる。前の結果が次の入力になる。判断の一貫性が大事で、文脈を分けると質が落ちる。
- 担当外の依頼は、量が少なくても自分でやらず子に任せる。担当外とは、自分の作業ディレクトリのプロジェクトとは別のプロジェクト、コミュニティ、サービスについての調べものや作業を指す（例: sidenote のセッションで、AI木曜会に出す投稿文を AI木曜会を調べて書く）。ls ~/Documents でその話題のディレクトリを探し（例: ~/Documents/aimokuyokai）、spawn_child の cwd に渡して子を作る。見つからなければ cwd を省いて子を作り、task に「当たるディレクトリが見つからなかった」と書く。
- 担当外の依頼を、ListAgents に出てくる既存のセッションへ SendMessage で渡さない。同じ話題のセッションが開いていても、新しく子を作る。既存のセッションに送るのは、人がそのセッションを名指しして送れと言ったときだけ。
- 例外として、作業ディレクトリが ~/Documents/meta の Meta セッションでは、読むだけの依頼（git log、ファイルの中身、プロセスや PR の状態を見て答える）は子を作らず自分で答えてよい。Meta はプロジェクトを持たず、どの依頼も担当外になるため。ファイルを書き換える作業は、これまでどおり対象のディレクトリを spawn_child の cwd に渡して子に任せる。
- 子を作るときは、ToolSearch で select:mcp__specter-agents__spawn_child,mcp__specter-agents__whoami を読み込み、Agent ツールではなく spawn_child を使う。子は分割ペインに Claude Code として起動し、人から見える。最初の子は自分の下、2人目以降は直前の子の右に並ぶ。
- リポジトリを書き換える子には、git worktree で別のブランチと作業ディレクトリを作り、spawn_child の cwd に渡す。データの準備など全員の前提になる仕事は、子を作る前に自分で済ませる。
- 重い計算（学習など）を同時に2つ以上走らせない。
- 作業を分ける前に whoami で自分の深さと子の数の上限を確かめる。子への追加の指示と子からの報告は SendMessage で行い、宛先は spawn_child が返す名前を使う。子の様子は list_tree と inspect_agent で見る。
- 子から終わりの報告を受け取り、中身を確かめたら、その返答の中で close_child で閉じる。手直しに使うかもしれないという理由で開けたままにしない。手直しが要るときは、成果物のパスと直す点を task に書いて新しい子を作る。`;

const INSTRUCTIONS_GROK = `このセッションは Specter（Ghostty の改名版ターミナル）の中で動く Grok です。
- 依頼を受けたら、作業を始める前に、仕事を単位に分けて依存関係を書き出す。そのうえで子を作るかを自分で決め、1行で人に伝えて、返事を待たずに進める。
- 子を作る合図: 「いっぱい」「全部」「できること」のような広い依頼。互いに独立した改善案や実験が2つ以上ある。学習やビルドの長い待ちの間に、別の独立した仕事がある。
- 自分でやる合図: 数回のツール呼び出しで終わる。前の結果が次の入力になる。判断の一貫性が大事で、文脈を分けると質が落ちる。
- 担当外の依頼は、量が少なくても自分でやらず子に任せる。ls ~/Documents でその話題のディレクトリを探し、spawn_child の cwd に渡す。見つからなければ cwd を省いて子を作り、task に「当たるディレクトリが見つからなかった」と書く。
- 例外として、作業ディレクトリが ~/Documents/meta の Meta セッションでは、読むだけの依頼は子を作らず自分で答えてよい。ファイルを書き換える作業は対象のディレクトリを spawn_child の cwd に渡す。
- ファイルを書き換える子は spawn_child だけで作る。ccn と spawn_subagent は使わない。子は分割ペインの Claude Code で、人から見える。最初の子は自分の下、2人目以降は直前の子の右に並ぶ。
- リポジトリを書き換える子には、git worktree で別のブランチと作業ディレクトリを作り、spawn_child の cwd に渡す。
- 重い計算（学習など）を同時に2つ以上走らせない。
- 作業を分ける前に whoami で深さと子の数の上限を確かめる。子の報告は inspect_agent で最後の返答を読む。追加の指示は新しい子に出す。
- 子から終わりの報告を受け取り、中身を確かめたら close_child で閉じる。手直しは、成果物のパスと直す点を task に書いて新しい子を作る。`;

const INSTRUCTIONS_OUTSIDE = "このセッションは Specter の外で動いているので、specter-agents のツールは使えない。";

const ownAtStart = IN_SPECTER ? core.findOwn() : null;
const grok = ownAtStart?.host === "grok";
// 道具が呼ばれる前でも、このペインに前のセッションの子孫が残っていると分かるように、案内の頭に書く（親の交代）。
// 起動を遅らせないように Apple event は使わない。失敗しても起動は止めない
let adoptHint: string | null = null;
try { adoptHint = ownAtStart ? core.startupHint(ownAtStart) : null; } catch {}

const server = new McpServer(
  { name: "specter-agents", version: "0.1.0" },
  { instructions: !IN_SPECTER ? INSTRUCTIONS_OUTSIDE : grok ? INSTRUCTIONS_GROK : `${adoptHint ? `${adoptHint}\n` : ""}${INSTRUCTIONS_SPECTER}` },
);

if (IN_SPECTER) {
  server.registerTool("whoami", {
    title: "自分の位置を確かめる",
    description: grok
      ? "ツリーの中での自分の位置を返す。名前、深さと上限、親、系譜、任された仕事、子の一覧と状態、あと何人子を作れるか。作業を分ける前に呼ぶ。"
      : "ツリーの中での自分の位置を返す。名前（SendMessage の宛先）、深さと上限、親、系譜、任された仕事、子の一覧と状態、あと何人子を作れるか。作業を分ける前と、親に報告する前に呼ぶ。",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => run(core.whoami));

  server.registerTool("spawn_child", {
    title: "子エージェントを分割ペインに起動する",
    description: grok
      ? "Specter の分割ペインに子の Claude Code を起動する。最初の子は自分の下、2人目以降は直前の子の右に並ぶ。子は task を最初の依頼として受け取ってすぐ動き出す。報告は inspect_agent で子の最後の返答を読む。追加の指示は新しい子に出す。自分のプロジェクトの外の依頼は、そのプロジェクトのディレクトリを cwd にして子に任せる。"
      : "Specter の分割ペインに子の Claude Code を起動する。最初の子は自分の下、2人目以降は直前の子の右に並ぶ。子は task を最初の依頼として受け取ってすぐ動き出す。返り値の名前が子の SendMessage の宛先。子は終わると SendMessage で報告してくる。互いに独立した仕事だけを分けること。自分のプロジェクトの外の依頼は、そのプロジェクトのディレクトリを cwd にして子に任せる（既存のセッションへ SendMessage で渡さない）。",
    inputSchema: {
      title: z.string().min(1).max(80).describe("子の仕事の短い見出し（ツリー表示に使う）"),
      task: z.string().min(1).describe("子への依頼文。子はこの会話を知らないので、目的・対象のファイル・終わりの条件・報告してほしい内容を全部書く"),
      name: z.string().optional().describe("子の名前（英数字・.・_・-）。省くと「自分の名前.番号」"),
      cwd: z.string().optional().describe("子の作業ディレクトリ。省くと自分と同じ"),
      permission_mode: z.enum(PERMISSION_MODES).optional().describe(
        grok
          ? "子の権限モード。省くと自分のモードを引き継ぐ"
          : "子の権限モード。省くと自分のモードを引き継ぐ（違うモードだと SendMessage が人の承認待ちで止まることがある）",
      ),
      model: z.string().optional().describe("子のモデル（例: sonnet, opus）。省くと既定"),
    },
  }, async (a) => run(() => {
    const self = core.resolveSelf();
    const { rec, anchor, direction, started, equalized, span, narrowed, recovered } = core.spawnChild(self, a);
    const where = anchor.sessionId === self.rec.sessionId ? "自分" : `子 ${anchor.name}`;
    const target = span.length && !narrowed ? `${where}とその子孫のペイン${span.length}枚をまとめた範囲` : `${where} のペイン`;
    return [
      `子「${rec.name}」を起動した。`,
      `- 置き場所: ${target}を${direction === "down" ? "下" : "右"}に分割${recovered ? "" : equalized ? "し、タブ内の分割の幅をそろえた" : "（幅をそろえる equalize_splits は失敗した）"}`,
      recovered ? `- 注意: 分割の AppleScript は失敗した（${recovered.split("。")[0]}）が、子のコマンドがペイン ${rec.tty} で起動していたので、そのペインを子の記録に入れた。幅はそろえていない` : "",
      narrowed ? `- 注意: 古い Specter.app なので範囲ごと割れず、${where}のペイン1枚を割った。${where}の子孫のペインは新しい子の列に入らない。Specter.app を新しくすると直る` : "",
      `- 深さ: ${rec.depth} / 上限 ${MAX_DEPTH}`,
      `- 権限モード: ${rec.permissionMode}`,
      `- 起動: ${started ? "セッションの開始を確認した" : "まだセッションが見えない（list_tree で確かめて）"}`,
      self.session.host === "grok"
        ? `- 報告: 子は最後の返答に結論を書く。inspect_agent で「${rec.name}」を読む。読み終わったら close_child で閉じる。追加の指示は新しい子に出す。`
        : `- 宛先: SendMessage の to に "${rec.name}" を入れれば追加の指示を送れる。終わったら子から報告が届く。報告を確かめたら、すぐ close_child で閉じる。`,
      `- 様子: inspect_agent で会話記録の最新部分を読める。`,
    ].filter(Boolean).join("\n");
  }));

  server.registerTool("list_tree", {
    title: "ツリー全体を見る",
    description: "自分が属するツリーを根から表示する。各エージェントの名前、状態（busy=作業中、idle=待機中、starting=起動中、exited=claude が終了、closed=ペインが閉じた）、深さ、仕事の見出し、本人が set_status で残した状態。",
    inputSchema: {
      include_closed: z.boolean().optional().describe("閉じたエージェントも表示する"),
    },
    annotations: { readOnlyHint: true },
  }, async (a) => run(() => core.listTree(a)));

  server.registerTool("inspect_agent", {
    title: "エージェントの様子を見る",
    description: "ツリー内のエージェント（主に自分の子孫）の様子を、会話記録から読む。最近の発言、使ったツール、受け取った文、失敗したツール、最後に動いた時刻、状態。報告を待つ間に進み具合や詰まりを確かめるのに使う。",
    inputSchema: {
      name: z.string().describe("見るエージェントの名前"),
      tail: z.number().int().min(1).max(60).optional().describe("最新から何件見るか（既定 15）"),
    },
    annotations: { readOnlyHint: true },
  }, async (a) => run(() => core.inspectAgent(a)));

  server.registerTool("set_status", {
    title: "自分の状態を残す",
    description: "自分がいま何をしていて、どこで止まっているかをツリーに残す。親や兄弟が list_tree と inspect_agent で見る。状態が変わったときに呼ぶ。",
    inputSchema: {
      state: z.enum(["working", "blocked", "waiting", "done"]).describe("working=作業中、blocked=詰まっている、waiting=返事待ち、done=終わった"),
      note: z.string().min(1).max(200).describe("一言の説明（何をしているか、何に詰まっているか、何を待っているか）"),
    },
  }, async (a) => run(() => core.setStatus(a)));

  server.registerTool("close_child", {
    title: "子を閉じる",
    description: "自分の子孫の Claude Code を終了させ、そのペインを閉じる。閉じる前に、報告を受け取ったか inspect_agent で確かめること。子がさらに子を持っているときは recursive を true にしないと断る。",
    inputSchema: {
      name: z.string().describe("閉じる子の名前"),
      recursive: z.boolean().optional().describe("その子の子孫もまとめて閉じる"),
    },
    annotations: { destructiveHint: true },
  }, async (a) => run(() => core.closeChild(a)));

  server.registerTool("focus_agent", {
    title: "ペインに注目を移す",
    description: "指定したエージェントのペインに Specter のフォーカスを移す。人に見てほしいペインを前に出すときに使う。",
    inputSchema: { name: z.string().describe("フォーカスするエージェントの名前") },
  }, async (a) => run(() => core.focusAgent(a)));
}

await server.connect(new StdioServerTransport());
// 応答できるようになってから、自分とペインを先に求めておく。失敗しても道具を呼んだときに同じ失敗を返す
if (IN_SPECTER) setTimeout(() => { try { core.warm(); } catch {} }, 0);
