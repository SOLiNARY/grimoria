# Spec Delta

## ADDED Requirements

### Requirement: Released saves stay loadable without the migration

The save format SHALL stay the released schema v4 with no migration and no new
required field. Every save written by a released version SHALL load, validate
and replay to its canonical state under the TypeScript engine, and the engine
SHALL NOT require a WASM asset or an engine preference to read it.

**Source**: Owner decision 2026-12-04, epic #535; `SPEC.md` "State v4"
**Tests**: `src/core/engine/persistence-corpus.test.ts`, `src/entry/store.test.ts`

#### Scenario: Corpus replay

- **WHEN** the released-save corpus is replayed
- **THEN** each save keeps its pinned git blob and rebuilds the same canonical
  state from its journal

#### Scenario: Ruleset coverage

- **WHEN** the corpus ruleset list is compared with the engine
- **THEN** both name the same accepted ruleset versions and no unreleased version
