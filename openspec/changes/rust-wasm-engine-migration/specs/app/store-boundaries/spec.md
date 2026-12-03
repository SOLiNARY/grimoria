## ADDED Requirements

### Requirement: The engine asset boundary stays outside the store

The WASM asset loader and its browser wiring SHALL live outside the game store.
The store SHALL receive a ready engine port and SHALL never fetch, verify,
cache or select an engine asset itself. The TypeScript-only boot path SHALL
request no engine manifest or asset. The service worker SHALL keep engine files
in a dedicated runtime cache, apart from the static precache.

**Source**: Issue #535
**Tests**: `src/application/engine/loader.test.ts`, `scripts/build-offline.test.ts`, `scripts/engine-asset-import.test.ts`

#### Scenario: Store boundary

- **WHEN** the game store is created
- **THEN** it uses the injected engine port and performs no engine fetch or asset cache write

#### Scenario: TypeScript-only boot

- **WHEN** no engine is selected
- **THEN** the application requests no engine manifest, glue or WebAssembly asset

#### Scenario: Offline after selection

- **WHEN** a verified engine asset was loaded once and the page is offline
- **THEN** the service worker serves the cached asset and a missing asset fails explicitly

### Requirement: The store consumes a ready engine port

The game store SHALL depend on an injected `EnginePort` for apply, preview,
validate and replay. The default SHALL be the TypeScript port. A WASM port
SHALL implement the same contract over the handle surface, and a failure SHALL
surface with no fallback and no partial state or write.

**Source**: Issue #535
**Tests**: `src/application/engine/wasm-port.test.ts`, `src/application/store/engine-port.test.ts`, `src/entry/engine.test.ts`

#### Scenario: Injected engine

- **WHEN** the store receives a port
- **THEN** dispatch, preview, validate and undo/redo replay route through it

#### Scenario: WASM failure

- **WHEN** a port operation fails
- **THEN** the error surfaces and the store writes no state or revision
