import { describe, expect, jest, test } from "@jest/globals";
import path from "node:path";
import {
  PROVIDER_ENV_VARS,
  editProviderEnv,
  prepareAtomicWrite,
  resolveManagedEnvPath,
  validateProjectPath,
} from "./setup-files.js";
import {
  buildPlan,
  computePlanId,
  executePlan,
  renderPlan,
  resolveProjectRoot,
  setupCommand,
} from "./setup-manager.js";

const ENOENT = () => Object.assign(new Error("missing"), { code: "ENOENT" });
function memoryFs(entries, canonical = "/workspace/repo") {
  return {
    async realpath(value) { return value === "/workspace/link" ? canonical : value; },
    async lstat(value) {
      const item = entries[value];
      if (!item) throw ENOENT();
      return { isDirectory: () => item === "dir", isFile: () => item === "file", isSymbolicLink: () => item === "link" };
    },
  };
}

describe("setup manager guardrails", () => {
  test("resolves nearest git/worktree root, then package root, and rejects incidental cwd", async () => {
    const fs = memoryFs({ "/workspace/repo": "dir", "/workspace/repo/.git": "file", "/workspace/repo/app": "dir" });
    await expect(resolveProjectRoot("/workspace/repo/app", fs)).resolves.toEqual({ root: "/workspace/repo", canonicalRoot: "/workspace/repo" });
    const packageFs = memoryFs({ "/workspace/pkg": "dir", "/workspace/pkg/app": "dir", "/workspace/pkg/package.json": "file" });
    await expect(resolveProjectRoot("/workspace/pkg/app", packageFs)).resolves.toEqual({ root: "/workspace/pkg", canonicalRoot: "/workspace/pkg" });
    await expect(resolveProjectRoot("/tmp", memoryFs({ "/tmp": "dir" }))).rejects.toThrow(/Cannot resolve a project root/);
  });

  test("uses canonical project .env and never reads inherited provider values", () => {
    expect(resolveManagedEnvPath("/workspace/repo", { TICKET_ANALYZER_ENV_FILE: "/tmp/secret.env" })).toBe(path.join("/workspace/repo", ".env"));
    expect(PROVIDER_ENV_VARS).toEqual({ trello: ["TRELLO_API_KEY", "TRELLO_TOKEN"], jira: ["JIRA_HOST", "JIRA_EMAIL", "JIRA_API_TOKEN"], azure: ["AZURE_DEVOPS_ORG", "AZURE_DEVOPS_PROJECT", "AZURE_DEVOPS_PAT"] });
    const result = editProviderEnv("KEEP=yes\n", { provider: "jira", updates: { JIRA_HOST: "jira.example" } });
    expect(result).toMatchObject({ safe: true, changed: true });
    expect(JSON.stringify(result)).not.toContain("process.env");
  });

  test("rejects symlinked files, roots, and parents outside the root", async () => {
    const fs = memoryFs({ "/repo": "dir", "/repo/.env": "link", "/repo/link": "link", "/repo/sub": "dir" });
    await expect(validateProjectPath("/repo", "/repo/.env", fs)).rejects.toThrow(/symlink/i);
    await expect(validateProjectPath("/repo", "/repo/.env", memoryFs({ "/repo": "link" }))).rejects.toThrow(/symlink/i);
    await expect(validateProjectPath("/repo", "/repo/link/file", fs)).rejects.toThrow(/symlink/i);
    await expect(validateProjectPath("/repo", "/else/.env", fs)).rejects.toThrow(/outside/i);
  });

  test("edits and removes only selected provider assignments while preserving bytes and style", async () => {
    const before = "# keep\r\nexport JIRA_HOST = old\r\nTRELLO_TOKEN=untouched\r\nJIRA_EMAIL=person@example.com\r\n";
    const result = editProviderEnv(before, { provider: "jira", updates: { JIRA_HOST: "new.example" }, remove: ["JIRA_EMAIL"] });
    const prepared = await prepareAtomicWrite({ root: "/repo", target: "/repo/.env", before, editResult: result, filesystem: memoryFs({ "/repo": "dir" }) });
    expect(prepared.content).toBe("# keep\r\nexport JIRA_HOST = \"new.example\"\r\nTRELLO_TOKEN=untouched\r\n");
    expect(Object.keys(prepared)).not.toContain("content");
    expect(result.redactedDiff).toContain("- export JIRA_HOST = [redacted]");
    expect(result.redactedDiff).toContain("+ export JIRA_HOST = [redacted]");
    expect(result.redactedDiff).toContain("- JIRA_EMAIL=[redacted]");
    expect(result.redactedDiff).not.toContain("person@example.com");
    expect(result.warning).toMatch(/inherited process environment variable overrides \.env/i);
    expect(result.affectedLines).toEqual([
      { key: "JIRA_HOST", action: "edit", before: "export JIRA_HOST = [redacted]", after: "export JIRA_HOST = [redacted]" },
      { key: "JIRA_EMAIL", action: "remove", before: "JIRA_EMAIL=[redacted]", after: null },
    ]);
    expect(JSON.stringify(result.affectedLines)).not.toContain("person@example.com");
  });

  test("preserves unambiguous inline comments and no-final-newline style", async () => {
    const inline = editProviderEnv("JIRA_HOST=old # keep this", { provider: "jira", updates: { JIRA_HOST: "new" } });
    const appended = editProviderEnv("KEEP=yes", { provider: "trello", updates: { TRELLO_TOKEN: "x" } });
    await expect(prepareAtomicWrite({ root: "/repo", target: "/repo/.env", before: "JIRA_HOST=old # keep this", editResult: inline, filesystem: memoryFs({ "/repo": "dir" }) })).resolves.toHaveProperty("content", 'JIRA_HOST="new" # keep this');
    await expect(prepareAtomicWrite({ root: "/repo", target: "/repo/.env", before: "KEEP=yes", editResult: appended, filesystem: memoryFs({ "/repo": "dir" }) })).resolves.toHaveProperty("content", 'KEEP=yes\nTRELLO_TOKEN="x"');
  });

  test("never exposes raw credential text in the public edit result", () => {
     const secret = "jira-secret-value";
     const result = editProviderEnv("JIRA_API_TOKEN=old-secret\n", { provider: "jira", updates: { JIRA_API_TOKEN: secret } });
     expect(Object.getOwnPropertyNames(result)).not.toContain("after");
     expect(Object.keys(result)).not.toContain("after");
     expect(JSON.stringify(result)).not.toContain(secret);
     expect(JSON.stringify(result)).not.toContain("old-secret");
     expect(result.affectedLines).toEqual([
       { key: "JIRA_API_TOKEN", action: "edit", before: "JIRA_API_TOKEN=[redacted]", after: "JIRA_API_TOKEN=[redacted]" },
     ]);
   });

   test("redacts public add and remove results as well as edits", () => {
    const added = editProviderEnv("KEEP=yes\n", { provider: "trello", updates: { TRELLO_TOKEN: "add-secret" } });
    const removed = editProviderEnv("TRELLO_TOKEN=remove-secret\n", { provider: "trello", remove: ["TRELLO_TOKEN"] });
    for (const result of [added, removed]) {
      expect(Object.getOwnPropertyNames(result)).not.toContain("after");
      expect(JSON.stringify(result)).not.toMatch(/(?:add-secret|remove-secret)/);
    }
    expect(added.affectedLines).toEqual([{ key: "TRELLO_TOKEN", action: "add", before: null, after: "TRELLO_TOKEN=[redacted]" }]);
    expect(removed.affectedLines).toEqual([{ key: "TRELLO_TOKEN", action: "remove", before: "TRELLO_TOKEN=[redacted]", after: null }]);
  });

   test("safe-exits on duplicate, multiline selected values, and odd continuation parity", async () => {
    expect(editProviderEnv("JIRA_HOST=a\nJIRA_HOST=b\n", { provider: "jira", updates: { JIRA_HOST: "c" } })).toMatchObject({ safe: false });
    expect(editProviderEnv("JIRA_HOST=\"unterminated\n", { provider: "jira", updates: { JIRA_HOST: "c" } })).toMatchObject({ safe: false });
    for (const count of [1, 3, 5]) {
      expect(editProviderEnv(`JIRA_HOST=value${"\\".repeat(count)}\n`, { provider: "jira", updates: { JIRA_HOST: "replacement" } })).toMatchObject({ safe: false });
    }
    for (const count of [2, 4]) {
      expect(editProviderEnv(`JIRA_HOST=value${"\\".repeat(count)}\n`, { provider: "jira", updates: { JIRA_HOST: "replacement" } })).toMatchObject({ safe: true });
    }
    const appended = editProviderEnv("", { provider: "trello", updates: { TRELLO_TOKEN: "x" } });
    await expect(prepareAtomicWrite({ root: "/repo", target: "/repo/.env", before: "", editResult: appended, filesystem: memoryFs({ "/repo": "dir" }) })).resolves.toHaveProperty("content", 'TRELLO_TOKEN="x"');
  });

  test("prepares atomic writes only under a validated directory root and beside the target", async () => {
    const fs = memoryFs({ "/repo": "dir" });
    const editResult = editProviderEnv("", { provider: "trello", updates: { TRELLO_TOKEN: "x" } });
    await expect(prepareAtomicWrite({ root: "/repo", target: "/repo/.env", before: "", editResult, mode: 0o644, existing: false, filesystem: fs })).resolves.toMatchObject({ mode: 0o600, tempPath: "/repo/.env.tmp-setup-manager" });
    await expect(prepareAtomicWrite({ root: "/repo", target: "/repo/.env", before: "", editResult, mode: 0o644, existing: true, filesystem: fs })).resolves.toMatchObject({ mode: 0o644 });
    await expect(prepareAtomicWrite({ root: "/repo", target: "/repo/.env", tempPath: "/tmp/.env.tmp", before: "", editResult, filesystem: fs })).rejects.toThrow(/outside project root/i);
    await expect(prepareAtomicWrite({ root: "/repo", target: "/repo/.env", tempPath: "relative.tmp", before: "", editResult, filesystem: fs })).rejects.toThrow(/absolute/i);
    await expect(prepareAtomicWrite({ root: "/repo", target: "/repo/.env", tempPath: "/repo/sub/.env.tmp", before: "", editResult, filesystem: fs })).rejects.toThrow(/same directory/i);
    await expect(prepareAtomicWrite({ root: "/repo", target: "/repo/.env", tempPath: "/repo/.env", before: "", editResult, filesystem: fs })).rejects.toThrow(/differ/i);
    await expect(prepareAtomicWrite({ root: "/repo", target: "/repo/.env", tempPath: "/repo/.env.tmp", before: "", editResult, filesystem: memoryFs({ "/repo": "link" }) })).rejects.toThrow(/symlink/i);
    await expect(prepareAtomicWrite({ root: "/repo", target: "/repo/.env", tempPath: "/repo/.env.tmp", before: "", editResult, filesystem: memoryFs({ "/repo": "file" }) })).rejects.toThrow(/not a directory/i);
    await expect(prepareAtomicWrite({ root: "/repo", target: "/repo/.env", tempPath: "/repo/.env.tmp", before: "", editResult, filesystem: memoryFs({ "/repo": "dir", "/repo/.env.tmp": "link" }) })).rejects.toThrow(/symlink/i);
  });

  test("requires a real directory root for file-path validation", async () => {
    await expect(validateProjectPath("/repo", "/repo/.env", memoryFs({ "/repo": "file" }))).rejects.toThrow(/not a directory/i);
  });

  describe("immutable setup plans", () => {
    const baseInput = {
      root: "/repo",
      selections: { providers: ["jira"] },
      providerOperations: [{ provider: "jira", action: "edit", redactedDiff: "- JIRA_HOST=[redacted]\\n+ JIRA_HOST=[redacted]", affectedLines: [{ key: "JIRA_HOST", action: "edit", before: "JIRA_HOST=[redacted]", after: "JIRA_HOST=[redacted]" }] }],
      files: {
        env: { path: "/repo/.env", diff: "- JIRA_HOST=[redacted]\\n+ JIRA_HOST=[redacted]" },
        ignore: { path: "/repo/.gitignore", change: "Protect .env and its temporary file." },
      },
      snapshots: { env: "env-before", ignore: "ignore-before" },
      secretInputs: ["super-secret"],
    };

    test("renders a complete frozen redacted plan with identity and state entries", () => {
      const plan = buildPlan(baseInput);
      const text = renderPlan(plan);
      expect(plan.planId).toMatch(/^[a-f0-9]{64}$/);
      expect(Object.isFrozen(plan)).toBe(true);
      expect(Object.isFrozen(plan.selections)).toBe(true);
      expect(text).toContain("/repo/.env");
      expect(text).toContain("/repo/.gitignore");
      expect(text).toContain(plan.planId);
      expect(text).not.toMatch(/client/i);
      expect(text).not.toContain("super-secret");
      expect(JSON.stringify(plan)).not.toContain("super-secret");
    });

    test("changes plan identity for every mutable input", () => {
      const plan = buildPlan(baseInput);
      const variations = [
        { selections: { ...baseInput.selections, providers: ["trello"] } },
        { snapshots: { ...baseInput.snapshots, env: "changed" } },
        { snapshots: { ...baseInput.snapshots, ignore: "changed" } },
      ];
      for (const change of variations) {
        expect(buildPlan({ ...baseInput, ...change }).planId).not.toBe(plan.planId);
      }
      expect(computePlanId(plan, ["another-secret"])).not.toBe(plan.planId);
    });

    test("replans a changed snapshot before invoking any operation", async () => {
      const execute = jest.fn();
      const initial = buildPlan({ ...baseInput, operations: [{ id: "providers", execute }] });
      const replanned = buildPlan({ ...baseInput, snapshots: { ...baseInput.snapshots, env: "changed" }, operations: [{ id: "providers", execute }] });
      const confirm = jest.fn().mockResolvedValue(true);
      const render = jest.fn();
      const replan = jest.fn().mockResolvedValue(replanned);
      const result = await executePlan(initial, {
        confirm,
        replan,
        renderPlan: render,
        current: async () => ({ ...baseInput.snapshots, env: "changed" }),
      });
      expect(result.status).toBe("completed");
      expect(replan).toHaveBeenCalledWith(initial, expect.objectContaining({ reason: expect.stringMatching(/changed|stale/i) }));
      expect(render).toHaveBeenCalledWith(replanned);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(execute).toHaveBeenCalledTimes(1);
    });

    test("replans and reconfirms when an input changes before an operation", async () => {
      const confirm = jest.fn().mockResolvedValue(true);
      const execute = jest.fn();
      const initial = buildPlan({ ...baseInput, operations: [{ id: "providers", execute }] });
      const replanned = buildPlan({ ...baseInput, snapshots: { ...baseInput.snapshots, ignore: "changed" }, operations: [{ id: "providers", execute }] });
      const render = jest.fn();
      let reads = 0;
      const result = await executePlan(initial, {
        confirm,
        replan: async () => replanned,
        renderPlan: render,
        current: async () => (++reads === 1 ? baseInput.snapshots : { ...baseInput.snapshots, ignore: "changed" }),
      });
      expect(result.status).toBe("completed");
      expect(render).toHaveBeenCalledWith(replanned);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(execute).toHaveBeenCalledTimes(1);
    });

    test("re-renders and reconfirms a replanned snapshot before executing", async () => {
      const execute = jest.fn();
      const confirm = jest.fn().mockResolvedValue(true);
      const initial = buildPlan({ ...baseInput, operations: [{ id: "providers", execute }] });
      const replanned = buildPlan({ ...baseInput, snapshots: { ...baseInput.snapshots, ignore: "replanned" }, operations: [{ id: "providers", execute }] });
      const currentSnapshots = [baseInput.snapshots, { ...baseInput.snapshots, ignore: "changed" }, { ...baseInput.snapshots, ignore: "replanned" }];
      const render = jest.fn();
      const replan = jest.fn().mockResolvedValue(replanned);
      const result = await executePlan(initial, {
        confirm,
        replan,
        renderPlan: render,
        current: async () => currentSnapshots.shift(),
      });
      expect(result.status).toBe("completed");
      expect(replan).toHaveBeenCalledWith(initial, expect.objectContaining({ reason: expect.stringMatching(/changed|stale/i) }));
      expect(render).toHaveBeenCalledWith(replanned);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(confirm.mock.calls[1][0]).toBe(replanned);
      expect(execute).toHaveBeenCalledTimes(1);
    });
  });

  describe("credentials-only execution", () => {
    const root = "/repo";
    const baseFs = () => memoryFs({ [root]: "dir", [path.join(root, ".git")]: "file" });
    const run = (options) => {
      const output = [];
      return setupCommand({
        cwd: root,
        filesystem: baseFs(),
        stdin: { isTTY: false },
        stdout: { isTTY: false, write: (text) => output.push(text) },
        environment: { PATH: "/safe" },
        confirm: async () => true,
        ...options,
      }).then((code) => ({ code, text: output.join("\n") }));
    };

    test("writes the edited env bytes through the atomic writer and skips the stage without provider work", async () => {
      const writeEnvFile = jest.fn();
      await run({ selections: { providers: ["trello"] }, providerValues: { trello: { TRELLO_API_KEY: "key", TRELLO_TOKEN: "fake-token" } }, writeEnvFile });
      const preparation = writeEnvFile.mock.calls[0][0];
      expect(preparation).toMatchObject({ operation: "atomic-write", target: resolveManagedEnvPath(root), mode: 0o600 });
      expect(preparation.content).toContain('TRELLO_API_KEY="key"');
      expect(Object.keys(preparation)).not.toContain("content");
      const untouched = jest.fn();
      await run({ selections: { providers: [] }, writeEnvFile: untouched });
      expect(untouched).not.toHaveBeenCalled();
    });

    test("points at install after a successful apply and never mentions clients in the plan", async () => {
      const { code, text } = await run({
        selections: { providers: ["trello"] },
        providerValues: { trello: { TRELLO_API_KEY: "key", TRELLO_TOKEN: "token" } },
        writeEnvFile: async () => {},
      });
      expect(code).toBe(0);
      expect(text).toMatch(/Selected providers: trello/);
      expect(text).toMatch(/ticket-analyzer-mcp install/);
      expect(text).not.toMatch(/Selected clients|Client |\.mcp\.json|setup-state/);
    });

    test("--dry-run needs only the provider selection and never prompts or writes", async () => {
      const writeEnvFile = jest.fn();
      const providers = jest.fn();
      const { code, text } = await run({ dryRun: true, selections: { providers: ["trello"] }, promptAdapter: { providers, password: jest.fn() }, writeEnvFile });
      expect(code).toBe(0);
      expect(text).toMatch(/Dry-run/);
      expect(writeEnvFile).not.toHaveBeenCalled();
      expect(providers).not.toHaveBeenCalled();
      expect((await run({ dryRun: true })).code).toBe(1);
    });

    test("keeps provider secrets out of the failure report", async () => {
      const { text } = await run({
        selections: { providers: ["trello"] },
        providerValues: { trello: { TRELLO_API_KEY: "key", TRELLO_TOKEN: "super-secret-token" } },
        writeEnvFile: async () => { throw new Error("denied writing super-secret-token"); },
      });
      expect(text).not.toContain("super-secret-token");
      expect(text).toMatch(/\[redacted\]/);
    });

    test("redacting an already redacted plan changes nothing (no doubled bracket)", async () => {
      const { text } = await run({
        dryRun: true,
        selections: { providers: ["azure"] },
        providerValues: { azure: { AZURE_DEVOPS_ORG: "org", AZURE_DEVOPS_PROJECT: "proj", AZURE_DEVOPS_PAT: "synthetic-pat-value" } },
      });
      expect(text).toContain("AZURE_DEVOPS_PAT=[redacted]");
      expect(text).not.toContain("[redacted]]");
      expect(text).not.toContain("synthetic-pat-value");
    });
  });

  describe("interaction safety", () => {
    test.each([
      ["stdin", { stdin: { isTTY: false }, stdout: { isTTY: true } }],
      ["stdout", { stdin: { isTTY: true }, stdout: { isTTY: false } }],
    ])("refuses interactive setup when %s is not a TTY", async (_stream, streams) => {
      const providers = jest.fn();
      const output = [];
      const result = await setupCommand({
        ...streams,
        stdout: { ...streams.stdout, write: (text) => output.push(text) },
        promptAdapter: { providers },
      });
      expect(result).toBe(1);
      expect(providers).not.toHaveBeenCalled();
      expect(output.join(" ")).toMatch(/interactive.*non-TTY|non-TTY.*interactive/i);
    });

    test("redacts operation arguments and execution errors", async () => {
      const secret = "operation-secret-value";
      const operationError = Object.assign(new Error(`operation failed with ${secret}`), {
        stdout: `stdout contains ${secret}`,
        stderr: `stderr contains ${secret}`,
      });
      const execute = jest.fn().mockRejectedValue(operationError);
      const plan = buildPlan({
        root: "/repo",
        snapshots: { env: "env-before" },
        secretInputs: [secret],
        operations: [{ id: "providers", argv: [secret], output: `raw output ${secret}`, execute }],
      });
      expect(renderPlan(plan)).not.toContain(secret);
      expect(JSON.stringify(plan)).not.toContain(secret);
      const result = await executePlan(plan, { confirm: async () => true, current: async () => ({ env: "env-before" }) });
      expect(result.failed.reason).not.toContain(secret);
      expect(result.failed.reason).toContain("stdout contains [redacted]");
      expect(result.failed.reason).toContain("stderr contains [redacted]");
    });

    test("keeps provider values redacted across a fresh plan", async () => {
      const secret = "provider-secret-value";
      const execute = jest.fn().mockRejectedValue(new Error(`client failed with ${secret}`));
      const initial = buildPlan({ root: "/repo", snapshots: { env: "before" }, secretInputs: [secret], operations: [{ id: "providers", execute }] });
      const fresh = buildPlan({ root: "/repo", snapshots: { env: "fresh" }, operations: [{ id: "providers", execute }] });
      const snapshots = [{ env: "before" }, { env: "changed" }, { env: "fresh" }];
      const result = await executePlan(initial, {
        confirm: async () => true,
        replan: async () => fresh,
        current: async () => snapshots.shift(),
      });
      expect(result.failed.reason).not.toContain(secret);
      expect(result.failed.reason).toContain("[redacted]");
    });

    test("re-renders and reconfirms a fresh setup plan after drift", async () => {
      const execute = jest.fn();
      const initial = buildPlan({ root: "/repo", snapshots: { env: "before" }, operations: [{ id: "providers", execute }] });
      const fresh = buildPlan({ root: "/repo", snapshots: { env: "fresh" }, operations: [{ id: "providers", execute }] });
      const output = [];
      const confirm = jest.fn().mockResolvedValue(true);
      const replan = jest.fn().mockResolvedValue(fresh);
      const snapshots = [{ env: "before" }, { env: "changed" }, { env: "fresh" }];
      const result = await setupCommand({
        plan: initial,
        stdin: { isTTY: true },
        stdout: { isTTY: true, write: (text) => output.push(text) },
        promptAdapter: { confirm },
        current: async () => snapshots.shift(),
        replan,
      });
      expect(result).toBe(0);
      expect(replan).toHaveBeenCalledWith(initial, expect.objectContaining({ reason: expect.stringMatching(/changed|stale/i) }));
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(confirm.mock.calls[1][0].message).toContain(fresh.planId);
      expect(output.join(" ")).toContain(fresh.planId);
      expect(execute).toHaveBeenCalledTimes(1);
    });
  });
});
