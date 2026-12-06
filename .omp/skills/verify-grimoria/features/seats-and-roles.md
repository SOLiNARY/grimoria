# Seats and roles

The seat screen arranges players around the table and assigns characters. Before
the deal the order is editable; once the game starts the order is locked, because
neighbour-dependent abilities depend on it.

## Sub-features

- `seat-ring` renders the player ring at `/seat` before and after the deal.
- `seat-reorder` swaps seats by dragging or by tapping two seats.
- `seat-lock` hides the commit control and refuses a reorder after the start.
- `seat-role` assigns a character to a seat and reads it back.

## How to get to it (user POV)

- Open `/seat` from the setup flow or the app bar.
- Tap a seat to select it, tap a second seat to swap.

## Driving it with the browser harness

Preconditions:

- A dealt or seeded game; `seed(7, "deal")` in `scripts/browser-check.ts` is the
  setup-phase fixture.

- **Setup ring.** Navigate to `/pocket/seat` with a game in phase `deal`.
  `.seat-ring` appears, `[data-seat-locked]` is absent, and `[data-act="use"]`
  is present.
- **Select a seat.** Click `.seat-item` at index 0. `.seat-status` reads
  `Выбрано место 1` and the seat's `aria-label` names `Место 1`.
- **Swap.** Click `.seat-item` at index 1. `.seat-status` names the swap. The
  ring order changed in `store.state.order`.
- **Undo.** Click `[data-act="undo"]`. The status reports the undo and the order
  returns.
- **Locked order.** Start the night, then open `/seat`. `[data-seat-locked]` is
  present and `[data-act="use"]` is absent. Dispatching `setOrder` is rejected
  and `store.state.order` is unchanged.
- **Proof.** `node .omp/skills/verify-grimoria/verify.ts focused seat-lock`
  passes and `evidence.json` records `browser-seat-lock` with exit code 0. A
  passing check prints only its name; the assertion text appears in the log only
  when it fails.

## Gotchas

- After the game starts the lock is the point: a case that reorders a started
  game is testing a refused path, not a working one.
- A seat tap on `/table` opens the player sheet; only `/seat` edits the order.
- A registered-dead player stays alive on the ring but is excluded from the
  nomination picker; do not treat that exclusion as a seat bug.
- The ring is width-sensitive; assert at the viewport the case sets, not by
  default.
