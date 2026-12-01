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

### Requirement: Unsupported identities cannot bypass validation

A graph identity outside the supported collation set SHALL reject the command
path before a stored-id retry can return an idempotent result. Diagnostic
inspection SHALL remain read-only.

**Source**: Issue #535; WASM Audit findings F-12 and N-04
**Tests**: `crates/grimoria-domain/tests/persistence.rs`

#### Scenario: Stored command on an unsupported graph

- **WHEN** a state has an unsupported effect identity and a matching stored command
- **THEN** the command is rejected as unsupported and the state is unchanged
