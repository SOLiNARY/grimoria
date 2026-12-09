// verify-gate: run by npm run verify
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const run = promisify(execFile);

test("the scenario runner refuses a filter that matches no scenario", async () => {
  await assert.rejects(
    run(process.execPath, [join(root, "scripts/run-scenarios.ts"), "no-such-scenario"], {
      cwd: root,
      timeout: 30000,
    }),
    (error: Error & { code?: number; stderr?: string }) => {
      assert.equal(error.code, 2);
      assert.match(error.stderr ?? "", /nothing would run/);
      return true;
    },
  );
});
