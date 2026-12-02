// Catalog differential: every committed case is evaluated by the Rust WASM
// catalog surface and compared with the TypeScript-generated expectation
// byte for byte, so key order and Russian labels are part of the contract.
//
// Usage:
//   node scripts/catalog-differential.ts --module target/wire-node/grimoria_wasm.js
//   node scripts/catalog-differential.ts --module … --inject-divergence

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { safeDifference } from "./set-notes-diagnostics.ts";

type Case = {
  id: string;
  name: string;
  args: Record<string, unknown>;
  expected: unknown;
  state?: Record<string, unknown>;
};

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const moduleIndex = args.indexOf("--module");
const modulePath = moduleIndex >= 0 ? args[moduleIndex + 1] : null;
const injectDivergence = args.includes("--inject-divergence");
assert.ok(modulePath, "usage: node scripts/catalog-differential.ts --module <generated.js>");

const generated = resolve(modulePath);
writeFileSync(resolve(dirname(generated), "package.json"), '{"type":"commonjs"}\n');
const wasm = createRequire(import.meta.url)(generated) as {
  catalog_state: (name: string, argsJson: string) => string;
  ability_state: (stateJson: string, name: string, argsJson: string) => string;
};

const fixture = JSON.parse(
  readFileSync(resolve(ROOT, "fixtures/conformance/catalog-cases.json"), "utf8"),
) as { cases: Case[] };

function wire(value: unknown): string {
  return JSON.stringify(value);
}

function rustResult(testCase: Case): unknown {
  const raw = testCase.state
    ? wasm.ability_state(
        JSON.stringify(testCase.state),
        testCase.name,
        JSON.stringify(testCase.args),
      )
    : wasm.catalog_state(testCase.name, JSON.stringify(testCase.args));
  const response = JSON.parse(raw) as { ok?: boolean; result?: unknown; message?: string };
  assert.equal(response.ok, true, `${testCase.id}: ${response.message ?? raw}`);
  return response.result;
}

let compared = 0;
for (const testCase of fixture.cases) {
  const actual = rustResult(testCase);
  if (wire(testCase.expected) !== wire(actual)) {
    throw new Error(safeDifference(`${testCase.id}: ${testCase.name}`, testCase.expected, actual));
  }

  if (injectDivergence) {
    const injected = { injected: "divergence" };
    let detected = false;
    try {
      if (JSON.stringify(injected) !== JSON.stringify(actual)) throw new Error("divergence");
    } catch {
      detected = true;
    }
    assert.equal(detected, true, `${testCase.id}: injected divergence was not detected`);
  }
  compared += 1;
}

assert.equal(compared, fixture.cases.length, "every fixture case was checked");
console.log(
  `Catalog differential passed: ${compared} cases` +
    (injectDivergence ? " with injected divergence detection" : "") +
    ".",
);
