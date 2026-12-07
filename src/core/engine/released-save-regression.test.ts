import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createGameStore } from "../../application/store/create-game-store.ts";
import type { GameStorage, StorePorts } from "../../application/ports/index.ts";
import { canonicalState } from "./command-state.ts";
import { applyCommand } from "./commands.ts";
import { replay } from "./replay.ts";
import {
  createGame,
  exportGame as exportSavedGame,
  importGame as parseImport,
} from "../model/state.ts";
import type { GameState } from "../model/types.ts";

const KEY = "pg.game.v4";
// The v0.14.0 engine repaired the Evil Twin pair after reading a save and wrote
// the repaired pair on top of a journal base that still names the old pair.
// This is the exact shape it produced: top pair (1, 6), base pair (1, 2).
const FIXTURE = fileURLToPath(
  new URL("../../../fixtures/regression/v0.14.0-evil-twin-repair-save.json", import.meta.url),
);
const TEXT = readFileSync(FIXTURE, "utf8");
// The committed fixture is a recorded v0.14.0 save, not arbitrary input.
const { game: GAME } = JSON.parse(TEXT) as { game: GameState };

type TwinPairState = {
  setup: { evilTwinGoodPlayerId: string | null; evilTwinPlayerId: string | null };
};

function pairOf(state: TwinPairState): [string | null, string | null] {
  return [state.setup.evilTwinGoodPlayerId, state.setup.evilTwinPlayerId];
}

interface MemoryStorage extends GameStorage {
  values: Map<string, string>;
  writes: number;
}

function memoryStorage(initial: string | null = null): MemoryStorage {
  const values = new Map<string, string>();
  if (initial !== null) values.set(KEY, initial);
  const storage: MemoryStorage = {
    values,
    writes: 0,
    read: () => (values.has(KEY) ? JSON.parse(values.get(KEY)!) : null),
    readRaw: () => values.get(KEY) ?? null,
    write(value: string) {
      storage.writes += 1;
      values.set(KEY, value);
    },
    remove: () => void values.delete(KEY),
    backup: () => "pg.game.broken.1",
    readFallback: () => null,
    readFallbacks: () => [],
    watch: () => () => {},
  };
  return storage;
}

let sequence = 0;
function storePorts(storage: GameStorage): StorePorts {
  return {
    storage,
    clock: { now: () => new Date("2026-12-04T12:00:00.000Z") },
    ids: { next: (prefix = "cmd") => `${prefix}-${++sequence}` },
    random: { seed: () => 12345 },
  };
}

function importCommand(text: string, id: string) {
  return applyCommand(createGame(8), { id, type: "importGame", payload: { text } });
}

test("the v0.14.0 repaired-pair save stores the repaired pair over the old journal base", () => {
  assert.deepEqual(pairOf(GAME), ["1", "6"]);
  assert.deepEqual(pairOf(GAME.journal.base!), ["1", "2"]);
  const replayed = replay(GAME.journal);
  assert.equal(replayed.ok, true, replayed.ok ? "" : replayed.error);
  if (replayed.ok) {
    assert.notDeepEqual(
      canonicalState(replayed.state),
      canonicalState(GAME),
      "the stored journal does not reproduce the repaired state",
    );
  }
});

test("the engine command imports the v0.14.0 repaired-pair save", () => {
  const outcome = importCommand(TEXT, "v014-repair-import");
  assert.equal(outcome.status, "allowed", JSON.stringify(outcome));
});

test("the core parser accepts the v0.14.0 repaired-pair save", () => {
  const imported = parseImport(TEXT);
  assert.equal(imported.ok, true, imported.ok ? "" : imported.error);
});

test("the store imports the v0.14.0 repaired-pair save", () => {
  const storage = memoryStorage();
  const game = createGameStore(storePorts(storage));
  const result = game.importGame(TEXT);
  assert.equal(result.ok, true, result.ok ? "" : result.error);
});

test("the imported journal replays to the repaired state", () => {
  const imported = parseImport(TEXT);
  if (!imported.ok) assert.fail(imported.error);
  assert.deepEqual(pairOf(imported.state), ["1", "6"]);
  assert.deepEqual(pairOf(imported.state.journal.base!), ["1", "6"]);
  const replayed = replay(imported.state.journal);
  assert.equal(replayed.ok, true, replayed.ok ? "" : replayed.error);
  if (replayed.ok) assert.deepEqual(canonicalState(replayed.state), canonicalState(imported.state));
});

test("a save written after the repair imports again", () => {
  const imported = parseImport(TEXT);
  if (!imported.ok) assert.fail(imported.error);
  const outcome = importCommand(exportSavedGame(imported.state), "v014-repair-reimport");
  assert.equal(outcome.status, "allowed", JSON.stringify(outcome));
});

test("loading the released save repairs the base before the next write", () => {
  const storage = memoryStorage(TEXT);
  const game = createGameStore(storePorts(storage));
  assert.deepEqual(pairOf(game.getSnapshot().state), ["1", "6"]);
  assert.deepEqual(pairOf(game.getSnapshot().state.journal.base!), ["1", "6"]);

  const prepared = game.prepare({ type: "setNotes", payload: { notes: "after load" } });
  if (!prepared.ok) assert.fail(prepared.reason);
  assert.equal(game.dispatch(prepared.command).status, "allowed");

  const disk = JSON.parse(storage.readRaw()!) as GameState;
  assert.deepEqual(pairOf(disk), ["1", "6"]);
  assert.deepEqual(pairOf(disk.journal.base!), ["1", "6"]);
  assert.equal(importCommand(JSON.stringify(disk), "v014-repair-disk").status, "allowed");
});

test("an imported repair keeps journal entries and the undo baseline", () => {
  const raw = JSON.parse(TEXT) as { game: GameState };
  const applied = applyCommand(raw.game, {
    id: "after-repair",
    type: "setNotes",
    payload: { notes: "kept" },
  });
  assert.equal(applied.status, "allowed", JSON.stringify(applied));
  assert.equal(raw.game.journal.entries.length, 1);

  const outcome = importCommand(JSON.stringify(raw), "v014-repair-with-entry");
  assert.equal(outcome.status, "allowed", JSON.stringify(outcome));

  const imported = parseImport(JSON.stringify(raw));
  if (!imported.ok) assert.fail(imported.error);
  assert.equal(imported.state.journal.entries.length, 1, "history entries survive");
  assert.equal(imported.state.notes, "kept");
  assert.deepEqual(pairOf(imported.state.journal.base!), ["1", "6"]);

  const undo = replay({ base: imported.state.journal.base, entries: [] });
  assert.equal(undo.ok, true, undo.ok ? "" : undo.error);
  if (undo.ok) assert.deepEqual(pairOf(undo.state), ["1", "6"]);

  const redo = replay(imported.state.journal);
  assert.equal(redo.ok, true, redo.ok ? "" : redo.error);
  if (redo.ok) assert.deepEqual(canonicalState(redo.state), canonicalState(imported.state));
});

test("a tampered save stays rejected at both explicit entry points", () => {
  const tampered = JSON.parse(TEXT) as { game: { notes: string } };
  tampered.game.notes = "tampered";
  const text = JSON.stringify(tampered);

  const outcome = importCommand(text, "v014-tampered");
  assert.equal(outcome.status, "rejected", JSON.stringify(outcome));

  const storage = memoryStorage();
  const game = createGameStore(storePorts(storage));
  const result = game.importGame(text);
  assert.equal(result.ok, false);
  assert.equal(storage.writes, 0);
});

test("a journal with entries and no base stays rejected at both explicit entry points", () => {
  const raw = JSON.parse(TEXT) as { game: GameState };
  const applied = applyCommand(raw.game, {
    id: "no-base-entry",
    type: "setNotes",
    payload: { notes: "kept" },
  });
  assert.equal(applied.status, "allowed", JSON.stringify(applied));
  raw.game.journal.base = null;
  const text = JSON.stringify(raw);

  const outcome = importCommand(text, "v014-no-base");
  assert.equal(outcome.status, "rejected", JSON.stringify(outcome));

  const storage = memoryStorage();
  const game = createGameStore(storePorts(storage));
  const result = game.importGame(text);
  assert.equal(result.ok, false);
  assert.equal(storage.writes, 0);
});
