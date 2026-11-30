// ADR 0006 metrics that the main matrix does not cover.
// The original ADR workloads are imported from scripts/engine-benchmark.ts.
// Synthetic setNotes journals are reported separately.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { fingerprintOf } from "../../src/core/engine/command-state.ts";
import { applyCommand } from "../../src/core/engine/commands.ts";
import { RULESET_VERSION } from "../../src/core/engine/command-versions.ts";
import { replay } from "../../src/core/engine/replay.ts";
import { createGame, exportGame, importGame } from "../../src/core/model/state.ts";
import type { Command, GameState, JournalEntry } from "../../src/core/model/types.ts";
import {
  applyWorkload,
  idempotentWorkload,
} from "../../scripts/engine-benchmark.ts";
import {
  BENCH_ROOT,
  REPO_ROOT,
  collectGarbage,
  loadWasmModule,
  sample,
  writeJson,
  type Sample,
} from "./lib.ts";

const TIMESTAMP = "2026-11-28T00:00:00.000Z";
const WASM = optionalPath("--wasm");
const NATIVE = optionalPath("--native");
const OUT = optionalPath("--out") ?? join(BENCH_ROOT, "results/adr.json");

function optionalPath(name: string): string | null {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value ? value : null;
}

function command(prefix: string, index: number): Command {
  return {
    id: `${prefix}${index}`,
    type: "setNotes",
    payload: { notes: `note-${index}` },
    at: TIMESTAMP,
  };
}

function inputs(id: string): string {
  return JSON.stringify({ timestamp: TIMESTAMP, seed: "bench", id });
}

function allowed(result: { status?: string; idempotent?: boolean }, idempotent = false): void {
  if (result.status !== "allowed")
    throw new Error(`ADR benchmark command was not allowed: ${JSON.stringify(result)}`);
  if ((result.idempotent === true) !== idempotent) throw new Error("ADR idempotency mismatch");
}

function syntheticJournal(size: number) {
  const base = createGame(7);
  delete (base as Partial<GameState>).journal;
  const entries: JournalEntry[] = Array.from({ length: size }, (_, index) => {
    const value = command("adr-journal-", index);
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

function nativeReplay(statePath: string, iterations: number, warmup: number) {
  return JSON.parse(
    execFileSync(
      NATIVE!,
      ["--op", "replay", "--state", statePath, "--iterations", String(iterations), "--warmup", String(warmup)],
      { encoding: "utf8" },
    ),
  ) as Record<string, unknown>;
}

function main(): Record<string, unknown> {
  const wasmLoaded = WASM ? loadWasmModule(WASM) : null;
  const wasmKernel = wasmLoaded?.kernel ?? null;

  // Original ADR apply workload: exact ids and payloads from the committed harness.
  const workload = applyWorkload(500);
  for (const value of workload.commands) allowed(applyCommand(workload.state, value));

  const stringify = sample(() => JSON.stringify(workload.state), 300, 20);
  const exported = exportGame(workload.state);
  const exportLatency = sample(() => exportGame(workload.state), 300, 20);
  const importLatency = sample(() => importGame(exported), 300, 20);

  // Original ADR idempotent workload.
  const reusable = idempotentWorkload();
  allowed(applyCommand(reusable.state, reusable.command));
  const idempotent = sample(
    () => allowed(applyCommand(reusable.state, reusable.command), true),
    300,
    10,
  );

  let idempotentWasm: Sample | null = null;
  if (wasmKernel) {
    const commandJson = JSON.stringify(reusable.command);
    const inputsJson = inputs(reusable.command.id);
    const first = JSON.parse(
      wasmKernel.set_notes_apply(JSON.stringify(createGame(7)), commandJson, inputsJson),
    ) as { result: { status: string }; state: GameState };
    allowed(first.result);
    const stateAfter = JSON.stringify(first.state);
    idempotentWasm = sample(() => {
      const output = JSON.parse(
        wasmKernel.set_notes_apply(stateAfter, commandJson, inputsJson),
      ) as { result: { status: string; idempotent?: boolean } };
      allowed(output.result, true);
    }, 300, 10);
  }

  let retainedMemory: Record<string, number> | null = null;
  if ((globalThis as { gc?: () => void }).gc) {
    collectGarbage();
    const before = process.memoryUsage().heapUsed;
    const retained = Array.from({ length: 100 }, () => importGame(exported));
    collectGarbage();
    retainedMemory = { heapDelta100StatesBytes: process.memoryUsage().heapUsed - before };
    retained.length = 0;
    collectGarbage();
  }

  // Original ADR 18-entry legacy journal: committed fixture, exact entries.
  const legacyText = readFileSync(
    join(REPO_ROOT, "src/core/engine/fixtures/legacy-setup-zero-game.json"),
    "utf8",
  );
  const legacy = JSON.parse(legacyText) as {
    journal: { base: GameState; entries: JournalEntry[] };
  };
  const legacyEntries = legacy.journal.entries.length;
  const legacyTypes = [...new Set(legacy.journal.entries.map((entry) => entry.type))];
  const legacyTypescript = sample(() => {
    const output = replay(legacy.journal);
    if (!output.ok) throw new Error(`legacy replay failed: ${output.errorCode}`);
  }, 200, 20);

  let legacyWasm: Record<string, unknown> | null = null;
  if (wasmKernel) {
    const first = JSON.parse(wasmKernel.set_notes_replay(legacyText)) as {
      ok: boolean;
      errorCode?: string;
    };
    if (first.ok) {
      legacyWasm = {
        supported: true,
        samples: sample(() => {
          const output = JSON.parse(wasmKernel.set_notes_replay(legacyText)) as { ok: boolean };
          if (!output.ok) throw new Error("legacy WASM replay failed");
        }, 200, 20),
      };
    } else {
      legacyWasm = { supported: false, errorCode: first.errorCode ?? "unknown" };
    }
  }

  let legacyNative: Record<string, unknown> | null = null;
  if (NATIVE) {
    mkdirSync(join(BENCH_ROOT, ".work"), { recursive: true });
    const statePath = join(BENCH_ROOT, ".work/adr-legacy.json");
    writeFileSync(statePath, legacyText);
    const output = nativeReplay(statePath, 1, 0);
    legacyNative = output.ok === true
      ? { supported: true, output }
      : { supported: false, errorCode: output.errorCode ?? "unknown", output };
  }

  // Synthetic setNotes journal: reported separately, never as the ADR workload.
  const entry18 = syntheticJournal(18);
  const syntheticTypescript = sample(() => {
    const output = replay(entry18.journal);
    if (!output.ok) throw new Error("synthetic 18-entry TypeScript replay failed");
  }, 50, 10);

  let syntheticWasm: Sample | null = null;
  let wasmAllocated: number | null = null;
  if (wasmKernel) {
    const first = JSON.parse(wasmKernel.set_notes_replay(entry18.stateText)) as { ok: boolean };
    if (!first.ok) throw new Error("synthetic 18-entry WASM replay failed");
    syntheticWasm = sample(() => {
      const output = JSON.parse(wasmKernel.set_notes_replay(entry18.stateText)) as { ok: boolean };
      if (!output.ok) throw new Error("synthetic 18-entry WASM replay failed");
    }, 50, 10);
    wasmAllocated = wasmLoaded?.memory?.buffer.byteLength ?? null;
  }

  let syntheticNative: Record<string, unknown> | null = null;
  if (NATIVE) {
    const statePath = join(BENCH_ROOT, ".work/adr-synthetic-18.json");
    writeFileSync(statePath, entry18.stateText);
    syntheticNative = nativeReplay(statePath, 50, 10);
  }

  const result = {
    measuredAt: new Date().toISOString(),
    stateBytes: Buffer.byteLength(JSON.stringify(workload.state)),
    metrics: {
      jsonStringifyState: stringify,
      exportGame: exportLatency,
      importGame: importLatency,
      idempotentReuse: idempotent,
      idempotentReuseWasm: idempotentWasm,
      legacyJournal18: {
        entries: legacyEntries,
        types: legacyTypes,
        typescript: legacyTypescript,
        wasm: legacyWasm,
        native: legacyNative,
      },
      syntheticJournal18: {
        typescript: syntheticTypescript,
        wasm: syntheticWasm,
        native: syntheticNative,
      },
    },
    retainedMemory: {
      scope: "typescript-heap-100-imported-states",
      ...retainedMemory,
    },
    wasmAllocatedBytes: wasmAllocated,
    wasmRetainedMemory: "UNVERIFIED",
  };
  writeJson(OUT, result);
  return result;
}

console.log(JSON.stringify(main(), null, 2));
