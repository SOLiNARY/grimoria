import assert from "node:assert/strict";
import test from "node:test";

import { canonicalState, dealGame, executeByDecision, recordVirginNomination } from "./index.ts";
import { createGame } from "../model/state.ts";
import type { GameState } from "../model/types.ts";

// Virgin r3211: "A dead player nominates the Virgin. The dead, however, cannot
// nominate. The Storyteller declares that the nomination does not count. The
// Virgin does not lose their ability." Zombuul r3263 keeps a first-dead Zombuul
// registered as dead, so its nomination is refused on every day path.

const ROLES = ["virgin", "chef", "empath", "monk", "soldier", "poisoner", "zombuul"];
const BLUFFS = ["butler", "saint", "slayer"];
const ASSIGNMENT = {
  "1": "virgin",
  "2": "chef",
  "3": "empath",
  "4": "monk",
  "5": "soldier",
  "6": "poisoner",
  "7": "zombuul",
};

function dayAfterExecution(): GameState {
  const state = createGame(7);
  state.script = {
    id: "custom-virgin-zombuul",
    name: "Virgin and Zombuul",
    edition: "custom",
    source: "file",
    roles: [...ROLES, ...BLUFFS],
  };
  state.scriptId = state.script.id;
  state.setup.count = 7;
  state.setup.roles = ROLES.slice();
  state.setup.bluffs = BLUFFS.slice();
  const dealt = dealGame(state, { assignment: ASSIGNMENT });
  assert.equal(dealt.ok, true, JSON.stringify(dealt));
  for (const id of state.order) state.players[id].name = "P" + id;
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
  const executed = executeByDecision(state, "2");
  assert.equal(executed.ok, true, JSON.stringify(executed));
  assert.ok(state.day.execution, "the day already carries an execution");
  state.players["7"].registeredDead = true;
  state.players["7"].used.zombuul = true;
  assert.equal(state.players["7"].alive, true, "the Zombuul is secretly alive");
  return state;
}

test("a registered-dead Zombuul cannot be the Virgin's first nominator after a day execution (TB-VIRGIN-01)", () => {
  const state = dayAfterExecution();
  const before = canonicalState(state);
  const logBefore = state.log.length;

  const refused = recordVirginNomination(state, "7", "1");

  if (refused.ok) assert.fail("a registered-dead nominator must be refused");
  assert.ok("errorCode" in refused, "the rejection names a code");
  assert.equal(refused.errorCode, "error.11");
  assert.deepEqual(canonicalState(state), before, "a forged path changes nothing");
  assert.equal(state.day.nominations.length, 0, "no nomination is appended");
  assert.equal(state.log.length, logBefore, "no log line is written");
  assert.equal(state.players["1"].used.virgin, undefined, "the Virgin keeps the ability");
});

test("a living nominator still records the Virgin's first nomination after a day execution (TB-VIRGIN-01)", () => {
  const state = dayAfterExecution();

  // Seat 6 is the Poisoner: a living Minion, so the ability does not trigger
  // and the nomination is recorded without spending the day's execution.
  const recorded = recordVirginNomination(state, "6", "1");

  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  assert.equal(state.players["1"].used.virgin, true, "the first nomination spends the ability");
  assert.equal(state.day.nominations.length, 1);
  assert.equal(state.day.nominations[0]!.nominatorId, "6");
  assert.equal(state.day.nominations[0]!.recorded, true);
});
