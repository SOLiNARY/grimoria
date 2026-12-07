import test from "node:test";
import assert from "node:assert/strict";
import { createGame } from "../../../core/model/state.ts";
import type { GameState, NightStep } from "../../../core/model/types.ts";
import { stepContext } from "./step-context.ts";
import type { StepDraftSource } from "./step-context.ts";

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

function svDemonStep(): NightStep {
  return {
    key: "n2-9-vortox-8",
    kind: "role",
    roleId: "vortox",
    sv: true,
    bmr: false,
    actorId: "8",
    actorName: "Player 8",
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

function drafts(key: string, selected: string[], deaths: string[] | undefined): StepDraftSource {
  return {
    registrations: new Map(),
    targets: new Map([[key, selected]]),
    redirects: new Map(),
    givens: new Map(),
    bmrDeaths: new Map(deaths === undefined ? [] : [[key, deaths]]),
    bmrResurrect: new Map(),
    bmrRoles: new Map(),
    bmrDrunk: new Map(),
    bmrPoison: new Map(),
  };
}

function keyOf(state: GameState, step: NightStep): string {
  return `${state.createdAt}:${state.night.number}:${step.key}`;
}

test("a death draft from the previous target is dropped after the target changes", () => {
  const state = svDemonState();
  const step = svDemonStep();
  const key = keyOf(state, step);
  const context = stepContext(state, drafts(key, ["3"], ["2"]), step);
  assert.deepEqual(context.payload.deathIds, ["3"], "the new target wins over the stale draft");
});

test("a mandatory Demon death cannot be cleared by an empty stale draft", () => {
  const state = svDemonState();
  const step = svDemonStep();
  const key = keyOf(state, step);
  const context = stepContext(state, drafts(key, ["3"], []), step);
  assert.deepEqual(context.payload.deathIds, ["3"], "the engine would reject an empty night");
});

test("a Bad Moon Rising killing step sends its prefilled death and keeps a cleared draft", () => {
  const state = svDemonState();
  state.players["8"]!.roleId = "shabaloth";
  state.players["8"]!.shownRoleId = "shabaloth";
  const step: NightStep = {
    ...svDemonStep(),
    key: "n2-9-shabaloth-1",
    roleId: "shabaloth",
    sv: false,
    bmr: true,
    canKill: true,
    targetMode: "two",
    minTargets: 2,
    maxTargets: 2,
  };
  const key = keyOf(state, step);
  const open = stepContext(state, drafts(key, ["2", "3"], undefined), step);
  assert.deepEqual(open.payload.deathIds, ["2", "3"], "Open step sends the lawful deaths");
  const cleared = stepContext(state, drafts(key, ["2", "3"], []), step);
  assert.deepEqual(cleared.payload.deathIds, [], "a cleared draft wins over the prefill");
});

test("a protected target keeps an intentionally cleared death draft", () => {
  const state = svDemonState();
  state.effects.push({
    id: "context-protected-3",
    kind: "protected",
    sourceId: "1",
    targetId: "3",
    start: { phase: "night", number: 2 },
    expires: { phase: "night", number: 3 },
    active: true,
  });
  const step = svDemonStep();
  const key = keyOf(state, step);
  const context = stepContext(state, drafts(key, ["3"], []), step);
  assert.deepEqual(context.payload.deathIds, [], "protection makes the empty night legal");
});
