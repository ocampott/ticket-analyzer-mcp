import { afterEach, beforeEach, expect, test } from "@jest/globals";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setupCommand } from "./setup-manager.js";

let root;
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const file = (name) => path.join(root, name);
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "setup-test-")));
  git("init", "-q");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function run(options = {}) {
  const output = [];
  const code = await setupCommand({
    cwd: root,
    stdout: { write: (text) => output.push(text) },
    stdin: { isTTY: false },
    selections: { providers: ["trello"], clients: [] },
    providerValues: { trello: { TRELLO_API_KEY: "synthetic-key", TRELLO_TOKEN: "private-marker" } },
    confirm: async () => true,
    ...options,
  });
  expect(output.join("")).not.toContain("private-marker");
  return code;
}

test.each(["absent", "empty"])("protects %s env and ignore files before storing credentials", async (kind) => {
  if (kind === "empty") {
    await writeFile(file(".env"), "");
    await writeFile(file(".gitignore"), "");
  }
  expect(await run()).toBe(0);
  expect(git("check-ignore", ".env")).toBe(".env\n");
  expect((await stat(file(".env"))).mode & 0o777).toBe(0o600);
  expect(await readFile(file(".env"), "utf8")).toContain("private-marker");
});

test("rejects a tracked env even with an ignore rule", async () => {
  await writeFile(file(".env"), "EXISTING=1\n");
  git("add", ".env");
  await writeFile(file(".gitignore"), "/.env\n");
  expect(await run()).toBe(1);
  expect(await readFile(file(".env"), "utf8")).toBe("EXISTING=1\n");
});

test("preserves previously registered clients and creates the sidecar ignore file", async () => {
  const records = {
    claude: { registrationId: "ticket-analyzer", scope: "project", command: "ticket-analyzer-mcp", envFile: file(".env") },
    codex: { configPath: ".codex/config.toml", table: "mcp_servers.ticket-analyzer", command: "ticket-analyzer-mcp", envFile: file(".env") },
  };
  for (const client of Object.keys(records)) {
    const adapter = {
      discover: async () => ({ client, classification: "absent" }),
      buildOperation: () => ({ client, kind: "add" }),
      execute: async (_, deps) => deps.writeOwnership(records[client]),
    };
    expect(await run({ selections: { providers: [], clients: [client] }, adapters: { [client]: adapter } })).toBe(0);
  }
  expect(JSON.parse(await readFile(file(".ticket-analyzer/setup-state.json"), "utf8")).clients).toEqual(records);
});

test("does not delete a competing temporary file and ignores it too", async () => {
  const temp = ".env.tmp-setup-manager";
  await writeFile(file(temp), "concurrent");
  expect(await run()).toBe(1);
  expect(await readFile(file(temp), "utf8")).toBe("concurrent");
  expect(git("check-ignore", temp)).toBe(temp + "\n");
});

test("refuses to store credentials when Git negates the ignore rule", async () => {
  await writeFile(file(".gitignore"), "/.env\n!/.env\n");
  expect(await run()).toBe(1);
  await expect(stat(file(".env"))).rejects.toMatchObject({ code: "ENOENT" });
});

test.each([false, true])("advances only the planned file changes (external edit: %s)", async (externalEdit) => {
  let confirmations = 0;
  let executions = 0;
  let changed = false;
  const adapter = {
    discover: async () => {
      if (externalEdit && confirmations === 1 && !changed) {
        const env = await readFile(file(".env"), "utf8").catch(() => null);
        if (env !== null) {
          changed = true;
          await writeFile(file(".env"), env + "\nUNRELATED=added\n");
        }
      }
      return { client: "claude", classification: "absent" };
    },
    buildOperation: () => ({ client: "claude", kind: "add" }),
    execute: async () => { executions++; },
  };
  const code = await run({
    selections: { providers: ["trello"], clients: ["claude"] },
    adapters: { claude: adapter },
    confirm: async () => ++confirmations === 1,
  });
  expect(confirmations).toBe(externalEdit ? 2 : 1);
  expect(code).toBe(externalEdit ? 1 : 0);
  expect(executions).toBe(externalEdit ? 0 : 1);
  if (externalEdit) expect(await readFile(file(".env"), "utf8")).toContain("UNRELATED=added");
  else expect(git("check-ignore", ".ticket-analyzer/setup-state.json")).toContain("setup-state.json");
});

test("rejects incomplete provider data before confirmation, but accepts saved values", async () => {
  let confirmed = false;
  const partial = { providerValues: { trello: { TRELLO_API_KEY: "private-marker" } } };
  expect(await run({ ...partial, confirm: async () => { confirmed = true; return true; } })).toBe(1);
  expect(confirmed).toBe(false);
  await expect(stat(file(".env"))).rejects.toMatchObject({ code: "ENOENT" });
  await writeFile(file(".env"), "TRELLO_TOKEN=saved\n");
  expect(await run(partial)).toBe(0);
  expect(await readFile(file(".env"), "utf8")).toContain("TRELLO_TOKEN=saved");
});

test.each(["tracked", "duplicate", "foreign"])("blocks %s Claude config without touching it or echoing secrets", async (kind) => {
  const content = kind === "duplicate" ? '{"mcpServers":{},"mcpServers":{}}'
    : JSON.stringify({ mcpServers: kind === "tracked" ? {} : { "ticket-analyzer": { command: "private-marker", args: [] } } });
  await writeFile(file(".mcp.json"), content);
  if (kind === "tracked") git("add", ".mcp.json");
  let calls = 0;
  expect(await run({
    selections: { providers: [], clients: ["claude"] },
    resolveExecutable: async () => "/bin/claude",
    runCommand: async () => { calls++; },
  })).toBe(1);
  expect(calls).toBe(0);
  expect(await readFile(file(".mcp.json"), "utf8")).toBe(content);
});

test("refuses a conflicting env override rather than configuring the wrong file", async () => {
  expect(await run({ env: { TICKET_ANALYZER_ENV_FILE: "different.env" } })).toBe(1);
  await expect(stat(file(".env"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("keeps existing provider comments private and rejects duplicate saved values", async () => {
  await writeFile(file(".env"), "TRELLO_TOKEN=old # private-marker\nTRELLO_API_KEY=existing\n");
  expect(await run({providerValues: {trello: {TRELLO_TOKEN: "new-token"}}})).toBe(0);
  await writeFile(file(".env"), "TRELLO_TOKEN=one\nTRELLO_TOKEN=two\nTRELLO_API_KEY=key\n");
  expect(await run({ providerValues: {} })).toBe(1);
});

test("protects an existing complete .env when the user keeps the saved values", async () => {
  await writeFile(file(".env"), "TRELLO_TOKEN=old\nTRELLO_API_KEY=existing\n");
  expect(await run({ providerValues: {} })).toBe(0);
  expect(git("check-ignore", ".env")).toBe(".env\n");
});

test("preserves unrelated Claude servers and never includes their configuration in the plan", async () => {
  const other = { command: "other", args: ["private-marker"], env: { OTHER: "private-marker" } };
  const config = file(".mcp.json");
  await writeFile(config, JSON.stringify({ mcpServers: { other } }));
  const calls = [];
  const runCommand = async (_, argv) => {
    calls.push(argv);
    const saved = JSON.parse(await readFile(config, "utf8"));
    saved.mcpServers["ticket-analyzer"] = {
      type: "stdio", command: "ticket-analyzer-mcp", args: [], env: { TICKET_ANALYZER_ENV_FILE: file(".env") },
    };
    await writeFile(config, JSON.stringify(saved));
    return { stdout: "private-marker", stderr: "private-marker" };
  };
  const options = {
    selections: { providers: ["trello"], clients: ["claude"] },
    resolveExecutable: async () => "/bin/claude", runCommand,
  };
  expect(await run(options)).toBe(0);
  expect(await run(options)).toBe(0);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toEqual(["mcp", "add", "--scope", "project", "ticket-analyzer", "--env", "TICKET_ANALYZER_ENV_FILE=" + file(".env"), "--", "ticket-analyzer-mcp"]);
  expect(JSON.parse(await readFile(config, "utf8")).mcpServers.other).toEqual(other);
});

test.each([{ clients: ["claude"] }, { providers: ["trello"] }])(
  "rejects a partial dry-run selection %j before any prompts, client discovery or writes",
  async (selections) => {
    let calls = 0;
    const unexpected = async () => { calls++; };
    const result = await run({
      dryRun: true,
      selections,
      promptAdapter: { providers: unexpected, client: unexpected, password: unexpected },
      confirm: unexpected,
      resolveExecutable: unexpected,
      runCommand: unexpected,
      executeOperation: unexpected,
    });
    expect(calls).toBe(0);
    expect(result).toBe(1);
    expect(git("status", "--porcelain")).toBe("");
  },
);
