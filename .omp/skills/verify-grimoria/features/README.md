# Grimoria verification map

The maintained source for proving Grimoria's user-facing behavior. Read this
index, then use the matching feature file as the recipe. Every recipe drives the
built artifact at `http://127.0.0.1:<dynamic>/pocket/` through the repository's
own harness; nothing here re-implements a check.

## Baseline preconditions

- Run `node .omp/skills/verify-grimoria/verify.ts doctor` and require no `FAIL`.
- Build the artifact with `BASE_PATH=/pocket/`; every level does this itself.
- Set `PG_SCENARIO_WORKERS` (default 3) to bound scenario concurrency.
- State lives in `localStorage` under `pg.game.v4`; a fresh browser context is a
  fresh game, so each case starts clean without a data directory.
- Never drive an instance another run started; each level owns its port.

## Driving conventions

- Prefer the repository's own cases: `PG_BROWSER_CHECK=<name>` runs one entry of
  the `browserCases` registry in `scripts/browser-check.ts`.
- Selectors in the map are the stable handles the app publishes: `data-act`,
  `data-route` (on `document.body`), `data-seat-open`, `data-target`,
  `data-bmr-death`, `data-reveal-*`.
- Navigation inside a running page is a `history.pushState` plus a `popstate`
  event under `/pocket/`; `scripts/scenario-kit.ts` `gotoRoute` shows the shape.
- Treat every command as literal.
- Restore state after a mutation by starting a new context or reloading; never
  hand-edit a save to make a case pass.

## Proof and skip reporting

- Capture the user action and the resulting state, not only the final screen.
- A UI pass is the check's own assertions plus the screenshot the case writes.
- Report an unreachable path with the attempted command and the unmet
  precondition; do not prove it through a different path.
- A skipped case is reported as not run, never as a pass.

## Feature entry contract

Each feature file starts with an H1 and one paragraph. Then exactly four H2
sections in this order: `Sub-features`, `How to get to it (user POV)`,
`Driving it with the browser harness`, `Gotchas`.

## Features

- [Setup and bag](./setup-and-bag.md) covers the script choice, seat count, bag
  composition and dealing.
- [Seats and roles](./seats-and-roles.md) covers the seat ring, reordering before
  the start and the locked order after it.
- [Secrets and obligations](./secrets-and-obligations.md) covers the Storyteller
  secret setup and its obligation checkmarks.
- [Night console](./night-console.md) covers playing a night step by step, the
  dock, the queue and the private handoffs.
- [Day, vote and result](./day-vote-result.md) covers dawn, nomination, voting,
  execution and the game-end chronicle.
