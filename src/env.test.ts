import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  getProviderConfigStatus,
  loadTicketEnvironment,
  resolveEnvFile,
} from "./env.js";

describe("ticket analyzer environment loading", () => {
  test("resolves TICKET_ANALYZER_ENV_FILE relative to cwd and otherwise uses .env", () => {
    expect(resolveEnvFile("/project", {})).toBe(path.join("/project", ".env"));
    expect(resolveEnvFile("/project", { TICKET_ANALYZER_ENV_FILE: "config/local.env" })).toBe(
      path.join("/project", "config/local.env"),
    );
    expect(resolveEnvFile("/project", { TICKET_ANALYZER_ENV_FILE: "/tmp/ticket.env" })).toBe(
      "/tmp/ticket.env",
    );
  });

  test("walks up to the project root: nearest .git (directory or worktree file), then package.json, then cwd", async () => {
    const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "ticket-analyzer-root-")));
    const repo = path.join(base, "repo");
    await mkdir(path.join(repo, ".git"), { recursive: true });
    await mkdir(path.join(repo, "src/deep"), { recursive: true });
    expect(resolveEnvFile(path.join(repo, "src/deep"), {})).toBe(path.join(repo, ".env"));

    const worktree = path.join(base, "worktree");
    await mkdir(path.join(worktree, "app"), { recursive: true });
    await writeFile(path.join(worktree, ".git"), "gitdir: /elsewhere\n");
    expect(resolveEnvFile(path.join(worktree, "app"), {})).toBe(path.join(worktree, ".env"));

    const pkg = path.join(base, "pkg");
    await mkdir(path.join(pkg, "app"), { recursive: true });
    await writeFile(path.join(pkg, "package.json"), "{}");
    expect(resolveEnvFile(path.join(pkg, "app"), {})).toBe(path.join(pkg, ".env"));

    // .git wins over a nearer package.json, matching resolveProjectRoot in bin/setup-manager.js.
    await mkdir(path.join(repo, "packages/web"), { recursive: true });
    await writeFile(path.join(repo, "packages/web/package.json"), "{}");
    expect(resolveEnvFile(path.join(repo, "packages/web"), {})).toBe(path.join(repo, ".env"));

    const bare = path.join(base, "bare");
    await mkdir(bare);
    expect(resolveEnvFile(bare, {})).toBe(path.join(bare, ".env"));
  });

  test("an explicit TICKET_ANALYZER_ENV_FILE ignores the project root", async () => {
    const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "ticket-analyzer-root-")));
    await mkdir(path.join(base, ".git"));
    await mkdir(path.join(base, "sub"));
    expect(resolveEnvFile(path.join(base, "sub"), { TICKET_ANALYZER_ENV_FILE: "x.env" })).toBe(path.join(base, "sub", "x.env"));
  });

  test("loads file values without overwriting real environment values", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "ticket-analyzer-env-"));
    const envFile = path.join(cwd, ".env");
    await writeFile(envFile, "JIRA_HOST=file.example.com\nJIRA_API_TOKEN=file-token\nUNRELATED=file-value\n");
    const env: NodeJS.ProcessEnv = {
      JIRA_HOST: "real.example.com",
      TICKET_ANALYZER_ENV_FILE: ".env",
    };

    const result = loadTicketEnvironment({ cwd, env });

    expect(result.values.JIRA_HOST).toBe("real.example.com");
    expect(result.values.JIRA_API_TOKEN).toBe("file-token");
    expect(result.values.UNRELATED).toBe("file-value");
    expect(env.JIRA_HOST).toBe("real.example.com");
    expect(env.JIRA_API_TOKEN).toBe("file-token");
  });
});

describe("local provider configuration", () => {
  test("reports missing fields without making a network request", () => {
    expect(getProviderConfigStatus({ JIRA_HOST: "example.com" }, "jira")).toEqual({
      configured: false,
      missing: ["JIRA_EMAIL", "JIRA_API_TOKEN"],
    });
  });
});
