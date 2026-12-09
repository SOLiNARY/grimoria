#!/usr/bin/env node
// Resolves the verify gate test files instead of enumerating them in package.json.
//
// Rule: every `scripts/**/*.test.ts` is a gate test unless its first lines carry
// `// verify-exempt: <reason>`. A file with no marker, or with both markers, is
// an error, so a new test is either picked up automatically or explicitly
// excluded with a reason.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const MARKER_LINES = 5;

export interface ExemptTest {
  file: string;
  reason: string;
}

export interface GateResolution {
  gate: string[];
  exempt: ExemptTest[];
  unclassified: string[];
  conflicts: string[];
}

function discover(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...discover(path));
    else if (entry.isFile() && entry.name.endsWith(".test.ts")) files.push(path);
  }
  return files;
}

export function resolveGateTests(root: string = ROOT): GateResolution {
  const gate: string[] = [];
  const exempt: ExemptTest[] = [];
  const unclassified: string[] = [];
  const conflicts: string[] = [];
  for (const path of discover(join(root, "scripts")).sort()) {
    const file = relative(root, path).split(sep).join("/");
    const lines = readFileSync(path, "utf8").split(/\r?\n/).slice(0, MARKER_LINES);
    const gateLine = lines.find((line) => /^\/\/ verify-gate\b/.test(line));
    const exemptLine = lines.find((line) => /^\/\/ verify-exempt: .+/.test(line));
    if (gateLine && exemptLine) conflicts.push(file);
    else if (exemptLine)
      exempt.push({ file, reason: exemptLine.slice("// verify-exempt: ".length) });
    else if (gateLine) gate.push(file);
    else unclassified.push(file);
  }
  return { gate, exempt, unclassified, conflicts };
}

function fail(resolution: GateResolution): never {
  if (resolution.conflicts.length) {
    console.error("test files carry both verify-gate and verify-exempt markers:");
    for (const file of resolution.conflicts) console.error("  - " + file);
  }
  if (resolution.unclassified.length) {
    console.error("test files are neither a verify gate test nor explicitly exempt:");
    for (const file of resolution.unclassified) console.error("  - " + file);
    console.error("add `// verify-gate: run by npm run verify` or `// verify-exempt: <reason>`");
  }
  process.exit(1);
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length > 0 && !(args.length === 1 && args[0] === "--list")) {
    console.error("usage: node scripts/run-gate-tests.ts [--list]");
    process.exit(2);
  }
  const resolution = resolveGateTests();
  if (resolution.unclassified.length || resolution.conflicts.length) fail(resolution);
  if (resolution.gate.length === 0) {
    console.error("no verify gate test files resolved");
    process.exit(1);
  }
  if (args[0] === "--list") {
    for (const file of resolution.gate) console.log(file);
    return;
  }
  const result = spawnSync(process.execPath, ["--test", ...resolution.gate], {
    cwd: ROOT,
    stdio: "inherit",
  });
  process.exit(result.status ?? 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
