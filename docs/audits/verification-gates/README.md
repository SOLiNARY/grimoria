# Permanent semantic verification gates

Issue: #332. Parent epic: #200. Base commit: `5f079e1` (`origin/dev`).

This directory turns the official rules, the engine rule matrix and the UI
semantic contracts into a repeatable gate. It does not claim that the product is
correct: it proves that the committed data is current and consistent, and it
registers every rule and contract that lacks executable evidence. The state of
that evidence is read below, not assumed.

## What the gate proves

| Layer | Data / test | Command |
|---|---|---|
| Official rules | Atomic rules from the official-rules audit | `build-trace.ts` |
| Engine rules | Rows from `rules/roles/*.json`, `rules/shared.json`, labels checked against `docs/rules-matrix.md` | `build-trace.ts`, `sync-rules-matrix.ts` |
| UI contracts | Contracts from the UI semantic audit | `build-trace.ts` |
| Test identity | Indexed node tests and browser cases, with skip state | `test-index.ts` |
| Uncovered register | every rule and contract without executable evidence | `build-uncovered.ts` |
| Trace matrices | `reports/traceability-matrix.md`, `reports/ui-contract-test-matrix.md` | `render-matrix.ts` |
| Verified gate | trace current, cited verified tests executed, UI test refs, command scope, coverage pinning, architecture | `gates.ts --scope=verified` |
| Findings gate | non-compliant UI contracts, weak engine rules, missing UI actions, stale citations, regression suite | `gates.ts --scope=findings` |
| Mutation | Critical projections/gates, each with a green baseline | `mutation.ts` |

## Semantics

- `atomic-map.json` is the only way an official rule becomes verified. An entry
  maps one official rule ID to the engine rows whose documented requirement
  covers that sentence. No entry means `ROLE_LEVEL_ONLY`: the rule is registered
  as uncovered, because another rule for the same character passing proves
  nothing about this sentence.
- An engine rule is `verified` only when a current test whose name carries the
  rule ID exists **and executes**. A skipped or todo declaration is not evidence,
  and becoming skipped counts as removed coverage.
- `check-acceptance.ts` proves a `verified` row through the cited test **name**:
  it reads the TAP entries of the cited file and requires that name to be among
  the passing entries, not that the whole file exit zero. A cited file may hold
  red cases for open findings, so one red test does not invalidate another
  rule's citation; a cited name that fails or did not run still fails.
- The findings gate is a different mechanism: `gates.ts --scope=findings` fails
  while the register has open entries, and the register includes a red case in
  `scripts/verification/findings.test.ts`. A red finding keeps that gate red
  until it is fixed (#710).
- A `ui` command needs a dispatch site outside comments. A contract marked
  `BROWSER_VERIFIED` needs `scripts/browser-check.ts`; `CONTRACT_TESTED` and
  `COMPONENT_TESTED` need a node test file.
- A UI contract `source` is existence-checked: every token that names a file
  path (a separator or a source extension) must resolve, and a brace list is
  expanded. A note such as `publicGameView` names a symbol, not a file, and is
  skipped.
- A verified official rule cannot be downgraded silently: losing its
  `atomic-map.json` entry fails unless `removed-verification.json` records it.
- `test-manifest.json` is a no-silent-deletion pin. With
  `VERIFICATION_BASE_REF` set, every identity that disappears or becomes skipped
  must be listed in `removed-tests.json` with a reason, and an entry for a test
  that still exists fails the gate.

## Current status and historical evidence

Use `traceability.json`, `uncovered.json`, `atomic-map.json` and
`test-manifest.json` for the committed inventory. Run the checks below and
inspect CI at the exact reviewed commit before claiming a passing result.
The [2026-11-20 audit-era guide](https://github.com/hose1021/grimoria/blob/77e1e926404b66b1e99cbfcb229ba51420db69ad/docs/audits/verification-gates/README.md)
preserves the previous historical counts and reported results; they are not
current-branch proof.

An empty findings register means no registered finding. It does not prove that
every official rule is implemented or asserted: role-level matches do not
substitute for reviewed sentence-level evidence. Do not infer verification
from test names or aggregate passing-test counts.

## Commands

```sh
npm ci
node scripts/verification/test-index.ts
node scripts/verification/build-trace.ts
node scripts/verification/build-uncovered.ts
node scripts/verification/render-matrix.ts
node scripts/verification/gates.ts --scope=verified
node scripts/verification/findings-gate.ts
node scripts/verification/mutation.ts
node --test scripts/verification/source-text.test.ts scripts/verification/gate-rules.test.ts
```

`traceability.json` and `test-manifest.json` are committed. `reports/` is
ignored: `build-uncovered.ts` and `render-matrix.ts` regenerate it on demand, and
their `--check` mode compares the result. The gate fails when a committed file is
stale or a regenerated file differs, so a rule ID, contract ID or test cannot
disappear silently.

## Test layers

1. **Gate self-tests** (`source-text`, `gate-rules`): the scanners and the
   coverage pin, in the `semantic` job.
2. **Fast semantic** (`semantic` job): trace/manifest/uncovered/matrix checks,
   architecture, action classification, contract/selector/model tests.
3. **Extended integration**: existing `npm test`, `check-acceptance`, the full
   Playwright suite in `ci.yml`.
4. **Targeted browser**: the existing Playwright suite covers `/table`, `/bag`,
   `/seat`, `/player`, `/reference`, night/day, privacy, reload and languages.
   No TSX test transformer is added; the browser is the component oracle.
5. **Findings** (each PR, red): `gates.ts --scope=findings` plus
   `scripts/verification/findings.test.ts`. The gate is red while the register
   holds an open entry, a red regression case included. The acceptance check
   separately cites single test names, so it does not turn that red case into a
   failure of an unrelated verified rule.
6. **Mutation** (weekly/dispatch): probes on critical selectors and gates; see
   `scripts/verification/mutation.ts` for the current inventory.

## Limits

The gate cannot prove that a test asserts the rule it names; mutation probes and
review are that control. Sentence-level equivalence exists only for the reviewed
atomic entries. A listed contract test may not exercise its contract (the retired audit A-10).
Role/topic candidates remain visible in the matrix for that review.

## Files

- `traceability.json` — machine-readable Official Rule → engine rule → UI contract.
- `reports/traceability-matrix.md` — generated official-rule matrix, not tracked.
- `reports/ui-contract-test-matrix.md` — generated UI-contract matrix, not tracked.
- `test-manifest.json` — committed test identity baseline with skip state.
- `atomic-map.json` — reviewed official-rule → engine-rule mappings.
- `removed-verification.json` — allowed mapping downgrades with reasons.
- `removed-tests.json` — allowed test-identity removals with reasons.
- `reports/uncovered.json` — every uncovered rule/contract with reason and task, regenerated.
- `command-scope.json` — UI/product/internal/missing command classification.
- `known-findings.md` — red regression tests, carried open items and linked
  issues.
