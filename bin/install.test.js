import { jest } from "@jest/globals";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { installCommand, parseInstallArgs } from "./install.js";

const NODE = "/opt/node/bin/node";
const ENTRY = fileURLToPath(import.meta.url); // any existing file stands in for dist/index.js
const CLAUDE_ABSENT = Object.assign(new Error('No MCP server named "ticket-analyzer". Run `claude mcp add` to add one.'), {});
const CODEX_ABSENT = new Error("Error: No MCP server named 'ticket-analyzer' found.");
const claudeGet = (scope, command, args) =>
  `ticket-analyzer:\n  Scope: ${scope}\n  Status: - Not checked\n  Type: stdio\n  Command: ${command}\n  Args: ${args}\n\nTo remove this server, run: claude mcp remove ticket-analyzer -s ${scope.split(" ")[0].toLowerCase()}\n`;
const codexGet = (command, args) => JSON.stringify({ name: "ticket-analyzer", transport: { type: "stdio", command, args, env: null } });

function harness({ present = ["claude", "codex"], responses = {}, tty = true, confirm = true, ...rest } = {}) {
  const output = [];
  const calls = [];
  const queues = Object.fromEntries(Object.entries(responses).map(([key, list]) => [key, [...list]]));
  const runCommand = jest.fn(async (file, args) => {
    calls.push([file, ...args]);
    const key = `${file.split("/").pop()} ${args[1]}`;
    const next = queues[key]?.shift();
    if (next instanceof Error) throw next;
    return { stdout: next ?? "", stderr: "" };
  });
  const promptConfirm = jest.fn(async () => confirm);
  const options = {
    stdin: { isTTY: tty },
    stdout: { isTTY: tty, write: (text) => output.push(text) },
    env: { PATH: "/safe" },
    node: NODE,
    entry: ENTRY,
    resolveExecutable: (name) => (present.includes(name) ? `/bin/${name}` : null),
    runCommand,
    promptAdapter: { confirm: promptConfirm },
    ...rest,
  };
  return { options, calls, runCommand, promptConfirm, text: () => output.join("") };
}

describe("parseInstallArgs", () => {
  test("accepts --clients and --dry-run and rejects everything else", () => {
    expect(parseInstallArgs([])).toEqual({ dryRun: false });
    expect(parseInstallArgs(["--clients", "claude,codex", "--dry-run"])).toEqual({ clients: ["claude", "codex"], dryRun: true });
    expect(parseInstallArgs(["--clients=codex"])).toEqual({ clients: ["codex"], dryRun: false });
    expect(() => parseInstallArgs(["--clients", "pi"])).toThrow(/Invalid install argument/);
    expect(() => parseInstallArgs(["--clients"])).toThrow(/Invalid install argument/);
    expect(() => parseInstallArgs(["--dry-run", "--dry-run"])).toThrow(/duplicate/);
    expect(() => parseInstallArgs(["--local"])).toThrow(/Invalid install argument/);
  });
});

describe("installCommand", () => {
  test("runs every client command from a neutral directory so a registration in the current project cannot shadow the user one", async () => {
    const h = harness({ responses: { "claude get": [CLAUDE_ABSENT, claudeGet("User config", NODE, ENTRY)], "codex get": [CODEX_ABSENT, codexGet(NODE, [ENTRY])] } });
    expect(await installCommand(h.options)).toBe(0);
    expect(h.runCommand.mock.calls).toHaveLength(6);
    for (const [, , options] of h.runCommand.mock.calls) expect(options.cwd).toBe(tmpdir());
  });

  test("registers every client found on PATH at user scope, with no --env and no secrets", async () => {
    const h = harness({ responses: { "claude get": [CLAUDE_ABSENT, claudeGet("User config", NODE, ENTRY)], "codex get": [CODEX_ABSENT, codexGet(NODE, [ENTRY])] } });
    expect(await installCommand(h.options)).toBe(0);
    expect(h.promptConfirm).toHaveBeenCalledTimes(1);
    const adds = h.calls.filter((call) => call[2] === "add");
    expect(adds).toEqual([
      ["/bin/claude", "mcp", "add", "--scope", "user", "ticket-analyzer", "--", NODE, ENTRY],
      ["/bin/codex", "mcp", "add", "ticket-analyzer", "--", NODE, ENTRY],
    ]);
    expect(JSON.stringify(h.calls)).not.toMatch(/--env|TICKET_ANALYZER_ENV_FILE/);
    expect(h.text()).toMatch(/Pi/);
    expect(h.text()).toMatch(/pi install/);
  });

  test("reports and skips a client that is not on PATH", async () => {
    const h = harness({ present: ["codex"], responses: { "codex get": [CODEX_ABSENT, codexGet(NODE, [ENTRY])] } });
    expect(await installCommand(h.options)).toBe(0);
    expect(h.text()).toMatch(/claude: not found on PATH; skipped/);
    expect(h.calls.every((call) => call[0] === "/bin/codex")).toBe(true);
  });

  test("exits 1 and names the alternatives when no client is found and nothing is registered", async () => {
    const h = harness({ present: [] });
    expect(await installCommand(h.options)).toBe(1);
    expect(h.text()).toMatch(/No supported client .* found on PATH/);
    expect(h.text()).toMatch(/Claude plugin/);
    expect((await installCommand(harness({ present: [], dryRun: true }).options))).toBe(1);
    expect(h.runCommand).not.toHaveBeenCalled();
  });

  test("an explicitly requested client that is missing fails the run", async () => {
    const h = harness({ present: [], clients: ["claude"] });
    expect(await installCommand(h.options)).toBe(1);
    expect(h.runCommand).not.toHaveBeenCalled();
  });

  test("an empty Args line does not capture the following lines of the Claude output", async () => {
    const output = `ticket-analyzer:\n  Scope: User config\n  Type: stdio\n  Command: ${NODE}\n  Args:\n  ${ENTRY}\n  Environment:\n`;
    const h = harness({ present: ["claude"], responses: { "claude get": [output] } });
    expect(await installCommand(h.options)).toBe(1);
    expect(h.text()).toMatch(/different/);
    expect(h.calls.some((call) => call[2] === "add")).toBe(false);
  });

  test("reports an identical registration and changes nothing", async () => {
    const h = harness({ responses: { "claude get": [claudeGet("User config", NODE, ENTRY)], "codex get": [codexGet(NODE, [ENTRY])] } });
    expect(await installCommand(h.options)).toBe(0);
    expect(h.text()).toMatch(/claude: already registered/);
    expect(h.text()).toMatch(/codex: already registered/);
    expect(h.calls.some((call) => call[2] === "add")).toBe(false);
    expect(h.promptConfirm).not.toHaveBeenCalled();
  });

  test.each([
    ["claude", claudeGet("User config", NODE, "/old/dist/index.js"), "claude mcp remove ticket-analyzer -s user"],
    ["claude", claudeGet("Project config", NODE, ENTRY), "claude mcp remove ticket-analyzer -s project"],
    ["codex", codexGet(NODE, ["/old/dist/index.js"]), "codex mcp remove ticket-analyzer"],
    ["codex", codexGet("ticket-analyzer-mcp", []), "codex mcp remove ticket-analyzer"],
  ])("refuses a different %s registration, prints the removal command and never replaces it", async (client, existing, removal) => {
    const h = harness({ present: [client], responses: { [`${client} get`]: [existing] } });
    expect(await installCommand(h.options)).toBe(1);
    expect(h.text()).toContain(removal);
    expect(h.calls.some((call) => call[2] === "add")).toBe(false);
    expect(h.calls.some((call) => call.includes("remove"))).toBe(false);
  });

  test("an unreadable probe is an error, not an absent registration", async () => {
    const h = harness({ present: ["codex"], responses: { "codex get": [new Error("config.toml is corrupt")] } });
    expect(await installCommand(h.options)).toBe(1);
    expect(h.calls.some((call) => call[2] === "add")).toBe(false);
  });

  test("one other client's refusal does not block a clean one", async () => {
    const h = harness({ responses: { "claude get": [claudeGet("User config", NODE, "/old.js")], "codex get": [CODEX_ABSENT, codexGet(NODE, [ENTRY])] } });
    expect(await installCommand(h.options)).toBe(1);
    expect(h.calls.filter((call) => call[2] === "add")).toHaveLength(1);
  });

  test("a failed add is reported and fails the run", async () => {
    const h = harness({ present: ["claude"], responses: { "claude get": [CLAUDE_ABSENT], "claude add": [new Error("boom")] } });
    expect(await installCommand(h.options)).toBe(1);
    expect(h.text()).toMatch(/claude: failed/);
  });

  test("a declined confirmation mutates nothing", async () => {
    const h = harness({ confirm: false, responses: { "claude get": [CLAUDE_ABSENT], "codex get": [CODEX_ABSENT] } });
    expect(await installCommand(h.options)).toBe(1);
    expect(h.calls.some((call) => call[2] === "add")).toBe(false);
  });

  test("--dry-run prints the plan without probes, prompts or child processes", async () => {
    const h = harness({ dryRun: true });
    expect(await installCommand(h.options)).toBe(0);
    expect(h.runCommand).not.toHaveBeenCalled();
    expect(h.promptConfirm).not.toHaveBeenCalled();
    expect(h.text()).toContain(`/bin/claude mcp add --scope user ticket-analyzer -- ${NODE} ${ENTRY}`);
    expect(h.text()).toContain(`/bin/codex mcp add ticket-analyzer -- ${NODE} ${ENTRY}`);
  });

  test("refuses to mutate from a non-TTY unless the caller supplies the confirmation", async () => {
    const h = harness({ tty: false });
    expect(await installCommand(h.options)).toBe(1);
    expect(h.runCommand).not.toHaveBeenCalled();
    const dry = harness({ tty: false, dryRun: true });
    expect(await installCommand(dry.options)).toBe(0);
  });

  test("fails before touching any client when the server entry is not built", async () => {
    const h = harness({ entry: "/nonexistent/dist/index.js" });
    expect(await installCommand(h.options)).toBe(1);
    expect(h.text()).toMatch(/npm run build/);
    expect(h.runCommand).not.toHaveBeenCalled();
  });

  test("quotes paths with spaces in the printed plan only", async () => {
    const h = harness({ dryRun: true, present: ["claude"], node: "/opt/my node/bin/node" });
    await installCommand(h.options);
    expect(h.text()).toContain("'/opt/my node/bin/node'");
  });
});
