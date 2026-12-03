# Tasks

## 1. Decision and inventory

- [x] 1.1 Add ADR 0006 with the boundary, ownership, wire, serialization, oracle, wasm and cutover decisions.
- [x] 1.2 Extend `contracts/engine-boundary.json` to version 2 with the full surface and contracts.
- [x] 1.3 Derive inventory counts from source in `scripts/engine-boundary.test.ts`.

## 2. Workspace

- [x] 2.1 Add `Cargo.toml`, `rust-toolchain.toml`, `Cargo.lock` and five empty crates.
- [x] 2.2 Add `scripts/check-cargo-graph.ts` and its positive/negative tests.
- [x] 2.3 Run `cargo fmt --check`, `cargo clippy -D warnings`, `cargo test --workspace` and the wasm32 build.

## 3. Baseline

- [x] 3.1 Add `scripts/engine-benchmark.ts` with command, replay, JSON, memory, bundle and startup metrics.
- [x] 3.2 Commit `docs/audits/engine-baseline.json` from the same harness.
- [x] 3.3 Add `bench:engine`, `graph:cargo` scripts and run the graph check in verify.

## 4. CI and gates

- [x] 4.1 Add native Rust and wasm32 CI jobs without removing existing jobs.
- [x] 4.2 Run `npm run verify`, strict OpenSpec and the new Node suites.

## 5. Phase 0 review hardening

- [x] 5.1 Separate benchmark warm-up and measured workloads; assert command identities and record environment, fixture hash and state metadata.
- [x] 5.2 Reconcile ADR 0006 budgets with the corrected baseline measurements.
- [x] 5.3 Replace manifest regex parsing with `cargo metadata` and cover renamed, target, dev, build, optional and workspace-inherited dependencies.
- [x] 5.4 Record exact error-code and ruleset identities and assign every core error code to one layer.

## 6. Phase 7: EnginePort and read models

- [x] 6.1 Port the remaining 9 command discriminants so all 47 execute in Rust.
- [x] 6.2 Implement the 22 read-model queries through the handle surface.
- [x] 6.3 Port the 4 projections and the v4 import/export envelope.
- [x] 6.4 Prove TS-vs-Rust parity for every ported surface with committed fixtures.
- [x] 6.5 Port the setup/catalog helpers: script predicates, bag/bluff/swap helpers,
  presets, support entries, host-choice constants and helpers, ability predicates and
  role labels, with committed differential cases.

## 7. Phase 8: production adapter

- [x] 7.1 Add the WASM adapter with the 5 s init timeout, version and asset check.
- [x] 7.2 Add the `pg.engine` selection flag with explicit failure and no fallback; WASM is the default and `ts` is the rollback.
- [x] 7.3 Prove browser dual-run and the UI/WASM definition-only path.
- [x] 7.4 Add offline precache of the hashed asset and failure containment.

## 8. Phase 9: cutover evidence

- [x] 8.1 Prove 0 divergence over at least 10,000 generated steps.
- [x] 8.2 Measure the adapter against every ADR 0006 budget (ADR 0006 rev. 3).
- [x] 8.3 Prove rollback without save corruption.
- [x] 8.4 Prepare the release acceptance package for owner authorization.

## Evidence

- Conformance: `node scripts/generated-conformance.ts --steps 10000` passed on
  the merged HEAD (132 segments, 41 checkpoints, 173 replays, zero divergence).
- Rollback: `node scripts/rollback-drill.ts --steps 1000 --split 300,400`
  matched the single-engine baseline across 8 seeds and 4 save crossings; the
  corruption mode detected every injected change.
- Rollback test: RED `ERR_MODULE_NOT_FOUND`; GREEN `node --test
  scripts/rollback-drill.test.ts` 1/1.
- Catalog: `node scripts/catalog-differential.ts --module … --inject-divergence`
  passes 323 cases; `cargo test --workspace` passes; clippy and fmt are clean.
- Phase 7 commands: RED 25 tests failed `command-unknown`; GREEN `cargo test
  --workspace` 559 passed. `node scripts/command-port-differential.ts
  --module … --inject-divergence` passes 22 committed cases; every one of the
  47 boundary command names resolves to a Rust spec.
- Phase 7 queries: `node scripts/read-model-differential.ts --module …` passes
  88 committed cases byte-for-byte over all 22 query names, including the BMR
  and S&V information notes; handle and stateless results match.
- Phase 7 projections and saves: `cargo test -p grimoria-domain --test
  projection_save_parity` passes 6 tests; the 8 committed cases compare
  `publicGameView`, `projectSeats`, `handoffSession`, `revealedSeat`,
  `exportGame` bytes, `importGame` state and `journalIntegrity` with TypeScript;
  privacy tests reject planted host and player secrets.
- `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D
  warnings` and `cargo test --workspace` pass; the wasm differential suite
  passes wire 15/6, setNotes 53, commands 22, TB, effects 9367, queries 88 and
  kernel 121 checks with injected-divergence detection.
- `npm run verify` reaches `npm test`, where `scripts/archive-index.test.ts`
  fails creating a symlink with `EPERM`; the same test fails on `dev`, so it is
  a pre-existing Windows environment limit, not a regression. The remaining
  verify stages (`build`, `fallback`, `offline`, type policy and every script
  gate except that test) pass.
- RED: the benchmark warmed on measured identities; the graph test accepted an
  extra edge through a renamed, target, dev, build, optional or workspace
  declaration; the boundary named no exact error or ruleset identity.
- GREEN: `node --test scripts/engine-benchmark.test.ts` 6/6 passes; the
  corrected baseline records disjoint warm-up and measured identities.
- `node scripts/check-cargo-graph.ts` passes on the five-crate matrix, and
  `node --test scripts/check-cargo-graph.test.ts` 16/16 rejects an extra edge, a
  cycle, an external package and an unauthorized edge in every dependency form.
- `cargo test --workspace` 4/4; wasm32 build for the four libraries.
- `PLAYWRIGHT_MODULE=… node --expose-gc scripts/engine-benchmark.ts --write
  docs/audits/engine-baseline.json` produced the committed baseline.
- `node --test scripts/engine-boundary.test.ts` 7/7.
- Revised budgets: ADR 0006 Amendment 3, accepted 2026-12-03. `npm run
  bench:engine:handle` on the release asset (sha256 dd8c9002…, 1,744,085 B)
  passes every gate: apply p95 0.286 ms, preview 0.151, reuse 0.0146, export
  total 0.562 (kernel 0.334), import 4.260, 18-entry handle replay 13.18,
  1,000-entry handle replay 161.3 ms (0.152 ms/entry), WASM brotli 414.4 KB,
  linear memory 51.78 MB/100 handles, and 0 growth across three repeated
  open/export/close cycles.
- Startup bundle: entry JS/CSS 204,998 B + wasm/glue 428,359 B brotli =
  633,357 B (618.5 KB) against the 800 KB gate.
- Phase 7 cutover: `resolveEngineMode` defaults an absent preference to `wasm`
  and keeps `ts` as the rollback (`mode.test.ts`); the store loads the verified
  asset within the 5 s timeout; a blocked or stalled asset fails closed
  (`engine-selection`). Browser dual-run passes 120 steps byte-equal.
- Definition-only: `mixed-script` configures, deals, renders, starts and plays a
  data-only mixed script through the production WASM adapter with no React or
  adapter edit. The proof found a mixed queue-order defect; the Rust
  `normalize_mixed_steps` now mirrors the TS shared-nightsheet rank, proven by
  `a_mixed_script_orders_the_queue_by_the_shared_nightsheet` and the browser check.
