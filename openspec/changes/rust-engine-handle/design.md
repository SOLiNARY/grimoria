# Design: session state handle

## Context

The kernel is a pure function of a state string, a command string and an
inputs string. Every call pays a full parse; apply also serializes the full
state back. Native apply on the ADR workload is 4.856 ms, so the handle is
necessary but not sufficient: the domain apply path must also stop doing
per-call full-state work.

## Surface and versioning

The handle is a separate surface. Every handle call carries a checked
`handleVersion` (`1`); a mismatch returns a stable `handle-version` failure.
The existing `WIRE_VERSION = 1` dispatch envelope, its JSON schema, fixtures
and pinned version tests are untouched. The handle exports are independent
functions, so a v1 stateless caller sees no change and no negative v2 test
moves.

`grimoria-wire` defines the handle operation identifiers, DTO shapes and the
failure categories (`handle-unknown`, `handle-version`, `handle-limit`). The
domain implements the table and operations.

`contracts/engine-boundary.json` gains a `handles` section listing the
exports and those categories; its `schemaVersion` stays 2.
`scripts/engine-boundary.test.ts` asserts the new section.

## Handle table

```text
HandleId = u64, monotonically increasing per table, never reused
Slot     = { lean: State, ledger: Ledger, canonical_hash: Option<u32>,
             applied_index: BTreeMap<Wtf16, usize> }
Table    = { next: u64, slots: BTreeMap<u64, Slot> }
```

The slot is lean plus a ledger accumulator, generalizing the `ReplayLedger`
split that replay already uses. `open_state` builds the ledger from the full
state: it preserves the existing applied ledger and journal entries (no entry
loss, no changed coalescing), then stores the lean state. `export_state`
assembles them back.

`apply_on_handle`, `preview_on_handle` and `validate_on_handle` do not call the
full-state kernel entry points. They use lean entry points on the slot:

- the ledger's applied index supplies the stored record for the idempotency
  check, and its length enforces `MAX_APPLIED_ENTRIES`;
- the ledger's journal base and entries drive journal creation and coalescing;
- `ledger.draft_fits`, `state_error` and `response_error` drive the composed
  limits;
- a reset command moves the journal written on reset into the ledger.

`applied_index` maps an id to its record position, so both a fresh and a
repeated id are O(log n); the 501-record ledger is not scanned.

`HandleTable` is a plain value in `grimoria-domain::handles`. The type holds no
global state and uses no `unsafe`. Each adapter owns one instance:

- `grimoria-wasm` owns one in a `thread_local! RefCell`, because WASM is
  single-threaded and the module outlives a call.
- The native conformance twin owns one per process.
- Tests use the value directly.

No handle id is persisted. No store identity is passed or enforced at the
boundary: two stores can have identical state, so the boundary cannot detect a
second open. The adapter keeps one handle per store and closes before reopening
after import; that is an adapter invariant tested in
`scripts/engine-handle.test.ts`.

## Operations

Every call carries `handleVersion` (`1`); a mismatch returns
`{ ok: false, category: "handle-version", error }`.

- `open_state(handleVersion, stateJson)` parses the state and applies the
  parser and state-size limits only. Structural and unsupported-domain checks
  stay per command, exactly as in the stateless path, so the differential
  compares command results. It returns `{ ok: true, handle }` and stores the
  lean state plus the ledger. A parse or limit failure returns
  `{ ok: false, category: "handle-limit"|"engine-contract-violation", error,
  errors? }` with the stateless code and stores nothing.
- `export_state(handleVersion, handle)` returns `{ ok: true, state }` by
  assembling the lean state and the ledger. It is the only call that returns a
  full state.
- `close_state(handleVersion, handle)` drops the state and returns
  `{ ok: true, closed }`: `closed: true` for an open handle, `closed: false`
  for an unknown id. Close is the only idempotent lifecycle operation.
- `apply_on_handle(handleVersion, handle, commandJson, inputsJson)` resolves the
  handle and runs the slot's lean apply: idempotency from the applied index,
  the applied limit from the ledger length, journal creation and coalescing
  from the ledger base/entries, composed limits from the ledger counters, and
  the reset journal moved into the ledger. It returns `{ result }` with no
  state field.
- `preview_on_handle` and `validate_on_handle` return their stateless result
  unchanged.
- Any operation other than close on an unknown or closed handle returns
  `{ ok: false, category: "handle-unknown", error }` and touches nothing.

`handle-unknown`, `handle-version` and `handle-limit` are boundary categories,
not engine error codes; they are catalogued in the `handles` section, separate
from the 108 engine codes.

## Atomicity

The lean commit path applies to a draft and commits on success, exactly like
the full-state path: a failed command leaves the lean state and the ledger
unchanged. The ledger mutation must be transactional, because the lean commit
writes applied and journal records before the final limit checks. Compute the
tentative records, lengths and shapes and run `state_error`/`response_error`
before mutating the ledger, or snapshot and restore the ledger and the applied
index on rejection. A limit rejection must leave the export, the applied index,
the applied ledger and the journal byte-identical; the regression test asserts
that and a following command behaves as if the rejected one never happened. The
existing atomicity tests are the base proof; the handle adds the ledger
restore.

## Domain fast path (the budget work)

The handle removes the boundary round-trip but cannot reach 1.50 ms while the
domain does these per call on a 501-record ledger:

1. `run_draft` clones the whole state. Replace it with an in-place draft plus
   rollback, or copy-on-write for the touched subtrees. The atomicity tests
   must pass unchanged.
2. `draft_fits`, `final_state_json_error` and the idempotent `state.to_json()`
   serialize the whole state. Replace them with incremental length/node/leaf
   accounting, as `ReplayLedger` already does for replay. The lean gameplay
   state may still be serialized; it is small and the profile measures it.
3. `ExecutionContext` canonicalizes the whole state and FNV-hashes it for the
   seed on every command. Cache the hash on the slot for an unchanged state
   (preview, validate, idempotent reuse) and compute it once per state
   transition. The remaining once-per-apply hash is measured in the per-phase
   profile; the hardening hash-equivalence test must pass.
4. Idempotent lookup linearly scans `applied`. Keep the applied index
   (id to record position) in the slot; a repeated id returns the stored
   result without a scan.
5. Profile parse, validate, clone, handler, effects, limits and serialize per
   phase, including a sequential apply of the ADR workload, and record the
   breakdown in the register. No claim that the per-apply hash disappears.

The fast path changes no result, error, journal or ledger bytes; the
differential and the hardening corpus prove it.

## Measurement basis

- The apply, preview and idempotent rows measure one handle operation on an
  open state, with open and export outside the measured region, matching the
  ADR operation budgets. The store's persistence cost (`export_state`, JS
  parse, storage write) is reported as a separate end-to-end row with no
  budget; the ADR's export/JSON rows already cover serialization.
- Only the handle rows gate cutover. The stateless rows stay in the report as
  conformance diagnostics; their values and their failing status are recorded,
  not relaxed.
- The handle is not claimed to meet a budget until the fast-path tasks are
  green and the rows are measured on the same host.

## Differential

The handle path and the stateless path are compared per command:

- the handle response `result` subtree bytes equal the stateless response
  `result` subtree bytes;
- the handle response has no `state` key;
- `export_state` bytes equal the stateless response `state` sub-object bytes;
- a rejected command leaves the exported state and the ledger unchanged.

## Lifecycle and privacy

- The adapter exports on save points and on unload; a save never stores a
  handle id.
- A save point is a store decision; the engine does not require an export per
  command. The end-to-end row makes the store cost visible.
- Handle ids never appear in diagnostics, logs, projections or save data.

## Rollback

Rollback to the TypeScript engine or the stateless Rust path uses exported
state and the existing `pg.game.v4` saves. No journal or save format changes.
