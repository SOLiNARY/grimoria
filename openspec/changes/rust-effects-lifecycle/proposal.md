# Proposal

Issue: #535

## Why

Phase 3 proved one shared command pipeline but only `setNotes` uses it. Phase 4
adds the shared effect, lifecycle and historical-ruleset mechanisms that every
later character ability needs, without migrating those abilities.

## What Changes

- Add a typed, lossless effect record over the legacy effect JSON.
- Add deterministic poison/drunk resolution, temporal predicates, suspension,
  permanent effects, source/target validity and cycle rejection.
- Add shared protection and impairment predicates.
- Add deterministic event cascade ordering with cycle detection.
- Add a shared post-command lifecycle hook that rejects atomically.
- Add an invariant checker mirroring the TypeScript oracle.
- Add historical-ruleset dispatch for all 15 runtime versions.
- Add TypeScript/Rust/WASM differential fixtures and targeted Rust mutation
  probes for the new mechanisms.

`setNotes` remains the only production-capable Rust command spec. Character
abilities, the full effect engine and scenarios stay out.

## Rollback

Revert this change. The Phase 3 command kernel and the TypeScript engine remain
intact and production behavior is unchanged.
