import assert from "node:assert/strict";
import test from "node:test";

import { safeDifference } from "./set-notes-diagnostics.ts";

test("a mismatch report carries paths and digests but no values", () => {
  const expected = { notes: "secret note", players: { "1": { roleId: "imp" } } };
  const actual = { notes: "other secret", players: { "1": { roleId: "imp" } } };
  const message = safeDifference("state", expected, actual);
  assert.match(message, /fields \.notes/);
  assert.match(message, /expected [0-9a-f]{24}/);
  assert.doesNotMatch(message, /secret note|other secret|imp/);
});

test("missing and null fields do not break digest generation", () => {
  const message = safeDifference("response", { result: undefined }, { result: null });
  assert.match(message, /fields \.result/);
  assert.doesNotMatch(message, /undefined/);
});

test("dynamic object keys are sanitized", () => {
  const message = safeDifference(
    "state",
    { imp: "secret-role", "secret-key": "secret-value" },
    { imp: "changed-role", "secret-key": "other-value" },
  );
  assert.doesNotMatch(message, /imp|secret-key|secret-role|secret-value/);
  assert.match(message, /key#[0-9a-f]{8}/);
});

test("effect, source, target and player identifiers stay private", () => {
  const message = safeDifference(
    "state",
    {
      players: { "secret-player": { roleId: "imp", shownRoleId: "poisoner" } },
      effects: [
        {
          id: "secret-effect",
          sourceId: "secret-player",
          targetId: "secret-target",
        },
      ],
    },
    {
      players: { "secret-player": { roleId: "imp", shownRoleId: "chef" } },
      effects: [
        {
          id: "secret-effect",
          sourceId: "secret-player",
          targetId: "other-target",
        },
      ],
    },
  );
  assert.doesNotMatch(
    message,
    /secret-player|secret-effect|secret-target|imp|poisoner|chef|other-target/,
  );
  assert.match(message, /expected [0-9a-f]{24}/);
});
