// verify-exempt: runs as the gate classification check in npm run verify
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { resolveGateTests } from "./run-gate-tests.ts";

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "gate-tests-"));
  for (const [file, content] of Object.entries(files)) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return root;
}

test("a marked gate test and a nested marked test are resolved as gate files", () => {
  const root = fixture({
    "scripts/a.test.ts": "// verify-gate: run by npm run verify\nimport test from 'node:test';\n",
    "scripts/nested/b.test.ts": "// verify-gate: run by npm run verify\n",
  });
  try {
    assert.deepEqual(resolveGateTests(root).gate, [
      "scripts/a.test.ts",
      "scripts/nested/b.test.ts",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a test file without a marker fails the gate resolution", () => {
  const root = fixture({ "scripts/a.test.ts": "import test from 'node:test';\n" });
  try {
    assert.deepEqual(resolveGateTests(root).unclassified, ["scripts/a.test.ts"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an exempt test file records its reason and is not run as a gate test", () => {
  const root = fixture({
    "scripts/a.test.ts": "// verify-exempt: run by another CI job\n",
    "scripts/b.test.ts": "// verify-gate: run by npm run verify\n",
  });
  try {
    const resolution = resolveGateTests(root);
    assert.deepEqual(resolution.exempt, [
      { file: "scripts/a.test.ts", reason: "run by another CI job" },
    ]);
    assert.deepEqual(resolution.gate, ["scripts/b.test.ts"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a test file with both markers fails the gate resolution", () => {
  const root = fixture({
    "scripts/a.test.ts":
      "// verify-gate: run by npm run verify\n// verify-exempt: also elsewhere\n",
  });
  try {
    assert.deepEqual(resolveGateTests(root).conflicts, ["scripts/a.test.ts"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("every script test file is a gate test or explicitly exempt", () => {
  const resolution = resolveGateTests();
  assert.deepEqual(resolution.unclassified, []);
  assert.deepEqual(resolution.conflicts, []);
  assert.ok(resolution.gate.length > 0);
  assert.equal(new Set(resolution.gate).size, resolution.gate.length);
  for (const file of resolution.gate) assert.match(file, /^scripts\/.*\.test\.ts$/);
  for (const entry of resolution.exempt) assert.ok(entry.reason.trim().length > 0);
});
