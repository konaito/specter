#!/usr/bin/env python3
"""試験用 Specter（jp.fybe.specter.verify）に終了を頼み、確認ダイアログの出方を AX で確かめる。

  python3 quit_confirm_live.py --out <証拠の置き場> [--app <ビルドした .app>] [--claude]

終了の要求は pid 宛ての quit の Apple Event、ボタンは AXPress で送る。アプリを前に出さない。
非アクティブなアプリにはキーが届かないので、キー操作は scripts/quitconfirm/test.sh で確かめる。
--claude を付けると、本物の claude を worktree で起動して入力待ちのまま終了を頼む。
結果は <out>/checks.tsv、ダイアログの撮影は <out>/quit-dialog.png。終了コードは落ちた数。
"""
import argparse
import os
import subprocess
import time

HERE = os.path.dirname(os.path.abspath(__file__))
WT = os.path.abspath(os.path.join(HERE, "../../../.."))
BUNDLE = "jp.fybe.specter.verify"
TITLE = "本当にアプリを終了していいですか？"
PROMPT_MARK = "printf '\\\\033]133;A\\\\007'; "

parser = argparse.ArgumentParser()
parser.add_argument("--out", required=True)
parser.add_argument("--app", default=f"{WT}/macos/build/ReleaseLocal/Ghostty.app")
parser.add_argument("--claude", action="store_true")
args = parser.parse_args()
os.makedirs(args.out, exist_ok=True)
TOOLS = os.path.join("/tmp", f"specter-quit-live.{os.getpid()}")
os.makedirs(TOOLS)
for name in ["quit_drive", "winlist"]:
    subprocess.run(["xcrun", "swiftc", f"{HERE}/{name}.swift", "-o", f"{TOOLS}/{name}"], check=True)
checks = open(f"{args.out}/checks.tsv", "w")
failed = 0


def sh(*cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, **kw).stdout.strip()


def drive(action, pid, *rest):
    return sh(f"{TOOLS}/quit_drive", action, str(pid), *rest)


def osa(body):
    script = f'with timeout of 10 seconds\ntell application id "{BUNDLE}"\n{body}\nend tell\nend timeout'
    subprocess.run(["osascript", "-e", script], capture_output=True, text=True, check=True)


def alive(pid):
    return subprocess.run(["ps", "-p", str(pid)], capture_output=True).returncode == 0


def start(*config):
    out = subprocess.run([f"{HERE}/test_bundle.sh", "start", args.app, "--", "--window-save-state=never", *config],
                         capture_output=True, text=True, env={**os.environ, "WATCH_SECONDS": "3"})
    if out.returncode:
        raise SystemExit(f"試験用 app を起動できない: {out.stderr}")
    osa("new window\ndelay 2")
    return int(out.stdout.split()[-1])


def stop(pid):
    if alive(pid):
        subprocess.run([f"{HERE}/test_bundle.sh", "stop", str(pid)], check=True, capture_output=True)


def run_in_pane(command):
    osa(f'set t to focused terminal of selected tab of window 1\ninput text "{command}" to t\nsend key "enter" to t')
    time.sleep(1.5)


def ask_quit(pid):
    drive("quit", pid)
    for _ in range(20):
        time.sleep(0.2)
        if in_front(pid):
            return "came-to-front"
        if not alive(pid):
            return "exited"
        if f"text: {TITLE}" in drive("buttons", pid):
            return "dialog"
    return "no-dialog"


def press(pid, title):
    if "press 0" not in drive("press", pid, title):
        return "no-button"
    for _ in range(10):
        time.sleep(0.2)
        if not alive(pid):
            return "exited"
    return "alive"


def in_front(pid):
    return sh("lsappinfo", "info", "-only", "pid", sh("lsappinfo", "front")).endswith(f"={pid}")


def check(name, got, want):
    global failed
    failed += got != want
    line = f"{name}\t{want}\t{got}\t{'OK' if got == want else 'NG'}"
    print(line, flush=True)
    checks.write(line + "\n")
    checks.flush()


def capture(pid):
    for line in sh(f"{TOOLS}/winlist", str(pid)).splitlines():
        window, _, _, bounds, _ = (line + "\t").split("\t")[:5]
        width, height = (float(v) for v in bounds.split(",")[2:])
        if 200 < width < 500 and 100 < height < 400:
            subprocess.run(["screencapture", "-l", window, "-o", "-x", f"{args.out}/quit-dialog.png"])


def scene_prompt_only():
    pid = start()
    check("prompt-only", ask_quit(pid), "exited")
    return pid


def scene_running():
    pid = start()
    run_in_pane(PROMPT_MARK + "sleep 600")
    check("running-with-prompt-mark", ask_quit(pid), "dialog")
    capture(pid)
    check("cancel", press(pid, "キャンセル"), "alive")
    osa("new tab in window 1\ndelay 1")
    check("running-in-hidden-tab", ask_quit(pid), "dialog")
    check("cancel-again", press(pid, "キャンセル"), "alive")
    osa("new window\ndelay 1")
    run_in_pane("sleep 600")
    check("two-windows", ask_quit(pid), "dialog")
    drive("quit", pid)
    time.sleep(1)
    check("second-quit-during-dialog", "alive" if alive(pid) else "exited", "alive")
    check("quit-button", press(pid, "終了"), "exited")
    return pid


def scene_direct_command():
    pid = start()
    osa('set cfg to new surface configuration\nset command of cfg to "/bin/sleep 600"\n'
        'split (focused terminal of selected tab of window 1) direction right with configuration cfg\ndelay 2')
    check("direct-command", ask_quit(pid), "dialog")
    return pid


def scene_never():
    pid = start("--confirm-close-surface=false")
    run_in_pane("sleep 600")
    check("confirm-false", ask_quit(pid), "exited")
    return pid


def scene_always():
    pid = start("--confirm-close-surface=always")
    check("confirm-always", ask_quit(pid), "dialog")
    return pid


def scene_claude():
    pid = start()
    run_in_pane(f"cd {WT} && claude")
    time.sleep(6)
    check("claude-waiting", ask_quit(pid), "dialog")
    check("claude-cancel", press(pid, "キャンセル"), "alive")
    return pid


scenes = [scene_prompt_only, scene_running, scene_direct_command, scene_never, scene_always]
if args.claude:
    scenes.append(scene_claude)
for scene in scenes:
    stop(scene())
subprocess.run(["rm", "-rf", TOOLS])
raise SystemExit(failed)
