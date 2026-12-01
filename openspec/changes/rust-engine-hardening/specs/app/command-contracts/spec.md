## ADDED Requirements

### Requirement: Validation surfaces are separate

Structural validation, unsupported-domain-state validation, diagnostic
inspection and execution preconditions SHALL be separate concerns. One
implementation MAY serve them through explicit per-operation policies. The
operation-specific precedence SHALL follow
`docs/audits/engine-hardening/precedence-matrix.md`. Execution queries SHALL
reject structural and unsupported-semantics states; invariant checking remains
on the command path and in diagnostic inspection.

**Source**: Issue #535; WASM Audit findings N-04 and N-05
**Tests**: `crates/grimoria-domain/src/command.rs`, `crates/grimoria-wasm/tests/command.rs`

#### Scenario: Command and query agree on execution

- **WHEN** a state carries a deferred Pukka, Vigormortis, Witch or madness effect
- **THEN** command execution and every effect query reject it consistently

#### Scenario: Diagnostics inspect

- **WHEN** `lifecycle_check` or `invariants_check` receives an invalid state
- **THEN** it reports the structural, invariant or cycle problem and does not mutate or execute a command

#### Scenario: Non-string role

- **WHEN** a player `roleId` is a number
- **THEN** every execution surface rejects the state and no surface reports an empty invariant list

#### Scenario: Malformed effect identity

- **WHEN** an effect is not an object, lacks `id`, has a non-string or empty `id`, or repeats another `id`
- **THEN** every execution query and command path rejects before graph construction and reports `unsupported-state`

#### Scenario: WTF-16 effect identities

- **WHEN** two effects use distinct lone-surrogate or supplementary identities
- **THEN** structural validation accepts them and duplicate detection does not collide

#### Scenario: Cyclic stored command

- **WHEN** a cyclic state carries a stored command with a matching or conflicting stored identity
- **THEN** validate, preview and apply return the approved cyclic error before idempotency or conflict, and the state is unchanged

#### Scenario: Cyclic repair attempt

- **WHEN** a command would remove an existing cycle
- **THEN** the cyclic precondition rejects it before the handler runs; no repair command is added

### Requirement: Operation-specific precedence is preserved

Validation precedence SHALL be operation-specific and SHALL follow the accepted
compatibility matrix. `prepare` SHALL keep type, payload shape, payload fields,
id, timestamp and ruleset identity. `apply` for `setNotes` SHALL keep
payload-first precedence. `validate`, `preview` and non-`setNotes` apply SHALL
keep their envelope-first path and stored-id check. The `setNotes` rejection
messages, the prepare behavior and the Phase 2, Phase 3 and Phase 5 differential
suites SHALL remain unchanged.

**Source**: Issue #535; Phase 3 and Phase 5 command kernel contracts
**Tests**: `docs/audits/engine-hardening/precedence-matrix.md`, `scripts/set-notes-differential.ts`, `scripts/tb-differential.ts`, `crates/grimoria-domain/src/command.rs`

#### Scenario: setNotes payload before id

- **WHEN** a `setNotes` command has a malformed payload and a missing id
- **THEN** the result uses the payload rejection the historical path returned

#### Scenario: Non-setNotes envelope before conflict

- **WHEN** a non-`setNotes` command reuses an id with a changed domain payload
- **THEN** the result is `command-id-conflict` before the payload domain error

#### Scenario: Phase 5 envelope regressions

- **WHEN** the Phase 5 envelope cases run
- **THEN** unknown type, invalid timestamp, unsupported version and invalid payload type keep their exact codes and rejection atomicity

### Requirement: Rejections and choices are atomic

Validate, preview and apply SHALL execute on an isolated draft. A rejected or
`requires-storyteller-choice` result SHALL leave the input state, journal,
applied ledger, log and corrections byte-identical. Only an allowed result
SHALL commit.

**Source**: Issue #535; WASM Audit finding F-01
**Tests**: `crates/grimoria-domain/src/command.rs`, `crates/grimoria-wasm/tests/command.rs`

#### Scenario: Rejected mutation

- **WHEN** a registered command mutates its draft and then rejects
- **THEN** every input collection is unchanged

#### Scenario: Choice

- **WHEN** a command returns a Storyteller choice after a draft mutation
- **THEN** nothing is written and no ledger or journal record appears

### Requirement: Journal and ledger records fail closed

A journal SHALL be an object whose `base` is an object or `null` and whose
`entries` is an array of objects. Every entry and applied record SHALL carry a
non-empty type and a valid fingerprint or identity. A malformed record SHALL
reject the journal before mutation. Type-only idempotency and ledger pruning
SHALL NOT occur. Historical records SHALL NOT be silently repaired, discarded or
overwritten.

**Source**: Issue #535; WASM Audit findings F-06, F-07, F-08; PGAME R1 and R2
**Tests**: `crates/grimoria-domain/tests/persistence.rs`, `src/core/engine/persistence-corpus.test.ts`

#### Scenario: Non-object base

- **WHEN** `journal.base` is a number
- **THEN** apply rejects before mutation and replay rejects the journal

#### Scenario: Missing fingerprint

- **WHEN** a journal or applied record has no fingerprint and no identity
- **THEN** the command is not idempotent and the state is unchanged

#### Scenario: Malformed first entry

- **WHEN** the first journal entry is malformed and a later entry is valid
- **THEN** the journal is rejected and the later command is not applied

#### Scenario: Ledger growth limit

- **WHEN** a new mutation would exceed the applied-ledger limit
- **THEN** the mutation is rejected and every existing identity remains

#### Scenario: No silent repair

- **WHEN** a historical record shape is not understood
- **THEN** replay reports the exact entry and reason and does not rewrite the record

### Requirement: Resource limits precede commit

Aggregate input, state, command and input bytes, parser nodes, depth,
collection entries, journal entries, applied entries, effect count, cascade
items and replay operations SHALL be bounded. Each limit SHALL be selected from
a measured workload, compatibility evidence and a bounded adversarial test; a
round number is not evidence. The post-mutation state SHALL be checked before
commit. A failure SHALL leave the input unchanged and SHALL not introduce a new
public error code.

**Source**: Issue #535; WASM Audit findings F-02, F-03, F-09 and N-01
**Tests**: `crates/grimoria-domain/tests/persistence.rs`, `crates/grimoria-wasm/tests/command.rs`, `crates/grimoria-wire/src/json.rs`

#### Scenario: Ledger boundary

- **WHEN** applying one command would take the applied ledger past the measured limit
- **THEN** the command is rejected and the immediate response is parseable under the same limits

#### Scenario: Aggregate budget

- **WHEN** state, command and inputs together exceed the measured request budget
- **THEN** the request fails before any domain execution

### Requirement: Historical compatibility is proven before rejection

A stricter rejection SHALL NOT be enabled until the released-save corpus passes.
The corpus SHALL include `v0.1.1`, `v0.5.0`, `v0.13.0`, `v0.14.0`, the seven
committed v4 fixtures, the 15-version fixture and every committed legacy
journal. The committed fixtures SHALL NOT be rewritten to make a validator
pass. All 15 ruleset identities and `pg.game.v4` SHALL remain accepted for
their historical shapes.

**Source**: Issue #535; PGAME R1, R2, R4, R5 and R6; BENCH-05
**Tests**: `fixtures/persistence/released-saves.json`, `src/core/engine/persistence-corpus.test.ts`, `crates/grimoria-domain/tests/persistence.rs`, `src/application/store/create-game-store.test.ts`

#### Scenario: Released ledger

- **WHEN** a save written by `v0.1.1` with a full fingerprint or by `v0.5.0` with a compact identity is loaded
- **THEN** it validates and replays with its original identity

#### Scenario: Historical ruleset

- **WHEN** a journal entry carries any of the 15 identities
- **THEN** replay preserves the identity and its predicate behavior

#### Scenario: Historical claimSeat payload

- **WHEN** the committed 18-entry journal replays a `claimSeat` entry with only `playerId`
- **THEN** it replays without requiring a `name` field and without rewriting the entry

#### Scenario: Released fingerprint

- **WHEN** a released record uses the full legacy fingerprint or the compact identity
- **THEN** replay and idempotency accept it until the corpus proves removal safe

#### Scenario: Corrupt legacy key falls through

- **WHEN** `pg.game.v3` is corrupt and `pg.game.v2` is valid
- **THEN** the v2 game loads, the failed v3 key is reported, and both original keys remain on disk

#### Scenario: Non-reproducing import

- **WHEN** an imported save has a journal that does not reproduce its edited state
- **THEN** the import is rejected and the live state and disk are unchanged

### Requirement: Prototype-sensitive keys use own-property safety

Lookups SHALL use own-property checks and safe map representations so an
inherited name cannot satisfy a lookup or alter a prototype. Legitimate unknown
fields SHALL be preserved as data through import, export and replay.
Prototype-sensitive keys SHALL be rejected only when released-save evidence
shows no legitimate historical use; otherwise they SHALL be kept as own data or
encoded so canonical and wire identity agree. A blanket rejection is not
authorized by this change.

**Source**: Issue #535; WASM Audit findings F-04 and F-05; PGAME R4
**Tests**: `src/core/engine/commands.test.ts`, `crates/grimoria-domain/tests/persistence.rs`, `crates/grimoria-wasm/tests/command.rs`

#### Scenario: Own property

- **WHEN** a command id or state key is an inherited name
- **THEN** it does not satisfy an own-property lookup and does not change a prototype

#### Scenario: Legitimate unknown field

- **WHEN** a released save carries an unknown ordinary field
- **THEN** import, export and replay preserve it

#### Scenario: Prototype key evidence

- **WHEN** a prototype-named key appears in a released-save candidate
- **THEN** the corpus decides whether it is legitimate before any rejection rule is enabled

### Requirement: Identity remains WTF-16 and deterministic

Ids, fingerprints, ledger keys, effect keys, hashes and serialized text SHALL
preserve UTF-16 code units, including lone surrogates. Each command's execution
SHALL derive from its own id, fingerprint and canonical pre-command state;
timestamps, PRNG and id suffixes SHALL come from the supplied execution context.
Replay SHALL keep that per-command derivation and SHALL NOT replace it with one
whole-replay canonical hash. Incremental hashing is permitted only after
equivalence is demonstrated.

**Source**: Issue #535; ADR 0006 serialization contract
**Tests**: `scripts/kernel-parity.ts`, `crates/grimoria-wire/src/wtf16.rs`, `crates/grimoria-domain/src/kernel/context.rs`, `crates/grimoria-domain/src/command.rs`

#### Scenario: Lone surrogate id

- **WHEN** a command id contains one unpaired surrogate
- **THEN** Rust, WASM and TypeScript produce the same fingerprint, identity and execution seed

#### Scenario: Repeated replay

- **WHEN** one journal replays twice
- **THEN** state, event order, ledger and journal are identical

#### Scenario: Per-command seed

- **WHEN** a journal with several commands replays
- **THEN** each entry's id, PRNG outputs and events equal the single-command result for its own pre-command state

### Requirement: Public contracts stay unchanged

The change SHALL NOT alter `pg.game.v4`, the 15 ruleset identities, the 47
command discriminants, the 108 legacy error codes, the engine-boundary contract
or the production engine selection. No production module SHALL load WASM.

**Source**: Issue #535; ADR 0006; PGAME compatibility matrix
**Tests**: `scripts/engine-boundary.test.ts`, `scripts/check-types-policy.ts`, `npm run verify`

#### Scenario: Save round-trip

- **WHEN** a v4 save is exported and imported after the hardening change
- **THEN** its bytes and validation result are unchanged

#### Scenario: Production import

- **WHEN** a production module imports the Rust domain or a WASM asset
- **THEN** the boundary check fails
