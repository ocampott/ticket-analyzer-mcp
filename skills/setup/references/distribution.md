# Published distribution only

These are independent alternatives, not additional steps for a local checkout. Do not run them on the user's behalf.

- Pin a central version with `npm install --global ticket-analyzer-mcp@3.1.0` Without `--global`, npm installs into a single project.
- Register clients once per machine with `ticket-analyzer-mcp install` (`--clients claude,codex` to limit, `--dry-run` to preview), then store credentials in each project with `ticket-analyzer-mcp setup`. `setup` no longer accepts `--clients`, `--local` or `--configure-clients`. `install` registers at user scope with each client's own CLI, never replaces a different existing registration, and runs client processes with a limited environment. Windows requires direct executables, not `.cmd` or `.bat` shims.
- For a Claude plugin installation instead of `install --clients claude`, use `claude plugin marketplace add ocampott/ticket-analyzer-mcp` then `claude plugin install ticket-analyzer@ticket-analyzer-mcp`. From a checkout, `claude --plugin-dir <checkout>` loads it for one session. Update with `claude plugin marketplace update ticket-analyzer-mcp` and `claude plugin update ticket-analyzer@ticket-analyzer-mcp`. Restart Claude Code. Do not combine the plugin with `install` for Claude.
- Codex: `install` runs `codex mcp add ticket-analyzer -- <node> <path-to>/dist/index.js`; remove with `codex mcp remove ticket-analyzer`. Restart Codex.
- Pi: `install` does not touch Pi. Review the package before installing with `pi install -l npm:ticket-analyzer-mcp@3.1.0`. Pi packages have full system access. Update with `pi update npm:ticket-analyzer-mcp`, then reload Pi.
