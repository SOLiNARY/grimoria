#!/usr/bin/env node
// Command-port differential harness: the real TypeScript engine vs the Rust
// WASM/native kernel for the nine command discriminants ported in Phase 7
// (#535): recoverClaim, madnessPenalty, tinkerDeath, manualCorrection,
// recordBmrOutcome, recordSvOutcome, resurrectPlayer, setWinner and
// setReviewOpen.
//
// Each committed fixture case carries a complete state, a command and the host
// inputs. Both engines start from identical bytes; apply is compared exactly
// for the result envelope, the full post-state (deaths, log, journal and the
// applied ledger included).
//
// Usage:
//   node scripts/command-port-differential.ts --module target/wire-node/grimoria_wasm.js
//   node scripts/command-port-differential.ts --cli target/debug/grimoria-cli[.exe]
//   node scripts/command-port-differential.ts … --inject-divergence

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { applyCommand } from "../src/core/engine/commands.ts";
import { prepareCommand } from "../src/core/commands/prepare.ts";
import {
  RULESET_VERSION,
  SUPPORTED_RULESET_VERSIONS,
} from "../src/core/engine/command-versions.ts";
import type { GameState } from "../src/core/model/types.ts";
import { safeDifference } from "./set-notes-diagnostics.ts";

type Case = {
  id: string;
  command: Record<string, unknown>;
  inputs: { timestamp: string; seed: string; id: string };
  state: Record<string, unknown>;
};

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const cliIndex = args.indexOf("--cli");
const moduleIndex = args.indexOf("--module");
const cli = cliIndex >= 0 ? args[cliIndex + 1] : null;
const modulePath = moduleIndex >= 0 ? args[moduleIndex + 1] : null;
const injectDivergence = args.includes("--inject-divergence");
assert.ok(
  cli || modulePath,
  "usage: node scripts/command-port-differential.ts --module <generated.js> | --cli <path>",
);

const wasm = modulePath
  ? (() => {
      const generated = resolve(modulePath);
      writeFileSync(resolve(dirname(generated), "package.json"), '{"type":"commonjs"}\n');
      return createRequire(import.meta.url)(generated) as {
        dispatch: (
          version: number,
          operation: string,
          state: string,
          command: string,
          inputs: string,
        ) => string;
      };
    })()
  : null;

const CASES = JSON.parse(
  readFileSync(resolve(ROOT, "fixtures/conformance/command-port-cases.json"), "utf8"),
) as { cases: Case[] };

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function ports(inputs: { timestamp: string; id: string }) {
  return {
    ids: { next: () => inputs.id },
    clock: { now: () => new Date(inputs.timestamp) },
    rulesetVersion: RULESET_VERSION,
    supportedRulesetVersions: SUPPORTED_RULESET_VERSIONS,
  };
}

function prepare(caseFile: Case) {
  return prepareCommand(caseFile.command as never, ports(caseFile.inputs));
}

function wire(value: unknown): string {
  return JSON.stringify(value);
}

function rust(caseFile: Case) {
  const request = {
    operation: "apply_command",
    state: wire(caseFile.state),
    command: wire(caseFile.command),
    inputs: wire(caseFile.inputs),
  };
  if (wasm) {
    return JSON.parse(
      wasm.dispatch(
        1,
        "apply_command",
        wire(caseFile.state),
        wire(caseFile.command),
        wire(caseFile.inputs),
      ),
    ) as { result?: unknown; state?: unknown };
  }
  const run = spawnSync(cli!, [], { input: wire(request), encoding: "utf8" });
  if (run.status !== 0) throw new Error(`native dispatch failed: ${run.stderr}`);
  return JSON.parse(run.stdout) as { result?: unknown; state?: unknown };
}

function compare(label: string, expected: unknown, actual: unknown) {
  if (wire(expected) !== wire(actual)) {
    throw new Error(safeDifference(label, expected, actual));
  }
}

let checked = 0;
for (const caseFile of CASES.cases) {
  const prepared = prepare(caseFile);
  if (!prepared.ok) {
    const rustApply = rust(caseFile);
    const result = rustApply.result as { status?: string; errorCode?: string } | undefined;
    assert.equal(result?.status, "rejected", `${caseFile.id}: rejection status`);
    assert.equal(result?.errorCode, prepared.errorCode, `${caseFile.id}: rejection code`);
    compare(`${caseFile.id}: rejection state`, caseFile.state, rustApply.state);
    checked += 1;
    continue;
  }

  const tsState = clone(caseFile.state) as unknown as GameState;
  const tsResult = applyCommand(tsState, prepared.command);
  const rustApply = rust(caseFile);

  compare(`${caseFile.id}: result`, tsResult, rustApply.result);
  compare(`${caseFile.id}: state`, tsState, rustApply.state);

  if (injectDivergence) {
    const injected = clone(rustApply.result) as Record<string, unknown>;
    injected.id = "injected-divergence";
    let detected = false;
    try {
      compare(`${caseFile.id}: injected`, tsResult, injected);
    } catch {
      detected = true;
    }
    assert.equal(detected, true, `${caseFile.id}: injected divergence was not detected`);
  }
  checked += 1;
}

assert.equal(checked, CASES.cases.length, "every fixture case was checked");
console.log(
  `command-port differential passed: ${checked} cases` +
    (injectDivergence ? " with injected divergence detection" : "") +
    ".",
);
