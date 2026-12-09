// verify-gate: run by npm run verify
import test from "node:test";
import assert from "node:assert/strict";

import { browserCases } from "../browser-check.ts";
import { build } from "./test-index.ts";

test("every browser case has a unique name and an executable body", () => {
  const names = browserCases.map((entry) => entry.name);
  assert.deepEqual(
    names.length,
    new Set(names).size,
    "duplicate names: " + names.filter((name, index) => names.indexOf(name) !== index).join(", "),
  );
  for (const entry of browserCases) {
    assert.equal(typeof entry.run, "function", entry.name + " has a body");
    assert.equal(
      typeof entry.focused,
      "boolean",
      entry.name + " declares whether it can run alone",
    );
  }
});

test("the manifest indexes exactly the executable browser cases", () => {
  const manifest = build()
    .browser.map((entry) => entry.name)
    .sort();
  assert.deepEqual(manifest, browserCases.map((entry) => entry.name).sort());
});

test("a legacy sequence is marked full-run only, so a focused run cannot start mid-state", () => {
  const sequences = browserCases.filter((entry) => !entry.focused).map((entry) => entry.name);
  assert.deepEqual(sequences, [
    "load and identity",
    "fallback matrix",
    "demo isolation",
    "table surface",
    "script switching",
    "bag",
    "manual play",
    "role steps",
    "console dialogs",
    "privacy and seat",
    "routes and sheet",
    "offline and update",
    "phone acceptance",
  ]);
});
