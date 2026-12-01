# Design

## Baseline and sources

- Baseline: `origin/dev` at `e8b2209bd2b75304cd6d04c814b92a0a1e157f3e`
  (`feat(engine): add the Trouble Brewing setup and night foundation`).
- Handoffs consolidated: BENCH, AUDIT, PGAME (R1-R10), ROLE, CONF, WASM Audit
  (F-01-F-12, N-01-N-05) and WASM Design.
- Register: `docs/audits/engine-hardening/register.md`.
- Baseline evidence: `docs/audits/engine-hardening/baseline.md`.
- Evidence classes stay separate: A = pinned official-rule expectation, B =
  TypeScript parity, C = Rust internal invariant, mutation and benchmark
  evidence. A passing B with a failing A means both engines are wrong. A passing
  A with a failing B is a deliberate divergence and needs an oracle-version
  record.

## Workstream 1: shared command kernel

Structural validation, unsupported-domain-state validation, diagnostic
inspection and execution preconditions are separate concerns. One shared
implementation MAY own them through explicit per-operation policies; it SHALL
NOT force every operation into one ordering.

The accepted operation-specific precedence is recorded in
`docs/audits/engine-hardening/precedence-matrix.md`. It preserves:

- the TypeScript and Rust `prepare` order: type, payload shape, payload fields,
  id, timestamp, ruleset identity;
- the `setNotes` apply path, which validates payload fields before id and
  timestamp;
- the non-`setNotes` validate/preview/apply envelope path, where id, type,
  payload shape, ruleset identity and timestamp precede the stored-id check;
- the Phase 5 envelope regressions and the exact historical rejection strings.

The current `prepare` / `prepare_envelope` split stays as two explicit policies
until one implementation can reproduce both orders. It is not replaced by a
single universal order.

`validate_state_surface` is only the unsupported-domain-state stage. It does not
own envelope order and is not called before the envelope at every entry point.
It runs where the matrix places U.

Rejection and `requires-storyteller-choice` execute on an isolated draft and
must leave the input state byte-identical. Only an `allowed` result commits.
The execution context remains the only source of time, PRNG and id suffix.

WTF-16 code units remain the identity unit for ids, hashes, fingerprints,
ledger keys and effect keys. No UTF-8 normalization, surrogate repair or
`String` conversion is added. Structural validation requires every effect to be
an object with a non-empty string `id`; duplicate effect ids reject before graph
construction. Legitimate lone-surrogate and supplementary identities remain
distinct.

## Workstream 2: persistence and security

### Shared validator

`validate_state_surface` validates the unsupported-domain-state stage:
`journal`, `applied`, `players`, `effects`, notes, winners and typed fields. It
does not replace structural parsing and does not run before the envelope.

Execution queries (`effect_graph`, `effect_active`, `active_effects`,
`is_impaired`, `soldier_safe`, `mayor_redirects`, `butler_master`,
`protection_for`) require structural validation, then the unsupported-domain
stage, then one graph resolution. A cyclic or deferred state fails closed with
the approved error contract. Validate, preview, apply and replay also check the
cyclic precondition before the stored-id idempotency and conflict paths, so a
stored command retry cannot bypass the cycle rejection. A command cannot repair
a cycle. Invariant checking stays on the command path and in diagnostic
inspection; a low-level query must still work on a structurally valid snapshot
whose catalog invariants are incomplete.

Diagnostic inspection (`lifecycle_check`, `invariants_check`) reports
structural, invariant and cycle problems without executing a command and
without mutating state. It is allowed to inspect an invalid state and return the
diagnostic; it is not an execution precondition. Deferred Vigormortis, Pukka,
Witch and madness states stay rejected for execution until their owning phase.
Unsupported graph identities also fail the command path before a stored-id retry
can return an idempotent result.

### Journal and ledger

- `journal` must be an object; `base` must be an object or `null`; `entries`
  must be an array of objects.
- A journal entry must carry a non-empty `id`, `type`, `at`, `rulesetVersion`
  from the accepted 15-version set, and an object `payload`.
- An applied record must carry a non-empty `type`, `at`, `rulesetVersion` and
  either a non-empty legacy `fingerprint` or a 32-hex `identity`. When both are
  present, the identity must match the fingerprint.
- A malformed record rejects the whole journal or ledger atomically. The replay
  scan never skips an entry and then applies a later command.
- Type-only matching no longer produces idempotency. The released-save corpus
  found no committed record without a fingerprint or identity.
- Replay verifies journal integrity, ledger identity, fingerprint presence,
  idempotency and canonical state separately. Canonical state equality alone is
  not acceptance.
- Historical command identities are never pruned. Ledger growth is bounded by
  a separate limit, not by deleting entries.
- A historical record is never silently repaired, discarded or overwritten. If
  a shape is not understood, replay reports the exact entry and reason.
- Legacy fingerprint and identity acceptance stays. The corpus proves no
  released shape is rejected by the stricter key rule.

### Resource limits

Limits are selected from measured workloads, compatibility evidence and bounded
adversarial tests. A limit is recorded with its workload, measurement and
failure mode; it is not invented from a round number.

Limits are checked before commit and after the draft mutation:

- aggregate request bytes: 16 MiB; the largest committed save is 61,170 bytes;
- draft state bytes: 4 MiB; the largest committed save is 61,170 bytes;
- response bytes: 32 MiB;
- kernel parity count: 100,000; suffix sweep count: 1,000,000; suffix length:
  64; the largest parity workload is 1,000,000 sweep items, 20 sequence items
  and length 8;
- journal entries, applied entries, effects, cascade items, parser nodes, depth
  and collection entries stay at the existing parser/vocabulary bounds.

The measured set covers the largest accepted released save, the largest
accepted committed journal and bounded adversarial inputs. A limit failure
leaves the input state unchanged and returns the existing structured failure
surface. No new public error code is introduced. The immediate `apply` response
must parse under the same `Limits` as its input.

### Prototype and identifier safety

Use own-property checks and safe map representations. Rust uses ordered data
vectors, never an inherited prototype. TypeScript reads `state.applied` with
`Object.hasOwn` and writes command ids with `Object.defineProperty`, so
`__proto__`, `constructor`, `toString` and `valueOf` are own data. Legitimate
unknown fields stay preserved as data; they are not dropped by import, export or
replay.

A prototype-sensitive key is rejected at a boundary only when released-save
evidence shows no legitimate historical use. The evidence gate is the same
released-save corpus used for stricter validation. `__proto__`, `constructor`
and `prototype` are handled per boundary: reject, encode or keep as an own data
property so the canonical identity and wire identity agree. A blanket rejection
is not introduced without that evidence.

### Compatibility policy

Before stricter rejection is enabled, prove the released-save corpus:
`v0.1.1` (fingerprint ledger), `v0.5.0` (identity ledger), `v0.13.0`,
`v0.14.0`, the committed v4 fixtures, the 15-version fixture and a normalized
released-game corpus. The committed legacy journals are part of the corpus and
are never rewritten to make a validator pass.

The Slice 2 corpus records eight committed saves with exact blob and release
provenance: three Trouble Brewing, four Bad Moon Rising and one Sects & Violets.
The Rust slice replays the three TB saves; the five BMR/S&V saves are reported as
out of scope, not as passes. Seven of the 15 ruleset identities have a committed
released save; eight are identity vectors without one and are reported
separately. All 15 prepare and replay under the shared kernel.

A genuinely released shape that fails the new validator is a blocker, not a
migration opportunity. Historical fingerprint and identity representations are
kept until their originating build and replay are proven. All 15 ruleset
identities and `pg.game.v4` stay unchanged.

The committed 18-entry legacy journal replays. `claimSeat` accepts the historical
payload without `name` and preserves the existing player name. The queue no
longer creates a passive Scarlet Woman night step and appends the versioned
demon-change step for the historical night succession. The fixture, payload,
fingerprint and identities are unchanged.

## Workstream 3: performance

Budgets are ADR 0006 exactly; this change does not modify them.

- Replay: one mutable draft, one rollback point, no per-entry full-state clone,
  no repeated journal clone, an indexed ledger lookup and one pass over the
  journal. Each entry keeps its own execution seed derived from that entry's
  canonical pre-command state. There is no whole-replay canonical hash.
  Incremental hashing, caching or copy-on-write is permitted only after
  equivalence with the per-command derivation is demonstrated. Observable
  state, deterministic ids, PRNG outputs, event order, command identities,
  journal bytes and ledger bytes stay equal.
- Effect graph: build one adjacency structure per resolution, reuse it for
  creation checks and probes, and replace repeated `resolve_at`/`topological`
  work with one topological pass plus a priority queue. Cap accepted effects.
- Cascade order: `BinaryHeap` or `BTreeSet` ready queue with precomputed
  `(priority, collation key)`; no `sort_by` inside the loop, no `remove(0)` and
  no four `Vec` allocations per comparison.
- UTF-16: avoid intermediate `String`/`Vec<u16>` conversions on identity paths;
  precompute collation keys once per item.
- Profile before and after each major optimization on the same host. Record
  median and p95 in the benchmark matrix. Unsupported workloads stay
  `UNVERIFIED`; they are not counted as passes.
- No parsed-state handles, delta transport or a new engine API without a
  separate owner-approved ADR. ADR 0006 Amendment 1 (2026-12-02) is that
  approval; the handle work lives in `rust-engine-handle` and is not part of
  this change's code.

### Replay working ledger (owner-approved 2026-12-02)

Replay keeps the growing applied ledger and journal entries in an internal
accumulator beside a lean gameplay state. Each command clones and serializes
only the gameplay state; the external `Value` state, its field order, journal
bytes and identities are materialized once at the end. Per-record serialized
length, node count, depth and largest collection are maintained incrementally,
so the intermediate and final limit checks reject exactly the states the
assembled state would reject. The working representation is not persisted and
does not change `pg.game.v4`, the ledger, validation or the wire contract. No
structural sharing inside `Value` is introduced.

### Benchmark contract

- Budgets use the exact ADR 0006 units: ms, MB and KB.
- Allocated WASM linear memory is reported separately from retained memory.
  Retained memory stays `UNVERIFIED` until a measurement exists.
- Startup is labelled `js-only`. WASM initialization (download, compile,
  instantiate, first call) stays `UNVERIFIED` until measured.
- Every ADR row is reported, including JSON serialization, export, import,
  clone, 18-entry replay, 1,000-entry replay, apply, preview, idempotent reuse,
  bundle and startup. A row with no measurement is `UNVERIFIED`, not a pass.
- The committed 18-entry journal failure is reproduced on the post-Phase-5
  engine and reported with the exact entry, command, payload, ruleset, error
  code and reason. It is not explained by an obsolete Phase 4 slice statement.
- A p95 value is the p95 of iterations within one run. A single-sample result is
  labelled as such; it is not a multi-run confidence interval.
- The immutable ADR baseline is preserved. Post-optimization results are
  reported as deltas on the same host and toolchain, never by overwriting the
  baseline with a better run.
- No budget is relaxed, no failing row is marked passed and no cutover-readiness
  claim is made.

## Workstream 4: verification

- Every Phase 0-5 regression test stays. No test is weakened, skipped or
  re-pinned to a defect.
- `scripts/engine-hardening-register.ts` derives the finding and disposition
  counts from the register tables and fails on count, schedule or plan drift.
- Every corrected finding gets a minimized fixture and a regression test that
  fails on the defect and passes on the fix.
- Native Rust and compiled WASM run the same vectors.
- Rejection atomicity, historical replay, idempotency and deterministic output
  are asserted separately.
- The independent conformance corpus is integrated with its pinned expected
  outcomes unchanged. Confirmed divergences stay failing until the owning phase
  corrects them; they are not classified as passes.
- Targeted mutation probes expand to cover the new validator, limits, replay and
  effect-graph fixes.
- The full benchmark matrix runs before and after each major optimization on the
  same host and toolchain. `docs/audits/engine-hardening/baseline.md` records
  actual measurements, unsupported rows and unverified rows separately.

## Non-goals and constraints

- No BMR or S&V migration.
- No silent historical gameplay change.
- No ambiguous official-rule decision.
- No save-format change.
- No public wire-contract change.
- No production engine selection or WASM cutover.
- No ADR budget change.
- No verification-gate weakening.
- No ledger pruning of historical command identities.
- No merge or release.

## Risks

| Risk | Handling |
| --- | --- |
| Stricter validation rejects a released save | Released-save corpus gate before activation; keep the shape accepted or defer the rule. |
| Performance work changes observable behavior | Byte-equal state, journal, applied, log, corrections, event order, ids and PRNG outputs. |
| A validation policy changes historical precedence | Operation-specific matrix tests plus the unchanged Phase 2/3/5 differential suites. |
| Prototype policy discards legitimate historical data | Own-property checks first; blanket rejection only after released-save evidence; unknown fields preserved. |
| Replay optimization changes a per-command seed | Compare each entry's deterministic ids, PRNG outputs and events, not only final state. |
| A benchmark row is reported as passed without measurement | `UNVERIFIED` stays explicit; allocated and retained memory are separate; no cutover claim. |
| Conformance expectations are rewritten to match defects | Expected outcomes cite pinned sources; divergence status is explicit; ambiguous cases stay separate. |
| Local checkout is stale | Work from the hardening worktree at `origin/dev` `e8b2209` or a verified descendant. |

## Owner decisions (authorized 2026-12-01)

1. Invalid cyclic execution states fail closed using the existing approved
   error contract. Read-only diagnostic inspection remains available.
2. Public/player projections remain Phase 7 scope.
3. Gameplay defects require separate, version-aware semantic remediation.
4. ADR 0006 budgets remain fixed.
5. H4, M13 and M15 remain pending individual pinned-source decisions.

## Acceptance gates

**Phase 5H correctness acceptance** requires the corrected register and plan to
agree; the operation-specific precedence matrix and atomicity tests to pass; the
committed historical journal and released-save corpus to replay; every corrected
finding to have a minimized regression test in native Rust and compiled WASM;
and the documentation, OpenSpec package and baseline to be consistent.

**Production cutover acceptance** is separate. It additionally requires every
ADR 0006 row measured within budget, retained memory and WASM initialization
measured, projections complete and the compatibility manifest complete. A
performance target that remains unmet stays an explicit blocker with measured
evidence and a remediation plan; it is not a Phase 5H correctness pass.
Unsupported and `UNVERIFIED` rows are never counted as passed.

