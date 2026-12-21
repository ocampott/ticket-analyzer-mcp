import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { LOCAL_SERVER_ENTRY } from "./setup-files.js";

export const SERVER_NAME = "ticket-analyzer";
// Claude resolves project and local registrations from the working directory, and they shadow the
// user one. Running the client CLIs from the temp directory keeps the probe about this machine.
export const NEUTRAL_CWD = tmpdir();
const ABSENT = /No MCP server named/i;
const PI_MANUAL_STEP =
  "Pi is not registered by this command. Install its package yourself: pi install npm:ticket-analyzer-mcp (see docs/pi-install.md).";

// Each client is probed with its own CLI before anything is added. Codex replaces an existing
// entry of the same name without complaint, so the probe is what keeps `install` additive.
export const CLIENTS = {
  claude: {
    label: "Claude Code",
    probe: ["mcp", "get", SERVER_NAME],
    add: (node, entry) => ["mcp", "add", "--scope", "user", SERVER_NAME, "--", node, entry],
    parse(stdout) {
      const field = (name) => new RegExp(`^[ \\t]*${name}:[ \\t]*(.*)$`, "m").exec(stdout)?.[1].trim();
      const scope = /^(user|local|project)/i.exec(field("Scope") ?? "")?.[1].toLowerCase();
      return { scope, command: field("Command"), args: [field("Args") ?? ""].filter(Boolean) };
    },
    isOurs: (found) => found.scope === "user",
    removal: (found) => ["mcp", "remove", SERVER_NAME, ...(found.scope ? ["-s", found.scope] : [])],
  },
  codex: {
    label: "OpenAI Codex",
    probe: ["mcp", "get", SERVER_NAME, "--json"],
    add: (node, entry) => ["mcp", "add", SERVER_NAME, "--", node, entry],
    parse(stdout) {
      const transport = JSON.parse(stdout).transport ?? {};
      return { command: transport.command, args: transport.args ?? [] };
    },
    isOurs: () => true,
    removal: () => ["mcp", "remove", SERVER_NAME],
  },
};

// Shared by install and update; `command` only names the command in the error messages.
export function parseClientArgs(args, command = "install") {
  const seen = new Set();
  let clients;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const separator = arg.indexOf("=");
    const name = separator === -1 ? arg : arg.slice(0, separator);
    if (name !== "--clients" && name !== "--dry-run") throw new Error(`Invalid ${command} argument: unknown option`);
    if (seen.has(name)) throw new Error(`Invalid ${command} argument: duplicate ${name}`);
    seen.add(name);
    if (name === "--dry-run") continue;
    const raw = separator === -1 ? args[++index] : arg.slice(separator + 1);
    clients = [...new Set((raw ?? "").split(",").map((value) => value.trim()).filter(Boolean))];
    if (clients.length === 0) throw new Error(`Invalid ${command} argument: --clients needs a comma-separated value`);
    if (clients.some((client) => !Object.hasOwn(CLIENTS, client))) {
      throw new Error(`Invalid ${command} argument: unsupported value for --clients (supported: ${Object.keys(CLIENTS).join(", ")})`);
    }
  }
  return { ...(clients ? { clients } : {}), dryRun: seen.has("--dry-run") };
}

export const parseInstallArgs = (args) => parseClientArgs(args, "install");

// Display only: the child process always receives argv unquoted and without a shell.
const quote = (word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);
export const display = (file, args) => [file, ...args].map(quote).join(" ");

export async function inspect(name, { executable, node, entry, run, env }) {
  const client = CLIENTS[name];
  let stdout;
  try {
    ({ stdout } = await run(executable, client.probe, { env, cwd: NEUTRAL_CWD }));
  } catch (error) {
    if (ABSENT.test(error?.message ?? "")) return { state: "absent" };
    return { state: "error", reason: error?.message ?? String(error) };
  }
  let found;
  try {
    found = client.parse(stdout);
  } catch {
    return { state: "error", reason: "could not read the existing registration" };
  }
  if (client.isOurs(found) && found.command === node && found.args.length === 1 && found.args[0] === entry) return { state: "same", found };
  return { state: "different", found, removal: client.removal(found) };
}

export async function installCommand(options = {}) {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const env = options.env ?? process.env;
  const node = options.node ?? process.execPath;
  const entry = options.entry ?? LOCAL_SERVER_ENTRY;
  const say = (text) => stdout.write(`${text}\n`);
  if (!options.dryRun && typeof options.confirm !== "function" && (!stdin.isTTY || !stdout.isTTY)) {
    say("Install requires interactive input and output, or an explicit confirmation; refusing to mutate from a non-TTY.");
    return 1;
  }
  if (!existsSync(entry)) {
    say(`The server entry ${entry} does not exist. Run npm run build in the checkout first.`);
    return 1;
  }

  let failed = false;
  const targets = [];
  for (const name of options.clients ?? Object.keys(CLIENTS)) {
    const executable = options.resolveExecutable(name, env);
    if (!executable) {
      say(`${name}: not found on PATH; skipped.`);
      if (options.clients) failed = true;
      continue;
    }
    targets.push({ name, executable });
  }
  if (targets.length === 0) {
    say("No supported client (claude, codex) was found on PATH, so nothing was registered. Install one and rerun, use the Claude plugin, or follow docs/pi-install.md for Pi.");
    return 1;
  }
  const run = options.runCommand;
  const context = { node, entry, run, env };

  const pending = [];
  say(`Machine-wide registration of ${SERVER_NAME}: ${node} ${entry}`);
  for (const target of targets) {
    const command = display(target.executable, CLIENTS[target.name].add(node, entry));
    // A dry run starts no child process, so it cannot know the registration state.
    const found = options.dryRun ? { state: "unprobed" } : await inspect(target.name, { ...context, executable: target.executable });
    if (found.state === "same") say(`${target.name}: already registered; nothing to change.`);
    else if (found.state === "different") {
      failed = true;
      say(`${target.name}: a different ${SERVER_NAME} registration exists and was left untouched. Remove it yourself, then rerun install:\n  ${[target.name, ...found.removal].join(" ")}`);
    } else if (found.state === "error") {
      failed = true;
      say(`${target.name}: could not inspect the existing registration (${found.reason}); nothing was changed.`);
    } else {
      say(`${target.name}: add\n  ${command}`);
      pending.push(target);
    }
  }
  say(PI_MANUAL_STEP);

  if (options.dryRun) {
    say("Dry-run: no prompts or child processes were run, so existing registrations were not checked.");
    return failed ? 1 : 0;
  }
  if (pending.length === 0) return failed ? 1 : 0;
  const confirmed = options.confirm
    ? await options.confirm()
    : await options.promptAdapter.confirm({ message: "Run the commands above to register ticket-analyzer for this user?" });
  if (!confirmed) {
    say("Cancelled; nothing was changed.");
    return 1;
  }
  for (const target of pending) {
    try {
      await run(target.executable, CLIENTS[target.name].add(node, entry), { env, cwd: NEUTRAL_CWD });
      const after = await inspect(target.name, { ...context, executable: target.executable });
      if (after.state !== "same") throw new Error("the registration did not read back as expected");
      say(`${target.name}: registered. Restart ${CLIENTS[target.name].label} to load it.`);
    } catch (error) {
      failed = true;
      say(`${target.name}: failed (${error?.message ?? error}).`);
    }
  }
  say("Next: run `ticket-analyzer-mcp setup` once in each project that needs credentials.");
  return failed ? 1 : 0;
}
