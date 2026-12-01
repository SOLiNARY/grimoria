# ADR 0007: Engine hardening before further migration

- Status: Accepted (owner authorization 2026-12-01; Slice 1 implementation in progress)
- Date: 2026-11-30
- Authorized: 2026-12-01
- Issue: [#535](https://github.com/hose1021/grimoria/issues/535)
- Baseline: `origin/dev` `e8b2209bd2b75304cd6d04c814b92a0a1e157f3e`
- Extends: [ADR 0006](0006-rust-wasm-engine.md)

## Context

The Phase 4 and Phase 5 kernels pass their differential suites but carry
duplicated validation, missing boundary checks and super-linear effect work.
The completed BENCH, AUDIT, PGAME, ROLE, CONF, WASM Audit and WASM Design
handoffs identify one shared problem: a public entry point can read, resolve or
commit a state that another entry point rejects.

The merged benchmark fails the ADR 0006 apply, preview, idempotent-reuse,
1,000-entry replay and WASM memory rows. The TypeScript engine remains the
production engine.

## Decision

1. Structural validation, unsupported-domain-state validation, diagnostic
   inspection and execution preconditions are separate concerns. One shared
   implementation MAY serve them through explicit policies; it SHALL NOT force
   every operation into one ordering.
2. Validation precedence is operation-specific and follows the accepted
   compatibility matrix in `docs/audits/engine-hardening/precedence-matrix.md`.
   The historical `setNotes` prepare contract, prepare behavior, the
   validate/preview/apply paths and the Phase 5 envelope regressions remain
   exact.
3. Rejections and Storyteller choices are atomic. Only an allowed result
   commits.
4. Journal and ledger records require a valid fingerprint or 32-hex identity
   consistent with their originating build. Malformed records reject the whole
   journal. Type-only idempotency is never accepted. Legacy acceptance behavior
   is removed only after the released-save corpus proves compatibility.
5. Prototype-sensitive keys and command identities use own-property checks and
   safe map representations. A key is rejected only when released-save evidence
   shows no legitimate historical use; legitimate unknown fields are preserved.
   Canonical identity and wire identity SHALL NOT disagree.
6. Resource limits are selected from measured workloads, compatibility evidence
   and bounded adversarial tests. They are checked before commit, including the
   post-mutation serialized form. The immediate response must parse under the
   same limits.
7. Each command's execution seed depends on that command's canonical
   pre-command state, as it does today. Replay SHALL NOT replace the per-command
   seed with one whole-replay canonical hash. Incremental hashing, caching or
   copy-on-write is permitted only after equivalence with the per-command
   derivation is demonstrated; deterministic ids, PRNG outputs, events, journal
   and ledger bytes remain unchanged.
8. Effect resolution uses one cached adjacency/topological pass. Cascade order
   uses a heap or ordered set with precomputed collation keys. Replay removes
   unnecessary full-state copies and ledger scans without changing observable
   state, command identity, journal order or persisted bytes.
9. Performance work reports ADR 0006 budgets in the original units (MB, KB, ms)
   and keeps allocated linear memory separate from retained memory. Retained
   memory and WASM initialization stay `UNVERIFIED` until measured. A missed
   budget remains an explicit blocker; it is never waived or reported as
   cutover-ready.
10. No parsed-state handle, delta transport, save-format change, public
    wire-contract change or production WASM selection is part of this decision.
11. Ambiguous official-rule interactions remain owner decisions. This change
    does not silently correct historical gameplay.

## Owner decisions (authorized 2026-12-01)

1. Invalid cyclic execution states fail closed using the existing approved
   error contract. Read-only diagnostic inspection remains available.
2. Public/player projections remain Phase 7 scope.
3. Gameplay defects require separate, version-aware semantic remediation.
4. ADR 0006 budgets remain fixed.
5. H4, M13 and M15 remain pending individual pinned-source decisions.

## Acceptance gates

**Phase 5H correctness acceptance** requires: the register and plan agree; the
operation-specific precedence matrix and atomicity tests pass; historical
journal and save compatibility is proven; the corrected findings have
minimized regression tests in native Rust and compiled WASM; and the plan's
documentation, OpenSpec package and baseline are consistent.

**Production cutover acceptance** additionally requires: every ADR 0006 row
measured and within budget, retained memory measured, WASM initialization
measured, projections complete and the compatibility manifest complete. A
performance target that remains unmet is an explicit blocker with measured
evidence and a remediation plan; it is not a Phase 5H correctness failure unless
the same row is a 5H acceptance criterion.

## Consequences

The kernel gains separated validation surfaces and explicit limit failures
before commit. Some previously accepted malformed states become rejections; that
is a security fix, not a save-format migration, and it is gated by the
released-save corpus.

Replay keeps the per-command seed contract and removes avoidable copies. The
implementations must keep byte-equal outputs; the differential and conformance
suites remain the proof.

Performance may still miss a budget after the first pass. A missed budget blocks
cutover and is recorded as a failure, never waived.

## Alternatives considered

- One universal validation order for every operation: rejected because prepare,
  validate, preview, apply, replay and diagnostics have different accepted
  contracts.
- One canonical hash for an entire replay: rejected because each command's seed
  is derived from its own pre-command state.
- Blanket prototype-key rejection without save evidence: rejected because it can
  discard legitimate unknown historical data.
- Keep per-entry full-state clones and rely on a journal cap only: rejected
  because a normal large state still pays repeated clone and hash cost.
- Accept type-only ledger matching as legacy: rejected because no released
  build wrote such a record and it suppresses a changed payload.
- Enable stricter validation without the released-save corpus: rejected because
  it can lock out a genuine historical save.
- Change the ADR budgets for this host: rejected because budgets are the cutover
  contract, not a benchmark preference.
- Implement parsed-state handles now: rejected because it is an architectural
  change that needs separate owner approval.
