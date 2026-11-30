import fcntl, json, os, pty, re, select, signal, struct, tempfile, termios, time
from pathlib import Path
PI = os.environ.get("PI_BIN") or "/tmp/pi161/node_modules/.bin/pi"
GATE = os.environ.get("GATE_INDEX") or "/tmp/p0-gate161/node_modules/@jackice/pi-approval-gate/index.ts"
REAL = Path(os.path.expanduser("~/.pi/agent"))
ROOT = Path(tempfile.mkdtemp(prefix="p0-gate-prefix-tui-"))
AGENT = ROOT / "agent"; WORK = ROOT / "work"; SESS = ROOT / "sessions"
AGENT.mkdir(); WORK.mkdir(); SESS.mkdir()
for name in ("auth.json", "models.json", "models-store.json"):
    src = REAL / name
    if src.exists(): os.symlink(src, AGENT / name)
(AGENT / "settings.json").write_text(json.dumps({"shellCommandPrefix": "printf P0_PREFIX_APPLIED\\n", "shellPath": "/bin/sh"}), "utf8")
env = os.environ.copy(); env.update({"PI_CODING_AGENT_DIR": str(AGENT), "PI_CODING_AGENT_SESSION_DIR": str(SESS), "PI_OFFLINE": "1", "TERM": "xterm-256color"})
argv = [PI, "--no-extensions", "-e", GATE, "--model", "openai-codex/gpt-6-luna", "--no-session", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-builtin-tools", "--tools", "bash", "--tui-mode", "regular"]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(WORK); os.execvpe(PI, argv, env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]")
raw = bytearray(); started = time.time(); sent = {"cmd": False, "quit": False}; exit_status = None
def text(): return ANSI.sub("", raw.decode("utf-8", "replace"))
while time.time() - started < 45:
    r, _, _ = select.select([fd], [], [], 0.05)
    if r:
        try: chunk = os.read(fd, 65536)
        except OSError: chunk = b""
        if chunk: raw.extend(chunk)
    t = text()
    if not sent["cmd"] and ("gpt-6-luna" in t or "v1.6.1" in t or time.time() - started > 6):
        time.sleep(0.5); os.write(fd, b"!printf P0_CMD_OK\r"); sent["cmd"] = True
    if sent["cmd"] and not sent["quit"] and "P0_PREFIX_APPLIED" in t and "P0_CMD_OK" in t:
        time.sleep(0.5); os.write(fd, b"/quit\r"); sent["quit"] = True
    done, status = os.waitpid(pid, os.WNOHANG)
    if done == pid: exit_status = status; break
if exit_status is None:
    try: os.kill(pid, signal.SIGKILL)
    except ProcessLookupError: pass
    for _ in range(50):
        done, status = os.waitpid(pid, os.WNOHANG)
        if done == pid: exit_status = status; break
        time.sleep(0.02)
t = text()
print(json.dumps({"exit_status": exit_status, "sent": sent, "prefix_applied": "P0_PREFIX_APPLIED" in t, "command_ok": "P0_CMD_OK" in t, "text_tail": t[-4000:]}, ensure_ascii=False, indent=2))
(ROOT / "pty-raw.log").write_bytes(bytes(raw))
