# Proposal

Issue: #535

## Why

The Rust/WASM cutover needs reproducible, same-host evidence that does not
conflate native Rust execution, the JSON boundary, WASM execution and
end-to-end latency. Ad hoc measurements also confused allocated WASM linear
memory with retained or live memory, and did not verify that replay workloads
grow the journal or only the applied ledger.

This change defines the benchmark evidence required before an owner can compare
the TypeScript oracle at `v0.14.0` with the experimental Rust kernel.

## What Changes

- Add a benchmark-only harness under `benchmarks/engine-migration/`.
- Run the immutable `v0.14.0` baseline, current TypeScript and current WASM in
  separate processes.
- Add a standalone native Rust reference that calls the domain on parsed values.
- Cover prepare, validate, preview, apply, canonical serialization, effect graph
  resolution and replay at 100, 250, 500, 1,000, 2,000, 5,000 and 10,000
  entries.
- Record input journal, final journal and applied-ledger shape for every replay
  size.
- Measure allocated WASM memory, RSS and fresh-instance allocation separately;
  retained memory remains UNVERIFIED until a retained-state API exists.
- Measure the original ADR workloads, including the committed 18-entry legacy
  journal, and report synthetic setNotes workloads separately.
- Record benchmark provenance, environment and parity evidence.
- Preserve ADR 0006 budgets without relaxation. A benchmark result is evidence,
  not a new gate threshold.

The harness does not load WASM in production, change engine behavior, modify
the Rust kernel or touch Phase 5.

## Rollback

Revert this change and the benchmark artifacts. No production behavior, save
format or engine boundary changes.
