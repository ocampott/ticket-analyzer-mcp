# Shared agent workflow

`ticket-analyzer-mcp` is a standard, client-neutral MCP server. The consuming agent explores the repository and interprets the ticket; the server provides provider data and deterministic structured evidence.

## Install once per machine, set up once per project

`ticket-analyzer-mcp install` registers the server once for the current user, so it works in any project. `ticket-analyzer-mcp setup` stores the provider credentials in each project's ignored `.env`. Run `install` once per machine and `setup` once per project.

For a local checkout, build with `npm ci --ignore-scripts` and `npm run build` and set `PM_MCP` to its absolute path. This is the way to run a development build:

```bash
node "$PM_MCP/bin/pm-mcp.js" install              # once per machine
cd /path/to/consumer-project
node "$PM_MCP/bin/pm-mcp.js" setup --providers trello   # once per project, in an interactive terminal
```

One provider is enough. `install` runs `claude mcp add --scope user ticket-analyzer -- <node> <checkout>/dist/index.js` and/or `codex mcp add ticket-analyzer -- <node> <checkout>/dist/index.js`, never with an `--env` or a secret. The Claude Code plugin (marketplace install or `claude --plugin-dir <checkout>`) already provides the server: for Claude, `install` and the plugin are alternatives, so do not register the same server twice.

For the published distribution instead:

```bash
npm install --global ticket-analyzer-mcp@3.2.0
ticket-analyzer-mcp install
ticket-analyzer-mcp setup
```

Setup writes selected credentials to the ignored project-local `.env`, preserves unrelated keys, and never prints secrets. Users update the central version with `npm update --global ticket-analyzer-mcp` (or `ticket-analyzer-mcp update` for a clean removal and reinstall that leaves project `.env` files alone); reinstall an exact global version to pin it. The alternative `npm install ticket-analyzer-mcp@3.2.0` is isolated to one project.

Setup prints a complete, secret-free plan and asks for one confirmation covering the whole plan, protects the project `.env` before writing it, and stops without rollback if a stage fails.

```bash
ticket-analyzer-mcp setup --dry-run --providers trello,jira
ticket-analyzer-mcp install --dry-run
```

`--dry-run` prints the plan and writes or spawns nothing; `setup --dry-run` needs `--providers` because it never prompts. `--clients`, `--local` and `--configure-clients` were removed from `setup`.

### Machine-wide registration boundary

`install` probes the client first (`claude mcp get`, `codex mcp get --json`). An identical registration is reported and left alone; a different one is refused and the client's own removal command is printed. It never replaces or removes a registration. Claude marketplace and plugin actions, Codex trust, Pi package installation and all `AGENTS.md` changes are manual responsibilities that it never invokes.

Use the direct binary for the standalone server and diagnostics:

```bash
ticket-analyzer-mcp
ticket-analyzer-mcp status
ticket-analyzer-mcp doctor
```

The no-argument command starts the MCP server over stdio. `doctor` checks Node, `.env`, provider completeness, and live connections. `status` checks only local configuration completeness and never calls a provider.

## Environment behavior

The server loads the path in `TICKET_ANALYZER_ENV_FILE`; when unset it uses the `.env` at the project root, found by walking up from the current directory to the nearest ancestor with `.git` (a directory, or a file in a worktree) or, failing that, `package.json`, and `<cwd>/.env` if neither exists. Real environment variables take precedence over file values and are never overwritten. Credentials never belong in Pi, Claude Code, or Codex configuration; the machine-wide registration carries no environment at all.

## Contract

1. Detect the provider from explicit user wording, then identifier format: Jira keys such as `PROJ-123`, numeric Azure DevOps IDs such as `1646`, and other opaque IDs as Trello card IDs. Ask when ambiguous.
2. Fetch all ticket evidence that can affect the work, including comments, child items, checklists, refinement decisions, attachment inventory, and relevant attachment contents. Start with images and text attachments disabled; read every Azure child and never plan from a truncated tree.
3. Use `analyze_ticket` only for deterministic ticket-only supporting evidence. Its hypotheses are repository-unverified and not confirmed requirements, blockers, or estimates; it does not replace the consuming agent's interpretation or implementation plan.
4. Read `.claude/project-context.md` and `.claude/patterns.md` when present as navigation hints only, regardless of age, then inspect the exact relevant source files. Re-read referenced code on every reuse and record actual revision plus dirty/unknown status. Analysis is read-only.
5. Map every requested behavior and restriction to evidence, current implementation, necessary delta, complete plan, and proportional verification. Include Backend, Infra, or other repositories when proven by the ticket or inspected code, not by keyword guesses. Return a concise complete plan with exact paths, dependencies, verification, risks, and size. Azure plans additionally include an estimate by actual work area, justified assumptions, and always include QA.
6. A CACHE WRITE requires explicit bounded cache-only consent for only `.claude/project-context.md` and/or `.claude/patterns.md`, after verifying those paths are ignored; it authorizes no application changes, migrations, comments, or `.gitignore` edits. Analyze permission and cache-write consent are distinct. Cache only verified, reusable repository patterns with exact repository-relative source paths and symbols, actual revision/date, dirty or unknown status, applicability, and limits; never persist raw ticket descriptions, comments, or attachments, credentials or secrets, sensitive ticket or person identifiers, or private external context; never fabricate source references or revisions, and never promote guesses to facts.
7. Wait for explicit implementation confirmation before editing code or posting ticket comments.

The complete necessary change is the goal, not a minimized file count or diff. Natural-language requests are the primary interface. Client slash commands, where available, are compatibility aliases and are not the only route to this workflow.

### Synthetic inspection example

A ticket requests hiding an action bar action for a role. If exact source inspection proves the UI check exists but the corresponding backend endpoint lacks enforcement, the necessary plan includes both Frontend and Backend. If the endpoint already enforces the role, record that as already exists and limit the necessary delta to the UI; if the endpoint cannot be inspected, label the backend inference repository-unverified rather than assuming frontend-only or inventing a blocker. This example is guidance for an analyzer, not a heuristic.
