## ADDED Requirements

### Requirement: Effects are lossless and typed

The kernel SHALL parse legacy effects into typed fields and SHALL serialize them
without changing unknown fields, order or UTF-16 units.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/effects.rs`

#### Scenario: Unknown effect field

- **WHEN** an effect carries an unknown legacy field
- **THEN** its serialized value is byte-identical to the input

### Requirement: Temporal and source validity is explicit

An effect SHALL start at its start cycle, expire at its expiry cycle, and remain
started forever without a start. Permanent effects SHALL ignore source
impairment; ordinary effects SHALL require a valid living source. On-death
drunk effects SHALL survive a dead source.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/effects.rs`, `scripts/effects-differential.ts`

#### Scenario: Future and expired effects

- **WHEN** an effect starts in a future cycle or expires at the current one
- **THEN** it is inactive

#### Scenario: Permanent effect

- **WHEN** an impaired source owns a permanent effect
- **THEN** the effect stays active

### Requirement: Poison and drunk dependencies resolve deterministically

The graph SHALL resolve impairing effects in dependency order, suspend a source
when another active effect impairs it, and return sorted active poison, active
drunk and impaired identities.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/effects.rs`, `scripts/effects-differential.ts`

#### Scenario: Later poison suspends an earlier effect

- **WHEN** a later poison targets the source of an earlier poison
- **THEN** the earlier effect is inactive and the later one is active

### Requirement: Effect and cascade cycles fail closed

A cyclic effect dependency or cascade SHALL return the sorted cycle identities
and SHALL NOT produce a partial resolution. The command pipeline SHALL reject the
whole draft.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/effects.rs`, `src/core/model/effect-graph.ts`

#### Scenario: Effect cycle

- **WHEN** two impairing effects depend on each other
- **THEN** the graph rejects with `CYCLIC_EFFECT_DEPENDENCY`

#### Scenario: Cascade cycle

- **WHEN** cascade items form an `after` cycle
- **THEN** the order rejects with `CYCLIC_CASCADE`

### Requirement: Protection predicates are shared

The kernel SHALL expose active poison, drunk, protection, Soldier, Mayor and
Butler predicates from the same resolved graph.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/effects.rs`

#### Scenario: Impaired protection source

- **WHEN** a protection source is poisoned
- **THEN** its protection is inactive

### Requirement: Cascade order follows the shared priorities

Events SHALL resolve by `death`, `on-death`, `delayed`, `conditional-wake`,
`impairment`, `win`, then by key, independent of insertion order.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/effects.rs`, `scripts/effects-differential.ts`

#### Scenario: Stable ties

- **WHEN** two events share a priority
- **THEN** their key order decides

### Requirement: Lifecycle and invariants reject atomically

The shared post-command hook SHALL run effect resolution and invariant checks on
the isolated draft. Any failure SHALL reject with `invariant-violation` and leave
state, journal and applied ledger unchanged.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/command.rs`, `scripts/effects-differential.ts`

#### Scenario: Effect failure

- **WHEN** the draft effect graph has a cycle
- **THEN** apply rejects without mutation

### Requirement: All historical rulesets dispatch explicitly

The kernel SHALL recognize all 15 runtime ruleset versions and SHALL reproduce
every predicate in `command-versions.ts`.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/rulesets.rs`, `scripts/effects-differential.ts`

#### Scenario: Legacy zero answer

- **WHEN** the version is the legacy or any-role-zero version
- **THEN** a zero answer is accepted for any role

### Requirement: Lifecycle is integrated into the command draft

The shared post-command hook SHALL run on every `run_draft` apply, resolve the
effect graph and invariant checker, and reject atomically. Implemented poison,
drunk and protection effects SHALL be accepted; Pukka and character-specific
mechanics SHALL remain explicitly rejected. Effect cycles SHALL keep
`CYCLIC_EFFECT_DEPENDENCY` and invariant failures `invariant-violation`, each
with the legacy reason and structured errors.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/command.rs`, `scripts/set-notes-differential.ts`, `scripts/effects-differential.ts`

#### Scenario: Cyclic draft

- **WHEN** a supported setNotes command runs on a cyclic effect state
- **THEN** apply rejects and state, journal and applied ledger are unchanged

#### Scenario: Pukka mechanics

- **WHEN** a Pukka effect is present
- **THEN** apply still rejects explicitly

### Requirement: Effect identities are lossless

Effect, player, source, target and cascade identities SHALL use native WTF-16
values without escaped-string encoding. A lone surrogate and the literal text
`\uD800` SHALL remain distinct; supplementary pairs SHALL round-trip. Invariant
and lifecycle error arrays SHALL preserve the same code units.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/effects.rs`, `scripts/effects-differential.ts`

#### Scenario: Lone surrogate

- **WHEN** an effect, player or cascade key contains a lone surrogate
- **THEN** the returned identity is unchanged

#### Scenario: Identity collision

- **WHEN** a lone surrogate and the literal text `\uD800` are both present
- **THEN** they remain distinct identities

#### Scenario: Predicate boundary

- **WHEN** effect lookup, impairment, protection, Soldier, Mayor or Butler
  queries use a lone-surrogate player or effect identifier
- **THEN** the predicate resolves by WTF-16 code units and WASM accepts a
  JSON-encoded identity

#### Scenario: Unsupported graph

- **WHEN** impairment, protection, Soldier, Mayor or Butler is queried on an
  unsupported effect graph
- **THEN** WASM returns `UNSUPPORTED_EFFECT_IDENTITY`
- **AND** a cyclic graph keeps its legacy successful predicate value

### Requirement: Collation is restricted to printable ASCII

Ordering SHALL use the pinned Node en-US order for printable ASCII
U+0020..U+007E. Primary weights SHALL compare before tertiary case. Cycle ids
SHALL use UTF-16 `sort()` order. The implementation SHALL NOT read the ambient
locale. Identities outside printable ASCII SHALL NOT be collated.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/effects.rs`, `scripts/effects-differential.ts`

#### Scenario: Multi-character ordering

- **WHEN** `Ab` and `ac`, or `a!` and `a.`, are compared
- **THEN** primary order decides before case

#### Scenario: Unsupported identity

- **WHEN** a cascade contains `à` and `á`, or combining-mark identities
- **THEN** ordering fails closed with `UNSUPPORTED_EFFECT_IDENTITY`


### Requirement: Deferred effect semantics are rejected before mutation

A state SHALL reject Vigormortis retention, Witch and madness semantics that are
deferred to character migration. Validation, preview and apply SHALL reject
before mutation, and replay SHALL reject a journal based on such a state. Pukka
rejection SHALL remain explicit.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/command.rs`, `scripts/effects-differential.ts`

#### Scenario: Deferred state

- **WHEN** a state contains `vigormortis: true`
- **THEN** validate, preview and apply reject without changing state
- **AND** replay reports failure

### Requirement: Journaled temporal transitions replay their result

A test-only journaled transition SHALL change temporal state and replay SHALL
reconstruct that resulting state from the journal base, not from an externally
modified snapshot or a second replay.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/command.rs`

#### Scenario: External snapshot

- **WHEN** the applied state's night number is changed externally before replay
- **THEN** replay restores the journaled transition result

### Requirement: One invariant checker and one ruleset registry

The kernel SHALL use one invariant implementation with the supported role
catalog, empty-script behavior, setup aggregation and oracle error ordering. It
SHALL use one construction-safe 15-version ruleset registry for preparation and
execution context.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/invariants.rs`, `crates/grimoria-domain/src/rulesets.rs`, `scripts/effects-differential.ts`

#### Scenario: Empty script

- **WHEN** the script has no roles
- **THEN** every player role is reported outside the script

### Requirement: Phase 4 keeps the production boundary

Phase 4 SHALL NOT migrate character abilities or scenarios, load WASM in
production, change TypeScript gameplay or the save format, or cut over the
engine. `setNotes` SHALL remain the only production-capable Rust command.

**Source**: Issue #535
**Tests**: `npm run verify`, `scripts/engine-boundary.test.ts`

#### Scenario: Production import

- **WHEN** a production module imports the effect kernel or a WASM asset
- **THEN** the boundary check fails
