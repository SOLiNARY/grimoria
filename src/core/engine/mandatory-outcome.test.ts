// Issue #629: a Bad Moon Rising night step whose printed ability kills cannot
// complete while a chosen, living, unprotected target still has no recorded
// death. Pinned text: Gossip r3302, Godfather r3279, Zombuul r3263, Shabaloth
// r3265, Po r3266. Every lawful no-death case stays legal.
import test from "node:test";
import assert from "node:assert/strict";
import { createGame } from "../model/state.ts";
import { BMR, BMR_ALL, compositionFor, roleTeam } from "../model/rules.ts";
import { badMoonRisingScript } from "../model/scripts.ts";
import { systemPorts } from "../model/ports.ts";
import type { GameState, NightStep, RoleId } from "../model/types.ts";
import {
  applyCommand,
  canonicalState,
  dealGame,
  endDay,
  endNight,
  executeByDecision,
  gossipStatement,
  skipStep,
  startNight,
} from "./index.ts";
import { ANY_STEP_RESURRECTS_RULESET_VERSION } from "./command-versions.ts";

function make(assignment: Record<string, RoleId>, count = 8): GameState {
  const state = createGame(count);
  state.script = badMoonRisingScript();
  state.scriptId = "bmr";
  state.setup.count = count;
  const required = [...new Set(Object.values(assignment))];
  const counts: Record<string, number> = { townsfolk: 0, outsider: 0, minion: 0, demon: 0 };
  for (const id of required) counts[roleTeam(id)!] += 1;
  const target = compositionFor(count, required)!;
  const roles = [...required];
  for (const team of ["outsider", "townsfolk", "minion", "demon"] as const) {
    const need = target[team] - counts[team];
    assert.ok(need >= 0, "too many " + team + " in fixture");
    roles.push(...BMR[team].filter((id) => !roles.includes(id)).slice(0, need));
  }
  assert.equal(roles.length, count, "fixture bag size");
  for (const id of required) if (!state.script.roles.includes(id)) state.script.roles.push(id);
  state.setup.roles = roles;
  state.setup.bluffs = BMR_ALL.filter((id) => !roles.includes(id)).slice(0, 3);
  const full = { ...assignment };
  const spare = roles.filter((id) => !required.includes(id));
  for (const id of state.order) if (!full[id]) full[id] = spare.shift()!;
  const result = dealGame(state, { assignment: full });
  assert.equal(result.ok, true, JSON.stringify(result));
  for (const id of state.order) state.players[id].name = "P" + id;
  return state;
}

function skipAll(state: GameState): void {
  for (let guard = 0; guard < 40; guard += 1) {
    const step = state.night.queue.find((candidate) => !candidate.done && !candidate.skipped);
    if (!step) return;
    if (skipStep(state, step.key, "fixture").ok) continue;
    const legacy = skipStep(state, step.key, "fixture", {
      ...systemPorts,
      rulesetVersion: ANY_STEP_RESURRECTS_RULESET_VERSION,
    });
    assert.equal(legacy.ok, true, JSON.stringify(legacy));
  }
}

/** Skips every open step as a fixture does, then closes the night and day. */
function nextNight(state: GameState): void {
  if (state.phase !== "night") assert.equal(startNight(state).ok, true);
  skipAll(state);
  assert.equal(endNight(state).ok, true);
  assert.equal(endDay(state).ok, true);
}

function stepOf(state: GameState, roleId: RoleId): NightStep {
  const step = state.night.queue.find((candidate) => candidate.roleId === roleId);
  assert.ok(step, roleId + " has no step");
  return step;
}

function livingTargets(state: GameState, exclude: string[] = []): string[] {
  return state.order.filter((id) => state.players[id].alive && !exclude.includes(id));
}

test("a working Shabaloth cannot complete with two living unprotected targets and no recorded death (BMR-SHABALOTH-01)", () => {
  const state = make({ 1: "shabaloth", 2: "chambermaid", 3: "sailor", 4: "courtier" });
  nextNight(state);
  const step = stepOf(state, "shabaloth");
  const targets = livingTargets(state, ["1", "3"]).slice(0, 2);
  assert.equal(targets.length, 2);
  const before = canonicalState(state);
  const refused = applyCommand(state, {
    id: "shabaloth-empty",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: targets },
  });
  assert.equal(refused.status, "rejected", JSON.stringify(refused));
  assert.equal(refused.errorCode, "error.51");
  assert.equal(step.done, false, "the refused step stays open");
  assert.deepEqual(canonicalState(state), before, "and changes nothing");
  assert.equal(
    endNight(state).ok,
    false,
    "the night cannot close over the unrecorded killing step",
  );

  const partial = applyCommand(state, {
    id: "shabaloth-one-death",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: targets, deathIds: [targets[0]!] },
  });
  assert.equal(partial.status, "rejected", JSON.stringify(partial));
  assert.equal(step.done, false, "the second chosen target is still required");

  const allowed = applyCommand(state, {
    id: "shabaloth-deaths",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: targets, deathIds: targets },
  });
  assert.equal(allowed.status, "allowed", JSON.stringify(allowed));
  assert.deepEqual(
    targets.filter((id) => state.players[id]!.alive),
    [],
    "both chosen targets die",
  );
});

test("a working Shabaloth cannot complete with two living targets and only one recorded death (BMR-SHABALOTH-01)", () => {
  const state = make({ 1: "shabaloth", 2: "chambermaid", 3: "sailor", 4: "courtier" });
  nextNight(state);
  const step = stepOf(state, "shabaloth");
  const targets = livingTargets(state, ["1", "3"]).slice(0, 2);
  assert.equal(targets.length, 2);
  const before = canonicalState(state);
  const refused = applyCommand(state, {
    id: "shabaloth-partial",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: targets, deathIds: [targets[0]!] },
  });
  assert.equal(refused.status, "rejected", JSON.stringify(refused));
  assert.equal(refused.errorCode, "error.51");
  assert.equal(step.done, false, "the refused step stays open");
  assert.deepEqual(canonicalState(state), before, "and changes nothing");
});

test("a working Po cannot complete after choosing a player without recording the death (BMR-PO-01)", () => {
  const state = make({ 1: "chambermaid", 2: "courtier", 3: "sailor", 4: "gossip", 6: "po" });
  nextNight(state);
  const step = stepOf(state, "po");
  const target = livingTargets(state, ["6"])[0]!;
  const refused = applyCommand(state, {
    id: "po-empty",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: [target] },
  });
  assert.equal(refused.status, "rejected", JSON.stringify(refused));
  assert.equal(refused.errorCode, "error.51");
  assert.equal(step.done, false);
  assert.equal(state.players[target].alive, true);

  const recorded = applyCommand(state, {
    id: "po-death",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: [target], deathIds: [target] },
  });
  assert.equal(recorded.status, "allowed", JSON.stringify(recorded));
  assert.equal(state.players[target].alive, false);
});

test("a charged Po cannot complete with three targets and no recorded death (BMR-PO-01)", () => {
  const state = make({ 1: "chambermaid", 2: "courtier", 3: "sailor", 4: "gossip", 6: "po" });
  nextNight(state);
  const first = stepOf(state, "po");
  const none = applyCommand(state, {
    id: "po-no-one",
    type: "completeNightStep",
    payload: { key: first.key, targetIds: [] },
  });
  assert.equal(none.status, "allowed", JSON.stringify(none));
  nextNight(state);
  const charged = stepOf(state, "po");
  assert.equal(charged.minTargets, 3);
  const targets = livingTargets(state, ["6"]).slice(0, 3);
  assert.equal(targets.length, 3);
  const refused = applyCommand(state, {
    id: "po-three-empty",
    type: "completeNightStep",
    payload: { key: charged.key, targetIds: targets },
  });
  assert.equal(refused.status, "rejected", JSON.stringify(refused));
  assert.equal(refused.errorCode, "error.51");
  assert.equal(charged.done, false);
  assert.deepEqual(
    targets.filter((id) => !state.players[id].alive),
    [],
    "no death lands",
  );
});

test("a Gossip after a true statement cannot complete without the scheduled death (BMR-GOSSIP-01)", () => {
  const state = make({ 1: "chambermaid", 2: "courtier", 3: "sailor", 4: "gossip", 6: "po" });
  startNight(state);
  skipAll(state);
  assert.equal(endNight(state).ok, true);
  assert.equal(gossipStatement(state, true).ok, true);
  assert.equal(endDay(state).ok, true);
  const step = stepOf(state, "gossip");
  const target = livingTargets(state, ["4"])[0]!;
  const refused = applyCommand(state, {
    id: "gossip-empty",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: [target] },
  });
  assert.equal(refused.status, "rejected", JSON.stringify(refused));
  assert.equal(refused.errorCode, "error.51");
  assert.equal(step.done, false);
  assert.equal(state.players[target].alive, true);
});

test("a Godfather after a daytime Outsider death cannot complete without the death (BMR-GODFATHER-02)", () => {
  const state = make({
    1: "chambermaid",
    2: "courtier",
    3: "sailor",
    4: "gossip",
    5: "godfather",
    6: "po",
    7: "moonchild",
  });
  startNight(state);
  skipAll(state);
  assert.equal(endNight(state).ok, true);
  assert.equal(executeByDecision(state, "7").ok, true, "the Outsider is executed");
  assert.equal(endDay(state).ok, true);
  const step = stepOf(state, "godfather");
  const target = livingTargets(state, ["5"])[0]!;
  const refused = applyCommand(state, {
    id: "godfather-empty",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: [target] },
  });
  assert.equal(refused.status, "rejected", JSON.stringify(refused));
  assert.equal(refused.errorCode, "error.51");
  assert.equal(step.done, false);
  assert.equal(state.players[target].alive, true);

  const recorded = applyCommand(state, {
    id: "godfather-death",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: [target], deathIds: [target] },
  });
  assert.equal(recorded.status, "allowed", JSON.stringify(recorded));
  assert.equal(state.players[target].alive, false);
});

test("a woken Zombuul cannot complete without the death it chose (BMR-ZOMBUUL-01)", () => {
  const state = make({ 1: "zombuul", 2: "chambermaid", 3: "sailor", 4: "courtier" });
  nextNight(state);
  const step = stepOf(state, "zombuul");
  const target = livingTargets(state, ["1"])[0]!;
  const refused = applyCommand(state, {
    id: "zombuul-empty",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: [target] },
  });
  assert.equal(refused.status, "rejected", JSON.stringify(refused));
  assert.equal(refused.errorCode, "error.51");
  assert.equal(step.done, false);
  assert.equal(state.players[target].alive, true);

  const recorded = applyCommand(state, {
    id: "zombuul-death",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: [target], deathIds: [target] },
  });
  assert.equal(recorded.status, "allowed", JSON.stringify(recorded));
  assert.equal(state.players[target].alive, false);
});

test("a protected target is recorded as a prevented death, not refused (BMR-SHABALOTH-01)", () => {
  // The Fool's first death is prevented; the host still marks the chosen death.
  const state = make({ 1: "shabaloth", 2: "fool", 3: "sailor", 4: "courtier" });
  nextNight(state);
  const step = stepOf(state, "shabaloth");
  const fool = "2";
  const other = livingTargets(state, ["1", fool, "3"])[0]!;
  const before = canonicalState(state);
  const allowed = applyCommand(state, {
    id: "shabaloth-fool",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: [fool, other], deathIds: [fool, other] },
  });
  assert.equal(allowed.status, "allowed", JSON.stringify(allowed));
  assert.notDeepEqual(canonicalState(state), before);
  assert.equal(state.players[other].alive, false, "the unprotected target dies");
  assert.equal(state.players[fool].alive, true, "the Fool's first death is prevented");
  assert.equal(state.players[fool].used?.fool, true, "and its ability is spent");
  assert.ok(
    state.log.some((entry) => entry.playerId === fool && entry.consequence === "prevented"),
    "the outcome is recorded as prevented",
  );
});

test("a Shabaloth resolves its two chosen deaths in order: a dying Tea Lady stops protecting her neighbour (BMR-SHABALOTH-01, BMR-TEALADY-01)", () => {
  const state = make({ 1: "shabaloth", 2: "chambermaid", 3: "tealady", 4: "sailor" });
  nextNight(state);
  const step = stepOf(state, "shabaloth");
  const before = canonicalState(state);
  // The Tea Lady is chosen first, so her death removes the protection from
  // her good neighbour before that neighbour's own death resolves.
  const missing = applyCommand(state, {
    id: "shabaloth-tea-only",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: ["3", "2"], deathIds: ["3"] },
  });
  assert.equal(missing.status, "rejected", JSON.stringify(missing));
  assert.equal(missing.errorCode, "error.51");
  assert.equal(step.done, false, "the refused step stays open");
  assert.deepEqual(canonicalState(state), before, "and changes neither the state nor the log");

  const both = applyCommand(state, {
    id: "shabaloth-tea-both",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: ["3", "2"], deathIds: ["2", "3"] },
  });
  assert.equal(both.status, "allowed", JSON.stringify(both));
  assert.equal(state.players["3"].alive, false, "the Tea Lady dies");
  assert.equal(state.players["2"].alive, false, "and her unprotected neighbour dies with her");
});

test("a Tea Lady chosen second protects her neighbour chosen first (BMR-SHABALOTH-01, BMR-TEALADY-01)", () => {
  const state = make({ 1: "shabaloth", 2: "chambermaid", 3: "tealady", 4: "sailor" });
  nextNight(state);
  const step = stepOf(state, "shabaloth");
  const allowed = applyCommand(state, {
    id: "shabaloth-neighbour-first",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: ["2", "3"], deathIds: ["2", "3"] },
  });
  assert.equal(allowed.status, "allowed", JSON.stringify(allowed));
  assert.equal(
    state.players["2"].alive,
    true,
    "the neighbour was protected when his death resolved",
  );
  assert.equal(state.players["3"].alive, false, "the Tea Lady is not protected by her own ability");
});

test("a Tea Lady neighbour and an Innkeeper target stay lawful empty outcomes when the host marks them (BMR-SHABALOTH-01)", () => {
  const state = make({ 1: "shabaloth", 2: "sailor", 3: "tealady", 4: "courtier" });
  nextNight(state);
  const step = stepOf(state, "shabaloth");
  const targets = livingTargets(state, ["1"]).slice(0, 2);
  // The Tea Lady protects an alive neighbour; the host marks both deaths, and
  // only a target the protection does not cover can die.
  const allowed = applyCommand(state, {
    id: "shabaloth-protected",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: targets, deathIds: targets },
  });
  assert.equal(allowed.status, "allowed", JSON.stringify(allowed));
});

test("an impaired killing ability completes with no death (BMR-SHABALOTH-01)", () => {
  const state = make({ 1: "shabaloth", 2: "chambermaid", 3: "sailor", 4: "courtier" });
  nextNight(state);
  state.effects.push({
    id: "fixture-poison",
    kind: "poison",
    sourceId: "2",
    targetId: "1",
    start: { phase: "night", number: 2 },
    expires: { phase: "night", number: 3 },
    active: true,
  });
  const step = stepOf(state, "shabaloth");
  const targets = livingTargets(state, ["1"]).slice(0, 2);
  const allowed = applyCommand(state, {
    id: "shabaloth-poisoned",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: targets },
  });
  assert.equal(allowed.status, "allowed", JSON.stringify(allowed));
  assert.equal(stepOf(state, "shabaloth").done, true);
  assert.deepEqual(
    targets.filter((id) => !state.players[id].alive),
    [],
    "a drunk or poisoned ability kills nobody",
  );
});

test("the Po's printed choose-nobody stays a lawful empty outcome (BMR-PO-01)", () => {
  const state = make({ 1: "chambermaid", 2: "courtier", 3: "sailor", 4: "gossip", 6: "po" });
  nextNight(state);
  const step = stepOf(state, "po");
  const allowed = applyCommand(state, {
    id: "po-nobody",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: [] },
  });
  assert.equal(allowed.status, "allowed", JSON.stringify(allowed));
  assert.equal(stepOf(state, "po").done, true);
  assert.deepEqual(state.deaths, []);
});

test("a chosen target that is already dead is a lawful empty outcome (BMR-ZOMBUUL-01)", () => {
  const state = make({ 1: "zombuul", 2: "chambermaid", 3: "sailor", 4: "courtier" });
  nextNight(state);
  state.players["2"].alive = false;
  const step = stepOf(state, "zombuul");
  const allowed = applyCommand(state, {
    id: "zombuul-corpse",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: ["2"] },
  });
  assert.equal(allowed.status, "allowed", JSON.stringify(allowed));
  assert.equal(stepOf(state, "zombuul").done, true);
});

test("an Exorcist-blocked Demon records no death and is not refused (BMR-EXORCIST-01)", () => {
  const state = make({ 1: "shabaloth", 2: "chambermaid", 3: "sailor", 4: "courtier" });
  nextNight(state);
  const demon = stepOf(state, "shabaloth");
  demon.blocked = true;
  const allowed = applyCommand(state, {
    id: "shabaloth-blocked",
    type: "completeNightStep",
    payload: { key: demon.key, targetIds: livingTargets(state, ["1"]).slice(0, 2) },
  });
  assert.equal(allowed.status, "allowed", JSON.stringify(allowed));
  assert.equal(stepOf(state, "shabaloth").done, true);
});

test("a Mayor target is the Storyteller's redirect, not a lost outcome (BMR-SHABALOTH-01)", () => {
  const state = make({ 1: "shabaloth", 2: "mayor", 3: "sailor", 4: "courtier" });
  nextNight(state);
  const step = stepOf(state, "shabaloth");
  const other = livingTargets(state, ["1", "2", "3"])[0]!;
  const allowed = applyCommand(state, {
    id: "shabaloth-mayor",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: ["2", other], deathIds: [other] },
  });
  assert.equal(allowed.status, "allowed", JSON.stringify(allowed));
  assert.equal(state.players["2"].alive, true, "the Mayor redirect is not a required death");
  assert.equal(state.players[other].alive, false);
});

test("a Soldier chosen by a Demon is lawful while the ability works (BMR-SHABALOTH-01)", () => {
  const state = make({ 1: "shabaloth", 2: "soldier", 3: "sailor", 4: "courtier" });
  nextNight(state);
  const step = stepOf(state, "shabaloth");
  const other = livingTargets(state, ["1", "2", "3"])[0]!;
  const allowed = applyCommand(state, {
    id: "shabaloth-soldier",
    type: "completeNightStep",
    payload: { key: step.key, targetIds: ["2", other], deathIds: [other] },
  });
  assert.equal(allowed.status, "allowed", "the Soldier is safe: " + JSON.stringify(allowed));
  assert.equal(state.players["2"].alive, true);
  assert.equal(state.players[other].alive, false, "the Soldier's safety is not a lost outcome");
});
