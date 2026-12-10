import test from "node:test";
import assert from "node:assert/strict";
import { dayActionFor, roleModule } from "../registry.ts";

test("the Artist day action validates the private exchange before spending the question (SNV-ARTIST-01)", () => {
  const action = dayActionFor(roleModule("artist"), "artist-question");
  assert.ok(action, "the Artist module must declare the question");

  for (const answer of ["yes", "no", "unknown"]) {
    assert.deepEqual(action.resolve({ spent: false, question: "  Is the Demon here?  ", answer }), {
      ok: true,
      question: "Is the Demon here?",
      answer,
    });
  }
  for (const [question, answer] of [
    ["  ", "yes"],
    ["Is the Demon here?", "maybe"],
  ] as const) {
    const invalid = action.resolve({ spent: false, question, answer });
    assert.ok(!invalid.ok);
    assert.equal(invalid.errorCode, "error.61");
  }
  const spent = action.resolve({ spent: true, question: "", answer: "" });
  assert.ok(!spent.ok);
  assert.equal(spent.errorCode, "error.60");
});
