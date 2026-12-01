# Phase 5H baseline verification

Baseline: `origin/dev` `e8b2209bd2b75304cd6d04c814b92a0a1e157f3e`
(`feat(engine): add the Trouble Brewing setup and night foundation`).

Worktree: `grimoria-engine-hardening`, branch `feat/engine-hardening`.

Host: Windows x64, 12th Gen Intel Core i7-12700F, 20 logical CPUs, Node
v26.13.0, Rust 1.98.1, Chrome present. The committed ADR baseline is the
Apple M4 Pro run in `docs/audits/engine-baseline.json`; every number below is
this host only.

## Repository gates

| Check | Result |
| --- | --- |
| `cargo test --workspace --locked` | 117 passed, 0 failed |
| `cargo clippy --workspace --all-targets -- -D warnings` | clean |
| `cargo fmt --all --check` | clean |
| `openspec validate --changes --strict` | 15/15 active changes pass |
| `node scripts/openspec-check.ts` | pass: 32 specs, 15 active changes |
| `npm run verify` | stopped in the final script-test batch: 189/192 pass, 3 environment failures |

### `npm run verify` failures

The chain reached the final script-test batch, so the earlier stages
(`rules:check`, `rules:matrix`, `archive:index --check`, `graph:cargo`,
`typecheck`, `lint`, `format:check`, `npm test`, `build`, `fallback`, `offline`,
`check-types-policy`) passed. The failing batch reported:

1. `scripts/archive-index.test.ts` — `EPERM: operation not permitted, symlink`
   on Windows. The test requires symlink privilege that this host does not
   grant. This is PGAME-M2; it runs in Linux CI and is reported not run here.
2. `scripts/wire-contract.test.ts` — `ENOENT` on
   `F:\F:\Programming\grimoria\grimoria-engine-hardening\crates\grimoria-wire\src\dto.rs`.
   The harness joins a `new URL(...).pathname` value that already starts with
   `/F:/`, producing a duplicated drive prefix. This is PGAME-M1, scheduled in
   Slice 2.
3. `scripts/wire-differential.test.ts` — the same duplicated-prefix `ENOENT` on
   `fixtures/conformance/wire-serialization.json`. PGAME-M1.

These reproduce on the unmodified baseline. They are recorded as not run, not
as passes.

## Benchmark contract

- Budgets use the exact ADR 0006 units: ms, MB and KB.
- Allocated WASM linear memory is reported separately from retained memory.
- Retained memory is `UNVERIFIED` until measured.
- Startup is labelled `js-only`. WASM initialization (download, compile,
  instantiate, first call) is `UNVERIFIED`.
- Every p95 below is the p95 of iterations within one run, not a multi-run
  confidence interval. A repeat run is reported separately.
- The immutable ADR baseline is `docs/audits/engine-baseline.json`; it is not
  overwritten. The `e8b2209` results are a separate evidence set.

Commands:

```sh
node benchmarks/engine-migration/run-all.ts
node --expose-gc benchmarks/engine-migration/adr.ts \
  --wasm benchmarks/engine-migration/.work/wasm-node/grimoria_wasm.js \
  --native benchmarks/engine-migration/.work/native-target/release/engine-native-bench.exe
node --expose-gc scripts/engine-benchmark.ts \
  --write docs/audits/engine-hardening/ts-baseline.json
```

Generated: `benchmarks/engine-migration/results/latest.json`,
`results/latest.md`, `results/2026-11-30T19-02-42-088Z.json`,
`results/adr.json` and `docs/audits/engine-hardening/ts-baseline.json`.

### Command pipeline (median / p95, ms)

| Operation | v0.14.0 TS | current TS | Rust/WASM | Rust/TS p95 |
| --- | ---: | ---: | ---: | ---: |
| prepare | 0.003 / 0.005 | 0.003 / 0.006 | 0.015 / 0.043 | 6.66x |
| validate | 0.045 / 0.146 | 0.047 / 0.154 | 0.224 / 0.472 | 3.06x |
| preview | 0.059 / 0.142 | 0.057 / 0.152 | 0.238 / 0.478 | 3.15x |
| apply | 0.471 / 0.890 | 0.542 / 1.493 | 2.011 / 3.711 | 2.49x |

The dedicated `scripts/engine-benchmark.ts` run on this host measures TS apply
p95 0.793 ms and preview p95 0.094 ms. It is a separate workload and is not used
to override the migration harness row.

### ADR 0006 rows

| Row | Budget | Measured on this host | Status |
| --- | ---: | ---: | --- |
| apply p95 | <= 1.50 ms | 3.711 ms Rust/WASM; 1.493 ms TS migration run; 0.793 ms TS dedicated run | **FAIL** for Rust/WASM |
| preview p95 | <= 0.15 ms | 0.478 ms Rust/WASM; 0.152 ms TS migration run; 0.094 ms TS dedicated run | **FAIL** for Rust/WASM |
| idempotent reuse p95 | <= 0.02 ms | 0.603 ms Rust/WASM; 0.004 ms TS | **FAIL** for Rust/WASM |
| JSON.stringify state p95 | <= 0.30 ms | 0.145 ms TS | pass in TS |
| export p95 | <= 0.70 ms | 0.468 ms TS | pass in TS |
| import p95 | <= 1.50 ms | 1.104 ms TS | pass in TS |
| clone state p95 | no ADR budget | 0.573 ms TS | measured; not a pass/fail row |
| 18-entry legacy journal p95 | <= 6.0 ms | 8.239 ms TS dedicated run; 7.679 ms TS repeat; Rust/WASM `journal-dependency` | **FAIL** in TS; **UNVERIFIED** in Rust |
| 1,000-entry replay p95 | <= 1,200 ms | 2,130 ms Rust/WASM; 1,650 ms TS migration run; 1,405 ms TS dedicated run | **FAIL** |
| 1,000-entry replay per entry | <= 1.2 ms | 2.125 ms Rust/WASM; 1.520 ms TS | **FAIL** |
| allocated WASM linear memory | <= 16 MB | 50.63 MiB = 53.09 MB after 10k replay | **FAIL** |
| retained memory | <= 1.5x baseline; WASM <= 16 MB | 13.87 MB / 100 TS imports (baseline 13.87 MB); WASM `UNVERIFIED` | TS pass; WASM **UNVERIFIED** |
| WASM bundle | <= 250 KB | 214.8 KiB = 220.0 KB brotli | pass |
| total bundle | <= 550 KB | 285.9 KB JS + 220.0 KB WASM + 3.1 KB glue = 509.0 KB | pass |
| startup ready p95 | <= 250 ms | 163.2 ms js-only | pass; scope is JS-only |
| first contentful paint | <= 100 ms | 66.5 ms js-only | pass; scope is JS-only |
| WASM initialization | no ADR row | not measured | **UNVERIFIED** |

The 18-entry synthetic `setNotes` journal is 3.984 ms p95 in TS and 9.345 ms
p95 in WASM. It is reported separately and never substitutes for the ADR legacy
journal.

### 18-entry committed journal failure

The post-Phase-5 engine rejects the committed
`src/core/engine/fixtures/legacy-setup-zero-game.json` journal. The failure is
not "outside the setNotes slice".

```text
ok=false
errorCode=journal-dependency
error="Запись журнала «zero-3» не воспроизводится: Unknown or wrong field 'name' in claimSeat: expected string."
entryId=zero-3
```

The exact rejected entry:

```json
{
  "id": "zero-3",
  "type": "claimSeat",
  "payload": { "playerId": "1" },
  "at": "2026-11-17T00:00:00.000Z",
  "rulesetVersion": "tb-bmr-snv-2026-11-16",
  "fingerprint": "{\"payload\":{\"playerId\":\"1\"},\"rulesetVersion\":\"tb-bmr-snv-2026-11-16\",\"type\":\"claimSeat\"}",
  "undoable": true
}
```

Cause: the Phase 5 `validate_claim_seat` requires a `name` string, while the
historical payload has only `playerId`. The TS replay path accepts the entry;
the Rust replay path validates it and rejects. This is a historical
compatibility regression. It is recorded under BENCH-05 and must be fixed
without rewriting the fixture or its fingerprint. The same `claimSeat` shape
appears in the other committed legacy journals.

### Journal replay (median / p95)

| Entries | v0.14.0 TS | current TS | Rust/WASM | Rust/TS p95 | TS per entry | Rust per entry |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 18.8 / 19.3 | 18.8 / 22.4 | 58.5 / 59.6 | 2.67x | 0.188 | 0.585 |
| 250 | 75.8 / 79.2 | 84.5 / 114.8 | 206.1 / 216.3 | 1.88x | 0.338 | 0.825 |
| 500 | 438.5 / 494.3 | 426.9 / 475.2 | 625.5 / 648.6 | 1.36x | 0.854 | 1.251 |
| 1,000 | 1.55 s / 1.55 s | 1.52 s / 1.65 s | 2.12 s / 2.13 s | 1.29x | 1.520 | 2.125 |
| 2,000 | 6.01 / 6.01 s | 6.54 / 6.54 s | 8.22 / 8.22 s | 1.26x | 3.272 | 4.110 |
| 5,000 | 38.15 / 38.15 s | 37.18 / 37.18 s | 57.10 / 57.10 s | 1.54x | 7.435 | 11.4 |
| 10,000 | 152.45 / 152.45 s | 144.43 / 144.43 s | 245.56 / 245.56 s | 1.70x | 14.4 | 24.6 |

Parity is `true` for every replay size from 100 to 10,000. The journal growth
shape is: input 10,000 entries and 0 applied, 2.72 MiB; replayed 1 journal entry
and 10,000 applied, 1.92 MiB. Each command's seed uses its own canonical
pre-command state; this baseline does not introduce a whole-replay hash.

### Allocated memory, retained memory and startup

| Metric | Value |
| --- | ---: |
| initial allocated linear memory | 1.06 MiB |
| allocated linear memory after apply | 2.31 MiB |
| allocated linear memory after 10k replay | 50.63 MiB = 53.09 MB |
| process RSS | 176.10 MiB |
| RSS delta from before load | 75.83 MiB (upper bound) |
| fresh 10k journal parse allocated | 23.13 MiB |
| fresh 1k replay allocated | 6.06 MiB |
| retained memory | `UNVERIFIED` |
| JS bundle brotli | 285.9 KB |
| WASM brotli | 220.0 KB |
| glue brotli | 3.1 KB |
| js-only startup ready p95 | 163.2 ms |
| js-only first contentful paint | 66.5 ms |
| WASM initialization | `UNVERIFIED` |

### Native Rust reference

Native Rust runs on parsed values. `Native + native parse/serialize` is a
reference measurement, not an exact decomposition of WASM latency. The native
binary and the WASM module use different allocators and runtimes, so the sum can
exceed the measured WASM call.

| Operation | Native Rust (no JSON) | Native + native parse/serialize | WASM end-to-end |
| --- | ---: | ---: | ---: |
| apply | 2.019 / 3.221 | 4.714 | 2.011 / 3.711 |
| effect graph (fixture) | 0.032 / 0.043 | 0.422 | 0.352 / 0.650 |
| canonical state | 0.041 / 0.093 | 1.795 | 1.040 / 1.469 |
| replay 1,000 | 2.97 / 3.39 s | 2.97 s | 2.12 / 2.13 s |
| replay 10,000 | 389.63 / 389.63 s | 389.70 s | 245.56 / 245.56 s |

### Evidence classification

- Actual: command pipeline, serialization, export, import, clone, effect graph,
  replay, allocated linear memory, bundle and js-only startup.
- Unsupported: the committed 18-entry legacy journal is rejected at
  `claimSeat`/`zero-3`; its Rust/WASM row is `UNVERIFIED` and its TS row is a
  measured budget failure.
- Unverified: retained/live memory, WASM initialization, and every WASM row for
  serialization/export/import/clone that has no measured kernel path.
- Single-run: every p95 is one-run; the `adr.ts` and `scripts/engine-benchmark.ts`
  repeats are reported separately, not merged.

## Phase 5H correctness vs cutover

Phase 5H correctness acceptance does not require every ADR budget to pass. It
requires the committed legacy journals to replay, the in-scope findings to have
tests, and the documentation to agree. Production cutover additionally requires
every ADR row measured within budget, retained memory and WASM initialization
measured, and the compatibility manifest complete. The current benchmark is
**not cutover-ready**; the failures above are explicit blockers, not waivers.

## Reproduction

```sh
cd grimoria-engine-hardening
npm ci
cargo test --workspace --locked
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all --check
openspec validate --changes --strict
node scripts/openspec-check.ts
node benchmarks/engine-migration/run-all.ts
node --expose-gc scripts/engine-benchmark.ts --write docs/audits/engine-hardening/ts-baseline.json
```

The benchmark needs `wasm-bindgen` 0.2.130. The harness accepts
`WASM_BINDGEN` or the prebuilt binary under `.work/tool/`. It reads tag
`v0.14.0`, `node_modules` and Chrome; results are host-specific and compare only
with another run on the same host and toolchain.
