import test from "node:test";
import assert from "node:assert/strict";
import { dayActionFor, roleModule } from "../registry.ts";

test("the Savant day action offers and accepts the same truth choices for each holder (SNV-SAVANT-02, SNV-SAVANT-03)", () => {
  const action = dayActionFor(roleModule("savant"), "savant-visit");
  assert.ok(action, "the Savant module must declare the visit");
  for (const [impaired, vortox, expected] of [
    [false, false, ["first", "second"]],
    [true, false, ["first", "second", "both", "neither"]],
    [false, true, ["neither"]],
    [true, true, ["neither"]],
  ] as const) {
    const facts = { impaired, vortox };
    assert.deepEqual(action.truthChoices(facts), expected);
    for (const truth of ["first", "second", "both", "neither"] as const) {
      const result = action.resolve({
        ...facts,
        visitedToday: false,
        statements: ["  A ", " B  "],
        truth,
      });
      if (expected.some((choice) => choice === truth)) {
        assert.deepEqual(result, { ok: true, statements: ["A", "B"], truth });
      } else {
        assert.ok(!result.ok);
        assert.equal(result.errorCode, "error.71");
      }
    }
  }
});

test("the Savant day action rejects a repeat visit and requires two distinct statements (SNV-SAVANT-01, SNV-SAVANT-04)", () => {
  const action = dayActionFor(roleModule("savant"), "savant-visit");
  assert.ok(action, "the Savant module must declare the visit");
  const facts = { impaired: false, vortox: false, truth: "first" as const };
  const repeat = action.resolve({ ...facts, visitedToday: true, statements: ["", ""] });
  assert.ok(!repeat.ok);
  assert.equal(repeat.errorCode, "error.69");
  for (const statements of [
    ["", "B"],
    ["A", "  "],
    ["A", " A "],
  ] as const) {
    const result = action.resolve({ ...facts, visitedToday: false, statements });
    assert.ok(!result.ok);
    assert.equal(result.errorCode, "error.70");
  }
});
