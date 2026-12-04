import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BMR_ALL, SNV_ALL, ALL_ROLES, SUPPORTED_ROLES } from "./rules.ts";
import { SUPPORTED_RULESET_VERSIONS } from "../engine/index.ts";
import { JINX_PAIRS, JINX_RESOURCES_VERSION, jinxFor, scriptJinxes } from "./jinxes.ts";
import { KNOWN_CHARACTER_IDS } from "./known-characters.ts";
import { interactionFor } from "./interactions.ts";
import { scriptCompatibility } from "./script-definition.ts";
import {
  ROLE_SUPPORT,
  SUPPORT_LEVELS,
  SUPPORT_STORYTELLER,
  SUPPORT_UNSUPPORTED,
  SUPPORT_VERIFIED,
  roleSupport,
  roleSupportEntries,
  scriptSupport,
} from "./support.ts";
import { roleModule } from "../roles/registry.ts";
import type { SupportLevel } from "./role-ids.ts";
import type { RoleId } from "./types.ts";

type JinxSnapshot = {
  committed: string;
  jinxes: Array<{ id: string; jinx?: Array<{ id: string; reason: string }> }>;
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const OFFICIAL_ROSTER = JSON.parse(
  readFileSync(join(ROOT, "docs/official/roles.json"), "utf8"),
) as Array<{ id: string }>;
const OFFICIAL_ROSTER_IDS = OFFICIAL_ROSTER.map((entry) => entry.id);
const JINX_SNAPSHOT = JSON.parse(
  readFileSync(join(ROOT, "docs/official/jinxes.json"), "utf8"),
) as JinxSnapshot;
const OFFICIAL_REASONS = new Map<string, string>(
  JINX_SNAPSHOT.jinxes.flatMap((entry) =>
    (entry.jinx ?? []).map((jinx): [string, string] => [
      [entry.id, jinx.id].sort().join("+"),
      jinx.reason,
    ]),
  ),
);
const MATRIX_STATUSES = new Set([
  "verified",
  "implemented-unverified",
  "host-choice",
  "unsupported",
]);
// The status legend itself uses backticked words as its first column.
const MATRIX_LEGEND_ROWS = new Set(["verified", "unsupported"]);

const readMatrixLevels = (): Map<RoleId, SupportLevel> => {
  const lines = readFileSync(join(ROOT, "docs/rules-matrix.md"), "utf8").split("\n");
  const statuses = new Map<RoleId, string[]>();
  for (const line of lines) {
    const match = /^\|\s*`([a-z]+)`\s/.exec(line);
    if (!match || MATRIX_LEGEND_ROWS.has(match[1]!)) continue;
    const cells = line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|");
    const status = cells.at(-1)!.trim();
    assert.ok(MATRIX_STATUSES.has(status), match[1]! + " has an unknown matrix status: " + status);
    const list = statuses.get(match[1]!) ?? [];
    list.push(status);
    statuses.set(match[1]!, list);
  }
  const levels = new Map<RoleId, SupportLevel>();
  for (const [id, list] of statuses) {
    const level = list.includes("unsupported")
      ? "unsupported"
      : list.includes("host-choice") || list.includes("implemented-unverified")
        ? "requires-storyteller-choice"
        : "verified";
    levels.set(id, level);
  }
  return levels;
};

test("every supported role has an explicit support level that matches the rules matrix (SYS-SCRIPTS-07)", () => {
  const matrix = readMatrixLevels();
  assert.equal(SUPPORTED_ROLES.length, 72);
  for (const id of SUPPORTED_ROLES) {
    assert.ok(SUPPORT_LEVELS.includes(ROLE_SUPPORT[id]), id + " has no support level");
    assert.equal(ROLE_SUPPORT[id], matrix.get(id), id + " disagrees with the rules matrix");
  }
  assert.equal(Object.keys(ROLE_SUPPORT).length, SUPPORTED_ROLES.length);
});

test("the three support levels name exactly the roles the matrix records", () => {
  const byLevel = (level: SupportLevel) =>
    SUPPORTED_ROLES.filter((id) => ROLE_SUPPORT[id] === level);
  assert.equal(byLevel("verified").length, 58);
  assert.deepEqual(byLevel("requires-storyteller-choice").sort(), [
    "artist",
    "cerenovus",
    "chambermaid",
    "chef",
    "dreamer",
    "empath",
    "eviltwin",
    "mathematician",
    "mutant",
    "pacifist",
    "pukka",
    "savant",
    "tinker",
    "vortox",
  ]);
  assert.deepEqual(byLevel("unsupported").sort(), []);
});

test("the three support lists partition the supported roles without duplicates", () => {
  const listed = [...SUPPORT_VERIFIED, ...SUPPORT_STORYTELLER, ...SUPPORT_UNSUPPORTED];
  assert.equal(new Set(listed).size, listed.length, "a support list repeats a role");
  assert.equal(listed.length, SUPPORTED_ROLES.length, "the lists do not cover all roles");
  assert.deepEqual([...listed].sort(), [...SUPPORTED_ROLES].sort());
});

test("an unknown character is an explicit unsupported result, not a silent fallback", () => {
  const unknown = roleSupport("notarole");
  assert.equal(unknown.level, "unsupported");
  assert.equal(unknown.status, "unknown");
  assert.match(unknown.reason, /unknown character/i);
  assert.equal(roleSupport("imp").level, "verified");
  assert.equal(roleSupport("imp").status, "implemented");
  assert.equal(roleSupport("goon").level, "verified");
  assert.equal(roleSupport("artist").level, "requires-storyteller-choice");
});

test("the status split ignores the object prototype", () => {
  for (const id of ["constructor", "__proto__", "toString"]) {
    const verdict = roleSupport(id);
    assert.equal(verdict.level, "unsupported", id);
    assert.equal(verdict.status, "unknown", id);
    assert.equal(verdict.reason, "unknown character", id);
  }
  const support = scriptSupport(["__proto__"]);
  assert.equal(support.level, "unsupported");
  assert.deepEqual(support.unknown, ["__proto__"]);
  assert.deepEqual(support.knownUnsupported, []);
});

test("a hostile id cannot resolve a prototype member from the registry or the support map", () => {
  assert.equal(roleModule("__proto__"), null);
  assert.equal(roleModule("constructor"), null);
  const support = scriptSupport(["__proto__"]);
  assert.ok(Object.hasOwn(support.roles, "__proto__"));
  assert.equal(support.roles["__proto__"], "unsupported");
});

test("an official character this build does not implement is known-unsupported", () => {
  const kazali = roleSupport("kazali");
  assert.equal(kazali.level, "unsupported");
  assert.equal(kazali.status, "known-unsupported");
  assert.equal(kazali.reason, "known official character that this build does not implement");
  assert.equal(roleSupport("notarole").status, "unknown");
  assert.equal(roleSupport("imp").status, "implemented");

  const support = scriptSupport(["kazali"]);
  assert.deepEqual(support.knownUnsupported, ["kazali"]);
  assert.deepEqual(support.unknown, []);
  assert.equal(support.roles.kazali, "unsupported");
  assert.equal(support.counts.unsupported, 1);
  assert.equal(support.level, "unsupported");
});

test("the known roster module equals the official ids in snapshot order", () => {
  assert.equal(KNOWN_CHARACTER_IDS.length, 181);
  assert.deepEqual([...KNOWN_CHARACTER_IDS], OFFICIAL_ROSTER_IDS);
});

test("a script reports the three support levels instead of claiming full support", () => {
  const tb = scriptSupport(ALL_ROLES);
  assert.equal(tb.level, "requires-storyteller-choice");
  assert.equal(tb.counts.verified, 20);
  assert.equal(tb.counts["requires-storyteller-choice"], 2);
  assert.equal(tb.counts.unsupported, 0);

  const bmr = scriptSupport(BMR_ALL);
  assert.equal(bmr.level, "requires-storyteller-choice");
  assert.equal(bmr.counts.verified, 21);
  assert.equal(bmr.counts.unsupported, 0);
  assert.equal(bmr.counts["requires-storyteller-choice"], 4);

  const snv = scriptSupport(SNV_ALL);
  assert.equal(snv.level, "requires-storyteller-choice");
  assert.equal(snv.counts.unsupported, 0);
  assert.equal(snv.counts["requires-storyteller-choice"], 8);
  assert.equal(snv.counts.verified, 17);

  const tinker = scriptSupport(["chef", "tinker", "poisoner", "imp"]);
  assert.equal(tinker.level, "requires-storyteller-choice");
  assert.equal(tinker.counts["requires-storyteller-choice"], 2);

  const unknown = scriptSupport(["chef", "notarole"]);
  assert.equal(unknown.level, "unsupported");
  assert.deepEqual(unknown.unknown, ["notarole"]);

  const mixed = scriptSupport(["chef", "goon"]);
  assert.equal(mixed.roles.chef, "requires-storyteller-choice");
  assert.equal(mixed.roles.goon, "verified");
});

test("every character has a screen support entry, so no manual fallback is silent", () => {
  const expected = {
    verified: "verified",
    "requires-storyteller-choice": "host-choice",
    unsupported: "unsupported",
  };
  for (const id of SUPPORTED_ROLES) {
    const entries = roleSupportEntries([id]);
    assert.equal(entries.length, 1, id + " has no support entry");
    assert.equal(entries[0].status, expected[ROLE_SUPPORT[id]], id + " has a wrong status");
    assert.match(entries[0].detail, /^roleSupport\./);
  }
  const unknown = roleSupportEntries(["notarole"]);
  assert.deepEqual(unknown, [
    { roleId: "notarole", status: "unsupported", detail: "roleSupport.detail.unsupported" },
  ]);
  assert.equal(roleSupportEntries(BMR_ALL).length, BMR_ALL.length);
  assert.equal(roleSupportEntries(SNV_ALL).length, SNV_ALL.length);
  assert.deepEqual(
    roleSupportEntries(["empath"]).map((entry) => entry.status),
    ["host-choice"],
    "the unasserted Empath count must not be presented as automated",
  );
});

test("the jinx table is versioned and every applicable pair has a source and a reason (SYS-SCRIPTS-08)", () => {
  assert.equal(JINX_SNAPSHOT.committed, JINX_RESOURCES_VERSION);
  assert.equal(JINX_PAIRS.length, 7);
  const expected = new Set();
  for (const entry of JINX_SNAPSHOT.jinxes) {
    for (const jinx of entry.jinx ?? []) {
      if (!SUPPORTED_ROLES.includes(entry.id) || !SUPPORTED_ROLES.includes(jinx.id)) continue;
      expected.add([entry.id, jinx.id].sort().join("+"));
    }
  }
  const seen = new Set();
  for (const pair of JINX_PAIRS) {
    const key = [...pair.roles].sort().join("+");
    assert.equal(seen.has(key), false, key + " is duplicated");
    seen.add(key);
    assert.equal(expected.has(key), true, key + " is not an official pair");
    assert.ok(pair.reason.length > 10, key + " has no reason");
    assert.match(pair.source, /^docs\/official\/jinxes\.json#/, key + " has no versioned source");
    for (const id of pair.roles) assert.ok(SUPPORTED_ROLES.includes(id), key + " names " + id);
  }
  assert.deepEqual([...seen].sort(), [...expected].sort());
});

for (const pair of JINX_PAIRS) {
  const key = [...pair.roles].sort().join("+");
  test(`the official jinx ${pair.roles.join(" + ")} is pinned with its source`, () => {
    const entry = interactionFor(pair.roles[0], pair.roles[1]);
    assert.ok(entry, key);
    assert.equal(entry.status, "verified", key);
    assert.ok(entry.test, key);
    assert.equal(entry.reason, pair.reason, key);
    assert.equal(pair.reason, OFFICIAL_REASONS.get(key), key + " reason differs from the snapshot");
    assert.match(pair.source, /^docs\/official\/jinxes\.json#/);
  });
}

test("a jinx lookup names the pair, or the verdict marks an unknown character unsupported", () => {
  const pair = jinxFor("scarletwoman", "fanggu");
  assert.ok(pair);
  assert.deepEqual([...pair.roles].sort(), ["fanggu", "scarletwoman"]);
  assert.equal(jinxFor("imp", "chef"), null);

  assert.equal(interactionFor("fanggu", "scarletwoman")?.status, "verified");
  assert.equal(interactionFor("imp", "chef"), null);
  const unknown = scriptCompatibility({
    id: "unknown-jinx",
    name: "Unknown",
    edition: "custom",
    roles: ["notarole", "scarletwoman"],
  });
  assert.equal(unknown.level, "unsupported");
  assert.deepEqual(unknown.unknown, ["notarole"]);
});

test("a script lists the jinxes its pooled roles can trigger", () => {
  assert.deepEqual(scriptJinxes(ALL_ROLES), []);
  const mixed = scriptJinxes(["fanggu", "scarletwoman", "chef"]);
  assert.equal(mixed.length, 1);
  assert.deepEqual([...mixed[0].roles].sort(), ["fanggu", "scarletwoman"]);
  assert.equal(scriptSupport(["fanggu", "scarletwoman"]).level, "verified");
  assert.equal(scriptSupport(["fanggu", "scarletwoman"]).jinxes.length, 1);
});

test("an unsupported ruleset version stays outside the accepted set", () => {
  assert.equal(SUPPORTED_RULESET_VERSIONS.has("future-ruleset-9"), false);
});
