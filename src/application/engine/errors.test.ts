import test from "node:test";
import assert from "node:assert/strict";
import { EngineError } from "./errors.ts";

test("every lifecycle code round-trips through the typed error", () => {
  const codes = [
    "engine-init-failed",
    "engine-unavailable",
    "engine-contract-violation",
    "handle-version",
  ] as const;

  for (const code of codes) {
    const error = new EngineError(code, `stable: ${code}`);
    assert.ok(error instanceof Error);
    assert.equal(error.name, "EngineError");
    assert.equal(error.code, code);
    assert.equal(error.message, `stable: ${code}`);
  }
});
