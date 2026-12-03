# Phase 5H prioritized implementation plan

Baseline: `origin/dev` `e8b2209`. Register:
`docs/audits/engine-hardening/register.md`. Precedence:
`docs/audits/engine-hardening/precedence-matrix.md`. OpenSpec:
`openspec/changes/rust-engine-hardening/`.

## Gate 0 — owner review (authorized 2026-12-01)

The owner accepted the plan and authorized Slice 1 on 2026-12-01. The migration
goal authorized Slices 2-5 on 2026-12-02. The decisions are recorded in
`design.md` and ADR 0007; each slice status below records its own acceptance.

## Slice 1 — one implementation, explicit policies (P1)

Goal: separate structural validation, unsupported-domain-state validation,
diagnostic inspection and execution preconditions. Preserve every accepted
operation order.

1. Implement the operation-specific matrix. Keep `prepare` and
   `prepare_envelope` as explicit policies until one implementation reproduces
   both orders.
2. Keep the `setNotes` apply payload-first path; keep the non-`setNotes`
   envelope-first path; keep the stored-id check before payload domain
   validation for validate/preview/non-`setNotes` apply.
3. Add the matrix tests and the Phase 5 envelope regressions.
4. Route execution queries through structural -> unsupported-domain -> one
   effect graph. Reject non-object effects and missing, non-string, empty or
   duplicate effect ids before graph construction. Keep diagnostic inspection
   read-only.
5. Check the cyclic precondition before stored-id idempotency and conflict in
   validate, preview, apply and replay. A command cannot repair a cycle.
6. Prove atomic rejection, WTF-16 identity and deterministic per-command
   context. Record covered atomicity cases and uncovered commands; do not claim
   exhaustive per-command coverage.

Schedule: N-03, N-04, N-05. Precedence, atomicity, per-command seed and
WTF-16 tests are Slice 1 evidence, not separate register rows.

Exit: the matrix tests and Phase 2/3 differential suites pass. The effect
differential's cyclic expectations are updated to the approved fail-closed
policy with the same check count.

Status (2026-12-01): implemented; targeted review corrections for effect
identity and stored-command cycle preconditions applied; Slice 1 corrections
accepted by independent review. Evidence is in the register and tasks.

## Slice 2 — persistence and security (P1)

Goal: reject corruption without losing legitimate history.

1. Validate journal, base, entries, fingerprints and identities.
2. Use own-property checks and safe maps. Keep legitimate unknown fields.
   Enable a prototype-key rejection only after released-save evidence.
3. Prove historical fingerprint/identity compatibility before removing legacy
   acceptance. Add the committed legacy journals, including the 18-entry
   `claimSeat` failure, to the corpus.
4. Apply measured limits selected from workloads, compatibility evidence and
   bounded adversarial tests.
5. Add the R7 replay checks separately.
6. Prove 15 ruleset identities and `pg.game.v4` round-trips.
7. Fix the PGAME-M1 Windows path handling.

Schedule: F-02, F-03, F-04, F-05, F-06, F-07, F-08, F-09, F-12, R1, R2, R3,
R4, R5, R6, R7, R8, R9, R10, PGAME-M1.

Exit: no released shape is rejected; the committed 18-entry journal replays; no
historical identity is pruned, repaired or overwritten.

Status (2026-12-01): implemented; pending independent acceptance review. The
corpus records eight released saves with exact provenance. Three TB saves replay
in Rust; five BMR/S&V saves are out of scope. Seven of 15 ruleset identities have
a released save and eight are identity vectors. Evidence is in the register and
tasks.

## Slice 3 — performance (P1)

Goal: remove super-linear work and repeated copies without changing output.

1. Profile replay and the effect graph on the baseline fixture.
2. Replay with one mutable draft, indexed ledger lookup and one journal pass.
   Each entry keeps its own seed from its own canonical pre-command state. No
   whole-replay canonical hash. Incremental hashing only after equivalence.
3. Effect graph with one cached adjacency/topological pass and a measured
   effect bound.
4. Cascade with a heap or ordered set and precomputed collation keys.
5. Remove redundant UTF-16 conversions and allocations.
6. Rerun the same-host matrix after each major step; report deltas separately
   from the immutable baseline.

Schedule: F-01, N-01, N-02, BENCH-01, BENCH-02, BENCH-03, BENCH-04, BENCH-05,
BENCH-06, BENCH-07.

Exit: each budget is met or remains an explicit blocker with measured evidence
and a remediation plan. No budget is relaxed.

Status (2026-12-02, WASM measured locally): `BENCH-04` and `BENCH-06` are met.
The owner-approved replay working-ledger split keeps the applied ledger and
journal outside the cloned draft; WASM 1,000-entry replay is 263 ms p95 (282 ms
native) against the 1,200 ms budget, with identical state, journal and ledger
bytes. The effect graph is 1.76x faster at 500 chained effects and the cascade
uses a keyed heap. `BENCH-01` (apply 5.668 ms WASM), `BENCH-02` (preview 0.347 ms
WASM) and `BENCH-03` (idempotent 0.597 ms WASM) remain failing on the full-state
boundary round-trip and validation cost; `BENCH-05` (legacy 18-entry journal,
14.19 ms WASM) remains failing at 2.4x budget. The measurements and remediation
are recorded in the register. `BENCH-06` passes at the 1,000-entry budget
workload; the 10,000-entry replay allocates 52.8 MB and is reported under
`BENCH-07`.

## Slice 4 — verification (P1)

Goal: every in-scope finding has a minimized regression test.

1. Add the fixtures and tests named in the register.
2. Run native Rust and compiled WASM on the same vectors.
3. Integrate the independent conformance corpus with the published 62/6/13/8/56
   classification; keep ambiguous cases separate.
4. Integrate all pre-existing Phase 0-5 tests; prove none was weakened.
5. Run `node scripts/engine-hardening-register.ts` and its test; the register
   count, disposition and schedule must reconcile.
6. Expand the targeted mutation gate.
7. Record actual, unsupported and unverified results separately.

Schedule: CONF-CLASS, PGAME-M2, all `fix-5h` fixtures.

Exit: all corrected findings have a regression test; the conformance corpus
keeps its confirmed divergences; new mutation probes have zero survivors.

## Slice 5 — evidence and gates (P2)

Goal: a reviewable R3 package without a production cutover.

1. Run `cargo test --workspace`, wasm32 tests, clippy, fmt and `npm run verify`.
2. Run strict OpenSpec and `openspec-check`.
3. Run release wasm32 parity (PGAME-M3).
4. Record Phase 5H correctness acceptance separately from cutover acceptance.
5. Keep `pg.engine=wasm` denied; record compatibility and budget gates as
   failing until they pass.
6. Independent review; no merge.

Schedule: PGAME-M3, PGAME-M2 verification, all evidence tasks.

## Browser proof (Phase 8)

A production Vite build never contains the engine asset. The release web asset
is built on demand by `npm run engine:build` (or `node scripts/build-engine-asset.ts`)
and the opt-in browser check builds the same asset into its private artifact:

    PG_ENGINE_PARITY=1 PG_BROWSER_CHECK=engine-parity node scripts/browser-check.ts

It opens the TypeScript-only app and asserts zero requests for `/engine/`, then
replays the conformance generator's committed stream through the real TypeScript
engine and the WASM engine from that asset, comparing every result and the full
serialized state. A divergence exits non-zero and prints digests only. The
default browser job has no Rust toolchain, so it skips the dual run and keeps
the zero-request assertion.

## In-scope schedule index

Every `fix-5h` and `verify-5h` row appears here. A row that is not listed is a
register defect.

| Finding | Disposition | Slice |
| --- | --- | --- |
| F-01 | fix-5h | 3 |
| F-02 | fix-5h | 2 |
| F-03 | fix-5h | 2 |
| F-04 | fix-5h | 2 |
| F-05 | fix-5h | 2 |
| F-06 | fix-5h | 2 |
| F-07 | fix-5h | 2 |
| F-08 | fix-5h | 2 |
| F-09 | fix-5h | 2 |
| F-12 | verify-5h | 2 |
| N-01 | fix-5h | 3 |
| N-02 | fix-5h | 3 |
| N-04 | fix-5h | 1 |
| N-05 | fix-5h | 1 |
| R1 | fix-5h | 2 |
| R2 | fix-5h | 2 |
| R3 | fix-5h | 2 |
| R4 | fix-5h | 2 |
| R5 | fix-5h | 2 |
| R6 | fix-5h | 2 |
| R7 | fix-5h | 2 |
| R8 | fix-5h | 2 |
| R9 | verify-5h | 2 |
| R10 | verify-5h | 2 |
| BENCH-01 | fix-5h | 3 |
| BENCH-02 | fix-5h | 3 |
| BENCH-03 | fix-5h | 3 |
| BENCH-04 | fix-5h | 3 |
| BENCH-05 | fix-5h | 3 |
| BENCH-06 | fix-5h | 3 |
| BENCH-07 | fix-5h | 3 |
| CONF-CLASS | verify-5h | 4 |
| PGAME-M1 | fix-5h | 2 |
| PGAME-M2 | verify-5h | 4 |
| PGAME-M3 | fix-5h | 5 |

## Dependency order

```text
Gate 0
  -> Slice 1 (policies, matrix, atomicity)
  -> Slice 2 (journal, ledger, limits, compatibility)
  -> Slice 3 (replay, effect graph, cascade)
  -> Slice 4 (fixtures, conformance, mutation)
  -> Slice 5 (release evidence, review)
```

Slices 1 and 2 share the implementation; one owner edits those files. Slice 3
may start on a scratch branch after Slice 1 but must rebase on Slice 2 before the
benchmark comparison. Slice 4 is the join.

## Owner decisions (authorized 2026-12-01)

1. Invalid cyclic execution states fail closed using the existing approved
   error contract. Read-only diagnostic inspection remains available.
2. Public/player projections remain Phase 7 scope.
3. Gameplay defects require separate, version-aware semantic remediation.
4. ADR 0006 budgets remain fixed.
5. H4, M13 and M15 remain pending individual pinned-source decisions.

## Acceptance gates

**Phase 5H correctness acceptance**: register and plan agree; every in-scope
finding has a test; the matrix and atomicity tests pass; the committed legacy
journals and released saves replay; native Rust and compiled WASM agree; no
gate is weakened.

**Production cutover acceptance**: every ADR row measured within budget,
retained memory and WASM initialization measured, projections and compatibility
manifest complete. A performance target that remains unmet is an explicit
blocker with measured evidence and a remediation plan. Unsupported and
`UNVERIFIED` rows are never counted as passed.

## Deferred work

- Gameplay AUDIT and CONF findings: Phase 5/6 with pinned sources.
- ROLE risks: Phase 6.
- WASM projection, selection, precache and late-install gates: Phase 7/8.
- Parsed-state handles, delta transport, save-format changes and wire changes:
  separate owner-approved ADR.
