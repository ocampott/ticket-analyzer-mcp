# Changelog

## [3.5.0] - 2026-12-22

### Added

- Azure DevOps: every work item now carries its dependency links (predecessor, successor), duplicate links and any other work-item link, with the title, type and state of the linked item; the pull requests, branches, commits and builds linked to it; and its created, changed, due and closed dates. All of it comes from the responses already requested: no extra request per work item. Links to another organization are ignored.
- Jira: issues now carry their issue links ("is blocked by", "duplicates", ...) with the status of the linked issue, and their created, updated, due and resolved dates, in the same single request.
- `analyze_ticket` reports inconsistencies as facts read from the ticket: a closed ticket with open children, every child closed under an open ticket, open children with no assignee, a ticket or child blocked by an item that is not closed, a ticket marked as a duplicate, and an overdue ticket or child. The serious ones are also listed as blocking issues.
- `analyze_ticket` lists a question left in the latest comment as an open question.

### Changed

- Closed states are also recognized by their Spanish names (Cerrado, Finalizado, Resuelto, Hecho, ...).

## [3.4.0] - 2026-12-21

### Changed

- Azure DevOps: comments are no longer requested for work items that have none (`System.CommentCount` is 0), the remaining comment requests run eight at a time instead of three, and the parent and related summaries are fetched alongside them. Against a simulated server with 300 ms per request, a 40-item tree went from about 4.8 s to between 1.6 s and 2.1 s.
- `analyze_ticket` reuses a read of the same ticket made in the last two minutes (by `get_trello_card`, `get_jira_issue`, `get_azure_work_item` or an earlier analysis) instead of fetching it again, and says so in its report. Posting a comment discards the stored read.
- `analyze_ticket` returns the Markdown report by default. `format: "both"` and `format: "json"` still return the JSON block.
- Keywords match whole words, with plurals, instead of substrings: "latest" no longer counts as "test", nor "address" as "add".

### Added

- Every tool has a title and annotations: reading tools are marked read-only, so clients can approve them without asking.
- The server sends usage instructions to the client: how the provider is inferred from the id, when to fetch attachments, and how to handle a truncated Azure tree.
- `analyze_ticket` says when the read it analyzed was incomplete (truncated tree or missing comments).

### Fixed

- A filled Acceptance Criteria field in Azure DevOps is no longer reported as missing acceptance criteria.

## [3.3.1] - 2026-12-21

### Added

- The package is released under the MIT license: a `LICENSE` file and the `license` field in `package.json`. Before, it declared no license.

## [3.3.0] - 2026-12-21

### Changed

- The package is published with no runtime dependencies. The server, the CLI and the Pi extension are bundled with esbuild into `dist/index.js`, `dist/cli.js` and `dist/pi-extension.js`, so `npm install` fetches one package instead of 128 and the installed size drops from 29 MB to about 1.2 MB. `dist/index.js` stays the server entry, so existing client registrations keep working.
- The `ticket-analyzer-mcp` binary now points at `dist/cli.js`. From a checkout, run `npm run build` first and use `node dist/cli.js`.
- The CLI imports only the prompts it shows, which removes the unused editor prompt and its encoding tables from the bundle.
- Source maps, type declarations, the unbundled sources, `CLAUDE.md` and `CHANGELOG.md` are no longer part of the published package.

### Added

- `dist/THIRD_PARTY_LICENSES.txt` lists the license of every bundled package.
- `npm run typecheck`, run by CI before the tests, because the build no longer type-checks.

## [3.2.1] - 2026-12-21

### Changed

- The README ends each language with a "What's new" section that explains what changed in each release, and a release test requires the current version to be listed there. No code changes.

## [3.2.0] - 2026-12-21

### Added

- `ticket-analyzer-mcp update` removes the tool and reinstalls the latest published version in one confirmed run: it removes the Claude Code and Codex registrations, uninstalls the global package, installs `ticket-analyzer-mcp@latest` and registers the server again. Project `.env` files are not touched. `--dry-run` prints the plan, and `--clients` limits which clients are registered again.

## [3.1.1] - 2026-12-21

### Changed

- Shortened the README to the quick start, credentials, tools and commands. No code changes.

## [3.1.0] - 2026-12-21

### Added

- Added `ticket-analyzer-mcp install [--clients claude,codex] [--dry-run]`: one-time, machine-wide registration through each client's own CLI (`claude mcp add --scope user`, `codex mcp add`), using the current Node executable and the package's `dist/index.js`, with no environment and no secret. It probes first, reports an identical registration as already registered, refuses a different one and prints the client's removal command, and never replaces or removes anything. Pi stays manual.
- The server now finds the project `.env` by walking up from the working directory to the project root (nearest `.git`, including worktrees, otherwise `package.json`), the same root `setup`, `status` and `doctor` use, so it works when the client starts in a subfolder. `TICKET_ANALYZER_ENV_FILE` behaves as before.

### Changed

- **Breaking.** `setup` is credentials-only. It no longer registers any client: the client prompt and the `--clients`, `--local` and `--configure-clients` flags are removed (passing one fails and points to `install`), together with the per-project Claude `.mcp.json`, Codex `.codex/config.toml` and Pi adapters and the `.ticket-analyzer/setup-state.json` ownership sidecar with its ignore rule. `setup --dry-run` now needs only `--providers`. Existing project registrations and sidecar files are not migrated; remove them with the client's own `mcp remove` and run `install` once.
- The Pi extension no longer pins `<cwd>/.env`; the server walks up to the project root like every other client, and an explicit `TICKET_ANALYZER_ENV_FILE` still wins.
- Provider errors and secrets are kept out of tool output.
- Client CLIs are probed from a neutral directory, so a project-scope `.mcp.json` cannot affect the probe.

### Fixed

- Fixed the plan output showing `[redacted]]`: redaction is now idempotent.

## [3.0.0] - 2026-09-10

Tagged as `v3.0.0` but never published to npm: its publish run failed. 3.1.0 is the first 3.x release on npm.

### Removed

- **Breaking.** The Pi runtime no longer forwards provider credentials from its own process environment to the MCP child. It passes only `TICKET_ANALYZER_ENV_FILE`, and the server reads the credentials itself. Anyone who kept credentials only in a shell profile, never in a project `.env`, will now find the server unconfigured; write them to the project `.env` (`setup` does this) to restore it.
- **Breaking.** `--configure-clients` no longer selects an opt-in wizard. It is accepted as an inert compatibility alias because `setup` always configures clients now.

### Added

- Added the unified setup manager: `setup` builds a complete plan, confirms it once, and then applies it in a fixed order (provider credentials, ignore rule, `claude`, `codex`, `pi`).
- Added an ownership sidecar at `.ticket-analyzer/setup-state.json` that records what the manager created, written atomically and without credentials.
- Added five-way discovery for every client — `owned`, `matching`, `foreign`, `absent`, `unknown` — where an unowned or unknown target stops the run instead of being overwritten.
- Added `--providers` and `--clients` for selecting up front, which is also what makes `--dry-run` reachable from a shell; the manager requires explicit selections in that mode and will not prompt for them.
- Added `--dry-run`, which reports the whole redacted plan and writes nothing.
- Added a release guard that packs the tarball and fails when a module the binary imports is missing from `files`.

### Fixed

- Fixed the published package omitting `bin/setup-manager.js`, `bin/setup-adapters.js`, and `bin/setup-files.js`, which made every command of the installed binary fail with `ERR_MODULE_NOT_FOUND`.
- Fixed a multi-provider `setup` run keeping only the last provider's `.env` edit instead of all of them.
- Fixed the `.mcp.json` server key, renamed from `pm` to `ticket-analyzer`.

### Changed

- State is re-read before every operation, so a target reconfigured mid-run invalidates the confirmed plan rather than being overwritten.
- A failed run performs no automatic rollback and reports exactly what completed, what failed, and what was never attempted; completed stages stay applied.
- Setup never replaces an existing registration without an explicit decision. Codex trust, Pi package installation, and Claude marketplace/plugin actions remain deliberately manual.

## [2.3.1] - 2026-09-09

### Changed

- Added reproducible local metadata ignores for worktrees, caches, and OS files while preserving the shared `.claude/skills-manifest.md`.

## [2.3.0] - 2026-09-09

### Added

- Added the opt-in client configuration wizard with `--configure-clients` and a non-executing `--dry-run` plan for Claude Code, Codex, and Pi.
- Added safe command execution without a shell, with bounded output, limited child environments, and provider-credential redaction.
- Added the global MCP manifest entry for the published `ticket-analyzer-mcp` binary.

### Changed

- Documented confirmation per available selected client, manual restart guidance, and the rule that existing registrations are never inspected, replaced, or removed.

## [2.2.2] - 2026-09-09

### Changed

- Made the machine-wide npm installation and update policy explicit: `npm install --global ticket-analyzer-mcp@2.2.2` installs the central version and `npm update --global ticket-analyzer-mcp` updates it.
- Documented `npm install ticket-analyzer-mcp@2.2.2` as the project-local alternative, isolated from the central version.
- Updated CLI, Codex, Pi, and active user documentation to use the global binary without checkout or local package paths.

## [2.2.1] - 2026-09-09

### Changed

- Enforced npm/npx-only distribution for user setup, update, server, and diagnostic commands.
- Updated the CLI to emit published npm commands only and never emit checkout or filesystem package paths.
- Aligned package, MCP server, Pi extension, Claude plugin, and marketplace metadata at `2.2.1`.

This patch prepares the npm distribution policy; provider end-to-end behavior was not claimed or validated here.

## [2.2.0] - 2026-09-09

### Added

- Added safe, bounded attachment handling with validation, pagination, and hierarchy evidence across provider responses.
- Added complete necessary-scope guidance and consented repository-pattern caching rules to the shipped analysis workflow.

### Changed

- Corrected Claude Code marketplace installation guidance to use `claude plugin marketplace add ocampott/ticket-analyzer-mcp` and the supported plugin install/update commands.
- Aligned npm, MCP server, Pi extension, Claude plugin, and marketplace metadata at `2.2.0`.
- Clarified latest-versus-pinned update behavior and local-checkout rebuild/reload steps for Claude Code, Codex, and Pi.

## [2.1.0] - 2026-09-09

### Added

- Added the secure `setup`, `doctor`, and `status` CLI commands with project-local `.env` loading, environment precedence, and secret-safe client guidance.
- Added a placeholder-only `.env.example` and dotenv-backed environment resolution.

### Changed

- Bumped package, MCP server, Pi extension, Claude plugin, and marketplace metadata to `2.1.0`.
- Updated client documentation and the Claude compatibility setup skill to keep provider secrets out of client configuration.

## [2.0.1] - 2026-09-08

### Changed

- Simplified the README and install documentation; it now documents Claude Code, Codex, Pi, npm, and Azure DevOps.

## [2.0.0] - 2026-09-08

### Added

- Canonical client-neutral `AGENTS.md` workflow for ticket detection, MCP provider selection, codebase exploration, structured evidence, concise plans, and explicit confirmation before implementation.
- Claude Code model-invoked ticket-analysis skill for natural-language requests such as “analyze Azure ticket 1646”. The existing slash skills remain compatibility-only aliases.
- OpenAI Codex adapter with a merge-safe `AGENTS.template.md` and `codex mcp add` setup using `npx -y ticket-analyzer-mcp@latest`.
- Native Pi package support with an MCP-backed extension, explicit read-only allowlist, per-call confirmation for non-read tools, and compatible Pi skills.
- Installation, credential, update, and version-alignment documentation for Claude Code, Codex, and Pi.

### Changed

- Bumped the npm package and Claude marketplace/plugin metadata to `2.0.0`.
- Documented the safe analyze → plan → explicit-confirmation → implement workflow.

### Release notes

This release was published to npm as `ticket-analyzer-mcp@2.0.0` and tagged `v2.0.0`.
