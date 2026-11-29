# Proposal

Issue: #535

## Why

Phase 2 proved one command end to end, but preparation, gating, draft
execution, events, ledger and journal were written around `setNotes` itself.
Phase 3 turns that slice into one registered command pipeline so later
character abilities add a spec, not a second copy of the command engine.

## What Changes

- Register typed command specs and dispatch through one apply function.
- Share preparation, envelope validation, gating, draft execution, lifecycle,
  result and rejection contracts across every spec.
- Add deterministic execution context, legacy hashing and seeded PRNG parity.
- Add canonical state semantics with explicit volatile-field exclusions.
- Reuse the same applied ledger, idempotency, journal, coalescing and replay for
  any registered command.
- Add a version argument to native and WASM operation dispatch.
- Add targeted Rust mutation probes for fingerprints, rejection state,
  idempotency, journal entries, replay determinism and event derivation.

`setNotes` remains the only implemented spec. Character abilities, production
WASM loading, TypeScript gameplay changes and the production cutover stay out.

## Rollback

Revert this change. The Phase 2 slice remains the production-safe reference, and
the TypeScript engine is still the sole production engine.
