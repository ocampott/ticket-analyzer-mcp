# Install with OpenAI Codex

## Requirements

Use Node.js 18 or newer. Registration is one command per machine; credentials are written per project by `setup`, which requires a TTY and writes only to the target project's ignored `.env`.

## Register once per machine

Version 3.0.0 is not published on npm yet; until it is, build a checkout (`npm ci --ignore-scripts && npm run build`) and run `node /path/to/pm-mcp/bin/pm-mcp.js` where this guide says `ticket-analyzer-mcp`.

```bash
npm install --global ticket-analyzer-mcp@3.0.0   # once a version with this flow is published
ticket-analyzer-mcp install --clients codex
```

`install` runs `codex mcp add ticket-analyzer -- <node> <path-to>/dist/index.js` against your user configuration (`$CODEX_HOME`, default `~/.codex`). It carries no `--env` and no secret. Because `codex mcp add` silently overwrites an entry with the same name, `install` first checks with `codex mcp get ticket-analyzer --json`: an identical entry is reported as already registered, and a different one is refused with `codex mcp remove ticket-analyzer` printed for you to run yourself. Add `--dry-run` to see the command without running anything. Restart Codex afterwards.

## Set up each project

From the project that should own the credentials:

```bash
ticket-analyzer-mcp setup
```

Select the required providers. Setup prints only the absolute `.env` path, never provider secrets, and does not execute client CLIs or change client settings. The server finds that `.env` by walking up from Codex's working directory to the project root (nearest `.git`, otherwise `package.json`), so a subfolder start works.

### Codex project trust

Codex decides which projects are trusted; this tool never reads or changes trust settings. Trust the project from Codex itself if you want it to read project instructions such as `AGENTS.md`.

To remove the registration later, run `codex mcp remove ticket-analyzer`. Update the central version with `npm update --global ticket-analyzer-mcp`. For a central pin, install an exact version such as `npm install --global ticket-analyzer-mcp@3.0.0`. The project-local alternative, `npm install ticket-analyzer-mcp@3.0.0`, is isolated to that project and is not the recommended central policy. The registration points at an absolute path, so rerun the removal and `install` if that path or your Node version changes.

## Provider fields

- Trello: `TRELLO_API_KEY`, `TRELLO_TOKEN`
- Jira: `JIRA_HOST`, `JIRA_EMAIL`, `JIRA_API_TOKEN`
- Azure DevOps: `AZURE_DEVOPS_ORG`, `AZURE_DEVOPS_PROJECT`, `AZURE_DEVOPS_PAT`

The server loads `TICKET_ANALYZER_ENV_FILE` when set, otherwise the project-root `.env`; real environment variables take precedence. Do not put provider secrets in Codex configuration or shell history.

## Merge the instructions

Merge [`integrations/codex/AGENTS.template.md`](../integrations/codex/AGENTS.template.md) into the target project's existing `AGENTS.md`; preserve local instructions and headings. Do not overwrite local guidance.

## Updates and diagnostics

Restart Codex after updating the package. Use these commands from the project whose `.env` should be checked:

```bash
npm update --global ticket-analyzer-mcp
ticket-analyzer-mcp status
ticket-analyzer-mcp doctor
ticket-analyzer-mcp
```

`status` is local-only. `doctor` may contact providers and reports connection errors without secrets. The no-argument command is the MCP stdio server.
