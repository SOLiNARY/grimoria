import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const LOADER = new URL("../src/application/engine/loader.ts", import.meta.url).href;

test("importing the loader requests no engine asset", () => {
  const script = `
    globalThis.fetch = () => { throw new Error("engine asset requested at import"); };
    await import(${JSON.stringify(LOADER)});
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
    encoding: "utf8",
    cwd: fileURLToPath(new URL(".", import.meta.url)),
  });
  assert.equal(result.status, 0, result.stderr);
});
