---
name: setup
description: "Trigger: /ticket-analyzer:setup. Guide the one-time machine install and the per-project credential setup."
license: "NOASSERTION"
metadata:
  author: "ocampott"
  version: "3.0.0"
disable-model-invocation: true
user-invocable: true
---

## Activation Contract

Guide the one-time machine-wide registration (`install`) and the per-project credential setup (`setup`). This slash command is guidance, not the interactive wizard. Keep installation in the user's hands.

## Hard Rules

- Never ask for, read, print or pass credentials in chat, arguments or MCP configuration. The machine-wide registration carries no environment and no secret; real environment variables take precedence over the project `.env`.
- Run `setup` in a separate interactive terminal at the consumer project's root, not the server checkout. Never run the wizard through an agent shell. Do not change trust, approvals, plugins or `AGENTS.md`.
- For Claude Code, `install` and the plugin are alternatives: a plugin installation (marketplace or `--plugin-dir`) already provides the server, so do not also run `install --clients claude`. A direct MCP registration provides tools, not slash commands.

## Decision Gates

- Local checkout requested: do not install from npm or use a global CLI. Set `PM_MCP` to the absolute checkout path. Build there with `npm ci --ignore-scripts` and `npm run build`. Then show `node "$PM_MCP/bin/pm-mcp.js" install` once per machine, and from the consumer root `node "$PM_MCP/bin/pm-mcp.js" setup --providers trello` once per project. Substitute `jira` or `azure` as needed. One provider is sufficient. Add `--clients claude` or `--clients codex` to `install` to limit it.
- Published distribution only: version 3.0.0 is not on npm yet (2.3.1 is the latest published and predates this flow). When a version with this flow is published: `npm install --global ticket-analyzer-mcp@3.0.0`, `ticket-analyzer-mcp install`, then `ticket-analyzer-mcp setup` in each project. Update with `npm update --global ticket-analyzer-mcp`; there is no CLI update subcommand. Use `ticket-analyzer-mcp install --dry-run` or `ticket-analyzer-mcp setup --dry-run --providers trello` for a read-only preview.
- Existing different registration: `install` refuses and prints the client's own removal command. Stop and explain; never remove, replace or adopt it implicitly. Removed flags (`--clients`, `--local`, `--configure-clients` on `setup`) now belong to `install`.

## Execution Steps

1. Explain the selected source: Trello API key and token from `https://trello.com/app-key`; Jira hostname, account email and API token; Azure DevOps organization, project and PAT with Work Items: Read (Read & Write for comments only).
2. Ask the user to run `install` once (it prints the exact client commands and asks one confirmation), then `setup` in the project, entering values only in masked prompts and confirming the redacted plan. Blank keeps a stored value. Setup protects the project `.env` before writing. On failure, report applied and pending steps; there is no automatic rollback.
3. Restart the client (Claude Code or Codex) in the consumer root and check `/mcp`. The server finds the project `.env` from any subfolder. Use the same CLI with `status` (local only) or `doctor` (live checks only with consent). No arguments starts stdio, not setup.

## Output Contract

Give only the chosen commands, next manual step and any blockers. Distinguish credentials, registration and connection. Never claim a successful connection from setup alone.

## References

- [Distribution and other clients](references/distribution.md)
