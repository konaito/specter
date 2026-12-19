// 2026-12-19、親が「終わったら子から報告が届く」を読んで待つだけにし、API エラーで報告せずに止まった子2人に約2.3時間気づかなかった。
import { expect, test } from "bun:test";
import { childSystemPrompt, spawnContactLines, WATCH_CHILDREN_RULE } from "./core.ts";

test("spawn_child の返り文: 親が claude なら、子の名前で notify_when_idle の購読を促し、報告を待つだけの文は無い", () => {
  const got = spawnContactLines("kid.1", "claude").join("\n");
  expect(got).toContain(`SendMessage(to="kid.1", notify_when_idle: true)`);
  expect(got).toContain("inspect_agent");
  expect(got).toContain("利用上限");
  expect(got).toContain("API エラー");
  expect(got).toContain("close_child");
  expect(got).toContain("message と notify_when_idle: true を同じ呼び出し");
  expect(got).not.toContain("終わったら子から報告が届く");
});

test("spawn_child の返り文: 親が grok なら SendMessage の購読を書かない", () => {
  const got = spawnContactLines("kid.1", "grok").join("\n");
  expect(got).not.toContain("notify_when_idle");
  expect(got).toContain(`inspect_agent で「kid.1」を読む`);
});

test("子の system prompt に、自分が作った子を購読する決まりが入る（親が claude と grok）", () => {
  for (const parentHost of ["claude", "grok"] as const) {
    const got = childSystemPrompt({ name: "c", parentName: "p", parentHost, lineagePath: "r › p › c", depth: 1, maxDepth: 2, title: "t", cwd: "/w" });
    expect(got).toContain(WATCH_CHILDREN_RULE);
  }
  expect(WATCH_CHILDREN_RULE).toContain("notify_when_idle: true");
});

test("idle の子は購読し直さない: いま購読するとすぐ通知が来るので、busy のときだけ購読し直す", () => {
  const got = spawnContactLines("kid.1", "claude").join("\n");
  for (const text of [got, WATCH_CHILDREN_RULE]) {
    expect(text).toContain("busy");
    expect(text).toContain("idle のまま");
    expect(text).toContain("すぐ通知が来る");
    expect(text).toContain("購読しない");
    expect(text).not.toContain("閉じない子は");
  }
});
