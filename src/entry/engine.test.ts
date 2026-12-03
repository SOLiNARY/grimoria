import test from "node:test";
import assert from "node:assert/strict";
import { EngineError } from "../application/engine/errors.ts";
import { tsEnginePort } from "../application/engine/port.ts";
import { selectEngine } from "./engine.ts";

test("an absent or ts selection resolves to the TypeScript engine port", () => {
  assert.equal(selectEngine(undefined), tsEnginePort);
  assert.equal(selectEngine(null), tsEnginePort);
  assert.equal(selectEngine("ts"), tsEnginePort);
});

test("the wasm selection stays denied and never returns a port", () => {
  assert.throws(
    () => selectEngine("wasm"),
    (error: unknown) => {
      assert.ok(error instanceof EngineError);
      assert.equal(error.code, "engine-unavailable");
      return true;
    },
  );
});
