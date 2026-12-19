#!/usr/bin/env python3
"""Run a command in a pseudo-terminal for a bounded time and save everything it prints.

The OpenCode TUI needs a real terminal. The child gets its own session and process group,
so the whole tree (TUI plus anything it starts) can be stopped together.

usage: e2e-pty.py <directory> <seconds> <output file> [command args...]
"""
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time

directory = sys.argv[1]
seconds = float(sys.argv[2])
out_path = sys.argv[3]
args = sys.argv[4:]

pid, fd = pty.fork()
if pid == 0:
    os.chdir(directory)
    os.environ["TERM"] = "xterm-256color"
    os.environ.pop("TERM_PROGRAM", None)
    os.environ.pop("VSCODE_IPC_HOOK_CLI", None)
    os.execvp("opencode", ["opencode", *args])


def signal_group(sig):
    try:
        os.killpg(pid, sig)
    except (ProcessLookupError, PermissionError):
        pass


def reap(deadline):
    """Wait for the child without ever blocking indefinitely."""
    while time.time() < deadline:
        try:
            done, _ = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            return True
        if done:
            return True
        time.sleep(0.05)
    return False


def stop():
    signal_group(signal.SIGTERM)
    if not reap(time.time() + 4):
        signal_group(signal.SIGKILL)
        reap(time.time() + 3)


chunks = []


def save():
    text = b"".join(chunks).decode("utf-8", "replace")
    with open(out_path, "w") as handle:
        handle.write(text)
    return len(text)


def on_signal(signum, _frame):
    stop()
    try:
        save()
    except OSError:
        pass
    os._exit(128 + signum)


signal.signal(signal.SIGTERM, on_signal)
signal.signal(signal.SIGINT, on_signal)

fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
end = time.time() + seconds
while True:
    remaining = end - time.time()
    if remaining <= 0:
        break
    try:
        ready, _, _ = select.select([fd], [], [], min(remaining, 0.5))
    except OSError:
        break
    if not ready:
        continue
    try:
        data = os.read(fd, 65536)
    except OSError:
        break
    if not data:
        break
    chunks.append(data)

stop()
try:
    os.close(fd)
except OSError:
    pass

try:
    size = save()
except OSError:
    size = -1
print(json.dumps({"pid": pid, "bytes": size}), flush=True)
os._exit(0)
