## ADDED Requirements

### Requirement: Command journal records fail closed

Every journal entry and applied record SHALL carry a non-empty id and type, an
object payload where applicable, a non-empty timestamp and an accepted ruleset
identity. An applied record SHALL also carry a non-empty fingerprint or a
32-hex identity; when both are present they SHALL agree. A malformed record
SHALL reject the whole journal or ledger before mutation. Type-only idempotency
SHALL NOT be accepted.

**Source**: Issue #535; WASM Audit findings F-06, F-07 and F-08; PGAME R1 and R2
**Tests**: `crates/grimoria-domain/tests/persistence.rs`

#### Scenario: Missing ledger key

- **WHEN** an applied record has neither a fingerprint nor an identity
- **THEN** the command is rejected before mutation and is not idempotent

#### Scenario: Malformed journal entry

- **WHEN** the first journal entry is malformed and a later entry is valid
- **THEN** the journal is rejected and the later command is not applied

### Requirement: Replay keeps the accepted ledger and limit contract

Replay SHALL keep every applied record and its identity, SHALL derive each
command's seed from that command's own canonical pre-command state, and SHALL
reject a journal when an intermediate or final state exceeds the accepted limits
without mutating the input state. A duplicate id SHALL keep the stored-command
idempotency and conflict contract.

**Source**: Issue #535; WASM Audit findings F-01, F-02 and N-01
**Tests**: `crates/grimoria-domain/tests/persistence.rs`, `crates/grimoria-domain/src/command.rs`

#### Scenario: Intermediate state over the limit

- **WHEN** a replay entry produces a state above the accepted limit
- **THEN** the journal is rejected with the limit contract and the input state is unchanged

#### Scenario: Large applied ledger

- **WHEN** a journal has 1,000 applied records
- **THEN** replay meets the ADR 0006 1,000-entry budget and returns the same state, journal and ledger bytes as the per-command derivation

### Requirement: Unsupported identities cannot bypass validation

A graph identity outside the supported collation set SHALL reject the command
path before a stored-id retry can return an idempotent result. Diagnostic
inspection SHALL remain read-only.

**Source**: Issue #535; WASM Audit findings F-12 and N-04
**Tests**: `crates/grimoria-domain/tests/persistence.rs`

#### Scenario: Stored command on an unsupported graph

- **WHEN** a state has an unsupported effect identity and a matching stored command
- **THEN** the command is rejected as unsupported and the state is unchanged
