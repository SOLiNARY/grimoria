# Tasks

## 0. Owner review gate

- [x] 0.1 Owner reviews `docs/audits/engine-hardening/register.md`, this
  package, the prioritized plan and the baseline evidence.
- [x] 0.2 Owner confirms the decisions in `design.md`: cycle policy,
  projection ownership, gameplay-defect disposition, fixed ADR budgets and the
  H4/M13/M15 pinned-source decisions.
- [x] 0.3 No hardening source edit starts before 0.1 and 0.2.

## 1. Baseline

- [ ] 1.1 Record `origin/dev` `e8b2209` and the hardening worktree HEAD.
- [ ] 1.2 Run `cargo test --workspace --locked`, `cargo clippy --workspace
  --all-targets -- -D warnings` and `cargo fmt --all --check`.
- [ ] 1.3 Run `npm run verify`; record every failure and whether it reproduces
  on the unmodified baseline.
- [ ] 1.4 Run `node scripts/openspec-check.ts` and `openspec validate --changes
  --strict`.
- [ ] 1.5 Run the full `benchmarks/engine-migration/run-all.ts` matrix and
  `adr.ts` on this host. Record every ADR row, unsupported rows and `UNVERIFIED`
  rows in the original units.
- [ ] 1.6 Reproduce the committed 18-entry journal failure and record the exact
  entry, command, payload, ruleset, error code and reason.
- [ ] 1.7 Write `docs/audits/engine-hardening/baseline.md` from the actual
  output. Do not copy another host's numbers.

## 2. Shared command kernel (Workstream 1)

- [x] 2.1 Keep the operation-specific precedence matrix. Do not replace it with
  a universal order.
- [x] 2.2 Keep `prepare` and `prepare_envelope` as explicit policies until one
  implementation reproduces both accepted orders.
- [x] 2.3 Keep the `setNotes` apply payload-first path and the non-`setNotes`
  envelope-first path, including the stored-id-before-payload check.
- [x] 2.4 Add matrix tests for every operation and the Phase 5 envelope
  regressions.
- [x] 2.5 Separate structural validation, unsupported-domain-state validation,
  diagnostic inspection and execution preconditions. `lifecycle_check` and
  `invariants_check` report without executing or mutating.
- [x] 2.6 Keep the generic rejection and choice atomicity contract. Record the
  commands exercised by native, WASM and differential suites and list uncovered
  cases; do not claim exhaustive per-command coverage.
- [x] 2.7 Prove deterministic per-command context, id suffix and event order
  across preview, apply and replay.
- [x] 2.8 Prove WTF-16 identity and serialization equality for ids, hashes,
  fingerprints, ledger keys and effect keys.
- [x] 2.9 Fix N-04 and N-05. F-02, F-06, F-07, F-08, R1, R2 and R7 move to
  Slice 2.
- [x] 2.10 Enforce N-03 before stored-id idempotency and conflict in validate,
  preview, apply and replay. Do not add a cycle-repair command.
- [x] 2.11 Reject non-object effects and missing, non-string, empty or duplicate
  effect ids before graph construction; keep WTF-16 identities distinct.

## 3. Persistence and security (Workstream 2)

- [x] 3.1 Reject `journal.base` that is neither an object nor `null`; reject
  malformed entries before mutation.
- [x] 3.2 Require a valid fingerprint or 32-hex identity on every journal and
  applied record; remove type-only idempotency after the released-save proof.
- [x] 3.3 Use own-property checks and safe maps. Preserve legitimate unknown
  fields. Keep prototype-sensitive keys as own data.
- [x] 3.4 Select parser, byte, node, entry, effect and replay limits from
  measured workloads, compatibility evidence and bounded adversarial tests.
- [x] 3.5 Enforce unsupported-state parity across command and execution queries,
  including deferred/Pukka and `roleId: 42`.
- [x] 3.6 Add the 15-version fixture and the released-save corpus gate. Keep
  historical fingerprint/identity acceptance.
- [x] 3.7 Add the R7 replay checks: journal integrity, ledger identity,
  fingerprint presence, idempotency and canonical state, separately.
- [x] 3.8 Replay the committed 18-entry journal. Fix the `claimSeat` name
  regression without rewriting the fixture.
- [x] 3.9 Keep all 15 ruleset identities, `pg.game.v4`, command identities and
  public wire contracts unchanged.
- [x] 3.10 Clamp the test-only kernel exports with `u32::MAX` boundary tests.
- [x] 3.11 Verify F-12: bounded diagnostics, no notes, roles or player names on
  diagnostic surfaces.
- [x] 3.12 Fix PGAME-M1 with `fileURLToPath` so the wire tests pass on Windows
  without a duplicated drive prefix.
- [x] 3.13 Replay the three committed TB saves to exact canonical state, journal
  order and ledger envelope. Preserve the absent `jugglers` ledger, the
  `skipStep` reason note and the sober zero-information shape without rewriting
  a fixture.

## 4. Performance (Workstream 3)

- [x] 4.1 Profile replay before the change; identify clone, hash and ledger
  costs.
- [x] 4.2 Replay with one mutable draft and indexed ledger lookup. Each entry
  keeps its own seed from its own canonical pre-command state. Do not add a
  whole-replay canonical hash.
- [x] 4.3 Prove any incremental hash, cache or copy-on-write equals the
  per-command derivation; compare ids, PRNG outputs, events, journal and ledger.
- [x] 4.4 Profile the effect graph; replace repeated resolution with one cached
  adjacency/topological pass and a measured effect bound.
- [x] 4.5 Replace cascade `sort_by`/`remove(0)` and per-comparison allocations
  with a heap/ordered set and precomputed collation keys.
- [x] 4.6 Remove redundant UTF-16 conversions on identity and collation paths.
- [x] 4.7 Rerun the same host matrix after each major optimization. Report
  deltas separately from the immutable baseline.
- [ ] 4.8 Meet ADR 0006 budgets without changing any budget value. The
  2026-12-02 owner decision (ADR 0006 Amendment 1) supersedes the
  parsed-state-handle ban; the handle implementation is
  `openspec/changes/rust-engine-handle/`. The stateless rows measured on
  2026-12-02 remain blockers until the handle path is measured.

## 5. Verification (Workstream 4)

- [ ] 5.1 Keep every Phase 0-5 regression test; prove no test was weakened or
  re-pinned.
- [ ] 5.2 Add one minimized fixture and one failing regression test per corrected
  finding.
- [ ] 5.3 Integrate the independent conformance corpus with its published
  12-file, 145-case, 217-step, 95-rule-id, 62/6/13/8/56 classification. Keep
  ambiguous cases separate from confirmed divergences.
- [ ] 5.4 Run native Rust and compiled WASM on the same vectors.
- [ ] 5.5 Verify rejection atomicity, historical replay, idempotency and
  deterministic output.
- [ ] 5.6 Expand the targeted mutation gate to the validator, limits, replay and
  effect graph; keep the honest kill classification.
- [ ] 5.7 Record the final matrix and state actual, unsupported and unverified
  results separately.
- [ ] 5.8 Schedule and verify CONF-CLASS and PGAME-M2.
- [ ] 5.9 Prove every `fix-5h` and `verify-5h` finding appears in the plan and
  this task list.

### Schedule trace

- 2.9: N-04, N-05
- 3.1: F-06, F-08
- 3.2: F-07, R1, R2
- 3.3: F-04, F-05, R4
- 3.4: F-02, F-09
- 3.6: R3, R5, R6, R9
- 3.7: R7
- 3.8: R8, BENCH-05
- 3.10: F-03
- 3.11: F-12
- 3.12: PGAME-M1
- 4.2-4.8: F-01, N-01, N-02, BENCH-01, BENCH-02, BENCH-03, BENCH-04, BENCH-06, BENCH-07
- 5.3, 5.8: CONF-CLASS, PGAME-M2
- 6.3: PGAME-M3


## 6. Evidence and review

- [ ] 6.1 Run `cargo test --workspace`, wasm32 tests, clippy, fmt and
  `npm run verify`.
- [ ] 6.2 Run strict OpenSpec validation and `node scripts/openspec-check.ts`.
- [ ] 6.3 Run release wasm32 parity (PGAME-M3).
- [ ] 6.4 Record Phase 5H correctness acceptance separately from production
  cutover acceptance.
- [ ] 6.5 Record RED and GREEN commands for every behavioural fix.
- [ ] 6.6 Open the PR body with `Risk: R3`, the issue, evidence lines and the
  finding-to-test trace.
- [ ] 6.7 Independent review until every acceptance criterion is met. Do not
  merge.

## Evidence

- RED: baseline `e8b2209` reproduces the register findings; the committed
  18-entry journal fails at entry `zero-3` (`claimSeat`, payload
  `{ "playerId": "1" }`, ruleset `tb-bmr-snv-2026-11-16`) with
  `Unknown or wrong field 'name' in claimSeat: expected string.`; the ADR 0006
  apply, preview, idempotent, 1,000-entry replay and WASM memory rows fail;
  `npm run verify` stops on the pre-existing Windows path and symlink failures
  recorded in `baseline.md`.
- GREEN: Slice 1 (2026-12-01) has two explicit envelope policies, separate
  structural/unsupported/diagnostic stages, one graph per execution query,
  effect identity validation, fail-closed cycles before stored-id replay and
  preserved per-command seeds.
  `cargo test -p grimoria-domain` 99 passed; `cargo test --workspace --locked`
  130 passed; `cargo test -p grimoria-wasm --target wasm32-unknown-unknown`
  12 passed; `node scripts/effects-differential.ts` 9,366 checks passed;
  `node scripts/rust-kernel-mutation.ts` 25/25 killed; clippy and fmt are clean.
  No historical-save rejection or performance change is included.
- NOT RUN locally: `scripts/set-notes-differential.ts` and
  `scripts/kernel-parity.ts` are blocked by PGAME-M1 on Windows; CI runs them.
- Gate update: `scripts/effects-differential.ts` expects the approved
  `CYCLIC_EFFECT_DEPENDENCY` error for cyclic execution queries. The check count
  is unchanged.
- Mutation update: the lifecycle probe now disconnects the shared lifecycle call
  in `run_draft` and targets `invalid_drafts_are_rejected_by_the_shared_lifecycle`;
  the identity probe targets the required `id` guard.
- GREEN (Slice 2, 2026-12-01): persistence and security. The released-save
  corpus has eight committed saves with exact blob/release provenance; the
  three TB saves replay in Rust and five BMR/S&V saves are out of scope. Seven
  ruleset identities have a released save and eight are identity vectors; all
  15 prepare and replay. The 18-entry journal replays unchanged. Ledger keys,
  identity/fingerprint consistency, journal shape, type-only rejection,
  prototype ids, resource limits, unsupported graph identities and diagnostic
  privacy have regression tests.
  `cargo test --workspace --locked` 146 passed;
  `cargo test -p grimoria-domain --test persistence` 14 passed;
  `cargo test -p grimoria-wasm --target wasm32-unknown-unknown` not run on this
  host (no WASM runner); CI runs it;
  `node --test src/core/engine/persistence-corpus.test.ts` 4 passed;
  differentials 52/120/9,366 checks; mutation 29/29 killed.
- Slice 2 replay parity: the three committed TB saves replay to the same
  canonical gameplay state, journal entry order and ledger identity envelope.
  The fixes are: an absent `jugglers` ledger stays absent through `setRoster`;
  `skipStep` writes the supplied reason note, `noteKey` and `noteVars` and
  clears the Mathematician abnormal list; a sober zero answer stays the minimal
  `{ kind, zero, text }` record. No fixture was rewritten.
- Slice 2 corpus: `fixtures/persistence/released-saves.json` and
  `fixtures/persistence/ruleset-versions.json`.
- Gateway fix: PGAME-M1 uses `fileURLToPath`; setNotes, kernel and wire Windows
  paths no longer duplicate the drive prefix.
- GREEN (Slice 3): replay indexing, in-place ledger/journal records, parse-free
  structural limit checks, one player index per effect graph and a keyed-heap
  cascade. Native effect chain 500 p95 20.42 ms to 11.62 ms.
- GREEN (replay working ledger, owner-approved 2026-12-02): native 1,000-entry
  replay 4,940 ms to 346 ms median / 359 ms p95 against the 1,200 ms budget;
  10,000 entries 4,092 ms; final state, journal and applied bytes identical.
  `cargo test --workspace --locked` 152 passed; clippy and fmt clean.
  `BENCH-01`-`BENCH-03`, `BENCH-05` and `BENCH-06` remain open.
- Slice 4-5 remain open.
