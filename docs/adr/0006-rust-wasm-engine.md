# ADR 0006: Rust/WASM engine migration with a TypeScript reference oracle

- Status: Proposed (Phase 0 and 1 complete; Phase 2 `setNotes` slice implemented)
- Date: 2026-11-28
- Issue: [#535](https://github.com/hose1021/grimoria/issues/535)
- Baseline: tag `v0.14.0`, `main` `de6a17a8997f1dfa22ebbc50a36b4bd57640ad7c`
- Extends: [ADR 0005](0005-runtime-boundaries.md)

## Context

The TypeScript engine owns all 72 roles, 172 rule IDs, 47 commands, 108 core
error codes, 15 historical rulesets and the `pg.game.v4` state contract. A Rust
core compiled to WebAssembly is the intended replacement after a separately
approved migration. The browser UI, storage, localization, PWA and import/export
orchestration stay TypeScript.

## Decision

1. TypeScript remains the sole production engine until a separate cutover
   change is approved. Phase 0 adds contracts and an empty Cargo workspace only.
2. The Rust core is a deterministic library with no clock, RNG, storage, DOM,
   network or ambient state. It receives explicit inputs and returns explicit
   outputs.
3. The only Rust boundary is a versioned JSON contract. Phase 0 fixes the
   version and the surface; it does not implement gameplay.
4. One engine runs an operation. Dual-run comparison exists outside production;
   there is never a silent fallback or merged result.
5. TypeScript is a compatibility oracle, not proof of official rules. Pinned
   sources and independent tests remain the semantic authority.
6. Cutover requires parity, performance, privacy, offline and rollback evidence,
   plus owner approval.

## Engine boundary and ownership

`contracts/engine-boundary.json` version 2 is the inventory: 123 callable engine
exports, 4 exported types, 22 read-model queries, 47 commands, 108 error codes,
7 state queries, rule/preset queries and 4 projections. After cutover no
production file outside the adapter may import the legacy TypeScript core for
rule computation; a future architecture check enforces the import graph.

| Concern | Owner |
| --- | --- |
| Command envelope validation, domain execution, effects, win, journal creation, replay, projections | Rust |
| JSON parsing at the boundary, undo/redo stack policy, redo stack, legacy pre-v4 snapshot | TypeScript store |
| Persistence transaction, backup, atomic write, storage and lifecycle errors | TypeScript |
| UI, localization, routing, offline/PWA | TypeScript |

Core error layers: 6 command-envelope, 2 journal/replay, 100 domain/invariant.
TypeScript adds `persist-failed`, `nothing-to-undo`, `nothing-to-redo`,
storage/read errors and the engine lifecycle codes; the adapter maps them, it
does not invent Rust codes.

## Wire contract

Transport is JSON strings over `wasm-bindgen`; no shared mutable memory.

- `apply_command(state_json, command_json, inputs_json)` returns
  `{"result": CommandResult, "state": GameState}`. `state` is always the full
  post-operation state: unchanged for `rejected` and
  `requires-storyteller-choice`, and the committed draft for `allowed`.
  The TypeScript adapter persists only an `allowed` result.
- `preview_command` returns only `CommandResult`; it never exposes a draft.
- `validate_command` returns a validation result; `replay` returns a replay
  result with the rebuilt state; `import_save`/`export_save` own the v4 envelope;
  `canonical_state` and `canonical_bytes` produce comparison forms.
- `inputs_json` carries the captured timestamp and seed/ID material. The host
  supplies the ID suffix in the first cut; Rust minting starts only after
  byte-parity vectors.
- Query surface: all 123 engine callables, 7 state queries, 22 read-model
  queries, rule/preset queries and 4 projections listed in
  `contracts/engine-boundary.json`.

Malformed input and lifecycle boundaries:

- Invalid JSON/UTF-8, oversized input or an unknown contract version returns
  `engine-contract-violation` before mutation.
- Malformed command envelopes return the existing `command-*` codes.
- `engine-init-failed` (load/hash/timeout), `engine-unavailable` (not ready or
  failed) and `engine-contract-violation` are TypeScript lifecycle errors. A
  failed operation leaves saved state unchanged and surfaces the error.
- No silent fallback: after cutover a WASM failure never retries on TypeScript,
  never swaps engines mid-operation and never writes a partial result.

Initialization: `idle → loading → ready | failed`. One load per page, 5 s
timeout, asset hash/version check. Offline serves the hashed asset; a missing or
corrupt asset fails explicitly.

## Serialization

- **Structural equality** checks field presence, absent-vs-null, types and order.
- **Canonical byte equality** uses sorted UTF-16 keys, preserved arrays, omitted
  absent fields, explicit nulls and ECMAScript number/string encoding.
- **Wire byte equality** requires the exact `JSON.stringify` bytes at the
  boundary, including field order.

ECMAScript rules: strings are UTF-16 code units; integer-like keys enumerate
first in ascending numeric order; numbers use `Number#toString`; absent fields
are omitted; explicit nulls persist; ordered collections keep order.

Lone surrogates: wire text is preserved as UTF-16 code units. Rust uses an
explicit WTF-16 string type for text fields, hashes over `encode_utf16`, and
serializes unpaired surrogates as `\uXXXX` escapes. Vectors:
`\uD800`, `\uDC00`, `a\uD800b`, `\uD800\uDC00`, `\uD83D\uDE00`, `\u0000`,
`café`.

## Phase 1 wire implementation

`grimoria-wire` owns the executable contract: `WIRE_VERSION = 1`, request and
response DTOs, a strict JSON parser, `Wtf16`, and wire/canonical serializers.
The comparison encoding is `grimoria-canonical-v1`; legacy fingerprints use
the separate `grimoria-legacy-canonical-v0.14.0`, which reproduces the v0.14.0
TypeScript canonicalize plus `JSON.stringify`, including numeric-first array
indexes. `ryu-js` supplies ECMAScript number formatting.

Failures are JSON with code `engine-contract-violation`, a stable category, an
optional offset and a `limitKind` for bounded failures. Input bytes, depth,
collection entries and nodes are bounded; duplicate keys use a hash set.
Wire objects enumerate canonical array-index keys first in ascending numeric
order, then the remaining keys in stored order, matching `JSON.stringify`.

Operations carry an explicit implemented, reserved or unavailable status.
`canonical_bytes` is implemented. `apply_command`, `prepare_command`,
`preview_command`, `validate_command`, `replay`, `import_save`, `export_save`,
`query`, `public_projection`, `player_projection` and `canonical_state` are
reserved; `canonical_state` waits for exact TypeScript `canonicalState`
semantics.

`scripts/check-cargo-graph.ts` checks the full resolved graph: approved
name/version/crates.io source for every direct and transitive package, lock
checksum equality, no path or git substitution, no patch/replace and no source
replacement. `Cargo.lock` is committed and every check uses `--locked
--offline`.

The committed fixtures run natively in `grimoria-conformance` and through
`wasm-bindgen-test` in Node. `scripts/wire-differential.test.ts` compares them
with ECMAScript and the real TypeScript canonicalizer, and
`scripts/wire-wasm-parity.ts` executes the generated Node bindings. The wasm32
CI job installs `wasm-bindgen-cli` at the lockfile version and runs both.

## Phase 2 setNotes vertical slice

`grimoria-wire` is pure serialization; `grimoria-domain` now depends on it.
`State` wraps the parsed JSON object and edits only `notes`, `applied` and
`journal`, preserving every unknown field and UTF-16 code unit. Preparation
accepts host-supplied timestamp, seed and id, validates the envelope and
computes the legacy fingerprint and identity.

`setNotes` validate, preview, apply and replay match the TypeScript result,
state, events, applied identity, journal coalescing, idempotency and conflict
behavior. Rejections do not mutate state. Unsupported commands fail explicitly.
The slice accepts only states without impairing or Pukka effects, with notes
absent/null/string, an applied ledger absent/null/object, player objects with a
roleId absent/null/string, and passing invariants; other semantics return
`unsupported-state`. Notes events compare raw presence, so absent and null both
emit `notes.changed`, including for an empty-string setNotes payload. Supplied timestamps stay in the prepare result and
normalize to canonical UTC for execution. The host contract accepts date-only
ISO, explicit `Z`/offsets, fractions and `24:00`; timezone-less input is
rejected without ambient-zone dependence. This is not full `Date.parse`
compatibility. Replay validates its base even with zero entries, normalizes a
missing/null `applied` ledger on that base, returns `journal-invalid` for an
unsupported base and `journal-dependency` for an unsupported entry. Initial
journal base creation performs the same ledger normalization.

`fixtures/conformance/set-notes-cases.json` and
`scripts/set-notes-differential.ts` run the real TypeScript engine and the
generated Node WASM bindings over the committed legacy state. The comparison
covers prepare/validate/preview/apply, complete rejections and unchanged state,
Unicode, lone-surrogate ids, numeric ids, offsets, milliseconds, absent/null
payloads, malformed and invalid commands, duplicate ids, sequential coalescing,
preview isolation, replay state and events, every runtime ruleset and the
legacy v4 round-trip. setNotes executes through compiled Rust/WASM, then the
resulting state passes through the real TypeScript `exportGame`/`importGame`;
state, journal, applied identity, unknown fields, idempotent reuse and replay
are compared. Mismatch diagnostics contain field paths and digests only; missing
fields and dynamic keys stay safe. The `--inject-divergence` mode proves the
comparator detects a changed field.

## Oracle versioning

1. Immutable compatibility oracle: v0.14.0 `de6a17a`, frozen source/bundle and
   fixture digests.
2. Live TypeScript oracle: current `dev`; intentional changes require an
   oracle-version record, both-engine update and source-derived expectation.
3. Independent semantic evidence: pinned official revisions and independent
   tests; never generated from either engine.
4. No silent re-baselining or count-only comparison. Historical rulesets keep
   old behaviour for old journals.

## Differential testing

Portable fixtures run natively in Rust and through TS-vs-WASM in Node; generated
streams cover legal/invalid commands, host choices, impairment, role changes,
undo/redo and save/reload. A single divergence fails with digests, not state
bodies. Browser dual-run stays behind a flag. Diagnostics contain command
id/type, versions, rule id, error code, field path and digests only; no states,
names, roles, notes or secrets.

## Cargo workspace and dependency direction

```text
grimoria-cli        -> grimoria-conformance
grimoria-conformance-> grimoria-domain, grimoria-wire
grimoria-wasm       -> grimoria-domain, grimoria-wire
grimoria-domain     -> grimoria-wire
grimoria-wire       -> (no workspace crate)
```

`scripts/check-cargo-graph.ts` reads the full resolved Cargo metadata (`--locked
--offline`) and rejects extra or missing workspace packages, unapproved external
packages, an unauthorized edge and a dependency cycle. It checks the resolved
edges, so target-specific, dev, build, optional, renamed and workspace-inherited
declarations cannot hide a dependency. It runs in `npm run
verify` and CI. `rust-toolchain.toml` pins Rust 1.98.1 and
`wasm32-unknown-unknown`; `Cargo.lock` is committed. No `rand`, `chrono`,
`getrandom`, storage or network crates in the domain.

## Benchmark methodology and budgets

`scripts/engine-benchmark.ts` (Node 26, fixed iterations and warm-up) measures
apply, preview and idempotent-reuse paths on separate workloads. Warm-up and
measured command identities and states are disjoint; every measured apply is
asserted `allowed` with `idempotent: false`; reuse is asserted `allowed` with
`idempotent: true`. It also records replay of the 18-entry legacy journal and a
synthetic 1,000-entry `setNotes` journal, JSON.stringify/parse overhead,
export/import, clone, optional retained memory (`--expose-gc`), built JS bundle
gzip/brotli and optional Playwright startup. The run records CPU, Node, rustc
and cargo versions, the fixture SHA-256, state size (160,153 B), player count
and schema version. The committed baseline is
`docs/audits/engine-baseline.json`.

Corrected Phase 0 baseline (Apple M4 Pro, Node v26.8.2, Rust 1.98.1; medians /
p95 in ms):

| Metric | Baseline | Budget |
| --- | ---: | ---: |
| apply setNotes | 0.514 / 0.836 | ≤ 1.50 p95 |
| preview setNotes | 0.070 / 0.077 | ≤ 0.15 p95 |
| idempotent reuse | 0.004 / 0.004 | ≤ 0.02 p95 |
| JSON.stringify state | 0.148 / 0.157 | ≤ 0.30 p95 |
| export / import | 0.327 / 0.743 | ≤ 0.70 / 1.50 p95 |
| 18-entry replay | 4.55 / 4.94 | ≤ 6.0 p95 |
| 1,000-entry replay | 868 / 926 | ≤ 1,200 p95; ≤ 1.2 ms/entry |
| startup ready / first paint | 115 / 153; 80 | ≤ 250 p95 / ≤ 100 |
| JS bundle | 285 KB brotli | WASM ≤ 250 KB; total ≤ 550 KB |
| retained memory | 13.87 MB / 100 states | ≤ 1.5× baseline; WASM ≤ 16 MB |

A divergence outside a budget blocks cutover. Idempotent reuse is measured
separately and is not part of the apply latency.

## Consequences

Two engines exist during migration. Every change must pass differential parity
and the existing gates. Bundle size, cold load and offline behaviour become
release budgets. TypeScript is removable only after an approved cutover, a
retained rollback tag and demonstrated equivalence.

## Phase 0 scope

This ADR is implemented in Phase 0 by an empty five-crate workspace, the
versioned boundary inventory, the graph check, the benchmark harness/baseline
and CI jobs. It adds no Rust gameplay, no WASM loading in production, no adapter
change and no role migration.

## Amendment 1: session state handle (2026-12-02)

Status: accepted by the owner on 2026-12-02. Supersedes the stateless
full-state call shape for the production adapter only.

**Context.** The hardening evidence measures apply, preview and idempotent
reuse against the budgets on the ADR workload state (112,695 bytes, 501 applied
records). The stateless call sends the full state; apply also returns it, so the
JSON round-trip and the parse dominate the boundary time: apply 5.668 ms and
idempotent reuse 0.597 ms p95 against 1.50 ms and 0.02 ms. Native Rust apply on
the same workload is 4.856 ms, which is already over the apply budget: the
domain also clones, serializes, canonicalizes and scans the ledger per command.
The handle removes the boundary cost; the domain fast path is a separate
required task.

**Decision.** The production adapter owns an opaque session state handle in the
WASM module. The handle is a separate surface: every handle call carries a
checked `handleVersion` (`1`) and a mismatch is a stable `handle-version`
failure; the version-1 stateless envelope, schema, fixtures and pinned
assertions stay unchanged. The boundary exposes:

- `open_state(stateJson)` parses the state and applies the parser and state-size
  limits. Structural and unsupported-domain checks stay per command, exactly as
  in the stateless path, so the differential compares command results rather
  than failing at open. It stores the state and returns `{ ok: true, handle }`.
  A parse or limit failure returns `{ ok: false, category, error, errors? }`
  with the stateless parser code. No digest is part of the contract.
- `apply`, `preview` and `validate` take the handle, the command and the inputs,
  and return the command result, events and changes. They do not return the
  full state.
- `export_state(handle)` returns the state JSON for saves, undo/redo snapshots
  and rollback; `close_state(handle)` releases the parsed state and returns
  `closed: true|false`. Close is the only operation that is idempotent for an
  unknown id.
- Read-model queries and the two projections take the handle and return only
  their projection when Phase 7 implements them.

The stateless string operations remain for the conformance differential and the
legacy journal harness. They are conformance diagnostics, not the production
path.

**Invariants.**

- A failed command leaves the handle state and the ledger unchanged. The lean
  commit is transactional: final and response limit checks run before the
  ledger mutation, or the ledger and applied index are restored on rejection.
- Handle ids are per-table opaque integers. They are never persisted, never
  appear in diagnostics or projections, and are not secrets.
- The boundary cannot observe store identity, so it does not enforce one handle
  per store. The adapter keeps one handle per store and closes before reopening
  after import; that invariant is tested on the adapter side.
- The adapter exports on save points and on unload. A save never stores a
  handle id. `pg.game.v4`, journal compatibility and rollback do not depend on
  handle lifetime.
- The handle holds one parsed state; `close_state` releases it, and the JS
  facade closes on unload and on a failed open.
- The handle does not replace the domain fast path: the whole-state clone, the
  full-state limit serializations, the canonical-hash recomputation when the
  state is unchanged and the linear applied-ledger scan must be removed and
  proven unchanged. The remaining once-per-transition canonical hash stays and
  is measured in the per-phase profile.

**Consequences.** The boundary inventory gains a `handles` section, and
`contracts/engine-boundary.json` keeps `schemaVersion: 2`. Only handle rows gate
cutover; stateless rows stay as conformance diagnostics with unchanged values.
The store's persistence cost (export, JS parse, storage write) is reported as
an end-to-end row with no budget; the engine does not require an export per
command. The adapter implementation belongs to Phase 8; Phase 5H records the
decision and the measurement plan only.


## Amendment 1: compact response transport (2026-12-02)

- Status: proposed for owner review. No transport change is implemented.
- Issue: [#535](https://github.com/hose1021/grimoria/issues/535)
- Change: `openspec/changes/rust-engine-handle/`

The Phase 5H handle rows do not meet two p95 budgets: preview 0.192 ms against
0.15 ms and idempotent reuse 0.0206 ms against 0.02 ms (apply passes at 0.540 ms
against 1.50 ms; medians are 0.091, 0.0116 and 0.279 ms). The owner authorised a
compact typed response transport to close the gap.

Profiling the WASM preview path with `node --cpu-prof` over 20,000 calls of one
`setNotes` preview (response 639 bytes) gives this self-time ranking:
`Wtf16::to_utf8`, `dlmalloc::malloc`, `Vec<u16>::extend_desugared`,
`json::write_string`, `json::write_value_legacy`, `dlmalloc::free`. No
`JSON.parse` frame appears. A direct split measurement confirms it:
`JSON.parse` of the same 639-byte response costs 0.0011 ms, while the
`handle_preview` call that produces it costs 0.069 ms without parsing. The JS
boundary parse is about 1.6% of one preview, and the p95 tail is host GC and
scheduling, not the response format.

The reported JS parsing and GC bottleneck is therefore not confirmed. The cost is
inside the Rust response builder: it materialises a JSON `Value` tree and escapes
every string on each call. A typed or binary transport would still have to
produce those bytes and would add an adapter decoder, a new ABI and a new
verification surface without removing the dominant cost. It is rejected.

Consequences for the gate: the two p95 rows stay recorded as failures. The
measured production impact is bounded: 0.19 ms at p95 is one to two orders of
magnitude below a frame and below every user-visible threshold; the medians meet
the budgets. The options for the owner are (1) accept the two rows with this
evidence, (2) fund a separate Rust serializer change that reuses one output
buffer and writes branches directly, then re-measure, or (3) reduce the preview
payload, which is rejected because the preview information is required.


## Amendment 2: revised release budgets (2026-12-02)

- Status: accepted by the owner on 2026-12-02.
- Issue: [#535](https://github.com/hose1021/grimoria/issues/535)

The owner reviewed Amendment 1 and authorized these release acceptance budgets:
apply p95 1.50 ms (unchanged), preview p95 0.25 ms and idempotent reuse p95
0.03 ms. The original preview 0.15 ms and idempotent 0.02 ms targets stay
recorded as non-blocking optimization objectives and are not withdrawn.

Rationale: profiling shows the preview cost is Rust-side serialization and
allocation, not the transport or JS parsing. The measured handle rows are apply
0.540 ms, preview 0.192 ms and idempotent 0.0206 ms at p95; all three are inside
the revised budgets, the preview gap to the original target is 0.042 ms and its
production effect is far below a frame. The owner deferred serializer redesign
and further micro-optimization until functional parity across all 72 characters
is achieved, unless profiling finds a material production regression.

No historical result is rewritten. The measurements recorded against the
original thresholds keep their original pass/fail verdicts.


## Amendment 3: revised release budgets (2026-12-03)

- Status: accepted by the owner on 2026-12-03.
- Issue: [#535](https://github.com/hose1021/grimoria/issues/535)

The owner authorized revised release acceptance budgets after the semantic,
conformance, rollback and browser work completed. The original thresholds stay
recorded as optimization objectives, and every historical measurement keeps its
original verdict; this amendment only changes the release gate.

| Metric | Revised release gate | Original target |
| --- | ---: | ---: |
| apply p95 | 1.50 ms | 1.50 ms |
| preview p95 | 0.25 ms | 0.15 ms |
| idempotent reuse p95 | 0.05 ms | 0.02 ms |
| state export p95, including boundary | 1.50 ms | 0.70 ms |
| import p95 | 15 ms | 1.50 ms |
| 18-entry replay p95 | 50 ms | 6.0 ms |
| WASM brotli | 512 KB | 250 KB |
| combined production bundle brotli | 800 KB | 550 KB |
| WASM linear-memory growth, 100 handles | 64 MB | 16 MB |

Preserved without change: 1,000-entry replay (≤ 1,200 ms and ≤ 1.2 ms per
entry), startup ready ≤ 250 ms p95, first contentful paint ≤ 100 ms, JSON
serialization ≤ 0.30 ms, and every semantic, compatibility, privacy, offline,
determinism and rollback guarantee.

**Retained-memory methodology.** The former 1.5× retained-heap row is retired
as a release gate because it compared incomparable heaps. The release gate now
distinguishes four observations and records all of them:

- live Rust allocations for the open handles;
- allocated WASM linear memory, which is a high-water mark and never shrinks;
- peak memory during a representative workload;
- allocator reuse after close, shown by repeating open/apply/export/close cycles
  and checking that live allocations return and linear memory reaches a plateau.

A leak or unbounded growth across repeated cycles remains a failure. The
adapter's real lifecycle is verified: one handle per store, close before
reopen, export on save points and unload, and no persisted handle id.

**Rationale.** Functional parity, browser dual-run and rollback are complete.
The remaining gaps are the applied-ledger representation and binary size; their
measured production effect is far below a frame and the owner deferred the
compact-ledger and size redesign rather than start a speculative optimization
phase. Export is reported as total (kernel plus JS parse) with the kernel row
kept separate.

**Consequences.** Only the revised handle/harness rows gate cutover. Stateless
rows remain conformance diagnostics. A measurement outside a revised gate still
blocks cutover.

