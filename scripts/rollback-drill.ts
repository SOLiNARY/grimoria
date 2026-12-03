#!/usr/bin/env node
// Rollback drill: a deterministic command stream crosses a live `pg.game.v4`
// save between the TypeScript engine and the Rust WASM kernel at fixed split
// points. Three tracks run the same commands and inputs:
//
//   - TypeScript only, the byte-for-byte baseline.
//   - TypeScript -> save -> Rust -> save -> TypeScript.
//   - Rust -> save -> TypeScript -> save -> Rust (the same splits, reversed).
//
// Every mixed step compares the command result and the complete state against
// the TypeScript-only track. A switch exports the state, compares the TS and
// Rust save envelopes byte for byte, imports it into the other engine and
// compares the imported state. The final journal, applied ledger and replay
// result are compared as well.
//
// Usage:
//   node scripts/rollback-drill.ts
//   node scripts/rollback-drill.ts --steps 1000 --split 300,300
//   node scripts/rollback-drill.ts --seed 535 --module target/wire-node/grimoria_wasm.js
//   node scripts/rollback-drill.ts --ci
//   node scripts/rollback-drill.ts --inject-corruption

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { applyCommand } from "../src/core/engine/commands.ts";
import { replay } from "../src/core/engine/replay.ts";
import { systemPorts } from "../src/core/model/ports.ts";
import { exportGame, importGame } from "../src/core/model/state.ts";
import type { Command, CommandResult, GameState, GameJournal } from "../src/core/model/types.ts";
import {
  DEFAULT_MODULE,
  INPUT_SEED,
  atFor,
  chooseCommand,
  clone,
  compare,
  digest,
  loadSeeds,
  mulberry32,
  newSegment,
  recordTs,
  type Intent,
  type Segment,
  type WasmModule,
} from "./generated-conformance.ts";

type Engine = "ts" | "rust";

interface SaveModule extends WasmModule {
  export_save_state: (state: string, exportedAt: string) => string;
  import_save_state: (save: string, at: string) => string;
}

interface Track {
  engine: Engine;
  state: unknown;
}

interface Coverage {
  nightDay: number;
  death: number;
  hostChoice: number;
  invalid: number;
  idempotent: number;
}

interface Stats {
  steps: number;
  crossings: number;
  resets: number;
  injectedDetected: number;
  coverage: Record<Engine, Coverage>;
}

interface Options {
  steps: number;
  seed: number;
  splitA: number;
  splitB: number;
  segment: number;
  modulePath: string;
  ci: boolean;
  injectCorruption: boolean;
}

// ---------------------------------------------------------------------------
// Engines

function rustApply(
  wasm: SaveModule,
  state: unknown,
  command: Command,
): { result: unknown; state: unknown } {
  const response = JSON.parse(
    wasm.dispatch(
      1,
      "apply_command",
      JSON.stringify(state),
      JSON.stringify(command),
      JSON.stringify({ timestamp: command.at, seed: INPUT_SEED, id: command.id }),
    ),
  ) as { result?: unknown; state?: unknown; errorCode?: string; kind?: string };
  if (response.state === undefined) {
    throw new Error(
      `Rust apply returned no state for ${command.type}: ${String(response.errorCode ?? response.kind)}`,
    );
  }
  return response as { result: unknown; state: unknown };
}

function importTs(save: string): GameState {
  const imported = importGame(save);
  if (!imported.ok) {
    throw new Error(
      `TypeScript import failed (${imported.errorCode ?? "no-code"}): ${imported.error}`,
    );
  }
  return imported.state;
}

function importRust(wasm: SaveModule, save: string, at: string): unknown {
  const response = JSON.parse(wasm.import_save_state(save, at)) as {
    ok?: boolean;
    state?: unknown;
    error?: string;
    errorCode?: string;
  };
  if (response.ok !== true || response.state === undefined) {
    throw new Error(
      `Rust import failed (${response.errorCode ?? "no-code"}): ${response.error ?? ""}`,
    );
  }
  return response.state;
}

/** Mutates one imported `game.notes` field without touching anything else. */
function corruptNotes(save: string): string {
  const envelope = JSON.parse(save) as { game?: Record<string, unknown> };
  const game = envelope.game;
  if (!game || typeof game !== "object") throw new Error("save envelope has no game object");
  game.notes = typeof game.notes === "string" ? `${game.notes} [injected]` : "injected corruption";
  return JSON.stringify(envelope, null, 2);
}

function assertCorruptionDetected(label: string, expected: unknown, actual: unknown): void {
  let detected = false;
  try {
    compare(label, expected, actual);
  } catch {
    detected = true;
  }
  assert.equal(detected, true, `${label}: the comparator accepted a corrupted import`);
}

function switchEngine(
  wasm: SaveModule,
  track: Track,
  to: Engine,
  at: string,
  label: string,
  options: Options,
  stats: Stats,
): void {
  const tsSave = exportGame(track.state as GameState, {
    ...systemPorts,
    clock: { now: () => at },
  });
  const rustSave = wasm.export_save_state(JSON.stringify(track.state), at);
  compare(`${label} export bytes`, tsSave, rustSave);
  const expectedReplay = replay((track.state as GameState).journal);

  if (to === "rust") {
    const imported = importRust(wasm, tsSave, at);
    compare(`${label} import state`, track.state, imported);
    if (options.injectCorruption) {
      const corrupted = importRust(wasm, corruptNotes(tsSave), at);
      assertCorruptionDetected(`${label} corrupted import`, track.state, corrupted);
      stats.injectedDetected += 1;
    }
    compare(
      `${label} replay after switch`,
      expectedReplay,
      JSON.parse(wasm.dispatch(1, "replay", JSON.stringify(imported), "", "")) as unknown,
    );
    track.state = imported;
  } else {
    const imported = importTs(rustSave);
    compare(`${label} import state`, track.state, imported);
    if (options.injectCorruption) {
      const corrupted = importTs(corruptNotes(rustSave));
      assertCorruptionDetected(`${label} corrupted import`, track.state, corrupted);
      stats.injectedDetected += 1;
    }
    compare(`${label} replay after switch`, expectedReplay, replay(imported.journal));
    track.state = imported;
  }
  track.engine = to;
  stats.crossings += 1;
}

// ---------------------------------------------------------------------------
// Comparison and coverage

function recordCoverage(
  coverage: Coverage,
  before: GameState,
  after: GameState,
  result: CommandResult,
  intent: Intent,
): void {
  const boundary =
    (before.phase === "night" && after.phase === "day") ||
    (before.phase === "day" && after.phase === "night");
  if (boundary) coverage.nightDay += 1;
  const aliveBefore = before.order.filter((id) => before.players[id]?.alive === true).length;
  const aliveAfter = after.order.filter((id) => after.players[id]?.alive === true).length;
  if (aliveAfter < aliveBefore) coverage.death += 1;
  if (result.status === "requires-storyteller-choice") coverage.hostChoice += 1;
  if (intent === "invalid") coverage.invalid += 1;
  if (result.status === "allowed" && result.idempotent) coverage.idempotent += 1;
}

function applyMixed(
  wasm: SaveModule,
  track: Track,
  command: Command,
  intent: Intent,
  expected: CommandResult,
  expectedState: GameState,
  before: GameState,
  preBytes: string,
  label: string,
  coverage: Coverage,
): void {
  assert.equal(
    JSON.stringify(track.state),
    preBytes,
    `${label}: mixed track started from different bytes (${digest(track.state)}/${digest(preBytes)})`,
  );
  if (track.engine === "ts") {
    const result = applyCommand(track.state as GameState, command);
    compare(`${label} result (${command.type})`, expected, result);
    compare(`${label} state (${command.type})`, expectedState, track.state);
    recordCoverage(coverage, before, track.state as GameState, result, intent);
    return;
  }
  const rust = rustApply(wasm, track.state, command);
  compare(`${label} result (${command.type})`, expected, rust.result);
  compare(`${label} state (${command.type})`, expectedState, rust.state);
  recordCoverage(coverage, before, rust.state as GameState, expected, intent);
  track.state = rust.state;
}

function replayOf(wasm: SaveModule, track: Track): unknown {
  if (track.engine === "ts") return replay((track.state as GameState).journal);
  return JSON.parse(wasm.dispatch(1, "replay", JSON.stringify(track.state), "", "")) as unknown;
}

// ---------------------------------------------------------------------------
// Modes

function parseSplit(value: string | null, steps: number): { splitA: number; splitB: number } {
  if (value === null) {
    const first = Math.max(0, Math.floor(steps / 3));
    return { splitA: first, splitB: first };
  }
  const parts = value.split(",");
  assert.ok(parts.length <= 2, "--split accepts N or N,M");
  const first = Number(parts[0]);
  const second = Number(parts[1] ?? parts[0]);
  assert.ok(
    Number.isInteger(first) && first >= 0,
    "--split first count must be a non-negative integer",
  );
  assert.ok(
    Number.isInteger(second) && second >= 1,
    "--split second count must be a positive integer",
  );
  assert.ok(first + second <= steps, "--split counts must fit inside --steps");
  return { splitA: first, splitB: second };
}

function parseOptions(argv: string[]): Options {
  const value = (flag: string): string | null => {
    const index = argv.indexOf(flag);
    return index >= 0 ? (argv[index + 1] ?? null) : null;
  };
  const ci = argv.includes("--ci");
  const requested = value("--steps");
  const steps = requested === null ? (ci ? 200 : 1_000) : Number(requested);
  assert.ok(Number.isInteger(steps) && steps >= 2, "--steps must be an integer of at least 2");
  const split = parseSplit(value("--split"), steps);
  const segment = Number(value("--segment") ?? 120);
  assert.ok(Number.isInteger(segment) && segment > 0, "--segment must be a positive integer");
  return {
    steps,
    seed: Number(value("--seed") ?? 535),
    splitA: split.splitA,
    splitB: split.splitB,
    segment,
    modulePath: value("--module") ?? DEFAULT_MODULE,
    ci,
    injectCorruption: argv.includes("--inject-corruption"),
  };
}

function loadModule(modulePath: string): SaveModule {
  const generated = resolve(modulePath);
  writeFileSync(join(dirname(generated), "package.json"), '{"type":"commonjs"}\n');
  return createRequire(import.meta.url)(generated) as SaveModule;
}

function run(options: Options): void {
  const wasm = loadModule(options.modulePath);
  const seeds = loadSeeds();
  const stats: Stats = {
    steps: 0,
    crossings: 0,
    resets: 0,
    injectedDetected: 0,
    coverage: {
      ts: { nightDay: 0, death: 0, hostChoice: 0, invalid: 0, idempotent: 0 },
      rust: { nightDay: 0, death: 0, hostChoice: 0, invalid: 0, idempotent: 0 },
    },
  };
  const started = Date.now();

  const random = mulberry32(options.seed);
  let seedIndex = 0;
  let seed = seeds[0]!;
  let generated: Segment = newSegment(seed.name, clone(seed.state));
  const tracks: Track[] = [
    { engine: "ts", state: clone(generated.ts) },
    { engine: "rust", state: clone(generated.ts) },
  ];
  let inSegment = 0;
  let attempts = 0;

  const rotate = (): void => {
    seedIndex = (seedIndex + 1) % seeds.length;
    seed = seeds[seedIndex]!;
    generated = newSegment(seed.name, clone(seed.state));
    for (const track of tracks) track.state = clone(seed.state);
    inSegment = 0;
    stats.resets += 1;
  };

  while (stats.steps < options.steps) {
    const step = stats.steps;
    const at = atFor(step);
    if (inSegment >= options.segment) rotate();
    if (step === options.splitA) {
      switchEngine(
        wasm,
        tracks[0]!,
        "rust",
        at,
        `${seed.name} split ${step} ts-rust-ts`,
        options,
        stats,
      );
      switchEngine(
        wasm,
        tracks[1]!,
        "ts",
        at,
        `${seed.name} split ${step} rust-ts-rust`,
        options,
        stats,
      );
    }
    if (step === options.splitA + options.splitB) {
      switchEngine(
        wasm,
        tracks[0]!,
        "ts",
        at,
        `${seed.name} split ${step} ts-rust-ts`,
        options,
        stats,
      );
      switchEngine(
        wasm,
        tracks[1]!,
        "rust",
        at,
        `${seed.name} split ${step} rust-ts-rust`,
        options,
        stats,
      );
    }

    const chosen = chooseCommand(generated, step, random);
    if (!chosen) {
      attempts += 1;
      if (attempts > options.steps + 100) {
        throw new Error(
          `generator exhausted after ${attempts} attempts at seed ${seed.name} step ${step} ` +
            `phase ${generated.ts.phase}`,
        );
      }
      rotate();
      continue;
    }
    attempts += 1;
    const before = clone(generated.ts);
    const preBytes = JSON.stringify(generated.ts);

    const result = applyCommand(generated.ts, chosen.command);
    recordTs(generated, chosen.command, chosen.intent, result);
    if (result.status === "rejected" && chosen.intent !== "invalid") {
      throw new Error(
        `seed ${seed.name} step ${step}: legal ${chosen.command.type} was rejected ` +
          `(${result.errorCode ?? "no-code"})`,
      );
    }

    for (let index = 0; index < tracks.length; index += 1) {
      const track = tracks[index]!;
      const coverage = stats.coverage[track.engine];
      const label = `${seed.name} step ${step} ${index === 0 ? "ts-rust-ts" : "rust-ts-rust"}`;
      applyMixed(
        wasm,
        track,
        chosen.command,
        chosen.intent,
        result,
        generated.ts,
        before,
        preBytes,
        label,
        coverage,
      );
    }
    inSegment += 1;
    stats.steps += 1;
  }

  const referenceReplay = replay(generated.ts.journal);
  assert.equal(referenceReplay.ok, true, `seed ${seed.name}: generated journal did not replay`);
  const rustReplayResult = JSON.parse(
    wasm.dispatch(1, "replay", JSON.stringify(generated.ts), "", ""),
  ) as unknown;
  compare(`seed ${seed.name} rust replay`, referenceReplay, rustReplayResult);

  tracks.forEach((track, index) => {
    const label = `${seed.name} ${index === 0 ? "ts-rust-ts" : "rust-ts-rust"}`;
    const state = track.state as GameState;
    compare(`${label} final journal`, generated.ts.journal, state.journal as GameJournal);
    compare(`${label} final applied`, generated.ts.applied, state.applied);
    compare(`${label} final state`, generated.ts, track.state);
    compare(`${label} replay`, referenceReplay, replayOf(wasm, track));
  });

  const elapsed = Date.now() - started;
  for (const engine of ["ts", "rust"] as const) {
    for (const key of Object.keys(stats.coverage[engine]) as (keyof Coverage)[]) {
      assert.ok(
        stats.coverage[engine][key] > 0,
        `coverage missing: ${key} did not run on the ${engine} side of a mixed track`,
      );
    }
  }
  assert.equal(stats.steps, options.steps, "every requested step ran on every track");

  console.log(
    `rollback drill passed: ${stats.steps} steps per track across ${seeds.length} seeds in ` +
      `${elapsed} ms (seed ${options.seed}, split ${options.splitA},${options.splitB}, ` +
      `${stats.crossings} save crossings, ${stats.resets} segment resets, coverage ts ` +
      `${JSON.stringify(stats.coverage.ts)} rust ${JSON.stringify(stats.coverage.rust)}` +
      (stats.injectedDetected > 0 ? `, ${stats.injectedDetected} corrupted imports detected` : "") +
      ").",
  );
}

function main(): void {
  run(parseOptions(process.argv.slice(2)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
