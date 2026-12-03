import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("./rollback-drill.ts", import.meta.url));

test("the rollback drill keeps mixed-engine tracks byte-identical in ci mode", () => {
  const run = spawnSync(
    process.execPath,
    [script, "--ci", "--steps", "300", "--seed", "7", "--split", "100,100"],
    { encoding: "utf8", timeout: 120_000 },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /rollback drill passed/);
});
