## ADDED Requirements

### Requirement: The finding register is complete and traceable

`docs/audits/engine-hardening/register.md` SHALL record every finding from the
BENCH, AUDIT, PGAME, ROLE, CONF, WASM Audit and WASM Design handoffs with an
owner, severity, priority, regression test, acceptance criterion and explicit
disposition. A finding SHALL NOT be dropped because it is deferred. The
register check SHALL derive the finding count and disposition counts from the
table and SHALL fail on a mismatch with the summary.

**Source**: Issue #535; Phase 5H brief
**Tests**: `docs/audits/engine-hardening/register.md`, `scripts/engine-hardening-register.test.ts`

#### Scenario: Missing field

- **WHEN** a register entry has no owner, test, acceptance or disposition
- **THEN** the register check fails and names the entry

#### Scenario: Deferred finding

- **WHEN** a finding is deferred to Phase 5, 6, 7 or 8
- **THEN** its owner phase and acceptance gate are recorded, not omitted

#### Scenario: Count drift

- **WHEN** the summary says a different total or disposition count than the table
- **THEN** the register check fails with both numbers

### Requirement: Every in-scope finding is scheduled

Every `fix-5h` and `verify-5h` finding SHALL appear in the prioritized plan and
in the OpenSpec tasks under a named slice. F-03, F-12 and every corrected or
verification-only item SHALL have an explicit schedule; no item may disappear
between the register, plan and tasks.

**Source**: Issue #535; Phase 5H brief
**Tests**: `docs/audits/engine-hardening/plan.md`, `openspec/changes/rust-engine-hardening/tasks.md`, `scripts/engine-hardening-register.test.ts`

#### Scenario: Unscheduled item

- **WHEN** a `fix-5h` or `verify-5h` finding has no plan/task reference
- **THEN** the register check fails and names the finding

### Requirement: Every corrected finding has a minimized regression test

Each corrected finding SHALL have one minimized fixture and one regression test
that fails on the defect and passes on the fix. The test SHALL assert observable
state, result, bytes, count or deterministic identity; a source-text match is
not a regression test.

**Source**: Issue #535; verification-gates audit finding A-07
**Tests**: `docs/audits/engine-hardening/register.md`, `crates/grimoria-domain/src/command.rs`, `crates/grimoria-wasm/tests/command.rs`, `scripts/engine-hardening/*.test.ts`

#### Scenario: Defect reproduction

- **WHEN** the fix is reverted on a scratch copy
- **THEN** the named regression test fails

#### Scenario: Non-behavioural assertion

- **WHEN** a finding test only reads production text
- **THEN** it does not count as the regression test

### Requirement: Native and compiled WASM run the same vectors

Every kernel, persistence and security vector SHALL run in native Rust and in
the compiled WASM module. A result that exists only in native or only in WASM
SHALL be reported as unverified, not as a pass.

**Source**: Issue #535; PGAME debug-versus-release evidence
**Tests**: `cargo test --workspace`, `cargo test -p grimoria-wasm --target wasm32-unknown-unknown`, `scripts/engine-hardening/*`

#### Scenario: WASM parity

- **WHEN** a vector passes natively and fails in compiled WASM
- **THEN** the gate fails and reports the divergence

#### Scenario: Missing WASM run

- **WHEN** the WASM job did not run
- **THEN** the result is `UNVERIFIED`

### Requirement: Independent conformance outcomes stay pinned

The corpus SHALL be integrated without changing an expected outcome to match an
engine defect. A confirmed divergence SHALL remain so until the owning phase
fixes it or the owner approves a source-based divergence. Ambiguous cases SHALL
stay separate from confirmed divergences. The published CONF classification
SHALL be recorded.

**Source**: Issue #535; CONF handoff
**Tests**: `fixtures/independent-conformance/validate.mjs`, `fixtures/independent-conformance/runner.mjs`

#### Scenario: Confirmed divergence

- **WHEN** the engine still disagrees with a pinned expected outcome
- **THEN** the case remains a confirmed divergence and does not count as a pass

#### Scenario: Ambiguous case

- **WHEN** the pinned sources do not decide the outcome
- **THEN** the case remains ambiguous and is not counted as a confirmed divergence

#### Scenario: Published classification

- **WHEN** the corpus is reported
- **THEN** it records 12 files, 145 cases, 217 steps, 95 rule ids, 72 roles; 62 pass, 6 confirmed, 13 unsupported, 8 ambiguous and 56 blocked

#### Scenario: Expected-outcome edit

- **WHEN** a corpus expectation is edited
- **THEN** the change cites the pinned oldid and owner approval

### Requirement: Rejection, replay and idempotency are independent gates

The verification suite SHALL assert rejection atomicity, journal and ledger
integrity, historical replay, idempotency and deterministic output separately.
Canonical state equality alone SHALL NOT satisfy the replay gate.

**Source**: Issue #535; PGAME R7
**Tests**: `scripts/engine-hardening/replay-integrity.test.ts`, `scripts/kernel-parity.ts`, `src/entry/store.test.ts`

#### Scenario: Ledger identity

- **WHEN** replay normalizes a fingerprint to an identity
- **THEN** journal integrity, ledger identity, fingerprint presence, idempotency and canonical state each pass their own assertion

#### Scenario: Changed payload

- **WHEN** an entry id is reused with a different payload
- **THEN** the result is `command-id-conflict` and the state is unchanged

### Requirement: The benchmark matrix runs on one host before and after

The full `benchmarks/engine-migration/run-all.ts` matrix and the ADR workload
SHALL run before and after each major optimization on the same host and
toolchain. Every ADR row SHALL be reported in the ADR units (ms, MB, KB), with
allocated linear memory separate from retained memory. ADR 0006 budgets SHALL
remain unchanged.

**Source**: Issue #535; BENCH handoff; ADR 0006
**Tests**: `benchmarks/engine-migration/run-all.ts`, `benchmarks/engine-migration/adr.ts`, `docs/audits/engine-hardening/baseline.md`

#### Scenario: Host change

- **WHEN** before and after runs use different hosts or toolchains
- **THEN** the comparison is invalid and the result is not a regression verdict

#### Scenario: Unsupported workload

- **WHEN** the Rust kernel cannot replay the committed 18-entry legacy journal
- **THEN** that row is `UNVERIFIED`, not a pass or a synthetic substitute

### Requirement: Benchmark evidence is classified honestly

Retained memory and WASM initialization SHALL stay `UNVERIFIED` until measured.
Startup SHALL be labelled `js-only`. A p95 SHALL be labelled as one-run, not a
multi-run interval. The immutable baseline SHALL be preserved and deltas
reported separately. The 18-entry failure SHALL be reported with the exact
entry, command, payload, ruleset, code and reason. A failing row SHALL remain a
blocker with measured evidence and a remediation plan.

**Source**: Issue #535; BENCH handoff; ADR 0006
**Tests**: `docs/audits/engine-hardening/baseline.md`, `benchmarks/engine-migration/results/`

#### Scenario: Retained memory

- **WHEN** retained memory is not observable
- **THEN** the row is `UNVERIFIED` and allocated linear memory is reported separately

#### Scenario: Failing budget

- **WHEN** a measured row exceeds an ADR budget
- **THEN** it stays an explicit blocker with the measured evidence and a remediation plan

#### Scenario: Legacy journal diagnosis

- **WHEN** the committed 18-entry journal fails
- **THEN** the report names the exact entry, command, payload, ruleset, code and reason and does not use an obsolete slice explanation

#### Scenario: Budget rows name their call shape

- **WHEN** an apply, preview or idempotent-reuse row is recorded
- **THEN** it names the boundary call shape (stateless or session handle), and a
  stateless row is not counted as production evidence after the owner-approved
  ADR 0006 Amendment 1

### Requirement: Mutation coverage expands with the fix

Targeted mutation probes SHALL cover the shared validator, journal and ledger
integrity, resource limits, replay determinism and effect-graph ordering. Only
an exact expected compiled test failure SHALL count as a kill.

**Source**: Issue #535; Phase 3 mutation gate; verification-gates audit A-06
**Tests**: `scripts/rust-kernel-mutation.ts`, `scripts/verification/mutation.ts`

#### Scenario: Survivor

- **WHEN** a mutant leaves the named test passing
- **THEN** the mutation gate fails

#### Scenario: Infrastructure failure

- **WHEN** the mutant does not compile or an unrelated test fails
- **THEN** the result is non-compiling or infrastructure-failed, not killed

### Requirement: Verification gates are not weakened

This change SHALL NOT delete a gate, lower a budget, skip a suite, remove a
manifest test, add an allowlist or re-pin a test to a defect. A gate that cannot
run SHALL be reported as not run.

**Source**: Issue #535; AGENTS.md done checklist
**Tests**: `npm run verify`, `scripts/verification/gates.ts`, `node scripts/openspec-check.ts`

#### Scenario: Disabled gate

- **WHEN** a required gate is removed or skipped
- **THEN** the review rejects the change

#### Scenario: Environment failure

- **WHEN** the host cannot run a gate
- **THEN** the evidence says not run and names the exact error
