import { readFile } from "node:fs/promises";
import { accessSync, constants as fsConstants, existsSync, statSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
// Imported one by one: the @inquirer/prompts barrel also loads the editor prompt, whose encoding
// tables (iconv-lite, chardet) would add about 640 KB to the CLI bundle for a prompt it never shows.
import checkbox from "@inquirer/checkbox";
import confirm from "@inquirer/confirm";
import inquirerInput from "@inquirer/input";
import password from "@inquirer/password";
import dotenv from "dotenv";
import { resolveProjectRoot, setupCommand as runSetupManager } from "./setup-manager.js";
import { PROVIDER_ENV_VARS, PROVIDER_SECRET_KEYS, isSecretKey } from "./setup-files.js";
import { installCommand, parseInstallArgs } from "./install.js";
import { parseUpdateArgs, updateCommand } from "./update.js";

const VERSION = "3.5.0";
const ENV_FILE_VARIABLE = "TICKET_ANALYZER_ENV_FILE";
const PROVIDERS = {
  trello: ["TRELLO_API_KEY", "TRELLO_TOKEN"],
  jira: ["JIRA_HOST", "JIRA_EMAIL", "JIRA_API_TOKEN"],
  azure: ["AZURE_DEVOPS_ORG", "AZURE_DEVOPS_PROJECT", "AZURE_DEVOPS_PAT"],
};
const PROVIDER_LABELS = { trello: "Trello", jira: "Jira", azure: "Azure DevOps" };
const NO_INTEGRATION_WARNING =
  "Warning: no ticket integration is configured. Add the required provider values to the project .env (or rerun setup) before tickets can work.";
const SECRET_KEYS = new Set([
  "TRELLO_TOKEN",
  "JIRA_API_TOKEN",
  "AZURE_DEVOPS_PAT",
]);

export function resolveEnvFilePath(cwd = process.cwd(), env = process.env) {
  const configured = typeof env[ENV_FILE_VARIABLE] === "string" ? env[ENV_FILE_VARIABLE].trim() : "";
  return path.resolve(cwd, configured || ".env");
}

function writeOutput(stdout, text) {
  stdout.write(`${text}\n`);
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

async function readExistingEnv(filePath) {
  if (!existsSync(filePath)) return { exists: false, content: "", values: {} };
  const content = await readFile(filePath, "utf8");
  return { exists: true, content, values: dotenv.parse(content) };
}

const PROVIDER_CHOICES = [
      { name: "Trello — cards", value: "trello" },
      { name: "Jira — issues", value: "jira" },
      { name: "Azure DevOps — work items", value: "azure" },
    ];
const MOVED_FLAGS = new Set(["--clients", "--local", "--configure-clients"]);

export function parseSetupArgs(args) {
  let providers;
  let dryRun = false;
  const seen = new Set();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const separator = arg.indexOf("=");
    const name = separator === -1 ? arg : arg.slice(0, separator);
    if (MOVED_FLAGS.has(name)) {
      throw new Error(`Invalid setup argument: ${name} is no longer supported; client registration moved to \`ticket-analyzer-mcp install\``);
    }
    if (name !== "--providers" && name !== "--dry-run") throw new Error("Invalid setup argument: unknown option");
    if (seen.has(name)) throw new Error(`Invalid setup argument: duplicate ${name}`);
    seen.add(name);
    if (name === "--dry-run") {
      dryRun = true;
      continue;
    }
    const raw = separator === -1 ? args[++index] : arg.slice(separator + 1);
    providers = [...new Set((raw ?? "").split(",").map((value) => value.trim()).filter(Boolean))];
    if (providers.length === 0) throw new Error("Invalid setup argument: --providers needs a comma-separated value");
    if (providers.some((value) => !Object.hasOwn(PROVIDER_ENV_VARS, value))) throw new Error("Invalid setup argument: unsupported value for --providers");
  }
  // Omitted entirely rather than defaulted, because an empty selection object would
  // suppress the interactive prompts instead of falling through to them.
  return providers ? { dryRun, selections: { providers } } : { dryRun };
}

const CLIENT_ENV_KEYS = new Set([
  "PATH",
  "HOME",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
  "DISABLE_AUTOUPDATER",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CONFIG_HOME",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "TERM",
]);

export function deriveClientEnvironment(sourceEnv = process.env) {
  const safeEnv = {};
  for (const [key, value] of Object.entries(sourceEnv ?? {})) {
    if (
      CLIENT_ENV_KEYS.has(key) &&
      key !== ENV_FILE_VARIABLE &&
      !isSecretKey(key) &&
      typeof value === "string"
    ) {
      safeEnv[key] = value;
    }
  }
  return safeEnv;
}

export function resolveExecutable(name, env = process.env, cwd = process.cwd(), platform = process.platform) {
  const pathValue = typeof env.PATH === "string" ? env.PATH : "";
  const delimiter = platform === "win32" ? ";" : path.delimiter;
  const extensions = platform === "win32" ? [".exe"] : [""];
  for (const directory of pathValue.split(delimiter)) {
    const resolvedDirectory = directory ? path.resolve(cwd, directory) : cwd;
    for (const extension of extensions) {
      const candidate = path.join(resolvedDirectory, `${name}${extension}`);
      try {
        const mode = statSync(candidate).mode;
        accessSync(candidate, platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
        if (statSync(candidate).isFile() && (platform === "win32" || mode & 0o111)) return candidate;
      } catch {
        // Continue searching PATH without invoking a shell or `which`.
      }
    }
  }
  return null;
}

function boundedOutput(capture, chunk, limit) {
  const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
  const remaining = Math.max(0, limit - capture.bytes);
  if (remaining > 0) {
    const bounded = bytes.subarray(0, remaining);
    capture.chunks.push(bounded.toString());
    capture.bytes += bounded.byteLength;
  }
}

function redactSecretLikeValues(text, secretValues = []) {
  let safe = String(text ?? "");
  for (const secret of [...new Set(secretValues)].filter(nonEmpty).sort((a, b) => b.length - a.length)) {
    safe = safe.replaceAll(secret, "[redacted]");
  }
  return safe.replace(/((?:token|pat|secret|password|api[_-]?key)\s*[=:]\s*)[^\s,;]+/gi, "$1[redacted]");
}

export function runCommand(file, args, options = {}) {
  const maxOutputBytes = options.maxOutputBytes ?? 16 * 1024;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const secretValues = options.secretValues ?? [];
  const spawnProcess = options.spawnProcess ?? spawn;
  // `passthroughEnv` is for callers that already stripped secrets and need the rest (npm_config_*, proxies).
  const safeEnv = options.passthroughEnv ? { ...options.env } : deriveClientEnvironment(options.clientEnv ?? options.env ?? process.env);
  return new Promise((resolve, reject) => {
    let child;
    let settled = false;
    let timer;
    const stdout = { chunks: [], bytes: 0 };
    const stderr = { chunks: [], bytes: 0 };
    const onStdout = (chunk) => boundedOutput(stdout, chunk, maxOutputBytes);
    const onStderr = (chunk) => boundedOutput(stderr, chunk, maxOutputBytes);
    const onError = (error) => settleFailure(error?.message ?? String(error), error?.code);
    const onClose = (code) => {
      if (code === 0) {
        settleSuccess({ stdout: redactSecretLikeValues(stdout.chunks.join(""), secretValues), stderr: redactSecretLikeValues(stderr.chunks.join(""), secretValues) });
        return;
      }
      const details = stderr.chunks.join("") || stdout.chunks.join("") || `exit code ${code}`;
      settleFailure(details);
    };
    const removeListener = (target, event, listener) => target?.removeListener?.(event, listener);
    const cleanup = () => {
      clearTimeout(timer);
      removeListener(child, "error", onError);
      removeListener(child, "close", onClose);
      removeListener(child?.stdout, "data", onStdout);
      removeListener(child?.stderr, "data", onStderr);
    };
    const settleFailure = (message, code) => {
      if (settled) return;
      settled = true;
      cleanup();
      const error = new Error(redactSecretLikeValues(message, secretValues));
      if (code) error.code = code;
      reject(error);
    };
    const settleSuccess = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    try {
      child = spawnProcess(file, args, {
        cwd: options.cwd,
        env: safeEnv,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout?.on("data", onStdout);
      child.stderr?.on("data", onStderr);
      child.once("error", onError);
      child.once("close", onClose);
      timer = setTimeout(() => {
        if (settled) return;
        const timeoutError = new Error(`Client command timed out after ${timeoutMs}ms`);
        timeoutError.code = "ETIMEDOUT";
        settled = true;
        cleanup();
        try {
          child.kill?.();
        } catch {
          // The timeout result remains authoritative even if termination fails.
        }
        reject(timeoutError);
      }, timeoutMs);
    } catch (error) {
      settleFailure(error?.message ?? String(error), error?.code);
    }
  });
}

export function createPromptAdapter(stdin = process.stdin, stdout = process.stdout) {
  const context = { input: stdin, output: stdout };
  return {
    providers: () => checkbox({ message: "Providers to configure:", choices: PROVIDER_CHOICES }, context),
    confirm: ({ message }) => confirm({ message }, context),
    input: ({ message }) => inquirerInput({ message }, context),
    password: ({ message }) => password({ message, mask: "*" }, context),
    close: () => {},
  };
}

function providerStatusLine(label, status, localStatus) {
  if (!localStatus.configured) return `${label}: incomplete (missing ${localStatus.missing.join(", ")})`;
  if (status?.connected) return `${label}: connected`;
  if (status?.configured && status.error) return `${label}: error (${String(status.error)})`;
  if (status?.configured) return `${label}: configured but not connected`;
  return `${label}: configured locally; connection status unavailable`;
}

function localStatus(values, provider) {
  const missing = PROVIDERS[provider].filter((name) => !nonEmpty(values[name]));
  return { configured: missing.length === 0, missing };
}

function reportSetupCompleteness(stdout, values) {
  const statuses = Object.keys(PROVIDERS).map((provider) => ({
    provider,
    status: localStatus(values, provider),
  }));
  if (statuses.some(({ status }) => status.configured)) return;
  writeOutput(stdout, NO_INTEGRATION_WARNING);
  for (const { provider, status } of statuses) {
    writeOutput(stdout, providerStatusLine(PROVIDER_LABELS[provider], undefined, status));
  }
}

async function loadCommandEnvironment(options) {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const root = env[ENV_FILE_VARIABLE]?.trim() ? cwd : (await resolveProjectRoot(cwd).catch(() => null))?.canonicalRoot ?? cwd;
  const filePath = resolveEnvFilePath(root, env);
  const file = await readExistingEnv(filePath);
  const values = { ...file.values };
  for (const [name, value] of Object.entries(env)) {
    if (typeof value === "string") values[name] = value;
  }
  return { env, values, filePath, file };
}

export async function setupCommand(options = {}) {
  const code = await (options.setupManager ?? runSetupManager)(options);
  // The manager reports the plan it applied, not what the project still lacks, so the
  // missing-provider summary stays here and outlives the credential-first path.
  if (code === 0) {
    const { values } = await loadCommandEnvironment(options);
    reportSetupCompleteness(options.stdout ?? process.stdout, values);
  }
  return code;
}

export async function statusCommand(options = {}) {
  const stdout = options.stdout ?? process.stdout;
  const { values, filePath, file } = await loadCommandEnvironment(options);
  writeOutput(stdout, `ticket-analyzer-mcp ${VERSION} local status`);
  writeOutput(stdout, "Configuration only; Claude approval and provider connections are not checked.");
  writeOutput(stdout, `Node.js: ${process.version}`);
  writeOutput(stdout, `.env: ${file.exists ? `found at ${filePath}` : `not found at ${filePath}`}`);
  for (const provider of Object.keys(PROVIDERS)) {
    writeOutput(stdout, providerStatusLine(PROVIDER_LABELS[provider], undefined, localStatus(values, provider)));
  }
}

export async function doctorCommand(options = {}) {
  const stdout = options.stdout ?? process.stdout;
  const { env, values, filePath, file } = await loadCommandEnvironment(options);
  writeOutput(stdout, `ticket-analyzer-mcp ${VERSION} doctor`);
  writeOutput(stdout, `Node.js: ${process.version} (${Number.parseInt(process.versions.node, 10) >= 18 ? "ok" : "requires Node.js 18+"})`);
  writeOutput(stdout, `.env: ${file.exists ? `found at ${filePath}` : `not found at ${filePath}`}`);

  let providerStatus = options.providerStatus;
  if (!providerStatus) {
    for (const key of PROVIDER_SECRET_KEYS) {
      if (process.env[key] === undefined && typeof values[key] === "string") process.env[key] = values[key];
    }
    providerStatus = {
      // Taken from the TypeScript sources: the build bundles them into the CLI, loaded on demand.
      trello: async () => (await import("../src/trello.ts")).getTrelloStatus(),
      jira: async () => (await import("../src/jira.ts")).getJiraStatus(),
      azure: async () => (await import("../src/azure.ts")).getAzureStatus(),
    };
  }

  for (const provider of Object.keys(PROVIDERS)) {
    let response;
    try {
      response = await providerStatus[provider]?.();
    } catch {
      response = { configured: true, connected: false, error: "Connection check failed" };
    }
    const local = localStatus(values, provider);
    const safeResponse = response && typeof response === "object" ? { ...response } : {};
    for (const key of Object.keys(safeResponse)) {
      if (SECRET_KEYS.has(key) || /token|pat|secret|password/i.test(key)) delete safeResponse[key];
    }
    for (const [name, value] of Object.entries(values)) {
      if (value) {
        safeResponse.error = typeof safeResponse.error === "string" ? safeResponse.error.replaceAll(value, "[redacted]") : safeResponse.error;
      }
    }
    writeOutput(stdout, providerStatusLine(PROVIDER_LABELS[provider], safeResponse, local));
  }
}

function helpText() {
  return [
    "ticket-analyzer-mcp 3.5.0",
    "",
    "Usage:",
    "  ticket-analyzer-mcp              Start the MCP server over stdio",
    "  ticket-analyzer-mcp install      Register the server once per machine (Claude Code, Codex)",
    "      --clients a,b                 Limit to these clients (claude, codex); default: every one on PATH",
    "      --dry-run                     Print the commands without running anything",
    "  ticket-analyzer-mcp update       Remove the installed tool and reinstall the latest version (project .env files are not touched)",
    "      --clients a,b                 Limit client re-registration to these clients (claude, codex)",
    "      --dry-run                     Print the plan without running anything",
    "  ticket-analyzer-mcp setup        Store provider credentials in this project's .env (once per project)",
    "      --providers a,b               Select providers up front (trello, jira, azure)",
    "      --dry-run                     Show the redacted plan without mutations; needs --providers",
    "  ticket-analyzer-mcp doctor       Diagnose Node, .env, provider, and connection status",
    "  ticket-analyzer-mcp status       Check local provider configuration without network calls",
    "  ticket-analyzer-mcp --help       Show this help",
  ].join("\n");
}

export async function runCli(argv = process.argv.slice(2), options = {}) {
  const command = argv[0];
  const commandArgs = argv.slice(1);
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  if (command === "--help" || command === "-h" || command === "help") {
    if (commandArgs.length > 0) {
      writeOutput(stderr, `Invalid argument for ${command}. Run with --help for usage.`);
      return 1;
    }
    writeOutput(stdout, helpText());
    return 0;
  }
  if (command === "setup") {
    try {
      const setupArgs = parseSetupArgs(commandArgs);
      const stdin = options.stdin ?? process.stdin;
      return (await setupCommand({
        ...options,
        ...setupArgs,
        promptAdapter: options.promptAdapter ?? (stdin.isTTY ? createPromptAdapter(stdin, stdout) : undefined),
        setupManager: options.setupManager ?? runSetupManager,
      })) ?? 0;
    } catch (error) {
      if (error instanceof Error && /^Invalid setup argument:/i.test(error.message)) {
        writeOutput(stderr, `${error.message}. Run with --help for usage.`);
        return 1;
      }
      throw error;
    }
  }
  if (command === "install") {
    try {
      const installArgs = parseInstallArgs(commandArgs);
      const stdin = options.stdin ?? process.stdin;
      return await installCommand({
        ...options,
        ...installArgs,
        promptAdapter: options.promptAdapter ?? (stdin.isTTY ? createPromptAdapter(stdin, stdout) : undefined),
        resolveExecutable: options.resolveExecutable ?? resolveExecutable,
        runCommand: options.runCommand ?? runCommand,
      });
    } catch (error) {
      if (error instanceof Error && /^Invalid install argument:/i.test(error.message)) {
        writeOutput(stderr, `${error.message}. Run with --help for usage.`);
        return 1;
      }
      throw error;
    }
  }
  if (command === "update") {
    try {
      const updateArgs = parseUpdateArgs(commandArgs);
      const stdin = options.stdin ?? process.stdin;
      return await updateCommand({
        ...options,
        ...updateArgs,
        installedVersion: VERSION,
        promptAdapter: options.promptAdapter ?? (stdin.isTTY ? createPromptAdapter(stdin, stdout) : undefined),
        resolveExecutable: options.resolveExecutable ?? resolveExecutable,
        runCommand: options.runCommand ?? runCommand,
      });
    } catch (error) {
      if (error instanceof Error && /^Invalid update argument:/i.test(error.message)) {
        writeOutput(stderr, `${error.message}. Run with --help for usage.`);
        return 1;
      }
      throw error;
    }
  }
  if (command === "doctor" || command === "status") {
    if (commandArgs.length > 0) {
      writeOutput(stderr, `Invalid argument for ${command}. Run with --help for usage.`);
      return 1;
    }
    if (command === "doctor") await doctorCommand(options);
    else await statusCommand(options);
    return 0;
  }
  if (command) {
    writeOutput(stderr, "Unknown command. Run with --help for usage.");
    return 1;
  }
  if (options.startServer) return options.startServer();
  // Relies on this file living in a folder named `dist` or `bin` directly under the package root:
  // from either, ../dist/index.js is the one server bundle (the CLI bundle must not inline a copy).
  await import(new URL("../dist/index.js", import.meta.url).href);
  return 0;
}
