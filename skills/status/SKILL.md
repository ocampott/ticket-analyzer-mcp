---
name: status
description: "Trigger: /ticket-analyzer:status. Check configured providers and their live connection status."
license: "NOASSERTION"
metadata:
  author: "ocampott"
  version: "3.2.1"
disable-model-invocation: true
user-invocable: true
---

## Activation Contract

Use for ticket integration availability checks.

## Hard Rules

Never read `.env` or print credentials, account details, private identifiers or raw provider errors.

## Decision Gates

- For a local configuration check only, use the user's selected CLI with `status`. Do not contact providers.
- For a requested live check, use the discovered `get_status` tool from the selected server or plugin. Do not assume the plugin is installed.

## Execution Steps

1. If the tool is missing, ask the user to check `/mcp`. The server is provided either by the plugin or by `ticket-analyzer-mcp install` (once per machine).
2. If no provider is configured, point to `ticket-analyzer-mcp setup` (once per project). Use `/ticket-analyzer:setup` only when its plugin is installed.

## Output Contract

Summarize each provider as unconfigured, configured but not tested, connected, or connection failed. Give the next safe step without copying tool output.
