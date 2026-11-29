# Tasks

## 1. Kernel

- [x] 1.1 Register typed command specs and one dispatch lookup.
- [x] 1.2 Share preparation, gating, draft execution and rejection contracts.
- [x] 1.3 Add deterministic context, legacy hashing and PRNG parity.
- [x] 1.4 Add canonical state with explicit volatile exclusions.
- [x] 1.5 Drive applied, journal, coalescing and replay from the spec.
- [x] 1.6 Add an explicit wire version to native and WASM dispatch.

## 2. `setNotes`

- [x] 2.1 Move payload, mutation, events and lifecycle into the registered spec.
- [x] 2.2 Keep the Phase 2 differential suite and its 52 checks unchanged.
- [x] 2.3 Keep unsupported state and unsupported commands fail-closed.

## 3. Probes

- [x] 3.1 Add native tests for fingerprint, rejection state, idempotency, journal, replay and events.
- [x] 3.2 Add six targeted Rust kernel mutation probes.
- [x] 3.3 Run the probes in the Rust native CI job.

## 4. Verification

- [x] 4.1 `cargo test --workspace`, clippy and fmt.
- [x] 4.2 WASM tests and the differential with injected divergence.
- [x] 4.3 `npm run verify` and strict OpenSpec validation.
- [x] 4.4 Baseline parity and boundary checks.

## 5. Review hardening

- [x] 5.1 Derive the execution seed from the legacy fingerprint and canonical state, not the host seed.
- [x] 5.2 Build seed text from WTF-16 units and add lone-surrogate and base-36 vectors.
- [x] 5.3 Add choice, follow-up, reset history and invariant outcome support with test-only specs.
- [x] 5.4 Route prepare, validate, preview, apply and replay through generic versioned dispatch.
- [x] 5.5 Add direct TypeScript/Rust/WASM kernel parity and a seeded command sequence.
- [x] 5.6 Classify mutants as killed, survived, non-compiling or infrastructure-failed with negative tests.
- [x] 5.7 Use locked Cargo and deterministic replay divergence in the mutation gate.
- [x] 5.8 Document the remaining supported-state restrictions.

## 6. Remaining review findings

- [x] 6.1 Make the execution context mutable and prove PRNG/suffix determinism in preview, apply and replay.
- [x] 6.2 Return complete rejected and choice result shapes with actual invariant errors.
- [x] 6.3 Implement reset-history journal replacement with a non-empty journal test.
- [x] 6.4 Match ECMAScript base-36 slicing, including zero and terminating fractions, and add broad seeded parity.
- [x] 6.5 Run positive and injected kernel parity independently in CI; always compare positive replay.
- [x] 6.6 Use the privacy-safe diagnostic comparator in kernel parity.
- [x] 6.7 Require the exact expected mutation test to fail; reject zero-test and unrelated failures.
- [x] 6.8 Reject malformed applied ledger entries without mutation.
- [x] 6.9 Match ECMAScript shortest base-36 rounding with the confirmed vectors and a million-value sweep.
- [x] 6.10 Validate the matching ledger record before idempotent reuse.
- [x] 6.11 Use `invariant-violation` with the legacy reason and complete errors.

## Evidence

- RED: the initial kernel context was immutable, dropped invariant detail from
  rejections, had no reset journal semantics, padded short suffixes, skipped the
  positive replay in the injected parity run, accepted unrelated mutation
  failures, and ignored malformed applied entries.
- GREEN: `cargo test --workspace` 56/56; `cargo test -p grimoria-wasm
  --target wasm32-unknown-unknown` 4/4; setNotes differential 52 checks.
- Kernel parity: 120 positive checks and 121 injected checks; exact rounding
  vectors and a one-million-value sweep for lengths 4, 5 and 8.
- Mutation gate: 6/6 killed, 0 survived, 0 non-compiling, 0 infrastructure-failed;
  exact-test and unrelated-failure classification tests pass 8/8.
- `npm run verify` pass; `openspec validate --changes --strict` 11/11.
- `cargo clippy --workspace --all-targets -- -D warnings` clean;
  `cargo fmt --all --check` pass.
- No file under `src/` changed; `pg.game.v4` and the TypeScript production
  engine are unchanged.
