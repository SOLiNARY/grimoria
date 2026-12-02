import test from "node:test";
import assert from "node:assert/strict";
import { EngineError } from "./errors.ts";
import {
  UNKNOWN_SELECTION_MESSAGE,
  WASM_SELECTION_APPROVED,
  WASM_SELECTION_MESSAGE,
  resolveEngineMode,
} from "./mode.ts";

function unavailable(run: () => unknown) {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof EngineError);
    assert.equal(error.code, "engine-unavailable");
    return true;
  });
}

test("an absent pg.engine selection defaults to the TypeScript engine", () => {
  assert.equal(resolveEngineMode(undefined), "ts");
  assert.equal(resolveEngineMode(null), "ts");
});

test("an explicit ts selection stays on the TypeScript engine", () => {
  assert.equal(resolveEngineMode("ts"), "ts");
});

test("wasm is denied with a stable engine-unavailable message", () => {
  assert.equal(WASM_SELECTION_APPROVED, false);
  assert.throws(
    () => resolveEngineMode("wasm"),
    (error: unknown) => {
      assert.ok(error instanceof EngineError);
      assert.equal(error.code, "engine-unavailable");
      assert.equal(error.message, WASM_SELECTION_MESSAGE);
      return true;
    },
  );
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
