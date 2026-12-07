import assert from "node:assert/strict";
import test from "node:test";
import { createIntelNotebookStorage, INTEL_NOTEBOOK_KEY } from "./intel-notebook.ts";
import type { Notebook } from "../../application/intel/model.ts";

const book: Notebook = { seats: ["A", "B", "C", "D", "E"], self: 0, token: "chef", entries: [] };

test("a first-night Ravenkeeper reading is rejected on write and a stored copy requires backed-up recovery", async () => {
  const disk = memory();
  const store = createIntelNotebookStorage(disk);
  const invalid: Notebook = {
    ...book,
    entries: [
      {
        id: "raven",
        kind: "night",
        actor: 2,
        round: 1,
        recordedRound: 6,
        role: "ravenkeeper",
        targets: [4],
        result: "chef",
        note: "late report",
        source: "reported",
      },
    ],
  };
  assert.deepEqual(await store.write(0, invalid), { ok: false, error: "invalid" });
  assert.equal(disk.getItem(INTEL_NOTEBOOK_KEY), null);
  const raw = JSON.stringify({ revision: 3, notebook: invalid }, null, 2);
  disk.setItem(INTEL_NOTEBOOK_KEY, raw);
  assert.deepEqual(store.read(), { ok: false, error: "invalid" });
  assert.deepEqual(await store.write(3, book), { ok: false, error: "invalid" });
  assert.equal(disk.getItem(INTEL_NOTEBOOK_KEY), raw);
  const recovered = await store.recover();
  assert.ok(recovered.ok);
  assert.equal(recovered.notebook, null);
  assert.deepEqual(
    [...disk.data]
      .filter(([k]) => k.startsWith(INTEL_NOTEBOOK_KEY + ".broken."))
      .map(([, value]) => value),
    [raw],
  );
  const corrected = { ...invalid, entries: [{ ...invalid.entries[0]!, round: 2 }] };
  assert.ok((await store.write(recovered.revision, corrected)).ok);
  assert.deepEqual(store.read(), {
    ok: true,
    revision: recovered.revision + 1,
    notebook: corrected,
  });
});

function memory() {
  const data = new Map<string, string>([["pg.game.v4", "private host save"]]);
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, text: string) => {
      data.set(key, text);
    },
  };
}

test("confirmed recovery backs up the exact damaged bytes and starts a fresh writable notebook", async () => {
  const disk = memory();
  disk.setItem(INTEL_NOTEBOOK_KEY, "broken\nbytes");
  const store = createIntelNotebookStorage(disk);
  assert.deepEqual(store.read(), { ok: false, error: "invalid" });
  const recovered = await store.recover();
  assert.ok(recovered.ok);
  assert.equal(recovered.notebook, null);
  assert.deepEqual(store.read(), recovered);
  assert.equal(
    [...disk.data.entries()].filter(([k]) => k.startsWith(INTEL_NOTEBOOK_KEY + ".broken.")).length,
    1,
  );
  assert.ok([...disk.data.values()].includes("broken\nbytes"));
  assert.ok((await store.write(recovered.revision, book)).ok);
});

test("recovery preserves concurrent repairs and declines changed corrupt bytes and failed backups", async () => {
  const disk = memory();
  const store = createIntelNotebookStorage(disk);
  disk.setItem(INTEL_NOTEBOOK_KEY, "bad-1");
  assert.ok(!store.read().ok);
  disk.setItem(INTEL_NOTEBOOK_KEY, "bad-2");
  assert.deepEqual(await store.recover(), { ok: false, error: "invalid" });
  assert.equal(disk.getItem(INTEL_NOTEBOOK_KEY), "bad-2");
  const fail = createIntelNotebookStorage({
    getItem: disk.getItem,
    setItem() {
      throw Error("quota");
    },
  });
  assert.ok(!fail.read().ok);
  assert.deepEqual(await fail.recover(), { ok: false, error: "unavailable" });
  assert.equal(disk.getItem(INTEL_NOTEBOOK_KEY), "bad-2");
  disk.setItem(INTEL_NOTEBOOK_KEY, JSON.stringify({ revision: 4, notebook: book }));
  assert.deepEqual(await store.recover(), { ok: true, revision: 4, notebook: book });
  assert.equal(disk.data.size, 2);
});
test("a notebook reload restores the written revision and stale writers preserve the saved clues and host game", async () => {
  const disk = memory(),
    a = createIntelNotebookStorage(disk),
    b = createIntelNotebookStorage(disk);
  assert.deepEqual(a.read(), { ok: true, notebook: null, revision: 0 });
  const outcomes = await Promise.all([a.write(0, book), b.write(0, { ...book, token: "monk" })]);
  assert.deepEqual(outcomes, [
    { ok: true, revision: 1 },
    { ok: false, error: "stale" },
  ]);
  assert.deepEqual(b.read(), { ok: true, notebook: book, revision: 1 });
  assert.deepEqual([...disk.data.keys()].sort(), ["pg.game.v4", INTEL_NOTEBOOK_KEY].sort());
  assert.equal(disk.getItem("pg.game.v4"), "private host save");
});
test("a storage failure or damaged notebook is visible and keeps the previous data intact", async () => {
  const disk = memory();
  const writer = createIntelNotebookStorage(disk);
  assert.ok((await writer.write(0, book)).ok);
  const raw = disk.getItem(INTEL_NOTEBOOK_KEY);
  const full = createIntelNotebookStorage({
    getItem: disk.getItem,
    setItem() {
      throw Error("quota");
    },
  });
  assert.deepEqual(await full.write(1, { ...book, token: "imp" }), {
    ok: false,
    error: "unavailable",
  });
  assert.equal(disk.getItem(INTEL_NOTEBOOK_KEY), raw);
  disk.setItem(INTEL_NOTEBOOK_KEY, "broken");
  assert.deepEqual(writer.read(), { ok: false, error: "invalid" });
  assert.deepEqual(await writer.write(0, book), { ok: false, error: "invalid" });
  assert.equal(disk.getItem(INTEL_NOTEBOOK_KEY), "broken");
});
