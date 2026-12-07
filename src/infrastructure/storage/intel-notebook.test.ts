import assert from "node:assert/strict";
import test from "node:test";
import { createIntelNotebookStorage, INTEL_NOTEBOOK_KEY } from "./intel-notebook.ts";
import type { Notebook } from "../../application/intel/model.ts";

const book: Notebook = { seats: ["A", "B", "C", "D", "E"], self: 0, token: "chef", entries: [] };

test("an old first-night Ravenkeeper entry survives reload and unrelated saves without admitting new invalid reads", async () => {
  const disk = memory(),
    store = createIntelNotebookStorage(disk);
  const legacy = {
    id: "old",
    kind: "night",
    actor: 0,
    round: 1,
    recordedRound: 6,
    role: "ravenkeeper",
    targets: [4],
    result: "chef",
    note: "word for word",
    source: "observed",
  } as const;
  const original: Notebook = {
    ...book,
    token: "ravenkeeper",
    entries: [{ ...legacy, targets: [4] }],
  };
  disk.setItem(INTEL_NOTEBOOK_KEY, JSON.stringify({ revision: 3, notebook: original }));
  assert.deepEqual(store.read(), { ok: true, revision: 3, notebook: original });
  assert.deepEqual(await store.write(3, { ...original, seats: ["Alex", "B", "C", "D", "E"] }), {
    ok: true,
    revision: 4,
  });
  const corrected: Notebook = {
    ...original,
    token: "chef",
    entries: [{ ...original.entries[0]!, source: "reported" }],
  };
  assert.deepEqual(await store.write(4, corrected), { ok: true, revision: 5 });
  for (const entry of [
    { ...corrected.entries[0]!, note: "altered" },
    { ...corrected.entries[0]!, id: "new" },
    { ...corrected.entries[0]!, targets: [2] },
  ]) {
    assert.deepEqual(await store.write(5, { ...corrected, entries: [entry] }), {
      ok: false,
      error: "invalid",
    });
  }
  assert.deepEqual(store.read(), { ok: true, revision: 5, notebook: corrected });
  assert.deepEqual(
    await store.write(5, { ...corrected, entries: [{ ...corrected.entries[0]!, round: 2 }] }),
    { ok: true, revision: 6 },
  );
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
