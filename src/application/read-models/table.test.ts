import test from "node:test";
import assert from "node:assert/strict";
import {
  RULESET_VERSION,
  activeEffects,
  applyCommand,
  autoSecrets,
  butlerMaster,
  canonicalState,
  currentStep,
  dealGame,
  demonChangePending,
  executionThreshold,
  infoForStep,
  isImpaired,
  protectionFor,
  secretsErrors,
  setupErrors,
  soldierSafe,
  stepProgress,
} from "../../core/engine/index.ts";
import { ANY_STEP_RESURRECTS_RULESET_VERSION } from "../../core/engine/command-versions.ts";
import { createGame, livingPlayers } from "../../core/model/state.ts";
import { badMoonRisingScript, sectsAndVioletsScript } from "../../core/model/scripts.ts";
import type { CommandInput } from "../../core/commands/contracts.ts";
import type { Command, Effect, GameState, NightStep } from "../../core/model/types.ts";
import { previewOnState } from "../dispatch/preview.ts";
import {
  abnormalLedgerConsumer,
  artistProjection,
  barberPromptProjection,
  jugglerProjections,
  mayorRedirectNeeded,
  madnessReviewProjection,
  nominatorChoices,
  professorSeatDisabled,
  progressProjection,
  resurrectChoices,
  registrationChoicesProjection,
  savantProjection,
  seatProjection,
  setupProjection,
  secretsProjection,
  stepProjection,
  survivalProjection,
  tableProjection,
  targetBounds,
} from "./table.ts";

test("Juggler panels show only their holder's recorded guesses (SNV-JUGGLER-01)", () => {
  const state = createGame(7);
  state.script = sectsAndVioletsScript();
  state.phase = "day";
  state.day.number = 1;
  state.players["1"].roleId = "philosopher";
  state.players["1"].used.philosopherAbility = "juggler";
  state.players["2"].roleId = "juggler";
  const panels = () => jugglerProjections(state).map(({ holder, guesses }) => [holder.id, guesses]);
  const legacy = { holderId: "2", day: 1, guesses: { "5": "poisoner" } };
  state.juggler = legacy;
  assert.deepEqual(panels(), [
    ["1", null],
    ["2", legacy.guesses],
  ]);

  state.jugglers = { "1": { holderId: "1", day: 1, guesses: [] }, "2": legacy };
  state.juggler = state.jugglers["1"]!;
  assert.deepEqual(
    panels(),
    [
      ["1", []],
      ["2", legacy.guesses],
    ],
    "zero guesses is a record",
  );
  state.players["1"].used.juggler = true;
  assert.deepEqual(panels(), [["2", legacy.guesses]], "a resolved holder no longer guesses");
});

const ASSIGNMENT: Record<string, string> = {
  "1": "mayor",
  "2": "chef",
  "3": "empath",
  "4": "poisoner",
  "5": "imp",
  "6": "recluse",
};

let sequence = 0;

function scene(count = 6): GameState {
  const game = createGame(count);
  for (const player of Object.values(game.players)) {
    player.claimed = true;
    player.name = "Player " + player.seat;
  }
  game.setup.count = count;
  game.setup.roles = [...new Set(Object.values(ASSIGNMENT))];
  game.setup.bluffs = [];
  dealGame(game, { assignment: ASSIGNMENT });
  autoSecrets(game);
  game.phase = "seat";
  return game;
}

/** Apply one command and assert the screen projection still equals the engine. */
function play(state: GameState, command: CommandInput): void {
  sequence += 1;
  const result = applyCommand(state, {
    ...command,
    id: `projection-${sequence}`,
    rulesetVersion: RULESET_VERSION,
  } as Command);
  assert.equal(result.status, "allowed", `${command.type} is allowed`);
  expectProjectionEqualsEngine(state);
}

function touching(state: GameState, step: NightStep, targetIds: string[]): Effect[] {
  const ids = [step.actorId || "", ...targetIds];
  return activeEffects(state, null).filter(
    (effect) =>
      (effect.sourceId != null && ids.includes(String(effect.sourceId))) ||
      (effect.targetId != null && ids.includes(String(effect.targetId))),
  );
}

function expectProjectionEqualsEngine(state: GameState): void {
  const projection = tableProjection(state);
  assert.deepEqual(projection.step, currentStep(state));
  assert.deepEqual(projection.progress, stepProgress(state));
  assert.deepEqual(projection.progress, progressProjection(state));
  assert.deepEqual(projection.pendingDemonChange, demonChangePending(state));
  assert.equal(projection.living, livingPlayers(state).length);
  assert.equal(projection.threshold, executionThreshold(livingPlayers(state).length));
  // The engine's current step is the first open one in the queue.
  assert.equal(
    projection.step,
    state.night.queue.find((step) => !step.done && !step.skipped) || null,
  );
  // The threshold is the at-least-half rule, not a copy of the engine call.
  assert.equal(projection.threshold, Math.ceil(projection.living / 2));
  for (const player of Object.values(state.players)) {
    const seat = seatProjection(state, player.id);
    assert.equal(seat.impaired, isImpaired(state, player.id));
    assert.equal(seat.protected, Boolean(protectionFor(state, player.id)));
    assert.equal(
      seat.safeFromAttack,
      Boolean(protectionFor(state, player.id)) || soldierSafe(state, player.id),
    );
    assert.equal(seat.butlerMasterId, butlerMaster(state, player.id));
  }
  const step = projection.step;
  if (!step) return;
  const derived = stepProjection(state, step);
  assert.deepEqual(derived.info, infoForStep(state, step));
  assert.deepEqual(derived.effects, touching(state, step, []));
  assert.equal(derived.actorImpaired, step.actorId ? isImpaired(state, step.actorId) : false);
  assert.equal(derived.needsRedirect, mayorRedirectNeeded(state, step, ""));
}

/** A table row: the commands the screen issues in one phase, asserted after each. */
interface Row {
  name: string;
  play: (state: GameState) => void;
}

function skipOpenSteps(state: GameState): void {
  for (let step = currentStep(state); step; step = currentStep(state)) {
    fixtureSkip(state, step);
  }
}

function skipUntil(state: GameState, roleId: string): void {
  for (let step = currentStep(state); step && step.roleId !== roleId; step = currentStep(state)) {
    fixtureSkip(state, step);
  }
}

// The projection tests advance the night as a fixture, not as a host action, so
// a mandatory step is skipped under the version that allowed it.
function fixtureSkip(state: GameState, step: NightStep): void {
  sequence += 1;
  const result = applyCommand(state, {
    id: `projection-${sequence}`,
    type: "skipStep",
    payload: { key: step.key, reason: "projection test" },
    rulesetVersion: ANY_STEP_RESURRECTS_RULESET_VERSION,
  } as Command);
  assert.equal(result.status, "allowed", "the fixture skip is allowed");
  expectProjectionEqualsEngine(state);
}

const SCENARIO: Row[] = [
  {
    name: "start the first night",
    play: (state) => {
      play(state, { type: "startNight", payload: {} });
      // Independently derived: six living players, an untouched three-step queue.
      const projection = tableProjection(state);
      assert.deepEqual(projection.progress, { done: 0, total: 3 });
      assert.equal(projection.living, 6);
      assert.equal(projection.threshold, 3);
    },
  },
  {
    name: "skip the Poisoner",
    play: (state) => {
      const step = currentStep(state);
      assert.equal(step?.roleId, "poisoner", "the Poisoner wakes first");
      fixtureSkip(state, step!);
      assert.deepEqual(tableProjection(state).progress, { done: 1, total: 3 });
    },
  },
  {
    name: "complete the Chef with the Recluse registered evil",
    play: (state) => {
      const chef = currentStep(state);
      assert.equal(chef?.roleId, "chef", "the Chef wakes after the Poisoner");
      assert.equal(chef?.key, state.night.queue[1]?.key);
      // Independently derived: one evil adjacent pair (Poisoner, Imp) before the
      // registration, two once the Recluse registers evil.
      assert.equal(infoForStep(state, chef!).value, 1);
      const registrations = { "6": "evil" };
      play(state, {
        type: "completeNightStep",
        payload: { key: chef!.key, registrations, given: { value: 2 } },
      });
      const stored = state.night.queue.find((step) => step.key === chef!.key)!;
      assert.equal(stored.given!.value, 2, "the host's count is the recorded answer");
      assert.equal(infoForStep(state, stored).value, 2);
      assert.deepEqual(
        stepProjection(state, stored, { registrations }).info,
        infoForStep(state, stored, { registrations }),
      );
      assert.deepEqual(stepProjection(state, stored).info, infoForStep(state, stored));
    },
  },
  { name: "drain the first night", play: skipOpenSteps },
  {
    name: "end the first night",
    play: (state) => play(state, { type: "endNight", payload: {} }),
  },
  {
    name: "execute the Chef",
    play: (state) => play(state, { type: "executeByDecision", payload: { playerId: "2" } }),
  },
  {
    name: "end the first day",
    play: (state) => play(state, { type: "endDay", payload: {} }),
  },
  { name: "skip to the Imp", play: (state) => skipUntil(state, "imp") },
  {
    name: "attack the Mayor and redirect the death to nobody",
    play: (state) => {
      const step = currentStep(state);
      assert.equal(step?.roleId, "imp", "the Imp wakes on the second night");
      play(state, {
        type: "completeNightStep",
        payload: { key: step!.key, targetIds: ["1"], redirectId: "none" },
      });
    },
  },
  { name: "drain the second night", play: skipOpenSteps },
  {
    name: "end the second night",
    play: (state) => play(state, { type: "endNight", payload: {} }),
  },
];

test("the screen projection equals the engine state after every command", () => {
  const game = scene();
  expectProjectionEqualsEngine(game);
  for (const row of SCENARIO) row.play(game);
  assert.equal(tableProjection(game).living, livingPlayers(game).length);
});

test("a step projection with registrations equals the engine's registered answer", () => {
  const game = scene();
  play(game, { type: "startNight", payload: {} });
  skipUntil(game, "chef");
  const chef = currentStep(game);
  assert.equal(chef?.roleId, "chef");
  const registrations = { "6": "evil" };
  assert.equal(stepProjection(game, chef!, { registrations }).info.value, 2);
  assert.deepEqual(
    stepProjection(game, chef!, { registrations }).info,
    infoForStep(game, chef!, { registrations }),
  );
  // Without the registration the same step counts one evil pair.
  assert.equal(stepProjection(game, chef!).info.value, 1);
});

test("a step projection asks for the mayor redirect only on an Imp attack", () => {
  const game = scene();
  for (const row of SCENARIO) {
    row.play(game);
    if (tableProjection(game).step?.roleId === "imp") break;
  }
  const imp = tableProjection(game).step;
  assert.equal(imp?.roleId, "imp");
  const attack = stepProjection(game, imp!, { targetIds: ["1"] });
  assert.equal(attack.needsRedirect, true);
  assert.deepEqual(attack.info, infoForStep(game, imp!, { targetIds: ["1"] }));
  assert.equal(mayorRedirectNeeded(game, imp!, "1"), true);
  const empath = game.night.queue.find((step) => step.roleId === "empath");
  assert.ok(empath, "the Empath step exists in the second-night queue");
  assert.equal(stepProjection(game, empath, { targetIds: ["1"] }).needsRedirect, false);
});

function svDemonState(): GameState {
  const game = createGame(8);
  for (const player of Object.values(game.players)) {
    player.claimed = true;
    player.name = "Player " + player.seat;
  }
  const roles = [
    "clockmaker",
    "oracle",
    "towncrier",
    "klutz",
    "flowergirl",
    "savant",
    "cerenovus",
    "vortox",
  ];
  game.setup.count = 8;
  game.setup.roles = roles.slice();
  game.order.forEach((id, index) => {
    game.players[id].roleId = roles[index]!;
    game.players[id].shownRoleId = roles[index]!;
  });
  game.phase = "night";
  game.night.number = 2;
  return game;
}

function svDemonStep(actorId = "8"): NightStep {
  return {
    key: "n2-9-vortox-" + actorId,
    kind: "role",
    roleId: "vortox",
    sv: true,
    bmr: false,
    actorId,
    actorName: "Player " + actorId,
    actorAlive: true,
    actorIds: [],
    order: 9,
    targetMode: "one-any",
    minTargets: 1,
    maxTargets: 1,
    infoKind: "none",
    targetIds: [],
    given: null,
    result: null,
    note: null,
    pending: null,
    done: false,
    skipped: false,
    completedAt: null,
  } as NightStep;
}

test("a Sects & Violets Demon outcome offers only its chosen living target", () => {
  const state = svDemonState();
  const step = svDemonStep();
  const living = stepProjection(state, step, { targetIds: ["2"] });
  assert.deepEqual(living.defaultDeaths, ["2"]);
  assert.deepEqual(living.deathChoices, ["2"]);
  assert.equal(living.minDeaths, 1, "a living unprotected target must die");
  assert.equal(living.maxDeaths, 1);

  state.players["2"].alive = false;
  const dead = stepProjection(state, step, { targetIds: ["2"] });
  assert.deepEqual(dead.defaultDeaths, [], "a dead target is not pre-marked");
  assert.deepEqual(dead.deathChoices, []);
  assert.equal(dead.minDeaths, 0, "a dead-target night may record no death");
});

test("an impaired Sects & Violets Demon cannot pre-mark a death", () => {
  const state = svDemonState();
  const step = svDemonStep();
  state.effects.push({
    id: "projection-poison-8",
    kind: "poison",
    sourceId: "7",
    targetId: "8",
    start: { phase: "night", number: 2 },
    expires: null,
    active: true,
  });
  const derived = stepProjection(state, step, { targetIds: ["2"] });
  assert.deepEqual(derived.defaultDeaths, []);
  assert.deepEqual(derived.deathChoices, [], "an impaired Demon records no death");
  assert.equal(derived.minDeaths, 0);
});

test("a protected Sects & Violets target keeps the death clearable", () => {
  const state = svDemonState();
  const step = svDemonStep();
  state.effects.push({
    id: "projection-protected-2",
    kind: "protected",
    sourceId: "1",
    targetId: "2",
    start: { phase: "night", number: 2 },
    expires: { phase: "night", number: 3 },
    active: true,
  });
  const derived = stepProjection(state, step, { targetIds: ["2"] });
  assert.deepEqual(derived.defaultDeaths, ["2"], "the host starts from the chosen death");
  assert.equal(derived.minDeaths, 0, "protection makes an empty night legal");
});

test("a Bad Moon Rising killing step prefills only its lawful deaths (BMR-SHABALOTH-01)", () => {
  const state = svDemonState();
  state.players["1"]!.roleId = "shabaloth";
  state.players["1"]!.shownRoleId = "shabaloth";
  const step: NightStep = {
    ...svDemonStep("1"),
    key: "n2-9-shabaloth-1",
    roleId: "shabaloth",
    sv: false,
    bmr: true,
    canKill: true,
    targetMode: "two",
    minTargets: 2,
    maxTargets: 2,
  };
  const prefill = stepProjection(state, step, { targetIds: ["2", "3"] });
  assert.deepEqual(prefill.defaultDeaths, ["2", "3"], "both chosen living targets prefill");
  assert.equal(prefill.minDeaths, 0, "a cleared or protected draft stays legal");
  assert.equal(prefill.deathChoices, null, "the other outcome controls stay available");

  state.effects.push({
    id: "projection-protected-3",
    kind: "protected",
    sourceId: "1",
    targetId: "3",
    start: { phase: "night", number: 2 },
    expires: { phase: "night", number: 3 },
    active: true,
  });
  const protectedTarget = stepProjection(state, step, { targetIds: ["2", "3"] });
  assert.deepEqual(protectedTarget.defaultDeaths, ["2"], "a protected target prefills nothing");

  state.effects.push({
    id: "projection-poison-1",
    kind: "poison",
    sourceId: "2",
    targetId: "1",
    start: { phase: "night", number: 2 },
    expires: { phase: "night", number: 3 },
    active: true,
  });
  const impaired = stepProjection(state, step, { targetIds: ["2", "3"] });
  assert.deepEqual(impaired.defaultDeaths, [], "an impaired actor prefills nothing");
});

test("a Bad Moon Rising prefill reads the chosen order, so a dying Tea Lady stops protecting (BMR-SHABALOTH-01, BMR-TEALADY-01)", () => {
  const state = svDemonState();
  state.script = badMoonRisingScript();
  state.players["1"]!.roleId = "shabaloth";
  state.players["1"]!.shownRoleId = "shabaloth";
  state.players["2"]!.roleId = "chambermaid";
  state.players["2"]!.team = "good";
  state.players["3"]!.roleId = "tealady";
  state.players["3"]!.team = "good";
  state.players["4"]!.roleId = "sailor";
  state.players["4"]!.team = "good";
  const step: NightStep = {
    ...svDemonStep("1"),
    key: "n2-9-shabaloth-1",
    roleId: "shabaloth",
    sv: false,
    bmr: true,
    canKill: true,
    targetMode: "two",
    minTargets: 2,
    maxTargets: 2,
  };
  const before = canonicalState(state);
  const teaFirst = stepProjection(state, step, { targetIds: ["3", "2"] });
  assert.deepEqual(
    teaFirst.defaultDeaths,
    ["3", "2"],
    "the Tea Lady dies first, so her neighbour loses the protection",
  );
  const neighbourFirst = stepProjection(state, step, { targetIds: ["2", "3"] });
  assert.deepEqual(
    neighbourFirst.defaultDeaths,
    ["3"],
    "the neighbour chosen first is protected while the Tea Lady still lives",
  );
  assert.deepEqual(canonicalState(state), before, "a preview never changes the real state");
});

test("a seat projection reports its impairment, protection and butler master", () => {
  const game = scene();
  const baseline = seatProjection(game, "1");
  assert.equal(baseline.impaired, false);
  assert.equal(baseline.protected, false);
  assert.equal(baseline.safeFromAttack, false);
  assert.equal(baseline.butlerMasterId, null);
});

test("a seat projection reports a poisoned chef, a soldier and a butler master", () => {
  const game = createGame(6);
  const assignment: Record<string, string> = {
    "1": "monk",
    "2": "soldier",
    "3": "butler",
    "4": "chef",
    "5": "poisoner",
    "6": "imp",
  };
  for (const player of Object.values(game.players)) {
    player.claimed = true;
    player.name = "Player " + player.seat;
  }
  game.setup.count = 6;
  game.setup.roles = [...new Set(Object.values(assignment))];
  game.setup.bluffs = [];
  dealGame(game, { assignment });
  autoSecrets(game);
  game.phase = "seat";
  play(game, { type: "startNight", payload: {} });

  // Night one: the Poisoner poisons the Chef, the Butler serves the Chef.
  for (let step = currentStep(game); step; step = currentStep(game)) {
    if (step.roleId === "poisoner" || step.roleId === "butler") {
      play(game, { type: "completeNightStep", payload: { key: step.key, targetIds: ["4"] } });
    } else {
      fixtureSkip(game, step);
    }
  }
  assert.equal(seatProjection(game, "4").impaired, true);
  assert.equal(seatProjection(game, "3").butlerMasterId, "4");
  assert.equal(seatProjection(game, "2").protected, false);
  assert.equal(seatProjection(game, "2").safeFromAttack, true);

  // Night two: the Monk protects the Soldier.
  play(game, { type: "endNight", payload: {} });
  play(game, { type: "endDay", payload: {} });
  skipUntil(game, "monk");
  const monk = currentStep(game);
  assert.equal(monk?.roleId, "monk");
  play(game, {
    type: "completeNightStep",
    payload: { key: monk!.key, targetIds: ["2"] },
  });
  assert.equal(seatProjection(game, "2").protected, true);
  assert.equal(seatProjection(game, "2").safeFromAttack, true);
});

test("a seat projection exposes a scheduled death, a registered death and an effect source", () => {
  const game = scene();
  game.effects.push({
    id: "pending-death",
    kind: "pukka-death",
    sourceId: "1",
    targetId: "2",
    start: { phase: "night", number: 1 },
    expires: null,
    active: true,
  });
  game.effects.push({
    id: "drunk-source",
    kind: "drunk",
    sourceId: "1",
    targetId: "3",
    start: { phase: "night", number: 1 },
    expires: null,
    active: true,
  });
  game.players["4"]!.registeredDead = true;
  assert.equal(seatProjection(game, "2").scheduledDeath, true);
  assert.equal(seatProjection(game, "3").drunk, true);
  assert.equal(seatProjection(game, "3").drunkSourceRoleId, "mayor");
  assert.equal(seatProjection(game, "4").registeredDead, true);
});

test("a seat projection exposes the active madness and the character it names", () => {
  const game = scene();
  game.phase = "day";
  game.day.number = 1;
  game.players["4"]!.roleId = "cerenovus";
  game.effects.push({
    id: "seat-madness",
    kind: "madness",
    madness: "cerenovus",
    roleId: "clockmaker",
    sourceId: "4",
    targetId: "1",
    start: { phase: "night", number: 1 },
    expires: { phase: "night", number: 2 },
    active: true,
  });
  assert.deepEqual(seatProjection(game, "1").madness, [{ roleId: "clockmaker", outsider: false }]);
  assert.deepEqual(seatProjection(game, "2").madness, []);
  // The Mutant's madness names no character and claims an Outsider.
  game.effects.push({
    id: "seat-mutant",
    kind: "madness",
    madness: "mutant",
    roleId: null,
    sourceId: "2",
    targetId: "2",
    start: { phase: "night", number: 1 },
    expires: null,
    active: true,
  });
  assert.deepEqual(seatProjection(game, "2").madness, [{ roleId: null, outsider: true }]);
});

test("two live madness tokens on one seat are both projected in the order they were placed", () => {
  const game = scene();
  game.phase = "night";
  game.night.number = 2;
  game.players["4"]!.roleId = "cerenovus";
  const place = (id: string, roleId: string, night: number) =>
    game.effects.push({
      id,
      kind: "madness",
      madness: "cerenovus",
      roleId,
      sourceId: "4",
      targetId: "1",
      start: { phase: "night", number: night },
      expires: { phase: "day", number: night + 1 },
      active: true,
    });
  // The Cerenovus chose the same player on consecutive nights: the older token
  // still runs, so the grimoire must not hide the newer claim behind it.
  place("madness-night-1", "clockmaker", 1);
  place("madness-night-2", "artist", 2);
  assert.deepEqual(seatProjection(game, "1").madness, [
    { roleId: "clockmaker", outsider: false },
    { roleId: "artist", outsider: false },
  ]);
});

test("the Professor's seat is disabled for a player who registers alive and open to a registered-dead Zombuul", () => {
  const game = scene();
  game.players["4"]!.registeredDead = true;
  game.players["6"]!.alive = false;
  assert.deepEqual(
    ["1", "4", "6"].map((id) => professorSeatDisabled(game.players[id]!)),
    [true, false, false],
    "only a registered-alive player is illegal; a registered-dead or dead one is legal",
  );
});

test("the setup and secrets projections report a broken bag", () => {
  const game = scene();
  assert.deepEqual(setupProjection(game).errors, setupErrors(game));
  assert.deepEqual(secretsProjection(game).errors, secretsErrors(game));
  assert.deepEqual(setupProjection(game).errors, []);
  assert.deepEqual(secretsProjection(game).errors, []);
  game.setup.roles = ["chef"];
  assert.ok(setupProjection(game).errors.length > 0);
  assert.ok(secretsProjection(game).errors.length > 0);
});

test("the day projection exposes pending and reviewed madness to the Storyteller", () => {
  const game = scene();
  game.phase = "day";
  game.day.number = 1;
  // The token's source must still hold the character (Glossary r3403).
  game.players["4"]!.roleId = "cerenovus";
  game.effects.push({
    id: "cerenovus-review",
    kind: "madness",
    madness: "cerenovus",
    roleId: "clockmaker",
    sourceId: "4",
    targetId: "1",
    start: { phase: "night", number: 1 },
    expires: { phase: "night", number: 2 },
    active: true,
  });

  assert.deepEqual(madnessReviewProjection(game), [
    {
      effect: game.effects.at(-1),
      playerId: "1",
      pending: true,
    },
  ]);

  game.effects.at(-1)!.decidedDay = 1;
  game.effects.at(-1)!.decidedPenalty = "none";
  assert.equal(madnessReviewProjection(game)[0].pending, false);
});

test("a madness told on the current night waits for the next day in the projection", () => {
  const game = scene();
  game.phase = "night";
  game.night.number = 1;
  game.players["4"]!.roleId = "cerenovus";
  game.effects.push({
    id: "cerenovus-fresh",
    kind: "madness",
    madness: "cerenovus",
    roleId: "clockmaker",
    sourceId: "4",
    targetId: "1",
    start: { phase: "night", number: 1 },
    expires: { phase: "day", number: 2 },
    active: true,
  });

  assert.equal(madnessReviewProjection(game).length, 0, "the telling night offers no execution");
  game.night.number = 2;
  assert.equal(madnessReviewProjection(game).length, 1, "the following night offers it");
  game.phase = "day";
  game.day.number = 1;
  assert.equal(madnessReviewProjection(game).length, 1, "the mad day offers the review");
});

test("the dispatch preview issues a fresh id without touching the state", () => {
  const game = scene();
  const before = JSON.stringify(game);
  const first = previewOnState(game, { type: "startNight", payload: {} }, "preview-1");
  const second = previewOnState(game, { type: "startNight", payload: {} }, "preview-2");
  assert.equal(first.status, "allowed");
  assert.equal(second.status, "allowed");
  const firstId = first.status === "allowed" ? first.id : "";
  const secondId = second.status === "allowed" ? second.id : "";
  assert.notEqual(firstId, secondId);
  assert.equal(JSON.stringify(game), before, "the preview must not mutate the state");
});

test("the resurrect select offers only the targets the engine accepts", () => {
  const game = createGame(6);
  game.night.number = 3;
  game.players["1"]!.roleId = "shabaloth";
  game.players["2"]!.alive = false;
  game.players["3"]!.alive = false;
  game.players["4"]!.alive = false;
  game.players["1"]!.used = { shabalothTargets: ["2", "4"], shabalothTargetsNight: 2 };
  const shabaloth: NightStep = {
    key: "n3-shabaloth",
    kind: "role",
    roleId: "shabaloth",
    actorId: "1",
    targetIds: [],
  };
  assert.deepEqual(resurrectChoices(game, shabaloth, []), ["2", "4"]);
  game.players["1"]!.used.shabalothTargetsNight = 1;
  assert.deepEqual(resurrectChoices(game, shabaloth, []), [], "a skipped night clears the choice");

  const professor: NightStep = {
    key: "n3-professor",
    kind: "role",
    roleId: "professor",
    actorId: "1",
    targetIds: [],
  };
  assert.deepEqual(resurrectChoices(game, professor, ["3"]), ["3"]);
  assert.deepEqual(resurrectChoices(game, professor, []), []);
  assert.deepEqual(resurrectChoices(game, professor, ["3", "4"]), ["3", "4"]);
});

test("target bounds follow the step's fixed target mode", () => {
  const step: NightStep = { key: "n1-x", kind: "system", system: "dusk", targetMode: "none" };
  assert.deepEqual(targetBounds(step), { min: 0, max: 0 });
  assert.deepEqual(targetBounds({ ...step, targetMode: "one" }), { min: 1, max: 1 });
  assert.deepEqual(targetBounds({ ...step, targetMode: "two" }), { min: 2, max: 2 });
  assert.deepEqual(targetBounds({ ...step, bmr: true, minTargets: 1, maxTargets: 3 }), {
    min: 1,
    max: 3,
  });
});

function dayAbilityState(): GameState {
  const state = createGame(7);
  state.phase = "day";
  state.day = {
    number: 1,
    morning: [],
    nominations: [],
    activeNominationId: null,
    execution: null,
    ended: false,
    open: true,
  };
  state.players["1"].roleId = "artist";
  state.players["1"].shownRoleId = "artist";
  state.players["2"].roleId = "savant";
  state.players["2"].shownRoleId = "savant";
  return state;
}

test("the Artist projection flags the false answer a living Vortox forces (SNV-VORTOX-02)", () => {
  const state = dayAbilityState();
  assert.deepEqual(artistProjection(state), {
    playerId: "1",
    used: false,
    falseAnswer: false,
  });

  state.players["7"].roleId = "vortox";
  state.players["7"].shownRoleId = "vortox";
  assert.equal(
    artistProjection(state)?.falseAnswer,
    true,
    "a living, unimpaired Vortox makes the honest answer illegal",
  );

  state.effects.push({
    id: "artist-vortox-drunk",
    kind: "drunk",
    sourceId: "3",
    targetId: "7",
    start: { phase: "day", number: 1 },
    expires: null,
    active: true,
  });
  assert.equal(artistProjection(state)?.falseAnswer, false, "an impaired Vortox forces nothing");

  state.effects = [];
  state.effects.push({
    id: "artist-drunk",
    kind: "drunk",
    sourceId: "3",
    targetId: "1",
    start: { phase: "day", number: 1 },
    expires: null,
    active: true,
  });
  assert.equal(
    artistProjection(state)?.falseAnswer,
    true,
    "Vortox r3316 forces false information even from a drunk or poisoned Townsfolk",
  );

  state.effects = [];
  state.players["7"].alive = false;
  assert.equal(artistProjection(state)?.falseAnswer, false, "a dead Vortox forces nothing");

  state.players["7"].alive = true;
  state.players["7"].roleId = "artist";
  state.players["7"].shownRoleId = "artist";
  assert.equal(
    artistProjection(state)?.falseAnswer,
    false,
    "an impaired Artist with no Vortox in play may answer either way",
  );
});

test("the Artist projection follows the effective character and the spent flag", () => {
  const state = dayAbilityState();
  assert.deepEqual(artistProjection(state), { playerId: "1", used: false, falseAnswer: false });
  state.players["1"].used.artist = true;
  assert.deepEqual(artistProjection(state), { playerId: "1", used: true, falseAnswer: false });
  state.players["1"].alive = false;
  assert.equal(artistProjection(state), null);
});

test("the Artist projection sees a Drunk who is shown the Artist", () => {
  const state = dayAbilityState();
  state.players["1"].roleId = "drunk";
  state.players["1"].shownRoleId = "artist";
  assert.deepEqual(artistProjection(state), { playerId: "1", used: false, falseAnswer: false });
});

test("the Artist and Savant projections see a borrowed Philosopher ability", () => {
  const state = dayAbilityState();
  state.players["2"].roleId = "chef";
  state.players["2"].shownRoleId = "chef";
  state.players["1"].roleId = "philosopher";
  state.players["1"].shownRoleId = "philosopher";
  state.players["1"].used.philosopherAbility = "artist";
  assert.deepEqual(artistProjection(state), { playerId: "1", used: false, falseAnswer: false });

  state.players["1"].used.philosopherAbility = "savant";
  assert.equal(artistProjection(state), null);
  assert.equal(savantProjection(state)?.playerId, "1");
});

test("the Savant projection offers only the legal truth patterns", () => {
  const state = dayAbilityState();
  assert.deepEqual(savantProjection(state)?.choices, ["first", "second"]);

  state.effects.push({
    id: "projection-poison",
    kind: "poison",
    sourceId: "3",
    targetId: "2",
    start: { phase: "day", number: 1 },
    expires: null,
    active: true,
  });
  assert.deepEqual(savantProjection(state)?.choices, ["first", "second", "both", "neither"]);

  state.effects = [];
  state.players["7"].roleId = "vortox";
  state.players["7"].shownRoleId = "vortox";
  assert.deepEqual(savantProjection(state)?.choices, ["neither"]);

  state.savant = {
    day: 1,
    playerId: "2",
    statements: ["A", "B"],
    truth: "neither",
  };
  assert.equal(savantProjection(state)?.visitedToday, true);
});

test("the abnormal panel is offered only while a Mathematician wake can consume its ledger (SNV-MATHEMATICIAN-01)", () => {
  const scriptContainsCreators = scene();
  scriptContainsCreators.script = {
    id: "snv",
    name: "Sects & Violets",
    edition: "snv",
    roles: [
      "mathematician",
      "pithag",
      "philosopher",
      "professor",
      "clockmaker",
      "cerenovus",
      "dreamer",
      "savant",
      "mutant",
      "fanggu",
    ],
  };
  assert.equal(
    abnormalLedgerConsumer(scriptContainsCreators),
    false,
    "a script naming the Mathematician, Pit-Hag, Philosopher or Professor has no active consumer",
  );

  const holder = scene();
  holder.players["2"].roleId = "mathematician";
  assert.equal(abnormalLedgerConsumer(holder), true, "a living Mathematician reads the ledger");
  holder.players["2"].alive = false;
  assert.equal(
    abnormalLedgerConsumer(holder),
    false,
    "a dead Mathematician cannot read the ledger, even when the script names creators",
  );

  const borrowed = scene();
  borrowed.players["2"].used.philosopherAbility = "mathematician";
  assert.equal(
    abnormalLedgerConsumer(borrowed),
    true,
    "a Philosopher-borrowed Mathematician ability reads the ledger",
  );

  const queued = scene();
  queued.night.queue.push({
    key: "queued-mathematician",
    kind: "role",
    roleId: "mathematician",
    done: false,
  });
  assert.equal(
    abnormalLedgerConsumer(queued),
    true,
    "an unfinished Mathematician step covers a holder created mid-night",
  );

  const finished = scene();
  finished.night.queue.push({
    key: "finished-mathematician",
    kind: "role",
    roleId: "mathematician",
    done: true,
  });
  assert.equal(
    abnormalLedgerConsumer(finished),
    false,
    "an already resolved Mathematician step is not a consumer",
  );
});

test("the abnormal panel is not offered in a manual script without a consumer", () => {
  const manual = scene();
  manual.script = { id: "custom", name: "Custom", edition: "custom", roles: [] };
  assert.equal(abnormalLedgerConsumer(manual), false);
});

test("a registered-dead Zombuul is not offered as a nominator", () => {
  const game = createGame(5);
  game.script = {
    id: "bmr",
    name: "Bad Moon Rising",
    edition: "bmr",
    roles: ["zombuul", "assassin", "sailor", "courtier", "chambermaid"],
  };
  game.scriptId = "bmr";
  game.setup.count = 5;
  game.setup.roles = ["zombuul", "assassin", "sailor", "courtier", "chambermaid"];
  game.setup.bluffs = [];
  assert.equal(
    dealGame(game, {
      assignment: {
        1: "zombuul",
        2: "assassin",
        3: "sailor",
        4: "courtier",
        5: "chambermaid",
      },
    }).ok,
    true,
  );
  game.players["1"].registeredDead = true;
  const ids = nominatorChoices(game)
    .map((player) => player.id)
    .sort();
  assert.deepEqual(ids, ["2", "3", "4", "5"]);
  assert.equal(game.players["1"].alive, true, "the Zombuul stays secretly alive");
});

test("survivalProjection follows the engine's Pacifist condition (BMR-PACIFIST-01)", () => {
  const game = scene();
  game.players["1"].roleId = "pacifist";
  game.players["1"].used = {};
  assert.equal(
    survivalProjection(game, "2"),
    true,
    "a living healthy Pacifist spares a good target",
  );
  assert.equal(survivalProjection(game, "4"), false, "an evil target cannot survive");
  assert.equal(survivalProjection(game, ""), false, "no target, no control");
  assert.equal(survivalProjection(game, "99"), false, "an unknown target has no control");
  game.players["1"].alive = false;
  assert.equal(survivalProjection(game, "2"), false, "a dead Pacifist cannot spare");
  game.players["1"].alive = true;
  game.effects.push({
    id: "pacifist-drunk",
    kind: "drunk",
    sourceId: "4",
    targetId: "1",
    start: { phase: "day", number: 1 },
    expires: null,
    active: true,
  });
  assert.equal(survivalProjection(game, "2"), false, "an impaired Pacifist cannot spare");
});

test("seatProjection keeps a drunk and a poisoned state apart (UI-074)", () => {
  const game = scene();
  game.phase = "day";
  game.day.number = 1;
  game.night.number = 1;
  game.players["1"].roleId = "drunk";
  game.players["1"].shownRoleId = "chef";
  assert.equal(seatProjection(game, "1").drunk, true);
  assert.equal(seatProjection(game, "1").poisoned, false, "the Drunk role alone is not poison");
  game.effects.push({
    id: "drunk-poison",
    kind: "poison",
    sourceId: "4",
    targetId: "1",
    start: { phase: "day", number: 1 },
    expires: null,
    active: true,
  });
  const both = seatProjection(game, "1");
  assert.equal(both.drunk, true);
  assert.equal(both.poisoned, true, "both true states show at once");
  assert.equal(both.impaired, true);
});

test("the Barber invitation names only the acting Demon and never offers a second Demon (SNV-BARBER-01)", () => {
  const state = createGame(6);
  for (const player of Object.values(state.players)) {
    player.claimed = true;
    player.name = "Player " + player.seat;
  }
  const roles: Record<string, string> = {
    "1": "clockmaker",
    "2": "barber",
    "3": "vortox",
    "4": "oracle",
    "5": "fanggu",
    "6": "klutz",
  };
  state.order.forEach((id) => {
    state.players[id]!.roleId = roles[id]!;
    state.players[id]!.shownRoleId = roles[id]!;
  });
  state.phase = "night";
  state.night.number = 2;
  state.night.queue = [
    {
      key: "n2-barber",
      kind: "role",
      roleId: "barber",
      actorId: "2",
      targetMode: "two",
      minTargets: 2,
      maxTargets: 2,
      targetIds: [],
      done: false,
      skipped: false,
    } as NightStep,
  ];
  state.players["2"]!.alive = false;

  const prompt = barberPromptProjection(state);
  assert.equal(prompt?.stepKey, "n2-barber");
  assert.equal(prompt?.demonId, "3", "the first living Demon in seat order acts");
  assert.deepEqual(
    prompt?.seats.map((player) => player.id),
    ["1", "2", "3", "4", "6"],
    "the acting Demon is selectable and the second Demon is not",
  );

  state.players["3"]!.alive = false;
  assert.equal(
    barberPromptProjection(state)?.demonId,
    "5",
    "the invitation follows the only living Demon",
  );

  state.players["5"]!.alive = false;
  assert.equal(barberPromptProjection(state), null, "no living Demon means no invitation");

  state.players["5"]!.alive = true;
  state.night.queue[0]!.done = true;
  assert.equal(barberPromptProjection(state), null, "a declared swap closes the invitation");
});

test("the Seamstress sheet offers only healthy alignment registrations (SNV-SEAMSTRESS-01)", () => {
  const state = createGame(5);
  state.players["2"]!.roleId = "recluse";
  state.players["3"]!.roleId = "spy";
  state.players["4"]!.roleId = "artist";
  const step = { roleId: "seamstress" } as NightStep;
  const choices = () =>
    registrationChoicesProjection(state, step).map(({ player, value }) => [player.id, value]);
  assert.deepEqual(choices(), [
    ["2", "evil"],
    ["3", "good"],
  ]);
  state.effects.push({
    id: "registration-poison",
    kind: "poison",
    sourceId: "5",
    targetId: "2",
    active: true,
    start: { phase: "night", number: 0 },
    expires: null,
  });
  assert.deepEqual(choices(), [["3", "good"]]);
});
