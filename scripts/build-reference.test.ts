// verify-gate: run by npm run verify
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { buildReference, type RoleReference } from "./build-reference.ts";

const COMMITTED = JSON.parse(
  readFileSync(new URL("../public/assets/data/reference.json", import.meta.url), "utf8"),
) as { generatedFrom: string; roles: Record<string, RoleReference> };

// Free example and behavior text is reviewed per locale and may lag a matrix edit;
// the page keys on this contract, so a stale id or pin must fail.
test("the shipped reference dataset keeps the machine contract of a fresh build", () => {
  assert.equal(COMMITTED.generatedFrom, "docs/rules-matrix.md");
  const built = buildReference();
  assert.deepEqual(Object.keys(COMMITTED.roles).sort(), Object.keys(built).sort());
  for (const [id, entry] of Object.entries(built)) {
    const shipped = COMMITTED.roles[id]!;
    assert.deepEqual(
      {
        name: shipped.name,
        ability: shipped.ability,
        oldid: shipped.oldid,
        url: shipped.url,
        rules: shipped.rules.map((rule) => [rule.id, rule.status]),
        interactions: shipped.interactions,
      },
      {
        name: entry.name,
        ability: entry.ability,
        oldid: entry.oldid,
        url: entry.url,
        rules: entry.rules.map((rule) => [rule.id, rule.status]),
        interactions: entry.interactions,
      },
      id,
    );
  }
});

test("a rule row added to the matrix regenerates into the runtime dataset", () => {
  const root = mkdtempSync(join(tmpdir(), "pg-reference-"));
  try {
    const matrix = readFileSync(new URL("../docs/rules-matrix.md", import.meta.url), "utf8");
    const row = /^\| `chef`.*$/m.exec(matrix)?.[0];
    assert.ok(row, "the matrix holds a Chef row to copy");
    const path = join(root, "matrix.md");
    writeFileSync(path, matrix + row.replace("TB-CHEF-01", "TB-CHEF-99") + "\n");
    const built = buildReference({ matrix: path });
    assert.ok(
      built.chef!.rules.some((rule) => rule.id === "TB-CHEF-99"),
      "the added row reaches the dataset",
    );
    assert.equal(built.chef!.rules.filter((rule) => rule.id === "TB-CHEF-01").length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
