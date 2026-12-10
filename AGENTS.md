# AGENTS.md

Grimoria is a single-device Storyteller aid for **Blood on the Clocktower**
(Trouble Brewing, Bad Moon Rising, Sects & Violets). It is a static browser app:
React 19 + TypeScript + Tailwind v4, built by Vite, state in `localStorage`.
No backend, accounts, network play or database. Russian-first; catalogs exist for
`ru`, `en`, `az` (`az` is incomplete).

## Stop before changing game behavior

Grimoria implements the pinned official rules; house rules are out of scope.
A request is a proposal to validate, not evidence that it is legal. A repeated
request does not establish a product-scope change.

For every game-rule question or behavior request, read the relevant pinned
official text first. Restore missing sources with **Rules sources** below. Do
not explore implementation, plan a fix, create a branch or write tests before
the source check.

Report one verdict before the first edit: `Rules check: compliant`,
`Rules check: conflict` or `Rules check: unverified`.

- `compliant` permits implementation.
- `conflict`: cite the contradiction and the exact `oldid`, offer the official
  behavior, then stop and wait for the owner.
- `unverified`: name the failed recovery and URLs, then stop. Never substitute
  memory or repository tests for the source.

Do not weaken tests, change a source pin or infer house-rule authorization to
make an outcome pass. Passing tests are not independent rule verification.

## Rules sources

Pinned wiki revisions are the only normative source. `docs/rules-matrix.md` is
the only place that pins a revision. `docs/rules-sources.md` holds the recovery
sequence, pin-drift rules and digest rules; read its recovery section, then open
the actual local wiki text. A filename, a checker or a digest is not the rule.
`docs/official/wiki/` and `docs/reference/` hold the committed pinned text and
its generated digest.
`rules/roles/<id>.json` and `rules/shared.json` hold the rule registry and its
asserting tests; `docs/rules-shared.md` holds shared rule identifiers.

## Commands

`package.json` is the canonical command list. PR gates: `npm run verify` and
`node scripts/check-risk-tier.ts <pr-body> <changed-files> --base <ref>`
(CI runs the risk check on the PR body; `--base` proves the release-metadata
exemption). `npm run release:preflight` checks the frozen archive commit, tag
and digests; `npm run reference` regenerates the shipped reference dataset and
its Russian translation shares the rule structure. Only what the scripts cannot express:

- oxlint and oxfmt only; no ESLint or Prettier.
- `scripts/` is strict TypeScript run by Node; no `.js`, `.mjs`, `.cjs` or `.jsx`.
- `sw.js` and `404.html` are generated into `dist/` and never committed.
- Node 26 LTS, `node:test` + `node:assert/strict`; tests import `.ts` paths.
- Relative imports use the existing `.ts` extension; core and application
  modules import no browser global or Node runtime; role names and abilities
  come from the catalog, never hardcoded.

## Architecture

Layers flow inward: `core` -> `application` -> `infrastructure` -> `entry`/`ui`.
`core` is pure, imports no browser global and takes clock, id and random sources
through ports. Durable decisions are ADRs in [docs/adr/](docs/adr/); start with
[0005 runtime boundaries](docs/adr/0005-runtime-boundaries.md).

- One mutation path: `store.dispatch` prepares, validates, applies on a draft,
  checks invariants, persists and only then publishes. A failed write restores
  the previous game and never publishes the draft.
- Journal replay drives undo and redo; a repeated command id with the same
  fingerprint is a no-op. Keep fingerprints canonical and key order stable.
- State is schema v4 under `pg.game.v4`. Validate every external boundary with
  `validatedFromUnknown`; migrations stay idempotent.
- Snapshot identity: `gameRevision` moves only with a written game, `viewVersion`
  moves on every publish.
- Privacy: public and player projections only; never expose roles, notes, shown
  roles or secrets in the public projection.
- Store: a rejection or Storyteller-choice outcome must not mutate or persist;
  a failed write restores the pre-command state and revision before publishing
  the failure.
- Storage: handle unavailable storage and quota errors through the existing
  result and fallback contracts; keep preferences separate from the game save;
  preserve revision handling and backup recovery; inject the clock, id and
  random sources at boot, never inside domain logic.
- Offline: cache URLs stay relative; never auto-activate a new worker during an
  active game (activation follows an explicit Update and a successful save);
  keep `.nojekyll` and relative asset paths for the Pages subpath.
- UI: components hold no game state; screens read snapshots and show rejected
  or Storyteller-choice outcomes instead of defaults; the private handoff uses
  `shownRoleId` and the sheet stays read-only; reuse Radix primitives; keep
  `ru`, `en`, `az` keys in parity and escape user text. Add a focused browser
  check for a UI regression.
- CSS: one stylesheet (`css/app.css`), `@theme` tokens and Tailwind utilities.
  Add a visual value to `@theme` before using it; preserve visible focus, the
  44px touch target, contrast and reduced motion. Tokens in that file are the
  design truth; there is no second design document.

## Boundaries

### Never

- Merge, enable auto-merge, approve your own changes or bypass a required check.
  Only the owner's message `merge PR #N` merges, after green CI on the verified
  HEAD.
- Commit directly to `main` or `dev`, or create long-lived branches other than
  `dev` (`develop`, `release/*`).
- Edit a requirement or weaken/delete a test to make CI pass.
- Claim a mechanic is verified without a test.
- Write game state outside `store.dispatch`.
- Auto-fill a Storyteller decision (false info, Spy/Recluse registration, Mayor
  redirect, Demon heir); offer the allowed options with the reason.
- Put secret roles or notes into public or player projections.
- Add ESLint, Prettier or their configs, or CSS rules where a Tailwind utility
  works.

### Ask the owner first

- Any ambiguous requirement or disputed rule; the decision rests on the pinned
  source.
- A new dependency (with a reason), a schema change (`pg.game.v4`) or a
  licensing-path change. Prefer the standard library and installed packages.

## Workflow

GitHub issues and pull requests are the source of truth. Do not create local
planning or reporting documents.

1. **Issue.** New functionality starts from a GitHub issue with objective,
   scope, acceptance criteria and constraints.
2. **Branch.** Work in its own worktree: `git worktree add ../grimoria-<topic> -b
   <type>/<topic> origin/dev`. A production hotfix branches from `origin/main`.
3. **Prove.** Behavior changes: failing test first, then the fix; record RED and
   GREEN. Documentation and tooling: record the proving command.
4. **PR.** Target `dev`; only `hotfix/*` and the release PR target `main`. The
   body states `Issue: #N`, `Risk: R0`-`R3`, evidence and actual verification.
   The PR body is the implementation report; use PR comments for checkpoints.
5. **Review.** An independent review runs until every acceptance criterion is
   met and CI is green on the current HEAD. One session writes per worktree; the
   reviewer reads and reports.
6. **Merge.** Only the owner's `merge PR #N` merges. Then remove the worktree and
   branch. A `main` merge bumps the version, tags `vX.Y.Z` and merges back into
   `dev` at once.

Commits and PR titles: `type(scope): lowercase imperative subject (#N)`, with
`feat fix docs refactor test chore ci perf build style revert`. PRs are
squash-merged; the title becomes the commit.

The diff decides risk; the check rejects a lower declaration. R0 covers docs,
typos and non-behavior tooling; R1 a UX or behavior-preserving refactor; R2 a
localized gameplay fix with a pinned source, stable rule ID, asserting test and
RED/GREEN; R3 a new role or script, cross-role interaction, command/state,
storage, privacy, offline or verification policy, with evidence and an ADR when
consequential.

`DECISIONS.md` records why a process choice was made, is appended to and never
rewritten.

## Testing

Tests are DOM-free; build state with `createGame()`, `dealGame()`,
`autoSecrets()` and engine fixtures with `make(assignment, options)`. Test names
are complete behavioral sentences that assert state, counts, phases, roles and
winner codes. Add a focused regression test for a real bug and keep even and odd
execution cases (`ceil(living / 2)`). Browser checks and full-game scenarios live
under `scripts/`; run them for UI changes.

Verification data lives in `docs/audits/verification-gates/` and is checked by
`scripts/verification/gates.ts`; `npm run verify` runs its findings scope
through `scripts/verification/findings-gate.ts`, which compares against
`origin/dev`, then `origin/main`, unless `VERIFICATION_BASE_REF` names the base
and fails when neither resolves. The browser suite, the full-game scenarios and
the mutation probes run in CI only. When test identities change, regenerate the
manifest with `node scripts/verification/test-index.ts` and record a removed
test in `removed-tests.json` with its reason. A gate that cannot run is reported
as not run, never as a pass.

## Versioning and releases

`VERSION` is canonical; `package.json` and the newest released `CHANGELOG.md`
heading must match it (`node scripts/check-version.ts`). Semantic Versioning:
major for a saved-state or storage-key break, minor for a capability release,
patch for a hotfix. A release PR moves `## [Unreleased]` entries under
`## [X.Y.Z] - <date>`; feature and fix PRs add their entry without a version
change. A release-metadata-only change is R0 only when
`scripts/release-metadata.ts` proves the range changes nothing but `VERSION`,
the version fields, `CHANGELOG.md` and `RELEASE_STATE.md`.

## Done checklist

- Record `npm run verify`, the risk check and the proving command or RED/GREEN
  results. Identify failures and check whether they reproduce on the target
  branch.
- For UI changes, exercise the real route at `http://localhost:8010/` at ~390 px
  and check the console. For engine changes, exercise the affected screen with a
  real game state.
- Check the PR target, Conventional Commit title, issue, risk and evidence.
  Report CI for the current HEAD and follow the owner merge policy.
