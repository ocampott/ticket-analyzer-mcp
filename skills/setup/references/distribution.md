# Published distribution only

These are independent alternatives, not additional steps for local Claude setup. Do not run them on the user's behalf.

- Pin a central version with `npm install --global ticket-analyzer-mcp@3.0.0` when that version is published. Without `--global`, npm installs into a single project.
- Use `--providers` and `--clients` with comma-separated values; supply both for a noninteractive preview. The old `--configure-clients` alias has no effect. Uncheck all clients to configure credentials only. A blocked client does not authorize changes to it; other selected clients can still apply. Client processes receive a limited environment. Windows requires direct executables, not `.cmd` or `.bat` shims.
- For a separate Claude plugin installation instead of project registration, use `claude plugin marketplace add ocampott/ticket-analyzer-mcp` then `claude plugin install ticket-analyzer@ticket-analyzer-mcp`. Update with `claude plugin marketplace update ticket-analyzer-mcp` and `claude plugin update ticket-analyzer@ticket-analyzer-mcp`. Restart Claude Code.
- Codex: review project trust in Codex itself. For manual registration use `codex mcp add ticket-analyzer --env TICKET_ANALYZER_ENV_FILE=/absolute/path/to/project/.env -- ticket-analyzer-mcp`. Restart Codex.
- Pi: setup has no pinned safe action contract. Review the package before installing with `pi install -l npm:ticket-analyzer-mcp@3.0.0`. Pi packages have full system access. Update with `pi update npm:ticket-analyzer-mcp`, then reload Pi.
