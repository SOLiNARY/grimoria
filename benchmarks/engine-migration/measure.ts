import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";

import { prepareCommand } from "../../src/core/commands/prepare.ts";
import { canonicalize, fingerprintOf } from "../../src/core/engine/command-state.ts";
import {
  applyCommand,
  canonicalState,
  previewCommand,
  validateCommand,
} from "../../src/core/engine/commands.ts";
import {
  RULESET_VERSION,
  SUPPORTED_RULESET_VERSIONS,
} from "../../src/core/engine/command-versions.ts";
import { currentAt } from "../../src/core/engine/context.ts";
import { replay } from "../../src/core/engine/replay.ts";
import { createGame } from "../../src/core/model/state.ts";
import { effectGraph } from "../../src/core/model/effect-graph.ts";
import type { Command, GameState } from "../../src/core/model/types.ts";
import {
  BENCH_ROOT,
  REPO_ROOT,
  collectGarbage,
  compression,
  environment,
  freshWasm,
  jsBundleMetrics,
  loadWasmModule,
  normalizeEffectGraph,
  perEntry,
  sample,
  wasmPathFor,
  type EffectGraph,
  type Sample,
  type WasmKernel,
} from "./lib.ts";
import { measureStartup } from "./browser.ts";

const TIMESTAMP = "2026-11-28T00:00:00.000Z";
const QUICK = process.argv.includes("--quick");
const WASM_ONLY = process.argv.includes("--wasm-only");
const TS = !WASM_ONLY;
const SKIP_LARGE = process.argv.includes("--skip-large");
const MODE = argument("--mode") ?? "current";
const OUT = optionalPath("--out");
const DIST = optionalPath("--dist");
const BROWSER = optionalPath("--browser");
const WASM = optionalPath("--wasm");
const NATIVE = optionalPath("--native");

type PrepareResult = { ok: boolean; command?: Command; errorCode?: string };
type CommandResult = { status: string; idempotent?: boolean; events?: unknown[] };
type ApplyResponse = { result: CommandResult; state: GameState };
type ReplayResponse =
  | { ok: true; state: GameState; events: unknown[] }
  | { ok: false; errorCode: string; error: string };

function argument(name: string): string | null {
  const inline = process.argv.find((value) => value.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const index = process.argv.indexOf(name);
  return index >= 0 ? (process.argv[index + 1] ?? null) : null;
}

function optionalPath(name: string): string | null {
  const value = argument(name);
  return value ? resolve(value) : null;
}

function timed(run: (index: number) => void, count: number, warmup = 20, warmupRun: (index: number) => void = run): Sample | null {
  return TS ? sample(run, count, warmup, warmupRun) : null;
}

function iterations(base: number, quickMinimum = 1): number {
  return QUICK ? Math.max(quickMinimum, Math.round(base / 10)) : base;
}

function git(...args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function command(prefix: string, index: number): Command {
  return {
    id: `${prefix}${index}`,
    type: "setNotes",
    payload: { notes: `note-${index}` },
    at: TIMESTAMP,
  };
}

function ports(id: string) {
  return {
    ids: { next: () => id },
    clock: { now: () => new Date(TIMESTAMP) },
    rulesetVersion: RULESET_VERSION,
    supportedRulesetVersions: SUPPORTED_RULESET_VERSIONS,
  };
}

function inputs(id: string): string {
  return JSON.stringify({ timestamp: TIMESTAMP, seed: "bench", id });
}

function allowed(result: CommandResult): void {
  if (result.status !== "allowed")
    throw new Error(`benchmark command was not allowed: ${JSON.stringify(result)}`);
}

function parse<T>(text: string): T {
  return JSON.parse(text) as T;
}

function workload(prefix: string, count: number) {
  return {
    state: createGame(7),
    commands: Array.from({ length: count }, (_, index) => command(prefix, index)),
  };
}

function measurePrepare(kernel: WasmKernel | null) {
  const measured = Array.from({ length: iterations(500, 20) }, (_, index) =>
    command("bench-prepare-measured-", index),
  );
  const warmup = Array.from({ length: 20 }, (_, index) =>
    command("bench-prepare-warmup-", index),
  );

  const typescript = timed(
    (index) => {
      const result = prepareCommand(measured[index]!, ports(measured[index]!.id)) as PrepareResult;
      if (!result.ok) throw new Error(`prepare rejected: ${result.errorCode}`);
    },
    measured.length,
    20,
    (index) => {
      const result = prepareCommand(warmup[index]!, ports(warmup[index]!.id)) as PrepareResult;
      if (!result.ok) throw new Error(`prepare rejected: ${result.errorCode}`);
    },
  );

  if (!kernel) return { typescript, rust: null };

  const measuredJson = measured.map((value) => JSON.stringify(value));
  const warmupJson = warmup.map((value) => JSON.stringify(value));
  const measuredInputs = measured.map((value) => inputs(value.id));
  const warmupInputs = warmup.map((value) => inputs(value.id));
  const rust = sample(
    (index) => {
      const result = parse<PrepareResult>(
        kernel.set_notes_prepare(measuredJson[index]!, measuredInputs[index]!),
      );
      if (!result.ok) throw new Error(`WASM prepare rejected: ${result.errorCode}`);
    },
    measured.length,
    20,
    (index) => {
      const result = parse<PrepareResult>(
        kernel.set_notes_prepare(warmupJson[index]!, warmupInputs[index]!),
      );
      if (!result.ok) throw new Error(`WASM prepare rejected: ${result.errorCode}`);
    },
  );
  return { typescript, rust };
}

function measureValidate(kernel: WasmKernel | null) {
  const measured = Array.from({ length: iterations(500, 20) }, (_, index) =>
    command("bench-validate-measured-", index),
  );
  const warmup = Array.from({ length: 20 }, (_, index) =>
    command("bench-validate-warmup-", index),
  );
  const state = createGame(7);
  const stateJson = JSON.stringify(state);
  const measuredJson = measured.map((value) => JSON.stringify(value));
  const warmupJson = warmup.map((value) => JSON.stringify(value));
  const measuredInputs = measured.map((value) => inputs(value.id));
  const warmupInputs = warmup.map((value) => inputs(value.id));

  const typescript = timed(
    (index) => allowed(validateCommand(state, measured[index]!) as CommandResult),
    measured.length,
    20,
    (index) => allowed(validateCommand(state, warmup[index]!) as CommandResult),
  );

  if (!kernel) return { typescript, rust: null };

  const rust = sample(
    (index) => {
      const result = parse<CommandResult>(
        kernel.set_notes_validate(stateJson, measuredJson[index]!, measuredInputs[index]!),
      );
      allowed(result);
    },
    measured.length,
    20,
    (index) => {
      const result = parse<CommandResult>(
        kernel.set_notes_validate(stateJson, warmupJson[index]!, warmupInputs[index]!),
      );
      allowed(result);
    },
  );
  return { typescript, rust };
}

function summarizeTimes(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (index: number) => sorted[Math.min(Math.max(index, 0), sorted.length - 1)]!;
  return {
    iterations: sorted.length,
    median: at(Math.floor(sorted.length / 2)),
    p95: at(Math.floor((sorted.length * 95) / 100)),
    mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    min: sorted[0]!,
    max: sorted[sorted.length - 1]!,
  };
}

function measureHandle(kernel: WasmKernel | null) {
  if (!kernel) return null;
  const count = iterations(1000, 10);
  const warmup = 100;
  const stateJson = JSON.stringify(createGame(7));
  const measured = workload("bench-handle-measured-", count);
  const warmCommands = workload("bench-handle-warmup-", 20);
  const version = kernel.handle_version();
  const measuredJson = measured.commands.map((command) => JSON.stringify(command));
  const measuredInputs = measured.commands.map((command) => inputs(command.id));
  const warmJson = warmCommands.commands.map((command) => JSON.stringify(command));
  const warmInputs = warmCommands.commands.map((command) => inputs(command.id));
  const firstJson = measuredJson[0]!;
  const firstInputs = measuredInputs[0]!;

  const open = () => {
    const response = parse<{ ok: boolean; handle: number }>(
      kernel.handle_open(version, stateJson),
    );
    if (!response.ok) throw new Error("handle open failed");
    return response.handle;
  };
  const close = (handle: number) => kernel.handle_close(version, BigInt(handle));
  const applyJson = (handle: number, json: string, inputsJson: string) =>
    parse<{ result: CommandResult }>(
      kernel.handle_apply(version, BigInt(handle), json, inputsJson),
    );
  const previewJson = (handle: number, json: string, inputsJson: string) =>
    parse<CommandResult>(
      kernel.handle_preview(version, BigInt(handle), json, inputsJson),
    );

  const timedApply = () => {
    const handle = open();
    const warmHandle = open();
    for (let index = 0; index < warmJson.length; index += 1) {
      allowed(
        applyJson(warmHandle, warmJson[index]!, warmInputs[index]!).result,
      );
    }
    close(warmHandle);
    const values: number[] = [];
    for (let index = 0; index < measuredJson.length; index += 1) {
      const start = performance.now();
      allowed(
        applyJson(handle, measuredJson[index]!, measuredInputs[index]!).result,
      );
      values.push(performance.now() - start);
    }
    close(handle);
    return summarizeTimes(values);
  };

  const timedPreview = () => {
    const handle = open();
    for (let index = 0; index < warmup; index += 1) {
      allowed(previewJson(handle, firstJson, firstInputs));
    }
    const values: number[] = [];
    for (let index = 0; index < count; index += 1) {
      const start = performance.now();
      allowed(previewJson(handle, firstJson, firstInputs));
      values.push(performance.now() - start);
    }
    close(handle);
    return summarizeTimes(values);
  };

  const timedIdempotent = () => {
    const handle = open();
    allowed(applyJson(handle, firstJson, firstInputs).result);
    for (let index = 0; index < warmup; index += 1) {
      allowed(applyJson(handle, firstJson, firstInputs).result);
    }
    const values: number[] = [];
    for (let index = 0; index < count; index += 1) {
      const start = performance.now();
      allowed(applyJson(handle, firstJson, firstInputs).result);
      values.push(performance.now() - start);
    }
    close(handle);
    return summarizeTimes(values);
  };

  const applySample = timedApply();
  const previewSample = timedPreview();
  const idempotent = timedIdempotent();
  const exportStart = performance.now();
  const handle = open();
  const exported = parse<{ ok: boolean; state: GameState }>(
    kernel.handle_export(version, BigInt(handle)),
  );
  const exportMs = performance.now() - exportStart;
  close(handle);
  if (!exported.ok) throw new Error("handle export failed");
  return {
    algorithm: "grimoria-state-handle-v1",
    apply: applySample,
    preview: previewSample,
    idempotent,
    exportMs,
    stateBytes: Buffer.byteLength(stateJson),
  };
}

function measurePreview(kernel: WasmKernel | null) {
  const measured = Array.from({ length: iterations(500, 20) }, (_, index) =>
    command("bench-preview-measured-", index),
  );
  const warmup = Array.from({ length: 20 }, (_, index) =>
    command("bench-preview-warmup-", index),
  );
  const state = createGame(7);
  const stateJson = JSON.stringify(state);
  const measuredJson = measured.map((value) => JSON.stringify(value));
  const warmupJson = warmup.map((value) => JSON.stringify(value));
  const measuredInputs = measured.map((value) => inputs(value.id));
  const warmupInputs = warmup.map((value) => inputs(value.id));

  const typescript = timed(
    (index) => allowed(previewCommand(state, measured[index]!) as CommandResult),
    measured.length,
    20,
    (index) => allowed(previewCommand(state, warmup[index]!) as CommandResult),
  );

  if (!kernel) return { typescript, rust: null };

  const rust = sample(
    (index) => {
      const result = parse<CommandResult>(
        kernel.set_notes_preview(stateJson, measuredJson[index]!, measuredInputs[index]!),
      );
      allowed(result);
    },
    measured.length,
    20,
    (index) => {
      const result = parse<CommandResult>(
        kernel.set_notes_preview(stateJson, warmupJson[index]!, warmupInputs[index]!),
      );
      allowed(result);
    },
  );
  return { typescript, rust };
}

function measureApply(kernel: WasmKernel | null) {
  const count = iterations(500, 20);
  const measured = workload("bench-apply-measured-", count);
  const warmup = workload("bench-apply-warmup-", 20);
  const measuredJson = measured.commands.map((value) => JSON.stringify(value));
  const warmupJson = warmup.commands.map((value) => JSON.stringify(value));
  const measuredInputs = measured.commands.map((value) => inputs(value.id));
  const warmupInputs = warmup.commands.map((value) => inputs(value.id));

  const typescript = timed(
    (index) => allowed(applyCommand(measured.state, measured.commands[index]!) as CommandResult),
    count,
    20,
    (index) => allowed(applyCommand(warmup.state, warmup.commands[index]!) as CommandResult),
  );
  if (!TS) {
    for (const value of measured.commands) allowed(applyCommand(measured.state, value) as CommandResult);
  }

  if (!kernel) {
    return { typescript, rust: null, state: measured.state, stateJson: JSON.stringify(measured.state) };
  }

  let rustState = JSON.stringify(createGame(7));
  let rustWarmState = JSON.stringify(createGame(7));
  const rust = sample(
    (index) => {
      const response = parse<ApplyResponse>(
        kernel.set_notes_apply(rustState, measuredJson[index]!, measuredInputs[index]!),
      );
      allowed(response.result);
      rustState = JSON.stringify(response.state);
    },
    count,
    20,
    (index) => {
      const response = parse<ApplyResponse>(
        kernel.set_notes_apply(rustWarmState, warmupJson[index]!, warmupInputs[index]!),
      );
      allowed(response.result);
      rustWarmState = JSON.stringify(response.state);
    },
  );

  return { typescript, rust, state: measured.state, stateJson: JSON.stringify(measured.state) };
}

function measureCanonical(kernel: WasmKernel | null, stateJson: string) {
  const state = parse<GameState>(stateJson);
  const typescriptLegacy = timed(
    () => JSON.stringify(canonicalize(parse<unknown>(stateJson))),
    iterations(200, 10),
    20,
  );
  const typescriptState = timed(
    () => JSON.stringify(canonicalState(state)),
    iterations(200, 10),
    20,
  );

  let rustLegacy: Sample | null = null;
  let rustState: Sample | null = null;
  let rustRoundtrip: Sample | null = null;
  let legacyParity: boolean | null = null;
  let stateParity: boolean | null = null;
  if (kernel) {
    const expectedLegacy = JSON.stringify(canonicalize(parse<unknown>(stateJson)));
    const expectedState = JSON.stringify(canonicalState(state));
    legacyParity = kernel.wire_legacy_canonical_bytes(stateJson) === expectedLegacy;
    stateParity = kernel.kernel_canonical_state(stateJson) === expectedState;
    if (!legacyParity) throw new Error("legacy canonical bytes diverge between TypeScript and WASM");
    if (!stateParity) throw new Error("canonical state diverges between TypeScript and WASM");
    rustLegacy = sample(
      () => kernel.wire_legacy_canonical_bytes(stateJson),
      iterations(200, 10),
      20,
    );
    rustState = sample(
      () => kernel.kernel_canonical_state(stateJson),
      iterations(200, 10),
      20,
    );
    rustRoundtrip = sample(
      () => kernel.state_roundtrip(stateJson),
      iterations(100, 10),
      10,
    );
  }

  return {
    typescriptLegacy,
    typescriptState,
    rustLegacy,
    rustState,
    rustRoundtrip,
    legacyParity,
    stateParity,
    stateBytes: Buffer.byteLength(stateJson),
  };
}

function chainState(size: number): GameState {
  const players: Record<string, unknown> = {};
  const order: string[] = [];
  for (let index = 1; index <= size + 1; index += 1) {
    players[String(index)] = { id: String(index), roleId: "chef", alive: true, team: "good" };
    order.push(String(index));
  }
  const effects = Array.from({ length: size }, (_, index) => ({
    id: `e${index + 1}`,
    kind: "poison",
    sourceId: String(index + 1),
    targetId: String(index + 2),
    start: { phase: "night", number: 1 },
    active: true,
  }));
  return {
    v: 4,
    phase: "night",
    night: { number: 2 },
    day: {
      number: 1,
      nominations: [],
      morning: [],
      activeNominationId: null,
      execution: null,
      ended: false,
      open: false,
    },
    deaths: [],
    executions: [],
    players,
    order,
    script: { roles: ["chef"] },
    effects,
  } as unknown as GameState;
}

function measureEffects(kernel: WasmKernel | null) {
  const fixtureText = readFileSync(
    join(REPO_ROOT, "src/core/engine/fixtures/legacy-setup-zero-game.json"),
    "utf8",
  );
  const fixture = parse<GameState>(fixtureText);
  const at = currentAt(fixture);
  const atJson = JSON.stringify(at);
  const typescriptGraph = normalizeEffectGraph(effectGraph(fixture, at));
  const stateJson = fixtureText;

  const typescript = timed(
    () => {
      if (!effectGraph(fixture, at).ok) throw new Error("TypeScript effect graph failed");
    },
    iterations(300, 20),
    20,
  );

  let rust: Sample | null = null;
  let parity: boolean | null = null;
  if (kernel) {
    const rustGraph = normalizeEffectGraph(parse<EffectGraph>(kernel.effect_graph(stateJson, atJson)));
    parity = isDeepStrictEqual(typescriptGraph, rustGraph);
    if (!parity) throw new Error("effect graph diverges between TypeScript and WASM");
    rust = sample(
      () => {
        const result = parse<EffectGraph>(kernel.effect_graph(stateJson, atJson));
        if (!result.ok) throw new Error("WASM effect graph failed");
      },
      iterations(300, 20),
      20,
    );
  }

  const chain = chainState(iterations(500, 50));
  const chainJson = JSON.stringify(chain);
  const chainAt = { phase: "night", number: 2 };
  const chainAtJson = JSON.stringify(chainAt);
  const chainTypescriptGraph = normalizeEffectGraph(effectGraph(chain, chainAt));
  const chainTypescript = timed(
    () => {
      if (!effectGraph(chain, chainAt).ok) throw new Error("TypeScript effect chain failed");
    },
    iterations(50, 5),
    5,
  );

  let chainRust: Sample | null = null;
  let chainParity: boolean | null = null;
  if (kernel) {
    chainParity = isDeepStrictEqual(
      chainTypescriptGraph,
      normalizeEffectGraph(parse<EffectGraph>(kernel.effect_graph(chainJson, chainAtJson))),
    );
    if (!chainParity) throw new Error("effect chain diverges between TypeScript and WASM");
    chainRust = sample(
      () => {
        const result = parse<EffectGraph>(kernel.effect_graph(chainJson, chainAtJson));
        if (!result.ok) throw new Error("WASM effect chain failed");
      },
      iterations(50, 5),
      5,
    );
  }

  return {
    fixture: { typescript, rust, parity },
    chain: {
      effects: chain.effects?.length ?? 0,
      typescript: chainTypescript,
      rust: chainRust,
      parity: chainParity,
    },
  };
}

function buildJournal(size: number) {
  const base = createGame(7);
  delete (base as Partial<GameState>).journal;
  const entries = Array.from({ length: size }, (_, index) => {
    const value = command("journal-", index);
    return {
      ...value,
      rulesetVersion: RULESET_VERSION,
      fingerprint: fingerprintOf(value, RULESET_VERSION),
      undoable: false,
    };
  });
  return {
    journal: { base, entries },
    stateText: JSON.stringify({ ...base, journal: { base, entries } }),
  };
}

type Shape = { journalEntries: number | null; appliedEntries: number; stateBytes: number };

function stateShape(state: GameState): Shape {
  return {
    journalEntries: Array.isArray(state.journal?.entries) ? state.journal.entries.length : null,
    appliedEntries: state.applied ? Object.keys(state.applied).length : 0,
    stateBytes: Buffer.byteLength(JSON.stringify(state)),
  };
}

function replaySizes(): number[] {
  return SKIP_LARGE ? [100, 1000] : [100, 250, 500, 1000, 2000, 5000, 10000];
}

function replayIterations(size: number): { measured: number; warmup: number } {
  if (size <= 500) return { measured: iterations(10, 3), warmup: 3 };
  if (size <= 1000) return { measured: 3, warmup: 1 };
  if (size <= 2000) return { measured: 2, warmup: 1 };
  return { measured: 1, warmup: 0 };
}

function measureReplay(kernel: WasmKernel | null, memory: () => number | null) {
  const result: Record<string, unknown> = {};
  for (const size of replaySizes()) {
    const { journal, stateText } = buildJournal(size);
    const { measured, warmup } = replayIterations(size);
    let typescriptState: GameState | null = null;
    const typescript = timed(
      () => {
        const output = replay(journal);
        if (!output.ok) throw new Error(`TypeScript replay failed: ${output.errorCode}`);
        typescriptState = output.state;
      },
      measured,
      warmup,
    );
    let rust: Sample | null = null;
    let rustRoundtrip: Sample | null = null;
    let parity: boolean | null = null;
    let rustState: GameState | null = null;
    if (kernel) {
      const first = parse<ReplayResponse>(kernel.set_notes_replay(stateText));
      if (!first.ok) throw new Error(`WASM replay failed: ${first.errorCode}`);
      rustState = first.state;
      parity = first.state.notes === `note-${size - 1}`;
      rustRoundtrip = sample(
        () => kernel.state_roundtrip(stateText),
        size <= 1000 ? 3 : 1,
        0,
      );
      rust = sample(
        () => {
          const output = parse<ReplayResponse>(kernel.set_notes_replay(stateText));
          if (!output.ok) throw new Error(`WASM replay failed: ${output.errorCode}`);
        },
        measured,
        warmup,
      );
    }
    const typescriptShape = typescriptState ? stateShape(typescriptState) : null;
    const rustShape = rustState ? stateShape(rustState) : null;
    const finalState = typescriptState ?? rustState;
    result[String(size)] = {
      entries: size,
      inputJournalEntries: size,
      typescript,
      typescriptPerEntry: typescript ? perEntry(typescript, size) : null,
      rust,
      rustPerEntry: rust ? perEntry(rust, size) : null,
      rustRoundtrip,
      parity,
      shapeParity:
        typescriptShape && rustShape
          ? isDeepStrictEqual(
              { journal: typescriptShape.journalEntries, applied: typescriptShape.appliedEntries },
              { journal: rustShape.journalEntries, applied: rustShape.appliedEntries },
            )
          : null,
      shape: rustShape ?? typescriptShape,
      typescriptShape,
      finalStateText: size === 10000 && finalState ? JSON.stringify(finalState) : null,
      wasmMemoryBytes: memory(),
    };
  }
  return result;
}

type NativeResult = {
  op: string;
  iterations?: number;
  medianMs?: number;
  p95Ms?: number;
  meanMs?: number;
  minMs?: number;
  maxMs?: number;
  stateBytes?: number;
  journalEntries?: number;
  appliedEntries?: number;
  inputJournalEntries?: number;
  inputAppliedEntries?: number;
  inputStateBytes?: number;
  inputCloneMs?: number;
  inputRoundtripMs?: number;
  finalCloneMs?: number;
  finalRoundtripMs?: number;
};

function callNative(native: string, args: string[]): NativeResult {
  const output = execFileSync(native, args, { encoding: "utf8", maxBuffer: 1 << 20 });
  return parse<NativeResult>(output);
}

function measureNative(native: string, applyStateJson: string, fixtureText: string) {
  const directory = join(BENCH_ROOT, ".work/native-inputs");
  mkdirSync(directory, { recursive: true });
  const write = (name: string, content: string): string => {
    const path = join(directory, name);
    writeFileSync(path, content);
    return path;
  };
  const nativeCommand = command("bench-native-command-", 0);
  const commandPath = write("command.json", JSON.stringify(nativeCommand));
  const inputsPath = write("inputs.json", inputs(nativeCommand.id));
  const applyPath = write("apply-state.json", applyStateJson);
  const fixturePath = write("fixture-state.json", fixtureText);
  const journalPath = (size: number) => write(`journal-${size}.json`, buildJournal(size).stateText);
  const journal10000 = journalPath(10000);

  const prepare = callNative(native, ["--op", "prepare", "--command", commandPath, "--inputs", inputsPath]);
  const validate = callNative(native, ["--op", "validate", "--state", applyPath, "--command", commandPath, "--inputs", inputsPath]);
  const preview = callNative(native, ["--op", "preview", "--state", applyPath, "--command", commandPath, "--inputs", inputsPath]);
  const apply = callNative(native, ["--op", "apply", "--state", applyPath, "--command", commandPath, "--inputs", inputsPath, "--iterations", "500", "--warmup", "20"]);
  const effect = callNative(native, ["--op", "effect", "--state", fixturePath]);
  const canonical = callNative(native, ["--op", "canonical", "--state", applyPath]);
  const parseApply = callNative(native, ["--op", "parse", "--state", applyPath, "--iterations", "20", "--warmup", "3"]);
  const cloneApply = callNative(native, ["--op", "clone", "--state", applyPath, "--iterations", "10", "--warmup", "2"]);
  const roundtripApply = callNative(native, ["--op", "roundtrip", "--state", applyPath, "--iterations", "10", "--warmup", "2"]);
  const parseFixture = callNative(native, ["--op", "parse", "--state", fixturePath, "--iterations", "20", "--warmup", "3"]);
  const roundtripFixture = callNative(native, ["--op", "roundtrip", "--state", fixturePath, "--iterations", "10", "--warmup", "2"]);
  const parseJournal = callNative(native, ["--op", "parse", "--state", journal10000, "--iterations", "3", "--warmup", "1"]);
  const cloneJournal = callNative(native, ["--op", "clone", "--state", journal10000, "--iterations", "3", "--warmup", "1"]);
  const roundtripJournal = callNative(native, ["--op", "roundtrip", "--state", journal10000, "--iterations", "3", "--warmup", "1"]);
  const journalShape = callNative(native, ["--op", "shape", "--state", journal10000]);

  const replay: Record<string, NativeResult> = {};
  for (const size of replaySizes()) {
    const { measured, warmup } = replayIterations(size);
    replay[String(size)] = callNative(native, [
      "--op",
      "replay",
      "--state",
      journalPath(size),
      "--iterations",
      String(measured),
      "--warmup",
      String(warmup),
    ]);
  }

  return {
    prepare,
    validate,
    preview,
    apply,
    effect,
    canonical,
    parseApply,
    cloneApply,
    roundtripApply,
    parseFixture,
    roundtripFixture,
    parseJournal,
    cloneJournal,
    roundtripJournal,
    journalShape,
    replay,
    journalGrowth: {
      input: journalShape,
      replayed: {
        journalEntries: replay["10000"]?.journalEntries ?? null,
        appliedEntries: replay["10000"]?.appliedEntries ?? null,
        stateBytes: replay["10000"]?.stateBytes ?? null,
        cloneMs: replay["10000"]?.finalCloneMs ?? null,
        roundtripMs: replay["10000"]?.finalRoundtripMs ?? null,
      },
      inputCloneMs: replay["10000"]?.inputCloneMs ?? null,
      inputRoundtripMs: replay["10000"]?.inputRoundtripMs ?? null,
    },
  };
}

function loadFreshWasm(modulePath: string) {
  const require = createRequire(import.meta.url);
  delete require.cache[require.resolve(modulePath)];
  return loadWasmModule(modulePath);
}

function measureWasmMemory(
  modulePath: string,
  inputText: string,
  finalStateText: string | null,
  memory: () => number | null,
  rssBeforeLoad: number,
  rssAfterLoad: number,
) {
  collectGarbage();
  const allocatedAfterReplay = memory();
  const afterGc = memory();
  const rssAfter = process.memoryUsage().rss;

  const freshParse = loadFreshWasm(modulePath);
  const parseJournal = sample(() => freshParse.kernel.state_roundtrip(inputText), 1, 0);
  const freshParseAllocated = freshParse.memory?.buffer.byteLength ?? null;

  const parseFinal = finalStateText
    ? sample(() => {
        const fresh = loadFreshWasm(modulePath);
        fresh.kernel.state_roundtrip(finalStateText);
        return fresh.memory?.buffer.byteLength ?? 0;
      }, 1, 0)
    : null;

  const smallJournal = buildJournal(1000).stateText;
  const freshReplay = loadFreshWasm(modulePath);
  freshReplay.kernel.set_notes_replay(smallJournal);
  const freshReplay1000Allocated = freshReplay.memory?.buffer.byteLength ?? null;

  return {
    liveMemoryObservable: false,
    allocatedAfterReplayBytes: allocatedAfterReplay,
    allocatedAfterGcBytes: afterGc,
    rssBeforeLoadBytes: rssBeforeLoad,
    rssAfterLoadBytes: rssAfterLoad,
    rssAfterBytes: rssAfter,
    rssDeltaBytes: rssAfter - rssBeforeLoad,
    freshParseJournalAllocatedBytes: freshParseAllocated,
    freshReplay1000AllocatedBytes: freshReplay1000Allocated,
    parseJournal,
    parseFinalAllocatedBytes: parseFinal?.median ?? null,
  };
}

function measureWasmInit(kernel: WasmKernel, modulePath: string, initialLoadMs: number, initialMemoryBytes: number | null) {
  const wasmFile = wasmPathFor(modulePath);
  const bytes = readFileSync(wasmFile);
  const freshLoad = sample(() => {
    freshWasm(modulePath);
  }, iterations(10, 3), 2);
  const compile = sample(() => {
    const module = new WebAssembly.Module(bytes);
    if (!(module instanceof WebAssembly.Module)) throw new Error("WASM compile failed");
  }, iterations(20, 5), 3);
  const loadAndFirstCall = sample(() => {
    const fresh = freshWasm(modulePath);
    if (fresh.wire_version() !== 1) throw new Error("unexpected wire version");
  }, iterations(5, 2), 1);

  return {
    initialLoadMs,
    freshLoad,
    compile,
    loadAndFirstCall,
    wireVersion: kernel.wire_version(),
    memoryBytes: initialMemoryBytes,
    rssBytes: process.memoryUsage().rss,
  };
}

async function main(): Promise<void> {
  const fixturePath = join(REPO_ROOT, "src/core/engine/fixtures/legacy-setup-zero-game.json");
  if (WASM_ONLY && !WASM) throw new Error("--wasm-only requires --wasm");
  const fixtureText = readFileSync(fixturePath, "utf8");
  const rssBeforeLoad = process.memoryUsage().rss;
  const loaded = WASM ? loadWasmModule(WASM) : null;
  const rssAfterLoad = process.memoryUsage().rss;
  const kernel = loaded?.kernel ?? null;
  const memory = () => loaded?.memory?.buffer.byteLength ?? null;
  const initialMemory = memory();

  const prepare = measurePrepare(kernel);
  const validate = measureValidate(kernel);
  const preview = measurePreview(kernel);
  const apply = measureApply(kernel);
  const handle = measureHandle(kernel);
  collectGarbage();
  const applyMemory = memory();
  const canonical = measureCanonical(kernel, apply.stateJson);
  const effects = measureEffects(kernel);
  collectGarbage();
  const effectsMemory = memory();
  const replayMetrics = measureReplay(kernel, memory);
  const tenK = replayMetrics["10000"] as { finalStateText?: string } | undefined;
  const finalReplayStateText = tenK?.finalStateText ?? null;
  for (const value of Object.values(replayMetrics)) {
    delete (value as { finalStateText?: string }).finalStateText;
  }
  collectGarbage();

  const wasmMemory = WASM
    ? measureWasmMemory(
        WASM,
        SKIP_LARGE ? buildJournal(1000).stateText : buildJournal(10000).stateText,
        finalReplayStateText,
        memory,
        rssBeforeLoad,
        rssAfterLoad,
      )
    : null;
  const native = NATIVE ? measureNative(NATIVE, apply.stateJson, fixtureText) : null;

  const wasm = loaded && WASM
    ? measureWasmInit(loaded.kernel, WASM, loaded.loadMs, initialMemory)
    : null;

  const bundle = WASM
    ? {
        glue: compression(readFileSync(WASM)),
        wasm: compression(readFileSync(wasmPathFor(WASM))),
        js: DIST ? jsBundleMetrics(DIST) : null,
      }
    : { glue: null, wasm: null, js: DIST ? jsBundleMetrics(DIST) : null };

  const startup = DIST && BROWSER
    ? await measureStartup({ dist: DIST, browserPath: BROWSER, pages: 5, timeoutMs: 30000 })
    : null;

  const result = {
    methodologyVersion: 1,
    mode: MODE,
    measuredAt: new Date().toISOString(),
    environment: {
      ...environment(),
      browser: BROWSER ? { path: BROWSER } : null,
      cpuCount: cpus().length,
    },
    source: {
      head:
        MODE === "baseline"
          ? git("rev-list", "-n", "1", "v0.14.0")
          : git("rev-parse", "HEAD"),
      baselineTag: git("rev-list", "-n", "1", "v0.14.0"),
      branch: MODE === "baseline" ? "v0.14.0" : git("branch", "--show-current"),
    },
    fixture: {
      path: "src/core/engine/fixtures/legacy-setup-zero-game.json",
      sha256: createHash("sha256").update(fixtureText).digest("hex"),
      bytes: Buffer.byteLength(fixtureText),
    },
    metrics: {
      prepare,
      validate,
      preview,
      apply: {
        typescript: apply.typescript,
        rust: apply.rust,
        stateBytes: Buffer.byteLength(apply.stateJson),
        players: Object.keys(apply.state.players).length,
      },
      handle,
      canonical,
      effects,
      replay: replayMetrics,
    },
    memory: {
      afterApplyBytes: applyMemory,
      afterEffectsBytes: effectsMemory,
      afterReplayBytes: memory(),
      rssBytes: process.memoryUsage().rss,
      wasm: wasmMemory,
    },
    native,
    wasm,
    bundle,
    startup,
  };

  if (OUT) {
    writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}

await main();
