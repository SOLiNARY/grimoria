import assert from "node:assert/strict";
import test from "node:test";
import { analyzeNotebook } from "./analysis.ts";
import type { IntelEntry, Notebook } from "./model.ts";
import { rankPoison } from "./poison-ranking.ts";

function entry(
  id: string,
  kind: IntelEntry["kind"],
  actor: number,
  role: string,
  result: string,
  targets: number[],
  round = 4,
  source: IntelEntry["source"] = "reported",
): IntelEntry {
  return { id, kind, actor, role, result, targets, round, source, note: "" };
}
const book = (entries: IntelEntry[], token = "chef"): Notebook => ({
  seats: ["Me", "A", "B", "C", "D", "E", "F", "G"],
  self: 0,
  token,
  entries,
});
const a = entry("read-a", "night", 1, "undertaker", "monk", [3]);
const b = entry("read-b", "night", 2, "ravenkeeper", "butler", [4]);
const c = entry("c", "claim", 3, "chef", "", []);
const d = entry("d", "claim", 4, "virgin", "", []);
const v = entry("v", "day", 4, "virgin", "executed", [5], 2, "observed");
function lead(e: IntelEntry, ...ids: string[]) {
  return [{ round: e.round, actor: e.actor, clueIds: [e.id, ...ids] }];
}

test("The same night's public ability demonstration outranks an unsupported claim and keeps the alternative visible", () => {
  const n = analyzeNotebook(book([a, b, c, d, v])).poisonNights[4]!;
  assert.deepEqual(n.leaders, [2]);
  assert.deepEqual(
    n.candidates.map((s) => [s.actor, s.basis]),
    [
      [2, "witness"],
      [1, "claim"],
    ],
  );
  assert.ok(n.candidates[0]!.evidenceIds.includes(v.id));
  assert.ok(n.candidates[0]!.evidenceIds.includes(b.id));
});

test("Repeated statements and reports of the same wake never break a same-night tie", () => {
  const a2 = { ...a, id: "a2", recordedRound: 8 };
  const d2 = { ...d, id: "d2", recordedRound: 9 };
  const v2 = { ...v, id: "v2", recordedRound: 10 };
  const v3 = { ...v, id: "v3", actor: 3, targets: [6] };
  const n = rankPoison(book([a, b, a2, c, d, d2, v, v2, v3]), {
    [a.id]: lead(a, c.id, v3.id),
    [a2.id]: lead(a2, c.id, v3.id),
    [b.id]: lead(b, d.id, d2.id, v.id, v2.id),
  })[4]!;
  assert.deepEqual(n.leaders, [1, 2]);
  assert.deepEqual(
    n.candidates.map((s) => s.independent),
    [1, 1],
  );
  assert.equal(n.candidates.flatMap((s) => s.evidenceIds).includes("v2"), false);
  assert.equal(n.candidates.flatMap((s) => s.evidenceIds).includes("a2"), false);
});

test("An independently reported reading outranks a bare claim and repeated clues from the same reader count once", () => {
  const other = entry("other", "night", 6, "ravenkeeper", "virgin", [4], 3);
  const repeat = { ...other, id: "repeat", recordedRound: 7 };
  const n = rankPoison(book([a, b, c, other, repeat]), {
    [a.id]: lead(a, c.id),
    [b.id]: lead(b, other.id, repeat.id),
  })[4]!;
  assert.deepEqual(n.leaders, [2]);
  assert.equal(n.candidates[0]!.basis, "read");
  assert.equal(n.candidates[0]!.independent, 1);
  assert.deepEqual(n.candidates[0]!.evidenceIds, [b.id, other.id]);
});

test("Only an eligible private Poisoner choice outranks a witnessed discrepancy and no earlier-night lead carries forward", () => {
  const picked = entry("own", "night", 0, "poisoner", "", [1], 4, "observed");
  const next = { ...a, id: "next", round: 5 };
  const n = rankPoison(book([a, b, picked, next, v, d], "poisoner"), {
    [a.id]: lead(a, picked.id),
    [b.id]: lead(b, v.id),
    [next.id]: lead(next, d.id),
  });
  assert.deepEqual(n[4]!.leaders, [1]);
  assert.equal(n[4]!.candidates[0]!.basis, "choice");
  assert.equal(n[5]!.candidates[0]!.basis, "claim");
  assert.equal(n[6], undefined);
  assert.deepEqual(analyzeNotebook(book([picked, a, b], "poisoner")).poisonNights[4]?.leaders, [1]);
});

test("A witnessed trigger separates two previously tied readings of the player executed the day before", () => {
  const execution = entry("execution", "day", 3, "execution", "died", [], 3, "observed");
  const death = entry("dawn", "day", 2, "dawn", "died", [], 4, "observed");
  const one = entry("ut", "night", 1, "undertaker", "imp", [3]);
  const two = entry("rk", "night", 2, "ravenkeeper", "virgin", [3]);
  const readings = [execution, death, one, two];
  const before = analyzeNotebook(book(readings)).poisonNights[4]!;
  assert.deepEqual(before.leaders, [1, 2]);
  const trigger = entry("virgin", "day", 3, "virgin", "executed", [6], 1, "observed");
  const result = analyzeNotebook(book([...readings, trigger]));
  const after = result.poisonNights[4]!;
  assert.deepEqual(after.leaders, [1]);
  assert.deepEqual(
    after.candidates.map((c) => [c.actor, c.basis]),
    [[1, "witness"]],
  );
  assert.ok(after.candidates[0]!.evidenceIds.includes(trigger.id));
  assert.ok(after.candidates[0]!.evidenceIds.includes(two.id));
  assert.equal(result.poison[two.id], undefined);
  assert.ok(
    result.seats[2]!.clues.every(
      (c) => c.key !== "readDifference" && c.key !== "registrationDifference",
    ),
  );
  assert.ok(
    result.seats[2]!.clues.some(
      (c) => c.key === "observedRoleMatch" && c.ids.includes(trigger.id) && c.ids.includes(two.id),
    ),
  );
});

test("Another report by the affected person cannot increase a candidate's independent support", () => {
  const theirOwn = entry("self-report", "night", 1, "ravenkeeper", "chef", [3]);
  const n = rankPoison(book([a, theirOwn]), { [a.id]: lead(a, theirOwn.id) })[4]!;
  assert.equal(n.candidates[0]!.basis, "claim");
  assert.equal(n.candidates[0]!.independent, 0);
});

test("A separate reader supporting the owner's starting role cannot downgrade an existing token contradiction", () => {
  const wrong = entry("wrong", "night", 1, "ravenkeeper", "monk", [0]);
  const corroborates = entry("supports", "night", 2, "undertaker", "chef", [0]);
  const original = analyzeNotebook(book([wrong])).poisonNights[4]!.candidates[0]!;
  assert.equal(original.basis, "constraint");
  const strengthened = analyzeNotebook(
    book([wrong, corroborates]),
  ).poisonNights[4]!.candidates.find((c) => c.actor === 1)!;
  assert.equal(strengthened.basis, "constraint");
  assert.equal(strengthened.independent, 2);
  assert.ok(strengthened.evidenceIds.includes(corroborates.id));
});

test("An Empath count requiring both the owner's fixed registration and a witnessed Virgin trigger retains both supporting facts", () => {
  const trigger = entry("trigger", "day", 2, "virgin", "executed", [6], 1, "observed");
  const result = entry("count", "night", 1, "empath", "1", [0, 2]);
  const n = analyzeNotebook(book([trigger, result])).poisonNights[4]!;
  assert.deepEqual(n.candidates[0]!.evidenceIds, [result.id, trigger.id]);
  assert.equal(n.candidates[0]!.independent, 1);
  assert.deepEqual(n.candidates[0]!.jointSources, [[0, 2]]);
});

test("A reader reporting their own character is a claim when another player's discrepancy relies on that claimed role", () => {
  const claimed = entry("self", "night", 2, "ravenkeeper", "ravenkeeper", [2], 4);
  const reads = entry("other", "night", 1, "undertaker", "chef", [2], 4);
  const n = analyzeNotebook(book([claimed, reads])).poisonNights[4]!;
  assert.equal(n.candidates.find((c) => c.actor === 1)!.basis, "claim");
});

test("A one-of-two comparison still depends on a claim when only one of its two seats has a known token", () => {
  const roleClaim = entry("claim", "claim", 3, "monk", "", [], 1);
  const oneOfTwo = entry("pair", "night", 1, "washerwoman", "virgin", [0, 3], 1);
  const candidates = analyzeNotebook(book([roleClaim, oneOfTwo])).poisonNights[1]!.candidates;
  assert.equal(candidates[0]!.basis, "claim");
  assert.equal(candidates[0]!.independent, 0);
  assert.ok(candidates[0]!.evidenceIds.includes(roleClaim.id));
});

test("A Chef report that exceeds the setup limit keeps the setup as its explicit source", () => {
  const impossible = entry("chef", "night", 1, "chef", "4", [], 1);
  const candidate = analyzeNotebook(book([impossible], "")).poisonNights[1]!.candidates[0]!;
  assert.equal(candidate.basis, "constraint");
  assert.deepEqual(candidate.evidenceIds, [impossible.id]);
});

test("A private token that contradicts a Fortune Teller or Librarian result keeps its weight in either seat order", () => {
  const bluff = entry("bluff", "claim", 1, "imp", "", [], 1);
  for (const targets of [
    [1, 4],
    [4, 1],
  ]) {
    const fortune = entry("ft", "night", 2, "fortuneteller", "no", targets, 1);
    const town = { ...book([bluff, fortune], "imp"), self: 4 };
    assert.equal(analyzeNotebook(town).poisonNights[1]!.candidates[0]!.basis, "constraint");
  }
  const zero = entry("zero", "night", 2, "librarian", "zero", [], 1);
  for (const self of [0, 4]) {
    const town = { ...book([{ ...bluff, role: "butler" }, zero], "saint"), self };
    assert.equal(analyzeNotebook(town).poisonNights[1]!.candidates[0]!.basis, "constraint");
  }
});

const shot = entry("shot", "day", 1, "slayer", "died", [5], 1, "observed");
const trigger = entry("trigger", "day", 3, "virgin", "executed", [0], 2, "observed");
const empath = entry("empath", "night", 2, "empath", "1", [1, 3]);
const raven = entry("raven", "night", 4, "ravenkeeper", "chef", [3]);
const dawn = entry("dawn", "day", 4, "dawn", "died", [], 4, "observed");
const table = (entries: IntelEntry[]): Notebook => ({
  ...book(entries),
  seats: [...book([]).seats, "H", "I", "J"],
});

test("Both witnessed good neighbours are jointly sufficient to challenge an Empath one and tie a Ravenkeeper's single witnessed contradiction", () => {
  const n = analyzeNotebook(table([shot, trigger, empath, raven, dawn])).poisonNights[4]!;
  assert.deepEqual(n.leaders, [2, 4]);
  assert.deepEqual(
    n.candidates.map((c) => c.independent),
    [1, 1],
  );
  assert.deepEqual(n.candidates[0]!.jointSources, [[1, 3]]);
  assert.deepEqual(
    new Set(n.candidates[0]!.evidenceIds),
    new Set([empath.id, shot.id, trigger.id]),
  );
});

test("Either witnessed good neighbour refutes an Empath two on its own and repeating those notes preserves the originals", () => {
  const two = { ...empath, result: "2" };
  const repeat = (e: IntelEntry) => ({ ...e, id: e.id + "-copy", recordedRound: 6 });
  const n = analyzeNotebook(table([shot, trigger, two, raven, dawn, repeat(shot), repeat(two)]))
    .poisonNights[4]!;
  assert.deepEqual(n.leaders, [2]);
  assert.deepEqual(
    n.candidates.map((c) => c.independent),
    [2, 1],
  );
  assert.deepEqual(n.candidates[0]!.jointSources, []);
  assert.deepEqual(new Set(n.candidates[0]!.evidenceIds), new Set([two.id, shot.id, trigger.id]));
});

test("A separate Undertaker reading of the executed Virgin breaks the tie once even when heard again later", () => {
  const execution = entry("execution", "day", 3, "execution", "died", [], 4, "observed");
  const corroborates = entry("support", "night", 6, "undertaker", "virgin", [3], 5);
  const copy = { ...corroborates, id: "copy", recordedRound: 6 };
  const n = analyzeNotebook(
    table([shot, trigger, empath, raven, dawn, execution, corroborates, copy]),
  ).poisonNights[4]!;
  assert.deepEqual(n.leaders, [4]);
  assert.deepEqual(
    n.candidates.map((c) => c.independent),
    [2, 1],
  );
  assert.deepEqual(
    new Set(n.candidates[0]!.evidenceIds),
    new Set([raven.id, trigger.id, corroborates.id]),
  );
  const disputed = { ...copy, result: "slayer" };
  const contested = analyzeNotebook(
    table([shot, trigger, empath, raven, dawn, execution, corroborates, disputed]),
  ).poisonNights[4]!;
  assert.deepEqual(contested.leaders, [2, 4]);
});

test("Overlapping pairs of known registrations cannot count twice against the same Chef result", () => {
  // At eight seats, one known good player leaves six possible adjacent evil
  // pairs. Any two of these three good seats rule out six on their own.
  const chef = entry("chef-six", "night", 6, "chef", "6", [], 1);
  const n = analyzeNotebook(book([shot, trigger, chef], "monk")).poisonNights[1]!;
  const candidate = n.candidates[0]!;
  // The setup supplies one additional check independent of the seat facts.
  assert.equal(candidate.independent, 2);
  assert.equal(candidate.jointSources.length, 1);
  assert.equal(candidate.jointSources[0]!.length, 2);
  assert.deepEqual(new Set(candidate.evidenceIds), new Set([chef.id, shot.id, trigger.id]));
});

test("A Spy's Day 1 execution supplies one private role constraint however that execution is recorded", () => {
  const trigger = entry("trigger", "day", 3, "virgin", "executed", [0], 1, "observed");
  const executed = entry("execution", "day", 0, "execution", "died", [], 1, "observed");
  const raven = entry("raven", "night", 1, "ravenkeeper", "imp", [0], 3);
  const undertaker = entry("undertaker", "night", 2, "undertaker", "spy", [0], 2);
  for (const records of [[trigger], [executed], [trigger, executed], [executed, trigger]]) {
    const town = { ...book([...records, raven], "spy"), seats: [...book([]).seats, "H", "I"] };
    const ranked = (entries: IntelEntry[]) =>
      analyzeNotebook({ ...town, entries }).poisonNights[3]!.candidates[0]!;
    const alone = ranked(town.entries);
    assert.deepEqual([alone.basis, alone.independent], ["constraint", 1]);
    assert.ok(alone.evidenceIds.includes(raven.id));
    assert.ok(records.some((e) => alone.evidenceIds.includes(e.id)));
    const supported = ranked([...town.entries, undertaker]);
    assert.deepEqual([supported.basis, supported.independent], ["constraint", 2]);
    assert.deepEqual(
      new Set(supported.evidenceIds),
      new Set([...alone.evidenceIds, undertaker.id]),
    );
  }
});

test("Context for the private half of a pair comparison cannot upgrade its unverified second premise", () => {
  const pair = entry("pair", "night", 1, "investigator", "baron", [0, 2], 1);
  const contextual = entry("event", "day", 3, "virgin", "executed", [0], 1, "observed");
  const other = entry("claim", "claim", 2, "chef", "", [], 1);
  const ranks = rankPoison(
    book([pair, contextual, other], "spy"),
    { [pair.id]: lead(pair, contextual.id, other.id) },
    new Map([[pair.id, [{ basis: "claim", sources: [0], ids: [contextual.id] }]]]),
  );
  const candidate = ranks[1]!.candidates[0]!;
  assert.deepEqual([candidate.basis, candidate.independent], ["claim", 0]);
  assert.deepEqual(new Set(candidate.evidenceIds), new Set([pair.id, contextual.id, other.id]));
});
