## ADDED Requirements

### Requirement: The session handle is a separate surface

The WASM boundary SHALL expose a handle surface separate from the version-1
stateless envelope. Every handle call SHALL carry a checked `handleVersion`
(`1`); a mismatch SHALL return `handle-version`. The version-1 schema, fixtures
and pinned assertions SHALL stay unchanged. A command call SHALL NOT return the
full state.

**Source**: Issue #535, ADR 0006 Amendment 1
**Tests**: `crates/grimoria-wasm/tests/handle.rs`,
`crates/grimoria-conformance`, `crates/grimoria-wasm/tests/handle.rs`

#### Scenario: Command without a state body

- **WHEN** a command is applied to an open handle
- **THEN** the response carries the result, events and changes but no state
  field

#### Scenario: Version-1 caller is unchanged

- **WHEN** a version-1 stateless request is dispatched after the handle surface
  exists
- **THEN** it succeeds with the same bytes, and a handle call with a wrong
  `handleVersion` returns `handle-version`

### Requirement: Open and export are the only full-state transfers

`open_state` SHALL parse the state, apply the parser and state-size limits,
store the lean state plus its ledger and return a handle. `export_state` SHALL
be the only call that returns the full state. `close_state` SHALL be the only
call that releases it and SHALL return `closed: true|false` without failing for
an unknown id.

**Source**: Issue #535, ADR 0006 Amendment 1
**Tests**: `crates/grimoria-wasm/tests/handle.rs`

#### Scenario: Export parity

- **WHEN** the same history runs through the handle and the stateless path
- **THEN** the exported state bytes are identical

#### Scenario: Close is idempotent

- **WHEN** close names an unknown handle
- **THEN** it returns `closed: false` and does not fail

### Requirement: Handle ownership is adapter-local

The `HandleTable` type SHALL hold no global state and use no `unsafe`. Each
adapter SHALL own one instance; the WASM adapter may use a thread-local and the
native twin a process-wide table. The boundary SHALL NOT enforce store identity;
the adapter SHALL keep one handle per store and close before reopening.

**Source**: Issue #535, ADR 0006 Amendment 1
**Tests**: `crates/grimoria-wasm/tests/handle.rs`

#### Scenario: Adapter lifecycle

- **WHEN** a store imports or reloads and a handle is already open
- **THEN** the adapter closes the old handle and opens a new one; the boundary
  sees two independent handles

### Requirement: Unknown handles fail closed

An unknown or closed handle SHALL return `handle-unknown` for every operation
except close. `handle-unknown`, `handle-version` and `handle-limit` SHALL be
boundary categories, not engine error codes. `open_state` SHALL leave
structural and unsupported-domain checks to each command.

**Source**: Issue #535, ADR 0006 Amendment 1
**Tests**: `crates/grimoria-wasm/tests/handle.rs`

#### Scenario: Unknown handle

- **WHEN** an apply, preview, validate or export names a handle that was
  closed or never opened
- **THEN** the response is `handle-unknown` with no state and no effect

#### Scenario: Open keeps command parity

- **WHEN** a state with unsupported semantics is opened
- **THEN** open succeeds with a handle and the first command returns the same
  `unsupported-state` rejection as the stateless path

### Requirement: The handle differential is byte-defined

The handle path SHALL equal the stateless path per command: the handle response
`result` subtree bytes SHALL equal the stateless `result` subtree bytes, the
handle response SHALL have no `state` key, and `export_state` bytes SHALL equal
the stateless response `state` sub-object bytes.

**Source**: Issue #535, ADR 0006 Amendment 1
**Tests**: `crates/grimoria-wasm/tests/handle.rs`

#### Scenario: Failed command is atomic

- **WHEN** a command is rejected on an open handle, including by a final or
  response limit
- **THEN** the exported state, applied index, applied ledger and journal are
  unchanged, and a following command behaves as if it never ran

### Requirement: Budget rows are measured through the handle

The apply, preview and idempotent-reuse rows SHALL be measured through the
handle with open and export outside the measured region. Stateless rows SHALL be
reported separately as conformance diagnostics. The store's persistence cost
SHALL be a separate end-to-end row with no budget.

**Source**: Issue #535, ADR 0006 Amendment 1
**Tests**: `benchmarks/engine-migration/measure.ts`,
`docs/audits/engine-hardening/register.md`

#### Scenario: Budget row basis

- **WHEN** the report lists apply, preview or idempotent reuse
- **THEN** the row names the handle path and the stateless row is shown
  separately as a diagnostic

#### Scenario: End-to-end visibility

- **WHEN** a command is persisted through the adapter
- **THEN** the report shows the apply-plus-export-plus-parse cost without a
  budget and does not use it to gate an operation budget

### Requirement: Only handle rows gate cutover

The release acceptance budgets SHALL be apply p95 <= 1.50 ms, preview p95 <=
0.25 ms and idempotent reuse p95 <= 0.03 ms, authorized by the owner on
2026-12-02 (ADR 0006 Amendment 2). The original 0.15 ms and 0.02 ms targets
SHALL remain non-blocking objectives. Historical measurements keep their
original verdicts. Stateless rows SHALL NOT gate cutover.

**Source**: Issue #535, ADR 0006 Amendments 1 and 2
**Tests**: `docs/audits/engine-hardening/register.md`,
`benchmarks/engine-migration/measure.ts`

#### Scenario: Stateless diagnostics do not gate

- **WHEN** a stateless row still fails while the handle row passes
- **THEN** cutover is gated by the handle row and the stateless value is not
  relaxed or counted as a pass

### Requirement: The domain fast path remains required

The change SHALL remove the per-command whole-state clone, the full-state limit
serializations, the canonical-hash recomputation when the state is unchanged
and the linear applied-ledger scan. The results SHALL stay unchanged. The
once-per-transition canonical hash SHALL remain and SHALL be measured. A
handle-only implementation SHALL NOT meet the budgets.

**Source**: Issue #535, ADR 0006 Amendment 1
**Tests**: `crates/grimoria-domain/src/command.rs` tests,
`crates/grimoria-domain/tests/persistence.rs`,
`docs/audits/engine-hardening/register.md`

#### Scenario: Native floor

- **WHEN** domain apply on the 501-record workload still exceeds 1.50 ms
  before the boundary is added
- **THEN** the handle rows are not claimed as passing and the fast-path tasks
  stay open

#### Scenario: Idempotent reuse has no ledger scan

- **WHEN** a repeated command runs on a slot with 501 applied records
- **THEN** the stored result and `idempotent: true` come from the applied index
  without scanning the ledger

#### Scenario: Rejected lean commit is restored

- **WHEN** a final or response limit rejects a lean commit in replay or on a
  handle slot
- **THEN** the applied ledger, journal, applied-id set and known-id set are
  restored and the next command sees the pre-command state
