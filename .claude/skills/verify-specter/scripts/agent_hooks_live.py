#!/usr/bin/env python3
"""試験用 Specter のペインで本物の claude を動かし、claude-config の hook が書いた状態ファイルと claude 自身の OSC 7501 から、
進捗バーが仕様 §8 のとおりに出るかを確かめる（konaito/specter#9 と konaito/claude-config#8 の通し）。

  uv run --with pillow --with numpy agent_hooks_live.py --pid <試験用 app の pid> --out <証拠の置き場> \\
      --hooks-repo <claude-config の worktree> [--claude <claude の実行ファイル>] [--scenes <場面,...>] [--real-max 10]

場面:
  main    本命。通常の応答の後、close-check（本物）が ok を出して緑。次の依頼で緑が消える
  race    §9-16。判定中に新しい依頼を送る。前の判定の緑と赤が出ない
  queued  応答中に打った依頼。前の turn の ok で緑にならない（契約 v1.2 の E）。実行中の Bash を背面に回して同じ turn に取り込むことが多い
  queued-noups  背面のサブエージェントの通知の turn の最中に打った依頼。UPS なしの turn（契約 v1.2 の D）で前の turn の ok を出さない
  compact §9-15。/compact の間に緑が残らない
  red     git の一時ディレクトリに未コミットのファイルを作らせ、close-check（本物）の ng で赤
  fg      §9-8。前面のサブエージェントの間は青で、紫にならない
  bg      §9-9 と 11。背面のサブエージェントの間は紫、終わったら紫が消える
  par     §9-10。背面のサブエージェント2体で紫
  bgbash  §9-11。背面の Bash の間は紫、終わったら紫が消える
  attn    §9-12。背面の Bash と許可待ちが重なると黄
  restart §9-19。claude が動いているペインのある試験用 app を止めて開き直し、古い状態が出ない

main、race、queued、compact は close-check の hook を入れたセッション（ペイン 0、git の外）、red は同じ設定の別のセッション
（ペイン 2、git init した一時ディレクトリ）、fg から attn は close-check の hook を抜いたセッション（ペイン 1）で流す。
close-check の runner は --claude の版を CLOSE_CHECK_CLAUDE の wrapper から起動する。wrapper は起動を cc-calls.log に数え、
--real-max を超えたら claude を呼ばずに終了コード 3 で抜ける。

hook は claude-config の worktree の settings.json から `# agent-state` と `# close-check-state` の付いたものだけを、
verify-claude-config の build_settings.py で抜き、worktree の hooks/ を指す形にして `--settings` で渡す。
状態ファイルは本物の置き場（~/.local/state/specter/agent-status/）に書かれる。終わるときに、このセッションの sid の分と、
~/.claude/close-check/<sid>.* を消す。会話の要約（close-check の context.txt と .md）は証拠に写さない。

証拠（<out>/）:
  scenes.tsv     場面ごとの PASS/FAIL、期待、実際、秒、撮影
  timeline.tsv   バーの phase、7501 の根、hook、状態ファイル、close-check の起動を時刻順に並べたもの
  states.jsonl   状態ファイルと close-check の状態を 0.1 秒ごとに見た変化（会話の本文は入らない）
  hooks.jsonl    obs.py の記録用 hook の出力（文字列は決まったキーの値だけが残る）
  log.txt        Specter の log stream
  cc-calls.log   close-check の runner が claude を起動した記録
  shots/         撮影
終了コード: 0 は全部 PASS、1 は FAIL がある、2 は準備の失敗。
"""
import argparse
import datetime
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import agent_live  # noqa: E402

STATE_DIR = agent_live.STATE_DIR
CC_DIR = os.path.expanduser("~/.claude/close-check")
HERE = os.path.dirname(os.path.abspath(__file__))
WT = os.path.abspath(os.path.join(HERE, "../../../.."))
BLUE = "(?:runningUnknown|mainRunning)"
LOG_RE = re.compile(r"(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+).*agent (indicator|root) tty=(\S+) (?:phase|root)=(\S+)(?: activeSince=(\S+))?(?: restingSince=(\S+))?")
SESSION_A, SESSION_B, SESSION_C, SESSION_D = ("A", "B", "C", "D")
SCENES_A = ("main", "race", "queued", "queued-noups", "compact")
SCENES_B = ("fg", "bg", "par", "bgbash", "attn")


def now():
    return time.time()


def build_settings(repo, out, wrapper, with_close_check, stop_delay=0.0):
    tmp = os.path.join(out, "settings-src")
    os.makedirs(tmp, exist_ok=True)
    path = os.path.join(out, "settings-full.json" if with_close_check else "settings-no-close-check.json")
    subprocess.run(["/usr/bin/python3", os.path.join(repo, ".claude/skills/verify-claude-config/scripts/build_settings.py"),
                    repo, tmp, out, path], check=True, capture_output=True, text=True)
    settings = json.load(open(path))
    prefix = re.compile(r"env -u CLOSE_CHECK_CHILD AGENT_STATE_DIR=\S+ HOME=\S+ CLOSE_CHECK_CLAUDE=\S+ FAKE_DIR=\S+ /usr/bin/python3 ")
    replaced = 0
    for event in list(settings["hooks"]):
        groups = []
        for group in settings["hooks"][event]:
            hooks = []
            for h in group["hooks"]:
                cmd = h.get("command", "")
                if "# close-check-state" in cmd and not with_close_check:
                    continue
                if "# agent-state" in cmd or "# close-check-state" in cmd:
                    new, n = prefix.subn(f"env -u CLOSE_CHECK_CHILD CLOSE_CHECK_CLAUDE={wrapper} /usr/bin/python3 ", cmd)
                    if n != 1:
                        raise SystemExit(f"想定外の hook の形: {cmd}")
                    if event == "Stop" and stop_delay > 0:
                        new = f"sleep {stop_delay}; {new}"
                    replaced += 1
                    h = dict(h, command=new)
                hooks.append(h)
            if hooks:
                groups.append(dict(group, hooks=hooks))
        settings["hooks"][event] = groups
    text = json.dumps(settings)
    for bad in ("/.claude/hooks/", tmp, "fake-claude", "cc-home", "FAKE_DIR"):
        if bad in text:
            raise SystemExit(f"試験の設定に {bad} が残っている: {path}")
    want = 18 if with_close_check else 15
    if replaced != want:
        raise SystemExit(f"差し替えた hook が {replaced} 件（{want} 件のはず）: {path}")
    json.dump(settings, open(path, "w"), indent=2, ensure_ascii=False)
    shutil.rmtree(tmp, ignore_errors=True)
    return path


def write_wrapper(path, real_claude, calls, real_max, mode_file):
    with open(path, "w") as f:
        f.write(f"""#!/bin/bash
ts() {{ /usr/bin/python3 -c 'import time; print(f"{{time.time():.3f}}")'; }}
mode=$(cat {mode_file} 2>/dev/null || echo real)
if [ "$mode" != real ]; then
  cat >/dev/null
  echo "$$ $(ts) fake-$mode" >> {calls}
  sleep 3
  printf '%s' '{{"structured_output":{{"status":"'"$mode"'","short":"fake '"$mode"'","report":"fake close-check"}},"total_cost_usd":0}}'
  exit 0
fi
n=$(grep -c ' real-start$' {calls} 2>/dev/null || true)
if [ "${{n:-0}}" -ge {real_max} ]; then echo "$$ $(ts) refused" >> {calls}; exit 3; fi
echo "$$ $(ts) real-start" >> {calls}
{real_claude} "$@"
rc=$?
echo "$$ $(ts) real-end rc=$rc" >> {calls}
exit $rc
""")
    os.chmod(path, 0o755)


class Recorder(threading.Thread):
    KEYS = ("turnId", "main", "closeCheck", "interrupted", "lifecycle", "attention", "updatedAt", "seq", "pid", "tty")

    def __init__(self, out, ttys):
        super().__init__(daemon=True)
        self.path = os.path.join(out, "states.jsonl")
        self.ttys = ttys
        self.halt = threading.Event()
        self.lock = threading.Lock()
        self.latest = {}
        self.sids = set()

    def snapshot(self, d):
        snap = {k: d.get(k) for k in self.KEYS}
        sub = d.get("subagents") or {}
        bg = d.get("background") or {}
        snap["subagents"] = {"active": len(sub.get("active") or []), "tracking": sub.get("tracking")}
        snap["background"] = {"state": bg.get("state"), "count": bg.get("count")}
        return snap

    def run(self):
        last = {}
        with open(self.path, "a") as fh:
            while not self.halt.is_set():
                for path in glob.glob(os.path.join(STATE_DIR, "claude-code-*.json")):
                    try:
                        d = json.load(open(path))
                    except Exception:
                        continue
                    if d.get("tty") not in self.ttys():
                        continue
                    sid = d.get("sessionId")
                    snap = self.snapshot(d)
                    cc = None
                    try:
                        c = json.load(open(os.path.join(CC_DIR, f"{sid}.json")))
                        cc = {k: c.get(k) for k in ("status", "turn_id", "pid", "updated_at", "short")}
                    except Exception:
                        pass
                    with self.lock:
                        self.sids.add(sid)
                        self.latest[sid] = (snap, cc)
                    for kind, value in (("agent", snap), ("closecheck", cc)):
                        if last.get((kind, sid)) != value:
                            last[(kind, sid)] = value
                            fh.write(json.dumps({"ts": now(), "kind": kind, "sid": sid, "state": value}, ensure_ascii=False) + "\n")
                            fh.flush()
                time.sleep(0.1)

    def get(self, sid):
        with self.lock:
            return self.latest.get(sid, (None, None))


class Run:
    def __init__(self, live, args, out):
        self.live = live
        self.args = args
        self.out = out
        self.panes = []
        self.sessions = {}
        self.results = open(os.path.join(out, "scenes.tsv"), "w")
        self.results.write("scene\tspec\tresult\texpected\tactual\tseconds\tshots\n")
        self.failed = 0
        self.marks = []
        self.recorder = Recorder(out, lambda: {p["tty"] for p in self.panes})
        self.hooks_path = os.path.join(out, "hooks.jsonl")
        self.calls = os.path.join(out, "cc-calls.log")
        self.mode_file = os.path.join(out, "cc-mode")
        self.work = f"/private/tmp/specter-integ-{os.getpid()}"
        self.ended = []

    def record(self, scene, spec, ok, expected, actual, seconds="", shots=""):
        result = "PASS" if ok is True else "FAIL" if ok is False else ok
        if ok is False:
            self.failed += 1
        self.results.write(f"{scene}\t{spec}\t{result}\t{expected}\t{actual}\t{seconds}\t{shots}\n")
        self.results.flush()
        self.live.log(f"[{result}] {scene} ({spec}) expected={expected} actual={actual} {seconds}")

    def mark(self, label):
        self.marks.append((now(), label))

    def events(self, tty, t0, t1=None, kind="indicator"):
        out = []
        for line in open(self.live.log_path, errors="replace"):
            m = LOG_RE.match(line)
            if not m or m.group(2) != kind or m.group(3) != tty:
                continue
            t = datetime.datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S.%f").timestamp()
            if t >= t0 - 0.05 and (t1 is None or t <= t1):
                out.append((t, m.group(4), m.group(5)))
        return out

    def phases(self, tty, t0, t1=None):
        return [p for _, p, _ in self.events(tty, t0, t1)]

    def hooks(self, sid, since, name=None):
        out = []
        try:
            for line in open(self.hooks_path):
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                p = row.get("payload") or {}
                if row.get("ts", 0) > since and p.get("session_id") == sid and (name is None or row.get("event") == name):
                    out.append(row)
        except FileNotFoundError:
            pass
        return out

    def wait_hook(self, sid, name, since, timeout=90, pred=lambda r: True, interval=0.2):
        end = now() + timeout
        while now() < end:
            for row in self.hooks(sid, since, name):
                if pred(row):
                    return row
            time.sleep(interval)
        return None

    def wait_state(self, sid, pred, timeout=90):
        end = now() + timeout
        while now() < end:
            snap, cc = self.recorder.get(sid)
            if snap is not None and pred(snap, cc):
                return now()
            time.sleep(0.1)
        return None

    def states(self, sid, t0, t1=None):
        rows = []
        for line in open(os.path.join(self.out, "states.jsonl")):
            r = json.loads(line)
            if r["sid"] == sid and r["kind"] == "agent" and (t1 is None or r["ts"] <= t1):
                rows.append(r)
        before = [r for r in rows if r["ts"] < t0]
        return ([before[-1]] if before else []) + [r for r in rows if r["ts"] >= t0]

    def state_at(self, sid, t):
        rows = [r for r in self.states(sid, 0) if r["ts"] <= t]
        return rows[-1]["state"] if rows else None

    def shot(self, scene, pane, want):
        found = self.live.bars(self.live.capture(scene, frames=3, gap=0.35))
        if found is None:
            return f"{scene}:screen-unavailable", None
        mine = [b for b in found if abs(b["y"] - pane["y"]) <= 3 and b["x0"] >= pane["x0"] - 3 and b["x1"] <= pane["x1"] + 3]
        for b in mine:
            if b["shape"] == "steady" and b["x1"] - b["x0"] < 0.9 * (pane["x1"] - pane["x0"]):
                b["shape"] = "partial"
        got = " ".join(f"{b['tint']}/{b['shape']}" for b in mine) or "none"
        return f"{scene}:{got}", got == want

    def launch(self, name, pane, cwd, settings, extra_env=""):
        os.makedirs(os.path.join(self.out, "claude-dbg"), exist_ok=True)
        debug = os.path.join(self.out, "claude-dbg", f"debug-{name}.log")
        env = f"CLAUDE_CONFIG_DIR={os.environ['CLAUDE_CONFIG_DIR']} " if os.environ.get("CLAUDE_CONFIG_DIR") else ""
        t0 = now()
        self.live.type_text(pane, f"cd {cwd} && env {env}{extra_env}{self.args.claude} --debug-file {debug} --setting-sources project,local "
                                  f"--settings {settings} --strict-mcp-config --model haiku")
        end = now() + 60
        while now() < end and not (os.path.exists(debug) and "programStatus=yes" in open(debug, errors="replace").read()):
            time.sleep(0.5)
        sid = None
        trust_at = now() + 8
        trusted = False
        while now() < end and sid is None:
            if not trusted and now() > trust_at:
                self.live.key(pane, "arrowDown")
                time.sleep(0.3)
                self.live.key(pane, "enter")
                trusted = True
                self.live.log(f"session {name}: SessionStart が来ないので、フォルダの信頼の確認で「Yes, I trust this folder」を選んだ")
            for path in glob.glob(os.path.join(STATE_DIR, "claude-code-*.json")):
                try:
                    d = json.load(open(path))
                except Exception:
                    continue
                if d.get("tty") == pane["tty"] and (d.get("main") or {}).get("state") == "idle" and d.get("lifecycle") == "alive" \
                        and os.path.getmtime(path) >= t0 - 1:
                    sid = d["sessionId"]
            time.sleep(0.3)
        if sid is None:
            raise SystemExit(f"セッション {name} の状態ファイルが {pane['tty']} にできない（.hook-errors.log を見る）")
        matched = None
        end = now() + 10
        while now() < end and matched is None:
            for line in open(self.live.log_path, errors="replace"):
                if f"agent status file name=claude-code-{sid}.json match=matched" in line:
                    matched = line
            time.sleep(0.3)
        self.sessions[name] = {"name": name, "sid": sid, "pane": pane, "cwd": cwd, "debug": debug}
        self.record(f"start-{name}", "1", matched is not None, "状態ファイルが照合される（match=matched）",
                    f"sid={sid[:8]} tty={pane['tty']} match={'matched' if matched else 'none'} trust_enter={trusted}", f"{now() - t0:.1f}")
        time.sleep(1.5)
        return sid

    def first_blue(self, tty, since, timeout=60):
        return self.live.wait_phase(tty, BLUE, since, timeout)

    def blocked_between(self, tty, t0, t1, bad):
        return [p for p in self.phases(tty, t0, t1) if p in bad]

    def idle_between_scenes(self, name, timeout=120, quiet=3.0):
        sid, tty = self.sessions[name]["sid"], self.sessions[name]["pane"]["tty"]
        end = now() + timeout
        while now() < end:
            snap, _ = self.recorder.get(sid)
            last = self.events(tty, now() - 3600)[-1:]
            resting = not last or (last[0][1] == "none" and now() - last[0][0] >= quiet)
            if snap and resting and snap["main"]["state"] == "idle" and snap["subagents"]["active"] == 0 \
                    and snap["background"]["state"] != "running":
                return True
            time.sleep(0.5)
        self.live.log(f"idle_between_scenes {name}: {timeout}s で落ち着かない")
        return False

    def wait_runners(self, timeout=180):
        end = now() + timeout
        sids = [s["sid"] for s in self.sessions.values()]
        while now() < end:
            ps = subprocess.run(["ps", "-ax", "-o", "command="], capture_output=True, text=True).stdout
            if not any(f"close-check-state.py --run {sid}" in ps for sid in sids):
                return True
            time.sleep(1)
        return False

    def close_check_ok(self, sid):
        return lambda s, c: s["closeCheck"]["state"] in ("ok", "ng", "error") and s["closeCheck"]["turnId"] == s["turnId"]


def scene_main(run):
    s = run.sessions[SESSION_A]
    sid, pane, tty = s["sid"], s["pane"], s["pane"]["tty"]
    run.mark("main")
    t0 = now()
    run.live.type_text(pane, "Reply with exactly the word OK and nothing else. Do not use any tools.")
    t_blue = run.first_blue(tty, t0, 60)
    t_chk = run.live.wait_phase(tty, "closeChecking", t0, 120)
    shots = []
    ok_chk = ok_green = False
    if t_chk:
        name, ok_chk = run.shot("main-checking", pane, "gray/bounce")
        shots.append(name)
    t_res = run.live.wait_phase(tty, "(?:closeOK|closeNG)", t0, 300)
    if t_res:
        name, ok_green = run.shot("main-green", pane, "green/steady")
        shots.append(name)
    seq = run.phases(tty, t0)
    st = run.state_at(sid, now())
    ups = run.hooks(sid, t0 - 1, "UserPromptSubmit")
    stop = run.hooks(sid, t0 - 1, "Stop")
    roots = run.events(tty, t0 - 1, kind="root")
    ok_at = next((r["state"]["closeCheck"]["updatedAt"] for r in run.states(sid, t0) if r["state"]["closeCheck"]["state"] == "ok"
                  and r["state"]["closeCheck"]["turnId"] == r["state"]["turnId"]), None)
    t_ok = run.live.wait_phase(tty, "closeOK", t0, 1)
    order = []
    if ups:
        order.append(f"UPS={ups[0]['ts']:.3f}")
    order += [f"root:{p}@{a}" for t, p, a in roots]
    if stop:
        order.append(f"Stop={stop[0]['ts']:.3f}")
    if st:
        order.append(f"main.updatedAt={st['main'].get('updatedAt')}")
    with open(os.path.join(run.out, "main-order.txt"), "w") as f:
        f.write("\n".join(order) + "\n")
    bad = run.blocked_between(tty, t0, now(), {"closeNG", "backgroundOnly", "attention"})
    ok = bool(t_blue and t_chk and t_ok and ok_green and not bad and ok_chk)
    run.record("main", "本命", ok, "青 → 灰の往復 → 緑（撮影で gray/bounce と green/steady）",
               ">".join(seq) + f" ; shots_ok=checking:{ok_chk},green:{ok_green}",
               f"ok書込→緑 {t_ok - ok_at:.3f}s" if (t_ok and ok_at) else "-", " ".join(shots))
    return t_ok is not None


def scene_next_and_race(run, race):
    s = run.sessions[SESSION_A]
    sid, pane, tty = s["sid"], s["pane"], s["pane"]["tty"]
    run.mark("next")
    t1 = now()
    run.live.type_text(pane, "Reply with exactly the word YES and nothing else. Do not use any tools.")
    t_gone = run.live.wait_phase(tty, f"(?:{BLUE[3:-1]}|none|unknown|closeChecking|closeNG)", t1, 30)
    first = run.phases(tty, t1)
    run.record("next", "本命（次の依頼で緑が消える）", bool(t_gone and first and re.fullmatch(BLUE, first[0])),
               "依頼を送ると緑が青に変わる", ">".join(first[:3]), f"送信→表示 {t_gone - t1:.3f}s" if t_gone else "-")
    if not race:
        run.wait_state(sid, run.close_check_ok(sid), 300)
        return
    run.mark("race")
    t_chk = run.live.wait_phase(tty, "closeChecking", t1, 120)
    if not t_chk:
        run.record("race", "16", False, "判定中に新しい依頼", "判定中にならなかった")
        return
    time.sleep(1.0)
    snap_b, cc_b = run.recorder.get(sid)
    turn_b = snap_b["turnId"]
    t2 = now()
    run.live.type_text(pane, "Reply with exactly the word NO and nothing else. Do not use any tools.")
    ups = run.wait_hook(sid, "UserPromptSubmit", t2 - 0.5, 30)
    turn_c = (ups or {}).get("payload", {}).get("prompt_id")
    t_chk_c = run.live.wait_phase(tty, "closeChecking", t2, 120)
    t_res = run.live.wait_phase(tty, "(?:closeOK|closeNG)", t2, 300)
    shots = []
    ok_shot = None
    if t_res:
        name, ok_shot = run.shot("race-final", pane, "green/steady")
        shots.append(name)
    seq = run.phases(tty, t2)
    early = run.blocked_between(tty, t2, (t_chk_c or now()) - 0.01, {"closeOK", "closeNG", "unknown"})
    st_res = run.state_at(sid, t_res) if t_res else None
    for_c = bool(st_res and st_res["turnId"] == turn_c and st_res["closeCheck"]["turnId"] == turn_c)
    b_results = [r for r in run.states(sid, t2) if r["state"]["closeCheck"]["turnId"] == turn_b
                 and r["state"]["closeCheck"]["state"] in ("ok", "ng")]
    ok = bool(turn_c and turn_c != turn_b and t_chk_c and t_res and not early and for_c and not b_results)
    run.record("race", "16", ok, "判定中に送った後、新しい依頼の判定が出るまで緑・赤・灰の静止が出ず、最後の結果は新しい turn のもの",
               ">".join(seq) + f" ; early={early} ; final_turn_is_new={for_c} ; old_turn_result_written={len(b_results)} ; shot_ok={ok_shot}",
               "", " ".join(shots))


TURN_HOOKS = ("UserPromptSubmit", "Stop", "StopFailure", "Interrupt", "PermissionRequest", "SubagentStart")


def turn_paths(run, sid, since):
    ups = [((r.get("payload") or {}).get("prompt_id"), r.get("prompt_tag", "")) for r in run.hooks(sid, since, "UserPromptSubmit")]
    stops = [(r["ts"], (r.get("payload") or {}).get("prompt_id")) for r in run.hooks(sid, since, "Stop")]
    ups_ids = {u for u, _ in ups}
    no_ups = [p for _, p in stops if p not in ups_ids]
    notif = [u for u, tag in ups if tag == "<task-notification>"]
    return ups, stops, no_ups, notif


def first_seen(rows, prompt_id):
    return min((r["ts"] for r in rows if (r.get("payload") or {}).get("prompt_id") == prompt_id), default=None)


def wrong_greens(run, sid, tty, since):
    wrong = []
    rows = run.hooks(sid, since - 60)
    for t, p, _ in run.events(tty, since):
        if p not in ("closeOK", "closeNG"):
            continue
        st = run.state_at(sid, t)
        turn = st and st["turnId"]
        if not st or st["closeCheck"]["turnId"] != turn:
            wrong.append(f"{p}@{t - since:.1f}s 判定の turn が今の turn と違う")
            continue
        before = [r for r in rows if r.get("event") == "Stop" and r["ts"] < t]
        pid = (before[-1].get("payload") or {}).get("prompt_id") if before else None
        if pid and pid != turn and (first_seen(rows, pid) or 0) > (first_seen(rows, turn) or 0):
            wrong.append(f"{p}@{t - since:.1f}s turn={str(turn)[:8]} の判定だが、その前に新しい turn={pid[:8]} の Stop が発火していた")
            continue
        nxt = next((r for r in rows if r.get("event") == "Stop" and r["ts"] > t), None)
        nid = (nxt or {}).get("payload", {}).get("prompt_id")
        if nxt and nid != turn:
            began_after = any(r.get("event") == "UserPromptSubmit" and r["ts"] > t and (r.get("payload") or {}).get("prompt_id") == nid
                              for r in rows)
            if not began_after:
                wrong.append(f"{p}@{t - since:.1f}s turn={turn[:8]} の判定だが、その時点で turn={str(nid)[:8]} が動いていた")
    return wrong


def scene_queued_noups(run):
    s = run.sessions[SESSION_A]
    sid, pane, tty = s["sid"], s["pane"], s["pane"]["tty"]
    run.mark("queued-noups")
    t0 = now()
    run.live.type_text(pane, "Use the Agent tool exactly once with run_in_background set to true. The subagent (general-purpose) must run "
                             "the Bash command 'sleep 8' and then reply done. After launching it, reply launched immediately and do not wait for it.")
    ups0 = run.wait_hook(sid, "UserPromptSubmit", t0 - 0.5, 30)
    launch = (ups0 or {}).get("payload", {}).get("prompt_id")
    run.wait_hook(sid, "Stop", t0, 60, lambda r: (r.get("payload") or {}).get("prompt_id") == launch)
    time.sleep(1)
    run.live.type_text(pane, "Run the Bash command 'sleep 6' and then reply done.", enter=False)
    notif = run.wait_hook(sid, "UserPromptSubmit", t0, 120, lambda r: r.get("prompt_tag") == "<task-notification>", interval=0.05)
    run.live.key(pane, "enter")
    t4 = now()
    sstop = run.hooks(sid, t0, "SubagentStop")
    nid = (notif or {}).get("payload", {}).get("prompt_id")
    stop_d = run.wait_hook(sid, "Stop", t4, 120, lambda r: (r.get("payload") or {}).get("prompt_id") not in (None, launch, nid))
    t_res = run.live.wait_phase(tty, "(?:closeOK|closeNG)", stop_d["ts"], 300) if stop_d else None
    time.sleep(1)
    shots = []
    if t_res:
        name, _ = run.shot("queued-noups-final", pane, "green/steady")
        shots.append(name)
    ups, stops, no_ups, notifs = turn_paths(run, sid, t0 - 0.5)
    wrong = wrong_greens(run, sid, tty, t0)
    d_path = bool(stop_d and stop_d["payload"].get("prompt_id") in no_ups)
    seq = ">".join(run.phases(tty, t0))
    detail = (f"{seq} ; launch={str(launch)[:8]} notif={str(nid)[:8]} final={str((stop_d or {}).get('payload', {}).get('prompt_id'))[:8]} ; "
              f"ups={[(str(u)[:8], tag) for u, tag in ups]} ; stops_without_ups={[str(x)[:8] for x in no_ups]} ; "
              f"stop_hook_delay={run.args.stop_hook_delay} ; wrong={wrong}")
    seconds = f"D の Stop→最初の緑か赤 {t_res - stop_d['ts']:.3f}s" if (t_res and stop_d) else ""
    if not (sstop and notif):
        run.record("queued-noups", "キューの依頼（D の経路）", "未検証", "通知の turn の最中に打った依頼が UPS なしの turn になる", "通知の turn を捕まえられなかった: " + detail)
        return
    ok = bool(stop_d and t_res and not wrong)
    if ok and not d_path:
        ok = "未検証"
    run.record("queued-noups", "キューの依頼（D の経路）", ok, "UPS なしで始まった turn の間、前の turn の ok で緑にならず、緑は最後の turn の判定でだけ出る",
               detail, seconds, " ".join(shots))


def scene_queued(run):
    s = run.sessions[SESSION_A]
    sid, pane, tty = s["sid"], s["pane"], s["pane"]["tty"]
    run.mark("queued")
    t3 = now()
    run.live.type_text(pane, "Run the Bash command 'sleep 15' and then reply done.")
    ups1 = run.wait_hook(sid, "UserPromptSubmit", t3 - 0.5, 30)
    turn1 = (ups1 or {}).get("payload", {}).get("prompt_id")
    pre = run.wait_hook(sid, "PreToolUse", t3, 60)
    time.sleep(2)
    t4 = now()
    run.live.type_text(pane, "Reply with exactly the word QUEUED and nothing else. Do not use any tools.")
    stop_new = run.wait_hook(sid, "Stop", t4, 120, lambda r: (r.get("payload") or {}).get("prompt_id") not in (None, turn1))
    if stop_new is None:
        stop_new = run.wait_hook(sid, "Stop", t4, 5)
    turn2 = (stop_new or {}).get("payload", {}).get("prompt_id")
    t_res = None
    if stop_new:
        t_res = run.live.wait_phase(tty, "(?:closeOK|closeNG)", stop_new["ts"], 300)
    time.sleep(1)
    shots = []
    if t_res:
        name, _ = run.shot("queued-final", pane, "green/steady")
        shots.append(name)
    seq_events = run.events(tty, t4)
    wrong = wrong_greens(run, sid, tty, t3)
    ups, stops, no_ups, notifs = turn_paths(run, sid, t3 - 0.5)
    queued_ups = [u for u, tag in ups if u == turn1 and tag == ""][1:]
    turn1_stop_after_t4 = any(p == turn1 and t > t4 for t, p in stops)
    if no_ups:
        path = "D: UPS なしの新しい turn"
    elif turn1_stop_after_t4 and all(u == turn1 or u in notifs for u, _ in ups):
        path = "同じ turn に取り込まれた" + ("（後の新しい id は task-notification の turn）" if notifs else "")
    else:
        path = "UPS つきの新しい turn"
    ok = bool(turn1 and turn2 and t_res and not wrong)
    run.record("queued", "キューの依頼（取り込みの経路）", ok, "前の turn の ok で緑にならず、緑は最後の turn の判定でだけ出る",
               ">".join(p for _, p, _ in seq_events) + f" ; path={path} ; queued_ups_with_turn1_id={len(queued_ups)} ; "
               f"ups={[(str(u)[:8], tag) for u, tag in ups]} ; stops_without_ups={[str(x)[:8] for x in no_ups]} ; wrong={wrong}",
               "", " ".join(shots))


def scene_compact(run):
    s = run.sessions[SESSION_A]
    sid, pane, tty = s["sid"], s["pane"], s["pane"]["tty"]
    run.mark("compact")
    before = run.phases(tty, now() - 600)
    t5 = now()
    run.live.type_text(pane, "/compact")
    pre = run.wait_hook(sid, "PreCompact", t5 - 0.5, 60)
    t_blue = run.first_blue(tty, t5, 60)
    shots = []
    if t_blue:
        name, _ = run.shot("compact-running", pane, "blue/bounce")
        shots.append(name)
    post = run.wait_hook(sid, "PostCompact", t5, 240)
    time.sleep(4)
    name, _ = run.shot("compact-after", pane, "-")
    shots.append(name)
    seq = run.phases(tty, t5)
    during_end = post["ts"] if post else now()
    green_during = [p for p in run.phases(tty, (pre or {}).get("ts", t5), during_end) if p == "closeOK"]
    bad = run.blocked_between(tty, t5, now(), {"backgroundOnly", "attention", "closeNG"})
    ok = bool(pre and post and t_blue and not green_during and not bad)
    after_post = run.phases(tty, during_end)
    run.record("compact", "15", ok, "圧縮の間は青で、緑・紫・黄・赤を出さない",
               ">".join(seq) + f" ; before_last={before[-1] if before else '-'} ; after={after_post[-1:] or ['(変化なし)']} ; "
               f"after_PostCompact={'>'.join(after_post) or '-'} ; closeOK_after_PostCompact={after_post.count('closeOK')}",
               f"送信→青 {t_blue - t5:.3f}s" if t_blue else "-", " ".join(shots))


def scene_red(run):
    s = run.sessions[SESSION_C]
    sid, pane, tty = s["sid"], s["pane"], s["pane"]["tty"]
    run.mark("red")
    if os.path.exists(run.mode_file):
        open(run.mode_file, "w").write("ng")
    t0 = now()
    run.live.type_text(pane, "Use the Write tool to create notes.txt containing the word draft. Do not commit it. Then reply done.")
    t_y = run.live.wait_phase(tty, "attention", t0, 90)
    shots = []
    ok_y = None
    if t_y:
        name, ok_y = run.shot("red-permission", pane, "yellow/steady")
        shots.append(name)
        run.live.key(pane, "enter")
    t_res = run.live.wait_phase(tty, "(?:closeOK|closeNG)", t0, 300)
    ok_r = None
    if t_res:
        time.sleep(0.5)
        name, ok_r = run.shot("red-final", pane, "red/steady")
        shots.append(name)
    seq = run.phases(tty, t0)
    st = run.state_at(sid, now())
    verdict = st and st["closeCheck"]["state"]
    if verdict == "ok":
        result = "未検証"
    else:
        result = bool(t_y and ok_y and t_res and ok_r and seq and seq[-1] == "closeNG")
    if result == "未検証":
        run.results.write(f"red\t赤\t未検証\tclose-check が ng を出して赤\tclose-check（本物）が ok と判定: {'>'.join(seq)}\t\t{' '.join(shots)}\n")
        run.results.flush()
        return
    run.record("red", "赤（close-check の ng）", result, "許可待ちで黄、判定の ng で赤（撮影で red/steady）",
               ">".join(seq) + f" ; verdict={verdict} ; short={st and st['closeCheck'].get('short')!r}", "", " ".join(shots))


def end_session(run, name):
    s = run.sessions.pop(name)
    snap, _ = run.recorder.get(s["sid"])
    run.live.type_text(s["pane"], "/exit")
    end = now() + 20
    while now() < end and snap and subprocess.run(["ps", "-p", str(snap["pid"])], capture_output=True).returncode == 0:
        time.sleep(0.5)
    run.ended.append(s)
    time.sleep(1)


def scene_fg(run):
    s = run.sessions[SESSION_D]
    sid, pane, tty = s["sid"], s["pane"], s["pane"]["tty"]
    run.mark("fg")
    t0 = now()
    run.live.type_text(pane, "Use the Agent tool exactly once with run_in_background set to false. The subagent (general-purpose) must run "
                             "the Bash command 'sleep 8' and then reply done. Wait for it to finish, then reply finished.")
    start = run.wait_hook(sid, "SubagentStart", t0, 90)
    shots = []
    if start:
        time.sleep(2)
        name, ok_shot = run.shot("fg-running", pane, "blue/bounce")
        shots.append(name)
    else:
        ok_shot = False
    stop = run.wait_hook(sid, "SubagentStop", t0, 120)
    main_stop = run.wait_hook(sid, "Stop", (stop or {}).get("ts", t0), 120)
    time.sleep(1.5)
    during = run.phases(tty, (start or {}).get("ts", t0), (stop or {}).get("ts", now()))
    seen_active = max((r["state"]["subagents"]["active"] for r in run.states(sid, t0)), default=0)
    bad = [p for p in run.phases(tty, t0, (main_stop or {}).get("ts", now())) if p in ("backgroundOnly", "attention", "closeOK", "closeNG")]
    ok = bool(start and stop and main_stop and seen_active >= 1 and not bad and ok_shot)
    run.record("fg", "8", ok, "前面のサブエージェントの間は青の往復、紫にならない",
               ">".join(run.phases(tty, t0)) + f" ; during_sub={'>'.join(during)} ; max_active={seen_active} ; bad={bad}", "", " ".join(shots))


def bg_common(run, scene, spec, prompt, want_active):
    s = run.sessions[SESSION_B]
    sid, pane, tty = s["sid"], s["pane"], s["pane"]["tty"]
    run.mark(scene)
    t0 = now()
    run.live.type_text(pane, prompt)
    t_p = run.live.wait_phase(tty, "backgroundOnly", t0, 120)
    shots = []
    ok_shot = False
    if t_p:
        name, ok_shot = run.shot(f"{scene}-purple", pane, "purple/bounce")
        shots.append(name)
    t_done = run.wait_state(sid, lambda st, c: st["subagents"]["active"] == 0 and st["background"]["state"] == "none"
                            and st["main"]["state"] == "idle", 180)
    time.sleep(2)
    events = run.events(tty, t0)
    last_purple = max((t for t, p, _ in events if p == "backgroundOnly"), default=None)
    gone = next((t for t, p, _ in events if last_purple and t > last_purple and p != "backgroundOnly"), None)
    final = events[-1][1] if events else "none"
    name, _ = run.shot(f"{scene}-after", pane, "none")
    shots.append(name)
    max_active = max((r["state"]["subagents"]["active"] for r in run.states(sid, t0)), default=0)
    stops = run.hooks(sid, t0, "SubagentStop")
    last_stop = max((r["ts"] for r in stops), default=None)
    ok = bool(t_p and ok_shot and t_done and gone and final != "backgroundOnly" and max_active >= want_active)
    secs = f"最後の SubagentStop→紫が消える {gone - last_stop:.3f}s" if (gone and last_stop) else (f"紫が消える {gone - t0:.1f}s 後" if gone else "-")
    run.record(scene, spec, ok, f"紫の往復が出て、終わったら消える（サブエージェント {want_active} 体以上）",
               ">".join(p for _, p, _ in events) + f" ; max_active={max_active} ; subagent_stops={len(stops)} ; final={final}",
               secs, " ".join(shots))


def scene_bgbash(run):
    s = run.sessions[SESSION_B]
    sid, pane, tty = s["sid"], s["pane"], s["pane"]["tty"]
    run.mark("bgbash")
    t0 = now()
    run.live.type_text(pane, "Run the Bash command 'sleep 15' with run_in_background set to true, then reply started immediately. "
                             "Do not wait for it and do not check on it.")
    t_p = run.live.wait_phase(tty, "backgroundOnly", t0, 90)
    shots = []
    ok_shot = False
    if t_p:
        name, ok_shot = run.shot("bgbash-purple", pane, "purple/bounce")
        shots.append(name)
    t_gone = run.live.wait_phase(tty, "(?!backgroundOnly)\\w+", (t_p or t0) + 0.5, 90)
    time.sleep(3)
    events = run.events(tty, t0)
    final = events[-1][1] if events else "none"
    name, _ = run.shot("bgbash-after", pane, "none")
    shots.append(name)
    snap, _ = run.recorder.get(sid)
    ok = bool(t_p and ok_shot and t_gone and final != "backgroundOnly")
    run.record("bgbash", "11", ok, "背面の Bash の間は紫、終わったら紫が消える",
               ">".join(p for _, p, _ in events) + f" ; final={final} ; background={snap and snap['background']}",
               f"紫→消える {t_gone - t_p:.1f}s（sleep 15）" if (t_gone and t_p) else "-", " ".join(shots))


def scene_attn(run):
    s = run.sessions[SESSION_B]
    sid, pane, tty = s["sid"], s["pane"], s["pane"]["tty"]
    run.mark("attn")
    t0 = now()
    run.live.type_text(pane, "First start the Bash command 'sleep 30' with run_in_background set to true. Then, without waiting, "
                             "use the Write tool to create q.txt containing hi. Then reply done.")
    t_y = run.live.wait_phase(tty, "attention", t0, 90)
    shots = []
    ok_shot = False
    sleeping = ""
    if t_y:
        sleeping = subprocess.run(["pgrep", "-f", "sleep 30"], capture_output=True, text=True).stdout.split()
        name, ok_shot = run.shot("attn-yellow", pane, "yellow/steady")
        shots.append(name)
        run.live.key(pane, "enter")
    t_after = run.live.wait_phase(tty, "(?:backgroundOnly|none|runningUnknown|mainRunning)", (t_y or t0) + 0.5, 60)
    time.sleep(2)
    events = run.events(tty, t0)
    ok = bool(t_y and ok_shot and sleeping)
    run.record("attn", "12", ok, "背面の Bash（sleep 30）が動いている間の許可待ちで黄の静止",
               ">".join(p for _, p, _ in events) + f" ; sleep30_alive_at_yellow={bool(sleeping)}", "", " ".join(shots))
    run.idle_between_scenes(SESSION_B, 90)


def scene_restart(run, args, out):
    live = run.live
    old_ttys = {p["tty"] for p in run.panes}
    old = {name: dict(s) for name, s in run.sessions.items()}
    claude_pids = {}
    for name, s in old.items():
        snap, _ = run.recorder.get(s["sid"])
        if snap:
            claude_pids[name] = snap["pid"]
    if SESSION_A in old and (run.phases(old[SESSION_A]["pane"]["tty"], now() - 900) or ["none"])[-1] != "closeOK":
        if os.path.exists(run.mode_file):
            open(run.mode_file, "w").write("ok")
        t0 = now()
        run.live.type_text(old[SESSION_A]["pane"], "Reply with exactly the word OK and nothing else. Do not use any tools.")
        run.live.wait_phase(old[SESSION_A]["pane"]["tty"], "(?:closeOK|closeNG)", t0, 300)
        run.wait_runners(60)
        time.sleep(1)
    before_phase = {name: (run.phases(s["pane"]["tty"], now() - 900) or ["none"])[-1] for name, s in old.items()}
    name, _ = run.shot("restart-before", old[SESSION_A]["pane"], "-")
    run.recorder.halt.set()
    live.stop_log()
    tb = os.path.join(HERE, "test_bundle.sh")
    rout = os.path.join(out, "restart")
    os.makedirs(rout, exist_ok=True)
    early_log = os.path.join(rout, "log-from-launch.txt")
    pred = ('processImagePath CONTAINS "/specter-verify-test-bundle/" AND (composedMessage CONTAINS "agent indicator" OR '
            'composedMessage CONTAINS "agent status file" OR composedMessage CONTAINS "agent root")')
    early = subprocess.Popen(["/usr/bin/log", "stream", "--level", "debug", "--style", "compact", "--predicate", pred],
                             stdout=open(early_log, "w"), stderr=subprocess.STDOUT)
    time.sleep(2)
    r = subprocess.run([tb, "stop", str(live.pid)], capture_output=True, text=True)
    with open(os.path.join(out, "restart-stop.txt"), "w") as f:
        f.write(f"rc={r.returncode}\n{r.stdout}{r.stderr}")
    if r.returncode != 0:
        early.terminate()
        raise SystemExit(f"試験用 app を止められない: {r.stderr}")
    time.sleep(2)
    alive = {}
    for n, pid in claude_pids.items():
        alive[n] = subprocess.run(["ps", "-p", str(pid)], capture_output=True).returncode == 0
    r = subprocess.run([tb, "start"], capture_output=True, text=True)
    with open(os.path.join(out, "restart-start.txt"), "w") as f:
        f.write(f"rc={r.returncode}\n{r.stdout}{r.stderr}")
    new_pid = int(r.stdout.strip().splitlines()[-1]) if r.stdout.strip() else None
    if r.returncode != 0 or not new_pid:
        early.terminate()
    if r.returncode == 3:
        run.record("restart", "19", False, "前面を変えずに開き直す", "起動の間に前面が変わった（test_bundle.sh の終了コード 3）")
        return new_pid
    if r.returncode != 0 or not new_pid:
        raise SystemExit(f"試験用 app を開き直せない: {r.stderr}")
    live2 = agent_live.Live(new_pid, rout)
    live2.start_log()
    time.sleep(6)
    panes = live2.panes()
    reused = sorted(old_ttys & {p["tty"] for p in panes})
    bars_seen = "?"
    try:
        live2.pick_window(panes[0])
        live2.calibrate(panes[: min(3, len(panes))])
        time.sleep(2)
        found = live2.bars(live2.capture("restart-after", frames=3)) or []
        bars_seen = " ".join(f"{b['tint']}/{b['shape']}" for b in found) or "none"
    except SystemExit as e:
        bars_seen = f"撮れない: {e}"
    time.sleep(3)
    live2.stop_log()
    early.terminate()
    early.wait(timeout=10)
    log = open(early_log, errors="replace").read()
    shown = re.findall(r"agent indicator tty=(\S+) phase=(\S+)", log)
    not_none = [(t, p) for t, p in shown if p != "none"]
    old_files = {n: re.findall(rf"agent status file name=claude-code-{s['sid']}\.json match=(\S+)", log) for n, s in old.items()}
    ok = bool(not not_none and bars_seen == "none" and all(ms and all(m != "matched" for m in ms) for ms in old_files.values()))
    run.record("restart", "19", ok, "開き直した窓のどのペインにもバーが出ない。前のセッションの状態ファイルは照合で落ちる",
               f"before={before_phase} ; claude_alive_after_stop={alive} ; new_ttys={[p['tty'] for p in panes]} ; reused={reused} ; "
               f"indicator_not_none={not_none} ; bars={bars_seen} ; old_file_match={old_files}", "", "restart-before restart/restart-after")
    live2.fronts.write(f"after\t{agent_live.asn(agent_live.sh('lsappinfo', 'front'))}\t-\n")
    for f in (live2.checks, live2.latency, live2.fronts):
        f.close()
    for n, pid in claude_pids.items():
        if alive.get(n) and subprocess.run(["ps", "-p", str(pid)], capture_output=True).returncode == 0:
            os.kill(pid, 15)
    return new_pid


def crop_shots(out, keep=120):
    from PIL import Image
    for path in glob.glob(os.path.join(out, "**", "shots", "*.png"), recursive=True):
        im = Image.open(path)
        if im.size[1] > keep:
            im.crop((0, 0, im.size[0], keep)).save(path)


def write_timeline(run):
    rows = []
    sids = {s["sid"]: n for n, s in list(run.sessions.items()) + [(e["name"], e) for e in run.ended]}
    ttys = {}
    for n, s in list(run.sessions.items()) + [(e["name"], e) for e in run.ended]:
        ttys[s["pane"]["tty"]] = "/".join(sorted(set(ttys.get(s["pane"]["tty"], "").split("/")) - {""} | {n}))
    for line in open(run.live.log_path, errors="replace"):
        m = LOG_RE.match(line)
        if m and m.group(3) in ttys:
            t = datetime.datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S.%f").timestamp()
            rows.append((t, ttys[m.group(3)], m.group(2), m.group(4) + (f" activeSince={m.group(5)}" if m.group(5) else "") + (f" restingSince={m.group(6)}" if m.group(6) else "")))
    if os.path.exists(run.hooks_path):
        for line in open(run.hooks_path):
            r = json.loads(line)
            p = r.get("payload") or {}
            if p.get("session_id") in sids:
                extra = " ".join(f"{k}={str(p[k])[:8]}" for k in ("prompt_id", "agent_id", "notification_type", "trigger", "tool_name") if p.get(k))
                rows.append((r["ts"], sids[p["session_id"]], "hook", f"{r.get('event')} {extra}"))
    for line in open(os.path.join(run.out, "states.jsonl")):
        r = json.loads(line)
        if r["sid"] not in sids or r["state"] is None:
            continue
        st = r["state"]
        if r["kind"] == "agent":
            text = (f"turn={str(st['turnId'])[:8]} main={st['main']['state']}/{str(st['main'].get('turnId'))[:8]}@{st['main'].get('updatedAt')} "
                    f"cc={st['closeCheck']['state']}/{str(st['closeCheck']['turnId'])[:8]} sub={st['subagents']['active']}/{st['subagents']['tracking']} "
                    f"bg={st['background']['state']} att={st['attention']['state']} int={st['interrupted']} life={st['lifecycle']}")
        else:
            text = f"close-check status={st['status']} turn={str(st['turn_id'])[:8]} pid={st['pid']}"
        rows.append((r["ts"], sids[r["sid"]], "file" if r["kind"] == "agent" else "cc", text))
    if os.path.exists(run.calls):
        for line in open(run.calls):
            parts = line.split()
            rows.append((float(parts[1]), "-", "cc-call", " ".join([parts[0]] + parts[2:])))
    for t, label in run.marks:
        rows.append((t, "-", "scene", label))
    rows.sort()
    with open(os.path.join(run.out, "timeline.tsv"), "w") as f:
        f.write("time\tsession\tsource\tvalue\n")
        for t, who, src, val in rows:
            f.write(f"{datetime.datetime.fromtimestamp(t).strftime('%H:%M:%S.%f')[:-3]}\t{who}\t{src}\t{val}\n")


def exit_sessions(run):
    for name, s in run.sessions.items():
        snap, _ = run.recorder.get(s["sid"])
        if snap and snap.get("pid") and subprocess.run(["ps", "-p", str(snap["pid"])], capture_output=True).returncode == 0:
            try:
                run.live.key(s["pane"], "escape")
                time.sleep(0.5)
                run.live.type_text(s["pane"], "/exit")
            except (Exception, SystemExit) as e:
                run.live.log(f"exit {name}: {e}")
    time.sleep(4)


def cleanup(run, hook_log_existed):
    sids = set(run.recorder.sids) | {s["sid"] for s in list(run.sessions.values()) + run.ended}
    final = os.path.join(run.out, "state-final")
    os.makedirs(final, exist_ok=True)
    for sid in sids:
        p = os.path.join(STATE_DIR, f"claude-code-{sid}.json")
        if os.path.exists(p):
            shutil.copy(p, final)
            os.remove(p)
        lock = os.path.join(STATE_DIR, f".claude-code-{sid}.lock")
        if os.path.exists(lock):
            os.remove(lock)
        cc = os.path.join(CC_DIR, f"{sid}.json")
        if os.path.exists(cc):
            d = json.load(open(cc))
            json.dump({k: d.get(k) for k in ("status", "short", "turn_id", "updated_at", "cost_usd", "model")},
                      open(os.path.join(final, f"close-check-{sid}.json"), "w"))
        for suffix in (".json", ".lock", ".log", ".context.txt", ".md"):
            p = os.path.join(CC_DIR, f"{sid}{suffix}")
            if os.path.exists(p):
                os.remove(p)
    errlog = os.path.join(STATE_DIR, ".hook-errors.log")
    if os.path.exists(errlog):
        shutil.copy(errlog, os.path.join(run.out, "hook-errors.log"))
        if not hook_log_existed:
            os.remove(errlog)
    shutil.rmtree(run.work, ignore_errors=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pid", type=int, required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--hooks-repo", required=True)
    ap.add_argument("--claude", default=os.path.expanduser("~/.local/bin/claude"))
    ap.add_argument("--scenes", default="main,race,queued,queued-noups,compact,red,fg,bg,par,bgbash,attn,restart")
    ap.add_argument("--real-max", type=int, default=10)
    ap.add_argument("--fake-close-check", action="store_true")
    ap.add_argument("--stop-hook-delay", type=float, default=0.0)
    args = ap.parse_args()
    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    scenes = args.scenes.split(",")
    hook_log_existed = os.path.exists(os.path.join(STATE_DIR, ".hook-errors.log"))

    wrapper = os.path.join(out, "cc-claude")
    calls = os.path.join(out, "cc-calls.log")
    mode_file = os.path.join(out, "cc-mode")
    if args.fake_close_check:
        open(mode_file, "w").write("ok")
    write_wrapper(wrapper, args.claude, calls, args.real_max, mode_file)
    settings_full = build_settings(args.hooks_repo, out, wrapper, True, args.stop_hook_delay)
    settings_nocc = build_settings(args.hooks_repo, out, wrapper, False, args.stop_hook_delay)
    with open(os.path.join(out, "env.txt"), "w") as f:
        f.write(subprocess.run([args.claude, "--version"], capture_output=True, text=True).stdout)
        f.write(f"claude={args.claude}\nhooks_repo={args.hooks_repo} {subprocess.run(['git', '-C', args.hooks_repo, 'rev-parse', 'HEAD'], capture_output=True, text=True).stdout}")
        f.write(f"specter={subprocess.run(['git', '-C', WT, 'rev-parse', 'HEAD'], capture_output=True, text=True).stdout}")
        f.write(f"stop_hook_delay={args.stop_hook_delay}\n")

    live = agent_live.Live(args.pid, out)
    front0 = agent_live.asn(agent_live.sh("lsappinfo", "front"))
    live.start_log()
    run = Run(live, args, out)
    new_pid = None
    try:
        run.panes = live.ensure_panes(3)
        live.reset(run.panes)
        live.pick_window(run.panes[0])
        live.calibrate(run.panes)
        run.recorder.start()
        os.makedirs(run.work, exist_ok=True)
        need_a = any(x in scenes for x in SCENES_A + ("restart",))
        need_b = any(x in scenes for x in SCENES_B + ("restart",))
        if need_a:
            cwd = os.path.join(run.work, "green")
            os.makedirs(cwd, exist_ok=True)
            run.launch(SESSION_A, run.panes[0], cwd, settings_full)
        if need_b:
            cwd = os.path.join(run.work, "nocc")
            os.makedirs(cwd, exist_ok=True)
            run.launch(SESSION_B, run.panes[1], cwd, settings_nocc)
        if "main" in scenes:
            scene_main(run)
        if "race" in scenes or "main" in scenes:
            scene_next_and_race(run, "race" in scenes)
        if "queued" in scenes:
            scene_queued(run)
        if "queued-noups" in scenes:
            scene_queued_noups(run)
        if "compact" in scenes:
            scene_compact(run)
        if "red" in scenes:
            cwd = os.path.join(run.work, "red")
            os.makedirs(cwd, exist_ok=True)
            subprocess.run(["git", "init", "-q", cwd], check=True)
            open(os.path.join(cwd, "README.md"), "w").write("scratch\n")
            subprocess.run(["git", "-C", cwd, "add", "README.md"], check=True)
            subprocess.run(["git", "-C", cwd, "-c", "user.name=verify", "-c", "user.email=verify@example.invalid",
                            "commit", "-q", "-m", "init"], check=True)
            run.launch(SESSION_C, run.panes[2], cwd, settings_full)
            scene_red(run)
        if "fg" in scenes:
            if SESSION_C in run.sessions:
                end_session(run, SESSION_C)
            cwd = os.path.join(run.work, "fg")
            os.makedirs(cwd, exist_ok=True)
            run.launch(SESSION_D, run.panes[2], cwd, settings_nocc, "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 ")
            scene_fg(run)
            run.idle_between_scenes(SESSION_D)
        if "bg" in scenes:
            bg_common(run, "bg", "9 と 11", "Use the Agent tool exactly once with run_in_background set to true. The subagent "
                      "(general-purpose) must run the Bash command 'sleep 15' and then reply done. After launching it, reply "
                      "launched immediately and do not wait for it.", 1)
            run.idle_between_scenes(SESSION_B)
        if "par" in scenes:
            bg_common(run, "par", "10", "In a single message, call the Agent tool twice, both with run_in_background set to true. "
                      "Each subagent (general-purpose) must run the Bash command 'sleep 15' and then reply done. After launching "
                      "both, reply launched immediately and do not wait for them.", 2)
            run.idle_between_scenes(SESSION_B)
        if "bgbash" in scenes:
            scene_bgbash(run)
            run.idle_between_scenes(SESSION_B)
        if "attn" in scenes:
            scene_attn(run)
        if "restart" in scenes:
            new_pid = scene_restart(run, args, out)
    finally:
        run.recorder.halt.set()
        if live.log_proc.poll() is None:
            live.stop_log()
        front1 = agent_live.asn(agent_live.sh("lsappinfo", "front"))
        live.fronts.write(f"before\t{front0}\t-\nafter\t{front1}\t-\n")
        for f in (live.checks, live.latency, live.fronts):
            f.close()
        try:
            exit_sessions(run)
            run.wait_runners()
            write_timeline(run)
        finally:
            cleanup(run, hook_log_existed)
            agent_live.keep_status_lines_only(out)
            crop_shots(out)
        if live.failed:
            run.failed += live.failed
            run.results.write(f"front\t-\tFAIL\t試験用 app が前面に出ない\tfront.tsv に YES が {live.failed} 件\t\t\n")
        run.results.close()
        n = sum(1 for line in open(calls) if line.rstrip().endswith("real-start")) if os.path.exists(calls) else 0
        print(f"[agent-hooks-live] FAIL={run.failed} close_check_real_starts={n} new_pid={new_pid or '-'} out={out}")
    sys.exit(1 if run.failed else 0)


if __name__ == "__main__":
    main()
