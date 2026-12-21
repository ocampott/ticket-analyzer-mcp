import path from "node:path";
import { createHash } from "node:crypto";
import { lstat as nativeLstat, readFile as nativeReadFile } from "node:fs/promises";
import {
  CODEX_COMMAND,
  LOCAL_SERVER_ENTRY,
  CODEX_RELATIVE_CONFIG_PATH,
  CODEX_TARGET_TABLE,
  acknowledgeCodexTrust,
  classifyOwnership,
  hasDuplicateJsonKeys,
  locateCodexEntry,
  planCodexEntry,
} from "./setup-files.js";

const CLIENT_ENV_KEYS = new Set(["PATH", "HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "DISABLE_AUTOUPDATER", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "LANG", "LC_ALL", "TERM"]);
const manualRecovery = "Claude project MCP state could not be verified safely; recover it manually in Claude Code.";

function facts(root, local = false) {
  const launcher = local ? { command: process.execPath, entry: LOCAL_SERVER_ENTRY } : { command: "ticket-analyzer-mcp" };
  return { registrationId: "ticket-analyzer", scope: "project", ...launcher, envFile: path.join(root, ".env") };
}

function sameFacts(left, right) {
  return left && right && Object.keys(left).every((key) => left[key] === right[key]) && Object.keys(right).every((key) => left[key] === right[key]);
}

function safeChildEnvironment(environment = {}) {
  return Object.fromEntries(Object.entries(environment).filter(([key, value]) => CLIENT_ENV_KEYS.has(key) && typeof value === "string"));
}

function unknown(reason) {
  return { client: "claude", classification: "unknown", reason, recovery: manualRecovery };
}

const nativeFilesystem = { lstat: nativeLstat, readFile: nativeReadFile };

function unsafeProjectConfig(reason) {
  return { safe: false, reason };
}

// Read only project scope. "claude mcp get" can start servers and does not expose
// a machine-readable project-only discovery API.
export async function inspectClaudeProjectConfig({ root, filesystem = nativeFilesystem } = {}) {
  if (!path.isAbsolute(root) || typeof filesystem?.lstat !== "function" || typeof filesystem?.readFile !== "function") {
    return unsafeProjectConfig("Claude project-config inspection dependencies are unavailable.");
  }
  try {
    const rootStat = await filesystem.lstat(root);
    if (!rootStat?.isDirectory?.() || rootStat.isSymbolicLink?.()) return unsafeProjectConfig("Claude project root is unsafe to inspect.");
  } catch {
    return unsafeProjectConfig("Claude project root is unavailable for inspection.");
  }
  const configPath = path.join(root, ".mcp.json");
  let configStat;
  try {
    configStat = await filesystem.lstat(configPath);
  } catch (error) {
    if (error?.code === "ENOENT") return { safe: true, tracked: false };
    return unsafeProjectConfig("Claude project config is unavailable for inspection.");
  }
  if (!configStat?.isFile?.() || configStat.isSymbolicLink?.()) return unsafeProjectConfig("The conventional Claude .mcp.json is unsafe to inspect.");
  try {
    const source = String(await filesystem.readFile(configPath, "utf8"));
    const parsed = JSON.parse(source);
    const servers = parsed?.mcpServers;
    if (hasDuplicateJsonKeys(source) || Object.keys(parsed).some((key) => key !== "mcpServers")
        || !servers || typeof servers !== "object" || Array.isArray(servers)) {
      return unsafeProjectConfig("Review ambiguous .mcp.json project settings manually before retrying setup.");
    }
    const { ["ticket-analyzer"]: server, ...others } = servers;
    const digest = createHash("sha256").update(JSON.stringify(others)).digest("hex");
    if (server === undefined) return { safe: true, digest, observed: { absent: true } };
    if (!server || !["stdio", undefined].includes(server.type)
        || Object.keys(server).some((key) => !["type", "command", "args", "env"].includes(key))
        || typeof server.command !== "string" || !Array.isArray(server.args ?? [])
        || !server.env || Object.keys(server.env).join() !== "TICKET_ANALYZER_ENV_FILE"
        || typeof server.env.TICKET_ANALYZER_ENV_FILE !== "string") {
      return unsafeProjectConfig("Review the existing ticket-analyzer entry in .mcp.json manually before retrying setup.");
    }
    const args = server.args ?? [];
    const local = server.command === process.execPath && args.length === 1 && args[0] === LOCAL_SERVER_ENTRY;
    if (!local && (server.command !== "ticket-analyzer-mcp" || args.length !== 0)) {
      return unsafeProjectConfig("A different Claude server uses ticket-analyzer. Reconcile .mcp.json manually before retrying setup.");
    }
    return { safe: true, digest, observed: { ...facts(root, local), envFile: server.env.TICKET_ANALYZER_ENV_FILE } };
  } catch {
    return unsafeProjectConfig("The conventional Claude .mcp.json is malformed or unreadable.");
  }
}

export function renderClaudeOperation(operation) {
  return [
    "Claude project MCP operation",
    `kind: ${operation.kind}`,
    `argv: ${JSON.stringify(operation.argv ?? [])}`,
    `before: ${JSON.stringify(operation.before ?? null)}`,
    `after: ${JSON.stringify(operation.after ?? null)}`,
  ].join("\n");
}

export class ClaudeAdapter {
  constructor(dependencies = {}) {
    this.resolveExecutable = dependencies.resolveExecutable;
    this.runCommand = dependencies.runCommand;
    this.inspectProjectConfig = dependencies.inspectProjectConfig;
    this.local = dependencies.local;
  }

  async discover({ root, state, environment = {} }) {
    if (!path.isAbsolute(root) || typeof this.resolveExecutable !== "function" || typeof this.runCommand !== "function" || typeof this.inspectProjectConfig !== "function") return unknown("Claude inspection dependencies are unavailable.");
    const executable = await this.resolveExecutable("claude", environment, root);
    if (!executable || !path.isAbsolute(executable)) return unknown("Claude executable is unavailable. Install Claude Code and verify claude --version before retrying setup.");
    const config = await this.inspectProjectConfig({ root });
    if (!config?.safe) return unknown(config?.reason ?? "The conventional Claude .mcp.json is unsafe to inspect.");
    if (config.tracked) return unknown("Tracked Claude project configuration or setup state. Review the Git index before retrying setup.");
    const observed = config.observed ?? { absent: true };
    const canonical = facts(root, this.local);
    if (state?.clients?.claude && !sameFacts(state.clients.claude, canonical)) {
      return unknown("Setup is bound to another launcher. Check the project registration and rerun with the original installation mode.");
    }
    const ownership = classifyOwnership({ client: "claude", state, observed, canonical });
    return { client: "claude", root, executable, observed, canonical, digest: config.digest, ...ownership, recovery: ownership.classification === "unknown" ? manualRecovery : undefined };
  }

  buildOperation({ discovery, decision, intent = "add" }) {
    if (!discovery || discovery.classification === "unknown") return { client: "claude", blocked: true, reason: discovery?.reason ?? manualRecovery };
    const canonical = discovery.canonical ?? facts(discovery.root);
    if (intent === "remove") {
      if (discovery.classification !== "owned") return { client: "claude", blocked: true, reason: "Only an owned Claude registration can be removed." };
      return { client: "claude", kind: "remove", root: discovery.root, executable: discovery.executable, argv: ["mcp", "remove", "--scope", "project", "ticket-analyzer"], before: discovery.observed, after: null, canonical };
    }
    if (discovery.classification === "owned") return { client: "claude", kind: "unchanged", canonical };
    if (discovery.classification === "matching" && decision !== "adopt") return { client: "claude", blocked: true, reason: "Matching entry is not owned. Verify it with /mcp or reconcile .mcp.json manually; setup will not adopt it automatically." };
    if (discovery.classification === "foreign" && decision !== "replace") return { client: "claude", blocked: true, reason: "Review the foreign ticket-analyzer entry in .mcp.json manually; setup will not overwrite it." };
    if (discovery.classification === "matching") return { client: "claude", kind: "adopt", root: discovery.root, executable: discovery.executable, argv: [], before: discovery.observed, after: canonical, canonical };
    return { client: "claude", kind: discovery.classification === "foreign" ? "replace" : "add", root: discovery.root, executable: discovery.executable, argv: ["mcp", "add", "--scope", "project", "ticket-analyzer", "--env", `TICKET_ANALYZER_ENV_FILE=${canonical.envFile}`, "--", canonical.command, ...(canonical.entry ? [canonical.entry] : [])], before: discovery.observed ?? null, after: canonical, canonical, digest: discovery.digest };
  }

  async execute(operation, dependencies = {}) {
    if (operation?.kind === "unchanged") return { success: true };
    if (operation?.blocked || operation?.client !== "claude") throw new Error("Claude operation is blocked.");
    const ensureIgnoreRule = dependencies.ensureIgnoreRule ?? (async () => {});
    const writeOwnership = dependencies.writeOwnership ?? (async () => {});
    if (operation.kind !== "remove") await ensureIgnoreRule();
    if (operation.kind !== "adopt") {
      const runner = dependencies.runCommand ?? this.runCommand;
      if (typeof runner !== "function") throw new Error("Claude command runner is unavailable.");
      try {
        await runner(operation.executable, operation.argv, { cwd: operation.root, shell: false, clientEnv: safeChildEnvironment(dependencies.environment), maxOutputBytes: 16 * 1024, timeoutMs: 60_000 });
      } catch {
        throw new Error("Claude project MCP command failed; inspect Claude manually.");
      }
      const discover = dependencies.discover ?? ((context) => this.discover(context));
      const verified = await discover({ root: operation.root, state: dependencies.state, environment: dependencies.environment });
      const verifiedRemoval = operation.kind === "remove" && verified?.classification === "absent";
      const verifiedRegistration = operation.kind !== "remove" && sameFacts(verified?.observed, operation.canonical) && ["matching", "owned"].includes(verified.classification);
      if (operation.digest && operation.digest !== verified?.digest) throw new Error("Other Claude registrations changed. Inspect .mcp.json before retrying.");
      if (!verifiedRemoval && !verifiedRegistration) throw new Error("Claude project MCP post-command verification failed.");
    }
    await writeOwnership(operation.kind === "remove" ? null : operation.canonical);
    return { success: true };
  }
}

const codexRecovery = `Codex project configuration could not be targeted safely; reconcile ${CODEX_RELATIVE_CONFIG_PATH} manually.`;

function codexFacts(root) {
  return { configPath: CODEX_RELATIVE_CONFIG_PATH, table: CODEX_TARGET_TABLE, command: CODEX_COMMAND, envFile: path.join(root, ".env") };
}

function codexUnknown(reason) {
  return { client: "codex", classification: "unknown", reason, recovery: codexRecovery };
}

export function renderCodexOperation(operation) {
  return [
    `Codex project configuration operation on ${CODEX_RELATIVE_CONFIG_PATH}`,
    `kind: ${operation.kind}`,
    operation.diff || "(no textual change)",
    ...(operation.replacementLossWarning ? [operation.replacementLossWarning] : []),
  ].join("\n");
}

/**
 * Reconciles only the project's own `.codex/config.toml` entry. Codex trust is a per-run
 * operator assertion supplied by the caller; this adapter never reads, stores, or verifies it,
 * and never runs a Codex process.
 */
export class CodexAdapter {
  constructor(dependencies = {}) {
    this.readConfig = dependencies.readConfig;
    this.writeConfig = dependencies.writeConfig;
  }

  async discover({ root, state, acknowledgement } = {}) {
    if (!path.isAbsolute(root) || typeof this.readConfig !== "function") return codexUnknown("Codex inspection dependencies are unavailable.");
    let content;
    try {
      content = await this.readConfig({ root });
    } catch {
      return codexUnknown("Codex project configuration is unavailable for inspection.");
    }
    const source = typeof content === "string" ? content : "";
    const located = locateCodexEntry(source);
    if (!located.safe) return codexUnknown(located.reason);
    const canonical = codexFacts(root);
    const observed = located.present
      ? { configPath: CODEX_RELATIVE_CONFIG_PATH, table: CODEX_TARGET_TABLE, command: located.observed.command ?? "", envFile: located.observed.envFile ?? "" }
      : { absent: true };
    const ownership = classifyOwnership({ client: "codex", state, observed, canonical });
    return {
      client: "codex",
      root,
      configPath: CODEX_RELATIVE_CONFIG_PATH,
      content: source,
      observed,
      canonical,
      trust: acknowledgeCodexTrust(acknowledgement ?? {}),
      ...ownership,
      recovery: ownership.classification === "unknown" ? codexRecovery : undefined,
    };
  }

  buildOperation({ discovery, decision, intent = "add", acknowledgement } = {}) {
    const trust = acknowledgeCodexTrust(acknowledgement ?? { acknowledged: discovery?.trust?.acknowledged === true });
    if (trust.blocked) return { client: "codex", blocked: true, reason: trust.reason, recovery: trust.recovery };
    if (!discovery || discovery.classification === "unknown") return { client: "codex", blocked: true, reason: discovery?.reason ?? codexRecovery, recovery: codexRecovery };

    const canonical = discovery.canonical ?? codexFacts(discovery.root);
    const base = { client: "codex", root: discovery.root, configPath: CODEX_RELATIVE_CONFIG_PATH, before: discovery.content, canonical };
    if (intent === "remove") {
      if (discovery.classification !== "owned") return { client: "codex", blocked: true, reason: "Only an owned Codex project entry can be removed.", recovery: codexRecovery };
    } else if (discovery.classification === "matching" && decision !== "adopt") {
      return { client: "codex", blocked: true, reason: "Adopt the matching Codex project entry explicitly.", recovery: codexRecovery };
    } else if (discovery.classification === "foreign" && decision !== "replace") {
      return { client: "codex", blocked: true, reason: "Replace the foreign Codex project entry explicitly.", recovery: codexRecovery };
    }

    if (intent !== "remove" && discovery.classification === "matching") return { ...base, kind: "adopt", changed: false, after: discovery.content, diff: "" };
    const planned = planCodexEntry({ content: discovery.content, envFile: canonical.envFile, intent: intent === "remove" ? "remove" : "replace" });
    if (!planned.safe) return { client: "codex", blocked: true, reason: planned.reason, recovery: codexRecovery };
    return {
      ...base,
      kind: intent === "remove" ? "remove" : discovery.classification === "absent" ? "add" : "replace",
      changed: planned.changed,
      after: planned.after,
      diff: planned.diff,
      ...(planned.replacementLossWarning ? { replacementLossWarning: planned.replacementLossWarning } : {}),
    };
  }

  async execute(operation, dependencies = {}) {
    if (operation?.blocked || operation?.client !== "codex") throw new Error("Codex operation is blocked.");
    const ensureIgnoreRule = dependencies.ensureIgnoreRule ?? (async () => {});
    const writeOwnership = dependencies.writeOwnership ?? (async () => {});
    const discover = dependencies.discover ?? ((context) => this.discover(context));

    if (operation.kind !== "adopt") {
      const writeConfig = dependencies.writeConfig ?? this.writeConfig;
      if (typeof writeConfig !== "function") throw new Error("Codex configuration writer is unavailable.");
      const current = await discover({ root: operation.root, state: dependencies.state });
      if (current?.content !== operation.before) throw new Error("Codex project configuration changed after planning; re-run setup for a fresh plan.");
      if (operation.kind !== "remove") await ensureIgnoreRule();
      try {
        await writeConfig({ root: operation.root, target: path.join(operation.root, CODEX_RELATIVE_CONFIG_PATH), before: operation.before, after: operation.after });
      } catch {
        throw new Error(`Codex project configuration write failed; reconcile ${CODEX_RELATIVE_CONFIG_PATH} manually.`);
      }
      const verified = await discover({ root: operation.root, state: dependencies.state });
      const removed = operation.kind === "remove" && verified?.classification === "absent";
      const registered = operation.kind !== "remove" && sameFacts(verified?.observed, operation.canonical);
      if (!removed && !registered) throw new Error("Codex project configuration post-write verification failed.");
    }
    await writeOwnership(operation.kind === "remove" ? null : operation.canonical);
    return { success: true };
  }
}

export const PI_SETTINGS_RELATIVE_PATH = ".pi/settings.json";
export const PI_PACKAGE_NAME = "ticket-analyzer-mcp";
export const PI_MANUAL_RECOVERY =
  "Pi has no version-pinned safe action contract in this release; reconcile the project-local package yourself from the project root and re-run setup.";

const PI_SCHEMA_VERSION = 1;
const PI_SPEC = /^npm:([a-z0-9._-]+)@([0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?)$/;
const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const piUnsafe = (reason) => ({ safe: false, reason });
const piUnknown = (reason) => ({ client: "pi", classification: "unknown", reason, recovery: PI_MANUAL_RECOVERY });
const piBlocked = (reason) => ({ client: "pi", blocked: true, reason, recovery: PI_MANUAL_RECOVERY });

function piCanonical(packageVersion) {
  return {
    settingsPath: PI_SETTINGS_RELATIVE_PATH,
    packageName: PI_PACKAGE_NAME,
    packageSpec: `npm:${PI_PACKAGE_NAME}@${packageVersion}`,
    scope: "local",
    environmentBinding: "runtime-cwd-env",
  };
}

/**
 * Reads only the project's own `.pi/settings.json` and accepts it only when it matches the
 * pinned schema below. The registry is an allowlist rather than a best-effort JSON walk, so
 * any unrecognized layout is an explicit unknown instead of a guess.
 */
export class PiSettingsInspector {
  constructor(dependencies = {}) {
    this.readSettings = dependencies.readSettings;
    this.maxBytes = dependencies.maxBytes ?? 64 * 1024;
  }

  async inspect({ root } = {}) {
    if (!path.isAbsolute(root) || typeof this.readSettings !== "function") return piUnsafe("Pi settings inspection dependencies are unavailable.");
    let file;
    try {
      file = await this.readSettings({ root });
    } catch {
      return piUnsafe("The project .pi/settings.json is unavailable for inspection.");
    }
    if (file === null || file === undefined) return { safe: true, present: false, entry: null, tracked: false };
    if (!plainObject(file) || typeof file.content !== "string") return piUnsafe("The project .pi/settings.json could not be read as text.");
    if (file.content.length > this.maxBytes) return piUnsafe("The project .pi/settings.json exceeds the bounded inspection size.");
    if (hasDuplicateJsonKeys(file.content)) return piUnsafe("The project .pi/settings.json is malformed or contains duplicate keys.");

    let parsed;
    try {
      parsed = JSON.parse(file.content);
    } catch {
      return piUnsafe("The project .pi/settings.json is not strict JSON.");
    }
    if (!plainObject(parsed) || Object.keys(parsed).sort().join(",") !== "packages,version") return piUnsafe("The project .pi/settings.json does not match a supported schema.");
    if (parsed.version !== PI_SCHEMA_VERSION) return piUnsafe(`The project .pi/settings.json declares unsupported schema version ${JSON.stringify(parsed.version)}.`);
    if (!plainObject(parsed.packages) || Object.keys(parsed.packages).join(",") !== "local" || !Array.isArray(parsed.packages.local)) {
      return piUnsafe("The project .pi/settings.json has an unrecognized local package collection.");
    }

    const entries = [];
    for (const entry of parsed.packages.local) {
      if (!plainObject(entry) || Object.keys(entry).sort().join(",") !== "name,spec" || typeof entry.name !== "string" || typeof entry.spec !== "string") {
        return piUnsafe("The project .pi/settings.json has a malformed local package entry.");
      }
      const match = PI_SPEC.exec(entry.spec);
      if (!match) return piUnsafe("The project .pi/settings.json has an unsupported local package specification.");
      if (match[1] !== entry.name) return piUnsafe("The project .pi/settings.json aliases a local package name away from its specification.");
      entries.push(entry);
    }
    const targets = entries.filter((entry) => entry.name === PI_PACKAGE_NAME);
    if (targets.length > 1) return piUnsafe("The project .pi/settings.json declares the target package more than once.");
    return { safe: true, present: targets.length === 1, entry: targets[0] ?? null, tracked: file.tracked === true };
  }
}

/**
 * Classifies Pi from recognized project-local settings only. Without a version-pinned safe
 * action contract every mutation stays manual: this adapter never infers state from human
 * CLI output, global scope, or a filesystem package path.
 */
export class PiAdapter {
  constructor(dependencies = {}) {
    this.inspector = dependencies.inspector;
    this.packageVersion = dependencies.packageVersion;
    this.actionContract = dependencies.actionContract;
  }

  supportsAction(action) {
    return Boolean(this.actionContract?.piVersion) && this.actionContract?.[action] === true;
  }

  async discover({ root, state } = {}) {
    if (!this.inspector || typeof this.inspector.inspect !== "function") return piUnknown("Pi inspection dependencies are unavailable.");
    const inspection = await this.inspector.inspect({ root });
    if (!inspection.safe) return piUnknown(inspection.reason);
    if (inspection.tracked && this.actionContract?.preservesExactBytes !== true) {
      return piUnknown("The project .pi/settings.json is tracked and no contract proves preservation of every unrelated byte.");
    }
    const canonical = piCanonical(this.packageVersion);
    const observed = inspection.present
      ? { settingsPath: PI_SETTINGS_RELATIVE_PATH, packageName: inspection.entry.name, packageSpec: inspection.entry.spec, scope: "local", environmentBinding: "runtime-cwd-env" }
      : { absent: true };
    const ownership = classifyOwnership({ client: "pi", state, observed, canonical });
    return {
      client: "pi",
      root,
      settingsPath: PI_SETTINGS_RELATIVE_PATH,
      observed,
      canonical,
      ...ownership,
      recovery: ownership.classification === "unknown" ? PI_MANUAL_RECOVERY : undefined,
    };
  }

  buildOperation({ discovery, decision, intent = "add" } = {}) {
    if (!discovery || discovery.classification === "unknown") return piBlocked(discovery?.reason ?? PI_MANUAL_RECOVERY);
    const canonical = discovery.canonical ?? piCanonical(this.packageVersion);
    const base = { client: "pi", root: discovery.root, settingsPath: PI_SETTINGS_RELATIVE_PATH, canonical };

    if (intent === "remove") {
      if (discovery.classification !== "owned") return piBlocked("Only an owned Pi local package integration can be removed.");
      if (!this.supportsAction("remove")) return piBlocked(PI_MANUAL_RECOVERY);
      return { ...base, kind: "remove", argv: ["remove", "-l", `npm:${PI_PACKAGE_NAME}`], before: discovery.observed, after: null };
    }
    if (discovery.classification === "matching" && decision !== "adopt") return piBlocked("Adopt the matching Pi local package integration explicitly.");
    if (discovery.classification === "foreign" && decision !== "replace") return piBlocked("Replace the foreign Pi local package integration explicitly.");
    if (discovery.classification === "matching") return { ...base, kind: "adopt", argv: [], before: discovery.observed, after: canonical };
    if (!this.supportsAction("install")) return piBlocked(PI_MANUAL_RECOVERY);
    return { ...base, kind: discovery.classification === "foreign" ? "replace" : "add", argv: ["install", "-l", canonical.packageSpec], before: discovery.observed ?? null, after: canonical };
  }

  async execute(operation, dependencies = {}) {
    if (operation?.blocked || operation?.client !== "pi") throw new Error("Pi operation is blocked.");
    const ensureIgnoreRule = dependencies.ensureIgnoreRule ?? (async () => {});
    const writeOwnership = dependencies.writeOwnership ?? (async () => {});
    if (operation.kind !== "remove") await ensureIgnoreRule();
    if (operation.kind !== "adopt") {
      const runner = dependencies.runCommand;
      const executable = operation.executable ?? dependencies.executable;
      if (typeof runner !== "function" || !executable) throw new Error("Pi command runner is unavailable.");
      try {
        await runner(executable, operation.argv, { cwd: operation.root, shell: false, clientEnv: safeChildEnvironment(dependencies.environment), maxOutputBytes: 16 * 1024, timeoutMs: 60_000 });
      } catch {
        throw new Error("Pi local package action failed; reconcile the project-local package manually.");
      }
      const verified = await this.discover({ root: operation.root, state: dependencies.state });
      const removed = operation.kind === "remove" && verified?.classification === "absent";
      const installed = operation.kind !== "remove" && sameFacts(verified?.observed, operation.canonical);
      if (!removed && !installed) throw new Error("Pi local package post-action verification failed.");
    }
    await writeOwnership(operation.kind === "remove" ? null : operation.canonical);
    return { success: true };
  }
}
