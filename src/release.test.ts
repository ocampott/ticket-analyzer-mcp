import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

function read(relativePath: string): string {
  return readFileSync(`${repoRoot}/${relativePath}`, "utf8");
}

function packageJson(relativePath: string): Record<string, unknown> {
  return JSON.parse(read(relativePath)) as Record<string, unknown>;
}

const ACTIVE_USER_DOCS = [
  "README.md",
  "docs/codex-install.md",
  "docs/pi-install.md",
  "integrations/codex/README.md",
  "docs/agent-workflow.md",
  "skills/setup/SKILL.md",
];

function packedFiles(): string[] {
  const output = execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: repoRoot, encoding: "utf8" });
  return (JSON.parse(output) as Array<{ files: Array<{ path: string }> }>)[0].files.map((entry) => entry.path);
}

const BUNDLES = ["dist/index.js", "dist/cli.js", "dist/pi-extension.js"];

// These guards check the build output, which CI produces before testing.
function requireBuild(): void {
  for (const file of [...BUNDLES, "dist/THIRD_PARTY_LICENSES.txt"]) {
    if (!existsSync(`${repoRoot}/${file}`)) throw new Error(`${file} is missing: run "npm run build" before the tests`);
  }
}

function rpc(messages: object[], entry = `${repoRoot}/dist/index.js`): Promise<Array<Record<string, any>>> {
  return new Promise((resolve, reject) => {
    const cwd = mkdtempSync(path.join(tmpdir(), "pm-mcp-rpc-"));
    const child = spawn("node", [entry], { cwd, env: { PATH: process.env.PATH } });
    const replies: Array<Record<string, any>> = [];
    let buffered = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("server did not answer in time")); }, 15000);
    child.stdout.on("data", (chunk) => {
      buffered += chunk;
      const lines = buffered.split("\n");
      buffered = lines.pop() as string;
      for (const line of lines) if (line.trim()) replies.push(JSON.parse(line));
      if (replies.length === messages.filter((message) => "id" in message).length) child.kill();
    });
    child.on("error", reject);
    child.on("close", () => { clearTimeout(timer); rmSync(cwd, { recursive: true, force: true }); resolve(replies); });
    for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
  });
}

describe("published package layout", () => {
  test("declares no runtime dependencies", () => {
    const manifest = packageJson("package.json");
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      expect([field, manifest[field] ?? {}]).toEqual([field, {}]);
    }
  });

  test("ships the bundles and notices, and none of the sources or build by-products", () => {
    const published = packedFiles();

    for (const file of [...BUNDLES, "dist/THIRD_PARTY_LICENSES.txt"]) expect([file, published.includes(file)]).toEqual([file, true]);
    expect(published.filter((file) => /\.(map|d\.ts)$|\.test\.|^(bin|extensions|node_modules)\//.test(file))).toEqual([]);
  });

  test("declares the MIT license and ships its text", () => {
    expect(packageJson("package.json").license).toBe("MIT");
    expect(read("LICENSE")).toMatch(/^MIT License/);
    expect(packedFiles()).toContain("LICENSE");
  });

  test("points the binary and the Pi manifest at the bundles", () => {
    const manifest = packageJson("package.json");
    expect(manifest.bin).toEqual({ "ticket-analyzer-mcp": "dist/cli.js" });
    expect(manifest.main).toBe("dist/index.js");
    expect((manifest.pi as { extensions: string[] }).extensions).toEqual(["./dist/pi-extension.js"]);
  });

  test("the bundles run from a folder with no node_modules anywhere near them", async () => {
    requireBuild();
    // Inside the checkout a package left out of a bundle still resolves from the repo's
    // node_modules, so the defect only shows where the published package really runs: alone.
    const standalone = mkdtempSync(path.join(tmpdir(), "pm-mcp-standalone-"));
    try {
      cpSync(`${repoRoot}/dist`, `${standalone}/dist`, { recursive: true });
      const help = execFileSync("node", [`${standalone}/dist/cli.js`, "--help"], { cwd: standalone, encoding: "utf8" });
      expect(help).toContain(`ticket-analyzer-mcp ${packageJson("package.json").version}`);

      // No argument starts the server, which the CLI reaches through its runtime path.
      const [reply] = await rpc(
        [{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "release-test", version: "0" } } }],
        `${standalone}/dist/cli.js`,
      );
      expect(reply.result.serverInfo.name).toBe(packageJson("package.json").name);

      const extension = pathToFileURL(`${standalone}/dist/pi-extension.js`).href;
      const loaded = execFileSync("node", ["--input-type=module", "-e", `const m = await import(${JSON.stringify(extension)}); console.log(typeof m.default);`], { cwd: standalone, encoding: "utf8" });
      expect(loaded.trim()).toBe("function");
    } finally {
      rmSync(standalone, { recursive: true, force: true });
    }
  });

  test("the CLI and the Pi extension reach the server by its runtime path, not an inlined copy", () => {
    requireBuild();
    // Matched loosely: the build compacts whitespace, so the exact spacing is not part of the contract.
    const serverByRuntimePath = /new URL\(\s*["']\.\.\/dist\/index\.js["']\s*,\s*import\.meta\.url\s*\)/;
    for (const file of ["dist/cli.js", "dist/pi-extension.js"]) {
      expect(read(file)).toMatch(serverByRuntimePath);
      expect([file, read(file).includes("StdioServerTransport")]).toEqual([file, false]);
    }
  });

  test("the built server answers initialize and lists the registered tools", async () => {
    requireBuild();
    const replies = await rpc([
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "release-test", version: "0" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ]);
    const byId = new Map(replies.map((reply) => [reply.id, reply.result]));

    expect(byId.get(1).serverInfo).toEqual({ name: packageJson("package.json").name, version: packageJson("package.json").version });
    const registered = [...read("src/index.ts").matchAll(/name: "([a-z_]+)",\n\s+description:/g)].map((match) => match[1]);
    expect(registered.length).toBeGreaterThan(0);
    expect((byId.get(2).tools as Array<{ name: string }>).map((tool) => tool.name).sort()).toEqual(registered.sort());
  });

  test("the built server ships usage instructions and marks every tool's safety annotations", async () => {
    requireBuild();
    const replies = await rpc([
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "release-test", version: "0" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ]);
    const byId = new Map(replies.map((reply) => [reply.id, reply.result]));

    expect(String(byId.get(1).instructions).trim().length).toBeGreaterThan(0);
    const tools = byId.get(2).tools as Array<{ name: string; title?: string; annotations?: Record<string, boolean> }>;
    for (const tool of tools) {
      expect([tool.name, typeof tool.title]).toEqual([tool.name, "string"]);
      const expected = /^add_.*_comment$/.test(tool.name)
        ? { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
        : { readOnlyHint: true, openWorldHint: true };
      expect([tool.name, tool.annotations]).toEqual([tool.name, expected]);
    }
  });

  test("the built CLI prints its usage with the version", () => {
    requireBuild();
    const help = execFileSync("node", ["dist/cli.js", "--help"], { cwd: repoRoot, encoding: "utf8" });
    expect(help).toContain(`ticket-analyzer-mcp ${packageJson("package.json").version}`);
  });

  test("names the bundled third-party packages in the notices", () => {
    requireBuild();
    const notices = read("dist/THIRD_PARTY_LICENSES.txt");
    for (const name of ["zod", "ajv", "@modelcontextprotocol/sdk", "@inquirer/confirm"]) {
      expect([name, new RegExp(`^${name}@\\d`, "m").test(notices)]).toEqual([name, true]);
    }
  });
});

describe("documented commands are runnable", () => {
  test("never advertises a setup dry-run without the selection it requires", () => {
    for (const doc of ACTIVE_USER_DOCS) {
      for (const [invocation] of read(doc).matchAll(/ticket-analyzer-mcp setup[^\n`]*--dry-run[^\n`]*/g)) {
        expect([doc, invocation.includes("--providers")]).toEqual([doc, true]);
      }
    }
  });

  test("never documents the client flags setup no longer accepts", () => {
    for (const doc of ACTIVE_USER_DOCS) {
      for (const [invocation] of read(doc).matchAll(/\bsetup\b[^\n`]*--(?:clients|local|configure-clients)[^\n`]*/g)) {
        expect([doc, invocation]).toEqual([doc, "no such setup invocation"]);
      }
    }
  });
});

describe("3.5.0 release metadata and guidance", () => {
  test("aligns published metadata without changing the independent workflow contract", () => {
    const packageManifest = packageJson("package.json");
    const lockfile = packageJson("package-lock.json");
    const lockRoot = (lockfile.packages as Record<string, Record<string, unknown>>)[""];

    expect(packageManifest.version).toBe("3.5.0");
    expect(lockfile.version).toBe("3.5.0");
    expect(lockRoot.version).toBe("3.5.0");
    expect(read("src/index.ts")).toContain('version: "3.5.0"');
    expect(read("bin/cli.js")).toContain('const VERSION = "3.5.0"');
    expect(read("extensions/ticket-analyzer.js")).toContain('version: "3.5.0"');
    expect(packageJson(".claude-plugin/plugin.json").version).toBe("3.5.0");
    expect((packageJson(".claude-plugin/marketplace.json").plugins as Array<Record<string, unknown>>)[0].version).toBe("3.5.0");
    expect(read("AGENTS.md")).toMatch(/Instruction contract version: 3\.5\.0/);
  });

  test("generates the confirmed Claude marketplace command", () => {
    const skill = read("skills/setup/references/distribution.md");

    expect(skill).toContain("claude plugin marketplace add ocampott/ticket-analyzer-mcp");
    expect(skill).toContain("claude plugin install ticket-analyzer@ticket-analyzer-mcp");
    expect(skill).not.toContain("--source github");
    expect(skill).not.toContain("--repo ocampott/ticket-analyzer-mcp");
  });

  test("keeps published installation examples separate from the local checkout", () => {
    const forbiddenLocalCommands = [
      /node\s+\/absolute\/path\/to\/ticket-analyzer-mcp/,
      /pi install -l \/absolute\/path\/to\/ticket-analyzer-mcp/,
      /cd \/absolute\/path\/to\/ticket-analyzer-mcp/,
    ];

    for (const doc of [
      ...ACTIVE_USER_DOCS,
      "integrations/codex/README.md",
      "integrations/codex/AGENTS.md",
      "integrations/codex/AGENTS.template.md",
    ]) {
      const contents = read(doc);
      for (const pattern of forbiddenLocalCommands) {
        expect(contents).not.toMatch(pattern);
      }
      expect(contents).not.toContain("npx");
    }
  });

  test("documents the machine-wide install and the credentials-only setup without changing published defaults", () => {
    const cli = read("bin/cli.js");
    const install = read("bin/install.js");

    expect(cli).not.toContain("npx");
    expect(cli).toContain("TICKET_ANALYZER_ENV_FILE");
    expect(cli).not.toMatch(/packageRoot|PACKAGE_ROOT|resolvePackageRoot|isPublishedPackageRoot|fileURLToPath/);
    expect(cli).not.toContain("pm-mcp.js");
    expect(install).toContain('"--scope", "user"');
    expect(install).not.toMatch(/--env\b|TICKET_ANALYZER_ENV_FILE/);
    const readmeText = read("README.md");
    expect(readmeText).toMatch(/ticket-analyzer-mcp install/);
    expect(readmeText).toMatch(/once per machine/i);
    expect(readmeText).toMatch(/once per project/i);
    for (const doc of ["skills/setup/SKILL.md", "docs/agent-workflow.md"]) {
      const guidance = read(doc);
      expect(guidance).toContain('node "$PM_MCP/dist/cli.js" install');
      expect(guidance).toContain('node "$PM_MCP/dist/cli.js" setup --providers');
      expect(guidance).toContain("--plugin-dir");
      expect(guidance).toMatch(/once per machine/i);
      expect(guidance).toMatch(/once per project/i);
    }
  });

  test("pins the Pi package and ships no per-project client machinery", () => {
    expect(read("skills/setup/references/distribution.md")).toContain("pi install -l npm:ticket-analyzer-mcp@3.5.0");
    for (const removed of ["bin/setup-adapters.js"]) expect(existsSync(`${repoRoot}/${removed}`)).toBe(false);
    expect(read("bin/setup-files.js")).not.toMatch(/SIDECAR|setup-state|CODEX_/);
    expect(read("bin/setup-manager.js")).not.toMatch(/sidecar|setup-state|\.codex|\.mcp\.json/i);
    expect(packageJson("package.json").files).not.toContain("bin/setup-adapters.js");
  });

  test("uses the globally installed binary in the MCP template without credentials", () => {
    const mcp = JSON.parse(read(".mcp.json")) as {
      mcpServers: Record<string, { command: string; args: string[]; env?: unknown }>;
    };

    expect(Object.keys(mcp.mcpServers)).toEqual(["ticket-analyzer"]);
    expect(mcp.mcpServers["ticket-analyzer"].command).toBe("ticket-analyzer-mcp");
    expect(mcp.mcpServers["ticket-analyzer"].args).toEqual([]);
    expect(mcp.mcpServers["ticket-analyzer"].env).toBeUndefined();
    expect(read(".mcp.json")).not.toContain("npx");
    expect(read(".mcp.json")).not.toMatch(/TRELLO_|JIRA_|AZURE_DEVOPS_|TOKEN|PAT|SECRET/i);
    expect(read(".mcp.json")).not.toMatch(/\/(?:Users|home)\//);
  });

  test("keeps the Pi runtime credential-free and bound only to the env file", () => {
    const extension = read("extensions/ticket-analyzer.js");

    expect(extension).toContain('export const ENV_FILE_VARIABLE = "TICKET_ANALYZER_ENV_FILE"');
    expect(extension).not.toMatch(/TRELLO_|JIRA_|AZURE_DEVOPS_/);
    // The server walks up to the project root from its cwd; the extension must not pin cwd/.env.
    expect(extension).toContain("cwd: ctx.cwd,");
    expect(extension).not.toMatch(/supplied \|\| "\.env"|"\.env"\)/);
  });

  test("keeps the centralized npm policy and client guidance aligned", () => {
    const readme = read("README.md");
    const piDocs = read("docs/pi-install.md");
    const codexDocs = read("docs/codex-install.md");
    const workflowDocs = read("docs/agent-workflow.md");
    const setupSkill = read("skills/setup/SKILL.md");
    const codexAdapter = read("integrations/codex/README.md");

    expect(readme).toContain("npm install --global ticket-analyzer-mcp");
    expect(readme).not.toContain("npx");

    for (const doc of [piDocs, codexDocs, workflowDocs, codexAdapter]) {
      expect(doc).toContain("npm install --global ticket-analyzer-mcp@3.5.0");
      expect(doc).toContain("npm update --global ticket-analyzer-mcp");
      expect(doc).not.toContain("npx");
    }
    expect(codexDocs).toContain("codex mcp add ticket-analyzer -- <node>");
    expect(codexAdapter).toContain("codex mcp add ticket-analyzer -- <node>");
    expect(piDocs).toContain("pi update npm:ticket-analyzer-mcp");
    expect(setupSkill).toContain("npm install --global ticket-analyzer-mcp");
    expect(readme).toMatch(/ticket-analyzer-mcp\s+update\b/);
  });

  test("documents npm as the install path with no leftover not-published caveat", () => {
    for (const doc of [...ACTIVE_USER_DOCS, "skills/setup/references/distribution.md", "integrations/codex/AGENTS.md"]) {
      expect([doc, /not (?:yet )?(?:published|on npm)|latest published|published versions only/i.test(read(doc))]).toEqual([doc, false]);
    }
    expect(read("README.md")).toContain("npm install --global ticket-analyzer-mcp");
  });

  test("keeps the install output safe to paste into a shell", () => {
    expect(read("bin/install.js")).not.toMatch(/<version>/);
  });

  test("publishes the same README structure in Spanish and English", () => {
    const readme = read("README.md");
    const spanish = readme.slice(readme.indexOf("## Español"), readme.indexOf("## English"));
    const english = readme.slice(readme.indexOf("## English"));
    expect(readme.indexOf("## Español")).toBeGreaterThanOrEqual(0);
    expect(readme.indexOf("## Español")).toBeLessThan(readme.indexOf("## English"));

    const headings = (text: string) => (text.match(/^### /gm) ?? []).length;
    const tables = (text: string) => (text.match(/^\|[-| ]+\|$/gm) ?? []).length;
    expect(headings(spanish)).toBe(headings(english));
    expect(tables(spanish)).toBe(tables(english));
    expect(headings(english)).toBe(6);

    // Every release tells users what changed: the news section of each half names the current version.
    const version = String(packageJson("package.json").version);
    const news = (half: string) => half.slice(half.search(/^### (Novedades|What's new)$/m));
    for (const half of [spanish, english]) expect(news(half)).toContain(`**${version}**`);

    for (const half of [spanish, english]) {
      for (const command of [
        "npm install --global ticket-analyzer-mcp",
        "ticket-analyzer-mcp install",
        "ticket-analyzer-mcp setup",
        "ticket-analyzer-mcp status",
        "ticket-analyzer-mcp doctor",
        "setup --dry-run",
        "install --dry-run",
        "Work Items: Read",
        "dev.azure.com",
      ]) {
        expect([command, half.includes(command)]).toEqual([command, true]);
      }
    }
  });

  test("lists exactly the tools the server registers and the commands --help prints", () => {
    const readme = read("README.md");
    const tools = [...read("src/index.ts").matchAll(/name: "([a-z_]+)",\n\s+description:/g)].map((match) => match[1]);
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) expect([tool, readme.split(`\`${tool}\``).length - 1]).toEqual([tool, 2]);

    const help = execFileSync("node", ["dist/cli.js", "--help"], { cwd: repoRoot, encoding: "utf8" });
    for (const flag of help.match(/--[a-z-]+/g) ?? []) {
      if (flag === "--help") continue;
      expect([flag, readme.includes(flag)]).toEqual([flag, true]);
    }
  });

  test("keeps the release changelog current and historically ordered", () => {
    const changelog = read("CHANGELOG.md");

    expect(changelog.startsWith("# Changelog\n\n## [3.5.0] - 2026-12-22")).toBe(true);
    expect(changelog.indexOf("## [3.5.0]")).toBeLessThan(changelog.indexOf("## [3.1.0] - 2026-12-21"));
    expect(changelog.indexOf("## [3.1.0]")).toBeLessThan(changelog.indexOf("## [3.0.0] - 2026-09-10"));
    expect(changelog.indexOf("## [3.0.0]")).toBeLessThan(changelog.indexOf("## [2.2.2]"));
    expect(changelog).toMatch(/never published to npm/);
  });

  test("declares the breaking changes that make this release major", () => {
    // Content guards must read the current entry. Matching the whole file lets a removed
    // behavior keep passing forever on the historical entry that introduced it.
    const entries = read("CHANGELOG.md").split("## [3.0.0]");
    const current = entries[0];
    const previous = entries[1].split("## [2.3.1]")[0];

    expect(current).toMatch(/\*\*Breaking\.\*\*/);
    expect(current).toMatch(/TICKET_ANALYZER_ENV_FILE/);
    expect(current).toMatch(/--configure-clients/);
    expect(current).toMatch(/ticket-analyzer-mcp install/);
    expect(current).toMatch(/dry-run/i);
    expect(previous).toMatch(/ERR_MODULE_NOT_FOUND/);
  });

  test("aligns the active Codex adapter snapshots without changing their contract", () => {
    for (const doc of ["integrations/codex/AGENTS.md", "integrations/codex/AGENTS.template.md"]) {
      const contents = read(doc);
      expect(contents).toContain("3.5.0");
      expect(contents).not.toContain("2.2.2");
    }
    expect(read("AGENTS.md")).toContain("Instruction contract version: 3.5.0");
  });
});
