# Night console

The night is a queue of steps played from the table. The dock names the waking
character and its ability, the step sheet collects targets and given answers, and
a private handoff shows a player their card without exposing it to the table.

## Sub-features

- `night-step` shows the current step with its actor and target mode.
- `night-target` selects targets on the ring; the dock action enables when ready.
- `night-confirm` opens the step sheet and records the decision.
- `night-skip` is offered only where the rules permit it; a mandatory wake has
  none.
- `night-queue` lists the remaining order from the table menu.
- `night-handoff` shows a private card (YOU ARE, bluffs, info) to one player.
- `night-reveal` queues a private reveal after a character or alignment change.

## How to get to it (user POV)

- `/table` during the night is the console. The dock sits at the bottom.
- The table menu holds the night order, the private cards and the log.

## Driving it with the browser harness

Preconditions:

- A game in the night phase. `seedMayorNight2()` and `seedImpAttackNight2()` in
  `scripts/browser-check.ts` are the fixtures.

- **Ready step.** Click `[data-target][data-id="1"]`. `[data-act="complete"]`
  becomes enabled; click it and `[data-act="step-confirm"]` appears.
- **Mandatory wake.** On the Imp's attack, `[data-table-dock] [data-act="skip"]`
  is absent, and so is `[data-act="step-skip"]` in the sheet. Dispatching a skip
  is rejected.
- **Queue.** Open `[data-act="menu"]`, then the queue panel `[data-panel="queue"]`.
  Click `[data-act="show-order"]`; its `aria-expanded` becomes `true` and
  `[data-panel="queue"] ol li` lists steps.
- **Private handoff.** Open the demon info card with `[data-act="show-info"]`;
  `[data-info-bluffs]` holds exactly the bluffs. Close with
  `[data-act="hide-card"]`.
- **Proof.** `node .omp/skills/verify-grimoria/verify.ts focused mandatory-skip
  queue-panel` passes, and `evidence.json` records both steps with exit code 0.

## Gotchas

- The private card is read-only and frozen; editing the game while it is open
  replaces the covered surface instead of redrawing it.
- A reveal step is not part of this surface yet; it lands with #594 and #595.
- The dock count includes host actions from the day-help sheet, so a count is
  not a role-form count.
- Reveal steps exist only at ruleset versions that queue them; an older journal
  replays with none, which is correct.
