#!/usr/bin/env python3
"""試験用の状態ファイル（契約 v1.2、schema 1）を書く。hook の代わりに手で書くためだけに使う。

  agent_state.py write <dir> <name> <pid> <tty> <case>   一時ファイルから rename で書く。書いた時刻（epoch 秒）を出す
  agent_state.py procstart <pid>                         TZ=UTC の ps -o lstart= を epoch 秒にして出す

case は CASES の名前。fault-* は、緑の内容を壊した形を書く。
"""
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone

TURN = "verify-turn-1"


def procstart(pid: int) -> int:
    out = subprocess.run(
        ["ps", "-p", str(pid), "-o", "lstart="],
        env={**os.environ, "TZ": "UTC"},
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    stamp = " ".join(out.split())
    return int(datetime.strptime(stamp, "%a %b %d %H:%M:%S %Y").replace(tzinfo=timezone.utc).timestamp())


def green(pid: int, tty: str, name: str) -> dict:
    return {
        "schema": 1,
        "source": "verify-specter",
        "sessionId": name,
        "pid": pid,
        "procStart": procstart(pid),
        "tty": tty,
        "seq": 1,
        "updatedAt": time.time(),
        "turnId": TURN,
        "lifecycle": "alive",
        "interrupted": False,
        "subagents": {"active": [], "tracking": "complete"},
        "background": {"state": "none", "count": 0},
        "closeCheck": {"state": "ok", "turnId": TURN, "short": "verify", "updatedAt": time.time()},
        "attention": {"state": "not_required", "reason": None, "agentId": None},
        "main": {"state": "idle", "turnId": TURN, "updatedAt": time.time()},
    }


def edit(d: dict, path: str, value):
    keys = path.split(".")
    cur = d
    for k in keys[:-1]:
        cur = cur[k]
    if value is DELETE:
        del cur[keys[-1]]
    else:
        cur[keys[-1]] = value


DELETE = object()

CASES = {
    "green": [],
    "red": [("closeCheck.state", "ng"), ("closeCheck.short", "verify: uncommitted")],
    "checking": [("closeCheck.state", "checking")],
    "interrupted": [("interrupted", True)],
    "purple": [("background.state", "running"), ("background.count", 1)],
    "blue": [("main.state", "running")],
    "attention-bg": [("background.state", "running"), ("background.count", 1)],
    "fault-pid-gone": [("pid", 99999)],
    "fault-procstart": [("procStart", "+1")],
    "fault-schema": [("schema", 0)],
    "fault-incomplete": [("closeCheck", DELETE)],
    "fault-subagents": [("subagents.tracking", "incomplete")],
    "fault-main-old": [("main.updatedAt", "old")],
    "fault-main-missing": [("main.updatedAt", DELETE)],
}


def main():
    cmd = sys.argv[1]
    if cmd == "procstart":
        print(procstart(int(sys.argv[2])))
        return
    if cmd != "write":
        sys.exit(__doc__)
    directory, name, pid, tty, case = sys.argv[2], sys.argv[3], int(sys.argv[4]), sys.argv[5], sys.argv[6]
    os.makedirs(directory, exist_ok=True)
    path = os.path.join(directory, f"{name}.json")
    tmp = path + ".tmp"
    if case == "fault-json":
        body = json.dumps(green(pid, tty, name))[:-40]
    else:
        d = green(pid, tty, name)
        for key, value in CASES[case]:
            if value == "+1":
                value = d["procStart"] + 1
            if value == "old":
                value = time.time() - 3600
            edit(d, key, value)
        body = json.dumps(d)
    with open(tmp, "w") as f:
        f.write(body)
    os.rename(tmp, path)
    print(f"{time.time():.3f}")


if __name__ == "__main__":
    main()
