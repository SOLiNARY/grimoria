import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import {
  BENCH_ROOT,
  REPO_ROOT,
  readJson,
  writeJson,
  type ByteMetrics,
  type Sample,
} from "./lib.ts";

const WORK = join(BENCH_ROOT, ".work");
const RESULTS = join(BENCH_ROOT, "results");
const HARNESS_FILES = ["lib.ts", "measure.ts", "browser.ts"];
const SKIP_BROWSER = process.argv.includes("--skip-browser");
const SKIP_LARGE = process.argv.includes("--skip-large");
const SKIP_BASELINE = process.argv.includes("--skip-baseline");
const SKIP_BUILD = process.argv.includes("--skip-build");
const SKIP_NATIVE = process.argv.includes("--skip-native");
const QUICK = process.argv.includes("--quick");

type Timing = Sample;

type NativeTiming = {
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
  ok?: boolean;
  errorCode?: string | null;
};

type NativeMeasurements = {
  prepare: NativeTiming;
  validate: NativeTiming;
  preview: NativeTiming;
  apply: NativeTiming;
  effect: NativeTiming;
  canonical: NativeTiming;
  parseApply: NativeTiming;
  cloneApply: NativeTiming;
  roundtripApply: NativeTiming;
  parseFixture: NativeTiming;
  roundtripFixture: NativeTiming;
  parseJournal: NativeTiming;
  cloneJournal: NativeTiming;
  roundtripJournal: NativeTiming;
  journalShape: NativeTiming;
  replay: Record<string, NativeTiming>;
  journalGrowth: {
    input: NativeTiming;
    replayed: {
      journalEntries: number | null;
      appliedEntries: number | null;
      stateBytes: number | null;
      cloneMs: number | null;
      roundtripMs: number | null;
    };
    inputCloneMs: number | null;
    inputRoundtripMs: number | null;
  };
};

type WasmMemory = {
  liveMemoryObservable: boolean;
  allocatedAfterReplayBytes: number | null;
  allocatedAfterGcBytes: number | null;
  rssBeforeLoadBytes: number;
  rssAfterLoadBytes: number;
  rssAfterBytes: number;
  rssDeltaBytes: number;
  freshParseJournalAllocatedBytes: number | null;
  freshReplay1000AllocatedBytes: number | null;
  parseJournal: Timing;
  parseFinalAllocatedBytes: number | null;
};

type ReplayShape = { journalEntries: number | null; appliedEntries: number; stateBytes: number };

type ReplayMetric = {
  entries: number;
  inputJournalEntries?: number;
  shape?: ReplayShape | null;
  typescriptShape?: ReplayShape | null;
  typescript: Timing | null;
  typescriptPerEntry: Timing | null;
  rust: Timing | null;
  rustPerEntry: Timing | null;
  rustRoundtrip: Timing | null;
  parity: boolean | null;
  wasmMemoryBytes: number | null;
};

type Measurement = {
  mode: string;
  environment: Record<string, unknown>;
  source: Record<string, unknown>;
  metrics: {
    prepare: { typescript: Timing | null; rust: Timing | null };
    validate: { typescript: Timing | null; rust: Timing | null };
    preview: { typescript: Timing | null; rust: Timing | null };
    apply: { typescript: Timing | null; rust: Timing | null; stateBytes: number; players: number };
    canonical: {
      typescriptLegacy: Timing | null;
      typescriptState: Timing | null;
      rustLegacy: Timing | null;
      rustState: Timing | null;
      rustRoundtrip: Timing | null;
      legacyParity: boolean | null;
      stateParity: boolean | null;
      stateBytes: number;
    };
    effects: {
      fixture: { typescript: Timing | null; rust: Timing | null; parity: boolean | null };
      chain: { effects: number; typescript: Timing | null; rust: Timing | null; parity: boolean | null };
    };
    replay: Record<string, ReplayMetric>;
  };
  memory: {
    afterApplyBytes: number | null;
    afterEffectsBytes: number | null;
    afterReplayBytes: number | null;
    rssBytes: number;
    wasm: WasmMemory | null;
  };
  native: NativeMeasurements | null;
  wasm: {
    initialLoadMs: number;
    freshLoad: Timing;
    compile: Timing;
    loadAndFirstCall: Timing;
    memoryBytes: number | null;
    rssBytes: number;
  } | null;
  bundle: { glue: ByteMetrics | null; wasm: ByteMetrics | null; js: ByteMetrics | null };
  startup: Startup | { error: string } | null;
};

type Startup = {
  scope?: string;
  wasmLoaded?: boolean;
  samples?: number;
  readyMedian: number;
  readyP95: number;
  firstPaintMedian: number;
};

function run(
  command: string,
  args: string[],
  cwd: string,
  extraEnvironment: Record<string, string> = {},
): void {
  console.error(`[bench] $ ${command} ${args.join(" ")}`);
  execFileSync(command, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...extraEnvironment },
  });
}

function wasmBindgen(): string {
  const candidates = [
    process.env.WASM_BINDGEN,
    join(WORK, "tool/wasm-bindgen-0.2.130-x86_64-pc-windows-msvc/wasm-bindgen.exe"),
    "wasm-bindgen",
  ].filter((value): value is string => Boolean(value));
  for (const candidate of candidates) {
    try {
      const version = execFileSync(candidate, ["--version"], { encoding: "utf8" }).trim();
      if (version.includes("0.2.130")) return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error(
    "wasm-bindgen 0.2.130 is required. Set WASM_BINDGEN or place the prebuilt binary under .work/tool.",
  );
}

function chromePath(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  ].filter((value): value is string => Boolean(value));
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function buildWasm(bindgen: string): string {
  mkdirSync(WORK, { recursive: true });
  run(
    "cargo",
    ["build", "-p", "grimoria-wasm", "--release", "--target", "wasm32-unknown-unknown", "--locked"],
    REPO_ROOT,
    { CARGO_TARGET_DIR: join(WORK, "target") },
  );
  const wasm = join(WORK, "target/wasm32-unknown-unknown/release/grimoria_wasm.wasm");
  const output = join(WORK, "wasm-node");
  rmSync(output, { recursive: true, force: true });
  run(bindgen, ["--target", "nodejs", "--out-dir", output, wasm], REPO_ROOT);
  writeFileSync(join(output, "package.json"), '{"type":"commonjs"}\n');
  return join(output, "grimoria_wasm.js");
}

function buildNative(): string {
  const target = join(WORK, "native-target");
  run("cargo", ["build", "--release"], join(BENCH_ROOT, "native"), {
    CARGO_TARGET_DIR: target,
  });
  return join(
    target,
    "release",
    process.platform === "win32" ? "engine-native-bench.exe" : "engine-native-bench",
  );
}

function buildDist(root: string, output: string): void {
  const vite = join(REPO_ROOT, "node_modules/vite/bin/vite.js");
  rmSync(output, { recursive: true, force: true });
  run(process.execPath, [vite, "build", "--outDir", output, "--emptyOutDir"], root);
}

function extractBaseline(): string {
  const archive = join(WORK, "baseline.tar");
  const root = join(WORK, "baseline");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  execFileSync("git", ["archive", "--format=tar", "v0.14.0", "-o", archive], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
  execFileSync("tar", ["-xf", archive, "-C", root], { cwd: REPO_ROOT, stdio: "inherit" });
  const harness = join(root, "benchmarks/engine-migration");
  mkdirSync(harness, { recursive: true });
  for (const file of HARNESS_FILES) cpSync(join(BENCH_ROOT, file), join(harness, file));
  const modules = join(root, "node_modules");
  if (!existsSync(modules)) {
    symlinkSync(
      join(REPO_ROOT, "node_modules"),
      modules,
      process.platform === "win32" ? "junction" : "dir",
    );
  }
  return root;
}

function measure(
  root: string,
  mode: string,
  dist: string,
  browser: string | null,
  wasm?: string,
  extra: string[] = [],
): Measurement {
  const script = join(root, "benchmarks/engine-migration/measure.ts");
  const output = join(WORK, `${mode}.json`);
  const args = [script, `--mode=${mode}`, "--out", output, "--dist", dist];
  if (browser) args.push("--browser", browser);
  if (wasm) args.push("--wasm", wasm);
  if (SKIP_LARGE) args.push("--skip-large");
  if (QUICK) args.push("--quick");
  args.push(...extra);
  run(process.execPath, args, root);
  return readJson<Measurement>(output);
}

function formatMs(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (value >= 1000) return `${(value / 1000).toFixed(2)} s`;
  if (value >= 10) return `${value.toFixed(1)} ms`;
  return `${value.toFixed(3)} ms`;
}

function formatBytes(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(2)} MiB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${value} B`;
}

function formatTiming(value: Timing | null | undefined): string {
  return value ? `${formatMs(value.median)} / ${formatMs(value.p95)}` : "—";
}

function ratio(rust: Timing | null, typescript: Timing | null): string {
  if (!rust || !typescript) return "—";
  return `${(rust.p95 / typescript.p95).toFixed(2)}×`;
}

function nativeTiming(value: NativeTiming | null | undefined): string {
  if (!value || value.medianMs === undefined) return "—";
  return `${formatMs(value.medianMs)} / ${formatMs(value.p95Ms ?? value.medianMs)}`;
}

function residual(wasm: Timing | null, nativeMedian: number | null, boundaryMedian: number | null): string {
  if (!wasm || nativeMedian === null || boundaryMedian === null) return "—";
  return formatMs(Math.max(0, wasm.median - nativeMedian - boundaryMedian));
}

function renderReport(baseline: Measurement, current: Measurement): string {
  const metrics = current.metrics;
  const baselineMetrics = baseline.metrics;
  const lines: string[] = [];
  lines.push("# Engine migration benchmark results");
  lines.push("");
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push("");
  lines.push("## Environment");
  lines.push("");
  lines.push("```json");
  lines.push(JSON.stringify(current.environment, null, 2));
  lines.push("```");
  lines.push("");
  lines.push("## Command pipeline (median / p95)");
  lines.push("");
  lines.push("| Operation | v0.14.0 TS | current TS | Rust/WASM | Rust / TS p95 |");
  lines.push("| --- | ---: | ---: | ---: | ---: |");
  const commandRows: [string, Timing | null, Timing | null, Timing | null][] = [
    ["prepare", baselineMetrics.prepare.typescript, metrics.prepare.typescript, metrics.prepare.rust],
    ["validate", baselineMetrics.validate.typescript, metrics.validate.typescript, metrics.validate.rust],
    ["preview", baselineMetrics.preview.typescript, metrics.preview.typescript, metrics.preview.rust],
    ["apply", baselineMetrics.apply.typescript, metrics.apply.typescript, metrics.apply.rust],
  ];
  for (const [name, base, ts, wasm] of commandRows) {
    lines.push(
      `| ${name} | ${formatTiming(base)} | ${formatTiming(ts)} | ${formatTiming(wasm)} | ${ratio(wasm, ts ?? base)} |`,
    );
  }
  lines.push("");
  lines.push("## Serialization and effects (median / p95)");
  lines.push("");
  lines.push("| Operation | v0.14.0 TS | current TS | Rust/WASM | Rust / TS p95 |");
  lines.push("| --- | ---: | ---: | ---: | ---: |");
  const serializationRows: [string, Timing | null, Timing | null, Timing | null][] = [
    ["legacy canonical bytes", baselineMetrics.canonical.typescriptLegacy, metrics.canonical.typescriptLegacy, metrics.canonical.rustLegacy],
    ["canonical state", baselineMetrics.canonical.typescriptState, metrics.canonical.typescriptState, metrics.canonical.rustState],
    ["effect graph (fixture)", baselineMetrics.effects.fixture.typescript, metrics.effects.fixture.typescript, metrics.effects.fixture.rust],
    ["effect graph (500 chain)", baselineMetrics.effects.chain.typescript, metrics.effects.chain.typescript, metrics.effects.chain.rust],
  ];
  for (const [name, base, ts, wasm] of serializationRows) {
    lines.push(
      `| ${name} | ${formatTiming(base)} | ${formatTiming(ts)} | ${formatTiming(wasm)} | ${ratio(wasm, ts ?? base)} |`,
    );
  }
  lines.push("");
  lines.push(
    `WASM state roundtrip on the post-apply state (parse + wire serialization, no operation): ${formatTiming(metrics.canonical.rustRoundtrip)}.`,
  );
  lines.push("");
  lines.push("## Journal replay");
  lines.push("");
  lines.push("| Entries | v0.14.0 TS | current TS | Rust/WASM | Rust / TS p95 | TS per entry | Rust per entry | Rust roundtrip |");
  lines.push("| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const key of Object.keys(current.metrics.replay)) {
    const value = current.metrics.replay[key]!;
    const base = baseline.metrics.replay[key]!;
    lines.push(
      `| ${value.entries} | ${formatTiming(base.typescript)} | ${formatTiming(value.typescript)} | ${formatTiming(value.rust)} | ${ratio(value.rust, value.typescript ?? base.typescript)} | ${value.typescriptPerEntry ? formatMs(value.typescriptPerEntry.median) : "—"} | ${value.rustPerEntry ? formatMs(value.rustPerEntry.median) : "—"} | ${value.rustRoundtrip ? formatMs(value.rustRoundtrip.median) : "—"} |`,
    );
  }
  lines.push("");
  if (current.native) {
    const native = current.native;
    lines.push("## Native Rust reference and WASM");
    lines.push("");
    lines.push(
      "Native Rust runs on parsed values. `Native + native parse/serialize` is a reference measurement, not an exact decomposition of WASM latency. The native binary and the WASM module use different allocators and runtimes, so the sum can exceed the measured WASM call. The gap is not attributable execution time.",
    );
    lines.push("");
    lines.push("| Operation | Native Rust (no JSON) | Native + native parse/serialize (reference) | WASM end-to-end | Gap (median, not execution time) |");
    lines.push("| --- | ---: | ---: | ---: | ---: |");
    lines.push(
      `| prepare | ${nativeTiming(native.prepare)} | ${nativeTiming(native.prepare)} | ${formatTiming(current.metrics.prepare.rust)} | — |`,
    );
    const applyNative = (native.apply.medianMs ?? 0) + (native.roundtripApply.medianMs ?? 0);
    lines.push(
      `| apply | ${nativeTiming(native.apply)} | ${formatMs(applyNative)} | ${formatTiming(current.metrics.apply.rust)} | ${residual(current.metrics.apply.rust, native.apply.medianMs ?? null, native.roundtripApply.medianMs ?? null)} |`,
    );
    const effectNative = (native.effect.medianMs ?? 0) + (native.parseFixture.medianMs ?? 0);
    lines.push(
      `| effect graph (fixture) | ${nativeTiming(native.effect)} | ${formatMs(effectNative)} | ${formatTiming(current.metrics.effects.fixture.rust)} | ${residual(current.metrics.effects.fixture.rust, native.effect.medianMs ?? null, native.parseFixture.medianMs ?? null)} |`,
    );
    const canonicalNative = (native.canonical.medianMs ?? 0) + (native.parseApply.medianMs ?? 0);
    lines.push(
      `| canonical state | ${nativeTiming(native.canonical)} | ${formatMs(canonicalNative)} | ${formatTiming(current.metrics.canonical.rustState)} | ${residual(current.metrics.canonical.rustState, native.canonical.medianMs ?? null, native.parseApply.medianMs ?? null)} |`,
    );
    for (const key of Object.keys(current.metrics.replay)) {
      const wasmReplay = current.metrics.replay[key]!.rust;
      const nativeReplay = native.replay[key];
      if (!nativeReplay) continue;
      const boundary = nativeReplay.inputRoundtripMs ?? 0;
      const nativePlusBoundary = (nativeReplay.medianMs ?? 0) + boundary;
      lines.push(
        `| replay ${key} | ${nativeTiming(nativeReplay)} | ${formatMs(nativePlusBoundary)} | ${formatTiming(wasmReplay)} | ${residual(wasmReplay, nativeReplay.medianMs ?? null, boundary)} |`,
      );
    }
    lines.push("");
    lines.push("## Journal growth check");
    lines.push("");
    const growth = current.native.journalGrowth;
    lines.push(
      `Input 10,000-entry state: journal entries ${String(growth.input.journalEntries)}, applied entries ${String(growth.input.appliedEntries)}, ${formatBytes(growth.input.stateBytes)}.`,
    );
    lines.push(
      `Replayed state: journal entries ${String(growth.replayed.journalEntries)}, applied entries ${String(growth.replayed.appliedEntries)}, ${formatBytes(growth.replayed.stateBytes)}.`,
    );
    lines.push(
      `Native clone: input ${formatMs(growth.inputCloneMs)} vs replayed ${formatMs(growth.replayed.cloneMs)}. Native roundtrip: input ${formatMs(growth.inputRoundtripMs)} vs replayed ${formatMs(growth.replayed.roundtripMs)}.`,
    );
    const tsShape = current.metrics.replay["10000"]?.typescriptShape;
    const wasmShape = current.metrics.replay["10000"]?.shape;
    lines.push(
      `TypeScript 10,000 shape: journal ${String(tsShape?.journalEntries)}, applied ${String(tsShape?.appliedEntries)}. Rust/WASM 10,000 shape: journal ${String(wasmShape?.journalEntries)}, applied ${String(wasmShape?.appliedEntries)}.`,
    );
    lines.push("");
  }
  lines.push("## WASM initialization and memory");
  lines.push("");
  if (current.wasm) {
    lines.push("| Metric | Value |");
    lines.push("| --- | ---: |");
    lines.push(`| initial load | ${formatMs(current.wasm.initialLoadMs)} |`);
    lines.push(`| fresh load median / p95 | ${formatMs(current.wasm.freshLoad.median)} / ${formatMs(current.wasm.freshLoad.p95)} |`);
    lines.push(`| compile median / p95 | ${formatMs(current.wasm.compile.median)} / ${formatMs(current.wasm.compile.p95)} |`);
    lines.push(`| load + first call median / p95 | ${formatMs(current.wasm.loadAndFirstCall.median)} / ${formatMs(current.wasm.loadAndFirstCall.p95)} |`);
    lines.push(`| initial linear memory | ${formatBytes(current.wasm.memoryBytes)} |`);
    lines.push(`| linear memory after apply | ${formatBytes(current.memory.afterApplyBytes)} |`);
    lines.push(`| linear memory after replay | ${formatBytes(current.memory.afterReplayBytes)} |`);
    lines.push(`| process RSS | ${formatBytes(current.memory.rssBytes)} |`);
    if (current.memory.wasm) {
      const memory = current.memory.wasm;
      lines.push(`| allocated after 10k replay | ${formatBytes(memory.allocatedAfterReplayBytes)} |`);
      lines.push(`| RSS delta from before load (upper bound) | ${formatBytes(memory.rssDeltaBytes)} |`);
      lines.push(`| fresh 10k journal parse allocated | ${formatBytes(memory.freshParseJournalAllocatedBytes)} |`);
      lines.push(`| fresh 1k replay allocated | ${formatBytes(memory.freshReplay1000AllocatedBytes)} |`);
      lines.push(`| live memory observable | ${memory.liveMemoryObservable ? "yes" : "no"} |`);
    }
  } else {
    lines.push("Rust/WASM was not measured.");
  }
  lines.push("");
  lines.push("## Bundle and JS-only startup");
  lines.push("");
  lines.push(
    "Startup scope is `js-only`: the production build does not load the WASM kernel, so this does not measure WASM download, instantiation or initialization.",
  );
  lines.push("");
  lines.push("| Metric | v0.14.0 TS | current TS | Rust/WASM |");
  lines.push("| --- | ---: | ---: | ---: |");
  lines.push(
    `| JS bundle brotli | ${baseline.bundle.js ? formatBytes(baseline.bundle.js.brotliBytes) : "—"} | ${current.bundle.js ? formatBytes(current.bundle.js.brotliBytes) : "—"} | — |`,
  );
  lines.push(
    `| WASM brotli | — | — | ${current.bundle.wasm ? formatBytes(current.bundle.wasm.brotliBytes) : "—"} |`,
  );
  lines.push(
    `| glue brotli | — | — | ${current.bundle.glue ? formatBytes(current.bundle.glue.brotliBytes) : "—"} |`,
  );
  const startup = current.startup && "readyMedian" in current.startup ? current.startup : null;
  const baseStartup = baseline.startup && "readyMedian" in baseline.startup ? baseline.startup : null;
  lines.push(
    `| startup ready median / p95 | ${baseStartup ? `${formatMs(baseStartup.readyMedian)} / ${formatMs(baseStartup.readyP95)}` : "—"} | ${startup ? `${formatMs(startup.readyMedian)} / ${formatMs(startup.readyP95)}` : "—"} | — |`,
  );
  lines.push(
    `| first contentful paint | ${baseStartup ? formatMs(baseStartup.firstPaintMedian) : "—"} | ${startup ? formatMs(startup.firstPaintMedian) : "—"} | — |`,
  );
  lines.push("");
  lines.push("Parity checks:");
  lines.push("");
  lines.push(
    `- canonical legacy: ${String(current.metrics.canonical.legacyParity)}; canonical state: ${String(current.metrics.canonical.stateParity)}`,
  );
  lines.push(
    `- effect graph fixture: ${String(current.metrics.effects.fixture.parity)}; chain: ${String(current.metrics.effects.chain.parity)}`,
  );
  lines.push(
    `- replay: ${Object.entries(current.metrics.replay)
      .map(([key, value]) => `${key}=${String(value.parity)}`)
      .join(", ")}`,
  );
  lines.push("");
  return lines.join("\n");
}

function mergeMeasurements(typescript: Measurement, wasm: Measurement): Measurement {
  const ts = typescript.metrics;
  const rs = wasm.metrics;
  const replay: Record<string, ReplayMetric> = {};
  for (const key of Object.keys(rs.replay)) {
    const value = rs.replay[key]!;
    replay[key] = {
      ...value,
      typescript: ts.replay[key]?.typescript ?? null,
      typescriptPerEntry: ts.replay[key]?.typescriptPerEntry ?? null,
      typescriptShape: ts.replay[key]?.typescriptShape ?? null,
    };
  }
  return {
    ...wasm,
    environment: { ...wasm.environment, browser: typescript.environment.browser },
    native: wasm.native,
    memory: { ...wasm.memory, wasm: wasm.memory.wasm },
    metrics: {
      prepare: { typescript: ts.prepare.typescript, rust: rs.prepare.rust },
      validate: { typescript: ts.validate.typescript, rust: rs.validate.rust },
      preview: { typescript: ts.preview.typescript, rust: rs.preview.rust },
      apply: { ...rs.apply, typescript: ts.apply.typescript },
      canonical: {
        ...rs.canonical,
        typescriptLegacy: ts.canonical.typescriptLegacy,
        typescriptState: ts.canonical.typescriptState,
      },
      effects: {
        fixture: { ...rs.effects.fixture, typescript: ts.effects.fixture.typescript },
        chain: { ...rs.effects.chain, typescript: ts.effects.chain.typescript },
      },
      replay,
    },
    bundle: {
      glue: wasm.bundle.glue,
      wasm: wasm.bundle.wasm,
      js: typescript.bundle.js,
    },
    startup: typescript.startup,
  };
}

function main(): void {
  if (process.argv.includes("--render-only")) {
    const saved = readJson<{ baseline: Measurement; current: Measurement }>(
      join(RESULTS, "latest.json"),
    );
    writeFileSync(join(RESULTS, "latest.md"), renderReport(saved.baseline, saved.current));
    console.error(`[bench] rewrote ${join(RESULTS, "latest.md")}`);
    return;
  }
  mkdirSync(WORK, { recursive: true });
  mkdirSync(RESULTS, { recursive: true });
  const browser = SKIP_BROWSER ? null : chromePath();
  const baselineFile = join(WORK, "baseline.json");
  const currentTsFile = join(WORK, "current-ts.json");
  const currentWasmFile = join(WORK, "current-wasm.json");
  const baselineDist = join(WORK, "dist-baseline");
  const currentDist = join(WORK, "dist-current");

  let wasm: string | undefined;
  let native: string | undefined;
  if (!SKIP_BUILD) {
    wasm = buildWasm(wasmBindgen());
    if (!SKIP_NATIVE) native = buildNative();
    buildDist(REPO_ROOT, currentDist);
    if (!SKIP_BASELINE) {
      const root = extractBaseline();
      buildDist(root, baselineDist);
    }
  }

  if (!SKIP_BASELINE) {
    const root = join(WORK, "baseline");
    if (!existsSync(root)) throw new Error("baseline checkout is missing; do not pass --skip-build");
    measure(root, "baseline", baselineDist, browser);
  } else if (!existsSync(baselineFile)) {
    throw new Error("baseline.json is missing; omit --skip-baseline");
  }

  if (!wasm) {
    const candidate = join(WORK, "wasm-node/grimoria_wasm.js");
    if (!existsSync(candidate)) throw new Error("WASM bindings are missing; do not pass --skip-build");
    wasm = candidate;
  }
  if (!native && !SKIP_NATIVE) {
    const candidate = join(
      WORK,
      "native-target",
      "release",
      process.platform === "win32" ? "engine-native-bench.exe" : "engine-native-bench",
    );
    if (existsSync(candidate)) native = candidate;
  }
  measure(REPO_ROOT, "current-ts", currentDist, browser);
  measure(REPO_ROOT, "current-wasm", currentDist, null, wasm, [
    "--wasm-only",
    ...(native ? ["--native", native] : []),
  ]);

  const baseline = readJson<Measurement>(baselineFile);
  const current = mergeMeasurements(
    readJson<Measurement>(currentTsFile),
    readJson<Measurement>(currentWasmFile),
  );
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  writeJson(join(RESULTS, `${stamp}.json`), { baseline, current });
  writeJson(join(RESULTS, "latest.json"), { baseline, current });
  writeFileSync(join(RESULTS, "latest.md"), renderReport(baseline, current));
  console.error(`[bench] wrote ${join(RESULTS, "latest.json")}`);
  console.error(`[bench] wrote ${join(RESULTS, "latest.md")}`);
}

main();
