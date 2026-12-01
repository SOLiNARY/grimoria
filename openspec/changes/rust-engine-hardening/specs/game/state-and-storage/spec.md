## ADDED Requirements

### Requirement: Released saves are proven before stricter rejection

The released-save corpus SHALL record the exact blob and release provenance of
every committed save. The corpus SHALL include fingerprint-ledger and
identity-ledger records, the committed legacy journals and all 15 accepted
ruleset identities. No fixture SHALL be rewritten to make a validator pass.
The committed 18-entry journal SHALL replay, including historical `claimSeat`
payloads without `name`.

**Source**: Issue #535; PGAME R5 and R6; BENCH-05
**Tests**: `fixtures/persistence/released-saves.json`, `src/core/engine/persistence-corpus.test.ts`, `crates/grimoria-domain/tests/persistence.rs`

#### Scenario: Historical claimSeat payload

- **WHEN** the committed journal replays a `claimSeat` entry with only `playerId`
- **THEN** it replays without requiring a `name` field and preserves the existing name

#### Scenario: All ruleset identities

- **WHEN** the 15-version fixture runs
- **THEN** every identity prepares and replays without being merged or rewritten

### Requirement: Resource limits precede commit

The aggregate request, committed state, response and test-only kernel inputs
SHALL be bounded. The limits SHALL be selected from the released-save corpus,
the parity workload and bounded adversarial tests. The post-mutation state
SHALL be checked before commit, and the immediate response SHALL parse under
the accepted limits.

**Source**: Issue #535; WASM Audit findings F-02, F-03 and F-09
**Tests**: `crates/grimoria-domain/tests/persistence.rs`, `crates/grimoria-wasm/tests/command.rs`

#### Scenario: Aggregate request

- **WHEN** state, command and inputs exceed the aggregate request budget
- **THEN** the request fails before domain execution

#### Scenario: Extreme kernel parameter

- **WHEN** a test-only kernel export receives `u32::MAX`
- **THEN** it returns a structured limit failure without a large allocation
