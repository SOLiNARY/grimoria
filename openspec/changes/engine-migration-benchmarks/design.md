# Design

## Baseline provenance

The baseline is tag `v0.14.0`, extracted with `git archive` into an ignored
working directory. It is never a second git worktree and never the current
checkout. The current side is the checked-out `perf/engine-benchmarks` branch,
whose source commit is recorded in every result.

## Process isolation

Baseline TypeScript, current TypeScript and current WASM run in separate Node
processes. The WASM process can allocate tens of MiB of linear memory; running
TypeScript in the same process would let WASM memory and GC contaminate the
oracle timings.

## Workloads

- `setNotes` commands use the committed prefixes and payloads from
  `scripts/engine-benchmark.ts` for the ADR apply, preview and idempotent
  workloads.
- The ADR 18-entry workload is the committed
  `src/core/engine/fixtures/legacy-setup-zero-game.json` journal, unchanged.
- Synthetic 18-entry and 10,000-entry setNotes journals are separate workloads
  and never substitute for the committed ADR journal.
- Replay uses 100, 250, 500, 1,000, 2,000, 5,000 and 10,000 entries so the
  scaling curve has more than two points.
- Canonical serialization, effect graph and the 500-effect chain use the same
  fixture and state on both sides.

## Measurement separation

- Native Rust measures the domain on parsed `Value`/`State` objects.
- WASM measures the real JS-to-WASM call, including JSON parsing and
  serialization.
- `state_roundtrip` measures native/WASM parse plus wire serialization without
  the operation.
- Native plus native serialization is a reference, not an exact WASM
  decomposition. Native and WASM use different allocators and runtimes; the sum
  can exceed the measured WASM call. The gap is not execution time.

## Memory and startup limits

- `WebAssembly.Memory.buffer.byteLength` is allocated memory and never shrinks.
- Retained memory is UNVERIFIED until the kernel exposes retained state handles.
- RSS is a process upper bound that includes JS, glue and JIT.
- A fresh instance gives the minimum allocation for one operation.
- Browser startup is JS-only because production does not load WASM. It does not
  measure WASM download, instantiation or initialization.

## Evidence provenance

Every result records the environment, baseline tag and commit, current commit,
fixture SHA-256, iteration counts, raw JSON and a generated Markdown summary.
Parity is asserted before a WASM number is reported. A rejected workload is
recorded as unsupported with its error code, never as a successful timing.

## Budgets and boundaries

ADR 0006 budgets are copied unchanged. The report marks failures as failures and
unmeasured rows as UNVERIFIED. The 10,000-entry result has no ADR budget and does
not replace the 1,000-entry budget.

The benchmark is evidence only. It does not implement replay optimization,
change the ledger representation, prune identities, add parsed-state handles or
delta transport, or move production to WASM. Ledger identities and historical
idempotency must be preserved by any later optimization. Parsed state handles
and delta transport need a separate owner-approved architectural change.
