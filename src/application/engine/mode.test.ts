import test from "node:test";
import assert from "node:assert/strict";
import { EngineError } from "./errors.ts";
import { UNKNOWN_SELECTION_MESSAGE, WASM_SELECTION_APPROVED, resolveEngineMode } from "./mode.ts";

function unavailable(run: () => unknown) {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof EngineError);
    assert.equal(error.code, "engine-unavailable");
    return true;
  });
}

test("an absent pg.engine selection defaults to the Rust/WASM engine", () => {
  assert.equal(resolveEngineMode(undefined), "wasm");
  assert.equal(resolveEngineMode(null), "wasm");
});

test("an explicit ts selection is the rollback path", () => {
  assert.equal(resolveEngineMode("ts"), "ts");
});

test("wasm resolves after the owner-approved cutover", () => {
  assert.equal(WASM_SELECTION_APPROVED, true);
  assert.equal(resolveEngineMode("wasm"), "wasm");
});

test("an unknown selection is rejected and never falls back to ts", () => {
  for (const value of ["", "rust", "TS", " wasm "]) {
    assert.throws(
      () => resolveEngineMode(value),
      (error: unknown) => {
        assert.ok(error instanceof EngineError);
        assert.equal(error.code, "engine-unavailable");
        assert.equal(error.message, UNKNOWN_SELECTION_MESSAGE);
        return true;
      },
    );
  }
  unavailable(() => resolveEngineMode("unknown"));
});
