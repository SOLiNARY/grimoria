import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { applyCommand, previewCommand, validateCommand } from "../src/core/engine/commands.ts";
import { replay } from "../src/core/engine/replay.ts";
import { canonicalState } from "../src/core/engine/command-state.ts";
import { hashString } from "../src/core/engine/runtime.ts";
import { createExecutionContext } from "../src/core/model/ports.ts";
import { prepareCommand } from "../src/core/commands/prepare.ts";
import {
  RULESET_VERSION,
  SUPPORTED_RULESET_VERSIONS,
} from "../src/core/engine/command-versions.ts";
import type { GameState } from "../src/core/model/types.ts";
import { safeDifference } from "./set-notes-diagnostics.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const args = process.argv.slice(2);
const moduleIndex = args.indexOf("--module");
const modulePath = moduleIndex >= 0 ? args[moduleIndex + 1] : null;
const injectDivergence = args.includes("--inject-divergence");
assert.ok(modulePath, "usage: node scripts/kernel-parity.ts --module <generated.js>");
const generated = resolve(modulePath);
writeFileSync(join(dirname(generated), "package.json"), '{"type":"commonjs"}\n');
const wasm = createRequire(import.meta.url)(generated) as {
  kernel_canonical_state: (state: string) => string;
  kernel_hash: (value: string) => string;
  kernel_seed: (id: string, fingerprint: string, state: string) => string;
  kernel_prng: (seed: number, count: number) => string;
  kernel_id_suffixes: (seed: number, length: number, count: number) => string;
  kernel_suffix_value: (value: number, length: number) => string;
  kernel_suffix_sweep: (length: number, count: number, seed: number) => string;
  dispatch: (
    version: number,
    operation: string,
    state: string,
    command: string,
    inputs: string,
  ) => string;
};

const LEGACY = readFileSync(
  join(ROOT, "src/core/engine/fixtures/legacy-setup-zero-game.json"),
  "utf8",
);
const base = JSON.parse(LEGACY) as GameState;
base.effects = [];

// Mirrors the oracle's private Mulberry32 helper; the suffix factory and
// command execution below are the real TypeScript implementations.
function seededRandom(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value |= 0;
    value = (value + 0x6d2b79f5) | 0;
    let t = Math.imul(value ^ (value >>> 15), 1 | value);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function ports(timestamp: string, id: string) {
  return {
    ids: { next: () => id },
    clock: { now: () => new Date(timestamp) },
    rulesetVersion: RULESET_VERSION,
    supportedRulesetVersions: SUPPORTED_RULESET_VERSIONS,
  };
}

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function compare(label: string, expected: unknown, actual: unknown) {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(safeDifference(label, expected, actual));
  }
  if (typeof expected === "object" && expected !== null && !Array.isArray(expected)) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`${label}: wire order differs`);
    }
  }
}

let checks = 0;
const timestamp = "2026-11-28T00:00:00.000Z";
const command = {
  id: "kernel-parity-notes",
  type: "setNotes",
  payload: { notes: "new" },
  at: timestamp,
};
const prepared = prepareCommand(command as never, ports(timestamp, "kernel-parity-notes"));
assert.equal(prepared.ok, true);
const fingerprint = prepared.ok ? prepared.command.fingerprint : "";

for (const [name, state] of [
  ["legacy", base],
  ["lone-surrogate-note", { ...base, notes: "a\ud800" }],
] as const) {
  const canonical = JSON.stringify(canonicalState(state));
  compare(`${name}: canonical`, canonical, wasm.kernel_canonical_state(JSON.stringify(state)));
  checks += 1;
  const hash = hashString(canonical) >>> 0;
  compare(`${name}: legacy hash`, hash, Number(wasm.kernel_hash(JSON.stringify(canonical))));
  checks += 1;
  const id = name === "lone-surrogate-note" ? "\ud800" : command.id;
  const seedText = id + "|" + fingerprint + "|" + hash;
  const seed = hashString(seedText) >>> 0;
  compare(
    `${name}: execution seed`,
    seed,
    Number(
      wasm.kernel_seed(JSON.stringify(id), JSON.stringify(fingerprint), JSON.stringify(state)),
    ),
  );
  checks += 1;
  const expectedRandom = seededRandom(seed);
  const expectedValues = Array.from({ length: 8 }, expectedRandom);
  compare(`${name}: prng`, expectedValues, JSON.parse(wasm.kernel_prng(seed, 8)));
  checks += 1;
  const suffixPorts = createExecutionContext(() => timestamp, seededRandom(seed));
  const expectedSuffixes = Array.from({ length: 8 }, () => suffixPorts.idFactory.suffix(4));
  compare(
    `${name}: id suffixes`,
    expectedSuffixes,
    JSON.parse(wasm.kernel_id_suffixes(seed, 4, 8)),
  );
  checks += 1;
}

// Broad seeded suffix parity for every supported short length.
for (const seed of [0, 1, 7, 12345, 0x519, 0xffffffff]) {
  for (const length of [1, 2, 3, 4, 5, 8]) {
    const values = JSON.parse(wasm.kernel_prng(seed, 20)) as number[];
    const expected = values.map((value) => value.toString(36).slice(2, 2 + length));
    const factory = createExecutionContext(() => timestamp, seededRandom(seed));
    const viaFactory = values.map(() => factory.idFactory.suffix(length));
    compare(`seed ${seed} length ${length}: suffix oracle`, expected, viaFactory);
    compare(
      `seed ${seed} length ${length}: wasm suffixes`,
      expected,
      JSON.parse(wasm.kernel_id_suffixes(seed, length, 20)),
    );
    checks += 2;
  }
}

// Confirmed rounding regressions from real PRNG outputs.
for (const [value, expected] of [
  [2409645887, "k73ur9x4"],
  [2933970365, "olbk9trc"],
  [3458294843, "szj9sdlk"],
  [3982619321, "xdqzaxfs"],
  [2621622390, "lz2jkr74"],
] as const) {
  compare(
    `suffix vector ${value}`,
    expected,
    JSON.parse(wasm.kernel_suffix_value(value / 4294967296, 8)),
  );
  checks += 1;
}

// One-million-value deterministic sweep per supported length.
function suffixSweep(length: number, count: number, seed: number): string {
  let state = seed >>> 0;
  let hash = 2166136261;
  for (let index = 0; index < count; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const suffix = (state / 4294967296).toString(36).slice(2, 2 + length);
    for (const character of suffix) {
      hash ^= character.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    hash ^= 0xff;
    hash = Math.imul(hash, 16777619);
  }
  return `${count}:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

for (const length of [4, 5, 8]) {
  compare(
    `suffix sweep length ${length}`,
    suffixSweep(length, 1_000_000, 0x519),
    wasm.kernel_suffix_sweep(length, 1_000_000, 0x519),
  );
  checks += 1;
}

// A reproducible seeded command sequence compares complete states and replay.
{
  const random = seededRandom(0x519);
  const sequenceBase = copy(base);
  sequenceBase.journal = { base: null, entries: [] };
  sequenceBase.applied = {};
  let tsState = copy(sequenceBase);
  let rustState = copy(sequenceBase);
  for (let index = 0; index < 6; index += 1) {
    const id = `seq-${index}-${Math.floor(random() * 36 ** 6)
      .toString(36)
      .padStart(6, "0")}`;
    const notes = `note-${index}`;
    const next = { id, type: "setNotes", payload: { notes }, at: timestamp };
    const inputs = { timestamp, seed: "seed-sequence", id };
    const tsResult = applyCommand(tsState, next as never);
    const rust = JSON.parse(
      wasm.dispatch(
        1,
        "apply_command",
        JSON.stringify(rustState),
        JSON.stringify(next),
        JSON.stringify(inputs),
      ),
    ) as { result: unknown; state: GameState };
    compare(`sequence ${index}: result`, tsResult, rust.result);
    compare(`sequence ${index}: state`, tsState, rust.state);
    rustState = copy(rust.state);
    checks += 2;
  }
  const tsReplay = replay(tsState.journal as never);
  assert.equal(tsReplay.ok, true);
  const rustReplay = JSON.parse(wasm.dispatch(1, "replay", JSON.stringify(rustState), "", "")) as {
    ok: boolean;
    state?: GameState;
  };
  assert.equal(rustReplay.ok, true, "Rust replay failed");
  compare("sequence: replay", tsReplay, rustReplay);
  checks += 1;
}

// Every kernel operation, including prepare and replay, uses one boundary.
{
  const validation = JSON.parse(
    wasm.dispatch(
      1,
      "validate_command",
      JSON.stringify(base),
      JSON.stringify(command),
      JSON.stringify({ timestamp, seed: "s", id: command.id }),
    ),
  );
  const expectedValidation = validateCommand(copy(base), command as never);
  compare("dispatch validate", expectedValidation, validation);
  const preview = JSON.parse(
    wasm.dispatch(
      1,
      "preview_command",
      JSON.stringify(base),
      JSON.stringify(command),
      JSON.stringify({ timestamp, seed: "s", id: command.id }),
    ),
  );
  compare("dispatch preview", previewCommand(copy(base), command as never), preview);
  const preparedDispatch = JSON.parse(
    wasm.dispatch(
      1,
      "prepare_command",
      "",
      JSON.stringify(command),
      JSON.stringify({ timestamp, seed: "s", id: command.id }),
    ),
  );
  compare(
    "dispatch prepare",
    prepareCommand(command as never, ports(timestamp, command.id)),
    preparedDispatch,
  );
  const wrongVersion = wasm.dispatch(
    2,
    "validate_command",
    JSON.stringify(base),
    JSON.stringify(command),
    JSON.stringify({ timestamp, seed: "s", id: command.id }),
  );
  assert.match(wrongVersion, /unsupported wireVersion 2/);
  const unknown = {
    id: "parity-unknown",
    type: "notACommand",
    payload: {},
    at: timestamp,
  };
  const unknownExpected = validateCommand(copy(base), unknown as never);
  const unknownActual = JSON.parse(
    wasm.dispatch(
      1,
      "validate_command",
      JSON.stringify(base),
      JSON.stringify(unknown),
      JSON.stringify({ timestamp, seed: "s", id: unknown.id }),
    ),
  );
  const withoutReason = (value: unknown) => {
    const record = { ...(value as Record<string, unknown>) };
    delete record.reason;
    return record;
  };
  // Approved divergence: the TypeScript validate path says "Неизвестная
  // команда", while the prepare contract (which Rust uses for this rejection)
  // says "Unknown command". Both exact messages are asserted; every other
  // field is compared in full.
  assert.equal((unknownExpected as { reason?: string }).reason, "Неизвестная команда: notACommand");
  assert.equal((unknownActual as { reason?: string }).reason, "Unknown command: notACommand");
  compare(
    "unknown command full rejection",
    withoutReason(unknownExpected),
    withoutReason(unknownActual),
  );
  checks += 7;
}

// A malformed ledger fails closed without mutation and is documented as an
// unsupported-state restriction.
for (const record of [
  "null",
  '"not-an-object"',
  '{"type":"setNotes","identity":7}',
  '{"type":"setNotes","identity":"short"}',
  '{"identity":"0123456789abcdef0123456789abcdef"}',
]) {
  const malformed = { ...base, applied: { bad: JSON.parse(record) } };
  const before = copy(malformed);
  const result = JSON.parse(
    wasm.dispatch(
      1,
      "apply_command",
      JSON.stringify(malformed),
      JSON.stringify(command),
      JSON.stringify({ timestamp, seed: "s", id: "malformed" }),
    ),
  ) as { result: { errorCode?: string; status?: string }; state: unknown };
  assert.equal(result.result.errorCode, "unsupported-state", record);
  compare(`malformed ledger state ${record}`, before, result.state);
  checks += 2;
}

if (injectDivergence) {
  const left = copy(base);
  const right = { ...copy(base), notes: "diverged" };
  let detected = false;
  try {
    compare("injected divergence", canonicalState(left), canonicalState(right));
  } catch {
    detected = true;
  }
  assert.equal(detected, true, "injected divergence was not detected");
  checks += 1;
}

console.log(
  `kernel parity passed: ${checks} checks${injectDivergence ? " with injected divergence detection" : ""}.`,
);
if (injectDivergence) {
  assert.throws(() => {
    const left = JSON.parse(JSON.stringify(base));
    const right = { ...left, notes: "diverged" };
    compare("injected divergence", canonicalState(left), canonicalState(right));
  });
}
