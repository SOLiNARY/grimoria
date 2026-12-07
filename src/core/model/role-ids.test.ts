import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CHARACTERS,
  SUPPORTED_ROLE_IDS,
  type CharacterEdition,
  type CharacterTeam,
} from "./role-ids.ts";
import { BMR, SNV, TB, roleEdition, roleTeam } from "./rules.ts";

const ROLES_SNAPSHOT = new URL("../../../docs/official/roles.json", import.meta.url);
const TEAMS: readonly CharacterTeam[] = ["townsfolk", "outsider", "minion", "demon"];
const EDITIONS: readonly CharacterEdition[] = ["tb", "bmr", "snv"];

type SnapshotRole = { id: string; edition: string; team: string };

function snapshot(): SnapshotRole[] {
  return JSON.parse(readFileSync(ROLES_SNAPSHOT, "utf8")) as SnapshotRole[];
}

function supportedSnapshot(): SnapshotRole[] {
  return snapshot().filter(
    (entry) =>
      entry.team !== "traveller" &&
      (entry.edition === "tb" || entry.edition === "bmr" || entry.edition === "snv"),
  );
}

test("the supported role tuple lists every supported role once in model order", () => {
  assert.deepEqual(Object.keys(CHARACTERS), [...SUPPORTED_ROLE_IDS]);
  assert.equal(new Set(SUPPORTED_ROLE_IDS).size, SUPPORTED_ROLE_IDS.length);
});

test("the supported role tuple matches the official non-Traveller snapshot entries", () => {
  assert.deepEqual(
    [...SUPPORTED_ROLE_IDS].sort(),
    supportedSnapshot()
      .map((entry) => entry.id)
      .sort(),
  );
});

test("every character record is the one source of its team and edition", () => {
  for (const id of SUPPORTED_ROLE_IDS) {
    const record = CHARACTERS[id];
    assert.ok(TEAMS.includes(record.team), id + " team");
    assert.ok(EDITIONS.includes(record.edition), id + " edition");
    assert.equal(roleTeam(id), record.team, id);
    assert.equal(roleEdition(id), record.edition, id);
  }
  assert.equal(SUPPORTED_ROLE_IDS.length, 72);
});

test("the official snapshot team and edition agree with the registry", () => {
  const official = new Map(supportedSnapshot().map((entry) => [entry.id, entry]));
  for (const id of SUPPORTED_ROLE_IDS) {
    const entry = official.get(id);
    assert.ok(entry, id + " is in the snapshot");
    assert.equal(CHARACTERS[id].team, entry.team, id + " team");
    assert.equal(CHARACTERS[id].edition, entry.edition, id + " edition");
  }
});

test("an unknown or prototype-named id has no edition", () => {
  assert.equal(roleEdition("not-a-role"), null);
  assert.equal(roleEdition("constructor"), null);
});

test("the edition pools are derived from the registry in model order", () => {
  for (const [edition, pools] of [
    ["tb", TB],
    ["bmr", BMR],
    ["snv", SNV],
  ] as const) {
    const expected = SUPPORTED_ROLE_IDS.filter((id) => CHARACTERS[id].edition === edition);
    assert.deepEqual(
      TEAMS.flatMap((team) => pools[team]),
      expected,
      edition + " pools preserve the record order",
    );
  }
  assert.deepEqual(
    TEAMS.map((team) => TB[team].length),
    [13, 4, 4, 1],
    "Trouble Brewing composition",
  );
  assert.deepEqual(
    TEAMS.map((team) => BMR[team].length),
    [13, 4, 4, 4],
    "Bad Moon Rising composition",
  );
  assert.deepEqual(
    TEAMS.map((team) => SNV[team].length),
    [13, 4, 4, 4],
    "Sects and Violets composition",
  );
});
