## ADDED Requirements

### Requirement: Benchmark runs are reproducible from the published branch

The benchmark suite SHALL run from a fresh checkout of the published benchmark
branch with the committed lockfiles and a documented external `wasm-bindgen`
0.2.130 prerequisite. It SHALL extract the immutable `v0.14.0` baseline with
`git archive`, build both sides, and write machine-readable results without
depending on a second worktree or hidden local state.

**Source**: Issue #535
**Tests**: `benchmarks/engine-migration/run-all.ts`, `benchmarks/engine-migration/README.md`

#### Scenario: Fresh checkout

- **WHEN** a fresh checkout runs `npm ci` and the documented benchmark command
- **THEN** it builds the baseline, current TypeScript, WASM and native harness
- **AND** it writes the result JSON and generated summary

#### Scenario: Missing baseline tag

- **WHEN** the `v0.14.0` tag is unavailable to `git archive`
- **THEN** the run fails explicitly instead of measuring the current checkout as the baseline

### Requirement: Benchmark workloads are equivalent and labeled

The suite SHALL use the same commands, state, journal entries, fixture and
effect chain for the TypeScript and WASM sides. The baseline TypeScript and
current TypeScript columns SHALL come from their own checkouts and processes.
The committed 18-entry ADR journal SHALL be replayed exactly. Synthetic
setNotes journals SHALL be labeled separately and SHALL NOT substitute for the
committed ADR workload.

**Source**: Issue #535
**Tests**: `benchmarks/engine-migration/measure.ts`, `benchmarks/engine-migration/adr.ts`, `scripts/engine-benchmark.ts`

#### Scenario: ADR workload

- **WHEN** the ADR 18-entry row is reported
- **THEN** it uses the committed `legacy-setup-zero-game.json` journal
- **AND** a synthetic setNotes result is not used for that row

#### Scenario: Baseline label

- **WHEN** the generated summary reports a baseline TypeScript timing
- **THEN** the number comes from the archived `v0.14.0` measurement
- **AND** the current TypeScript column comes from the current checkout

### Requirement: Native, WASM and boundary evidence stay separated

The evidence SHALL report native Rust execution on parsed values, WASM
end-to-end calls and parse/serialize measurements separately. It SHALL NOT
describe native execution plus separately measured native serialization as an
exact decomposition of WASM latency. It SHALL state that allocators and runtimes
differ and that the sum can exceed the measured WASM call.

**Source**: Issue #535
**Tests**: `benchmarks/engine-migration/measure.ts`, `benchmarks/engine-migration/native/src/main.rs`, `benchmarks/engine-migration/REPORT.md`

#### Scenario: Native reference

- **WHEN** a native plus serialization reference exceeds a WASM end-to-end time
- **THEN** the report keeps both numbers and does not present the difference as WASM execution time

### Requirement: Measurement limitations and unsupported workloads are explicit

The report SHALL distinguish allocated WASM linear memory, retained memory and
RSS. It SHALL mark retained memory and any other unmeasured ADR row as
UNVERIFIED. It SHALL label browser startup as JS-only when production does not
load WASM. A workload the Rust kernel rejects SHALL be recorded as unsupported
with its error code, not as a successful timing.

**Source**: Issue #535
**Tests**: `benchmarks/engine-migration/REPORT.md`, `benchmarks/engine-migration/results/adr.json`, `benchmarks/engine-migration/results/latest.json`

#### Scenario: Unsupported legacy journal

- **WHEN** the committed 18-entry legacy journal contains commands outside the Rust setNotes slice
- **THEN** the WASM and native rows are UNVERIFIED with `journal-dependency`
- **AND** the TypeScript row remains a successful measurement

#### Scenario: Retained memory

- **WHEN** the kernel exposes no retained-state handle
- **THEN** retained WASM memory is UNVERIFIED even if allocated linear memory is measured

### Requirement: Benchmark evidence records provenance

Every run SHALL record the environment, baseline tag and commit, current commit,
fixture digest, iteration counts and parity outcome. Raw result JSON and the
generated summary SHALL be committed. Replay results SHALL record input journal,
final journal and applied-ledger shape.

**Source**: Issue #535
**Tests**: `benchmarks/engine-migration/results/latest.json`, `benchmarks/engine-migration/results/latest.md`, `benchmarks/engine-migration/results/profile-5000.json`

#### Scenario: Replay shape

- **WHEN** a 10,000-entry setNotes journal is replayed
- **THEN** the evidence records the input entry count and the final journal and applied-ledger counts
- **AND** the report states that coalescing prevents journal growth

### Requirement: ADR 0006 budgets are preserved

The benchmark and report SHALL use the original ADR 0006 budgets without
relaxation. They SHALL mark failures as failures, unmeasured rows as UNVERIFIED,
and SHALL NOT use the 10,000-entry result to replace the 1,000-entry budget.
Any budget change needs a separate owner-approved change.

**Source**: Issue #535
**Tests**: `benchmarks/engine-migration/REPORT.md`, `benchmarks/engine-migration/results/adr.json`

#### Scenario: Failing cutover budget

- **WHEN** a measured value exceeds an ADR budget
- **THEN** the report marks it FAIL and does not introduce a bridge budget

### Requirement: Benchmark evidence leaves production and engine state unchanged

The benchmark change SHALL NOT add engine optimization, change production code,
load WASM in production, change the Rust kernel, alter CI configuration or
touch Phase 5. Ledger compaction SHALL NOT prune `state.applied`, change its
identity representation or drop historical ids. Parsed-state handles and delta
transport SHALL remain proposals requiring a separate owner-approved change.

**Source**: Issue #535
**Tests**: `benchmarks/engine-migration/REPORT.md`, `benchmarks/engine-migration/README.md`

#### Scenario: Architecture proposal

- **WHEN** a parsed-state handle or delta transport is suggested
- **THEN** the report labels it a proposal and does not implement it in this change

#### Scenario: Ledger preservation

- **WHEN** replay optimization is proposed
- **THEN** every persisted ledger identity and historical idempotent behavior is preserved or a separate migration is required
