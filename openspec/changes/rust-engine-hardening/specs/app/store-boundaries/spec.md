## ADDED Requirements

### Requirement: Legacy fallback preserves originals

The store SHALL try the pre-v4 keys in priority order. A corrupt `pg.game.v3`
SHALL fall through to a valid `pg.game.v2`, the failed key SHALL be reported,
and both original values SHALL remain on disk. A successful migration SHALL
write the primary key once.

**Source**: Issue #535; PGAME R3
**Tests**: `src/application/store/create-game-store.test.ts`

#### Scenario: Corrupt v3 and valid v2

- **WHEN** `pg.game.v3` is corrupt and `pg.game.v2` is valid
- **THEN** the v2 game loads, the failed v3 key is reported, and both originals remain

### Requirement: Import verifies journal reproduction

An explicit import SHALL reject a save whose journal cannot reproduce the
imported canonical state. The live game and disk SHALL remain unchanged on
rejection.

**Source**: Issue #535; PGAME R8
**Tests**: `src/application/store/create-game-store.test.ts`

#### Scenario: Edited notes without a journal entry

- **WHEN** an exported save has edited notes and an unchanged journal
- **THEN** the import is rejected and no write occurs

### Requirement: Ledger keys are own data

Store and engine lookups SHALL use own-property access. A command id named
`__proto__`, `constructor`, `toString` or `valueOf` SHALL be stored as own data
and SHALL NOT change the ledger prototype.

**Source**: Issue #535; WASM Audit findings F-04 and F-05
**Tests**: `src/core/engine/commands.test.ts`

#### Scenario: Prototype-named command id

- **WHEN** a command id is `__proto__`, `constructor`, `toString` or `valueOf`
- **THEN** the ledger stores it as own data, a retry is idempotent, and the prototype is unchanged
