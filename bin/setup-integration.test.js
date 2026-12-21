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
    selections: { providers: ["trello"] },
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
  await writeFile(file(".env"), "EXISTING=1\n");
  await writeFile(file(".gitignore"), "/.env\n");
  let confirmations = 0;
  const code = await run({
    confirm: async () => {
      // The edit lands after the first confirmation, before the write: the plan is stale.
      if (externalEdit && confirmations === 0) await writeFile(file(".env"), "EXISTING=1\nUNRELATED=added\n");
      return ++confirmations === 1;
    },
  });
  expect(confirmations).toBe(externalEdit ? 2 : 1);
  expect(code).toBe(externalEdit ? 1 : 0);
  const env = await readFile(file(".env"), "utf8");
  expect(env).toContain("EXISTING=1");
  if (externalEdit) {
    expect(env).toContain("UNRELATED=added");
    expect(env).not.toContain("private-marker");
  } else expect(env).toContain("private-marker");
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

test("rejects a dry-run without a provider selection before any prompts or writes", async () => {
  let calls = 0;
  const unexpected = async () => { calls++; };
  const result = await run({
    dryRun: true,
    selections: undefined,
    promptAdapter: { providers: unexpected, password: unexpected },
    confirm: unexpected,
    executeOperation: unexpected,
  });
  expect(calls).toBe(0);
  expect(result).toBe(1);
  expect(git("status", "--porcelain")).toBe("");
});

test("never creates client registration files or a sidecar", async () => {
  expect(await run()).toBe(0);
  expect(git("status", "--porcelain", "--ignored")).not.toMatch(/\.mcp\.json|\.ticket-analyzer|\.codex|\.pi/);
  await expect(stat(file(".ticket-analyzer"))).rejects.toMatchObject({ code: "ENOENT" });
});
