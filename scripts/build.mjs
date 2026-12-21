// Bundles the server, the CLI and the Pi extension into dist/ so the published package needs no
// runtime dependencies, and writes the third-party notices that redistributing them requires.
import { build } from "esbuild";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = path.join(root, "dist");

// Bundled CommonJS dependencies call require("fs") and friends; ESM has no require of its own.
const banner = {
  js: 'import { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);',
};

const entries = [
  { entry: "src/index.ts", out: "dist/index.js" },
  { entry: "bin/pm-mcp.js", out: "dist/cli.js" },
  { entry: "extensions/ticket-analyzer.js", out: "dist/pi-extension.js" },
];

rmSync(dist, { recursive: true, force: true });

const bundled = new Map();
for (const { entry, out } of entries) {
  const { metafile } = await build({
    entryPoints: [path.join(root, entry)],
    outfile: path.join(root, out),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node18",
    banner,
    // Whitespace and syntax only: identifiers keep their names, so a stack trace from a user still
    // names real functions. Renaming them would save about 20% more and make those reports unreadable.
    minifyWhitespace: true,
    minifySyntax: true,
    metafile: true,
    logLevel: "warning",
  });
  // esbuild leaves what it cannot bundle as an external import. Only Node built-ins may stay that
  // way: anything else would have to be installed next to the package at runtime.
  for (const [file, output] of Object.entries(metafile.outputs)) {
    const stray = output.imports.filter((item) => item.external && !isBuiltin(item.path)).map((item) => item.path);
    if (stray.length > 0) throw new Error(`${file} still imports ${stray.join(", ")}, which the published package does not ship`);
  }
  // Keyed by folder, so two installed versions of one package each get their own notice.
  for (const input of Object.keys(metafile.inputs)) {
    const match = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(input);
    if (match) bundled.set(path.join(root, match[1]), match[2]);
  }
}

const LICENSE_FILE = /^(licen[sc]e|copying|notice)([-._].*)?$/i;
const notices = new Map();
for (const [dir, name] of bundled) {
  const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
  const declared = typeof manifest.license === "string" ? manifest.license : manifest.license?.type;
  const files = readdirSync(dir).filter((file) => LICENSE_FILE.test(file));
  if (!declared && files.length === 0) throw new Error(`Bundled package ${name} declares no license and ships no license file`);
  const texts = files.map((file) => readFileSync(path.join(dir, file), "utf8").trim());
  const title = `${name}@${manifest.version}`;
  notices.set(title, [title, `License: ${declared ?? "see license text"}`, ...texts].join("\n\n"));
}
const sections = [...notices].sort(([a], [b]) => a.localeCompare(b)).map(([, text]) => text);

const rule = `\n\n${"-".repeat(72)}\n\n`;
writeFileSync(
  path.join(dist, "THIRD_PARTY_LICENSES.txt"),
  `This package bundles the following third-party software.\n${rule}${sections.join(rule)}\n`,
);
if (!existsSync(path.join(dist, "index.js"))) throw new Error("Build produced no dist/index.js");
console.log(`Bundled ${notices.size} third-party packages.`);
