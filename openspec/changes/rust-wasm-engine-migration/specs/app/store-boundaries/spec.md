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
**Tests**: `src/application/engine/wasm-port.test.ts`, `src/application/store/engine-port.test.ts`, `src/application/engine/mode.test.ts`

#### Scenario: Injected engine

- **WHEN** the store receives a port
- **THEN** dispatch, preview, validate and undo/redo replay route through it

#### Scenario: WASM failure

- **WHEN** a port operation fails
- **THEN** the error surfaces and the store writes no state or revision

### Requirement: Browser parity is proven for both engines

A browser harness SHALL load a built engine asset, replay a committed scenario
through the real TypeScript and WASM engines, and SHALL require byte-equal
results and states; divergence reports identifiers and digests only. A
TypeScript-only page SHALL request no engine asset. The parity module SHALL not
be part of the production entry graph.

**Source**: Issue #535
**Tests**: `scripts/browser-check.ts`, `src/test-support/engine-parity.ts`

#### Scenario: Engine parity

- **WHEN** the browser replays one scenario through both engines
- **THEN** every result envelope and the full serialized state are byte-equal

#### Scenario: TypeScript-only page

- **WHEN** the app loads without an engine selection
- **THEN** no engine manifest, glue or WebAssembly request occurs
