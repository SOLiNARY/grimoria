import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("./generated-conformance.ts", import.meta.url));

test("the generated conformance self-test repeats its seed and detects divergence", () => {
  const run = spawnSync(process.execPath, [script, "--self-test"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /self-test passed: 8 seeds/);
});
