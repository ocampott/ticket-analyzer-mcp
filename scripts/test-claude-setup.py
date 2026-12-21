"""Opt-in POSIX smoke test. Requires Node, Git, Claude Code and an existing local build.

Everything runs in a disposable sandbox: HOME, CLAUDE_CONFIG_DIR, XDG_CONFIG_HOME and TMPDIR
point inside it, so the real Claude configuration is never read or written.
"""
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
ENTRY = str(ROOT / "dist/index.js")
NODE = shutil.which("node")
CLAUDE = shutil.which("claude")
assert NODE and CLAUDE and (ROOT / "dist/index.js").exists(), "Install Node and Claude Code and run npm run build first"
KEY, TOKEN = "fake-key-for-test", "synthetic-test-token"
SETUP = [NODE, CLI, "setup", "--providers", "trello"]
INSTALL = [NODE, CLI, "install", "--clients", "claude"]
INIT = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "smoke", "version": "1"}}}


def check_private(data):
    assert KEY not in data and TOKEN not in data, "Synthetic credential escaped"


def command(*args, stdin=None, cwd=None, extra_env=None):
    result = subprocess.run(args, cwd=cwd or project, env={**env, **(extra_env or {})}, input=stdin,
                            capture_output=True, text=True, timeout=25)
    check_private(result.stdout + result.stderr)
    assert result.returncode == 0, "Isolated command failed: " + Path(args[0]).name + "\n" + result.stdout + result.stderr
    return result.stdout


def interactive(argv, prompts, expected_code):
    """Drive a command through a PTY, answering each prompt once, in order."""
    master, slave = pty.openpty()
    child = subprocess.Popen(argv, cwd=project, env=env, stdin=slave, stdout=slave, stderr=slave)
    os.close(slave)
    prompts = list(prompts)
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
        assert not prompts, "Wizard stopped before " + prompts[0][0] + "\n" + text
        assert child.wait(timeout=3) == expected_code, "Unexpected exit code\n" + text
        return text
    finally:
        os.close(master)
        if child.poll() is None:
            child.kill()
            child.wait()


def setup(confirm, existing=False):
    return interactive(SETUP, [("TRELLO_API_KEY:", "" if existing else KEY), ("TRELLO_TOKEN:", "" if existing else TOKEN),
                               ("Apply the complete setup plan", "y" if confirm else "n")], 0 if confirm else 1)


with tempfile.TemporaryDirectory(prefix="claude-mcp-test-") as tmp:
    sandbox = Path(tmp).resolve()
    project = sandbox / "consumer project"
    subfolder = project / "src" / "deep"
    subfolder.mkdir(parents=True)
    env = {"PATH": os.environ["PATH"], "TERM": "xterm", "LANG": "en_US.UTF-8",
           "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "DISABLE_AUTOUPDATER": "1", "CI": "1"}
    for key in ("HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "TMPDIR"):
        directory = sandbox / key
        directory.mkdir()
        env[key] = str(directory)
    command("git", "init", "-q")
    print("Claude Code", command(CLAUDE, "--version").split()[0])

    # setup is credentials-only: dry run and cancellation write nothing, client flags are rejected.
    command(*SETUP, "--dry-run")
    failed = subprocess.run([NODE, CLI, "setup", "--clients", "claude"], cwd=project, env=env, capture_output=True, text=True)
    assert failed.returncode == 1 and "ticket-analyzer-mcp install" in failed.stderr, "setup accepted a client flag"
    setup(False)
    assert set(p.name for p in project.iterdir()) == {".git", "src"}, "Dry run or cancellation wrote files"
    ignores = "node_modules/\n.next/\n.env*\n!.env.example\n*.log\n*.tsbuildinfo\n"
    (project / ".gitignore").write_text(ignores)
    text = setup(True)
    assert "Setup completed" in text and "ticket-analyzer-mcp install" in text, "Setup did not point at install"
    assert (project / ".gitignore").read_text().startswith(ignores)
    assert not (project / ".mcp.json").exists() and not (project / ".ticket-analyzer").exists(), "Setup registered a client"
    command("git", "check-ignore", "-q", str(project / ".env"))
    snapshot = {p: p.read_bytes() for p in (project / ".gitignore", project / ".env")}
    assert "Trello: configured" in command(NODE, CLI, "status", cwd=subfolder), "status missed the project-root .env"
    setup(True, existing=True)
    assert all(p.read_bytes() == data for p, data in snapshot.items()), "Rerun changed the project files"

    # install registers once per machine, at user scope, with no env and no secret.
    plan = command(*INSTALL, "--dry-run")
    assert f"mcp add --scope user ticket-analyzer -- {NODE} {ENTRY}" in plan and "--env" not in plan
    absent = subprocess.run([CLAUDE, "mcp", "get", "ticket-analyzer"], cwd=project, env=env, capture_output=True, text=True)
    assert absent.returncode != 0, "Registration existed before install"
    text = interactive(INSTALL, [("Run the commands above", "y")], 0)
    assert "claude: registered" in text
    registered = command(CLAUDE, "mcp", "get", "ticket-analyzer", cwd=sandbox)
    assert "User config" in registered and ENTRY in registered and "TICKET_ANALYZER_ENV_FILE" not in registered, registered
    assert not (project / ".mcp.json").exists()
    assert "already registered" in interactive(INSTALL, [], 0), "Rerun was not idempotent"

    # A different registration is refused and left untouched.
    command(CLAUDE, "mcp", "remove", "ticket-analyzer", "-s", "user", cwd=sandbox)
    command(CLAUDE, "mcp", "add", "--scope", "user", "ticket-analyzer", "--", NODE, str(ROOT / "bin/pm-mcp.js"), cwd=sandbox)
    refused = interactive(INSTALL, [], 1)
    assert "claude mcp remove ticket-analyzer -s user" in refused, refused
    command(CLAUDE, "mcp", "remove", "ticket-analyzer", "-s", "user", cwd=sandbox)
    interactive(INSTALL, [("Run the commands above", "y")], 0)

    # The server registered at user scope starts from a subfolder with no TICKET_ANALYZER_ENV_FILE.
    registered = command(CLAUDE, "mcp", "get", "ticket-analyzer", cwd=sandbox)
    server_command = re.search(r"Command: (.+)", registered).group(1).strip()
    server_args = re.search(r"Args: (.+)", registered).group(1).strip().split(" ")
    assert "TICKET_ANALYZER_ENV_FILE" not in env
    resolved = command(NODE, "-e", "import('" + (ROOT / "dist/env.js").as_uri() + "').then(m => console.log(m.resolveEnvFile()))", cwd=subfolder)
    assert Path(resolved.strip()).resolve() == (project / ".env").resolve(), "Server would not find the project .env from a subfolder"
    reply = command(server_command, *server_args, stdin=json.dumps(INIT) + "\n", cwd=subfolder)
    assert json.loads(reply)["result"]["serverInfo"]["name"] == "ticket-analyzer-mcp"
    print("PASS: credentials-only setup, user-scope install (idempotent, refuses a different entry), subfolder .env discovery and stdio initialize")
