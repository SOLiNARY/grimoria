import assert from "node:assert/strict";
import test from "node:test";

import {
  BORROWED_MINSTREL_RULESET_VERSION,
  JUGGLER_HOLDER_DAY_RULESET_VERSION,
  LATE_TWIN_WIN_RULESET_VERSION,
  RULESET_VERSION,
  SV_MAYOR_REDIRECT_RULESET_VERSION,
} from "./command-versions.ts";
import { systemPorts } from "../model/ports.ts";
import { isImpaired } from "./effects.ts";
import { minionRetainsAbility } from "./retention.ts";
import { reconcileNoDashiiPoison } from "./sv.ts";
import {
  appendConditionalSteps,
  applyCommand,
  buildNightQueue,
  canonicalState,
  checkWin,
  completeStep,
  createRuntime,
  currentStep,
  dayAt,
  infoForStep,
  kill,
  recordSvOutcome,
  replay,
  resolveDemonDeath,
  setupErrors,
  startNight,
} from "./index.ts";
import { buildMixedNightQueue } from "./night.ts";
import { createGame, exportGame, importGame } from "../model/state.ts";
import { roleTeam } from "../model/rules.ts";
import { defineScript, scriptCompatibility } from "../model/script-definition.ts";
import type { Command, GameState, RoleId } from "../model/types.ts";
import type { Effect, Script } from "../model/types.ts";

// One pool, three editions, no official jinx. Every character is `verified`
// and every interaction is the shared mechanic, not a pair-specific rule.
const MIXED_SCRIPT: Script = {
  id: "custom-mixed-proof",
  name: "Mixed proof",
  edition: "custom",
  source: "file",
  roles: [
    "soldier",
    "monk",
    "sailor",
    "courtier",
    "clockmaker",
    "poisoner",
    "imp",
    "ravenkeeper",
    "oracle",
    "tealady",
  ],
};

const ASSIGNMENT = {
  "1": "soldier",
  "2": "monk",
  "3": "sailor",
  "4": "courtier",
  "5": "clockmaker",
  "6": "poisoner",
  "7": "imp",
};

const AT = "2030-01-01T00:00:00.000Z";

function startMixedGame(
  script: Script = MIXED_SCRIPT,
  assignment: Record<string, RoleId> = ASSIGNMENT,
  bluffs: RoleId[] = ["ravenkeeper", "oracle", "tealady"],
  rulesetVersion = RULESET_VERSION,
) {
  const state = createGame(7);
  const runtime = createRuntime();
  let sent = 0;
  const run = (type: Command["type"], payload: Record<string, unknown> = {}) => {
    const result = applyCommand(
      state,
      { id: "mixed-" + ++sent, type, payload, at: AT, rulesetVersion } as Command,
      runtime,
    );
    assert.equal(result.status, "allowed", type + ": " + JSON.stringify(result));
    return result;
  };
  run("bagUpdate", {
    patch: {
      script,
      count: 7,
      resetRoster: true,
      roles: Object.values(assignment),
      bluffs,
    },
  });
  run("startGame", { options: { assignment } });
  return { state, runtime, run };
}

test("a certified mixed script composes one official queue across TB, BMR and S&V (MIXED-QUEUE-01)", () => {
  const { state } = startMixedGame();
  assert.equal(state.phase, "night");
  assert.equal(state.script.manualOnly, false, "a certified mixed script is automatic");
  const roles = state.night.queue.map((step) => step.roleId || step.system);
  assert.deepEqual(roles, [
    "minioninfo",
    "demoninfo",
    "sailor",
    "poisoner",
    "courtier",
    "clockmaker",
  ]);
  const byRole = (id: string) => state.night.queue.find((step) => step.roleId === id);
  assert.equal(byRole("sailor")?.bmr, true);
  assert.equal(byRole("courtier")?.sv, undefined);
  assert.equal(byRole("clockmaker")?.sv, true);
  assert.equal(byRole("poisoner")?.bmr, undefined, "a TB role keeps the shared shape");
  const orders = state.night.queue.map((step) => step.order);
  assert.deepEqual(
    orders,
    [...orders].sort((a, b) => Number(a) - Number(b)),
    "the queue is in official order",
  );
});

test("cross-edition abilities apply through the same effect graph and replay (MIXED-EFFECT-01)", () => {
  const { state, runtime, run } = startMixedGame();
  const step = (id: string) => {
    const found = state.night.queue.find(
      (candidate) => candidate.roleId === id || candidate.system === id,
    );
    assert.ok(found, id + " has no step");
    return found;
  };
  run("completeNightStep", { key: step("minioninfo").key });
  run("completeNightStep", { key: step("demoninfo").key });
  // Sailor (BMR) makes the Clockmaker (S&V) drunk.
  run("completeNightStep", { key: step("sailor").key, targetIds: ["5"], drunkId: "5" });
  assert.equal(isImpaired(state, "5"), true, "the Sailor's drunk lands across editions");
  // Poisoner (TB) poisons the Sailor (BMR).
  run("completeNightStep", { key: step("poisoner").key, targetIds: ["3"] });
  assert.equal(isImpaired(state, "3"), true, "the Poisoner's poison lands across editions");
  // Courtier (BMR) makes every Monk (TB) drunk for three nights.
  run("completeNightStep", { key: step("courtier").key, roleId: "monk" });
  assert.equal(isImpaired(state, "2"), true, "the Courtier's drunk names a TB character");
  // Clockmaker (S&V) learns the distance from the Demon to the nearest Minion.
  run("completeNightStep", {
    key: step("clockmaker").key,
    given: { kind: "number", value: 1 },
  });
  assert.deepEqual(step("clockmaker").given, { kind: "number", value: 1 });

  run("endNight");
  assert.equal(state.phase, "day");
  run("endDay");
  assert.equal(state.phase, "night");
  assert.equal(state.night.number, 2);
  assert.deepEqual(
    state.night.queue.map((entry) => entry.roleId || entry.system),
    ["sailor", "poisoner", "monk", "imp"],
    "night two composes the same editions and keeps the official order",
  );

  const replayed = replay(state.journal, runtime);
  assert.equal(replayed.ok, true, JSON.stringify(replayed));
  if (replayed.ok) {
    assert.deepEqual(canonicalState(replayed.state), canonicalState(state));
  }
});

test("a Philosopher with the Minstrel ability makes the other seats drunk until dusk tomorrow (BMR-MINSTREL-01, SNV-PHILOSOPHER-02)", () => {
  for (const [native, version, triggers] of [
    [false, RULESET_VERSION, true],
    [true, RULESET_VERSION, true],
    [false, SV_MAYOR_REDIRECT_RULESET_VERSION, false],
    [false, BORROWED_MINSTREL_RULESET_VERSION, true],
    [false, JUGGLER_HOLDER_DAY_RULESET_VERSION, false],
  ] as const) {
    const assignment = {
      "1": "philosopher",
      "2": "soldier",
      "3": "mayor",
      "4": native ? "minstrel" : "ravenkeeper",
      "5": "monk",
      "6": "scarletwoman",
      "7": "imp",
    };
    const bluffs = [native ? "ravenkeeper" : "minstrel", "artist", "slayer"];
    const script: Script = {
      id: "custom-mixed-minstrel",
      name: "Borrowed Minstrel",
      edition: "custom",
      source: "file",
      roles: [...Object.values(assignment), ...bluffs],
    };
    const { state, runtime, run } = startMixedGame(script, assignment, bluffs, version);
    assert.equal(state.script.manualOnly, false);
    for (let step = currentStep(state); step; step = currentStep(state)) {
      run("completeNightStep", {
        key: step.key,
        ...(step.roleId === "philosopher" ? { roleId: "minstrel" } : {}),
      });
    }
    run("endNight");
    assert.equal(state.players["1"].used.philosopherAbility, "minstrel");
    assert.equal(isImpaired(state, "1"), false);
    if (native) assert.ok(isImpaired(state, "4"), "borrowing makes the native Minstrel drunk");

    run("executeByDecision", { playerId: "6" });
    assert.equal(state.players["6"].alive, false);
    const drinks = state.effects.filter(
      (effect) => effect.kind === "drunk" && effect.start.phase === "day",
    );
    const others = state.order.filter((id) => id !== "1");
    assert.deepEqual(
      drinks.map((effect) => effect.targetId),
      triggers ? others : [],
    );
    if (triggers) {
      for (const drink of drinks) {
        assert.equal(drink.sourceId, "1");
        assert.equal(isImpaired(state, drink.targetId!), true);
      }
      assert.equal(isImpaired(state, "1"), false);
      run("endDay");
      assert.equal(isImpaired(state, "7"), true, "the Demon is drunk on night two");
      for (let step = currentStep(state); step; step = currentStep(state)) {
        run("completeNightStep", {
          key: step.key,
          targetIds: step.roleId === "imp" ? ["5"] : ["2"],
        });
      }
      run("endNight");
      assert.ok(state.players["5"].alive, "the drunk Imp did not kill their target");
      assert.equal(isImpaired(state, "7"), true, "the effect lasts through day two");
      run("endDay");
      assert.equal(isImpaired(state, "7"), false, "the Demon is sober at the start of night three");
    }
    const rebuilt = replay(state.journal, runtime);
    assert.ok(rebuilt.ok, JSON.stringify(rebuilt));
    assert.deepEqual(canonicalState(rebuilt.state), canonicalState(state));
  }
});

test("an unknown character stays explicitly unsupported (MIXED-SAFETY-01)", () => {
  const state = createGame(7);
  const runtime = createRuntime();
  const bag = ["chef", "empath", "soldier", "ravenkeeper", "klutz", "scarletwoman", "fanggu"];
  const script: Script = {
    id: "custom-mixed-unknown",
    name: "Mixed with an unknown character",
    edition: "custom",
    source: "file",
    roles: [...bag, "notarole"],
  };
  const update = applyCommand(
    state,
    {
      id: "unknown-bag",
      type: "bagUpdate",
      payload: {
        patch: {
          script,
          count: 7,
          resetRoster: true,
          roles: bag,
          bluffs: ["oracle", "tealady", "monk"],
        },
      },
    },
    runtime,
  );
  assert.equal(update.status, "rejected");
  assert.match(JSON.stringify(update), /notarole/);
});

test("the Scarlet Woman inherits the dead Demon's character, not the Imp (MIXED-SUCCESSION-01)", () => {
  const state = createGame(7);
  state.script = {
    id: "custom-mixed-succession",
    name: "Mixed succession",
    edition: "custom",
    roles: ["po", "scarletwoman", "soldier", "monk", "chef", "empath", "clockmaker"],
  };
  state.scriptId = state.script.id;
  state.setup.count = 7;
  state.setup.roles = state.script.roles.slice();
  state.players["1"].roleId = "po";
  state.players["2"].roleId = "scarletwoman";
  state.players["3"].roleId = "soldier";
  state.players["4"].roleId = "monk";
  state.players["5"].roleId = "chef";
  state.players["6"].roleId = "empath";
  state.players["7"].roleId = "clockmaker";
  state.players["1"].alive = false;
  const outcome = resolveDemonDeath(state, {
    playerId: "1",
    roleId: "po",
    cause: "execution",
    livingBefore: 7,
  });
  assert.equal(outcome.inherited, true);
  assert.equal(state.players["2"].roleId, "po", "the heir keeps the dead Demon's character");
  assert.equal(state.players["2"].shownRoleId, "po");
  assert.equal(state.night.demonChanged, true);
});

test("the No Dashii poison respects Soldier and Monk protection (MIXED-PROTECTION-01)", () => {
  const state = createGame(5);
  state.script = {
    id: "custom-mixed-protection",
    name: "Mixed protection",
    edition: "custom",
    roles: ["soldier", "nodashii", "chef", "monk", "empath"],
  };
  state.scriptId = state.script.id;
  state.setup.count = 5;
  state.setup.roles = state.script.roles.slice();
  state.phase = "night";
  state.night.number = 1;
  state.players["1"].roleId = "soldier";
  state.players["2"].roleId = "nodashii";
  state.players["3"].roleId = "chef";
  state.players["4"].roleId = "monk";
  state.players["5"].roleId = "empath";
  const at = { phase: "night" as const, number: 1 };
  state.effects.push({
    id: "eff-monk-chef",
    kind: "protected",
    sourceId: "4",
    targetId: "3",
    start: at,
    expires: { phase: "night", number: 2 },
    active: true,
  } as Effect);
  reconcileNoDashiiPoison(state);
  assert.equal(isImpaired(state, "1", at), false, "the Soldier is safe from the Demon's poison");
  assert.equal(isImpaired(state, "3", at), false, "the Monk's protection stops the poison");
  assert.equal(
    state.effects.some((effect) => effect.nodashii === true && effect.targetId === "1"),
    false,
  );
});

test("a Drunk shown an S&V townsfolk wakes on that role's step (MIXED-DRUNK-01)", () => {
  const state = createGame(6);
  const runtime = createRuntime();
  const script: Script = {
    id: "custom-mixed-drunk",
    name: "Mixed Drunk",
    edition: "custom",
    source: "file",
    roles: ["sailor", "soldier", "monk", "drunk", "poisoner", "imp", "clockmaker"],
  };
  const bag = ["sailor", "soldier", "monk", "drunk", "poisoner", "imp"];
  const update = applyCommand(
    state,
    {
      id: "drunk-bag",
      type: "bagUpdate",
      payload: {
        patch: {
          script,
          count: 6,
          resetRoster: true,
          roles: bag,
          drunkShownId: "clockmaker",
        },
      },
    },
    runtime,
  );
  assert.equal(update.status, "allowed", JSON.stringify(update));
  const started = applyCommand(
    state,
    {
      id: "drunk-start",
      type: "startGame",
      payload: {
        options: {
          assignment: {
            "1": "sailor",
            "2": "soldier",
            "3": "monk",
            "4": "drunk",
            "5": "poisoner",
            "6": "imp",
          },
        },
      },
    },
    runtime,
  );
  assert.equal(started.status, "allowed", JSON.stringify(started));
  const clockmaker = state.night.queue.find((step) => step.roleId === "clockmaker");
  assert.ok(clockmaker, "the Drunk's shown role contributes its step");
  assert.equal(clockmaker.actorId, "4");
});

function mixedDemonState(firstRole: RoleId = "monk", demon: RoleId = "vortox"): GameState {
  const assignment: Record<string, RoleId> = {
    "1": firstRole,
    "2": "soldier",
    "3": "chef",
    "4": "empath",
    "5": "clockmaker",
    "6": demon,
    "7": "poisoner",
  };
  const roles = Object.values(assignment);
  const state = createGame(7);
  state.script = {
    id: "custom-mixed-protection",
    name: "Mixed protection",
    edition: "custom",
    source: "file",
    roles,
  };
  state.scriptId = state.script.id;
  state.setup.count = 7;
  state.setup.roles = roles.slice();
  state.phase = "night";
  state.night.number = 2;
  for (const [id, roleId] of Object.entries(assignment)) {
    const player = state.players[id];
    player.roleId = roleId;
    player.shownRoleId = roleId;
    player.team = roleTeam(roleId) === "minion" || roleTeam(roleId) === "demon" ? "evil" : "good";
  }
  state.night.queue = buildMixedNightQueue(state);
  return state;
}

test("a Minion killed by a redirected Vigormortis attack retains its ability and poisons the chosen neighbour (TB-MAYOR-01, SNV-VIGORMORTIS-01)", () => {
  const state = mixedDemonState("mayor", "vigormortis");
  const step = state.night.queue.find((entry) => entry.roleId === "vigormortis");
  assert.ok(step);
  const outcome = applyCommand(state, {
    id: "redirect-vigormortis",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: ["1"], deathIds: ["1"], redirectId: "7", poisonId: "5" },
  });
  assert.equal(outcome.status, "allowed", JSON.stringify(outcome));
  assert.equal(state.players["1"].alive, true, "the Mayor survives");
  assert.equal(state.players["7"].alive, false, "the Poisoner dies instead");
  assert.equal(minionRetainsAbility(state, "7"), true);
  assert.equal(isImpaired(state, "5"), true, "the chosen Clockmaker neighbour is poisoned");
  assert.equal(isImpaired(state, "1"), false, "the other eligible neighbour remains healthy");
});

test("the No Dashii can kill its poisoned Mayor neighbour without a redirect (TB-MAYOR-01, SNV-NODASHII-01)", () => {
  const state = mixedDemonState("mayor", "nodashii");
  reconcileNoDashiiPoison(state);
  assert.equal(isImpaired(state, "1"), true);
  const step = state.night.queue.find((entry) => entry.roleId === "nodashii");
  assert.ok(step);
  const outcome = applyCommand(state, {
    id: "poisoned-mayor",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: ["1"], deathIds: ["1"] },
  });
  assert.equal(outcome.status, "allowed", JSON.stringify(outcome));
  assert.equal(state.players["1"].alive, false);
});

test("a mixed S&V Demon respects the Monk and the Soldier (MIXED-PROTECTION-02)", () => {
  const at = { phase: "night" as const, number: 2 };
  const monkState = mixedDemonState();
  monkState.effects.push({
    id: "eff-monk-chef",
    kind: "protected",
    sourceId: "1",
    targetId: "3",
    start: at,
    expires: { phase: "night", number: 3 },
    active: true,
  } as Effect);
  const monkVortox = monkState.night.queue.find((step) => step.roleId === "vortox");
  assert.ok(monkVortox);
  assert.equal(completeStep(monkState, monkVortox.key, { targetIds: ["3"] }).ok, true);
  const monkOutcome = recordSvOutcome(monkState, monkVortox.key, { deathIds: ["3"] });
  assert.equal(monkOutcome.ok, true, JSON.stringify(monkOutcome));
  assert.equal(monkState.players["3"].alive, true, "the Monk's protection stops the Demon");
  assert.ok(
    monkState.log.some((entry) => entry.playerId === "3" && entry.consequence === "prevented"),
    "the prevention is journaled",
  );

  const soldierState = mixedDemonState();
  const soldierVortox = soldierState.night.queue.find((step) => step.roleId === "vortox");
  assert.ok(soldierVortox);
  assert.equal(completeStep(soldierState, soldierVortox.key, { targetIds: ["2"] }).ok, true);
  const soldierOutcome = recordSvOutcome(soldierState, soldierVortox.key, { deathIds: ["2"] });
  assert.equal(soldierOutcome.ok, true, JSON.stringify(soldierOutcome));
  assert.equal(soldierState.players["2"].alive, true, "the Soldier is safe from the Demon");
  assert.ok(
    kill(soldierState, "2", "ability", at, {}),
    "a mixed non-Demon ability is not the Demon and kills the Soldier",
  );
});

test("a mixed S&V Demon respects the BMR Fool's first death (MIXED-PROTECTION-03)", () => {
  const state = mixedDemonState("fool");
  const vortox = state.night.queue.find((step) => step.roleId === "vortox");
  assert.ok(vortox);
  assert.equal(completeStep(state, vortox.key, { targetIds: ["1"] }).ok, true);
  const outcome = recordSvOutcome(state, vortox.key, { deathIds: ["1"] });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(state.players["1"].alive, true, "the Fool's first death is prevented");
  assert.equal(state.players["1"].used?.fool, true, "the Fool's ability is spent");
});

test("a mixed non-Demon ability respects the Innkeeper's protection (MIXED-PROTECTION-04)", () => {
  const state = mixedDemonState();
  const at = { phase: "night" as const, number: 2 };
  state.effects.push({
    id: "eff-innkeeper-soldier",
    kind: "protected",
    bmr: "innkeeper",
    sourceId: "1",
    targetId: "2",
    start: at,
    expires: { phase: "night", number: 3 },
    active: true,
  } as Effect);
  assert.equal(
    kill(state, "2", "ability", at, {}),
    null,
    "the Innkeeper stops any ability tonight",
  );
  assert.equal(state.players["2"].alive, true);
});

test("a mixed execution respects the Devil's Advocate's protection (MIXED-PROTECTION-05)", () => {
  const state = mixedDemonState();
  state.phase = "day";
  state.day.number = 2;
  const at = { phase: "day" as const, number: 2 };
  state.effects.push({
    id: "eff-advocate-soldier",
    kind: "devilsadvocate",
    sourceId: "1",
    targetId: "2",
    start: at,
    expires: null,
    active: true,
    day: 2,
  } as Effect);
  assert.equal(kill(state, "2", "execution", at, {}), null, "the Advocate stops the death");
  assert.equal(state.players["2"].alive, true);
});

function mixedFangGuState(): GameState {
  const roles: RoleId[] = [
    "recluse",
    "monk",
    "mayor",
    "empath",
    "clockmaker",
    "fanggu",
    "poisoner",
  ];
  const assignment: Record<string, RoleId> = {
    "1": "recluse",
    "2": "monk",
    "3": "mayor",
    "4": "empath",
    "5": "clockmaker",
    "6": "fanggu",
    "7": "poisoner",
  };
  const state = createGame(7);
  state.script = {
    id: "custom-mixed-fanggu",
    name: "Mixed Fang Gu",
    edition: "custom",
    source: "file",
    roles,
  };
  state.scriptId = state.script.id;
  state.setup.count = 7;
  state.setup.roles = roles.slice();
  state.phase = "night";
  state.night.number = 2;
  for (const [id, roleId] of Object.entries(assignment)) {
    const player = state.players[id];
    player.roleId = roleId;
    player.shownRoleId = roleId;
    player.team = roleTeam(roleId) === "minion" || roleTeam(roleId) === "demon" ? "evil" : "good";
  }
  state.night.queue = buildMixedNightQueue(state);
  return state;
}

test("a Monk-protected Outsider blocks the Fang Gu jump (MIXED-PROTECTION-06)", () => {
  const state = mixedFangGuState();
  const at = { phase: "night" as const, number: 2 };
  state.effects.push({
    id: "eff-monk-recluse",
    kind: "protected",
    sourceId: "2",
    targetId: "1",
    start: at,
    expires: { phase: "night", number: 3 },
    active: true,
  } as Effect);
  const fanggu = state.night.queue.find((step) => step.roleId === "fanggu" && step.actorId === "6");
  assert.ok(fanggu);
  assert.equal(completeStep(state, fanggu.key, { targetIds: ["1"] }).ok, true);
  const outcome = recordSvOutcome(state, fanggu.key, { deathIds: ["1"] });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(state.players["1"].alive, true, "the Monk stops the jump");
  assert.equal(state.players["1"].roleId, "recluse");
  assert.equal(state.players["6"].alive, true, "the old Demon survives");
  assert.equal(state.players["6"].roleId, "fanggu");
  assert.equal(state.fangguJumped ?? false, false);
});

test("a Fang Gu redirected from the Mayor onto a Monk-protected Outsider neither kills nor jumps (TB-MAYOR-01, SNV-FANGGU-01)", () => {
  const state = mixedFangGuState();
  const monk = state.night.queue.find((entry) => entry.roleId === "monk");
  const fangGu = state.night.queue.find((entry) => entry.roleId === "fanggu");
  assert.ok(monk && fangGu);
  assert.equal(completeStep(state, monk.key, { targetIds: ["1"] }).ok, true);
  const outcome = applyCommand(state, {
    id: "redirect-fang-gu",
    type: "completeNightStep",
    payload: { key: fangGu.key, targetIds: ["3"], deathIds: ["3"], redirectId: "1" },
  });
  assert.equal(outcome.status, "allowed", JSON.stringify(outcome));
  assert.equal(state.deaths.length, 0);
  assert.equal(state.players["1"].roleId, "recluse");
  assert.equal(state.fangguJumped ?? false, false);
});

test("a living Vortox wins a mixed day with no execution (MIXED-VICTORY-01)", () => {
  const state = mixedDemonState();
  state.phase = "day";
  state.day.number = 2;
  assert.equal(state.day.execution, null);
  const winner = checkWin(state, { endOfDay: true });
  assert.equal(winner?.team, "evil");
  assert.equal(winner?.reason, "vortox");
});

test("a mixed Mastermind execution arms the extra day (MIXED-VICTORY-02)", () => {
  const roles: RoleId[] = ["mastermind", "imp", "chef", "empath", "soldier", "monk", "clockmaker"];
  const assignment: Record<string, RoleId> = {
    "1": "mastermind",
    "2": "imp",
    "3": "chef",
    "4": "empath",
    "5": "soldier",
    "6": "monk",
    "7": "clockmaker",
  };
  const state = createGame(7);
  state.script = {
    id: "custom-mixed-mastermind",
    name: "Mixed Mastermind",
    edition: "custom",
    source: "file",
    roles,
  };
  state.scriptId = state.script.id;
  state.setup.count = 7;
  state.setup.roles = roles.slice();
  state.phase = "day";
  state.day.number = 2;
  for (const [id, roleId] of Object.entries(assignment)) {
    const player = state.players[id];
    player.roleId = roleId;
    player.shownRoleId = roleId;
    player.team = roleTeam(roleId) === "minion" || roleTeam(roleId) === "demon" ? "evil" : "good";
  }
  const death = kill(state, "2", "execution", dayAt(state), {});
  state.day.execution = {
    playerId: "2",
    cause: "vote",
    at: "2030-01-01T00:00:00.000Z",
    nominationId: null,
    deathId: death?.id ?? null,
  };
  const winner = checkWin(state, {});
  assert.equal(winner, null, "the extra day suspends the win");
  assert.equal(state.mastermind?.active, true);
  assert.equal(state.mastermind?.playerId, "1");
});

test("a TB-only custom script keeps the Trouble Brewing win rules (MIXED-VICTORY-03)", () => {
  const state = createGame(7);
  state.script = {
    id: "custom-tb-only",
    name: "TB only",
    edition: "custom",
    source: "file",
    roles: ["chef", "empath", "soldier", "monk", "poisoner", "imp", "butler"],
  };
  state.scriptId = state.script.id;
  state.setup.count = 7;
  state.setup.roles = state.script.roles.slice();
  state.phase = "day";
  state.day.number = 1;
  state.script.roles.forEach((roleId, index) => {
    state.players[String(index + 1)].roleId = roleId;
  });
  assert.equal(checkWin(state, { endOfDay: true }), null, "a living Demon keeps the game going");
  const death = kill(state, "6", "execution", dayAt(state), {});
  assert.ok(death);
  state.day.execution = {
    playerId: "6",
    cause: "vote",
    at: AT,
    nominationId: null,
    deathId: death.id,
  };
  const winner = checkWin(state, { endOfDay: true });
  assert.equal(winner?.team, "good");
  assert.equal(winner?.reason, "demon-dead", "no removed gate opens a Vortox or Evil Twin win");
});

test("a mixed pool applies the shared Demon-dead and two-alive win checks (MIXED-VICTORY-04)", () => {
  const deadDemon = startMixedGame().state;
  assert.ok(
    kill(deadDemon, "7", "ability", { phase: "night", number: 1 }, {}),
    "the mixed pool records the Demon's death",
  );
  const good = checkWin(deadDemon);
  assert.equal(good?.team, "good");
  assert.equal(good?.reason, "demon-dead");

  const twoAlive = startMixedGame().state;
  for (const id of ["1", "2", "3", "4", "5"]) twoAlive.players[id].alive = false;
  const evil = checkWin(twoAlive);
  assert.equal(evil?.team, "evil");
  assert.equal(evil?.reason, "two-alive");
});

test("a mixed Barber swaps a TB and an S&V character (MIXED-TRANSFORM-01)", () => {
  const roles: RoleId[] = ["chef", "barber", "clockmaker", "monk", "soldier", "imp", "poisoner"];
  const assignment: Record<string, RoleId> = {
    "1": "chef",
    "2": "barber",
    "3": "clockmaker",
    "4": "monk",
    "5": "soldier",
    "6": "imp",
    "7": "poisoner",
  };
  const state = createGame(7);
  state.script = {
    id: "custom-mixed-barber",
    name: "Mixed Barber",
    edition: "custom",
    source: "file",
    roles,
  };
  state.scriptId = state.script.id;
  state.setup.count = 7;
  state.setup.roles = roles.slice();
  state.phase = "night";
  state.night.number = 2;
  for (const [id, roleId] of Object.entries(assignment)) {
    const player = state.players[id];
    player.roleId = roleId;
    player.shownRoleId = roleId;
    player.team = roleTeam(roleId) === "minion" || roleTeam(roleId) === "demon" ? "evil" : "good";
  }
  state.night.queue = buildMixedNightQueue(state);
  assert.ok(
    kill(
      state,
      "2",
      "ability",
      { phase: "night", number: 2 },
      { demon: true, ability: "imp", attackerId: "6" },
    ),
  );
  appendConditionalSteps(state);
  const barber = state.night.queue.find((step) => step.roleId === "barber");
  assert.ok(barber, "the Barber death appends its swap step");
  const result = completeStep(state, barber.key, { targetIds: ["1", "3"] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(state.players["1"].roleId, "clockmaker");
  assert.equal(state.players["3"].roleId, "chef");
});

test("a definition-only mixed script sets up, wakes, saves and replays (MIXED-DEFINITION-01)", () => {
  const script: Script = {
    id: "custom-definition-proof",
    name: "Definition proof",
    edition: "custom",
    source: "file",
    roles: [
      "monk",
      "clockmaker",
      "sage",
      "recluse",
      "saint",
      "butler",
      "baron",
      "imp",
      "soldier",
      "virgin",
      "undertaker",
    ],
  };
  const state = createGame(8);
  const runtime = createRuntime();
  let sent = 0;
  const run = (type: Command["type"], payload: Record<string, unknown> = {}) => {
    const result = applyCommand(
      state,
      { id: "definition-" + ++sent, type, payload, at: AT } as Command,
      runtime,
    );
    assert.equal(result.status, "allowed", type + ": " + JSON.stringify(result));
    return result;
  };
  run("bagUpdate", {
    patch: {
      script,
      count: 8,
      resetRoster: true,
      roles: ["monk", "clockmaker", "sage", "recluse", "saint", "butler", "baron", "imp"],
      bluffs: ["soldier", "virgin", "undertaker"],
    },
  });
  assert.deepEqual(setupErrors(state), []);
  assert.equal(
    state.setup.roles.filter((id) => roleTeam(id) === "outsider").length,
    3,
    "the Baron's two extra outsiders land in the bag",
  );
  run("startGame", {
    options: {
      assignment: {
        "1": "monk",
        "2": "clockmaker",
        "3": "sage",
        "4": "recluse",
        "5": "saint",
        "6": "butler",
        "7": "baron",
        "8": "imp",
      },
    },
  });
  assert.equal(startNight(state).ok, true);
  assert.deepEqual(
    state.night.queue.map((step) => step.roleId || step.system),
    ["minioninfo", "demoninfo", "butler", "clockmaker"],
    "the queue follows the script's own composition and official order",
  );
  assert.deepEqual(
    defineScript(script).nightOrder.first,
    ["butler", "clockmaker"],
    "the definition agrees with the queue",
  );
  const butler = state.night.queue.find((step) => step.roleId === "butler");
  assert.ok(butler);
  run("completeNightStep", { key: butler.key, targetIds: ["7"] });

  const exported = exportGame(state);
  assert.equal(importGame(exported).ok, true);
  const replayed = replay(state.journal, runtime);
  assert.equal(replayed.ok, true, JSON.stringify(replayed));
  if (replayed.ok) {
    assert.deepEqual(canonicalState(replayed.state), canonicalState(state));
  }
  assert.ok(
    scriptCompatibility(script).interactions.some(
      (entry) => entry.id === "jinx:recluse+sage" && entry.status === "verified",
    ),
    "the Recluse and Sage keep their registered verified jinx",
  );
});

test("the script composition selects the night path, not the edition label (MIXED-LABEL-01)", () => {
  const state = createGame(7);
  state.script = {
    id: "custom-label",
    name: "Label",
    edition: "snv",
    source: "file",
    roles: ["chef", "empath", "soldier", "monk", "poisoner", "imp", "butler"],
  };
  state.scriptId = state.script.id;
  state.setup.count = 7;
  state.setup.roles = state.script.roles.slice();
  state.script.roles.forEach((roleId, index) => {
    state.players[String(index + 1)].roleId = roleId;
  });
  state.phase = "night";
  state.night.number = 1;
  const roleOrder = buildNightQueue(state)
    .flatMap((step) => (step.roleId ? [step.roleId] : []))
    .filter((id) => id === "poisoner" || id === "empath" || id === "butler");
  assert.deepEqual(
    roleOrder,
    ["poisoner", "empath", "butler"],
    "the Trouble Brewing roles choose the Trouble Brewing night path",
  );
});

// A certified mixed pool must keep every rule-driven reveal. The Godfather's
// first-night card is a system step, so a queue builder that drops system steps
// silently loses a card the pinned rules require (Godfather r2394).
function mixedGodfatherState() {
  const roles: RoleId[] = ["godfather", "clockmaker", "oracle", "sweetheart", "imp"];
  const assignment: Record<string, RoleId> = {
    "1": "godfather",
    "2": "clockmaker",
    "3": "oracle",
    "4": "sweetheart",
    "5": "imp",
  };
  const state = createGame(5);
  state.script = {
    id: "custom-mixed-godfather",
    name: "Mixed Godfather",
    edition: "custom",
    source: "file",
    roles,
  };
  state.scriptId = state.script.id;
  state.setup.count = 5;
  state.setup.roles = roles.slice();
  state.setup.bluffs = [];
  state.phase = "night";
  state.night.number = 1;
  for (const [id, roleId] of Object.entries(assignment)) {
    const player = state.players[id];
    player.roleId = roleId;
    player.shownRoleId = roleId;
    player.team = roleTeam(roleId) === "minion" || roleTeam(roleId) === "demon" ? "evil" : "good";
  }
  state.night.queue = buildMixedNightQueue(state);
  return state;
}

test("a certified mixed pool keeps the Godfather card and places it after its step (MIXED-REVEAL-01)", () => {
  const state = mixedGodfatherState();
  const step = state.night.queue.find((candidate) => candidate.roleId === "godfather");
  assert.ok(step, "the Godfather wakes on the first night");
  assert.equal(completeStep(state, step.key).ok, true);
  const card = state.night.queue.find((candidate) => candidate.system === "godfather");
  assert.ok(card, "the mixed queue keeps the rule-driven reveal instead of dropping it");
  assert.ok(
    state.night.queue.indexOf(card) > state.night.queue.indexOf(step),
    "the card sits after the step it came from in the actual queue",
  );
  assert.deepEqual(
    state.night.queue
      .filter((candidate) => !candidate.done && !candidate.skipped)
      .slice(0, 1)
      .map((candidate) => candidate.roleId || candidate.system),
    ["godfather"],
    "the card is reachable as the next unresolved step",
  );
});

test("a mixed pool normalizes the reveal rank against the official night order (MIXED-REVEAL-02)", () => {
  const state = mixedGodfatherState();
  const step = state.night.queue.find((candidate) => candidate.roleId === "godfather")!;
  assert.equal(completeStep(state, step.key).ok, true);
  const card = state.night.queue.find((candidate) => candidate.system === "godfather")!;
  const ranks = state.night.queue.map((candidate) => Number(candidate.order) || 0);
  assert.deepEqual(
    ranks,
    [...ranks].sort((a, b) => a - b),
    "the queue stays in rank order",
  );
  assert.ok(
    Number(card.order) > Number(step.order),
    "the normalized reveal rank follows the step rank",
  );
});

// Seamstress r3354 compares alignment; Recluse r3229 and Spy r3269 let
// the host choose the alignment that an information ability detects.
// Seamstress r3354 and the Spy r3269 / Recluse r3229 registrations: a
// registration is the host's statement about what an ability detects. An
// impaired registrant has no ability, so its registration cannot decide the
// answer, and the Seamstress is told the printed alignment.
test("a mixed-script Seamstress ignores the registration of an impaired registrant (SNV-SEAMSTRESS-01, TB-RECLUSE-02)", () => {
  const assignment = {
    1: "seamstress",
    2: "artist",
    3: "monk",
    4: "sailor",
    5: "soldier",
    6: "recluse",
    7: "spy",
    8: "imp",
  } as const;
  const roles = Object.values(assignment);
  const bluffs = ["savant", "sage", "oracle"] as const;
  const script: Script = {
    id: "custom-seamstress-impaired-proof",
    name: "Seamstress impaired registration proof",
    edition: "custom",
    source: "file",
    roles: [...roles, ...bluffs],
  };
  const build = (poisonRecluse: boolean): GameState => {
    const state = createGame(8);
    let sent = 0;
    const run = (type: Command["type"], payload: Record<string, unknown> = {}) => {
      const apply = applyCommand(state, {
        id: "impaired-" + ++sent,
        type,
        payload,
        at: AT,
      } as Command);
      assert.equal(apply.status, "allowed", JSON.stringify(apply));
    };
    run("bagUpdate", {
      patch: { script, count: 8, resetRoster: true, roles, bluffs: [...bluffs] },
    });
    run("startGame", { options: { assignment } });
    if (poisonRecluse) {
      state.effects.push({
        id: "recluse-poison",
        kind: "poison",
        sourceId: "8",
        targetId: "6",
        start: { phase: "night", number: 1 },
        expires: null,
        active: true,
      });
    }
    return state;
  };
  const stepOf = (state: GameState) => {
    const step = state.night.queue.find((entry) => entry.roleId === "seamstress");
    assert.ok(step);
    return step;
  };

  const healthy = build(false);
  const healthyInfo = infoForStep(healthy, stepOf(healthy), {
    targetIds: ["6", "2"],
    registrations: { 6: "evil" },
  });
  assert.equal(healthyInfo.value, false, "a healthy Recluse registers as evil");

  const impaired = build(true);
  const impairedStep = stepOf(impaired);
  assert.equal(isImpaired(impaired, "6"), true);
  const impairedInfo = infoForStep(impaired, impairedStep, {
    targetIds: ["6", "2"],
    registrations: { 6: "evil" },
  });
  assert.equal(impairedInfo.value, true, "the impaired Recluse keeps its printed good alignment");
  const rejected = applyCommand(impaired, {
    id: "impaired-registration",
    type: "completeNightStep",
    payload: { key: impairedStep.key, targetIds: ["6", "2"], registrations: { 6: "evil" } },
  } as Command);
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.status === "rejected" ? rejected.errorCode : null, "error.67");
  const accepted = applyCommand(impaired, {
    id: "impaired-no-registration",
    type: "completeNightStep",
    payload: { key: impairedStep.key, targetIds: ["6", "2"] },
  } as Command);
  assert.equal(accepted.status, "allowed", JSON.stringify(accepted));
  assert.equal(
    impaired.night.queue.find((entry) => entry.key === impairedStep.key)?.given?.value,
    true,
  );
});

test("a mixed-script Seamstress compares registered alignments for this answer (SNV-SEAMSTRESS-01)", () => {
  for (const { target, registration, same, version } of [
    { target: "6", registration: undefined, same: true },
    { target: "6", registration: "evil", same: false },
    { target: "7", registration: "good", same: true },
    { target: "6", registration: "evil", same: true, version: LATE_TWIN_WIN_RULESET_VERSION },
  ]) {
    const assignment = {
      1: "seamstress",
      2: "artist",
      3: "monk",
      4: "sailor",
      5: "soldier",
      6: "recluse",
      7: "spy",
      8: "imp",
    } as const;
    const roles = Object.values(assignment);
    const bluffs = ["savant", "sage", "oracle"] as const;
    const script: Script = {
      id: "custom-seamstress-proof",
      name: "Seamstress registration proof",
      edition: "custom",
      source: "file",
      roles: [...roles, ...bluffs],
    };
    const state = createGame(8);
    const run = (type: Command["type"], payload: Record<string, unknown> = {}) => {
      const apply = applyCommand(state, {
        id: "registrant-" + type,
        type,
        payload,
        at: AT,
        ...(type === "completeNightStep" && version ? { rulesetVersion: version } : {}),
      } as Command);
      assert.equal(apply.status, "allowed", JSON.stringify(apply));
      return apply;
    };
    run("bagUpdate", {
      patch: { script, count: 8, resetRoster: true, roles, bluffs: [...bluffs] },
    });
    run("startGame", { options: { assignment } });
    assert.equal(state.script.manualOnly, false, "the mixed script uses an automatic queue");
    const step = state.night.queue.find((entry) => entry.roleId === "seamstress");
    assert.ok(step);
    const targetIds = [target, "2"];
    const registrations = registration ? { [target]: registration } : {};
    const info = infoForStep(
      state,
      step,
      { targetIds, registrations },
      { ...systemPorts, rulesetVersion: version },
    );
    assert.equal(info.kind, "yes-no");
    assert.equal(info.value, same);
    run("completeNightStep", { key: step.key, targetIds, registrations });
    assert.equal(state.night.queue.find((entry) => entry.key === step.key)?.given?.value, same);
    const restored = importGame(exportGame(state));
    if (!restored.ok) assert.fail(restored.error);
    assert.deepEqual(canonicalState(restored.state), canonicalState(state));
  }
});
