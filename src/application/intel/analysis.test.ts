import assert from "node:assert/strict";
import test from "node:test";
import { analyzeNotebook } from "./analysis.ts";
import type { IntelEntry, Notebook } from "./model.ts";

test("An Undertaker report naming the wrong execution victim cannot corroborate another read in either entry order", () => {
  const claimant = entry("claim", "claim", 3, "soldier");
  const death = entry("death", "day", 4, "execution", "died", [], 3, "observed");
  const challenged = entry("challenged", "night", 1, "ravenkeeper", "monk", [3], 4);
  const invalid = entry("wrong-victim", "night", 2, "undertaker", "soldier", [3], 4);
  for (const nights of [
    [challenged, invalid],
    [invalid, challenged],
  ]) {
    const a = analyzeNotebook(book([claimant, death, ...nights], "chef"));
    assert.deepEqual(a.poison.challenged?.[0]?.clueIds, [challenged.id, claimant.id]);
    assert.equal(a.poison[invalid.id], undefined);
    assert.ok(
      a.seats[2]!.clues.some((c) => c.key === "executionMismatch" && c.ids.includes(death.id)),
    );
    assert.ok(!a.poisonNights[4]?.candidates.some((c) => c.evidenceIds.includes(invalid.id)));
  }
});

test("Repeating a corroborating reading and role claim preserves the originals while a retraction starts a new claim", () => {
  const claim = entry("on-day-1", "claim", 3, "soldier");
  const corroboration = entry("on-night-4", "night", 2, "ravenkeeper", "soldier", [3], 4);
  const challenged = entry("different", "night", 1, "undertaker", "imp", [3], 5);
  const copyClaim = { ...claim, id: "claim-copy", recordedRound: 6 };
  const copyRead = { ...corroboration, id: "read-copy", recordedRound: 6 };
  const expected = [challenged.id, claim.id, corroboration.id];
  for (const entries of [
    [claim, corroboration, challenged, copyClaim, copyRead],
    [copyRead, copyClaim, challenged, corroboration, claim],
  ]) {
    const a = analyzeNotebook(book(entries, "chef"));
    assert.deepEqual(a.poison.different?.[0]?.clueIds, expected);
    assert.deepEqual(new Set(a.poisonNights[5]!.candidates[0]!.evidenceIds), new Set(expected));
  }
  const retract = entry("retract", "claim", 3, "slayer", "", [], 2);
  const again = entry("again", "claim", 3, "soldier", "", [], 3);
  const a = analyzeNotebook(book([claim, retract, again, challenged, copyClaim], "chef"));
  assert.deepEqual(a.poison.different?.[0]?.clueIds, [challenged.id, again.id]);
});

test("The Drunk is compatible with a claimed Townsfolk token but incompatible with a witnessed successful Townsfolk ability", () => {
  for (const [role, result] of [
    ["virgin", "executed"],
    ["slayer", "died"],
  ] as const) {
    const read = entry("read", "night", 1, "ravenkeeper", "drunk", [2], 4);
    const act = entry("act", "day", 2, role, result, [3], 2, "observed");
    const claim = entry("claim", "claim", 2, role);
    const soft = analyzeNotebook(book([claim, read], "chef"));
    assert.equal(soft.poison.read, undefined);
    const hard = analyzeNotebook(book([act, read], "chef"));
    assert.deepEqual(hard.poison.read?.[0]?.clueIds, [read.id, act.id]);
    assert.equal(hard.seats[1]!.status, "conflict");
    assert.equal(hard.seats[2]!.status, "good");
  }
});

test("Only the latest effective claim of each player is compared with still-current claims from other rounds", () => {
  const first = entry("first", "claim", 1, "chef");
  const second = entry("second", "claim", 2, "chef", "", [], 2);
  const later = entry("changed", "claim", 1, "monk", "", [], 3);
  const historical = { ...entry("past", "night", 1, "chef", "0"), recordedRound: 4 };
  const check = (entries: IntelEntry[]) => analyzeNotebook(book(entries, "soldier"));
  const conflict = check([second, first]);
  for (const seat of [1, 2]) {
    assert.equal(conflict.seats[seat]!.status, "conflict");
    assert.deepEqual(
      new Set(conflict.seats[seat]!.clues.find((c) => c.key === "doubleClaim")!.ids),
      new Set(["first", "second"]),
    );
  }
  for (const entries of [
    [first, second, later, historical],
    [first, { ...second, round: 1 }, later],
    [first, second, { ...entry("action", "night", 1, "monk", "", [4], 3) }],
  ]) {
    const updated = check(entries);
    assert.equal(updated.seats[1]!.claimedRole, "monk");
    assert.ok(updated.seats.every((seat) => seat.clues.every((c) => c.key !== "doubleClaim")));
    assert.equal(updated.seats[2]!.status, "open");
  }
  const token = analyzeNotebook(book([second], "chef"));
  assert.equal(token.seats[0]!.status, "good");
  assert.equal(token.seats[2]!.status, "conflict");
  assert.deepEqual(token.seats[2]!.clues.find((c) => c.key === "tokenClaim")?.ids, ["second"]);
});

test("A true Empath or Chef number can disagree with ordinary good-role bluffs without creating any poisoned or suspicious seat", () => {
  const empath = analyzeNotebook(
    book(
      [
        entry("left", "claim", 2, "saint"),
        entry("right", "claim", 5, "monk"),
        entry("read", "night", 1, "empath", "1", [2, 5], 7),
      ],
      "soldier",
    ),
  );
  const claims = ["chef", "virgin", "saint", "monk", "mayor", "washerwoman"].map((r, i) =>
    entry("c" + i, "claim", i + 1, r),
  );
  const chef = analyzeNotebook(
    book([...claims, entry("read", "night", 1, "chef", "1")], "soldier"),
  );
  for (const [analysis, key] of [
    [empath, "empathClaimDifference"],
    [chef, "chefClaimDifference"],
  ] as const) {
    assert.equal(analysis.poison.read, undefined);
    assert.ok(analysis.seats.every((s) => s.status !== "conflict"));
    assert.ok(
      analysis.seats[1]!.clues.some(
        (c) => c.key === key && c.ids.includes("read") && c.ids.length > 1,
      ),
    );
  }
});

test("Hard numeric discrepancies cite the observed registration evidence and keep ordinary claimants unresolved", () => {
  const act = entry("trigger", "day", 2, "virgin", "executed", [4], 3, "observed");
  const left = entry("claim", "claim", 5, "monk");
  const read = entry("read", "night", 1, "empath", "2", [2, 5], 7);
  const a = analyzeNotebook(book([act, left, read], "soldier"));
  assert.deepEqual(a.poison.read?.[0]?.clueIds, ["read", "trigger"]);
  assert.equal(a.seats[5]!.status, "open");
  assert.equal(a.seats[2]!.status, "good");
  const flex = analyzeNotebook(book([{ ...read, targets: [0, 5] }], "recluse", 8));
  assert.equal(flex.poison.read, undefined);
});

test("An observed Saint execution supplies the public victim to the Undertaker and excludes a Mayor no-execution comparison that day", () => {
  const saint = entry("saint", "day", 3, "saint", "continued", [], 5, "observed");
  const mayor = entry("mayor", "day", 1, "mayor", "continued", [], 5, "observed");
  const read = entry("ut", "night", 2, "undertaker", "soldier", [4], 6);
  const a = analyzeNotebook(
    book(
      [entry("mc", "claim", 1, "mayor"), entry("sc", "claim", 3, "saint"), mayor, saint, read],
      "chef",
    ),
  );
  assert.equal(a.poison.mayor, undefined);
  assert.equal(a.seats[1]!.status, "open");
  assert.deepEqual(a.seats[2]!.clues.find((c) => c.key === "executionMismatch")?.ids, [
    "ut",
    "saint",
  ]);
  assert.ok(a.poison.saint);
  const uncertain = analyzeNotebook(
    book([entry("mc", "claim", 1, "mayor"), mayor, { ...saint, source: "reported" }, read], "chef"),
  );
  assert.ok(uncertain.poison.mayor);
  assert.ok(!uncertain.seats[2]!.clues.some((c) => c.key === "executionMismatch"));
});

test("Two distinct players claiming the same role through a declaration or a night report have linked discrepancies without poisoning", () => {
  const result = entry("woke", "night", 2, "fortuneteller", "yes", [3, 4], 7);
  for (const first of [
    entry("first", "claim", 1, "fortuneteller", "", [], 7),
    { ...result, id: "first", actor: 1 },
  ]) {
    const a = analyzeNotebook(book([first, result]));
    assert.deepEqual([a.seats[1]!.status, a.seats[2]!.status], ["conflict", "conflict"]);
    assert.ok(
      a.seats[2]!.clues.some(
        (c) => c.key === "doubleClaim" && c.ids.includes("first") && c.ids.includes("woke"),
      ),
    );
    assert.deepEqual(Object.keys(a.poison), []);
  }
  const one = analyzeNotebook(book([result, { ...result, id: "repeat" }]));
  assert.equal(one.seats[2]!.status, "open");
});

test("A continued game under the claimed Saint or Mayor's day condition links the claim to that round's possible poison", () => {
  for (const role of ["saint", "mayor"]) {
    const claim = entry("claim", "claim", 2, role, "", [], 3);
    const outcome = entry("event", "day", 2, role, "continued", [], 7, "observed");
    const a = analyzeNotebook(book([claim, outcome]));
    assert.equal(a.seats[2]!.status, "conflict");
    assert.deepEqual(a.poison.event, [{ actor: 2, round: 7, clueIds: ["event", "claim"] }]);
    for (const entries of [
      [outcome],
      [claim, { ...outcome, source: "reported" as const }],
      [claim, { ...outcome, result: role === "saint" ? "evilWin" : "goodWin" }],
      [claim, entry("death", "day", 2, "dawn", "died", [], 6, "observed"), outcome],
    ]) {
      const uncertain = analyzeNotebook(book(entries));
      assert.equal(uncertain.poison.event, undefined);
      assert.equal(uncertain.seats[2]!.status, "open");
    }
    const own = analyzeNotebook(book([{ ...outcome, actor: 0 }], role, 8));
    assert.equal(own.seats[0]!.status, "good");
    assert.equal(own.poison.event?.[0]?.round, 7);
  }
});

test("A proven public ability can disagree with the demonstrator's own claim while keeping the demonstrator good", () => {
  for (const [role, value] of [
    ["virgin", "executed"],
    ["slayer", "died"],
  ]) {
    const a = analyzeNotebook(
      book([
        entry("claim", "claim", 1, "chef"),
        entry("act", "day", 1, role!, value, [2], 3, "observed"),
      ]),
    );
    assert.equal(a.seats[1]!.status, "good");
    assert.ok(
      a.seats[1]!.clues.some(
        (c) => c.key === "actorRoleMismatch" && c.ids.includes("claim") && c.ids.includes("act"),
      ),
    );
    assert.equal(a.poison.act, undefined);
  }
});

test("A privately recorded Poisoner target is linked to a matching result only during the chosen night and following day", () => {
  const selection = entry("choice", "night", 0, "poisoner", "", [2], 6, "observed");
  const before = entry("before", "night", 2, "empath", "0", [3, 4], 5);
  const correct = entry("correct", "night", 2, "empath", "0", [3, 4], 6);
  const action = entry("day", "day", 2, "slayer", "nothing", [4], 6, "observed");
  const after = entry("after", "night", 2, "empath", "0", [3, 4], 7);
  const rest = [before, correct, action, after];
  const a = analyzeNotebook(book([selection, ...rest], "poisoner"));
  assert.deepEqual(a.poison.correct?.[0]?.clueIds, ["correct", "choice"]);
  assert.deepEqual(a.poison.day?.[0]?.clueIds, ["day", "choice"]);
  assert.equal(a.poison.before, undefined);
  assert.equal(a.poison.after, undefined);
  const inconsistent = analyzeNotebook(
    book([selection, { ...selection, id: "changed", targets: [1] }, ...rest], "poisoner"),
  );
  assert.equal(inconsistent.poison.correct, undefined);
});

function entry(
  id: string,
  kind: IntelEntry["kind"],
  actor: number,
  role: string,
  result = "",
  targets: number[] = [],
  round = 1,
  source: IntelEntry["source"] = "reported",
): IntelEntry {
  return { id, kind, actor, role, result, targets, round, source, note: "" };
}
function book(entries: IntelEntry[], token = "empath", count = 7): Notebook {
  return { seats: Array.from({ length: count }, (_, i) => String(i)), self: 0, token, entries };
}

test("A role read on Night 12 conflicts with the target's claim and links both original entries to both seats", () => {
  const report = entry("read", "night", 1, "undertaker", "mayor", [2], 12);
  const claim = entry("claim", "claim", 2, "soldier", "", [], 11);
  const analysis = analyzeNotebook(book([claim, report]));
  for (const seat of [1, 2]) {
    assert.equal(analysis.seats[seat]!.status, "conflict");
    assert.ok(
      analysis.seats[seat]!.clues.some(
        (c) => c.ids.includes(report.id) && c.ids.includes(claim.id),
      ),
    );
  }
  assert.deepEqual(analysis.poison.read, [{ actor: 1, round: 12, clueIds: ["read", "claim"] }]);
  assert.equal(analysis.poison.claim, undefined);
});

test("An open half of a Washerwoman pair cannot conflict and a matching claim cannot establish good alignment", () => {
  const n = entry("pair", "night", 1, "washerwoman", "monk", [2, 3]);
  const c = entry("first", "claim", 2, "mayor");
  const a = analyzeNotebook(book([n, c]));
  assert.equal(a.seats[1]!.status, "open");
  const closed = analyzeNotebook(book([n, c, entry("second", "claim", 3, "soldier")]));
  assert.deepEqual(
    closed.seats.slice(1, 4).map((s) => s.status),
    ["conflict", "conflict", "conflict"],
  );
  const matches = analyzeNotebook(book([n, c, entry("second", "claim", 3, "monk")]));
  assert.equal(matches.seats[3]!.status, "open");
});

test("A claimed Recluse or Spy can register differently and a Townsfolk token can belong to the Drunk", () => {
  for (const [role, shown] of [
    ["recluse", "imp"],
    ["spy", "virgin"],
    ["soldier", "drunk"],
  ]) {
    const analysis = analyzeNotebook(
      book([entry("a", "claim", 2, role!), entry("b", "night", 1, "ravenkeeper", shown, [2], 4)]),
    );
    assert.equal(analysis.seats[2]!.status, "open");
    assert.equal(analysis.poison.b, undefined);
  }
});

test("Changed accounts and role guesses are never evidence of poisoning", () => {
  const analysis = analyzeNotebook(
    book([
      entry("a", "night", 2, "chef", "1"),
      entry("b", "night", 2, "chef", "0"),
      entry("c", "guess", 3, "imp"),
    ]),
  );
  assert.equal(analysis.seats[2]!.status, "conflict");
  assert.deepEqual(Object.keys(analysis.poison), []);
  assert.equal(analysis.seats[3]!.status, "open");
});

test("One privately known non-Poisoner Minion excludes poison only when the setup has one Minion", () => {
  const entries = [
    entry("a", "claim", 2, "chef"),
    entry("b", "night", 1, "ravenkeeper", "monk", [2], 4),
  ];
  assert.equal(analyzeNotebook(book(entries, "baron")).poison.b, undefined);
  assert.ok(analyzeNotebook(book(entries, "baron", 10)).poison.b);
  assert.ok(analyzeNotebook(book([...entries, entry("c", "claim", 3, "baron")])).poison.b);
});

test("Only directly witnessed successful Virgin and Slayer actions confirm the ability holder and neither establishes the target's alignment", () => {
  for (const [role, result] of [
    ["virgin", "executed"],
    ["slayer", "died"],
  ]) {
    for (const source of ["observed", "reported"] as const) {
      const analysis = analyzeNotebook(
        book([entry("act", "day", 1, role!, result, [2], 8, source)]),
      );
      assert.equal(analysis.seats[1]!.status, source === "observed" ? "good" : "open");
      assert.equal(analysis.seats[2]!.status, "open");
    }
    const miss = analyzeNotebook(
      book([entry("miss", "day", 1, role!, "nothing", [2], 8, "observed")]),
    );
    assert.equal(miss.seats[1]!.status, "open");
    assert.equal(miss.seats[2]!.status, "open");
  }
});

test("An Empath result uses the recorded living neighbours of its own night", () => {
  const analysis = analyzeNotebook(
    book(
      [
        entry("l", "day", 2, "virgin", "executed", [4], 3, "observed"),
        entry("r", "claim", 5, "monk"),
        entry("n", "night", 1, "empath", "2", [2, 5], 7),
      ],
      "soldier",
    ),
  );
  assert.equal(analysis.seats[1]!.status, "conflict");
  assert.equal(analysis.seats[4]!.status, "open");
  assert.deepEqual(analysis.poison.n?.[0]?.clueIds, ["n", "l"]);
});

test("A Fortune Teller yes can come from a good red herring and never proves evil", () => {
  const analysis = analyzeNotebook(
    book(
      [
        entry("a", "claim", 1, "chef"),
        entry("b", "claim", 2, "monk"),
        entry("n", "night", 0, "fortuneteller", "yes", [1, 2], 14, "observed"),
      ],
      "fortuneteller",
    ),
  );
  assert.equal(analysis.seats[1]!.status, "open");
  assert.equal(analysis.seats[2]!.status, "open");
  assert.equal(analysis.poison.n, undefined);
});

test("A failed first nomination by someone shown a Townsfolk token leaves the claimed Virgin open and links the Drunk explanation at claim strength", () => {
  const claim = entry("claimed-virgin", "claim", 2, "virgin");
  const miss = entry("miss", "day", 2, "virgin", "nothing", [0], 3, "observed");
  const analysis = analyzeNotebook(book([claim, miss], "chef", 9));
  const virgin = analysis.seats[2]!;
  assert.equal(virgin.status, "open");
  assert.equal(analysis.seats[0]!.status, "good");
  assert.deepEqual(virgin.clues.find((c) => c.key === "virginNominatorDrunk")?.ids, [
    miss.id,
    claim.id,
  ]);
  const candidate = analysis.poisonNights[3]!.candidates[0]!;
  assert.equal(candidate.actor, 2);
  assert.equal(candidate.basis, "claim");
  assert.equal(candidate.independent, 0);
  assert.deepEqual(candidate.evidenceIds, [miss.id, claim.id]);
});

test("A witnessed first nomination that executes and a failed Slayer shot on another day remain distinct", () => {
  const analysis = analyzeNotebook(
    book([
      entry("v", "day", 1, "virgin", "executed", [4], 2, "observed"),
      entry("s", "day", 2, "slayer", "nothing", [1], 3, "observed"),
    ]),
  );
  assert.equal(analysis.seats[1]!.status, "good");
  assert.equal(analysis.seats[2]!.status, "open");
  assert.equal(analysis.poison.s, undefined);
});

test("Corroboration is counted by independent sources and stays beside the affected night's report", () => {
  const r = entry("read", "night", 1, "ravenkeeper", "soldier", [2], 8);
  const observedVirgin = entry("v", "day", 2, "virgin", "executed", [4], 4, "observed");
  const claim = entry("c", "claim", 2, "virgin", "", [], 2);
  const previous = entry("p", "night", 3, "ravenkeeper", "virgin", [2], 3);
  const repeat = entry("repeat", "night", 3, "ravenkeeper", "virgin", [2], 3);
  const a = analyzeNotebook(book([claim, observedVirgin, r, previous, repeat]));
  assert.equal(a.seats[2]!.status, "good");
  assert.equal(a.poisonNights[8]?.candidates.find((c) => c.actor === r.actor)?.independent, 2);
  assert.equal(a.poison.repeat, undefined);
  assert.equal(a.poison.p, undefined);
  assert.ok(a.poison.read?.[0]?.clueIds.includes("v"));
});

test("The remaining two seats in a five-player town are evil when all three good seats have direct evidence", () => {
  const v = entry("v", "day", 1, "virgin", "executed", [0], 2, "observed");
  const s = entry("s", "day", 2, "slayer", "died", [3], 1, "observed");
  const a = analyzeNotebook(book([v, s], "chef", 5));
  assert.deepEqual(
    a.seats.map((x) => x.status),
    ["good", "good", "good", "evil", "evil"],
  );
  assert.deepEqual(a.seats[3]!.clues.find((c) => c.key === "remainingEvil")?.ids, ["v", "s"]);
});

test("A contradictory public death, an impossible role or an unavailable successor suspends certainty in a five-seat notebook", () => {
  const v = entry("v", "day", 1, "virgin", "executed", [0], 2, "observed");
  const s = entry("s", "day", 2, "slayer", "died", [3], 1, "observed");
  const cases: [string, IntelEntry[]][] = [
    [
      "chef",
      [
        { ...v, round: 1, targets: [2] },
        { ...s, round: 2 },
      ],
    ],
    ["chef", [v, { ...s, targets: [0] }]],
    ["butler", [v, s]],
    ["chef", [{ ...v, targets: [4] }, s]],
    ["chef", [v, s, entry("dawn", "day", 0, "dawn", "died", [], 2, "observed")]],
    ["chef", [v, s, entry("dawn", "day", 3, "dawn", "died", [], 1, "observed")]],
  ];
  for (const [token, entries] of cases) {
    const a = analyzeNotebook(book(entries, token, 5));
    assert.ok(a.seats.every((seat) => seat.status !== "evil"));
    assert.ok(a.seats.some((seat) => seat.clues.some((c) => c.key === "inconsistentObservation")));
  }
});

test("A first-day good win cannot prove evil through an impossible execution death", () => {
  const end = entry("end", "day", 2, "execution", "goodWin", [], 1, "observed");
  for (const incompatible of [
    entry("dawn", "day", 2, "dawn", "died", [], 1, "observed"),
    entry("shot", "day", 1, "slayer", "died", [2], 1, "observed"),
    entry("v", "day", 1, "virgin", "executed", [2], 1, "observed"),
    entry("stayed", "day", 2, "execution", "survived", [], 1, "observed"),
  ]) {
    const a = analyzeNotebook(book([end, incompatible]));
    assert.equal(a.seats[2]!.status, "conflict");
    assert.ok(
      a.seats[2]!.clues.some(
        (c) =>
          c.key === "inconsistentObservation" &&
          c.ids.includes(end.id) &&
          c.ids.includes(incompatible.id),
      ),
    );
  }
});

test("Only a witnessed immediate good win by execution on day one proves an evil player by the first-day rule", () => {
  for (const round of [1, 9])
    for (const source of ["observed", "reported"] as const) {
      const a = analyzeNotebook(
        book([entry("end", "day", 2, "execution", "goodWin", [], round, source)]),
      );
      assert.equal(a.seats[2]!.status, round === 1 && source === "observed" ? "evil" : "open");
    }
});

test("An observed later round contradicts a supposed first-day game ending and suspends its proof", () => {
  const a = analyzeNotebook(
    book([
      entry("end", "day", 2, "execution", "goodWin", [], 1, "observed"),
      entry("later", "night", 0, "empath", "1", [1, 3], 5, "observed"),
    ]),
  );
  assert.equal(a.seats[2]!.status, "conflict");
  assert.ok(
    a.seats[2]!.clues.some(
      (c) =>
        c.key === "inconsistentObservation" && c.ids.includes("end") && c.ids.includes("later"),
    ),
  );
});

test("A known Poisoner's earlier death excludes poisoning on subsequent rounds", () => {
  const entries = [
    entry("claim", "claim", 2, "mayor"),
    entry("dead", "day", 0, "dawn", "died", [], 2, "observed"),
    entry("read", "night", 3, "ravenkeeper", "soldier", [2], 6),
  ];
  assert.equal(analyzeNotebook(book(entries, "poisoner")).poison.read, undefined);
});

test("Independent incompatible reads on the same night identify two alternative receivers without accusing an unclaimed target", () => {
  const entries = [
    entry("a", "night", 1, "undertaker", "imp", [4], 8),
    entry("b", "night", 2, "ravenkeeper", "monk", [4], 8),
  ];
  const a = analyzeNotebook(book(entries));
  assert.deepEqual(
    [a.seats[1]!.status, a.seats[2]!.status, a.seats[4]!.status],
    ["conflict", "conflict", "open"],
  );
  assert.equal(a.poison.a?.[0]?.actor, 1);
  assert.equal(a.poison.b?.[0]?.actor, 2);
  assert.equal(a.poisonNights[8]?.candidates.find((c) => c.actor === 1)?.independent, 1);
  assert.ok(a.seats[4]!.clues.some((c) => c.ids.includes("a") && c.ids.includes("b")));
});

test("A player's own attributed night ability supplies a claim for another reader and never supports itself", () => {
  const entries = [
    entry("claim", "night", 2, "empath", "1", [3, 4], 9),
    entry("read", "night", 1, "ravenkeeper", "mayor", [2], 9),
  ];
  const a = analyzeNotebook(book(entries));
  assert.deepEqual(a.poison.read?.[0]?.clueIds, ["read", "claim"]);
  assert.equal(a.poison.claim, undefined);
});

test("A newly disclosed night report changes current role claims and double claims in its disclosure round while the reading still refers to its ability night", () => {
  const chef = entry("chef", "claim", 1, "chef", "", [], 2);
  const otherChef = entry("other-chef", "claim", 2, "chef");
  const otherWasherwoman = entry("other-washerwoman", "claim", 3, "washerwoman");
  const heard = {
    ...entry("late-result", "night", 1, "washerwoman", "slayer", [4, 5]),
    recordedRound: 5,
  };
  const reading = entry("night-three", "night", 6, "ravenkeeper", "washerwoman", [1], 3);
  const entries = [chef, otherChef, otherWasherwoman, heard, reading];
  for (const records of [entries, entries.toReversed()]) {
    const through = (round: number) =>
      analyzeNotebook(
        book(
          records.filter((e) => (e.recordedRound ?? e.round) <= round),
          "soldier",
        ),
      );
    const links = (round: number) =>
      through(round).seats[1]!.clues.find((c) => c.key === "doubleClaim")!.ids;
    assert.equal(through(4).seats[1]!.claimedRole, "chef");
    assert.deepEqual(new Set(links(4)), new Set([chef.id, otherChef.id]));
    const later = through(5);
    assert.equal(later.seats[1]!.claimedRole, "washerwoman");
    assert.deepEqual(new Set(links(5)), new Set([heard.id, otherWasherwoman.id]));
    assert.ok(
      later.seats[6]!.clues.some(
        (c) => c.key === "roleMismatch" && c.ids.includes(chef.id) && c.ids.includes(reading.id),
      ),
    );
  }
});

test("Retelling an already disclosed wake preserves a later retraction while an explicit new declaration can reassert the role", () => {
  const first = {
    ...entry("first", "night", 1, "washerwoman", "slayer", [3, 4]),
    recordedRound: 3,
  };
  const retract = entry("retraction", "claim", 1, "monk", "", [], 4);
  const repeat = {
    ...first,
    id: "repeat",
    targets: [4, 3],
    note: "Retold later",
    recordedRound: 7,
  };
  const other = entry("other", "claim", 2, "washerwoman", "", [], 2);
  const reclaim = entry("reasserted", "claim", 1, "washerwoman", "", [], 8);
  const records = [repeat, retract, other, first];
  const before = analyzeNotebook(book(records, "soldier"));
  assert.equal(before.seats[1]!.claimedRole, "monk");
  assert.ok(before.seats[2]!.clues.every((c) => c.key !== "doubleClaim"));
  const after = analyzeNotebook(book([reclaim, ...records], "soldier"));
  assert.equal(after.seats[1]!.claimedRole, "washerwoman");
  assert.deepEqual(
    new Set(after.seats[2]!.clues.find((c) => c.key === "doubleClaim")!.ids),
    new Set([other.id, reclaim.id]),
  );
});

test("A witnessed Slayer shot establishes a Townsfolk nominator while the failed Virgin nomination still depends on the nominee's claim", () => {
  const nominee = entry("claim", "claim", 2, "virgin");
  for (const nominator of [0, 1]) {
    const shot = entry("shot", "day", nominator, "slayer", "died", [5], 1, "observed");
    const miss = entry("miss", "day", 2, "virgin", "nothing", [nominator], 3, "observed");
    const token = nominator === 0 ? "slayer" : "chef";
    for (const records of [
      [nominee, miss, shot],
      [shot, nominee, miss],
    ]) {
      const a = analyzeNotebook(book(records, token, 9));
      const evidence = new Set([miss.id, shot.id, nominee.id]);
      const clue = a.seats[2]!.clues.find((c) => c.key === "virginTownsfolkNominator");
      assert.deepEqual(new Set(clue?.ids), evidence);
      assert.ok(!a.seats[2]!.clues.some((c) => c.key === "virginNominatorDrunk"));
      const lead = a.poisonNights[3]!.candidates[0]!;
      assert.deepEqual([lead.actor, lead.basis, lead.independent], [2, "claim", 0]);
      assert.deepEqual(new Set(lead.evidenceIds), evidence);
    }
  }
});

test("A confirmed Virgin who nominates another player links the prior trigger and excludes poison as an explanation for the second seat's failed Virgin ability", () => {
  const claimant = entry("claim", "claim", 2, "virgin");
  const virgin = entry("trigger", "day", 1, "virgin", "executed", [6], 1, "observed");
  const miss = entry("miss", "day", 2, "virgin", "nothing", [1], 3, "observed");
  const a = analyzeNotebook(book([miss, claimant, virgin], "chef", 9));
  const clue = a.seats[2]!.clues.find((c) => c.key === "virginElsewhere");
  assert.deepEqual(new Set(clue?.ids), new Set([miss.id, claimant.id, virgin.id]));
  assert.equal(a.poison[miss.id], undefined);
  assert.equal(a.seats[2]!.status, "conflict");
  assert.equal(a.seats[1]!.status, "good");

  const ordinaryNomination = { ...miss, targets: [4] };
  const retraction = entry("retracted", "claim", 2, "monk", "", [], 4);
  const reassertion = entry("reasserted", "claim", 2, "virgin", "", [], 5);
  for (const [claims, status] of [
    [[], "open"],
    [[claimant, retraction], "open"],
    [[claimant, retraction, reassertion], "conflict"],
  ] as const) {
    const result = analyzeNotebook(book([ordinaryNomination, virgin, ...claims], "chef", 9));
    assert.equal(result.seats[2]!.status, status);
    assert.equal(result.seats[1]!.status, "good");
    assert.equal(result.seats[4]!.status, "open");
    if (status === "conflict")
      assert.ok(
        result.seats[2]!.clues.some(
          (c) => c.key === "virginElsewhere" && c.ids.includes(reassertion.id),
        ),
      );
  }
});

test("An already dead Virgin nominee explains the miss with the dated death regardless of the nominator's token", () => {
  const claimant = entry("claim", "claim", 2, "virgin");
  const miss = entry("miss", "day", 2, "virgin", "nothing", [0], 3, "observed");
  for (const token of ["chef", "saint"]) {
    for (const death of [
      entry("death", "day", 2, "execution", "died", [], 2, "observed"),
      entry("death", "day", 2, "dawn", "died", [], 3, "observed"),
    ]) {
      const a = analyzeNotebook(book([miss, claimant, death], token, 9));
      const clue = a.seats[2]!.clues.find((c) => c.key === "virginNomineeDead");
      assert.deepEqual(new Set(clue?.ids), new Set([miss.id, death.id]));
      assert.equal(a.poison[miss.id], undefined);
      assert.ok(!a.seats[2]!.clues.some((c) => c.key === "virginNominatorDrunk"));
    }
  }
  const later = entry("death", "day", 2, "execution", "died", [], 3, "observed");
  const a = analyzeNotebook(book([miss, claimant, later], "chef", 9));
  assert.ok(a.poison[miss.id]);
});

test("Conflicting Slayer demonstrations cannot certify a failed Virgin nomination", () => {
  const shot = entry("shot", "day", 0, "slayer", "died", [5], 1, "observed");
  const other = entry("other", "day", 4, "slayer", "died", [6], 2, "observed");
  const miss = entry("miss", "day", 2, "virgin", "nothing", [0], 3, "observed");
  const a = analyzeNotebook(book([miss, other, shot], "slayer", 9));
  assert.ok(!a.seats[2]!.clues.some((c) => c.key === "virginTownsfolkNominator"));
  assert.equal(a.poison[miss.id], undefined);
});

test("A demonstrated Slayer cannot be the Virgin nominee even when a Townsfolk nominates them", () => {
  const shot = entry("shot", "day", 2, "slayer", "died", [5], 1, "observed");
  const claim = entry("claim", "claim", 2, "virgin");
  const miss = entry("miss", "day", 2, "virgin", "nothing", [0], 3, "observed");
  const a = analyzeNotebook(book([claim, miss, shot], "chef", 9));
  const clue = a.seats[2]!.clues.find((c) => c.key === "virginNomineeOtherRole");
  assert.deepEqual(new Set(clue?.ids), new Set([shot.id, claim.id, miss.id]));
  assert.equal(a.poison[miss.id], undefined);
});

test("A Poisoner's public Chef bluff cannot implicate the Virgin they nominate or a Ravenkeeper who reads their token in later rounds", () => {
  const bluff = entry("bluff", "claim", 0, "chef");
  const nominee = entry("claim", "claim", 1, "virgin");
  const miss = entry("miss", "day", 1, "virgin", "nothing", [0], 2, "observed");
  const read = entry("read", "night", 2, "ravenkeeper", "poisoner", [0], 3);
  const result = analyzeNotebook(book([bluff, nominee, miss, read], "poisoner"));
  assert.equal(result.seats[0]!.claimedRole, "chef");
  assert.equal(result.seats[0]!.status, "evil");
  assert.deepEqual(
    result.seats.slice(1, 3).map((s) => s.status),
    ["open", "open"],
  );
  assert.deepEqual(result.seats[1]!.clues.find((c) => c.key === "virginMiss")?.ids, [miss.id]);
  assert.deepEqual(result.seats[2]!.clues.find((c) => c.key === "privateRoleFits")?.ids, [read.id]);
  assert.deepEqual(Object.keys(result.poison), []);
  const empath = entry("count", "night", 6, "empath", "0", [0, 5], 3);
  const withCount = analyzeNotebook(book([bluff, nominee, miss, read, empath], "poisoner"));
  assert.deepEqual(withCount.poisonNights[3]?.leaders, [6]);
  assert.deepEqual(withCount.poison[empath.id]?.[0]?.clueIds, [empath.id]);
});

test("A private Minion or Demon token rules out a Townsfolk role read even after a matching public bluff while a Spy may register as Townsfolk", () => {
  const bluff = entry("bluff", "claim", 0, "chef", "", [], 2);
  const read = entry("read", "night", 2, "ravenkeeper", "chef", [0], 5);
  for (const role of ["poisoner", "baron", "scarletwoman", "imp", "spy"]) {
    const a = analyzeNotebook(book([bluff, read], role, 10));
    const spy = role === "spy";
    assert.equal(a.seats[2]!.status, spy ? "open" : "conflict");
    assert.equal(a.seats[0]!.status, "evil");
    if (spy) assert.equal(a.poison[read.id], undefined);
    else {
      assert.deepEqual(a.poison[read.id]?.[0]?.clueIds, [read.id]);
      assert.equal(a.poisonNights[5]?.candidates[0]?.basis, "constraint");
    }
  }
});

test("Only a firsthand Imp action settles a Minion's later character and the owner's public bluff stays on the table", () => {
  const bluff = entry("claim", "claim", 0, "chef", "", [], 2);
  const attack = entry("my-attack", "night", 0, "imp", "", [5], 6, "observed");
  const read = entry("read", "night", 2, "ravenkeeper", "imp", [0], 7);
  const teller = entry("teller", "night", 1, "fortuneteller", "no", [0, 4], 7);
  const empath = entry("empath", "night", 6, "empath", "0", [0, 5], 7);
  const oldRole = { ...read, result: "spy" };
  const rumor = { ...attack, source: "reported" as const };
  for (const reading of [read, oldRole]) {
    const a = analyzeNotebook(book([bluff, rumor, reading, teller, empath], "spy", 10));
    assert.deepEqual(Object.keys(a.poison), []);
    assert.equal(a.seats[reading.actor]!.status, "open");
  }
  const confirmed = analyzeNotebook(book([bluff, attack, read, teller, empath], "spy", 10));
  assert.equal(confirmed.seats[0]!.claimedRole, "chef");
  assert.equal(confirmed.seats[2]!.status, "open");
  assert.deepEqual(confirmed.seats[2]!.clues.find((c) => c.key === "privateRoleFits")?.ids, [
    read.id,
    attack.id,
  ]);
  for (const e of [teller, empath]) {
    assert.deepEqual(confirmed.poison[e.id]?.[0]?.clueIds, [e.id, attack.id]);
  }
  const incompatible = analyzeNotebook(book([bluff, attack, oldRole], "spy", 10));
  assert.deepEqual(incompatible.poison[read.id]?.[0]?.clueIds, [read.id, attack.id]);
  const earlier = analyzeNotebook(book([bluff, attack, { ...oldRole, round: 3 }], "spy", 10));
  assert.equal(earlier.seats[2]!.status, "open");
});

test("A Poisoner who acted and died the same night cannot be read as the Imp on a later night", () => {
  const choice = entry("choice", "night", 0, "poisoner", "", [3], 4, "observed");
  const dawn = entry("dawn", "day", 0, "dawn", "died", [], 4, "observed");
  const read = entry("read", "night", 1, "ravenkeeper", "imp", [0], 6);
  for (const records of [
    [choice, dawn, read],
    [read, dawn, choice],
  ]) {
    const a = analyzeNotebook(book(records, "poisoner"));
    assert.equal(a.seats[1]!.status, "conflict");
    assert.deepEqual(a.seats[1]!.clues.find((c) => c.key === "privateRoleMismatch")?.ids, [
      read.id,
      choice.id,
      dawn.id,
    ]);
    assert.equal(a.poison[read.id], undefined);
  }
  for (const death of [
    { ...dawn, round: 5 },
    { ...dawn, role: "execution" },
  ]) {
    const a = analyzeNotebook(book([choice, death, read], "poisoner"));
    assert.equal(a.seats[1]!.status, "open");
    assert.ok(a.seats[1]!.clues.some((c) => c.key === "privateImpPossible"));
  }
});

test("A Poisoner who has inherited the Imp loses the earlier poison effect before subsequent reads", () => {
  const choice = entry("choice", "night", 0, "poisoner", "", [2], 2, "observed");
  const attack = entry("attack", "night", 0, "imp", "", [6], 3, "observed");
  const read = entry("read", "night", 2, "ravenkeeper", "imp", [0], 2);
  const a = analyzeNotebook(book([choice, attack, read], "poisoner", 9));
  assert.equal(a.seats[2]!.status, "open");
  assert.deepEqual(Object.keys(a.poison), []);
});

test("Two same-night reports about the owner must fit one registration-capable character", () => {
  const raven = entry("rav", "night", 1, "ravenkeeper", "chef", [0], 4);
  const undertaker = entry("ut", "night", 2, "undertaker", "monk", [0], 4);
  const compatible = analyzeNotebook(book([raven, undertaker], "spy", 10));
  assert.deepEqual(Object.keys(compatible.poison), []);
  const disputed = analyzeNotebook(book([raven, { ...undertaker, result: "imp" }], "spy", 10));
  assert.deepEqual(disputed.poisonNights[4]?.leaders, [1, 2]);
});

test("A Poisoner recording a fabricated night result keeps the public role claim without using the bluff as a real ability result", () => {
  const publicRead = entry("my-chef-story", "night", 0, "chef", "7");
  const otherChef = entry("other-chef", "claim", 1, "chef");
  const realRead = entry("raven", "night", 2, "ravenkeeper", "poisoner", [0], 3);
  const ownChoice = entry("private-choice", "night", 0, "poisoner", "", [4], 2, "observed");
  const a = analyzeNotebook(book([publicRead, otherChef, ownChoice, realRead], "poisoner"));
  assert.equal(a.seats[0]!.claimedRole, "chef");
  assert.ok(
    a.seats[1]!.clues.some((c) => c.key === "doubleClaim" && c.ids.includes(publicRead.id)),
  );
  assert.equal(a.seats[2]!.status, "open");
  assert.deepEqual(Object.keys(a.poison), []);
});

test("A good owner's fabricated Empath count leaves the Ravenkeeper as the only poison lead that night", () => {
  const shot = entry("shot", "day", 1, "slayer", "died", [5], 1, "observed");
  const trigger = entry("trigger", "day", 8, "virgin", "executed", [6], 2, "observed");
  const dawn = entry("dawn", "day", 3, "dawn", "died", [], 4, "observed");
  const raven = entry("raven", "night", 3, "ravenkeeper", "chef", [8], 4);
  const story = entry("story", "night", 0, "empath", "2", [8, 1], 4);
  const records = [shot, trigger, dawn, raven, story];
  for (const token of ["saint", "butler", "mayor", "monk"]) {
    const a = analyzeNotebook(book(records, token, 9));
    assert.deepEqual(a.poisonNights[4]?.leaders, [raven.actor], token);
    assert.deepEqual(
      a.poisonNights[4]?.candidates.map((c) => [c.actor, c.independent]),
      [[raven.actor, 1]],
    );
    assert.equal(a.poison[story.id], undefined);
    assert.equal(a.seats[0]!.claimedRole, "empath");
    assert.deepEqual(a.seats[0]!.clues.find((c) => c.key === "privateAbilityBluff")?.ids, [
      story.id,
    ]);
  }
  for (const token of ["", "empath"]) {
    const a = analyzeNotebook(book(records, token, 9));
    assert.deepEqual(a.poisonNights[4]?.leaders, [story.actor]);
    assert.deepEqual(
      a.poisonNights[4]?.candidates.map((c) => [c.actor, c.independent]),
      [
        [story.actor, 2],
        [raven.actor, 1],
      ],
    );
  }
});

test("A fabricated Undertaker report from the owner cannot implicate its target or the actual execution victim", () => {
  const death = entry("death", "day", 2, "execution", "died", [], 2, "observed");
  const story = entry("story", "night", 0, "undertaker", "chef", [1], 3);
  for (const token of ["soldier", "poisoner"]) {
    const a = analyzeNotebook(book([death, story], token));
    assert.deepEqual(
      a.seats.slice(1, 3).map((seat) => seat.status),
      ["open", "open"],
      token,
    );
    assert.ok(a.seats.every((seat) => seat.clues.every((c) => c.key !== "executionMismatch")));
    assert.equal(a.seats[0]!.claimedRole, "undertaker");
  }
});

test("A missed Virgin nomination of an owner with another token preserves the public bluff and gives neither player poison or Drunk evidence", () => {
  const bluff = entry("bluff", "claim", 0, "virgin");
  const chef = entry("chef", "claim", 1, "chef");
  const miss = entry("miss", "day", 0, "virgin", "nothing", [1], 3, "observed");
  const shot = entry("shot", "day", 1, "slayer", "died", [5], 1, "observed");
  for (const token of ["imp", "poisoner", "monk", "spy"]) {
    for (const nominator of [chef, shot]) {
      const a = analyzeNotebook(book([bluff, nominator, miss], token, 10));
      assert.equal(a.poison[miss.id], undefined, token);
      assert.equal(a.poisonNights[3], undefined);
      assert.equal(a.seats[0]!.claimedRole, "virgin");
      for (const seat of a.seats.slice(0, 2)) {
        assert.deepEqual(seat.clues.find((c) => c.key === "virginNomineePrivateRole")?.ids, [
          miss.id,
        ]);
        assert.ok(
          seat.clues.every(
            (c) => c.key !== "virginNominatorDrunk" && c.key !== "virginTownsfolkNominator",
          ),
        );
      }
    }
  }
  for (const token of ["virgin", ""]) {
    const a = analyzeNotebook(book([bluff, chef, miss], token, 10));
    assert.deepEqual(a.poisonNights[3]?.leaders, [0]);
    assert.ok(a.seats[0]!.clues.some((c) => c.key === "virginNominatorDrunk"));
  }
  assert.equal(analyzeNotebook(book([chef, miss], "monk")).seats[0]!.claimedRole, undefined);
});

test("A Poisoner's own target choice can explain a Virgin claimant's missed nomination only when the claimant could have the ability", () => {
  const chef = entry("chef", "claim", 1, "chef");
  for (const source of ["observed", "reported"] as const) {
    for (const nominee of [0, 2]) {
      const pick = entry("pick", "night", 0, "poisoner", "", [nominee], 3, "observed");
      const claim = entry("claim", "claim", nominee, "virgin");
      const miss = entry("miss", "day", nominee, "virgin", "nothing", [1], 3, source);
      const a = analyzeNotebook(book([pick, claim, chef, miss], "poisoner", 10));
      assert.deepEqual(a.poisonNights[3]?.leaders, nominee === 0 ? undefined : [nominee]);
      assert.equal(
        a.seats[nominee]!.clues.some((c) => c.key === "myPoisonChoice" && c.ids.includes(pick.id)),
        nominee !== 0,
      );
    }
  }
});
