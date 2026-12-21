import { execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";
import dotenv from "dotenv";
import path from "node:path";
import { lstat as nativeLstat, readFile as nativeReadFile, realpath as nativeRealpath } from "node:fs/promises";
import {
  ENV_PRECEDENCE_WARNING,
  PROVIDER_ENV_VARS,
  atomicTextWrite,
  editProviderEnv,
  prepareAtomicWrite,
  resolveManagedEnvPath,
  validateProjectPath,
} from "./setup-files.js";

const notFound = (error) => error?.code === "ENOENT";
const nativeFilesystem = { lstat: nativeLstat, realpath: nativeRealpath, readFile: nativeReadFile };
const privatePlanInputs = new WeakMap();
// An already redacted value is matched whole so that redacting twice is a no-op.
const SECRET_VALUE_PATTERN = /((?:token|secret|password|api[_-]?key|pat)\s*[=:]\s*)(?:\[redacted\]|"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi;

function redactText(value, secretValues = []) {
  let safe = String(value ?? "");
  for (const secret of [...new Set(secretValues)].filter((item) => typeof item === "string" && item.length > 0).sort((a, b) => b.length - a.length)) {
    safe = safe.replaceAll(secret, "[redacted]");
  }
  return safe.replace(SECRET_VALUE_PATTERN, "$1[redacted]");
}

function redactValue(value, secretValues = []) {
  if (typeof value === "string") return redactText(value, secretValues);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secretValues));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactValue(item, secretValues)]));
}

async function kind(filesystem, target) {
  try {
    const stat = await filesystem.lstat(target);
    return stat.isSymbolicLink?.() ? "symlink" : stat.isDirectory?.() ? "directory" : stat.isFile?.() ? "file" : "other";
  } catch (error) {
    if (notFound(error)) return null;
    throw error;
  }
}

function ancestors(start) {
  const result = [];
  let current = path.resolve(start);
  while (true) {
    result.push(current);
    const parent = path.dirname(current);
    if (parent === current) return result;
    current = parent;
  }
}

export async function resolveProjectRoot(cwd, filesystem = nativeFilesystem) {
  if (!filesystem?.realpath || !filesystem?.lstat) throw new Error("Project-root resolution requires an injected filesystem.");
  const canonicalCwd = await filesystem.realpath(cwd);
  for (const candidate of ancestors(canonicalCwd)) {
    const git = await kind(filesystem, path.join(candidate, ".git"));
    if (git === "directory" || git === "file") return { root: candidate, canonicalRoot: candidate };
  }
  for (const candidate of ancestors(canonicalCwd)) {
    if ((await kind(filesystem, path.join(candidate, "package.json"))) === "file") {
      return { root: candidate, canonicalRoot: candidate };
    }
  }
  throw new Error("Cannot resolve a project root: run setup inside a Git worktree or a project containing package.json.");
}

function canonical(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonical);
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

function stable(value) {
  return JSON.stringify(canonical(value));
}

function digest(value) {
  return crypto.createHash("sha256").update(stable(value)).digest("hex");
}

function freeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freeze(child);
  return Object.freeze(value);
}

function redactedProviderOperation(operation = {}, secretValues = []) {
  const safe = redactValue(operation, secretValues);
  return {
    provider: safe.provider,
    action: safe.action ?? safe.kind ?? "update",
    affectedLines: (safe.affectedLines ?? []).map(({ key, action, before, after }) => ({
      key, action, before, after,
    })),
    redactedDiff: safe.redactedDiff ?? "",
    warning: safe.warning ?? ENV_PRECEDENCE_WARNING,
  };
}

function publicFiles(files = {}, secretValues = []) {
  return Object.fromEntries(Object.entries(files).map(([name, file = {}]) => {
    const safe = redactValue(file, secretValues);
    const result = { path: safe.path, action: safe.action, diff: safe.diff, change: safe.change };
    return [name, Object.fromEntries(Object.entries(result).filter(([, value]) => value !== undefined))];
  }));
}

function publicSnapshots(snapshots = {}) {
  return Object.fromEntries(Object.keys(snapshots).sort().map((key) => [key, digest(snapshots[key])]));
}

function identityInput(input, files, snapshots, providerOperations) {
  return {
    root: input.canonicalRoot ?? input.root,
    selections: input.selections ?? {},
    providerOperations,
    files,
    snapshots,
  };
}

export function computePlanId(plan, secretInputs = [], snapshots) {
  const stored = privatePlanInputs.get(plan);
  const input = stored?.identity ?? {
    root: plan.root,
    selections: plan.selections,
    providerOperations: plan.providerOperations,
    files: plan.files,
    snapshots: snapshots ?? plan.snapshots,
  };
  const identity = snapshots === undefined ? input : { ...input, snapshots };
  const secretDigest = secretInputs.length > 0 ? digest(secretInputs) : stored?.secretDigest ?? digest([]);
  return digest({ identity, secretDigest });
}

export function buildPlan(input = {}) {
  const secretValues = [...new Set(input.secretInputs ?? [])].filter((value) => typeof value === "string" && value.length > 0);
  const providerOperations = (input.providerOperations ?? []).map((operation) => redactedProviderOperation(operation, secretValues));
  const snapshots = input.snapshots ?? {};
  const files = publicFiles(input.files ?? {}, secretValues);
  const operations = (input.operations ?? []).map((operation) => redactValue(operation, secretValues));
  const identity = identityInput(input, input.files ?? {}, snapshots, providerOperations);
  const plan = {
    version: 1,
    root: input.canonicalRoot ?? input.root,
    envPath: input.envPath ?? (input.root ? resolveManagedEnvPath(input.root) : undefined),
    selections: input.selections ?? { providers: [] },
    providerOperations,
    files,
    operations,
    snapshots: publicSnapshots(snapshots),
    planId: "",
  };
  const secretDigest = digest(secretValues);
  plan.planId = digest({ identity, secretDigest });
  privatePlanInputs.set(plan, { identity, secretDigest, snapshots, secretValues });
  return freeze(plan);
}

function display(value) {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}

export function renderPlan(plan) {
  const lines = ["Project credential setup plan", `Project root: ${plan.root}`, `Plan ID: ${plan.planId}`];
  const providers = plan.selections?.providers ?? [];
  lines.push(`Selected providers: ${providers.length ? providers.join(", ") : "none"}`);
  for (const operation of plan.providerOperations ?? []) {
    lines.push(`Provider ${operation.provider}: ${operation.action}`);
    if (operation.redactedDiff) lines.push(operation.redactedDiff);
    for (const line of operation.affectedLines ?? []) lines.push(`  ${line.action} ${line.key}: ${line.before ?? "(absent)"} -> ${line.after ?? "(absent)"}`);
    if (operation.warning) lines.push(`  ${operation.warning}`);
  }
  for (const [name, file] of Object.entries(plan.files ?? {})) {
    lines.push(`File ${name}: ${file.path}`);
    if (file.diff) lines.push(file.diff);
    if (file.change) lines.push(display(file.change));
  }
  if (plan.operations?.length) lines.push(`Operations: ${plan.operations.map((operation) => operation.id ?? "operation").join(" -> ")}`);
  lines.push("No provider credential values are displayed or persisted.");
  return lines.join("\n");
}

function currentSnapshotMatches(plan, current, expected = plan.snapshots) {
  if (!current) return true;
  if (current.planId && current.planId !== plan.planId) return false;
  if (current.root && current.root !== plan.root) return false;
  return stable(publicSnapshots(current)) === stable(expected);
}

function failureMessage(error, secretValues = []) {
  const details = error instanceof Error
    ? [error.message, error.stdout, error.stderr, error.output]
    : [error?.message, error?.stdout, error?.stderr, error?.output, error];
  return details.filter((detail) => detail !== undefined && detail !== null).map((detail) => redactText(detail, secretValues)).join(" | ");
}

function operationId(operation) {
  return operation.id ?? "operation";
}

function operationFingerprint(operation) {
  return stable({ ...operation, execute: undefined });
}

async function replan(currentPlan, reason, completed, dependencies) {
  if (typeof dependencies.replan !== "function") return null;
  const nextPlan = await dependencies.replan(currentPlan, { reason, completed: [...completed] });
  if (!nextPlan || nextPlan === currentPlan) return null;
  await dependencies.renderPlan?.(nextPlan);
  return nextPlan;
}

export async function executePlan(initialPlan, dependencies = {}) {
  const initialPrivate = privatePlanInputs.get(initialPlan);
  let plan = initialPlan;
  let operations = plan.operations ?? [];
  let index = 0;
  let confirmationNeeded = true;
  let replans = 0;
  const completed = [];
  const completedOperations = new Map();
  const maxReplans = dependencies.maxReplans ?? 3;

  while (true) {
    if (confirmationNeeded) {
      const current = await dependencies.current?.();
      if (!currentSnapshotMatches(plan, current)) {
        if (replans >= maxReplans) {
          return { status: "invalidated", reason: "Setup plan is stale because a selected input changed; a new plan and confirmation are required.", completed, failed: null, unattempted: operations.slice(index).map(operationId) };
        }
        const nextPlan = await replan(plan, "Setup plan is stale because a selected input changed.", completed, dependencies);
        if (!nextPlan) {
          return { status: "invalidated", reason: "Setup plan is stale because a selected input changed; a new plan and confirmation are required.", completed, failed: null, unattempted: operations.slice(index).map(operationId) };
        }
        plan = nextPlan;
        operations = plan.operations ?? [];
        index = 0;
        replans += 1;
        continue;
      }
      const confirmed = dependencies.confirm ? await dependencies.confirm(plan) : true;
      if (!confirmed) return { status: "cancelled", completed, failed: null, unattempted: operations.slice(index).map(operationId) };
      confirmationNeeded = false;
    }

    let expected = plan.snapshots;
    for (; index < operations.length; index += 1) {
      const current = await dependencies.current?.();
      if (!currentSnapshotMatches(plan, current, expected)) {
        if (replans >= maxReplans) {
          return { status: "invalidated", reason: "Setup plan changed before execution; confirmation is no longer valid.", completed, failed: null, unattempted: operations.slice(index).map(operationId) };
        }
        const nextPlan = await replan(plan, "Setup plan changed before execution; confirmation is no longer valid.", completed, dependencies);
        if (!nextPlan) {
          return { status: "invalidated", reason: "Setup plan changed before execution; confirmation is no longer valid.", completed, failed: null, unattempted: operations.slice(index).map(operationId) };
        }
        plan = nextPlan;
        operations = plan.operations ?? [];
        index = 0;
        replans += 1;
        confirmationNeeded = true;
        break;
      }
      const operation = operations[index];
      const id = operationId(operation);
      if (completedOperations.get(id) === operationFingerprint(operation)) continue;
      try {
        if (typeof dependencies.executeOperation === "function") await dependencies.executeOperation(operation, plan);
        else if (typeof operation.execute === "function") {
          // Only advance to the exact bytes computed by a successful write. Never
          // refresh from disk here: that would silently accept unrelated edits.
          await operation.execute(plan, (written) => {
            expected = { ...expected, ...publicSnapshots(written) };
          });
        }
        completed.push(id);
        completedOperations.set(id, operationFingerprint(operation));
      } catch (error) {
        const secretValues = [...new Set([
          ...(initialPrivate?.secretValues ?? []),
          ...(privatePlanInputs.get(plan)?.secretValues ?? []),
        ])];
        return {
          status: "failed",
          completed,
          failed: { id, reason: failureMessage(error, secretValues) },
          unattempted: operations.slice(index + 1).map(operationId),
          rollback: "not attempted",
        };
      }
    }
    if (index < operations.length) continue;
    return { status: "completed", completed, failed: null, unattempted: [] };
  }
}

function writeOutput(stdout, text) {
  stdout.write(`${text}\n`);
}

// A stopped run must state exactly what the project now carries, because nothing is undone
// for the caller: every completed stage stays applied.
function renderRemainingState(result) {
  const lines = [`Setup stopped: ${result.reason ?? result.failed?.reason ?? result.status}.`];
  lines.push(`Completed: ${result.completed.join(", ") || "none"}.`);
  if (result.failed) lines.push(`Failed: ${result.failed.id} — ${result.failed.reason}`);
  lines.push(`Unattempted: ${result.unattempted.join(", ") || "none"}.`);
  lines.push("There is no automatic rollback; the completed stages above remain applied.");
  return lines.join("\n");
}

const git = promisify(execFile);

async function protectFiles(root, before, filesystem, files) {
  const inGit = ["file", "directory"].includes(await kind(filesystem, path.join(root, ".git")));
  const runGit = async (...args) => {
    try {
      return await git("git", ["-c", "core.fsmonitor=false", ...args], {
        cwd: root, timeout: 5000, env: { PATH: process.env.PATH, HOME: process.env.HOME },
      });
    } catch {
      throw new Error("Cannot verify local file protection. Check Git and the project ignore rules before retrying setup.");
    }
  };
  if (inGit && (await runGit("ls-files", "--cached", "--", ...files)).stdout) {
    throw new Error("Refusing to write tracked project files. Review the Git index and rotate any exposed credentials before retrying setup.");
  }
  const content = before ?? "";
  const lines = new Set(content.split(/\r?\n/));
  const missing = files.filter((name) => !lines.has(name) && !lines.has("/" + name));
  let after = before;
  if (missing.length) {
    const eol = content.includes("\r\n") ? "\r\n" : "\n";
    after = content + (content && !content.endsWith("\n") ? eol : "") + missing.map((name) => "/" + name + eol).join("");
    await atomicTextWrite({ root, target: path.join(root, ".gitignore"), before, after, filesystem, mode: 0o644 });
  }
  if (inGit) {
    for (const file of files) await runGit("check-ignore", "-q", "--", file);
  }
  return after;
}

export async function setupCommand(options = {}) {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const prompt = options.promptAdapter ?? {};
  if (!options.dryRun && typeof options.confirm !== "function" && (!stdin.isTTY || !stdout.isTTY)) {
    writeOutput(stdout, "Setup requires interactive input and output, or explicit inputs; refusing to mutate from a non-TTY.");
    return 1;
  }
  if (options.plan) {
    writeOutput(stdout, renderPlan(options.plan));
    if (options.dryRun) {
      writeOutput(stdout, "Dry-run: no prompts or writes are executed.");
      return 0;
    }
    const result = await executePlan(options.plan, {
      confirm: options.confirm ?? (async (plan) => prompt.confirm?.({ message: `Apply the complete setup plan ${plan.planId}?` }) ?? false),
      current: options.current,
      replan: options.replan,
      renderPlan: async (plan) => writeOutput(stdout, renderPlan(plan)),
      executeOperation: options.executeOperation,
    });
    if (result.status !== "completed") writeOutput(stdout, `Setup stopped: ${result.reason ?? result.failed?.reason ?? result.status}.`);
    return result.status === "completed" ? 0 : 1;
  }

  const cwd = options.cwd ?? process.cwd();
  const filesystem = options.filesystem ?? nativeFilesystem;
  let project;
  try {
    project = await resolveProjectRoot(cwd, filesystem);
  } catch (error) {
    writeOutput(stdout, error.message);
    return 1;
  }
  const root = project.canonicalRoot;
  if (options.dryRun && !options.selections?.providers) {
    writeOutput(stdout, "Dry-run requires an explicit provider selection; no prompts or mutations were performed.");
    return 1;
  }
  const selectedProviders = options.selections?.providers ?? (await prompt.providers?.() ?? []);
  const providers = [...new Set(selectedProviders)].filter(Boolean);
  const envPath = resolveManagedEnvPath(root);
  const env = options.environment ?? options.env ?? process.env;
  const override = env.TICKET_ANALYZER_ENV_FILE?.trim();
  if (override && path.resolve(cwd, override) !== envPath) {
    writeOutput(stdout, "Unset TICKET_ANALYZER_ENV_FILE or point it at this project's .env before running setup.");
    return 1;
  }
  if (providers.length && !options.dryRun && prompt.password) {
    writeOutput(stdout, "Enter credentials only in these masked prompts. Press Enter to keep an existing project value.");
  }
  const providerValues = {};
  const secretInputs = [];
  for (const provider of providers) {
    const values = {};
    const suppliedValues = options.providerValues?.[provider] ?? {};
    for (const key of PROVIDER_ENV_VARS[provider] ?? []) {
      const value = suppliedValues[key] ?? (options.dryRun ? undefined : await prompt.password?.({ message: `${key}: ` }) ?? await prompt.input?.({ message: `${key}: ` }));
      if (value?.trim()) { values[key] = value.trim(); secretInputs.push(value.trim()); }
    }
    providerValues[provider] = values;
  }
  const readOptional = async (target) => {
    await validateProjectPath(root, target, filesystem);
    try { return String(await (filesystem.readFile ?? nativeReadFile)(target, "utf8")); }
    catch (error) { if (!notFound(error)) throw error; return null; }
  };
  const readIgnore = () => readOptional(path.join(root, ".gitignore"));
  const writeEnvFile = options.writeEnvFile ?? (async (preparation, ignoreBefore) => {
    const ignoreAfter = await protectFiles(root, ignoreBefore, filesystem, [".env", path.basename(preparation.tempPath)]);
    await atomicTextWrite({ root, target: preparation.target, before: preparation.expected, after: preparation.content, filesystem, tempPath: preparation.tempPath, mode: 0o600 });
    return ignoreAfter;
  });
  const makePlan = async () => {
    const envBefore = await readOptional(envPath);
    const providerOperations = [];
    let envDraft = envBefore ?? "";
    let envPreparation = null;
    for (const provider of providers) {
      const values = providerValues[provider] ?? {};
      const edit = editProviderEnv(envDraft, { provider, updates: values });
      if (!edit.safe) { providerOperations.push({ provider, action: "blocked", redactedDiff: edit.reason }); continue; }
      if (Object.keys(values).length) {
        // Each provider edits the previous draft to produce a single atomic write.
        providerOperations.push({ provider, action: "update", ...edit });
        envPreparation = await prepareAtomicWrite({ root, target: envPath, before: envBefore, editResult: edit, existing: envBefore !== null, filesystem });
        envDraft = envPreparation.content;
      }
    }
    const configured = dotenv.parse(envDraft);
    const missing = providers.flatMap((provider) => PROVIDER_ENV_VARS[provider].filter((key) => !configured[key]?.trim()));
    const invalid = providerOperations.filter((op) => op.action === "blocked");
    if (!options.dryRun && (missing.length || invalid.length)) {
      if (missing.length) writeOutput(stdout, `Missing required project values: ${missing.join(", ")}. Rerun setup to provide them.`);
      for (const op of invalid) writeOutput(stdout, op.redactedDiff);
      return null;
    }
    const ignoreBefore = await readIgnore();
    const keepEnv = !envPreparation && envBefore !== null && providers.length > 0;
    const stages = (envPreparation || keepEnv) ? [{ id: "providers", execute: async (_, advance) => {
      if (keepEnv) {
        advance({ ignore: await protectFiles(root, ignoreBefore, filesystem, [".env"]) });
        return;
      }
      const after = await writeEnvFile(envPreparation, ignoreBefore);
      if (!options.writeEnvFile) advance({ env: envPreparation.content, ignore: after });
    } }] : [];
    return buildPlan({
      root,
      envPath,
      selections: { providers },
      providerOperations,
      files: {
        env: { path: envPath, diff: providerOperations.map((operation) => operation.redactedDiff).filter(Boolean).join("\\n") },
        ...((envPreparation || keepEnv) ? { ignore: {
          path: path.join(root, ".gitignore"),
          change: [envPreparation && "Protect .env and its temporary file.", keepEnv && "Verify .env is ignored."].filter(Boolean).join(" "),
        } } : {}),
      },
      snapshots: { env: envBefore, ignore: ignoreBefore, selections: { providers } },
      secretInputs,
      operations: options.operations ?? stages,
    });
  };
  let plan = await makePlan();
  if (!plan) return 1;
  writeOutput(stdout, renderPlan(plan));
  if (options.dryRun) {
    writeOutput(stdout, "Dry-run: no prompts, writes, or child processes. Git tracking is verified when applying.");
    return 0;
  }
  const result = await executePlan(plan, {
    confirm: options.confirm ?? (async (currentPlan) => prompt.confirm?.({ message: `Apply the complete setup plan ${currentPlan.planId}?` }) ?? false),
    current: options.current ?? (async () => ({ env: await readOptional(envPath), ignore: await readIgnore(), selections: { providers } })),
    replan: options.replan ?? (async () => {
      const next = await makePlan();
      if (!next) return null;
      plan = next;
      return next;
    }),
    renderPlan: async (currentPlan) => writeOutput(stdout, renderPlan(currentPlan)),
    executeOperation: options.executeOperation,
  });
  if (result.status !== "completed") writeOutput(stdout, renderRemainingState(result));
  else {
    writeOutput(stdout, `Setup completed: ${result.completed.join(", ") || "nothing to apply"}.`);
    writeOutput(stdout, "Next: run `ticket-analyzer-mcp install` once per machine to register the server with your clients (not needed if you use the Claude plugin).");
  }
  prompt.close?.();
  return result.status === "completed" ? 0 : 1;
}
