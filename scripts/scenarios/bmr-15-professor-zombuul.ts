// Bad Moon Rising, 15 players: after the Zombuul fakes its first death, the
// host plays the Professor's step. The living Zombuul registers dead, so the
// table must offer its seat as the dead player the Professor chooses. The
// ability is spent, the Zombuul stays alive and registered dead, and nobody
// is resurrected.
import {
  runScenario,
  seedGame,
  playDay,
  skipNight,
  advanceStep,
  currentStep,
  snapshot,
  settle,
  assert,
} from "../scenario-kit.ts";
import type { Page } from "../playwright.ts";

/** Reads the Professor's spent flag and the log/death bookkeeping. Read-only. */
async function professorOutcome(page: Page) {
  return page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const professor = Object.values(store.state.players).find(
      (player) => player.roleId === "professor",
    );
    return {
      used: Boolean(professor && professor.used && professor.used.professor),
      revived: store.state.log.filter((entry) => entry.consequence === "revived").length,
      deaths: store.state.deaths.map((death) => death.playerId),
    };
  });
}

await runScenario("bmr-15-professor-zombuul", async ({ page }) => {
  await seedGame(page, {
    edition: "bmr",
    assignment: {
      1: "professor",
      2: "chambermaid",
      3: "courtier",
      4: "fool",
      5: "gambler",
      6: "exorcist",
      7: "grandmother",
      8: "sailor",
      9: "tealady",
      10: "goon",
      11: "tinker",
      12: "assassin",
      13: "devilsadvocate",
      14: "mastermind",
      15: "zombuul",
    },
    bluffs: ["innkeeper", "minstrel", "pacifist"],
  });

  // Fixture setup, not a host action: night 1 has no rule under test, so every
  // step is skipped as a recorded night could skip it.
  await skipNight(page);

  // The Zombuul's first execution is its fake death: alive, registered dead.
  await playDay(page, { execute: "15" });
  let shot = await snapshot(page);
  const faked = shot.players.find((player) => player.id === "15");
  assert.deepEqual(
    { alive: faked?.alive, registeredDead: faked?.registeredDead },
    { alive: true, registeredDead: true },
    "the Zombuul survives its first execution and registers dead",
  );
  await playDay(page, {});

  // Night 2 opens after the fake death. Skip to the Professor's step; those
  // earlier steps are fixture setup, not the choice under test.
  for (let guard = 0; guard < 40; guard += 1) {
    const step = await currentStep(page);
    assert.ok(step, "a night step or the end-night control must exist");
    if (step.roleId === "professor") break;
    await advanceStep(page);
  }
  const step = await currentStep(page);
  assert.equal(step?.roleId, "professor", "the Professor wakes on night 2");

  // The host's real choice: the living Zombuul's seat is selectable because it
  // registers dead, then the step is confirmed through the console.
  const seat = page.locator('[data-target][data-id="15"]');
  assert.equal(await seat.count(), 1, "the Zombuul's seat is a Professor target");
  assert.equal(await seat.isEnabled(), true, "the registered-dead Zombuul seat is selectable");
  const before = await professorOutcome(page);
  await seat.click();
  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-act="step-confirm"]');
  await page.locator('[data-act="step-confirm"]').click();
  await settle(page);

  const after = await professorOutcome(page);
  shot = await snapshot(page);
  const zombuul = shot.players.find((player) => player.id === "15");
  assert.deepEqual(
    {
      used: after.used,
      revived: after.revived,
      zombuulAlive: zombuul?.alive,
      zombuulRegisteredDead: zombuul?.registeredDead,
      deaths: after.deaths,
    },
    {
      used: true,
      revived: 0,
      zombuulAlive: true,
      zombuulRegisteredDead: true,
      deaths: before.deaths,
    },
    "the Professor spends the ability on the Zombuul and resurrects nobody",
  );

  return "the table offered the registered-dead Zombuul to the Professor and resurrected nobody";
});
