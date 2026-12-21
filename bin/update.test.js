import { jest } from "@jest/globals";
import { chmod, mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseUpdateArgs, updateCommand } from "./update.js";

const NODE = "/opt/node/bin/node";
const CLAUDE_ABSENT = new Error('No MCP server named "ticket-analyzer". Run `claude mcp add` to add one.');
const CODEX_ABSENT = new Error("Error: No MCP server named 'ticket-analyzer' found.");
const claudeGet = (scope, command = NODE, args = "/old/dist/index.js") =>
  `ticket-analyzer:\n  Scope: ${scope}\n  Type: stdio\n  Command: ${command}\n  Args: ${args}\n`;
const codexGet = (args) => JSON.stringify({ transport: { command: NODE, args } });

async function fakeRoot() {
  const root = await mkdtemp(path.join(tmpdir(), "update-root-"));
  await mkdir(path.join(root, "ticket-analyzer-mcp", "dist"), { recursive: true });
  const entry = path.join(root, "ticket-analyzer-mcp", "dist", "index.js");
  await writeFile(entry, "");
  return { root, entry };
}

// Responses are keyed by "<executable> <first arg> <second arg>"; the registration probes after the
// reinstall read back whatever `after` the test queued.
async function harness({ present = ["claude", "codex", "npm"], responses = {}, tty = true, confirm = true, ...rest } = {}) {
  const { root, entry } = await fakeRoot();
  const output = [];
  const calls = [];
  const queues = Object.fromEntries(Object.entries(responses).map(([key, list]) => [key, [...list]]));
  const defaults = {
    "npm view": ["3.9.9\n"],
    "npm root": [`${root}\n`],
    "claude mcp get": [claudeGet("User config"), CLAUDE_ABSENT, claudeGet("User config", NODE, entry)],
    "codex mcp get": [codexGet(["/old/dist/index.js"]), CODEX_ABSENT, codexGet([entry])],
  };
  const runCommand = jest.fn(async (file, args, options) => {
    calls.push({ argv: [file.split("/").pop(), ...args], options });
    const name = file.split("/").pop();
    const key = name === "npm" ? `npm ${args[0]}` : `${name} ${args[0]} ${args[1]}`;
    const next = (queues[key] ?? defaults[key])?.shift();
    if (next instanceof Error) throw next;
    return { stdout: next ?? "", stderr: "" };
  });
  const promptConfirm = jest.fn(async () => confirm);
  const options = {
    stdin: { isTTY: tty },
    stdout: { isTTY: tty, write: (text) => output.push(text) },
    env: { PATH: "/safe" },
    node: NODE,
    installedVersion: "3.1.1",
    resolveExecutable: (name) => (present.includes(name) ? `/bin/${name}` : null),
    runCommand,
    promptAdapter: { confirm: promptConfirm },
    ...rest,
  };
  const argvs = () => calls.map((call) => call.argv.join(" "));
  return { options, calls, argvs, runCommand, promptConfirm, text: () => output.join("") };
}

describe("parseUpdateArgs", () => {
  test("shares the client flags with install and names the update command in errors", () => {
    expect(parseUpdateArgs(["--clients=codex", "--dry-run"])).toEqual({ clients: ["codex"], dryRun: true });
    expect(() => parseUpdateArgs(["--bogus"])).toThrow(/^Invalid update argument:/);
    expect(() => parseUpdateArgs(["--clients", "pi"])).toThrow(/^Invalid update argument:/);
  });
});

describe("updateCommand", () => {
  test("--dry-run prints the plan without child processes or prompts", async () => {
    const h = await harness({ dryRun: true, tty: false });
    expect(await updateCommand(h.options)).toBe(0);
    expect(h.runCommand).not.toHaveBeenCalled();
    expect(h.promptConfirm).not.toHaveBeenCalled();
    expect(h.text()).toContain("npm uninstall --global ticket-analyzer-mcp");
    expect(h.text()).toContain("npm install --global ticket-analyzer-mcp@latest");
    expect(h.text()).toMatch(/\.env files are not touched/);
    expect(h.text()).toMatch(/latest version and existing registrations were not checked/);
  });

  test("happy path removes, uninstalls, reinstalls and registers again, client commands from the neutral directory", async () => {
    const h = await harness();
    expect(await updateCommand(h.options)).toBe(0);
    expect(h.promptConfirm).toHaveBeenCalledTimes(1);
    const argvs = h.argvs();
    const at = (prefix) => argvs.findIndex((line) => line.startsWith(prefix));
    expect(at("npm view")).toBeLessThan(at("claude mcp remove"));
    expect(argvs).toContain("claude mcp remove ticket-analyzer -s user");
    expect(argvs).toContain("codex mcp remove ticket-analyzer");
    expect(at("claude mcp remove")).toBeLessThan(at("npm uninstall"));
    expect(at("codex mcp remove")).toBeLessThan(at("npm uninstall"));
    expect(at("npm uninstall --global ticket-analyzer-mcp")).toBeLessThan(at("npm install --global ticket-analyzer-mcp@latest"));
    expect(at("npm install")).toBeLessThan(at("claude mcp add"));
    expect(at("npm install")).toBeLessThan(at("codex mcp add"));
    for (const call of h.calls.filter((c) => /^(claude|codex)/.test(c.argv[0]))) expect(call.options.cwd).toBe(tmpdir());
    expect(h.text()).toMatch(/Installed ticket-analyzer-mcp 3\.9\.9\. Restart/);
  });

  test("a Claude registration at another scope is left alone and not registered again", async () => {
    const h = await harness({ present: ["claude", "npm"], responses: { "claude mcp get": [claudeGet("Project config")] } });
    expect(await updateCommand(h.options)).toBe(0);
    expect(h.argvs().some((line) => line.startsWith("claude mcp remove") || line.startsWith("claude mcp add"))).toBe(false);
    expect(h.text()).toMatch(/another scope/);
    expect(h.argvs()).toContain("npm install --global ticket-analyzer-mcp@latest");
  });

  test("npm gets ten minutes, because a global install can outlast the default client timeout", async () => {
    const h = await harness();
    await updateCommand(h.options);
    const npmCalls = h.calls.filter((call) => call.argv[0] === "npm");
    expect(npmCalls).toHaveLength(4);
    for (const call of npmCalls) expect(call.options.timeoutMs).toBe(600_000);
  });

  test("a failed client removal stops before npm and says to rerun update", async () => {
    const h = await harness({ responses: { "codex mcp remove": [new Error("boom")] } });
    expect(await updateCommand(h.options)).toBe(1);
    expect(h.text()).toMatch(/Already done: removed the claude registration/);
    expect(h.text()).toContain("ticket-analyzer-mcp update");
    expect(h.argvs().some((line) => line.startsWith("npm uninstall") || line.startsWith("npm install"))).toBe(false);
  });

  test("a global npm folder this user cannot write to changes nothing", async () => {
    const locked = await mkdtemp(path.join(tmpdir(), "update-locked-"));
    await chmod(locked, 0o555);
    const h = await harness({ responses: { "npm root": [`${locked}\n`] } });
    expect(await updateCommand(h.options)).toBe(1);
    expect(h.text()).toMatch(/not writable[^]*nothing was changed/);
    expect(h.argvs().every((line) => line.startsWith("npm view") || line.startsWith("npm root"))).toBe(true);
    expect(h.promptConfirm).not.toHaveBeenCalled();
  });

  test("an unreachable registry changes nothing", async () => {
    const h = await harness({ responses: { "npm view": [new Error("ENOTFOUND")] } });
    expect(await updateCommand(h.options)).toBe(1);
    expect(h.text()).toMatch(/could not be reached.*nothing was changed/);
    expect(h.argvs().every((line) => line.startsWith("npm view") || line.startsWith("npm root"))).toBe(true);
    expect(h.promptConfirm).not.toHaveBeenCalled();
  });

  test("declining the confirmation changes nothing", async () => {
    const h = await harness({ confirm: false });
    expect(await updateCommand(h.options)).toBe(1);
    expect(h.text()).toMatch(/Cancelled; nothing was changed/);
    expect(h.argvs().some((line) => /remove|uninstall|install --global|add/.test(line))).toBe(false);
  });

  test("a failed npm install after the uninstall prints the recovery commands and skips registration", async () => {
    const h = await harness({ responses: { "npm install": [new Error("EACCES")] } });
    expect(await updateCommand(h.options)).toBe(1);
    expect(h.text()).toMatch(/Already done:.*uninstalled/);
    expect(h.text()).toContain("npm install --global ticket-analyzer-mcp@latest");
    expect(h.text()).toContain("ticket-analyzer-mcp install");
    expect(h.argvs().some((line) => line.includes(" mcp add"))).toBe(false);
  });

  test("npm missing from PATH returns 1 with the manual commands and runs nothing", async () => {
    const h = await harness({ present: ["claude", "codex"] });
    expect(await updateCommand(h.options)).toBe(1);
    expect(h.text()).toMatch(/npm was not found on PATH/);
    expect(h.text()).toContain("npm uninstall --global ticket-analyzer-mcp");
    expect(h.text()).toContain("npm install --global ticket-analyzer-mcp@latest");
    expect(h.runCommand).not.toHaveBeenCalled();
  });

  test("refuses from a non-TTY unless the caller supplies the confirmation", async () => {
    const h = await harness({ tty: false });
    expect(await updateCommand(h.options)).toBe(1);
    expect(h.runCommand).not.toHaveBeenCalled();
  });

  test("npm never receives a provider secret but keeps npm_config_* and proxy variables", async () => {
    const env = {
      PATH: "/safe",
      TRELLO_TOKEN: "t",
      JIRA_API_TOKEN: "j",
      AZURE_DEVOPS_PAT: "a",
      TRELLO_API_KEY: "k",
      MY_SERVICE_SECRET: "s",
      npm_config_registry: "https://registry.example",
      HTTPS_PROXY: "http://proxy",
    };
    const h = await harness({ env });
    expect(await updateCommand(h.options)).toBe(0);
    const npmCalls = h.calls.filter((call) => call.argv[0] === "npm");
    expect(npmCalls.length).toBeGreaterThanOrEqual(4);
    for (const call of npmCalls) {
      expect(Object.keys(call.options.env).sort()).toEqual(["HTTPS_PROXY", "PATH", "npm_config_registry"]);
    }
  });
});
