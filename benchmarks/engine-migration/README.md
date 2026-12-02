# Engine migration benchmarks

Independent performance harness for the TypeScript engine at tag `v0.14.0`
and the experimental Rust/WASM kernel on `dev`. It writes only below
`benchmarks/engine-migration/`.

## Scope

- Commands: prepare, validate, preview, apply.
- Canonical serialization: legacy bytes and canonical state.
- Effect graph: one historical fixture and a synthetic 500-effect chain.
- Journal replay: 100, 250, 500, 1,000, 2,000, 5,000 and 10,000 entries.
- Native Rust timings on parsed values, as a separate reference — not an exact
  decomposition of WASM latency.
- Journal shape: input entries versus final journal and applied-ledger entries.
- WASM: cold load, compile, first call, allocated linear memory, RSS delta and
  fresh-instance allocation. Retained memory is UNVERIFIED.
- Bundle: JS, WASM and binding glue, raw/gzip/brotli.
- JS-only browser startup: app-ready and first contentful paint without the WASM
  kernel.
- ADR 0006 workloads, including the committed 18-entry legacy journal. Synthetic
  setNotes journals are reported separately.

The harness never changes production code, Rust crates, CI workflows or
`scripts/engine-benchmark.ts`.

## Requirements

- Node 26.
- Rust 1.98.1 with `wasm32-unknown-unknown`.
- Chrome or Edge for browser startup; otherwise pass `--skip-browser`.
- `wasm-bindgen` 0.2.130. `cargo install wasm-bindgen-cli --version 0.2.130
  --locked` failed on this toolchain in `env_filter 2.0.0`, so the prebuilt
  binary is recommended:

  ```sh
  mkdir -p benchmarks/engine-migration/.work/tool
  curl -L -o /tmp/wasm-bindgen.tar.gz \
    https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.130/wasm-bindgen-0.2.130-x86_64-pc-windows-msvc.tar.gz
  tar -xzf /tmp/wasm-bindgen.tar.gz -C benchmarks/engine-migration/.work/tool
  ```

  On another platform use the matching release archive, or set
  `WASM_BINDGEN` to a 0.2.130 binary.

## Run from a fresh checkout

```sh
git clone https://github.com/hose1021/grimoria.git grimoria-bench
cd grimoria-bench
git checkout perf/engine-benchmarks
git fetch --tags origin
npm ci
node benchmarks/engine-migration/run-all.ts
```

The orchestrator:

1. Builds `grimoria-wasm` in release mode with `CARGO_TARGET_DIR` under
   `.work/`.
2. Generates Node bindings with `wasm-bindgen --target nodejs`.
3. Builds the standalone native benchmark crate under `native/`.
4. Extracts `v0.14.0` with `git archive` into `.work/baseline/`, never a
   second worktree.
5. Builds the current and baseline Vite bundles into `.work/`.
6. Runs the baseline, current TypeScript and current WASM measurements in
   separate Node processes.
7. Writes `results/latest.json`, `results/<timestamp>.json` and
   `results/latest.md`.

Useful flags:

- `--skip-browser` skips Chrome/Edge.
- `--skip-large` skips the 10,000-entry replay.
- `--skip-native` skips the native Rust measurements.
- `--quick` reduces iteration counts.
- `--skip-build` reuses `.work/` artifacts.
- `--render-only` rewrites `results/latest.md` from `results/latest.json`
  without measuring.

A fast smoke check:

```sh
node benchmarks/engine-migration/run-all.ts --skip-browser --skip-large --quick
```

## ADR workloads

`adr.ts` imports the original apply and idempotent workloads from
`scripts/engine-benchmark.ts` and replays the committed
`src/core/engine/fixtures/legacy-setup-zero-game.json` 18-entry journal.

```sh
node --expose-gc benchmarks/engine-migration/adr.ts \
  --wasm benchmarks/engine-migration/.work/wasm-node/grimoria_wasm.js \
  --native benchmarks/engine-migration/.work/native-target/release/engine-native-bench.exe
```

The committed legacy journal contains commands outside the Rust setNotes slice,
so its stateless WASM/native ADR row is UNVERIFIED. A synthetic 18-entry setNotes
journal is measured separately and never substitutes for the ADR workload.

The ADR 0006 Amendment 1 handle adapter is measured separately:

```sh
npm run bench:engine:handle
```

It defaults to `.work/wasm-node/grimoria_wasm.js` (build it with `run-all.ts`);
pass `--wasm` or `--out` to override. The npm script supplies `--expose-gc` for
the retained-memory rows. Results go to `results/adr-handle.json`.

## Method

- Every timing uses explicit warm-up and fixed iterations; the report shows
  median and p95.
- TypeScript and WASM workloads use the same commands, state, journal entries,
  fixture and effect chain.
- Native Rust runs on parsed values. Native plus native parse/serialize is a
  reference measurement; allocators and runtimes differ, so it is not an exact
  WASM decomposition.
- WASM timings include the JSON boundary: the kernel receives strings and
  returns strings. `state_roundtrip` separates parse and wire serialization
  from replay work.
- Replay shape is checked at every size. `setNotes` coalesces, so the
  10,000-entry input grows the applied ledger, not the final journal. A separate
  input-journal state measures a genuinely large journal.
- Parity is asserted before a WASM number is reported: canonical bytes,
  canonical state, effect graph, effect chain, replay notes and replay shapes.
- Browser startup reuses one browser process, discards one warm-up page and
  measures five pages through the Chrome DevTools Protocol.
- Bundle size is the sum of emitted `.js` assets; WASM and glue sizes are
  measured separately.
- Linear memory is the WASM buffer size. Retained memory is UNVERIFIED; live
  bytes are not exposed by WebAssembly. Allocated memory, RSS and fresh-instance
  allocation are kept separate.

## Profile

After a run, profile the WASM replay with Node:

```sh
node --cpu-prof --cpu-prof-dir=benchmarks/engine-migration/.work/profile \
  --cpu-prof-name=replay-5000.cpuprofile \
  benchmarks/engine-migration/profile.ts \
  benchmarks/engine-migration/.work/wasm-node/grimoria_wasm.js \
  benchmarks/engine-migration/.work/native-inputs/journal-5000.json
node benchmarks/engine-migration/profile-summary.ts \
  benchmarks/engine-migration/.work/profile/replay-5000.cpuprofile \
  benchmarks/engine-migration/results/profile-5000.json
```

## Constraints

- Ledger compaction is an optimization direction, not a permission to prune
  `state.applied`, change its identity representation or drop historical ids.
  Every existing identity and idempotent re-apply must keep working.
- Session state handles are implemented (ADR 0006 Amendment 1) and measured by
  `adr-handle.ts`; the stateless rows in `adr.ts` are conformance diagnostics.
  Delta transport remains a proposal.

## Limits

- Startup is JS-only. It does not include WASM download, instantiation or
  adapter work.
- `WebAssembly.compile` can hit V8's compiled-module cache.
- Results are machine-specific. Compare only runs from the same host and
  toolchain.
- This harness is evidence, not a merge gate. ADR budgets remain authoritative;
  `REPORT.md` does not relax them.
