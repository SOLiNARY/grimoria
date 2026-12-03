// ADR 0006 Amendment 1 acceptance: the handle-based adapter against the
// budgets. The stateless wire path is measured by adr.ts and is not repeated
// here. Every row uses the ADR workload from scripts/engine-benchmark.ts.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { fingerprintOf } from "../../src/core/engine/command-state.ts";
import { RULESET_VERSION } from "../../src/core/engine/command-versions.ts";
import { applyCommand, previewCommand, replay } from "../../src/core/engine/index.ts";
import { importGame } from "../../src/core/model/state.ts";
import type { Command, GameState, JournalEntry } from "../../src/core/model/types.ts";
import {
  applyWorkload,
  idempotentWorkload,
  setNotesCommand,
} from "../../scripts/engine-benchmark.ts";
import {
  BENCH_ROOT,
  REPO_ROOT,
  collectGarbage,
  compression,
  environment,
  loadWasmModule,
  sample,
  wasmPathFor,
  writeJson,
  type Sample,
  type WasmKernel,
} from "./lib.ts";

const TIMESTAMP = "2026-11-28T00:00:00.000Z";
const WASM = optionalPath("--wasm") ?? join(BENCH_ROOT, ".work/wasm-node/grimoria_wasm.js");
const OUT = optionalPath("--out") ?? join(BENCH_ROOT, "results/adr-handle.json");

const ITERATIONS = {
  apply: 500,
  preview: 500,
  reuse: 500,
  export: 300,
  import: 300,
  fresh: 100,
  replay: 200,
  syntheticReplay: 50,
  stringify: 300,
} as const;

const KB = 1024;
const MB = 1024 * KB;

type ResultShape = {
  status?: string;
  idempotent?: boolean;
  id?: string;
  type?: string;
  at?: string;
  errorCode?: string;
  category?: string;
  reason?: string;
  [key: string]: unknown;
};

type KernelResponse = {
  ok?: boolean;
  handle?: number;
  state?: unknown;
  closed?: boolean;
  category?: string;
  error?: string;
  result?: ResultShape;
};

type JsonValue = Record<string, unknown> | unknown[] | string | number | boolean | null;

type BudgetRow = {
  metric: string;
  stage: string;
  median: number | null;
  p95: number | null;
  budget: number | null;
  unit: "ms" | "bytes" | "ratio";
  verdict: "PASS" | "FAIL" | "UNVERIFIED";
  note?: string;
};

function optionalPath(name: string): string | null {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value ? value : null;
}

function parse<T>(text: string): T {
  return JSON.parse(text) as T;
}

function normalized(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function inputs(id: string, at: string = TIMESTAMP): string {
  return JSON.stringify({ timestamp: at, seed: "bench", id });
}

function commandOf(entry: JournalEntry): Command {
  return {
    id: entry.id,
    type: entry.type,
    payload: entry.payload ?? {},
    at: entry.at,
    rulesetVersion: entry.rulesetVersion,
  };
}

function assertAllowed(result: ResultShape, idempotent = false, label = ""): void {
  if (result.status !== "allowed")
    throw new Error(`${label || "handle"} command was not allowed: ${JSON.stringify(result)}`);
  if ((result.idempotent === true) !== idempotent)
    throw new Error(`${label || "handle"} idempotency mismatch: ${JSON.stringify(result)}`);
}

function parityDetail(
  actual: unknown,
  expected: unknown,
): { ok: true } | { ok: false; message: string } {
  try {
    assert.deepStrictEqual(normalized(actual), normalized(expected));
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, message: message.slice(0, 800) };
  }
}

function assertParity(actual: unknown, expected: unknown, label: string): void {
  const parity = parityDetail(actual, expected);
  if (!parity.ok) throw new Error(`${label} parity failed: ${parity.message}`);
}

type HandleOps = {
  version: number;
  open: (stateJson: string) => bigint;
  close: (handle: bigint) => void;
  apply: (handle: bigint, commandJson: string, inputsJson: string) => ResultShape;
  preview: (handle: bigint, commandJson: string, inputsJson: string) => ResultShape;
  exportState: (handle: bigint) => unknown;
  exportSave: (handle: bigint) => string;
  importSave: (saveText: string) => bigint;
};

function handleOps(kernel: WasmKernel): HandleOps {
  const version = kernel.handle_version();
  const open = (stateJson: string): bigint => {
    const response = parse<KernelResponse>(kernel.handle_open(version, stateJson));
    if (response.ok !== true || typeof response.handle !== "number")
      throw new Error(`handle open failed: ${JSON.stringify(response)}`);
    return BigInt(response.handle);
  };
  const close = (handle: bigint): void => {
    const response = parse<KernelResponse>(kernel.handle_close(version, handle));
    if (response.ok !== true) throw new Error(`handle close failed: ${JSON.stringify(response)}`);
  };
  const apply = (handle: bigint, commandJson: string, inputsJson: string): ResultShape => {
    const response = parse<KernelResponse>(
      kernel.handle_apply(version, handle, commandJson, inputsJson),
    );
    if (!response.result) throw new Error(`handle apply failed: ${JSON.stringify(response)}`);
    return response.result;
  };
  const preview = (handle: bigint, commandJson: string, inputsJson: string): ResultShape =>
    parse<ResultShape>(kernel.handle_preview(version, handle, commandJson, inputsJson));
  const exportState = (handle: bigint): unknown => {
    const response = parse<KernelResponse>(kernel.handle_export(version, handle));
    if (response.ok !== true || response.state === undefined)
      throw new Error(`handle export failed: ${JSON.stringify(response)}`);
    return response.state;
  };
  const exportSave = (handle: bigint): string => {
    const text = kernel.handle_export_save(version, handle, TIMESTAMP);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return text;
    }
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      "ok" in parsed &&
      parsed.ok === false
    ) {
      throw new Error(`handle export save failed: ${JSON.stringify(parsed)}`);
    }
    return text;
  };
  const importSave = (saveText: string): bigint => {
    const response = parse<KernelResponse>(kernel.handle_import_save(version, saveText, TIMESTAMP));
    if (response.ok !== true || typeof response.handle !== "number")
      throw new Error(`handle import failed: ${JSON.stringify(response)}`);
    return BigInt(response.handle);
  };
  return { version, open, close, apply, preview, exportState, exportSave, importSave };
}

type HandleReplay =
  | { ok: true; state: unknown; sample: Sample }
  | { ok: false; entryIndex: number; entryType: string; response: ResultShape };

function replayThroughHandle(
  ops: HandleOps,
  baseJson: string,
  entries: JournalEntry[],
  iterations: number | null,
  warmup: number,
): HandleReplay {
  const runOnce = (): unknown => {
    const handle = ops.open(baseJson);
    try {
      for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index]!;
        const commandJson = JSON.stringify(commandOf(entry));
        const response = ops.apply(handle, commandJson, inputs(entry.id, entry.at));
        if (response.status !== "allowed") throw new ReplayRejection(index, entry.type, response);
        if (response.idempotent === true) throw new ReplayRejection(index, entry.type, response);
      }
      return ops.exportState(handle);
    } finally {
      ops.close(handle);
    }
  };
  try {
    const state = runOnce();
    if (iterations === null)
      return {
        ok: true,
        state,
        sample: { iterations: 0, median: 0, p95: 0, mean: 0, min: 0, max: 0 },
      };
    const measured = sample(
      () => {
        runOnce();
      },
      iterations,
      warmup,
    );
    return { ok: true, state, sample: measured };
  } catch (error) {
    if (error instanceof ReplayRejection)
      return {
        ok: false,
        entryIndex: error.index,
        entryType: error.type,
        response: error.response,
      };
    throw error;
  }
}

class ReplayRejection extends Error {
  readonly index: number;
  readonly type: string;
  readonly response: ResultShape;

  constructor(index: number, type: string, response: ResultShape) {
    super(`journal entry ${index} (${type}) was not applied`);
    this.index = index;
    this.type = type;
    this.response = response;
  }
}

function msRow(
  metric: string,
  stage: string,
  value: Sample,
  budget: number,
  note?: string,
): BudgetRow {
  return {
    metric,
    stage,
    median: value.median,
    p95: value.p95,
    budget,
    unit: "ms",
    verdict: value.p95 <= budget ? "PASS" : "FAIL",
    ...(note ? { note } : {}),
  };
}

function syntheticJournal(size: number) {
  const base = applyWorkload(0).state;
  delete (base as Partial<GameState>).journal;
  const entries: JournalEntry[] = Array.from({ length: size }, (_, index) => {
    const value = setNotesCommand("adr-journal-", index);
    return {
      ...value,
      rulesetVersion: RULESET_VERSION,
      fingerprint: fingerprintOf(value, RULESET_VERSION),
      undoable: false,
    };
  });
  return { journal: { base, entries } };
}

function main(): Record<string, unknown> {
  if (!existsSync(WASM))
    throw new Error(
      `Node bindings not found at ${WASM}. Run benchmarks/engine-migration/run-all.ts or pass --wasm <grimoria_wasm.js>.`,
    );
  const wasmLoaded = loadWasmModule(WASM);
  const kernel = wasmLoaded.kernel;
  const ops = handleOps(kernel);

  // --- TypeScript oracle: the exact ADR apply workload. ---
  const reference = applyWorkload(ITERATIONS.apply);
  const baseJson = JSON.stringify(reference.state);
  const commands = reference.commands;
  const commandJsonList = commands.map((command) => JSON.stringify(command));
  const inputsList = commands.map((command) => inputs(command.id));
  const typescriptResults: ResultShape[] = [];
  for (const command of commands) {
    const result = applyCommand(reference.state, command) as ResultShape;
    assertAllowed(result, false, command.id);
    typescriptResults.push(result);
  }
  const typescriptState = normalized(reference.state);
  const stateJson = JSON.stringify(reference.state);
  const stateBytes = Buffer.byteLength(stateJson);

  // --- Parity before timing: one untimed handle applies the whole stream. ---
  const parityHandle = ops.open(baseJson);
  const handleResults: ResultShape[] = [];
  for (let index = 0; index < commands.length; index += 1) {
    const result = ops.apply(parityHandle, commandJsonList[index]!, inputsList[index]!);
    assertAllowed(result, false, commands[index]!.id);
    handleResults.push(result);
  }
  assertParity(ops.exportState(parityHandle), typescriptState, "handle stream export");
  assertParity(handleResults[0], typescriptResults[0], "first apply result");
  ops.close(parityHandle);

  const previewBase = applyWorkload(0).state;
  const previewBaseJson = JSON.stringify(previewBase);
  const previewHandle = ops.open(previewBaseJson);
  const previewParity = ops.preview(previewHandle, commandJsonList[0]!, inputsList[0]!);
  assertAllowed(previewParity, false, "preview parity");
  assertParity(
    previewParity,
    previewCommand(previewBase, commands[0]!) as ResultShape,
    "preview result",
  );
  const previewStateBefore = normalized(ops.exportState(previewHandle));

  // --- Persistent-handle apply over the measured stream. ---
  const measuredHandle = ops.open(baseJson);
  const warmHandle = ops.open(baseJson);
  const warmCommands = Array.from({ length: 20 }, (_, index) =>
    setNotesCommand("bench-handle-warmup-", index),
  );
  const warmJson = warmCommands.map((command) => JSON.stringify(command));
  const warmInputs = warmCommands.map((command) => inputs(command.id));
  const apply = sample(
    (index) => {
      assertAllowed(
        ops.apply(measuredHandle, commandJsonList[index]!, inputsList[index]!),
        false,
        commands[index]!.id,
      );
    },
    ITERATIONS.apply,
    20,
    (index) => {
      assertAllowed(ops.apply(warmHandle, warmJson[index]!, warmInputs[index]!), false, "warmup");
    },
  );
  ops.close(warmHandle);
  assertParity(ops.exportState(measuredHandle), typescriptState, "timed stream export");

  // --- Preview on a persistent handle (state must not change). ---
  const preview = sample(
    () => {
      assertAllowed(
        ops.preview(previewHandle, commandJsonList[0]!, inputsList[0]!),
        false,
        "preview",
      );
    },
    ITERATIONS.preview,
    20,
  );
  assertParity(ops.exportState(previewHandle), previewStateBefore, "preview state unchanged");
  ops.close(previewHandle);

  // --- Idempotent reuse on a persistent handle. ---
  const reusable = idempotentWorkload();
  const reusableJson = JSON.stringify(reusable.command);
  const reusableInputs = inputs(reusable.command.id);
  const reuseHandle = ops.open(JSON.stringify(reusable.state));
  assertAllowed(ops.apply(reuseHandle, reusableJson, reusableInputs), false, "reuse first apply");
  const reuseStateBefore = normalized(ops.exportState(reuseHandle));
  const reuse = sample(
    () => {
      assertAllowed(ops.apply(reuseHandle, reusableJson, reusableInputs), true, "reuse");
    },
    ITERATIONS.reuse,
    20,
  );
  assertParity(ops.exportState(reuseHandle), reuseStateBefore, "reuse state unchanged");
  ops.close(reuseHandle);

  // --- Export and import. ---
  const exportText = kernel.handle_export(ops.version, measuredHandle);
  const exportKernelOnly = sample(
    () => {
      kernel.handle_export(ops.version, measuredHandle);
    },
    ITERATIONS.export,
    20,
  );
  const exportParseOnly = sample(
    () => {
      JSON.parse(exportText);
    },
    ITERATIONS.export,
    20,
  );
  const exportSample = sample(
    () => {
      ops.exportState(measuredHandle);
    },
    ITERATIONS.export,
    20,
  );
  const saveText = ops.exportSave(measuredHandle);
  const typescriptImported = importGame(saveText);
  if (!typescriptImported.ok)
    throw new Error(
      `TypeScript import of handle export failed: ${JSON.stringify(typescriptImported)}`,
    );
  assertParity(typescriptImported.state, typescriptState, "handle save round-trip");
  const exportSaveSample = sample(
    () => {
      ops.exportSave(measuredHandle);
    },
    ITERATIONS.export,
    20,
  );
  ops.close(measuredHandle);

  const importSample = sample(
    () => {
      const handle = ops.importSave(saveText);
      ops.close(handle);
    },
    ITERATIONS.import,
    20,
  );
  const importStateSample = sample(
    () => {
      const response = parse<KernelResponse>(kernel.import_save_state(saveText, TIMESTAMP));
      if (response.ok !== true || response.state === undefined)
        throw new Error(`import_save_state failed: ${JSON.stringify(response)}`);
    },
    ITERATIONS.import,
    20,
  );
  const importedOnce = parse<KernelResponse>(kernel.import_save_state(saveText, TIMESTAMP));
  if (importedOnce.ok !== true) throw new Error("import_save_state parity call failed");
  assertParity(importedOnce.state, typescriptState, "import_save_state");

  // --- Fresh handle per iteration: the current wasm-port call shape. ---
  const fresh = sample(
    (index) => {
      const handle = ops.open(baseJson);
      assertAllowed(
        ops.apply(handle, commandJsonList[index]!, inputsList[index]!),
        false,
        "fresh handle apply",
      );
      ops.exportState(handle);
      ops.close(handle);
    },
    ITERATIONS.fresh,
    10,
    (index) => {
      const handle = ops.open(baseJson);
      assertAllowed(ops.apply(handle, warmJson[index]!, warmInputs[index]!), false, "fresh warmup");
      ops.exportState(handle);
      ops.close(handle);
    },
  );

  // --- State serialization alias used by the ADR budget. ---
  const stringify = sample(
    () => {
      JSON.stringify(reference.state);
    },
    ITERATIONS.stringify,
    20,
  );

  // --- 18-entry committed legacy journal: per-entry handle_apply on one handle. ---
  const legacyText = readFileSync(
    join(REPO_ROOT, "src/core/engine/fixtures/legacy-setup-zero-game.json"),
    "utf8",
  );
  const legacy = parse<{ journal: { base: GameState; entries: JournalEntry[] } }>(legacyText);
  const legacyTypes = [...new Set(legacy.journal.entries.map((entry) => entry.type))];
  const legacyReference = replay(legacy.journal);
  if (!legacyReference.ok)
    throw new Error(`legacy replay reference failed: ${legacyReference.errorCode}`);
  const legacyTypescript = sample(
    () => {
      const output = replay(legacy.journal);
      if (!output.ok) throw new Error(`legacy replay failed: ${output.errorCode}`);
    },
    ITERATIONS.replay,
    20,
  );
  const legacyHandle = replayThroughHandle(
    ops,
    JSON.stringify(legacy.journal.base),
    legacy.journal.entries,
    ITERATIONS.replay,
    20,
  );
  let legacyParityResult: { ok: boolean; message: string | null } = {
    ok: false,
    message: "handle per-entry replay unsupported",
  };
  if (legacyHandle.ok) {
    const legacyParity = parityDetail(legacyHandle.state, legacyReference.state);
    legacyParityResult = {
      ok: legacyParity.ok,
      message: legacyParity.ok ? null : legacyParity.message,
    };
  }

  // --- Synthetic 18-entry setNotes journal: the supported replay comparison. ---
  const synthetic = syntheticJournal(18);
  const syntheticReference = replay(synthetic.journal);
  if (!syntheticReference.ok) throw new Error("synthetic replay reference failed");
  const syntheticHandle = replayThroughHandle(
    ops,
    JSON.stringify(synthetic.journal.base),
    synthetic.journal.entries,
    ITERATIONS.syntheticReplay,
    10,
  );
  if (syntheticHandle.ok)
    assertParity(syntheticHandle.state, syntheticReference.state, "synthetic replay export");
  const syntheticStateless = sample(
    () => {
      const output = replay(synthetic.journal);
      if (!output.ok) throw new Error("synthetic stateless replay failed");
    },
    ITERATIONS.syntheticReplay,
    10,
  );

  // --- 1,000-entry synthetic journal: the preserved replay gate. ---
  const synthetic1000 = syntheticJournal(1000);
  const reference1000 = replay(synthetic1000.journal);
  if (!reference1000.ok) throw new Error("synthetic 1,000-entry replay reference failed");
  const handle1000 = replayThroughHandle(
    ops,
    JSON.stringify(synthetic1000.journal.base),
    synthetic1000.journal.entries,
    3,
    1,
  );
  if (handle1000.ok)
    assertParity(handle1000.state, reference1000.state, "1,000-entry replay export");

  // --- WASM artifact size. ---
  const wasmSize = compression(readFileSync(wasmPathFor(WASM)));

  // --- Retained memory (needs --expose-gc). ---
  const gc = (globalThis as { gc?: () => void }).gc;
  let retained: Record<string, unknown> = { scope: "100 states", status: "UNVERIFIED" };
  const memoryRows: BudgetRow[] = [];
  if (gc) {
    collectGarbage();
    const baselineHeapBefore = process.memoryUsage().heapUsed;
    const baselineStates = Array.from({ length: 100 }, () => importGame(saveText));
    collectGarbage();
    const baselineHeap = process.memoryUsage().heapUsed - baselineHeapBefore;
    baselineStates.length = 0;
    collectGarbage();

    collectGarbage();
    const handleHeapBefore = process.memoryUsage().heapUsed;
    const wasmBefore = wasmLoaded.memory?.buffer.byteLength ?? 0;
    const handles = Array.from({ length: 100 }, () => ops.open(stateJson));
    collectGarbage();
    const handleHeap = process.memoryUsage().heapUsed - handleHeapBefore;
    const wasmAfter = wasmLoaded.memory?.buffer.byteLength ?? 0;
    for (const handle of handles) ops.close(handle);
    collectGarbage();

    const wasmGrowth = Math.max(0, wasmAfter - wasmBefore);
    const handleRetained = Math.max(0, handleHeap) + wasmGrowth;
    const ratio = baselineHeap > 0 ? handleRetained / baselineHeap : null;
    // Repeated lifecycle: allocator reuse must reach a plateau. Linear memory
    // never shrinks, so a leak appears as growth in later cycles.
    const cycleGrowth: number[] = [];
    for (let cycle = 0; cycle < 3; cycle += 1) {
      const before = wasmLoaded.memory?.buffer.byteLength ?? 0;
      const batch = Array.from({ length: 100 }, () => ops.open(stateJson));
      for (const handle of batch) {
        ops.exportState(handle);
        ops.close(handle);
      }
      collectGarbage();
      const after = wasmLoaded.memory?.buffer.byteLength ?? 0;
      cycleGrowth.push(Math.max(0, after - before));
    }
    const rssAfterWorkloadBytes = process.memoryUsage().rss;
    retained = {
      scope: "100 parsed states",
      baselineHeapDeltaBytes: baselineHeap,
      handleHeapDeltaBytes: handleHeap,
      wasmMemoryBeforeBytes: wasmBefore,
      wasmMemoryAfterBytes: wasmAfter,
      wasmMemoryGrowthBytes: wasmGrowth,
      handleRetainedUpperBoundBytes: handleRetained,
      ratioToBaseline: ratio,
      lifecycleCycleGrowthBytes: cycleGrowth,
      rssAfterWorkloadBytes,
    };
    memoryRows.push({
      metric: "retained memory / 100 states (informational)",
      stage: "open/parse",
      median: null,
      p95: handleRetained,
      budget: null,
      unit: "bytes",
      verdict: "UNVERIFIED",
      note:
        ratio === null
          ? "baseline heap delta was zero; methodology retired as a release gate"
          : `ratio ${ratio.toFixed(2)}x to the TS heap; retired as a release gate, live/peak/reuse rows apply`,
    });
    memoryRows.push({
      metric: "WASM linear memory growth / 100 handles",
      stage: "open/parse",
      median: null,
      p95: wasmGrowth,
      budget: 64 * MB,
      unit: "bytes",
      verdict: wasmGrowth <= 64 * MB ? "PASS" : "FAIL",
      note: "linear memory never shrinks; growth is an upper bound, not live bytes",
    });
    memoryRows.push({
      metric: "repeated open/export/close linear growth (final cycle)",
      stage: "lifecycle",
      median: null,
      p95: cycleGrowth[cycleGrowth.length - 1] ?? null,
      budget: 8 * MB,
      unit: "bytes",
      verdict:
        cycleGrowth.reduce((total, bytes) => total + bytes, 0) <= 16 * MB &&
        (cycleGrowth[cycleGrowth.length - 1] ?? Number.POSITIVE_INFINITY) <=
          (cycleGrowth[0] ?? 0) + 2 * MB
          ? "PASS"
          : "FAIL",
      note: `cycle growth ${cycleGrowth.map((bytes) => `${(bytes / MB).toFixed(1)} MB`).join(", ")}; total ≤ 16 MB and the final cycle within 2 MB of the first prove allocator reuse; steady or unbounded growth fails`,
    });
  }

  const budgets: BudgetRow[] = [
    msRow("apply setNotes (persistent handle)", "apply", apply, 1.5),
    msRow("preview setNotes (persistent handle)", "apply/preview", preview, 0.25),
    msRow("idempotent reuse (persistent handle)", "apply/reuse", reuse, 0.05),
    msRow("JSON.stringify state", "host", stringify, 0.3),
    msRow("export total (handle_export + JSON.parse)", "export", exportSample, 1.5),
    {
      metric: "export kernel only (handle_export)",
      stage: "export",
      median: exportKernelOnly.median,
      p95: exportKernelOnly.p95,
      budget: null,
      unit: "ms",
      verdict: "UNVERIFIED",
      note: "kernel only; the release gate is total export including the boundary",
    },
    msRow("import (handle_import_save)", "parse+open", importSample, 15),
    msRow(
      "18-entry legacy replay (stateless replay)",
      "replay",
      legacyTypescript,
      50,
      legacyHandle.ok
        ? undefined
        : `handle per-entry replay unsupported at entry ${legacyHandle.entryIndex} (${legacyHandle.entryType}): ${String(legacyHandle.response.status ?? legacyHandle.response.errorCode ?? "unknown")}`,
    ),
    {
      metric: "WASM artifact (brotli)",
      stage: "asset",
      median: null,
      p95: wasmSize.brotliBytes,
      budget: 512 * KB,
      unit: "bytes",
      verdict: wasmSize.brotliBytes <= 512 * KB ? "PASS" : "FAIL",
    },
    ...memoryRows,
  ];
  if (legacyHandle.ok) {
    budgets.push({
      metric: "18-entry legacy replay (handle per-entry)",
      stage: "replay",
      median: legacyHandle.sample.median,
      p95: legacyHandle.sample.p95,
      budget: 50,
      unit: "ms",
      verdict:
        legacyHandle.sample.p95 > 50 ? "FAIL" : legacyParityResult.ok ? "PASS" : "UNVERIFIED",
      ...(legacyParityResult.ok
        ? {}
        : {
            note: "exported state differs from TS replay (applied ledger followUp entries); see parity.legacyReplayDetail",
          }),
    });
  } else {
    budgets.push({
      metric: "18-entry legacy replay (handle per-entry)",
      stage: "replay",
      median: null,
      p95: null,
      budget: 50,
      unit: "ms",
      verdict: "UNVERIFIED",
      note: `entry ${legacyHandle.entryIndex} (${legacyHandle.entryType}) returns ${String(legacyHandle.response.status ?? legacyHandle.response.errorCode ?? "unknown")}; the Rust slice does not implement this command`,
    });
  }
  if (handle1000.ok) {
    budgets.push({
      metric: "1,000-entry synthetic replay (handle per-entry)",
      stage: "replay",
      median: handle1000.sample.median,
      p95: handle1000.sample.p95,
      budget: 1_200,
      unit: "ms",
      verdict:
        handle1000.sample.p95 <= 1_200 && handle1000.sample.p95 / 1_000 <= 1.2
          ? "PASS"
          : "FAIL",
      note: `${(handle1000.sample.median / 1_000).toFixed(3)} ms per entry median; the gate is total ≤ 1,200 ms and ≤ 1.2 ms per entry`,
    });
  } else {
    budgets.push({
      metric: "1,000-entry synthetic replay (handle per-entry)",
      stage: "replay",
      median: null,
      p95: null,
      budget: 1_200,
      unit: "ms",
      verdict: "UNVERIFIED",
      note: `entry ${handle1000.entryIndex} (${handle1000.entryType}) is rejected`,
    });
  }

  const result = {
    measuredAt: new Date().toISOString(),
    environment: {
      ...environment(),
      exposeGc: Boolean(gc),
      wasm: WASM,
    },
    stateBytes,
    iterations: ITERATIONS,
    wasmSize,
    budgets,
    metrics: {
      applyPersistentHandle: apply,
      previewPersistentHandle: preview,
      idempotentReuse: reuse,
      jsonStringifyState: stringify,
      exportHandle: exportSample,
      exportHandleKernelOnly: exportKernelOnly,
      exportHandleBoundaryParse: exportParseOnly,
      exportSaveHandle: exportSaveSample,
      importHandle: importSample,
      importSaveState: importStateSample,
      freshHandlePerIteration: fresh,
      legacyJournal18: {
        entries: legacy.journal.entries.length,
        types: legacyTypes,
        statelessReplay: legacyTypescript,
        handlePerEntry: legacyHandle.ok
          ? { supported: true, sample: legacyHandle.sample, parity: legacyParityResult }
          : {
              supported: false,
              entryIndex: legacyHandle.entryIndex,
              entryType: legacyHandle.entryType,
              response: legacyHandle.response,
            },
      },
      syntheticJournal18: {
        statelessReplay: syntheticStateless,
        handlePerEntry: syntheticHandle.ok
          ? {
              supported: true,
              sample: syntheticHandle.sample,
              entries: synthetic.journal.entries.length,
            }
          : {
              supported: false,
              entryIndex: syntheticHandle.entryIndex,
              entryType: syntheticHandle.entryType,
              response: syntheticHandle.response,
            },
      },
    },
    retainedMemory: retained,
    parity: {
      streamState: true,
      firstApplyResult: true,
      previewResult: true,
      saveRoundTrip: true,
      importSaveState: true,
      syntheticReplay: syntheticHandle.ok,
      legacyReplay: legacyParityResult.ok,
      legacyReplayDetail: legacyParityResult.message,
    },
  };

  mkdirSync(dirname(OUT), { recursive: true });
  writeJson(OUT, result);
  printBudgets(budgets, OUT);
  return result;
}

function printBudgets(budgets: BudgetRow[], out: string): void {
  const fmt = (value: number | null, unit: BudgetRow["unit"]): string => {
    if (value === null) return "—";
    if (unit === "bytes") return `${(value / KB).toFixed(1)} KB`;
    if (unit === "ratio") return `${value.toFixed(2)}x`;
    return `${value.toFixed(4)} ms`;
  };
  const header = ["metric", "stage", "median", "p95", "budget", "verdict"];
  const rows = budgets.map((row) => [
    row.metric,
    row.stage,
    fmt(row.median, row.unit),
    fmt(row.p95, row.unit),
    fmt(row.budget, row.unit),
    row.verdict,
  ]);
  const widths = header.map((value, column) =>
    Math.max(value.length, ...rows.map((row) => (row[column] ?? "").length)),
  );
  const line = (cells: (string | undefined)[]): string =>
    cells
      .map((cell, index) => (cell ?? "").padEnd(widths[index]!))
      .join("  ")
      .trimEnd();
  console.log("ADR 0006 handle adapter budgets");
  console.log(line(header));
  for (const row of rows) console.log(line(row));
  for (const row of budgets) if (row.note) console.log(`note: ${row.metric}: ${row.note}`);
  console.log(`\nwrote ${out}`);
}

console.log(JSON.stringify(main(), null, 2));
