# Tasks

## 1. Harness

- [x] 1.1 Extract the immutable `v0.14.0` baseline with `git archive`.
- [x] 1.2 Run baseline TypeScript, current TypeScript and current WASM in separate processes.
- [x] 1.3 Add a standalone native Rust reference crate.
- [x] 1.4 Add command, canonical, effect and replay workloads.
- [x] 1.5 Add 100, 250, 500, 1,000, 2,000, 5,000 and 10,000 replay sizes.

## 2. Evidence quality

- [x] 2.1 Record input journal, final journal and applied-ledger shape.
- [x] 2.2 Separate native execution, WASM end-to-end and parse/serialize.
- [x] 2.3 Separate allocated WASM memory, RSS and fresh-instance allocation.
- [x] 2.4 Label retained memory and JS-only startup as UNVERIFIED or out of scope.
- [x] 2.5 Assert canonical, effect, replay-note and replay-shape parity before reporting.

## 3. ADR workloads

- [x] 3.1 Import the original ADR apply and idempotent workloads.
- [x] 3.2 Replay the committed 18-entry legacy journal.
- [x] 3.3 Mark unsupported Rust workloads with their error code.
- [x] 3.4 Report synthetic setNotes workloads separately.
- [x] 3.5 Preserve ADR 0006 budgets without relaxation.

## 4. Report and reproducibility

- [x] 4.1 Record environment, commits, fixture digest and raw results.
- [x] 4.2 Add a CPU profile summary.
- [x] 4.3 Document fresh-checkout reproduction.
- [x] 4.4 State ledger-preservation and architectural-approval constraints.
- [x] 4.5 Run the fresh-checkout smoke benchmark.

## 5. Verification

- [x] 5.1 `node scripts/openspec-check.ts`.
- [x] 5.2 `openspec validate --changes --strict`.
- [x] 5.3 `node scripts/check-risk-tier.ts` with the PR body and changed files.
- [x] 5.4 `node scripts/check-risk-artifacts.ts` with the PR body and changed files.
- [x] 5.5 Confirm all required CI workflows on the final HEAD.

## Evidence

- RED: benchmark evidence mixed baseline and current labels, substituted a synthetic journal for the committed ADR workload, and did not distinguish allocated, retained and RSS memory.
- GREEN: `node benchmarks/engine-migration/run-all.ts` produced parity-true results; `node --expose-gc benchmarks/engine-migration/adr.ts` recorded the committed 18-entry journal and its unsupported Rust rows; strict OpenSpec and risk checks pass.
