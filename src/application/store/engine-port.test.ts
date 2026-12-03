import test from "node:test";
import assert from "node:assert/strict";
import { createGame } from "../../core/model/state.ts";
import { EngineError } from "../engine/errors.ts";
import { tsEnginePort, type EnginePort } from "../engine/port.ts";
import type { StorePorts } from "../ports/index.ts";
import { createGameStore } from "./create-game-store.ts";
import type { GameStore } from "./create-game-store.ts";

const KEY = "pg.game.v4";

interface MemoryStorage {
  writes: number;
  readRaw(): string | null;
  read(): unknown | null;
  write(text: string): void;
  remove(): void;
  backup(): string | null;
  watch(): () => void;
}

function memoryStorage(initial: string | null = null): MemoryStorage {
  const values = new Map<string, string>();
  if (initial !== null) values.set(KEY, initial);
  return {
    writes: 0,
    readRaw: () => values.get(KEY) ?? null,
    read: () => (values.has(KEY) ? JSON.parse(values.get(KEY) as string) : null),
    write(text: string) {
      this.writes += 1;
      values.set(KEY, text);
    },
    remove() {
      values.delete(KEY);
    },
    backup: () => "pg.game.broken.1",
    watch: () => () => {},
  };
}

let sequence = 0;
function ports(storage: MemoryStorage, engine?: EnginePort): StorePorts {
  return {
    storage,
    clock: { now: () => new Date("2026-11-11T12:00:00.000Z") },
    ids: { next: (prefix = "cmd") => `${prefix}-${++sequence}` },
    random: { seed: () => 12345 },
    engine,
  };
}

function fakeEngine(overrides: Partial<EnginePort> = {}) {
  const calls = { apply: 0, preview: 0, validate: 0, replay: 0 };
  const engine: EnginePort = {
    apply(state, command) {
      calls.apply += 1;
      return tsEnginePort.apply(state, command);
    },
    preview(state, command) {
      calls.preview += 1;
      return tsEnginePort.preview(state, command);
    },
    validate(state, command) {
      calls.validate += 1;
      return tsEnginePort.validate(state, command);
    },
    replay(state) {
      calls.replay += 1;
      return tsEnginePort.replay(state);
    },
    ...overrides,
  };
  return { engine, calls };
}

function orderCommand(game: GameStore, order: string[]) {
  const prepared = game.prepare({ type: "setOrder", payload: { order } });
  if (!prepared.ok) throw new Error(prepared.reason);
  return prepared.command;
}

test("dispatch, preview and undo/redo route through the injected engine", () => {
  const storage = memoryStorage();
  const { engine, calls } = fakeEngine();
  const game = createGameStore(ports(storage, engine));
  const order = [...game.getSnapshot().state.order].reverse();
  const prepared = orderCommand(game, order);

  const preview = game.preview(prepared);
  assert.equal(preview.status, "allowed");
  assert.equal(calls.preview, 1);

  assert.equal(game.dispatch(prepared).status, "allowed");
  assert.equal(calls.apply, 1);
  assert.deepEqual(game.getSnapshot().state.order, order);

  assert.equal(game.undo().ok, true);
  assert.equal(calls.replay, 1);
  assert.notDeepEqual(game.getSnapshot().state.order, order);

  assert.equal(game.redo().ok, true);
  assert.equal(calls.replay, 2);
  assert.deepEqual(game.getSnapshot().state.order, order);
});

test("a thrown engine error surfaces without a fallback write or state change", () => {
  const storage = memoryStorage(JSON.stringify(createGame(8)));
  const { engine } = fakeEngine({
    apply() {
      throw new EngineError("engine-unavailable", "the engine is down");
    },
  });
  const game = createGameStore(ports(storage, engine));
  const before = JSON.parse(JSON.stringify(game.state));
  const writes = storage.writes;
  const prepared = orderCommand(game, [...game.state.order].reverse());

  assert.throws(
    () => game.dispatch(prepared),
    (error: unknown) => {
      assert.ok(error instanceof EngineError);
      assert.equal(error.code, "engine-unavailable");
      return true;
    },
  );
  assert.deepEqual(JSON.parse(JSON.stringify(game.state)), before);
  assert.equal(storage.writes, writes);
});
