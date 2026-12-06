---
name: verify-grimoria
description: >
  Project-local verification for Grimoria, the Blood on the Clocktower
  Storyteller app. Drive the real built artifact at http://127.0.0.1:<port>/pocket/
  and prove a change at three levels: focused (one browser case), PR (typecheck,
  lint, unit tests, semantic gates, the browser cases the change touches) and
  release (npm run verify, the full gates, all full-game scenarios, the full
  Playwright suite, version and release preflight). Use when asked to verify,
  prove, reproduce or smoke-test a Grimoria change, to confirm a UI fix at
  390 px, to check a PR before review, or to validate a release candidate.
argument-hint: doctor | focused <check>... | pr [check]... | release
---

# Verify Grimoria

Grimoria has no dev server contract to remember and no second harness to learn.
The repository already owns the browser checks, the full-game scenarios, the
build and the semantic gates. This skill runs those in an isolated run and keeps
the proof.

**Never invent a check.** If a proof needs a selector or a step the repository
does not already exercise, add the case to `scripts/browser-check.ts` in a
normal PR, then reference it here. The map in `features/` names the entry points;
it never replaces the assertions.

## Launch

Nothing to start by hand. Each level boots the app itself:

- The browser checks build their own `BASE_PATH=/pocket/` artifact into a private
  temp directory and serve it with `scripts/serve-dist.ts` on a dynamic port.
- The scenario runner builds one artifact per run and passes it to each scenario.
- `scripts/serve-dist.ts` is also a CLI for a manual look:

  ```sh
  BASE_PATH=/pocket/ node node_modules/vite/bin/vite.js build --mode test
  BASE_PATH=/pocket/ node scripts/build-fallback.ts --root dist
  BASE_PATH=/pocket/ node scripts/build-offline.ts --root dist --out dist/sw.js
  node scripts/serve-dist.ts --root dist --prefix /pocket/ --port 8010
  ```

  Then open `http://127.0.0.1:8010/pocket/`. Teardown is `Ctrl-C`; the port is
  the only state.

Playwright is external to the repository. The helper resolves it from the
repo's own `node_modules`, or from `PLAYWRIGHT_MODULE` when set.

## Doctor

```sh
node .omp/skills/verify-grimoria/verify.ts doctor
```

Read-only. It answers "is this checkout worth driving?": Node 26+, installed
dependencies, a resolvable Playwright ESM entry, a downloaded Chromium, and
whether `dist/` is a project-subpath build. A `FAIL` line blocks; `INFO` does
not, because every level builds its own artifact. Run it first whenever a check
fails for an environmental reason.

## Drive

Pick the level the question needs. Each writes logs, screenshots and
`evidence.json` to `$TMPDIR/grimoria-verify/<timestamp>-<pid>/` (override with
`GRIMORIA_EVIDENCE_DIR`) and prints the directory. Cleanup removes only the
run's temp build; the evidence survives.

### Focused: one browser case

The cheapest proof of a UI change. Use the case that already covers the surface.

```sh
node .omp/skills/verify-grimoria/verify.ts focused reveal-placards
node .omp/skills/verify-grimoria/verify.ts focused reference-reading adjudication-persistence
```

Each name must be an entry of the `browserCases` registry in
`scripts/browser-check.ts`. List the ones a focused run may start with:

```sh
node -e 'import("./scripts/browser-check.ts").then(({browserCases})=>
console.log(browserCases.filter(c=>c.focused).map(c=>c.name).join("\n")))'
```

A case marked `focused: false` is a legacy sequence that shares page state with
its predecessors. The harness refuses to start it alone.

### PR: the checks a reviewer reruns

```sh
node .omp/skills/verify-grimoria/verify.ts pr reveal-placards
```

Runs typecheck, lint, format, `npm test`, the verified semantic gate and the
manifest check, then each named browser case. Omit the case names for a code
change that touches no UI surface.

### Release: the candidate gate

```sh
node .omp/skills/verify-grimoria/verify.ts release
```

Runs `npm run verify`, `gates.ts --scope=all`, all full-game scenarios, the full
Playwright suite, `check-version.ts` and `release:preflight`. Use it only on a
release candidate whose release metadata already matches `VERSION`. The scenario
runner builds its own `/pocket/` artifact, so the root-base `dist/` that
`npm run verify` leaves behind is not reused.

Isolation: each run owns its temp tree, its evidence directory and a dynamic port
per server. Every step starts from an environment with `PG_BROWSER_CHECK`,
`PG_SKIP_BUILD`, `PG_SCENARIO_DIST`, `BASE_PATH` and `VERIFICATION_BASE_REF`
removed, so a shell export cannot narrow a release to one check, point it at a
stale artifact, or skip the coverage-removal comparison. The semantic gate
compares against `git merge-base HEAD origin/dev`, then `origin/main`, then
`HEAD^`. Two `focused` runs can proceed in parallel; the Chromium download cache
and `npm run verify`'s `dist/` are shared, so do not run two `release` runs at
once.

## Evidence

- **Provenance.** Before the first step, `evidence.json` records the start HEAD,
  branch and whether `git status --porcelain` was clean. After the last step it
  records the end HEAD and tree. The `proof` field is `exact-head` only when both
  match and the tree was clean all along, `dirty-tree` for uncommitted work, and
  `unstable` when HEAD or the tree changed during the run, which fails the level.
- **Mode.** Each result records the mode it actually ran, `full` or
  `focused:<name>`, so a log cannot claim a suite it did not execute. A passing
  check prints only `PASS <name>`; a failing one prints the assertion message, so
  read the log for the reason and `evidence.json` for the verdict.
- **Screenshots.** Copied from the run's `tmp/pocket-grimoire-check/` into
  `screenshots/` before the temp build is deleted, so they outlive the process.
  A case that takes no screenshot contributes none; that is not a failure.
- **Failure captures.** When a step fails, its temp tree is kept and the scenario
  run's capture directories are copied to `captures/`, so a failing run still
  has its images at a stable path.
- **Proof standard.** A pass is the check's own assertions against the built
  artifact, never a claim in a PR body. Cite the run directory, the step name, its
  mode and the HEAD `evidence.json` recorded. Only an `exact-head` run proves a
  commit; a `dirty-tree` run proves the working tree alone.

`pr` is a fast subset, not the PR gate. The gate is `npm run verify`
(`AGENTS.md`); `pr` covers typecheck, lint, format, unit tests, the verified
semantic gate, the manifest and the named cases, and it omits the rule registry,
the type-policy check, the script test suite, the official checks and the
role-ownership ledger. Run `release`, or `npm run verify`, before a PR claims a
green gate.

Report a step that could not run as not run. Never as a pass.

## Cleanup

Levels clean up after themselves. To reclaim older evidence:

```sh
ls "$TMPDIR/grimoria-verify"
rm -rf "$TMPDIR/grimoria-verify/<old-run>"   # only after the proof is cited
```

Never kill the app by process name; there is no long-lived process to kill
except a manual `serve-dist.ts` you started, which `Ctrl-C` ends.

## Features

- [Setup and bag](./features/setup-and-bag.md) covers building a script, seat
  count and dealing.
- [Seats and roles](./features/seats-and-roles.md) covers the seat ring, role
  assignment and the locked order after the game starts.
- [Secrets and obligations](./features/secrets-and-obligations.md) covers the
  Storyteller secret setup and its obligation checkmarks.
- [Night console](./features/night-console.md) covers playing a night step by
  step and the private handoffs.
- [Day, vote and result](./features/day-vote-result.md) covers dawn, nomination,
  voting, execution and the game-end chronicle.

## Maintaining this helper

`verify.ts` exports `planSteps`, `baseEnv`, `readTree` and `proofOf`.
`scripts/verification/verify-grimoria.test.ts` pins the plan against a hostile
inherited environment and the provenance labels. The verification workflow runs
that test, the `pr` and `release` levels run it as `helper-tests`, and the helper
sits in the typecheck, lint and format paths.

## Adjacent guarantees

This skill runs the repository's checks. It does not own them. Point a review at
the existing owner of each behavior:

- Persistence, replay and undo: `src/entry/store.test.ts` and
  `adjudicationPersistence` in `scripts/browser-check.ts`.
- Offline and the service worker: `src/entry/offline.test.ts`,
  `src/infrastructure/offline/offline-worker.test.ts` and
  `scripts/serve-dist.test.ts`.
- Privacy of roles, notes and secrets: `privateRevealPlacards`,
  `cerenovusMadnessStaysPrivate` and `vortoxFalseInformationLabel` in
  `scripts/browser-check.ts`, plus `src/application/read-models/`.

## Related

- `scripts/browser-check.ts` owns every browser assertion.
- `scripts/scenarios/` owns the full-game rule scenarios.
- `scripts/verification/gates.ts` owns the semantic trace.
- `AGENTS.md` "Done checklist" names the checks a change must report.
