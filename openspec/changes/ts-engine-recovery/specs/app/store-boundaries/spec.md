# Spec Delta

## ADDED Requirements

### Requirement: The store imports the core engine directly

The store SHALL import the command registry and the save codec from `core` and
SHALL accept no engine port, engine factory or engine-selection preference. The
composition root SHALL bind storage, preferences, clock, id and random sources
only.

**Source**: Owner decision 2026-12-04, epic #535; `docs/adr/0005-runtime-boundaries.md`
**Tests**: `scripts/engine-boundary.test.ts`, `src/application/store/create-game-store.test.ts`

#### Scenario: Store creation

- **WHEN** a store is created
- **THEN** it uses the core engine and `StorePorts` carries no engine field

#### Scenario: No engine asset

- **WHEN** the source tree and the package scripts are searched
- **THEN** no WASM asset, engine-selection preference or engine build script exists
