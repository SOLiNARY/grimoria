import assert from "node:assert/strict";
import test from "node:test";
import {
  correctNotebookSetup,
  validEntry,
  validatedNotebook,
  type IntelEntry,
  type Notebook,
} from "./model.ts";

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

test("a corrected token preserves the exact record and demotes only incompatible firsthand night entries", () => {
  const first = {
    ...clue,
    id: "first",
    role: "poisoner",
    targets: [0],
    result: "",
    recordedRound: 50,
    note: "Original note.",
  };
  const inherited = { ...first, id: "later", role: "imp" };
  const hearsay: IntelEntry = {
    ...clue,
    id: "heard",
    actor: 2,
    targets: [1, 3],
    source: "reported",
  };
  const publiclySeen: IntelEntry = {
    ...clue,
    id: "public",
    kind: "day",
    actor: 3,
    role: "slayer",
    targets: [0],
    result: "nothing",
  };
  const original = {
    ...book,
    token: "poisoner",
    entries: [first, inherited, hearsay, publiclySeen],
  };
  const corrected = correctNotebookSetup(original, original.seats, original.self, "spy");
  assert.deepEqual(corrected.reclassified, [first]);
  assert.deepEqual(corrected.notebook.entries, [
    { ...first, source: "reported" },
    inherited,
    hearsay,
    publiclySeen,
  ]);
  assert.equal(original.entries[0]!.source, "observed");
  assert.ok(validatedNotebook(corrected.notebook));
  const otherSeat = correctNotebookSetup(original, original.seats, 2, "empath");
  assert.deepEqual(otherSeat.reclassified, [first, inherited]);
  assert.equal(otherSeat.notebook.entries[2]!.source, "reported");
  assert.ok(validatedNotebook(otherSeat.notebook));
  assert.deepEqual(
    correctNotebookSetup(original, ["Z", "B", "C", "D", "E"], original.self, original.token)
      .reclassified,
    [],
  );
});

test("base Trouble Brewing rejects new first-night Ravenkeeper readings but allows them on later nights", () => {
  const raven = {
    ...clue,
    actor: 2,
    role: "ravenkeeper",
    targets: [3],
    result: "chef",
    source: "reported",
    round: 1,
  };
  assert.equal(validEntry(raven, 5), false);
  assert.equal(validatedNotebook({ ...book, entries: [raven] }), null);
  assert.ok(validEntry({ ...raven, round: 2 }, 5));
});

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
