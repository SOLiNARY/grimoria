import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";

export const BENCH_ROOT = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(BENCH_ROOT, "../..");

export type Sample = {
  iterations: number;
  median: number;
  p95: number;
  mean: number;
  min: number;
  max: number;
};

export type ByteMetrics = { bytes: number; gzipBytes: number; brotliBytes: number };

export function sample(
  run: (index: number) => void,
  iterations: number,
  warmup = 20,
  warmupRun: (index: number) => void = run,
): Sample {
  for (let index = 0; index < warmup; index += 1) warmupRun(index);
  const times: number[] = [];
  for (let index = 0; index < iterations; index += 1) {
    const start = performance.now();
    run(index);
    times.push(performance.now() - start);
  }
  times.sort((left, right) => left - right);
  return {
    iterations,
    median: times[Math.floor(times.length * 0.5)]!,
    p95: times[Math.floor(times.length * 0.95)]!,
    mean: times.reduce((sum, value) => sum + value, 0) / times.length,
    min: times[0]!,
    max: times[times.length - 1]!,
  };
}

export function perEntry(value: Sample, entries: number): Sample {
  return {
    iterations: value.iterations,
    median: value.median / entries,
    p95: value.p95 / entries,
    mean: value.mean / entries,
    min: value.min / entries,
    max: value.max / entries,
  };
}

export function compression(bytes: Buffer): ByteMetrics {
  return {
    bytes: bytes.length,
    gzipBytes: gzipSync(bytes).length,
    brotliBytes: brotliCompressSync(bytes).length,
  };
}

export function jsBundleMetrics(directory: string): ByteMetrics | null {
  const assets = join(directory, "assets");
  if (!existsSync(assets)) return null;
  let total: ByteMetrics = { bytes: 0, gzipBytes: 0, brotliBytes: 0 };
  for (const name of readdirSync(assets)) {
    if (!name.endsWith(".js")) continue;
    const metrics = compression(readFileSync(join(assets, name)));
    total = {
      bytes: total.bytes + metrics.bytes,
      gzipBytes: total.gzipBytes + metrics.gzipBytes,
      brotliBytes: total.brotliBytes + metrics.brotliBytes,
    };
  }
  return total;
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function toolVersion(command: string): string | null {
  try {
    return execFileSync(command, ["--version"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

export function environment(): Record<string, unknown> {
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0]?.model ?? null,
    rustc: toolVersion("rustc"),
    cargo: toolVersion("cargo"),
  };
}

export type WasmKernel = {
  wire_version: () => number;
  wire_legacy_canonical_bytes: (input: string) => string;
  kernel_canonical_state: (state: string) => string;
  set_notes_prepare: (command: string, inputs: string) => string;
  set_notes_validate: (state: string, command: string, inputs: string) => string;
  set_notes_preview: (state: string, command: string, inputs: string) => string;
  set_notes_apply: (state: string, command: string, inputs: string) => string;
  set_notes_replay: (state: string) => string;
  state_roundtrip: (state: string) => string;
  effect_graph: (state: string, at: string) => string;
  handle_version: () => number;
  handle_open: (version: number, state: string) => string;
  handle_export: (version: number, handle: bigint) => string;
  handle_export_save: (version: number, handle: bigint, exportedAt: string) => string;
  handle_import_save: (version: number, save: string, at: string) => string;
  import_save_state: (save: string, at: string) => string;
  export_save_state: (state: string, exportedAt: string) => string;
  handle_close: (version: number, handle: bigint) => string;
  handle_apply: (version: number, handle: bigint, command: string, inputs: string) => string;
  handle_preview: (version: number, handle: bigint, command: string, inputs: string) => string;
  handle_validate: (version: number, handle: bigint, command: string, inputs: string) => string;
};

export type LoadedWasm = {
  kernel: WasmKernel;
  memory: WebAssembly.Memory | null;
  loadMs: number;
};

function captureInstance(): { instance: () => WebAssembly.Instance | null; restore: () => void } {
  const Original = WebAssembly.Instance;
  let captured: WebAssembly.Instance | null = null;
  Object.defineProperty(WebAssembly, "Instance", {
    configurable: true,
    writable: true,
    value: class extends Original {
      constructor(module: WebAssembly.Module, imports: WebAssembly.Imports) {
        super(module, imports);
        captured = this;
      }
    },
  });
  return {
    instance: () => captured,
    restore: () => {
      Object.defineProperty(WebAssembly, "Instance", {
        configurable: true,
        writable: true,
        value: Original,
      });
    },
  };
}

export function wasmPathFor(gluePath: string): string {
  return join(dirname(gluePath), basename(gluePath).replace(/\.js$/, "_bg.wasm"));
}

export function loadWasmModule(modulePath: string): LoadedWasm {
  const absolute = resolve(modulePath);
  const packageJson = join(dirname(absolute), "package.json");
  if (!existsSync(packageJson)) writeFileSync(packageJson, '{"type":"commonjs"}\n');
  const capture = captureInstance();
  const require = createRequire(import.meta.url);
  const start = performance.now();
  try {
    const kernel = require(absolute) as WasmKernel;
    const instance = capture.instance();
    const memory = ((instance?.exports ?? {}) as { memory?: WebAssembly.Memory }).memory ?? null;
    return { kernel, memory, loadMs: performance.now() - start };
  } finally {
    capture.restore();
  }
}

export function freshWasm(modulePath: string): WasmKernel {
  const require = createRequire(import.meta.url);
  const absolute = resolve(modulePath);
  delete require.cache[require.resolve(absolute)];
  return require(absolute) as WasmKernel;
}

export function collectGarbage(): void {
  (globalThis as { gc?: () => void }).gc?.();
}

export type EffectGraph =
  | { ok: true; activePoison: string[]; activeDrunk: string[]; impaired: string[] }
  | { ok: false; errorCode: string; [key: string]: unknown };

export function normalizeEffectGraph(graph: {
  ok: boolean;
  activePoison?: Iterable<string>;
  activeDrunk?: Iterable<string>;
  impaired?: Iterable<string>;
  [key: string]: unknown;
}): EffectGraph {
  if (!graph.ok) return graph as EffectGraph;
  return {
    ok: true,
    activePoison: [...(graph.activePoison ?? [])].sort(),
    activeDrunk: [...(graph.activeDrunk ?? [])].sort(),
    impaired: [...(graph.impaired ?? [])].sort(),
  };
}
