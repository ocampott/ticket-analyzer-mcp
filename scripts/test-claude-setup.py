"""Opt-in POSIX smoke test. Requires Node, Git, Claude Code and an existing local build."""
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
CLI = str(ROOT / "bin/pm-mcp.js")
NODE = shutil.which("node")
CLAUDE = shutil.which("claude")
assert NODE and CLAUDE and (ROOT / "dist/index.js").exists(), "Install Node and Claude Code and run npm run build first"
KEY, TOKEN = "fake-key-for-test", "synthetic-test-token"
SETUP = [NODE, CLI, "setup", "--local", "--providers", "trello", "--clients", "claude"]


def check_private(data):
    assert KEY not in data and TOKEN not in data, "Synthetic credential escaped"


def command(*args, stdin=None):
    result = subprocess.run(args, cwd=project, env=env, input=stdin, capture_output=True, text=True, timeout=25)
    check_private(result.stdout + result.stderr)
    assert result.returncode == 0, "Isolated command failed: " + Path(args[0]).name
    return result.stdout


def interactive(confirm, existing=False):
    master, slave = pty.openpty()
    child = subprocess.Popen(SETUP, cwd=project, env=env, stdin=slave, stdout=slave, stderr=slave)
    os.close(slave)
    prompts = [("TRELLO_API_KEY:", "" if existing else KEY), ("TRELLO_TOKEN:", "" if existing else TOKEN),
               ("Apply the complete setup plan", "y" if confirm else "n")]
    output = b""
    cursor = 0
    deadline = time.monotonic() + 25
    try:
        while time.monotonic() < deadline:
            if not select.select([master], [], [], 0.2)[0]:
                if child.poll() is not None:
                    break
                continue
            try:
                chunk = os.read(master, 4096)
            except OSError:
                break
            if not chunk:
                break
            output += chunk
            if prompts and prompts[0][0].encode() in output[cursor:]:
                _, value = prompts.pop(0)
                cursor = len(output)
                os.write(master, (value + "\r").encode())
        text = re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", output.decode(errors="replace"))
        check_private(text)
        assert not prompts, "Wizard stopped before " + prompts[0][0]
        assert child.wait(timeout=3) == (0 if confirm else 1), "Unexpected setup result"
        if confirm:
            assert "Setup completed" in text
    finally:
        os.close(master)
        if child.poll() is None:
            child.kill()
            child.wait()


with tempfile.TemporaryDirectory(prefix="claude-mcp-test-") as tmp:
    sandbox = Path(tmp).resolve()
    project = sandbox / "consumer project"
    project.mkdir()
    env = {"PATH": os.environ["PATH"], "TERM": "xterm", "LANG": "en_US.UTF-8",
           "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "DISABLE_AUTOUPDATER": "1", "CI": "1"}
    for key in ("HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "TMPDIR"):
        directory = sandbox / key
        directory.mkdir()
        env[key] = str(directory)
    command("git", "init", "-q")
    print("Claude Code", command(CLAUDE, "--version").split()[0])
    command(*SETUP, "--dry-run")
    interactive(False)
    assert set(p.name for p in project.iterdir()) == {".git"}, "Dry run or cancellation wrote files"
    ignores = "node_modules/\n.next/\n.env*\n!.env.example\n*.log\n*.tsbuildinfo\n"
    (project / ".gitignore").write_text(ignores)
    interactive(True)
    assert (project / ".gitignore").read_text().startswith(ignores)
    config = project / ".mcp.json"
    snapshot = {p: p.read_bytes() for p in (config, project / ".gitignore", project / ".env",
                                             project / ".ticket-analyzer/setup-state.json")}
    for p, data in snapshot.items():
        if p.name != ".env":
            check_private(data.decode())
        if p.name != ".gitignore":
            command("git", "check-ignore", "-q", str(p))
    server = json.loads(config.read_text())["mcpServers"]["ticket-analyzer"]
    assert server == {"type": "stdio", "command": str(Path(NODE).resolve()), "args": [str(ROOT / "dist/index.js")],
                      "env": {"TICKET_ANALYZER_ENV_FILE": str(project / ".env")}}
    assert "Trello: configured" in command(NODE, CLI, "status")
    interactive(True, existing=True)
    assert all(p.read_bytes() == data for p, data in snapshot.items()), "Rerun changed the binding"
    result = command(CLAUDE, "mcp", "get", "ticket-analyzer")
    assert "Project" in result and str(ROOT / "dist/index.js") in result
    assert "Pending approval" in result or "Connected" in result
    print("Project registration:", "pending user approval" if "Pending approval" in result else "connected")
    # This fixture approves ONLY the synthetic registration we validated above.
    # The actual setup wizard never grants trust or touches Claude preferences.
    if "Pending approval" in result:
        settings = Path(env["CLAUDE_CONFIG_DIR"]) / "settings.json"
        assert sandbox in settings.resolve().parents
        settings.write_text(json.dumps({"enabledMcpjsonServers": ["ticket-analyzer"]}))
        connected = command(CLAUDE, "mcp", "get", "ticket-analyzer")
        assert "Connected" in connected, "Claude did not connect with fixture-only approval"
        print("Claude MCP: Connected (temporary fixture only)")
    env.update(server["env"])
    init = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "smoke", "version": "1"}}}
    reply = command(server["command"], *server["args"], stdin=json.dumps(init) + "\n")
    assert json.loads(reply)["result"]["serverInfo"]["name"] == "ticket-analyzer-mcp"
    print("PASS: dry run, cancel, masked PTY setup, ignore rules, local status, rerun, Claude discovery and stdio initialize")
