# Proposal

Issue: #535

## Why

ADR 0006 sets p95 budgets for apply (1.50 ms), preview (0.15 ms) and
idempotent reuse (0.02 ms). The current boundary sends the full state with
every command, and apply also returns it. On the ADR workload (112,695 bytes,
501 applied records) the measured WASM p95 is 5.668 ms, 0.347 ms and
0.597 ms. Native Rust apply on the same workload is 4.856 ms, so the boundary
is not the only cost: the domain still clones the state, serializes it for the
limit checks, canonicalizes it for the seed and scans the applied ledger per
command.

The owner accepted ADR 0006 Amendment 1 on 2026-12-02: the production adapter
owns an opaque session state handle, opens and exports the full state only at
load/save boundaries, and command calls return the result without the state.
The handle removes the boundary round-trip; it does not remove the domain
passes, which are explicit tasks in this change.

## What Changes

- Add a separate versioned handle surface (`HANDLE_VERSION`); the version-1
  stateless envelope, schema, fixtures and pinned assertions stay unchanged.
- Add a caller-owned `HandleTable` value. A handle owns one parsed state; no
  full state crosses the boundary on a command call.
- Add handle operations: open, export, close, apply, preview and validate.
  Read-model queries and the two projections join the surface when Phase 7
  implements them.
- Remove the per-command domain work that keeps the native floor above budget:
  the whole-state draft clone, the limit-check serializations, the per-command
  canonical hash and the linear applied-ledger scan. The accepted semantics are
  proven by the existing atomicity, limit and identity tests.
- Add a per-phase profile and measure the handle rows. Only handle rows gate
  cutover; stateless rows remain conformance diagnostics with their values
  unchanged.

No game rule, save schema, journal format, projection or privacy rule changes.
`pg.game.v4` and historical journals keep their format.

## Impact

- Affected specs: `workflow/verification-gates`
- Affected code: `crates/grimoria-domain`, `crates/grimoria-wasm`,
  `crates/grimoria-conformance`, `contracts/`, `benchmarks/engine-migration`
- Dependencies: no new crate; the handle table is a plain value in
  `grimoria-domain` and the digest is removed from the contract.

## Evidence dependency

The measured 5.668 / 0.347 / 0.597 run and the 112,695-byte / 501-applied
workload are recorded by the Slice 3 register update in PR #547. This change
must land after that evidence is on `dev`.
