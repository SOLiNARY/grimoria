# Setup and bag

A Storyteller picks a script, sets the seat count, fills the bag with characters
and deals. The bag editor refuses an illegal composition and explains why.

## Sub-features

- `bag-open` reaches `/bag` and shows the composition before the deal.
- `bag-script` selects an official script (Trouble Brewing, Bad Moon Rising,
  Sects & Violets) or a manual pool.
- `bag-count` sets the seat count, which fixes the composition rule.
- `bag-edit` adds and removes role tokens; the status line reports legality.
- `bag-deal` commits the bag and moves to the seat screen.
- `bag-race` keeps two tabs from seeding two different bags.

## How to get to it (user POV)

- Open `/bag` from the home screen or from the app bar.
- Choose a script; the recommended set pre-fills the bag.
- Move to the manual tab to build a custom pool.

## Driving it with the browser harness

Preconditions:

- `verify.ts doctor` reports no `FAIL`.
- A fresh page at `/pocket/`.

- **Open the bag.** Navigate to `/pocket/bag`. The `#bag-composition` element and
  `.bag-status.is-ok` appear once the bag is legal.
- **Manual pool.** Choose the manual tab. Click `[data-tab="manual"]`.
  `[data-act="clear"]` empties the pool and the status stops reporting legal.
- **Pick a role.** Click `.bag-role[data-role="mayor"]`. The token leaves the
  pool list and appears in `.bag-selected`.
- **Undo.** Click `[data-act="undo"]`. `.bag-selected .bag-token` returns to the
  previous count and `.bag-status.is-ok` returns.
- **Legal commit.** Click `[data-act="use"]` on the setup ring screen. The app
  moves to `/seat` and `document.body.dataset.route` reads `seat`.
- **Two-tab race.** Open two pages at once and let both reach `/bag`. Only one
  bag is seeded; the second tab adopts it instead of overwriting. Covered by
  `PG_BROWSER_CHECK=first-bag-race`.
- **Failed save.** A refused `localStorage.setItem` leaves the previous bag in
  place and `[data-act="undo"]` stays enabled for a retry. Covered by
  `PG_BROWSER_CHECK=bag-edit-races`.
- **Proof.** `node .omp/skills/verify-grimoria/verify.ts focused first-bag-race`
  passes, and the run's `evidence.json` records exit code 0.

## Gotchas

- The status line is a class (`.bag-status.is-ok`), not an ARIA live region; wait
  for the class, not a timeout.
- A manual pool that mixes editions may open a mixed-script panel instead of
  dealing; that path belongs to `mixed-script`, not this feature.
- Undo in `/bag` is setup history, separate from the in-game journal; a second
  tab's edit invalidates it.
- Seeding writes `pg.game.v4`; a case that wants a clean game must use a new
  browser context rather than clearing storage mid-run.
