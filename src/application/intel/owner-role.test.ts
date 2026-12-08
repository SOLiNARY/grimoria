import assert from "node:assert/strict";
import test from "node:test";
import type { IntelEntry, Notebook } from "./model.ts";
import { ownerRoleTimeline } from "./owner-role.ts";

function event(
  id: string,
  role: string,
  round: number,
  kind: IntelEntry["kind"] = "night",
): IntelEntry {
  return {
    id,
    role,
    round,
    kind,
    actor: 0,
    result: "",
    targets: [3],
    note: "",
    source: "observed",
  };
}
function timeline(token: string, ...entries: IntelEntry[]) {
  const book: Notebook = { self: 0, seats: ["A", "B", "C", "D", "E", "F", "G"], token, entries };
  return ownerRoleTimeline(book, (e) =>
    e.source === "observed" && e.kind === "day" && ["execution", "dawn"].includes(e.role)
      ? e.actor
      : undefined,
  );
}
const after = (n: number) => event("read", "ravenkeeper", n);
const during = (n: number) => event("day", "virgin", n, "day");
const before = (n: number) => event("before", "poisoner", n);

test("A recorded ordinary Minion attack confirms the Imp by the previous night's handoff while a Scarlet Woman may have inherited the following day", () => {
  const attack = event("attack", "imp", 4);
  for (const token of ["baron", "poisoner", "spy", "recluse"]) {
    const at = timeline(token, attack);
    assert.equal(at(before(3)).couldBeImp, true);
    assert.equal(at(after(3)).role, "imp");
    assert.deepEqual(at(after(3)).ids, ["attack"]);
    assert.equal(at(after(3)).alignment, token === "recluse" ? "good" : undefined);
    assert.equal(at(event("ut", "undertaker", 3), true).role, token);
    assert.equal(at(event("ut", "undertaker", 3)).role, "imp");
    assert.equal(at(event("ut", "undertaker", 4), true).role, "imp");
  }
  const sw = timeline("scarletwoman", attack);
  assert.equal(sw(during(3)).couldBeImp, true);
  assert.equal(sw(after(3)).role, "scarletwoman");
  assert.equal(sw(after(4)).role, "imp");
  assert.equal(timeline("scarletwoman", event("early", "imp", 2))(after(2)).role, "imp");
});

test("A future private Poisoner action establishes the earlier role and can precede a star-pass later in its own night", () => {
  const poison = event("poison", "poisoner", 4);
  const attack = event("attack", "imp", 5);
  for (const src of [
    [attack, poison],
    [poison, attack],
  ]) {
    const at = timeline("poisoner", ...src);
    assert.deepEqual(at(after(3)), { role: "poisoner", ids: ["poison"], privateToken: true });
    assert.equal(at(before(4)).role, "poisoner");
    assert.equal(at(after(4)).role, "imp");
    assert.deepEqual(at(after(4)).ids, ["attack"]);
  }
  assert.equal(timeline("poisoner", poison)(after(4)).couldBeImp, true);
});

test("A privately known Imp persists while public bluffs, reported attacks and impossible first attacks cannot establish an inheritance", () => {
  const attack = event("attack", "imp", 4);
  assert.equal(timeline("imp")(after(12)).role, "imp");
  for (const evidence of [
    { ...attack, kind: "claim" as const },
    { ...attack, source: "reported" as const },
    { ...attack, actor: 1 },
    event("impossible", "imp", 2),
  ]) {
    const at = timeline("spy", evidence);
    assert.equal(at(after(4)).role, "spy");
    assert.equal(at(after(4)).couldBeImp, true);
    assert.deepEqual(at(after(4)).ids, []);
  }
  const disputed = timeline("spy", attack, { ...attack, id: "retelling", targets: [5] });
  assert.equal(disputed(after(7)).couldBeImp, true);
  assert.deepEqual(disputed(after(7)).ids, []);
  const contradictory = timeline("poisoner", attack, event("also", "poisoner", 4));
  assert.equal(contradictory(after(7)).couldBeImp, true);
  assert.deepEqual(contradictory(after(7)).ids, []);
});

test("Death before any possible handoff fixes the starting role and a later death alone never establishes a transfer", () => {
  for (const d of [event("death", "execution", 1, "day"), event("death", "dawn", 2, "day")]) {
    const at = timeline("baron", d);
    assert.deepEqual(at(after(8)), { role: "baron", ids: ["death"], privateToken: true });
    assert.equal(at(after(1)).couldBeImp, undefined);
  }
  assert.equal(timeline("baron", event("death", "execution", 4, "day"))(after(8)).couldBeImp, true);
});
