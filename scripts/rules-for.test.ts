// verify-gate: run by npm run verify
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "rules-for.ts");

function run(...args: string[]): { status: number; stderr: string; stdout: string } {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as { status?: number; stderr?: string; stdout?: string };
    return {
      status: failure.status ?? 1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

test("a supported role prints all four sections", () => {
  const result = run("imp");
  assert.equal(result.status, 0);
  for (const heading of [
    "## Official text",
    "## Registry rows",
    "## Tests carrying the identifiers",
    "## Jinxes",
  ]) {
    assert.ok(result.stdout.includes(heading), `missing ${heading}`);
  }
  assert.match(result.stdout, /Each night\*, choose a player: they die/);
  assert.match(result.stdout, /## Registry rows\n\n- TB-IMP-01 verified r\d+: Each night/);
  assert.match(result.stdout, /Rules: \d+ from rules\/roles\/imp\.json/);
});

test("an unknown role exits non-zero with one message and no other output", () => {
  const result = run("notarole");
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim().split("\n").length, 1);
  assert.match(result.stderr, /unknown role: notarole/);
});

test("a missing argument exits non-zero with one message and no other output", () => {
  const result = run();
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim().split("\n").length, 1);
  assert.match(result.stderr, /usage: node scripts\/rules-for\.ts <roleId>/);
});
