# Install with Pi

The published Pi package includes an extension that starts the MCP server and exposes the server's discovered tools to Pi.

> **Security:** Pi packages run with full system access. Review this package's extension and skills before installing or enabling it.

## Central npm CLI

Version 3.0.0 is not published on npm yet (the latest published version is 2.3.1, which predates this flow). Until a version with this flow is published, the commands below need a checkout built with `npm run build`, run as `node /path/to/pm-mcp/bin/pm-mcp.js`.

The setup, diagnostics, and standalone server CLI use one machine-wide npm version once it is published:

```bash
npm install --global ticket-analyzer-mcp@3.0.0
ticket-analyzer-mcp setup
ticket-analyzer-mcp status
ticket-analyzer-mcp doctor
ticket-analyzer-mcp
```

Update that central CLI version with:

```bash
npm update --global ticket-analyzer-mcp
```

For a central version pin, install an exact version such as `npm install --global ticket-analyzer-mcp@3.0.0`. The alternative `npm install ticket-analyzer-mcp@3.0.0` is isolated to one project and is not the recommended central policy.

Setup writes credentials to the project-local `.env`; it does not modify Pi settings, execute client commands, or print secrets. The server loads `TICKET_ANALYZER_ENV_FILE` when set, otherwise the project-root `.env` (found by walking up from the current directory to the nearest `.git` or `package.json`); real environment variables take precedence.

### Pi stays manual

`ticket-analyzer-mcp install` registers Claude Code and Codex only. Pi has no version-pinned contract proving which Pi commands are safe to run, so `install` prints a reminder and changes nothing for Pi. Install the package yourself, as described below, then run `ticket-analyzer-mcp setup` in each project.

Pi has no registration-level environment binding. The extension starts the server with Pi's working directory and forwards `TICKET_ANALYZER_ENV_FILE` only when Pi already supplied one. Otherwise the server walks up from that directory to the project root (nearest `.git`, otherwise `package.json`), so Pi, `setup`, `status` and the other clients all read the same project-root `.env`, even when Pi is opened in a subfolder.

## Pi package

Pi is managed by Pi, not by the npm global CLI. Once a version with this flow is published on npm (3.0.0 is not yet), install the package with its exact aligned version:

```bash
pi install -l npm:ticket-analyzer-mcp@3.0.0
```

Update the Pi package separately, then restart or reload Pi:

```bash
pi update npm:ticket-analyzer-mcp
```

Pi installation and update commands must use the published `npm:` package spec. Do not install this package from a checkout or filesystem path.

## Provider fields

- Trello: `TRELLO_API_KEY`, `TRELLO_TOKEN`
- Jira: `JIRA_HOST`, `JIRA_EMAIL`, `JIRA_API_TOKEN`
- Azure DevOps: `AZURE_DEVOPS_ORG`, `AZURE_DEVOPS_PROJECT`, `AZURE_DEVOPS_PAT`

Azure DevOps needs `Work Items: Read`; `Work Items: Read & Write` is needed only for comments. Do not put real credentials in `.pi/settings.json`, a committed shell script, or a session transcript.

## Use

After installation, ask Pi naturally or call tools such as `get_azure_work_item`, `search_jira_issues`, `get_status`, and `analyze_ticket`. Read-only tools run directly; comment-writing tools require interactive confirmation.
