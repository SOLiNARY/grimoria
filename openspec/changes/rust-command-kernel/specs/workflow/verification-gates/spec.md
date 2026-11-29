## ADDED Requirements

### Requirement: Commands share one execution pipeline

Every registered command SHALL use one preparation, gating, draft execution,
result, event, ledger, journal and replay pipeline. A command spec SHALL contain
only payload validation, draft mutation, event derivation, lifecycle checks and
undoability. Unregistered command names SHALL fail as `command-unknown`.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/command.rs`

#### Scenario: Registered dispatch

- **WHEN** `setNotes` validates, previews or applies
- **THEN** all three paths execute the same registered spec and draft function

#### Scenario: Unknown command

- **WHEN** the type has no registered spec
- **THEN** the result is `command-unknown` and the state is unchanged

### Requirement: Draft execution is isolated

Validate, preview and apply SHALL execute on an isolated state clone. A spec
rejection or lifecycle failure SHALL leave the input state byte-identical. Only
a successful apply SHALL commit the clone.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/command.rs`

#### Scenario: Rejected mutation

- **WHEN** a spec mutates the draft and then rejects
- **THEN** the input state is unchanged

#### Scenario: Unsupported state

- **WHEN** the state has an unsupported notes or role shape
- **THEN** apply rejects with `unsupported-state` before mutation

### Requirement: Context is deterministic

The execution context SHALL carry the command id, canonical timestamp and seed,
and SHALL expose a seeded generator equal to the TypeScript Mulberry32 sequence.
Legacy hashing SHALL consume UTF-16 code units. Canonical state SHALL exclude
only documented volatile fields.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/kernel/context.rs`, `crates/grimoria-domain/src/kernel/canonical.rs`

#### Scenario: PRNG parity

- **WHEN** the generator is seeded with 12345
- **THEN** the first three values equal the TypeScript sequence

#### Scenario: Volatile fields

- **WHEN** canonical state serializes a saved journal and ledger
- **THEN** neither field contributes to the hash

### Requirement: Applied and journal records are spec-driven

The applied ledger and journal SHALL take their type and undoability from the
registered spec. Journal coalescing SHALL apply only to a non-undoable trailing
entry of the same command type. Replay SHALL accept only registered specs and
SHALL rebuild deterministically.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/command.rs`

#### Scenario: Idempotent reuse

- **WHEN** the same command id and identity apply twice
- **THEN** the second result is idempotent and the journal keeps one entry

#### Scenario: Repeated replay

- **WHEN** one journal replays twice
- **THEN** both states and event lists are equal

### Requirement: Dispatch is versioned

Native and WASM dispatch SHALL take an explicit wire version and SHALL reject a
version other than the pinned contract version with a contract-violation failure.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/command.rs`, `crates/grimoria-wasm/src/lib.rs`

#### Scenario: Wrong version

- **WHEN** dispatch receives a version other than 1
- **THEN** it returns the contract failure without executing the operation

### Requirement: Rust kernel mutations are detected

Targeted Rust mutations SHALL prove detection of a wrong fingerprint, mutation
on rejection, broken idempotency, journal corruption, non-deterministic replay
and wrong event derivation. TypeScript mutation probes SHALL NOT count as proof.

**Source**: Issue #535
**Tests**: `scripts/rust-kernel-mutation.ts`

#### Scenario: Mutation stays green

- **WHEN** a targeted test passes with an injected kernel mutation
- **THEN** the mutation script fails

### Requirement: Execution seeds use the historical derivation

The execution context SHALL derive its seed from the command id, the legacy
fingerprint and the canonical pre-command state. It SHALL NOT use the host
`seed` input for execution. Seed text SHALL be built from WTF-16 code units so a
lone-surrogate id hashes exactly as in TypeScript.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/kernel/context.rs`, `scripts/kernel-parity.ts`

#### Scenario: Lone-surrogate id

- **WHEN** the command id is one lone surrogate
- **THEN** the Rust, WASM and TypeScript execution seeds are equal

### Requirement: The context is mutable and exact

The context SHALL expose the historical ruleset version and mutable deterministic
PRNG and id suffix access. The suffix SHALL equal
`rng().toString(36).slice(2, 2 + length)`, including empty zero output and short
terminating fractions, without padding.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/kernel/context.rs`, `scripts/kernel-parity.ts`

#### Scenario: ID suffix

- **WHEN** a test-only handler draws PRNG values and suffixes in preview, apply and replay
- **THEN** all three runs are deterministic

### Requirement: Outcomes preserve complete result shapes

`CommandOutcome` SHALL support allowed, rejected and
`requires-storyteller-choice`. Allowed results SHALL preserve `result` and
`followUp` through validate, preview, applied records and idempotent reuse.
Rejections SHALL carry `status`, `id`, `type`, `reason`, a nullable `errorCode`
and `errors`; invariant failures SHALL use `invariant-violation`, the legacy
reason and the actual messages. Choice outcomes SHALL carry `id` and `type` and
SHALL NOT commit state, journal or the applied ledger.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/command.rs`

#### Scenario: Choice

- **WHEN** a test-only handler returns a choice after mutating its draft
- **THEN** apply reports id, type and the choice and leaves the committed state unchanged

#### Scenario: Follow-up reuse

- **WHEN** a command with a follow-up applies and then reuses its id
- **THEN** the applied record and idempotent result keep the follow-up

### Requirement: Reset history replaces the journal

A reset command SHALL replace the journal with the post-command state as its
base and no entries. Specs SHALL supply `resetHistory` and lifecycle/event hooks
without adding a second mutation pipeline.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/command.rs`

#### Scenario: Reset history

- **WHEN** a reset command applies over a non-empty journal
- **THEN** the journal base is the post-command state and entries are empty

### Requirement: All operations share one versioned boundary

Prepare, validate, preview, apply and replay SHALL route through one
versioned dispatch function. WASM SHALL expose a caller-supplied version and
operation discriminator while preserving the Phase 2 wrappers. A wrong version
or unknown discriminator SHALL fail with a contract violation.

**Source**: Issue #535
**Tests**: `crates/grimoria-wasm/src/lib.rs`, `scripts/kernel-parity.ts`

#### Scenario: Generic dispatch

- **WHEN** the caller passes `prepare_command` or `replay`
- **THEN** the same boundary executes it and returns the versioned result

### Requirement: Kernel parity compares direct oracle vectors

The parity harness SHALL preserve all 52 Phase 2 differential checks. It SHALL
compare canonical state, legacy hashes, execution seeds, PRNG sequences and id
suffixes against TypeScript and WASM, including a lone-surrogate id, short
fractions, exact rounding vectors and a one-million-value sweep for each
supported suffix length, plus a reproducible seeded command sequence. Mismatch
output SHALL use the privacy-safe path-and-digest comparator.

**Source**: Issue #535
**Tests**: `scripts/kernel-parity.ts`

#### Scenario: Injected sequence divergence

- **WHEN** the seeded sequence deliberately differs
- **THEN** the parity harness detects it after all positive checks

### Requirement: Parity CI runs positive and injected checks separately

Positive and injected-divergence parity runs SHALL execute independently in CI.
The positive run SHALL always compare replay; the injected run SHALL perform
every positive check before reporting detection.

**Source**: Issue #535
**Tests**: `.github/workflows/ci.yml`, `scripts/kernel-parity.ts`

#### Scenario: Positive replay

- **WHEN** the positive parity job runs
- **THEN** TypeScript and WASM replay outputs are compared

### Requirement: Mutation classification is honest

The mutation gate SHALL distinguish killed, survived, non-compiling and
infrastructure-failed mutants. It SHALL count only the exact expected compiled
test reporting failure, run locked Cargo with `--exact`, use deterministic
divergence and test that compilation, zero-test and unrelated-failure cases
cannot count as kills.

**Source**: Issue #535
**Tests**: `scripts/rust-kernel-mutation.ts`, `scripts/rust-kernel-mutation.test.ts`

#### Scenario: Compile failure

- **WHEN** a mutant does not compile
- **THEN** the gate reports non-compiling and does not count a kill

#### Scenario: Unrelated failure

- **WHEN** another test fails but the expected test passes
- **THEN** the gate reports an infrastructure failure

### Requirement: Applied ledger integrity fails closed

The applied ledger SHALL accept absent, null or an object. Present records SHALL
be objects with a non-empty string type; a present identity SHALL be 32
hexadecimal digits; present at, rulesetVersion and undoable fields SHALL have
their declared types. Malformed entries SHALL reject with `unsupported-state`
without mutation.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/command.rs`, `scripts/kernel-parity.ts`

#### Scenario: Null entry

- **WHEN** the applied ledger contains a null record
- **THEN** apply rejects and leaves the state unchanged

#### Scenario: Invalid identity

- **WHEN** an applied identity is not 32 hexadecimal digits
- **THEN** apply rejects with `unsupported-state`

#### Scenario: Matching malformed record

- **WHEN** a malformed record has the current command id and a matching identity
- **THEN** validate, preview and apply reject instead of returning idempotent

### Requirement: Phase 3 keeps the production boundary

Phase 3 SHALL NOT migrate character abilities, load WASM in production, change
TypeScript gameplay, change `pg.game.v4`, or cut over the engine. The pinned
rulesets, rules, roles, command discriminants, legacy error codes and engine
boundary contract SHALL remain unchanged.

**Source**: Issue #535
**Tests**: `npm run verify`, `scripts/engine-boundary.test.ts`

#### Scenario: Production import

- **WHEN** a production module imports the domain or a WASM asset
- **THEN** the boundary check fails
