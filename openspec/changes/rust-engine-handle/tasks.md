# Tasks

## 0. Decision and review

- [x] 0.1 Owner accepts ADR 0006 Amendment 1: the production adapter owns a
  session state handle and command calls do not return the full state.
- [x] 0.2 Independent review of this package passes before the first behavior
  edit. ACCEPT at `1e7015e` after three revision rounds; the review checked the
  lean slot, version gate, open parity, lifecycle, differential and fast-path
  plan.

## 1. Separate handle surface

- [ ] 1.1 `grimoria-wire` defines `HANDLE_VERSION = 1`, the handle operation
  identifiers, the DTO shapes and the boundary failure categories
  (`handle-unknown`, `handle-version`, `handle-limit`). The wire crate does not
  implement the operations.
- [ ] 1.2 Add a `handles` section to `contracts/engine-boundary.json` listing
  the exports and those categories; keep `schemaVersion: 2`. Extend
  `scripts/engine-boundary.test.ts`.
- [ ] 1.3 Do not change `WIRE_VERSION`, `contracts/wire/envelope.schema.json`,
  the wire fixtures or the pinned version-1 tests. Add a test that a version-1
  stateless request still succeeds, a handle call enforces `handleVersion` and
  a wrong version returns `handle-version`.

## 2. Handle table

- [ ] 2.1 Add `HandleTable` and `HandleSlot { lean: State, ledger: Ledger,
  canonical_hash: Option<u32>, applied_index: BTreeMap<Wtf16, usize> }` as
  plain values in `grimoria-domain::handles` (`u64` ids, `BTreeMap`, no
  globals, no `unsafe`). `open_state` builds the ledger from the full state,
  preserving the existing applied ledger and journal entries.
- [ ] 2.2 `open_state` parses and applies the parser and state-size limits
  only; structural and unsupported-domain checks stay per command as in the
  stateless path. A failure stores nothing and returns the boundary category
  and stateless parser code.
- [ ] 2.3 Add lean entry points (or expose the replay commit path) for apply,
  preview and validate on a slot: idempotency from the applied index, the
  applied limit from the ledger length, journal creation and coalescing from
  the ledger base/entries, composed limits from the ledger counters, and the
  reset journal moved into the ledger. Do not call the full-state kernel on
  the lean state. Make the commit transactional: run the final limit checks
  before mutating the ledger or restore the ledger and applied index on
  rejection. Add a regression test that a limit rejection leaves the export,
  applied index, applied ledger and journal byte-identical.
- [ ] 2.4 `applied_index` maps an id to its record position; a repeated id
  returns the stored idempotent result without scanning the ledger. Add tests
  for a repeated command, a state with existing journal entries exporting
  byte-identically, and a reset command preserving journal and ledger
  semantics.
- [ ] 2.5 Remove the undefined digest from the contract. No SHA dependency; the
  handle stores no digest.
- [ ] 2.6 `close_state` returns `closed: true|false`; an unknown id is not an
  error for close. Every other operation on an unknown or closed handle returns
  `handle-unknown`.

## 3. Adapters

- [ ] 3.1 `grimoria-wasm` owns one `HandleTable` per instance in a
  `thread_local! RefCell`; the native conformance twin owns one per process.
  No new crate or dependency edge.
- [ ] 3.2 Export the handle operations from both adapters with the same
  envelopes.
- [ ] 3.3 Tests in `crates/grimoria-wasm/tests/handle.rs`, the native twin and
  `scripts/engine-handle.test.ts`: open, apply, preview, validate, export,
  close, double close, unknown handle, wrong version, failed-command atomicity,
  open-time parse and limit rejection, legal/invalid/unsupported opening, the
  adapter one-handle-per-store and close-before-reopen invariant,
  no-state-body, and handle id absent from diagnostics and projections.

## 4. Domain fast path (required for the budgets)

- [ ] 4.1 Replace the `run_draft` whole-state clone with an in-place draft plus
  rollback, or copy-on-write for the touched subtrees. Existing atomicity tests
  pass unchanged.
- [ ] 4.2 Replace `draft_fits`, `final_state_json_error` and the idempotent
  `state.to_json()` with incremental length/node/leaf accounting, reusing the
  ledger accumulator's composed checks. The lean gameplay state may still
  serialize; measure it.
- [ ] 4.3 Cache the canonical hash for an unchanged state and the applied-id
  index in the slot; compute the hash once per state transition. The hardening
  hash-equivalence and idempotency tests pass unchanged.
- [ ] 4.4 Record a per-phase profile (parse, validate, clone, handler, effects,
  limits, serialize), including a sequential apply of the ADR workload, in the
  register before and after 4.1-4.3.

## 5. Differential

- [ ] 5.1 Compare per command: the handle response `result` subtree bytes equal
  the stateless `result` subtree bytes; the handle response has no `state` key;
  `export_state` bytes equal the stateless `state` sub-object bytes.
- [ ] 5.2 A rejected command leaves the exported state and the ledger
  unchanged.
- [ ] 5.3 Run the existing hardening corpus and the legacy journal through the
  handle path with identical exports.

## 6. Measurement

- [ ] 6.1 Add the handle workload to `benchmarks/engine-migration/measure.ts`:
  open once outside the measured region, measure apply, preview and idempotent
  reuse, export once after.
- [ ] 6.2 Report the handle rows beside the stateless rows. Only handle rows
  gate cutover; stateless rows stay as conformance diagnostics with their
  values unchanged.
- [ ] 6.3 Add an end-to-end row (apply + export + JS parse + storage write) with
  no budget, so the store cost is visible.
- [ ] 6.4 Re-run the ADR matrix on this host and record apply, preview,
  idempotent, replay, legacy journal and allocated WASM memory in the register.

## 7. Query and projection surface (Phase 7)

- [ ] 7.1 Add `query_on_handle` for the read-model queries when Phase 7
  implements them.
- [ ] 7.2 Add `public_projection_on_handle` and
  `player_projection_on_handle` with the same privacy rules.
- [ ] 7.3 Extend the differential and the lifecycle tests to the queries and
  projections.

## 8. Gates

- [ ] 8.1 `cargo test --workspace --locked`, the wasm32 tests, clippy, fmt,
  `npm run verify`, `node scripts/openspec-check.ts` and
  `openspec validate --changes --strict`.
- [ ] 8.2 Record the budget verdict and the independent review in the register
  and plan. No budget value changes.

## Evidence

- RED: the stateless boundary exceeds the ADR 0006 budgets on the ADR workload
  (112,695 bytes, 501 applied records): apply 5.668 ms p95 (budget 1.50),
  preview 0.347 ms (0.15), idempotent reuse 0.597 ms (0.02); native apply is
  4.856 ms, so the domain path also exceeds the apply budget. Recorded by the
  Slice 3 register update in PR #547.
- GREEN: ADR 0006 Amendment 1 is accepted and this package passes
  `openspec validate --changes --strict` and `node scripts/openspec-check.ts`;
  behavior evidence is added per task, starting with the handle tests and the
  domain fast-path profile.
