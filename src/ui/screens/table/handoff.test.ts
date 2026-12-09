import assert from "node:assert/strict";
import test from "node:test";
import { createGame } from "../../../core/model/state.ts";
import { correctionContext, privateContext } from "./handoff.ts";

function fixture() {
  const game = createGame(5);
  game.phase = "night";
  Object.assign(game.players["1"], { roleId: "chef", shownRoleId: "chef" });
  game.night.queue = [{ key: "wake", kind: "role", roleId: "chef", actorId: "1" }];
  return game;
}

test("a shown role stays open through notes and loses its context when its assignment changes or disappears", () => {
  const game = fixture();
  const role = () => privateContext(game, "player", "1");
  const original = role();
  assert.ok(original);
  game.notes = "private notes";
  assert.equal(role(), original);
  game.players["1"].shownRoleId = "imp";
  assert.notEqual(role(), original);
  delete game.players["1"];
  assert.equal(role(), null);
});

test("both night handoffs lose their context when the wake or the game changes", () => {
  for (const kind of ["info", "grimoire"] as const) {
    const game = fixture();
    if (kind === "grimoire") game.night.queue[0].roleId = "spy";
    const current = () => privateContext(game, kind, "wake");
    const original = current();
    assert.ok(original);
    game.notes = "host notes";
    assert.equal(current(), original);
    game.createdAt = "another game";
    assert.notEqual(current(), original);
    game.night.queue[0].done = true;
    assert.equal(current(), null);
  }
});

test("a correction draft follows its original game and deal even when seat IDs repeat", () => {
  const game = fixture();
  const original = correctionContext(game);
  game.notes = "extra detail";
  assert.equal(correctionContext(game), original);
  const replacement = structuredClone(game);
  replacement.createdAt = "another game";
  assert.notEqual(correctionContext(replacement), original);
  game.players["1"].roleId = "washerwoman";
  assert.notEqual(correctionContext(game), original);
});

test("a manual reveal survives notes and only closes on a phase change, a winner or another game", () => {
  const game = fixture();
  const reveal = () => privateContext(game, "reveal", null);
  const original = reveal();
  assert.ok(original);
  game.notes = "private notes";
  assert.equal(reveal(), original);
  game.phase = "day";
  assert.notEqual(reveal(), original);
  const won = fixture();
  won.winner = { team: "good", reason: "test" };
  assert.notEqual(privateContext(won, "reveal", null), original);
  const other = fixture();
  other.createdAt = "another game";
  assert.notEqual(privateContext(other, "reveal", null), original);
});

test("a winner invalidates an open handoff before the host victory panel can appear", () => {
  const game = fixture();
  const original = privateContext(game, "player", "1");
  game.winner = { team: "good", reason: "test" };
  assert.notEqual(privateContext(game, "player", "1"), original);
  assert.equal(privateContext(game, "info", "wake"), null);
});

test("the bluffs card freezes the dealt list and only another list, phase, winner or game replaces it", () => {
  const game = fixture();
  game.bluffs = ["washerwoman", "librarian", "monk"];
  const bluffs = () => privateContext(game, "bluffs", null);
  const original = bluffs();
  assert.ok(original);
  game.notes = "private notes";
  assert.equal(bluffs(), original);
  game.setup.bluffs = ["soldier"];
  assert.equal(bluffs(), original, "the dealt list wins over the setup fallback");
  game.bluffs = ["washerwoman", "librarian", "soldier"];
  assert.notEqual(bluffs(), original, "a redrawn list replaces the card");
  const day = structuredClone(game);
  day.phase = "day";
  assert.notEqual(privateContext(day, "bluffs", null), bluffs());
  const other = structuredClone(game);
  other.createdAt = "another game";
  assert.notEqual(privateContext(other, "bluffs", null), bluffs());
  game.winner = { team: "evil", reason: "test" };
  assert.notEqual(bluffs(), original);
});

test("an older save with no dealt bluffs uses the setup list and still invalidates on a change", () => {
  const game = fixture();
  game.setup.bluffs = ["soldier", "monk", "virgin"];
  const original = privateContext(game, "bluffs", null);
  assert.ok(original);
  game.setup.bluffs = ["soldier", "monk", "butler"];
  assert.notEqual(privateContext(game, "bluffs", null), original);
});

test("the Barber invitation stays open through unrelated saves and closes with its swap (SNV-BARBER-01)", () => {
  const game = fixture();
  Object.assign(game.players["2"]!, { roleId: "barber", shownRoleId: "barber", alive: false });
  Object.assign(game.players["3"]!, { roleId: "fanggu", shownRoleId: "fanggu" });
  game.night.queue.push({
    key: "barber-wake",
    kind: "role",
    roleId: "barber",
    actorId: "2",
    targetMode: "two",
  });
  game.night.queue.shift();
  const opened = privateContext(game, "barberPrompt", "barber-wake");
  assert.ok(opened);
  game.notes = "private notes";
  assert.equal(privateContext(game, "barberPrompt", "barber-wake"), opened);
  assert.equal(privateContext(game, "barberPrompt", "another-wake"), null);
  game.night.queue[0]!.done = true;
  assert.equal(privateContext(game, "barberPrompt", "barber-wake"), null);
});
