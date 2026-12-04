# Spec Delta

## ADDED Requirements

### Requirement: One production rules engine

The shipped application SHALL run exactly one production rules engine, the
TypeScript engine. No build artifact, runtime switch, loader or save path SHALL
require a second engine, and an absent engine preference SHALL resolve to the
TypeScript engine.

**Source**: Owner decision 2026-12-04, epic #535; `docs/adr/0005-runtime-boundaries.md`
**Tests**: `scripts/engine-boundary.test.ts`, `src/application/store/create-game-store.test.ts`

#### Scenario: One engine in the source and the build

- **WHEN** the source tree and the package scripts are checked
- **THEN** no Cargo manifest, WASM asset, engine-selection preference or engine
  build script exists

#### Scenario: Released save

- **WHEN** a save written by a released version is loaded
- **THEN** the TypeScript engine validates it and replays its journal to the same
  canonical state
