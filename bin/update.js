import { accessSync, constants as fsConstants, lstatSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { CLIENTS, NEUTRAL_CWD, SERVER_NAME, display, inspect, installCommand, parseClientArgs } from "./install.js";
import { isSecretKey } from "./setup-files.js";

const PACKAGE = "ticket-analyzer-mcp";
const UNINSTALL = ["uninstall", "--global", PACKAGE];
const INSTALL = ["install", "--global", `${PACKAGE}@latest`];
const MANUAL_REINSTALL = `npm install --global ${PACKAGE}@latest`;
const MANUAL_COMMANDS = `  npm uninstall --global ${PACKAGE}\n  ${MANUAL_REINSTALL}`;

export const parseUpdateArgs = (args) => parseClientArgs(args, "update");

// npm keeps everything else (npm_config_*, proxies, PATH) because a registry behind a proxy needs it.
function npmEnvironment(env) {
  return Object.fromEntries(Object.entries(env).filter(([key, value]) => typeof value === "string" && !isSecretKey(key)));
}

// A missing folder is fine: npm creates it. Only a folder that exists and refuses writes blocks the run.
function isWritable(directory) {
  try {
    accessSync(directory, fsConstants.W_OK);
    return true;
  } catch (error) {
    return error?.code === "ENOENT";
  }
}

function isLink(target) {
  try {
    return lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

export async function updateCommand(options = {}) {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const env = options.env ?? process.env;
  const say = (text) => stdout.write(`${text}\n`);
  if (!options.dryRun && typeof options.confirm !== "function" && (!stdin.isTTY || !stdout.isTTY)) {
    say("Update requires interactive input and output, or an explicit confirmation; refusing to mutate from a non-TTY.");
    return 1;
  }

  const clientNames = options.clients ?? Object.keys(CLIENTS);
  const found = [];
  for (const name of clientNames) {
    const executable = options.resolveExecutable(name, env);
    if (executable) found.push({ name, executable });
    else say(`${name}: not found on PATH; skipped.`);
  }
  const removalLine = (target, args) => `  ${display(target.executable, args)}`;
  const installedLine = options.installedVersion ? `Installed version: ${options.installedVersion}` : null;

  if (options.dryRun) {
    // A dry run starts no child process, so it cannot know the latest version or the registrations.
    if (installedLine) say(installedLine);
    say(`Plan: remove the existing ${SERVER_NAME} registration of each client found, then:`);
    for (const target of found) say(removalLine(target, CLIENTS[target.name].removal({ scope: "user" })));
    say(`  npm ${UNINSTALL.join(" ")}\n  npm ${INSTALL.join(" ")}`);
    say(`Then ${SERVER_NAME} is registered again for: ${found.map((target) => target.name).join(", ") || "no client (none found on PATH)"}.`);
    say("Project .env files are not touched.");
    say("Dry-run: no prompts or child processes were run, so the latest version and existing registrations were not checked.");
    return 0;
  }

  // ponytail: resolveExecutable only finds `.exe` on Windows, so `npm.cmd` ends here; add a shell-free .cmd path if that matters.
  const npm = options.resolveExecutable("npm", env);
  if (!npm) {
    say(`npm was not found on PATH, so nothing was changed. Update manually:\n${MANUAL_COMMANDS}`);
    return 1;
  }
  const run = options.runCommand;
  // A global install on a slow link outlasts the 60 s default meant for client CLIs, and a kill
  // halfway would leave the package half written.
  const npmOptions = { env: npmEnvironment(env), cwd: NEUTRAL_CWD, passthroughEnv: true, timeoutMs: 600_000 };
  let latest;
  let root;
  try {
    latest = (await run(npm, ["view", `${PACKAGE}@latest`, "version"], npmOptions)).stdout.trim();
    root = (await run(npm, ["root", "--global"], npmOptions)).stdout.trim();
    if (!latest || !root) throw new Error("empty answer");
  } catch (error) {
    say(`The npm registry or npm itself could not be reached (${error?.message ?? error}); nothing was changed.`);
    return 1;
  }
  // Checked before any removal, so a permission error cannot leave the clients unregistered.
  if (!isWritable(root)) {
    say(`The global npm folder ${root} is not writable by this user, so nothing was changed. Update manually with the permissions you use for global installs:\n${MANUAL_COMMANDS}\n  ${PACKAGE} install`);
    return 1;
  }

  const removals = [];
  // A client whose registration is left alone is not registered again: install would refuse it.
  const again = [];
  for (const target of found) {
    const result = await inspect(target.name, { executable: target.executable, node: options.node ?? process.execPath, entry: "", run, env });
    if (result.state === "error") {
      say(`${target.name}: could not inspect the existing registration (${result.reason}); nothing was changed.`);
      return 1;
    }
    if (result.state !== "absent" && !CLIENTS[target.name].isOurs(result.found)) {
      say(`${target.name}: the ${SERVER_NAME} registration is at another scope (${result.found.scope ?? "unknown"}); it is left alone and not registered again.`);
      continue;
    }
    again.push(target);
    if (result.state !== "absent") removals.push({ target, args: CLIENTS[target.name].removal(result.found) });
  }

  if (installedLine) say(installedLine);
  say(`Version to install: ${latest}`);
  say("Commands to run:");
  for (const { target, args } of removals) say(removalLine(target, args));
  say(`  ${display("npm", UNINSTALL)}\n  ${display("npm", INSTALL)}`);
  say(`Afterwards ${SERVER_NAME} is registered again for: ${again.map((target) => target.name).join(", ") || "no client"}.`);
  say("Project .env files are not touched.");
  const packageDir = path.join(root, PACKAGE);
  if (isLink(packageDir)) {
    say(`Notice: the global command is a link to a local checkout. Update replaces that link with the published package; the checkout itself is not touched.`);
  }

  const confirmed = options.confirm
    ? await options.confirm()
    : await options.promptAdapter.confirm({ message: "Run the commands above to remove and reinstall ticket-analyzer?" });
  if (!confirmed) {
    say("Cancelled; nothing was changed.");
    return 1;
  }

  const done = [];
  const fail = async (what, error, recovery) => {
    say(`${what} failed (${error?.message ?? error}).`);
    say(done.length ? `Already done: ${done.join("; ")}.` : "Nothing had been changed yet.");
    say(`To recover, run:\n${recovery}`);
    return 1;
  };
  for (const { target, args } of removals) {
    try {
      await run(target.executable, args, { env, cwd: NEUTRAL_CWD });
      done.push(`removed the ${target.name} registration`);
    } catch (error) {
      return fail(`${target.name} removal`, error, `${removalLine(target, args)}\n  ${PACKAGE} update`);
    }
  }
  try {
    await run(npm, UNINSTALL, npmOptions);
    done.push(`uninstalled the global ${PACKAGE}`);
  } catch (error) {
    return fail("npm uninstall", error, `  npm ${UNINSTALL.join(" ")}\n  ${MANUAL_REINSTALL}\n  ${PACKAGE} install`);
  }
  try {
    await run(npm, INSTALL, npmOptions);
  } catch (error) {
    return fail("npm install", error, `  ${MANUAL_REINSTALL}\n  ${PACKAGE} install`);
  }
  done.push(`installed ${PACKAGE}@${latest}`);

  let code = 0;
  if (again.length === 0) say("No client was registered again.");
  else {
    code = await installCommand({
      ...options,
      dryRun: false,
      clients: again.map((target) => target.name),
      entry: path.join(packageDir, "dist", "index.js"),
      confirm: async () => true,
    });
    if (code !== 0) say(`Registration did not complete. Fix the issue above and run: ${PACKAGE} install`);
  }
  say(`Installed ${PACKAGE} ${latest}. Restart your clients to load it.`);
  return code;
}
