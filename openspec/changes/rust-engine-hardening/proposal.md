# Proposal

Issue: #535

## Why

Phase 4 and Phase 5 added the effect graph, lifecycle checks, invariant checker,
ruleset registry and the Trouble Brewing command surface. The completed BENCH,
AUDIT, PGAME, ROLE, CONF, WASM Audit and WASM Design handoffs now expose one
consolidated set of kernel, persistence, security, performance and verification
gaps. Several findings share one root cause: validation, limits and identity
checks are duplicated or absent at a public entry point.

The merged benchmark also shows that the Rust/WASM kernel misses five ADR 0006
budgets: apply p95, preview p95, idempotent reuse, 1,000-entry replay and WASM
linear memory. The TypeScript engine remains the production engine.

## What Changes

- Separate structural validation, unsupported-domain-state validation,
  diagnostic inspection and execution preconditions.
- Operation-specific preparation and validation policies that preserve the
  historical `setNotes` contract, prepare behavior, validate/preview/apply
  precedence and the Phase 5 envelope regressions.
- Atomic rejection, deterministic per-command execution and WTF-16 identity
  guarantees across the kernel.
- Journal, ledger, fingerprint and replay integrity checks that fail closed
  without silently repairing or overwriting historical data.
- Own-property and safe-map handling for prototype-sensitive names; a rejection
  is enabled only after released-save evidence, and legitimate unknown fields are
  preserved.
- Resource limits selected from measured workloads, compatibility evidence and
  bounded adversarial tests, applied before a mutation is committed.
- Effect-graph and cascade-ordering complexity work with no observable change.
- Replay optimization that removes per-entry full-state clones and repeated
  ledger scans while preserving each command's own seed and all observable
  bytes.
- A minimized regression fixture for every corrected finding, native Rust and
  compiled WASM coverage, and an expanded mutation gate.
- A same-host benchmark matrix in the ADR units (ms, MB, KB), with allocated and
  retained memory separate, all ADR rows reported, and budgets unchanged.

Out of scope: BMR and S&V migration, historical gameplay changes, ambiguous
official-rule decisions, save-format changes, changes to the version-1
stateless wire contract, production WASM selection, ADR budget changes and
merges. The owner-approved session handle is a separate surface in
`rust-engine-handle` and does not change version-1 requests.

## Impact

Risk: R3. The change touches the shared command kernel, persistence validation,
security boundaries, performance-sensitive code and verification policy. It does
not change the production engine selection, `pg.game.v4`, the 15 historical
rulesets, the 47 command discriminants or the public wire contract.

## Rollback

Revert the hardening commits. The TypeScript engine remains the production
engine throughout, and no save format, ruleset identity or command identity is
migrated.
