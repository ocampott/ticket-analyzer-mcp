#!/usr/bin/env node
import { runCli } from "./cli.js";

try {
  const exitCode = await runCli();
  if (typeof exitCode === "number" && exitCode !== 0) process.exitCode = exitCode;
} catch {
  console.error("Unable to start ticket-analyzer-mcp. Check the installation and project configuration.");
  process.exitCode = 1;
}
