import assert from "node:assert/strict";
import test from "node:test";
import { createGame } from "../../model/state.ts";
import { nightResolverFor, nightStepFor } from "../night-step.ts";
import { dayActionFor } from "../registry.ts";
import { role } from "./role.ts";

test("the Juggler declares its wake on the night-step capability for other nights (SNV-JUGGLER-01)", () => {
  assert.equal(nightStepFor(role, 1), undefined, "the Juggler does not wake on night 1");
  assert.equal(nightResolverFor(role, 2), undefined, "the engine keeps the answer path");
  for (const night of [2, 3]) {
    const step = nightStepFor(role, night);
    assert.deepEqual(
      { target: step?.target, infoKind: step?.infoKind },
      { target: "none", infoKind: "number" },
    );
    assert.equal(typeof step?.actor, "function");
  }
});

test("the Juggler wakes only on the night after its guessing day (SNV-JUGGLER-01)", () => {
  const state = createGame(5);
  state.night.number = 2;
  const player = state.players["1"];
  player.roleId = "juggler";
  player.alive = true;
  state.juggler = { day: 1, guesses: {}, holderId: "1" };
  const step = nightStepFor(role, 2);
  assert.ok(step?.actor);

  assert.equal(step.actor(state, 2, player), player, "the night after the guessing day");
  state.juggler.day = 2;
  assert.equal(step.actor(state, 2, player), null, "not on the guessing day itself");

  state.juggler.day = 1;
  player.used = { juggler: true };
  assert.equal(step.actor(state, 2, player), null, "a spent Juggler never wakes again");
});

test("the Juggler day action accepts zero to five guesses and counts repeated pairs separately (SNV-JUGGLER-01)", () => {
  const action = dayActionFor(role, "juggler-guess");
  assert.ok(action, "the Juggler declares a daytime guessing capability");
  const guess = { playerId: "2", roleId: "clockmaker" };
  const facts = {
    player: (id: string) => (id === "2" ? { id, roleId: "clockmaker" } : null),
    hasRole: (id: string) => id === "clockmaker" || id === "dreamer",
  };
  assert.deepEqual(action.resolve({ ...facts, guesses: [] }), {
    ok: true,
    guesses: [],
    correct: 0,
  });
  const five = [guess, guess, { ...guess, roleId: "dreamer" }, guess, guess];
  assert.deepEqual(action.resolve({ ...facts, guesses: five }), {
    ok: true,
    guesses: five,
    correct: 4,
  });
  for (const [guesses, code] of [
    [[...five, guess], "error.39"],
    [[{ ...guess, playerId: "missing" }], "error.31"],
    [[{ ...guess, roleId: "unknown" }], "error.2"],
  ] as const) {
    const result = action.resolve({ ...facts, guesses });
    assert.ok(!result.ok);
    assert.equal(result.errorCode, code);
  }
});

test("the Juggler day action uses each holder's own first day and guessing record (SNV-JUGGLER-01)", () => {
  const action = dayActionFor(role, "juggler-guess");
  assert.ok(action);
  assert.equal(action.canGuess({ day: 1, storedDay: null, firstDay: 1 }), true);
  assert.equal(action.canGuess({ day: 2, storedDay: null, firstDay: 1 }), false);
  assert.equal(action.canGuess({ day: 3, storedDay: null, firstDay: null }), true);
  assert.equal(action.canGuess({ day: 3, storedDay: 3, firstDay: null }), true);
  assert.equal(action.canGuess({ day: 4, storedDay: 3, firstDay: null }), false);
});
