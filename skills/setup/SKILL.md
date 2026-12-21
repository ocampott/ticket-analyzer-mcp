---
name: setup
description: "Trigger: /ticket-analyzer:setup. Guide secure project setup using the selected local or published CLI."
license: "NOASSERTION"
metadata:
  author: "ocampott"
  version: "3.0.0"
disable-model-invocation: true
user-invocable: true
---

## Activation Contract

Guide project credential and client registration. This slash command is guidance, not the interactive wizard. Keep installation in the user's hands.

## Hard Rules

- Never ask for, read, print or pass credentials in chat, arguments or MCP configuration. The only environment binding is the absolute `TICKET_ANALYZER_ENV_FILE` path. Real environment variables take precedence.
- Use a separate interactive terminal at the consumer project's root, not the server checkout. Never run the wizard through an agent shell. Do not change trust, approvals, plugins or `AGENTS.md`.
- Do not combine the local project registration with a marketplace installation or `--plugin-dir`: a plugin can start another server. A direct MCP registration provides tools, not slash commands.

## Decision Gates

- Local checkout requested: do not install from npm or use a global CLI. Set `PM_MCP` to the absolute checkout path. Build there with `npm ci --ignore-scripts` and `npm run build`. Then, from the consumer root, show `node "$PM_MCP/bin/pm-mcp.js" setup --local --providers trello --clients claude`. Substitute `jira` or `azure` as needed. One provider is sufficient.
- Published distribution only: if available, `npm install --global ticket-analyzer-mcp@3.0.0`, then `ticket-analyzer-mcp setup`. Update with `npm update --global ticket-analyzer-mcp`; there is no CLI update subcommand. Use `ticket-analyzer-mcp setup --dry-run --providers trello --clients claude` for a read-only preview.
- Existing foreign, tracked or ambiguous registration: stop and explain manual reconciliation. Never remove, replace or adopt it implicitly.

## Execution Steps

1. Explain the selected source: Trello API key and token from `https://trello.com/app-key`; Jira hostname, account email and API token; Azure DevOps organization, project and PAT with Work Items: Read (Read & Write for comments only).
2. Ask the user to enter values only in masked prompts and confirm the redacted plan. Blank keeps a stored value. Setup protects the project `.env` before writing. On failure, report applied and pending steps; there is no automatic rollback.
3. Restart Claude Code in the consumer root, approve the expected project server when prompted and check `/mcp`. Use the same CLI with `status` (local only) or `doctor` (live checks only with consent). No arguments starts stdio, not setup.

## Output Contract

Give only the chosen commands, next manual step and any blockers. Distinguish configuration, registration, user approval and connection. Never claim a successful connection from setup alone.

## References

- [Distribution and other clients](references/distribution.md)
