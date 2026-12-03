## ADDED Requirements

### Requirement: Phase 0 changes no runtime engine

The Phase 0 workspace and contracts SHALL NOT change the production engine,
storage, UI or saved-state contract. TypeScript SHALL remain the sole production
engine, and no production bundle SHALL load a WASM engine.

**Source**: Issue #535
**Tests**: `scripts/engine-boundary.test.ts`, `scripts/check-cargo-graph.test.ts`

#### Scenario: Production import graph

- **WHEN** Phase 0 is merged
- **THEN** no production module imports a Cargo crate and no WASM asset is
  requested by the application

#### Scenario: Saved state

- **WHEN** a `pg.game.v4` save is loaded after Phase 0
- **THEN** the TypeScript engine reads it exactly as before

### Requirement: The engine boundary is complete and machine-checked

`contracts/engine-boundary.json` SHALL inventory every callable engine export,
state query, read-model query, command, error code, historical ruleset and
projection needed by production. Tests SHALL derive the counts from the live
sources. After cutover, only the adapter MAY import the legacy TypeScript core
for rule computation.

**Source**: Issue #535
**Tests**: `scripts/engine-boundary.test.ts`

#### Scenario: Inventory drift

- **WHEN** a command, engine export or read-model query is added without the
  boundary
- **THEN** the boundary test fails

### Requirement: Command execution has explicit state input and output

`apply_command` SHALL receive a full state, command and deterministic inputs and
return `{result, state}`. The returned state SHALL be unchanged for `rejected`
and `requires-storyteller-choice`, and the committed draft for `allowed`.
`preview_command` SHALL return no state. TypeScript SHALL persist only an
`allowed` result.

**Source**: Issue #535
**Tests**: `scripts/engine-boundary.test.ts`

#### Scenario: Rejected command

- **WHEN** a command is rejected
- **THEN** the returned state equals the input state and no storage write occurs

#### Scenario: Preview isolation

- **WHEN** preview runs
- **THEN** no resulting state is exposed and the input is unchanged

### Requirement: Malformed input and engine lifecycle errors are explicit

Invalid JSON, invalid UTF-8, an unknown contract version or an oversized input
SHALL fail with `engine-contract-violation` before mutation. A failed
initialization SHALL use `engine-init-failed`; an operation before readiness or
after failure SHALL use `engine-unavailable`. No operation SHALL silently fall
back to another engine or write a partial result.

**Source**: Issue #535
**Tests**: `scripts/engine-boundary.test.ts`

#### Scenario: Malformed JSON

- **WHEN** the boundary receives malformed JSON
- **THEN** it returns `engine-contract-violation` and the saved state is unchanged

#### Scenario: Late WASM failure

- **WHEN** the engine fails after a command starts
- **THEN** no fallback runs, no partial state is saved and the error is surfaced

### Requirement: Serialization equality and lone surrogates are defined

The contract SHALL distinguish structural, canonical-byte and wire-byte
equality. It SHALL define ECMAScript UTF-16 code units, integer-like key order,
number formatting, absent-versus-null and ordered collections. Lone surrogates
SHALL be preserved as UTF-16 code units with `\uXXXX` wire escapes and committed
test vectors.

**Source**: Issue #535
**Tests**: `scripts/engine-boundary.test.ts`

#### Scenario: Unpaired surrogate

- **WHEN** text contains `\uD800` alone
- **THEN** the wire form preserves it and hashing uses one UTF-16 code unit

#### Scenario: Numeric object keys

- **WHEN** player ids `"1"` and `"10"` are serialized
- **THEN** key order follows ECMAScript integer-key order, not insertion order

### Requirement: Cargo dependencies follow one acyclic matrix

The workspace SHALL allow only `cli → conformance`, `conformance → domain,
wire`, `wasm → domain, wire`, `wire → domain`; every other edge, external
workspace dependency and cycle SHALL fail the graph check in verify and CI.

**Source**: Issue #535
**Tests**: `scripts/check-cargo-graph.test.ts`

#### Scenario: Extra edge

- **WHEN** `grimoria-domain` depends on `grimoria-wire`
- **THEN** the graph check fails

#### Scenario: Cycle

- **WHEN** two crates depend on each other
- **THEN** the graph check reports the cycle

### Requirement: The TypeScript baseline and budgets are reproducible

A committed harness SHALL measure command latency, preview, export/import,
JSON serialization overhead, small and 1,000-entry replay, clone, optional
GC-controlled memory, bundled size and optional startup. The committed baseline
SHALL record environment and iterations; budgets SHALL be expressed in ADR 0006.

**Source**: Issue #535
**Tests**: `docs/audits/engine-baseline.json`, `scripts/engine-benchmark.ts`

#### Scenario: Large journal

- **WHEN** the harness replays a synthetic 1,000-entry journal
- **THEN** it records total and per-entry latency in the baseline

#### Scenario: JSON overhead

- **WHEN** the harness measures `JSON.stringify` and its round trip
- **THEN** those values are separate from command latency

### Requirement: Generated-stream and rollback parity are proven

A committed generator SHALL compare the full result and state of the TypeScript
and Rust engines over at least 10,000 generated steps and SHALL fail on any
divergence, with identifiers and digests only in diagnostics. A rollback drill
SHALL move a `pg.game.v4` save between the engines at checkpoints and SHALL
prove both mixed continuations equal a single-engine baseline byte-for-byte.

**Source**: Issue #535
**Tests**: `scripts/generated-conformance.test.ts`, `scripts/rollback-drill.test.ts`

#### Scenario: Generated divergence

- **WHEN** a generated step's result or state differs
- **THEN** the gate stops at that step and reports identifiers and digests only

#### Scenario: Save crossing

- **WHEN** a save is exported by one engine and imported by the other mid-game
- **THEN** the following steps, journal and replay match the single-engine run
### Requirement: The setup and catalog surface is parity-tested

The script predicates, bag, bluff and swap helpers, presets, support entries,
host-choice constants, ability predicates and role labels SHALL execute in Rust
and SHALL be compared with the TypeScript oracle over committed cases. A
mismatch in a value, a label or an ordered list SHALL fail the catalog
differential; the TypeScript oracle remains the source of the compared
expectations until cutover.

**Source**: Issue #535
**Tests**: `scripts/catalog-differential.ts`, `crates/grimoria-domain/tests/catalog_parity.rs`, `src/core/model/rules.test.ts`

#### Scenario: Preset bag

- **WHEN** a committed preset is built for any edition
- **THEN** the Rust bag, counts and support entries equal the TypeScript result

#### Scenario: Unknown role label

- **WHEN** a role id outside the catalog is labelled
- **THEN** both engines return the documented fallback

### Requirement: The Phase 7 engine surface is exercised by parity gates

All 47 command discriminants, the 22 read-model queries, the four projections and
the `pg.game.v4` import/export envelope SHALL execute in Rust and SHALL be
covered by committed differential cases. A mismatch in result, state or canonical
bytes SHALL fail the gate, and an injected divergence SHALL be detected. The
TypeScript oracle SHALL remain the source of the compared expectations until
cutover.

**Source**: Issue #535
**Tests**: `scripts/command-port-differential.ts`, `scripts/read-model-differential.ts`, `crates/grimoria-domain/tests/projection_save_parity.rs`

#### Scenario: Command coverage

- **WHEN** the boundary command list is compared with the registered Rust specs
- **THEN** every command name resolves and no command is missing

#### Scenario: Projection privacy

- **WHEN** a public or player projection is produced
- **THEN** no host note, player note or unrevealed role is present

#### Scenario: Injected divergence

- **WHEN** a differential result is altered
- **THEN** the gate fails with identifiers and digests only, without a state body

### Requirement: Oracle and diagnostics roles are fixed

The immutable v0.14.0 TypeScript oracle, the live TypeScript oracle and
independent official-source evidence SHALL remain separate. Differential
diagnostics SHALL contain identifiers, versions, error codes, field paths and
digests only; no game state, names, roles, notes or secrets.

**Source**: Issue #535
**Tests**: `docs/adr/0006-rust-wasm-engine.md`, `contracts/engine-boundary.json`

#### Scenario: Intentional behaviour change

- **WHEN** a rule behaviour changes during migration
- **THEN** it needs a separate issue, pinned source, RED/GREEN, both-engine update
  and an oracle-version record

#### Scenario: Diagnostic artifact

- **WHEN** a differential run fails in CI
- **THEN** the uploaded artifact contains no state body or secret

### Requirement: The engine asset is hash-verified before use

The production artifact SHALL ship `dist/engine/` with a manifest naming the
content-addressed wasm, the glue module, the contract/wire/handle versions and
the wasm SHA-256. The loader SHALL fetch and verify the manifest, the SHA-256
and the imported module versions before returning a module. A hash or version
mismatch SHALL fail with `engine-contract-violation`; a missing or
transport-failed asset SHALL fail with `engine-init-failed`. There SHALL be no
fallback and no partial module.

**Source**: Issue #535; ADR 0006
**Tests**: `src/application/engine/loader.test.ts`

#### Scenario: Hash mismatch

- **WHEN** the fetched wasm does not match the manifest hash
- **THEN** the load fails with `engine-contract-violation` and the glue is never
  imported

#### Scenario: Absent asset

- **WHEN** the manifest or wasm cannot be fetched
- **THEN** the load fails with `engine-init-failed` and no fallback engine runs

### Requirement: Engine assets are cached only after a verified selection

A TypeScript-only install SHALL neither request nor precache any `engine/**`
file, and the engine bytes SHALL not enter the static cache id. Only a verified
selected engine SHALL post one `cache-engine` message; the worker SHALL
re-check the hash, store the manifest, wasm and glue in a dedicated
scope-bound cache, reply with success or failure, and never cache a mismatch.
`/engine/` requests SHALL be served cache-first from that cache.

**Source**: Issue #535; ADR 0006
**Tests**: `src/application/engine/loader.test.ts`, `scripts/build-offline.test.ts`, `scripts/engine-asset-import.test.ts`

#### Scenario: TypeScript-only install

- **WHEN** the app is installed and no WASM engine is selected
- **THEN** no `engine/**` request is made and the precache list contains no
  engine asset

#### Scenario: Cache on selection

- **WHEN** a selected WASM engine passes the hash and version checks
- **THEN** exactly one `cache-engine` message is posted and the worker stores the
  manifest, wasm and glue in the engine cache

#### Scenario: Mismatched cache request

- **WHEN** the worker receives `cache-engine` with a hash that does not match
- **THEN** it replies with failure and caches nothing

#### Scenario: Offline reload

- **WHEN** a selected engine was cached and the network is unavailable
- **THEN** `/engine/` requests are served from the engine cache and the load
  succeeds; a missing or corrupt cached asset fails explicitly with no fallback

### Requirement: Handle sessions preserve replay and export invariants

A handle session SHALL export a state byte-identical to the stateless path, and
per-entry handle replay SHALL produce the same applied ledger, journal and state
as the stateless replay, including `followUp`. Removing redundant per-handle
state copies SHALL keep the exported bytes exact.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/command.rs` (handle replay test), `benchmarks/engine-migration/adr-handle.ts`, `src/application/engine/wasm-port.test.ts`

#### Scenario: Replay parity

- **WHEN** an 18-entry legacy journal is replayed entry by entry on one handle
- **THEN** its state, journal, log and every applied `followUp` equal the stateless replay

#### Scenario: Export after memory reduction

- **WHEN** a state is opened without a preserved original copy
- **THEN** `handle_export` returns the exact imported bytes

### Requirement: Release acceptance is recorded with verdicts and blockers

The release acceptance package SHALL list every merged slice with its evidence,
the acceptance matrix, every performance budget verdict including failures, and
the open blockers, without relaxing a budget. The package SHALL live at
`docs/audits/engine-hardening/acceptance-phase7-9.md`.

**Source**: Issue #535
**Tests**: `docs/audits/engine-hardening/acceptance-phase7-9.md`

#### Scenario: Budget failure

- **WHEN** a budget row fails
- **THEN** the package records the result and names it a cutover blocker

#### Scenario: Owner sign-off

- **WHEN** the owner authorizes cutover
- **THEN** the package records the authorization and the selection change
