#!/usr/bin/env python3
"""試験用 Specter（jp.fybe.specter.verify）のペインの上端のバーを、撮影とログで確かめる。

  uv run --with pillow --with numpy agent_live.py --pid <試験用 app の pid> --out <証拠の置き場> [--phases osc94,osc7501,files,faults,multi]
      [--claude <claude の実行ファイル>]

disabled は、`test_bundle.sh start -- --agent-status-indicator=false` で起動した試験用 app で流す。7501 と照合される状態ファイルを
入れても、バーが OSC 9;4 のままで、`agent indicator`・`program status state=`・状態ファイルの照合のログが出ないこと、本物の claude の
起動時の問い合わせに答えないこと（debug ログの programStatus が yes でない）を見る。osc7501、files、faults はこの設定では作りの上で落ちる。

最初の窓の選ばれたタブのペインに、tty へ直接 OSC 9;4 と OSC 7501 を書き、~/.local/state/specter/agent-status/ に
verify-specter-*.json の状態ファイルを書く。各場面で窓を3枚撮り、agent_bar.py でペインごとのバーの色と動きを見て、
期待と比べる。結果は <out>/checks.tsv（場面、ペイン、期待、実際、OK/NG）、<out>/latency.tsv（書いてから
`agent indicator` のログが出るまでの秒）、<out>/log.txt（log stream）、<out>/shots/*.png に残す。
tty に書く前に、その tty のプロセスの祖先に試験用 app の pid があることを毎回確かめる。
前面のアプリを撮影ごとに記録し、試験用 app が前面に出たら NG にする。
終了コード: 0 は全部 OK、1 は NG がある、2 は準備の失敗。
"""
import argparse
import datetime
import os
import re
import shutil
import subprocess
import sys
import time

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import agent_bar  # noqa: E402
import agent_state  # noqa: E402

BUNDLE = "jp.fybe.specter.verify"
STATE_DIR = os.path.expanduser("~/.local/state/specter/agent-status")
PREFIX = "verify-specter-"
HERE = os.path.dirname(os.path.abspath(__file__))


def sh(*args, check=True, **kw):
    return subprocess.run(args, capture_output=True, text=True, check=check, **kw).stdout


def osa(script, *args):
    return sh("osascript", "-e", script, *args, timeout=20)


INPUT_SCRIPT = f'''
on run argv
  tell application id "{BUNDLE}"
    set t to first terminal whose id is (item 1 of argv)
    if (item 2 of argv) is "text" then
      input text (item 3 of argv) to t
    else
      send key (item 3 of argv) to t
    end if
  end tell
end run
'''

PANES_SCRIPT = f'''
set out to ""
set TB to character id 9
tell application id "{BUNDLE}"
  set selTab to selected tab of window 1
  repeat with t in terminals of selTab
    set out to out & (id of t) & TB & (tty of t) & linefeed
  end repeat
end tell
return out
'''

SPLIT_SCRIPT = f'''
on run argv
  tell application id "{BUNDLE}"
    set t to first terminal whose id is (item 1 of argv)
    set cfg to new surface configuration
    set initial working directory of cfg to "/tmp"
    set c to split t direction right with configuration cfg
    try
      perform action "equalize_splits" on c
    end try
    return id of c
  end tell
end run
'''


def asn(text):
    m = re.search(r"ASN:0x[0-9a-f]+-0x[0-9a-f]+", text)
    return m.group(0) if m else "?"


class Live:
    def __init__(self, pid, out):
        self.pid = pid
        self.out = out
        self.shots = os.path.join(out, "shots")
        os.makedirs(self.shots, exist_ok=True)
        self.checks = open(os.path.join(out, "checks.tsv"), "w")
        self.checks.write("scene\tpane\texpected\tactual\tresult\n")
        self.latency = open(os.path.join(out, "latency.tsv"), "w")
        self.latency.write("scene\ttty\tphase\twritten_at\tlogged_at\tseconds\n")
        self.fronts = open(os.path.join(out, "front.tsv"), "w")
        self.fronts.write("scene\tfront\ttest_app_in_front\n")
        self.failed = 0
        self.written = set()
        self.pending_latency = []
        self.test_asn = asn(sh("lsappinfo", "find", f"pid={pid}", check=False))

    def log(self, msg):
        print(msg, flush=True)

    def start_log(self):
        pred = (f'processIdentifier == {self.pid} AND (composedMessage CONTAINS "program status" OR '
                f'composedMessage CONTAINS "agent indicator" OR composedMessage CONTAINS "agent status file" OR '
                f'composedMessage CONTAINS "agent root")')
        self.log_path = os.path.join(self.out, "log.txt")
        self.log_proc = subprocess.Popen(
            ["/usr/bin/log", "stream", "--level", "debug", "--style", "compact", "--predicate", pred],
            stdout=open(self.log_path, "w"), stderr=subprocess.STDOUT)
        time.sleep(2)

    def stop_log(self):
        self.log_proc.terminate()
        self.log_proc.wait(timeout=10)

    def owner_ok(self, tty):
        for line in sh("ps", "-t", tty.replace("/dev/", ""), "-o", "pid=", check=False).split():
            cur = line.strip()
            for _ in range(12):
                if cur == str(self.pid):
                    return True
                cur = sh("ps", "-p", cur, "-o", "ppid=", check=False).strip()
                if cur in ("", "0", "1"):
                    break
        return False

    def write_tty(self, tty, data):
        if not self.owner_ok(tty):
            raise SystemExit(f"{tty} は試験用 app（pid {self.pid}）の子孫ではない。止める")
        with open(tty, "w") as f:
            f.write(data)

    def type_text(self, pane, text, enter=True):
        if not self.owner_ok(pane["tty"]):
            raise SystemExit(f"{pane['tty']} は試験用 app（pid {self.pid}）の子孫ではない。止める")
        sh("osascript", "-e", INPUT_SCRIPT, pane["id"], "text", text, timeout=20)
        if enter:
            time.sleep(0.3)
            sh("osascript", "-e", INPUT_SCRIPT, pane["id"], "key", "enter", timeout=20)

    def key(self, pane, name):
        if not self.owner_ok(pane["tty"]):
            raise SystemExit(f"{pane['tty']} は試験用 app（pid {self.pid}）の子孫ではない。止める")
        sh("osascript", "-e", INPUT_SCRIPT, pane["id"], "key", name, timeout=20)

    def osc7501(self, tty, **kv):
        self.write_tty(tty, "\x1b]7501;" + ":".join(f"{k}={v}" for k, v in kv.items()) + "\x07")

    def osc94(self, tty, body):
        self.write_tty(tty, f"\x1b]9;4;{body}\x07")

    def shell_pid(self, tty):
        rows = sh("ps", "-t", tty.replace("/dev/", ""), "-o", "pid=,comm=", check=False).splitlines()
        for row in rows:
            pid, comm = row.split(None, 1)
            if comm.strip().lstrip("-").endswith(("zsh", "bash", "fish", "sh")):
                return int(pid)
        raise SystemExit(f"{tty} にシェルが無い: {rows}")

    def state(self, name, pid, tty, case):
        self.written.add(os.path.join(STATE_DIR, f"{PREFIX}{name}.json"))
        out = sh(sys.executable, os.path.join(HERE, "agent_state.py"), "write", STATE_DIR, f"{PREFIX}{name}", str(pid), tty, case)
        return float(out.strip())

    def remove_states(self):
        for p in list(self.written):
            if os.path.exists(p):
                os.remove(p)

    def panes(self):
        rows = [r.split("\t") for r in osa(PANES_SCRIPT).strip().splitlines() if r]
        return [{"id": r[0], "tty": r[1]} for r in rows]

    def ensure_panes(self, n):
        ps = self.panes()
        while len(ps) < n:
            sh("osascript", "-e", SPLIT_SCRIPT, ps[-1]["id"], timeout=20)
            time.sleep(1.5)
            ps = self.panes()
        return ps[:n]

    def window_candidates(self):
        exe = os.path.join(self.out, "winlist")
        if not os.path.exists(exe):
            sh("xcrun", "swiftc", "-O", os.path.join(HERE, "winlist.swift"), "-o", exe)
        out = []
        for row in sh(exe, str(self.pid)).splitlines():
            wid, layer, _on, bounds, _name = (row.split("\t") + [""] * 5)[:5]
            x, y, w, h = (float(v) for v in bounds.split(","))
            if layer == "0" and w > 300 and h > 200:
                out.append(int(wid))
        if not out:
            raise SystemExit("試験用 app の窓が見つからない")
        return out

    def pick_window(self, pane):
        self.osc94(pane["tty"], "1;100")
        time.sleep(0.8)
        hits = []
        for wid in self.window_candidates():
            self.wid = wid
            if self.bars(self.capture(f"pick-{wid}", frames=1)):
                hits.append(wid)
        self.osc94(pane["tty"], "0")
        time.sleep(0.5)
        if len(hits) != 1:
            raise SystemExit(f"最初のペインのバーが出た窓が1つにならなかった: {hits}")
        self.wid = hits[0]

    def capture(self, scene, frames=3, gap=0.35):
        paths = []
        for i in range(frames):
            p = os.path.join(self.shots, f"{scene}-{i}.png")
            for attempt in range(5):
                if subprocess.run(["screencapture", "-l", str(self.wid), "-o", "-x", p],
                                  capture_output=True).returncode == 0:
                    break
                self.log(f"screencapture failed wid={self.wid} attempt={attempt}")
                time.sleep(1)
            else:
                self.fronts.write(f"{scene}\tscreen unavailable\t-\n")
                return []
            paths.append(p)
            if i + 1 < frames:
                time.sleep(gap)
        front = asn(sh("lsappinfo", "front"))
        bad = front == self.test_asn
        self.fronts.write(f"{scene}\t{front}\t{'YES' if bad else 'no'}\n")
        if bad:
            self.failed += 1
            self.checks.write(f"{scene}\t-\tfront unchanged\ttest app in front\tNG\n")
        return paths

    def bars(self, paths):
        if not paths:
            return None
        frames = [agent_bar.bars(p) for p in paths]
        out = []
        for b in frames[0]:
            group = [b]
            for other in frames[1:]:
                m = next((o for o in other if o["tint"] == b["tint"] and abs(o["y"] - b["y"]) <= 2
                          and (b["tint"] == "gray" or (o["x0"] <= b["x1"] and o["x1"] >= b["x0"]))), None)
                if m:
                    group.append(m)
            moved = any(abs(o["b0"] - b["b0"]) >= 8 or abs(o["b1"] - b["b1"]) >= 8 for o in group[1:])
            if moved or (b["tint"] == "gray" and len(group) < len(frames)):
                shape = "bounce"
            elif all(o["frac"] >= 0.95 for o in group):
                shape = "steady"
            else:
                shape = "partial"
            out.append({"y": b["y"], "x0": min(o["x0"] for o in group), "x1": max(o["x1"] for o in group),
                        "tint": b["tint"], "shape": shape})
        return out

    def calibrate(self, panes):
        for i, p in enumerate(panes):
            self.osc94(p["tty"], "1;100")
            time.sleep(0.8)
            found = self.bars(self.capture(f"calibrate-{i}", frames=1))
            if found is None:
                raise SystemExit(f"ペイン {i} の校正で窓を撮れない")
            self.osc94(p["tty"], "0")
            time.sleep(0.5)
            known = [(q["y"], q["x0"], q["x1"]) for q in panes[:i]]
            fresh = [b for b in found if (b["y"], b["x0"], b["x1"]) not in known]
            if len(fresh) != 1:
                raise SystemExit(f"ペイン {i} の校正で、バーが1本にならなかった: {found}")
            p["y"], p["x0"], p["x1"] = fresh[0]["y"], fresh[0]["x0"], fresh[0]["x1"]
            self.log(f"pane {i} {p['tty']} y={p['y']} x={p['x0']}-{p['x1']}")

    def check(self, scene, panes, expected, latency=None):
        time.sleep(1.0)
        found = self.bars(self.capture(scene))
        if found is None:
            self.failed += 1
            self.checks.write(f"{scene}\t-\t{expected}\tscreen unavailable\tNG\n")
            self.checks.flush()
            return
        for i, p in enumerate(panes):
            mine = [b for b in found if abs(b["y"] - p["y"]) <= 3 and b["x0"] >= p["x0"] - 3 and b["x1"] <= p["x1"] + 3]
            for b in mine:
                if b["shape"] == "steady" and b["x1"] - b["x0"] < 0.9 * (p["x1"] - p["x0"]):
                    b["shape"] = "partial"
            actual = " ".join(f"{b['tint']}/{b['shape']}" for b in mine) or "none"
            want = expected.get(i, "none")
            ok = actual == want
            if not ok:
                self.failed += 1
            self.checks.write(f"{scene}\t{i}\t{want}\t{actual}\t{'OK' if ok else 'NG'}\n")
            self.log(f"{scene:28s} pane{i} want={want:16s} got={actual:16s} {'OK' if ok else 'NG'}")
        if latency:
            self.pending_latency.append((scene, *latency))
        self.checks.flush()

    def reset(self, panes):
        for p in panes:
            self.osc7501(p["tty"], state="clear")
            self.osc94(p["tty"], "0")
        self.remove_states()
        time.sleep(0.6)

    def wait_phase(self, tty, phase, since, timeout=60):
        pat = re.compile(r"(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+).*agent indicator tty=" + re.escape(tty) + r" phase=" + phase + r" ")
        end = time.time() + timeout
        while time.time() < end:
            for line in open(self.log_path, errors="replace"):
                m = pat.match(line)
                if m:
                    t = datetime.datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S.%f").timestamp()
                    if t >= since - 0.05:
                        return t
            time.sleep(0.3)
        return None

    def write_latency(self):
        self.stop_log()
        lines = open(self.log_path).read().splitlines()
        events = []
        for line in lines:
            m = re.match(r"(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+).*agent indicator tty=(\S+) phase=(\S+)", line)
            if m:
                t = datetime.datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S.%f").timestamp()
                events.append((t, m.group(2), m.group(3)))
        for scene, tty, phase, written in self.pending_latency:
            hit = next((e for e in events if e[0] >= written - 0.05 and e[1] == tty and e[2] == phase), None)
            if hit:
                self.latency.write(f"{scene}\t{tty}\t{phase}\t{written:.3f}\t{hit[0]:.3f}\t{hit[0] - written:.3f}\n")
            else:
                self.failed += 1
                self.latency.write(f"{scene}\t{tty}\t{phase}\t{written:.3f}\t-\tNG(no log)\n")
        self.latency.flush()


def run(live, phases):
    need = 3 if ("multi" in phases or "claude" in phases) else 2
    panes = live.ensure_panes(need)
    live.reset(panes)
    live.pick_window(panes[0])
    live.log(f"window {live.wid} panes {[p['tty'] for p in panes]}")
    live.calibrate(panes)
    A, B = panes[0], panes[1]
    a_pid = live.shell_pid(A["tty"])
    now = time.time

    if "osc94" in phases:
        for scene, body, want in [
            ("94-set40", "1;40", "blue/partial"),
            ("94-indeterminate", "3", "blue/bounce"),
            ("94-error60", "2;60", "red/partial"),
            ("94-pause50", "4;50", "orange/partial"),
            ("94-remove", "0", "none"),
        ]:
            live.osc94(A["tty"], body)
            live.check(scene, panes, {0: want})
        live.reset(panes)

    if "osc7501" in phases:
        t = now(); live.osc7501(A["tty"], state="working", app="claude-code")
        live.check("7501-working", panes, {0: "blue/bounce"}, (A["tty"], "runningUnknown", t))
        t = now(); live.osc7501(A["tty"], state="blocked", kind="permission", app="claude-code")
        live.check("7501-blocked-permission", panes, {0: "yellow/steady"}, (A["tty"], "attention", t))
        live.osc7501(A["tty"], state="done", app="claude-code")
        live.check("7501-done-without-file", panes, {})
        live.reset(panes)
        live.osc94(A["tty"], "2;60")
        live.osc7501(A["tty"], state="working", app="claude-code")
        live.check("7501-over-94", panes, {0: "blue/bounce"})
        live.osc7501(A["tty"], state="clear")
        live.check("7501-cleared-94-back", panes, {0: "red/partial"})
        live.reset(panes)
        live.osc7501(A["tty"], state="blocked", kind="permission", app="claude-code")
        live.check("7501-blocked-before-prompt", panes, {0: "yellow/steady"})
        live.key(A, "enter")
        live.check("7501-cleared-by-new-prompt", panes, {})
        live.osc7501(A["tty"], state="done", app="claude-code")
        live.key(A, "enter")
        live.osc7501(A["tty"], state="working", app="claude-code")
        live.check("7501-working-after-prompt", panes, {0: "blue/bounce"})
        live.reset(panes)

    if "files" in phases:
        def scene(name, root, case, want, phase, child=False):
            live.osc7501(A["tty"], state="working", app="claude-code")
            time.sleep(0.1)
            if root != "working":
                live.osc7501(A["tty"], state=root, **({"kind": "permission"} if root == "blocked" else {}), app="claude-code")
            if child:
                live.osc7501(A["tty"], state="working", id="bg1")
            time.sleep(0.1)
            t = live.state("a", a_pid, A["tty"], case)
            live.check(name, panes, {0: want}, (A["tty"], phase, t) if phase else None)
            live.reset(panes)

        scene("file-purple", "working", "purple", "purple/bounce", "backgroundOnly", child=True)
        scene("file-blue-main", "working", "blue", "blue/bounce", "mainRunning")
        scene("file-green", "done", "green", "green/steady", "closeOK")
        scene("file-red", "done", "red", "red/steady", "closeNG")
        scene("file-checking", "done", "checking", "gray/bounce", "closeChecking")
        scene("file-interrupted", "done", "interrupted", "gray/steady", "unknown")
        scene("file-blocked-over-purple", "blocked", "purple", "yellow/steady", None, child=True)
        t = live.state("a", a_pid, A["tty"], "green")
        live.check("file-green-without-7501-root", panes, {0: "gray/steady"}, (A["tty"], "unknown", t))
        live.reset(panes)

    if "faults" in phases:
        def fault(name, case, want, tty=None):
            live.osc7501(A["tty"], state="working", app="claude-code")
            time.sleep(0.1)
            live.osc7501(A["tty"], state="done", app="claude-code")
            time.sleep(0.1)
            live.state("a", a_pid, tty or A["tty"], case)
            live.check(name, panes, {0: want})
            live.reset(panes)

        fault("fault-broken-json", "fault-json", "none")
        fault("fault-main-updatedAt-old", "fault-main-old", "gray/steady")
        fault("fault-main-updatedAt-missing", "fault-main-missing", "gray/steady")
        fault("fault-pid-gone", "fault-pid-gone", "none")
        fault("fault-procStart-mismatch", "fault-procstart", "none")
        fault("fault-tty-of-other-pane", "green", "none", tty=B["tty"])
        fault("fault-schema-0", "fault-schema", "none")
        fault("fault-subagent-tracking", "fault-subagents", "gray/steady")

    if "disabled" in phases:
        run_disabled(live, panes)

    if "claude" in phases:
        run_claude(live, panes)

    if "claude-steps" in phases:
        run_claude_steps(live, A)

    if "monitor" in phases:
        live.osc7501(A["tty"], state="working", app="claude-code")
        time.sleep(0.1)
        live.osc7501(A["tty"], state="done", app="claude-code")
        live.state("a", a_pid, A["tty"], "green")
        live.check("monitor-before-dir-removed", panes, {0: "green/steady"})
        for name in os.listdir(STATE_DIR):
            os.remove(os.path.join(STATE_DIR, name)) if name.startswith(PREFIX) else None
        moved = STATE_DIR + ".verify-moved"
        os.rename(STATE_DIR, moved)
        try:
            live.check("monitor-dir-moved-away", panes, {})
        finally:
            os.makedirs(STATE_DIR, exist_ok=True)
            for name in os.listdir(moved):
                os.replace(os.path.join(moved, name), os.path.join(STATE_DIR, name))
            os.rmdir(moved)
        time.sleep(0.5)
        t = live.state("a", a_pid, A["tty"], "red")
        live.wait_phase(A["tty"], "closeNG", t, timeout=5)
        live.check("monitor-dir-recreated", panes, {0: "red/steady"}, (A["tty"], "closeNG", t))
        live.reset(panes)

    if "multi" in phases:
        C = panes[2]
        b_pid = live.shell_pid(B["tty"])
        live.osc7501(A["tty"], state="working", app="claude-code")
        live.osc7501(A["tty"], state="working", id="bg1")
        live.osc7501(B["tty"], state="working", app="claude-code")
        live.osc7501(B["tty"], state="done", app="claude-code")
        live.osc7501(C["tty"], state="blocked", kind="question", app="claude-code")
        time.sleep(0.1)
        live.state("a", a_pid, A["tty"], "purple")
        live.state("b", b_pid, B["tty"], "red")
        live.check("multi-purple-red-yellow", panes, {0: "purple/bounce", 1: "red/steady", 2: "yellow/steady"})
        live.reset(panes)

    live.write_latency()


def run_disabled(live, panes):
    A, B = panes[0], panes[1]
    live.osc94(A["tty"], "2;60")
    live.osc7501(A["tty"], state="working", app="claude-code")
    live.check("off-7501-working-over-94", panes, {0: "red/partial"})
    live.osc7501(A["tty"], state="blocked", kind="permission", app="claude-code")
    live.check("off-7501-blocked-over-94", panes, {0: "red/partial"})
    live.reset(panes)
    for p, name, case in ((A, "a", "green"), (B, "b", "purple")):
        live.osc7501(p["tty"], state="working", app="claude-code")
        time.sleep(0.1)
        if case == "green":
            live.osc7501(p["tty"], state="done", app="claude-code")
        time.sleep(0.1)
        live.state(name, live.shell_pid(p["tty"]), p["tty"], case)
    time.sleep(2.5)
    live.check("off-matched-files-and-7501", panes, {})
    live.osc94(A["tty"], "1;40")
    live.check("off-94-beside-matched-file", panes, {0: "blue/partial"})
    live.reset(panes)

    work = f"/private/tmp/specter-off-{os.getpid()}"
    os.makedirs(work, exist_ok=True)
    os.makedirs(os.path.join(live.out, "claude-dbg"), exist_ok=True)
    debug = os.path.join(live.out, "claude-dbg", "debug-off.log")
    env = f"CLAUDE_CONFIG_DIR={os.environ['CLAUDE_CONFIG_DIR']} " if os.environ.get("CLAUDE_CONFIG_DIR") else ""
    live.type_text(A, f"cd {work} && env {env}{live.claude} --debug-file {debug} --setting-sources project,local "
                      f"--strict-mcp-config --model haiku")
    probe = None
    for _ in range(40):
        text = open(debug, errors="replace").read() if os.path.exists(debug) else ""
        probe = next((line for line in text.splitlines() if "programStatus=" in line), None)
        if probe:
            break
        time.sleep(0.5)
    probe_value = re.search(r"programStatus=\S+", probe).group(0) if probe else "(20 秒で programStatus の行が無い)"
    ok = "programStatus=yes" not in probe_value
    if not ok:
        live.failed += 1
    live.checks.write(f"off-claude-probe\t0\tprogramStatus が yes でない\t{probe_value}\t{'OK' if ok else 'NG'}\n")
    live.log(f"off-claude-probe {probe_value} {'OK' if ok else 'NG'}")
    live.check("off-claude-idle", panes, {})
    live.key(A, "escape")
    time.sleep(0.5)
    live.type_text(A, "/exit")
    time.sleep(3)
    shutil.rmtree(work, ignore_errors=True)

    tty_marks = [f"tty={p['tty']} " for p in panes]
    hits = [line for line in open(live.log_path, errors="replace")
            if "program status state=" in line or "agent status file name=" + PREFIX in line
            or ("agent indicator" in line and any(m in line for m in tty_marks))]
    with open(os.path.join(live.out, "off-agent-lines.txt"), "w") as f:
        f.writelines(hits)
    ok = not hits
    if not ok:
        live.failed += 1
    live.checks.write(f"off-log-agent-lines\t-\t0 行\t{len(hits)} 行\t{'OK' if ok else 'NG'}\n")
    live.checks.flush()


def run_claude(live, panes):
    work = os.path.join(live.out, "claude-work")
    os.makedirs(os.path.join(work, ".plans"), exist_ok=True)
    settings = os.path.join(work, "settings.json")
    with open(settings, "w") as f:
        f.write('{"permissions":{"defaultMode":"default"},"plansDirectory":"%s/.plans"}' % work)
    env = f"CLAUDE_CONFIG_DIR={os.environ['CLAUDE_CONFIG_DIR']} " if os.environ.get("CLAUDE_CONFIG_DIR") else ""
    prompts = [
        ("permission", "", "Run the bash command `touch made-by-claude.txt` and then reply DONE."),
        ("question", "", "Use the AskUserQuestion tool to ask me one question: do I prefer red or blue. Do nothing else."),
        ("plan", " --permission-mode plan", "Plan how to create an empty file named p.txt in this directory. One line plan, then ask me to approve it."),
    ]
    for i, (name, extra, _) in enumerate(prompts):
        debug = os.path.join(work, f"debug-{name}.log")
        live.type_text(panes[i], f"cd {work} && env {env}~/.local/bin/claude --debug-file {debug} --setting-sources project,local "
                                 f"--settings {settings} --strict-mcp-config --model haiku{extra}")
    for i, (name, _, _) in enumerate(prompts):
        debug = os.path.join(work, f"debug-{name}.log")
        for _ in range(60):
            if os.path.exists(debug) and "programStatus=yes" in open(debug, errors="replace").read():
                break
            time.sleep(0.5)
        else:
            raise SystemExit(f"claude（{name}）が 30 秒で起動しない")
    time.sleep(1.5)
    timeline = open(os.path.join(live.out, "claude-timeline.tsv"), "w")
    timeline.write("t\t" + "\t".join(p[0] for p in prompts) + "\n")
    t0 = time.time()
    for i, (_, _, prompt) in enumerate(prompts):
        live.type_text(panes[i], prompt)
    seen = [set() for _ in prompts]
    for n in range(80):
        found = live.bars(live.capture(f"claude-{n:02d}", frames=2, gap=0.3)) or []
        row = []
        for i, p in enumerate(panes[: len(prompts)]):
            mine = [b for b in found if abs(b["y"] - p["y"]) <= 3 and b["x0"] >= p["x0"] - 3 and b["x1"] <= p["x1"] + 3]
            got = " ".join(f"{b['tint']}/{b['shape']}" for b in mine) or "none"
            seen[i].add(got)
            row.append(got)
        timeline.write(f"{time.time() - t0:.1f}\t" + "\t".join(row) + "\n")
        timeline.flush()
        if all(r == "yellow/steady" for r in row):
            break
    timeline.close()
    time.sleep(2)
    logged = open(live.log_path, errors="replace").read()
    for i, (name, _, _) in enumerate(prompts):
        tty = panes[i]["tty"]
        for want, phase in (("blue/bounce", "runningUnknown"), ("yellow/steady", "attention")):
            on_screen = want in seen[i]
            in_log = f"agent indicator tty={tty} phase={phase}" in logged
            where = "screen+log" if on_screen and in_log else "log-only" if in_log else "screen-only" if on_screen else "none"
            ok = on_screen or in_log
            if not ok:
                live.failed += 1
            live.checks.write(f"claude-{name}\t{i}\t{want}\t{where}: {' | '.join(sorted(seen[i]))}\t{'OK' if ok else 'NG'}\n")
            live.log(f"claude-{name} pane{i} {want} {where} {sorted(seen[i])}")
    live.capture("claude-all-yellow", frames=1)
    for i in range(len(prompts)):
        live.key(panes[i], "escape")
    time.sleep(2)
    for i in range(len(prompts)):
        live.type_text(panes[i], "/exit")
    time.sleep(3)


def run_claude_steps(live, pane):
    work = os.path.join(live.out, "claude-steps")
    os.makedirs(os.path.join(work, ".plans"), exist_ok=True)
    settings = os.path.join(work, "settings.json")
    with open(settings, "w") as f:
        f.write('{"permissions":{"defaultMode":"default","allow":["Bash(sleep:*)"]},"plansDirectory":"%s/.plans"}' % work)
    env = f"CLAUDE_CONFIG_DIR={os.environ['CLAUDE_CONFIG_DIR']} " if os.environ.get("CLAUDE_CONFIG_DIR") else ""
    debug = os.path.join(work, "debug.log")
    tty = pane["tty"]
    steps = open(os.path.join(live.out, "claude-steps.tsv"), "w")
    steps.write("step\toperation\texpected\tobserved\tseconds_from_action\tresult\n")

    def record(step, op, expected, t_action, t_seen, extra=""):
        ok = t_seen is not None
        if not ok:
            live.failed += 1
        dt = f"{t_seen - t_action:.3f}" if ok else "-"
        steps.write(f"{step}\t{op}\t{expected}\t{('seen ' + extra) if ok else 'not seen'}\t{dt}\t{'PASS' if ok else 'FAIL'}\n")
        steps.flush()
        live.log(f"{step:24s} {expected:28s} {'PASS' if ok else 'FAIL'} {dt}")

    def claude_pid():
        for row in sh("ps", "-t", tty.replace("/dev/", ""), "-o", "pid=,comm=", check=False).splitlines():
            pid, comm = row.split(None, 1)
            if comm.strip().endswith("claude") or "/claude" in comm:
                return int(pid)
        return None

    live.type_text(pane, f"cd {work} && env {env}~/.local/bin/claude --debug-file {debug} --setting-sources project,local "
                         f"--settings {settings} --strict-mcp-config --model haiku")
    for _ in range(60):
        if os.path.exists(debug) and "programStatus=yes" in open(debug, errors="replace").read():
            break
        time.sleep(0.5)
    else:
        raise SystemExit("claude が 30 秒で起動しない")
    time.sleep(1.5)
    shot = lambda name: live.capture(f"steps-{name}", frames=2, gap=0.3)

    t = time.time(); live.type_text(pane, "Reply with the single word OK.")
    record("2-answer", "通常の質問", "blue (runningUnknown)", t, live.wait_phase(tty, "runningUnknown", t))
    record("2-answer-done", "応答完了", "none", t, live.wait_phase(tty, "none", t))

    t = time.time(); live.type_text(pane, "Run the bash command `sleep 6` and then reply DONE.")
    seen = live.wait_phase(tty, "runningUnknown", t)
    time.sleep(2.5)
    bars = live.bars(shot("3-long-tool"))
    if bars is None:
        record("3-long-tool", "長いツール実行（sleep 6）", "blue (screen unavailable, log)", t, seen, "screen=unavailable")
    else:
        blue = any(b["tint"] == "blue" and b["shape"] == "bounce" for b in bars)
        record("3-long-tool", "長いツール実行（sleep 6）", "blue bounce on screen", t, seen if blue else None, f"screen={[(b['tint'], b['shape']) for b in bars]}")
    record("3-long-tool-done", "ツールの後の応答完了", "none", t, live.wait_phase(tty, "none", t))

    t = time.time(); live.type_text(pane, "Run the bash command `touch allowed.txt` and then reply DONE.")
    seen = live.wait_phase(tty, "attention", t)
    bars = live.bars(shot("5-permission"))
    if bars is None:
        record("5-permission", "許可ダイアログ", "yellow (screen unavailable, log)", t, seen, "screen=unavailable")
    else:
        yellow = any(b["tint"] == "yellow" for b in bars)
        record("5-permission", "許可ダイアログ", "yellow on screen", t, seen if yellow else None, f"screen={[(b['tint'], b['shape']) for b in bars]}")
    t = time.time(); live.key(pane, "enter")
    record("6-allow", "許可（Enter で Yes）", "attention cleared", t, live.wait_phase(tty, "(?:runningUnknown|none)", t))
    record("6-allow-done", "許可の後の応答完了", "none", t, live.wait_phase(tty, "none", t),
           f"allowed.txt={'yes' if os.path.exists(os.path.join(work, 'allowed.txt')) else 'no'}")

    t = time.time(); live.type_text(pane, "Run the bash command `touch denied.txt` and then reply DONE.")
    record("6-cancel-prompt", "許可ダイアログ", "yellow (attention)", t, live.wait_phase(tty, "attention", t))
    t = time.time(); live.key(pane, "escape")
    record("6-cancel", "取り消し（Esc）", "none", t, live.wait_phase(tty, "none", t),
           f"denied.txt={'yes' if os.path.exists(os.path.join(work, 'denied.txt')) else 'no'}")

    t = time.time(); live.type_text(pane, "Run the bash command `sleep 30` and then reply DONE.")
    live.wait_phase(tty, "runningUnknown", t)
    time.sleep(3)
    t = time.time(); live.key(pane, "escape")
    record("13-esc", "Esc による中断（sleep 30 の途中）", "none", t, live.wait_phase(tty, "none", t))

    t = time.time(); live.type_text(pane, "Reply with the single word AGAIN.")
    record("14-resume", "中断後の再開", "blue (runningUnknown)", t, live.wait_phase(tty, "runningUnknown", t))
    record("14-resume-done", "再開の応答完了", "none", t, live.wait_phase(tty, "none", t))

    t = time.time(); live.type_text(pane, "Run the bash command `touch killed.txt` and then reply DONE.")
    record("18-kill-prompt", "許可ダイアログ", "yellow (attention)", t, live.wait_phase(tty, "attention", t))
    pid = claude_pid()
    if pid is None or not live.owner_ok(tty):
        raise SystemExit("claude の pid が見つからない")
    t = time.time(); os.kill(pid, 9)
    seen = live.wait_phase(tty, "none", t)
    time.sleep(1)
    shown = live.bars(shot("18-killed"))
    yellow = [b for b in (shown or []) if b["tint"] == "yellow"]
    record("18-kill", "claude を kill -9（許可待ちの最中）", "yellow disappears", t, seen if not yellow else None,
           f"pid={pid} screen={'unavailable' if shown is None else [(b['tint'], b['shape']) for b in shown]}")
    steps.close()


def keep_status_lines_only(out):
    for root, _, names in os.walk(out):
        for name in names:
            if name.startswith("debug") and name.endswith(".log"):
                path = os.path.join(root, name)
                with open(path, errors="replace") as f:
                    kept = [line for line in f if "programStatus=" in line]
                with open(path[:-len(".log")] + ".status.log", "w") as f:
                    f.writelines(re.sub(r"^(\S+) .*?(programStatus=\S+).*$", r"\1 \2", l) for l in kept)
                os.remove(path)
            elif name == "latest" and os.path.islink(os.path.join(root, name)):
                os.remove(os.path.join(root, name))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pid", type=int, required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--phases", default="osc94,osc7501,files,faults,multi")
    ap.add_argument("--claude", default=os.path.expanduser("~/.local/bin/claude"))
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    live = Live(a.pid, a.out)
    live.claude = a.claude
    front0 = asn(sh("lsappinfo", "front"))
    live.start_log()
    try:
        run(live, a.phases.split(","))
    finally:
        live.remove_states()
        if live.log_proc.poll() is None:
            live.stop_log()
        front1 = asn(sh("lsappinfo", "front"))
        live.fronts.write(f"before\t{front0}\t-\nafter\t{front1}\t-\n")
        for f in (live.checks, live.latency, live.fronts):
            f.close()
        keep_status_lines_only(a.out)
    ok = sum(1 for line in open(os.path.join(a.out, "checks.tsv")) if line.rstrip().endswith("\tOK"))
    print(f"[agent-live] OK={ok} NG={live.failed} out={a.out}")
    sys.exit(1 if live.failed else 0)


if __name__ == "__main__":
    main()
