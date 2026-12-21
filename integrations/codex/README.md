# OpenAI Codex setup

`ticket-analyzer-mcp` supports Codex through the standard MCP interface. This directory contains the Codex instruction adapter.

## Central npm CLI

Install one machine-wide published version:

```bash
npm install --global ticket-analyzer-mcp@3.0.0
```

Register the server once per machine:

```bash
ticket-analyzer-mcp install --clients codex
```

Then, from each target project, run the published setup wizard:

```bash
ticket-analyzer-mcp setup
```

Choose the required providers and enter their credentials. The wizard writes secrets only to the ignored project-local `.env` and does not execute client CLIs. `install` runs `codex mcp add ticket-analyzer -- <node> <path-to>/dist/index.js` with no `--env` and no secret, after checking that no different `ticket-analyzer` entry exists (Codex would silently overwrite it). Use `ticket-analyzer-mcp install --dry-run` to preview it and `codex mcp remove ticket-analyzer` to remove a registration. Version 3.0.0 is not yet published on npm; until it is, run these commands from a built checkout with `node /path/to/pm-mcp/bin/pm-mcp.js`. See [docs/codex-install.md](../../docs/codex-install.md) for details.

Restart Codex after registering the server or updating the package. Update the central version with `npm update --global ticket-analyzer-mcp`; an exact global install such as `npm install --global ticket-analyzer-mcp@3.0.0` pins it. The project-local alternative `npm install ticket-analyzer-mcp@3.0.0` is isolated to that project.

## Merge the instructions

Merge `AGENTS.template.md` into the target project's existing `AGENTS.md`. Preserve existing instructions and headings; append or integrate the ticket-analysis section rather than replacing it. If the project has no `AGENTS.md`, copy the template as the initial file.

The template is an adapter snapshot. Keep its instruction contract aligned with the repository root `AGENTS.md`; update server installation separately through the machine-wide npm package.

## Provider fields

- Trello: `TRELLO_API_KEY`, `TRELLO_TOKEN`
- Jira: `JIRA_HOST`, `JIRA_EMAIL`, `JIRA_API_TOKEN`
- Azure DevOps: `AZURE_DEVOPS_ORG`, `AZURE_DEVOPS_PROJECT`, `AZURE_DEVOPS_PAT`

The server loads `TICKET_ANALYZER_ENV_FILE` when set, otherwise the project-root `.env` found by walking up from the working directory. Real environment variables take precedence. Azure DevOps requires a PAT with minimum `Work Items: Read`; `Work Items: Read & Write` is needed only for comments.

## Use and diagnostics

Ask Codex naturally, for example:

```text
Analyze Azure DevOps ticket 1646 and make an implementation plan.
```

The agent fetches and explores first, then waits for explicit confirmation before editing code or posting comments. For diagnostics, use the global CLI:

```bash
npm update --global ticket-analyzer-mcp
ticket-analyzer-mcp status
ticket-analyzer-mcp doctor
ticket-analyzer-mcp
```
