import assert from "node:assert/strict";
import test from "node:test";
import { validEntry, validatedNotebook, type IntelEntry, type Notebook } from "./model.ts";

const book: Notebook = { seats: ["A", "B", "C", "D", "E"], self: 1, token: "empath", entries: [] };
const clue: IntelEntry = {
  id: "c",
  kind: "night",
  actor: 1,
  role: "empath",
  round: 47,
  targets: [0, 2],
  result: "1",
  note: "",
  source: "observed",
};

test("the notebook accepts an Empath observation on a later night and preserves its source and neighbours", () => {
  const next = { ...book, entries: [clue] };
  assert.deepEqual(validatedNotebook(next), next);
  for (const targets of [[], [0, 3]]) assert.ok(validEntry({ ...clue, targets }, 5));
  for (const targets of [[1, 2], [3, 3], [0], [-1, 8]])
    assert.equal(validEntry({ ...clue, targets }, 5), false);
  for (const round of [0, -2, 3.5, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(validEntry({ ...clue, round }, 5), false);
});

test("a late report preserves the original ability round and the later round it was received", () => {
  const result = { ...clue, round: 1, recordedRound: 6 };
  assert.deepEqual(validatedNotebook({ ...book, entries: [result] })?.entries[0], result);
  for (const recordedRound of [0, 2.5, -3, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(validEntry({ ...result, recordedRound }, 5), false);
  assert.equal(validEntry({ ...result, round: 9, recordedRound: 6 }, 5), false);
  assert.ok(validEntry(clue, 5));
});

test("only the notebook owner can record firsthand night information and the Drunk token cannot be drawn", () => {
  assert.equal(validatedNotebook({ ...book, entries: [{ ...clue, actor: 2 }] }), null);
  assert.ok(
    validatedNotebook({
      ...book,
      entries: [{ ...clue, actor: 2, source: "reported", targets: [0, 3] }],
    }),
  );
  assert.equal(validatedNotebook({ ...book, token: "drunk" }), null);
  assert.equal(validatedNotebook({ ...book, token: "monk", entries: [clue] }), null);
  assert.ok(
    validatedNotebook({
      ...book,
      token: "poisoner",
      entries: [{ ...clue, role: "imp", targets: [3], result: "" }],
    }),
  );
});

test("ability entries reject impossible phases and retain valid public outcomes with their participants", () => {
  const first = { ...clue, role: "chef", targets: [], result: "1", round: 1 };
  assert.ok(validEntry(first, 5));
  assert.equal(validEntry({ ...first, round: 3 }, 5), false);
  assert.equal(validEntry({ ...first, role: "monk", targets: [2], result: "" }, 5), false);
  assert.ok(validEntry({ ...first, role: "librarian", result: "zero" }, 5));
  assert.equal(
    validEntry({ ...first, role: "librarian", targets: [0, 2], result: "imp" }, 5),
    false,
  );
  assert.ok(validEntry({ ...first, role: "librarian", targets: [0, 2], result: "drunk" }, 5));
  const day = { ...clue, kind: "day", role: "virgin", targets: [2], result: "executed" };
  assert.ok(validEntry(day, 5));
  assert.ok(validEntry({ ...day, role: "slayer", result: "died" }, 5));
  assert.equal(validEntry({ ...day, role: "slayer" }, 5), false);
  assert.equal(validEntry({ ...day, targets: [] }, 5), false);
  assert.ok(validEntry({ ...day, role: "mayor", targets: [], result: "goodWin" }, 5));
  assert.ok(validEntry({ ...day, round: 1, role: "execution", targets: [], result: "goodWin" }, 5));
});

test("the notebook rejects damaged seats and duplicate entry identities at its local storage boundary", () => {
  for (const bad of [
    null,
    [],
    { ...book, self: 5 },
    { ...book, seats: ["A"] },
    { ...book, seats: ["A", "B", "C", "D", " "] },
    { ...book, entries: [clue, clue] },
    { ...book, token: "toString" },
  ])
    assert.equal(validatedNotebook(bad), null);
  assert.ok(validatedNotebook({ ...book, token: "" }));
});
