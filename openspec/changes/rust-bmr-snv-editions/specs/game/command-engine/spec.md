## ADDED Requirements

### Requirement: The script definition is frozen in the save

A new game or a script change under the frozen-definition ruleset SHALL persist
the resolved script definition as an additive optional `scriptDefinition`
field. Older rulesets, imported saves without the field and unrelated commands
SHALL NOT populate it, and their canonical bytes SHALL stay unchanged.

**Source**: ADR 0008 §7, Issue #481
**Tests**: `crates/grimoria-domain/tests/frozen_definition.rs`,
`src/core/model/script-definition-freeze.test.ts`

#### Scenario: Field content

- **WHEN** a definition is written
- **THEN** it carries the id, name, edition, ruleset revision, registry revision,
  content revision, and each role's team, edition, oldid, night positions,
  setup capability and support

#### Scenario: Historical save

- **WHEN** a save without `scriptDefinition` is imported or replayed under its
  recorded ruleset
- **THEN** its canonical bytes are unchanged and no definition is added

#### Scenario: Malformed definition

- **WHEN** an import carries a malformed or inconsistent frozen definition
- **THEN** the import rejects instead of substituting live metadata

### Requirement: Replay reads the frozen definition

Replay and night-order resolution SHALL read the stored night positions, setup
teams and support from the frozen definition wherever it governs behavior. A
missing field SHALL fall back to the live registry; a malformed field SHALL NOT.

**Source**: ADR 0008 §7
**Tests**: `frozen_positions_govern_the_night_order`

#### Scenario: Registry drift

- **WHEN** the live registry differs from the stored definition
- **THEN** the stored positions and teams are used

### Requirement: The new ruleset keeps historical journals intact

The frozen-definition ruleset SHALL gate the Vigormortis neighbour choice, the
persistent Philosopher drunk, the impaired Cerenovus warning and the created
first-night wake. A journal recorded under an older ruleset SHALL replay the
behavior it recorded.

**Source**: ADR 0008 §7, Glossary r3168, Philosopher r2421, Vigormortis r3015,
Cerenovus r3048
**Tests**: old-ruleset replay guards in
`crates/grimoria-domain/src/tb/{vigormortis,philosopher,cerenovus,pithag}.rs`

#### Scenario: Older journal

- **WHEN** a step recorded under an older ruleset is replayed
- **THEN** the recorded behavior is reproduced and the canonical state matches
