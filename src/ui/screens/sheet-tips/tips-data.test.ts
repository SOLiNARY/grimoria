import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

interface TipItem {
  text: string;
  subs?: string[];
}

interface RoleTips {
  main: string;
  play: TipItem[];
  bluff: TipItem[];
}

const load = (file: string): Record<string, RoleTips> =>
  JSON.parse(
    readFileSync(new URL(`../../../../public/assets/data/${file}`, import.meta.url), "utf8"),
  ).roles;

// The sheet opens one role's advice; the page keys on the same shape the
// generator writes, so a missing role or a dropped nested bullet must fail.
test("the Russian tips mirror every role, tip and nested bullet of the English set", () => {
  const en = load("tips.json");
  const ru = load("tips.ru.json");
  assert.deepEqual(Object.keys(ru).sort(), Object.keys(en).sort());
  for (const [id, source] of Object.entries(en)) {
    const copy = ru[id]!;
    assert.ok(source.main.length > 10, `${id} main`);
    assert.ok(copy.main.length > 10, `${id} translated main`);
    assert.equal(copy.play.length, source.play.length, `${id} play`);
    assert.equal(copy.bluff.length, source.bluff.length, `${id} bluff`);
    for (const kind of ["play", "bluff"] as const)
      for (const [at, item] of source[kind].entries())
        assert.equal(
          copy[kind][at]!.subs?.length ?? 0,
          item.subs?.length ?? 0,
          `${id} ${kind}[${at}] nested bullets`,
        );
  }
});

test("the lead tip is not repeated among the other tips", () => {
  for (const file of ["tips.json", "tips.ru.json"]) {
    for (const [id, entry] of Object.entries(load(file)))
      assert.ok(!entry.play.some((item) => item.text === entry.main), `${file} ${id}`);
  }
});

test("the advice covers all 72 supported characters", () => {
  const en = load("tips.json");
  assert.equal(Object.keys(en).length, 72);
  for (const [id, entry] of Object.entries(en))
    assert.ok(entry.play.length + entry.bluff.length > 0, id);
});
