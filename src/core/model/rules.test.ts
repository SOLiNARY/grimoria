import test from "node:test";
import assert from "node:assert/strict";
import {
  ALL_ROLES,
  BMR_ALL,
  COMPOSITION,
  SNV_ALL,
  bagErrors,
  compositionFor,
  isBmrScript,
  isSnvScript,
  outsiderShift,
  roleLabel,
  roleTeam,
} from "./rules.ts";
import type { SetupProblem } from "./rules.ts";
import type { Script } from "./types.ts";

function script(edition: Script["edition"], roles: string[]): Script {
  return { id: "test", name: "test", edition, roles };
}

// The bag validator's problems are localized by `error.<code>`, so every
// parameterised problem carries the values the catalog interpolates. Roles
// stay role ids: the screen maps them through the catalog and never falls back
// to the Russian message. Sources: docs/rules-matrix.md, issue #171.

function problem(problems: SetupProblem[], code: string): SetupProblem {
  const found = problems.find((entry) => entry.code === code);
  assert.ok(found, `${code} missing from ${JSON.stringify(problems.map((entry) => entry.code))}`);
  return found;
}

test("bag problems carry the values the localized reason interpolates", () => {
  const size = problem(
    bagErrors({ count: 7, roles: ["chef"], bluffs: [], pool: ALL_ROLES }),
    "size",
  );
  assert.deepEqual(size.vars, { count: 1, required: 7 });

  const outside = problem(
    bagErrors({
      count: 5,
      roles: ["chef", "empath", "monk", "poisoner", "imp"],
      bluffs: [],
      pool: ["chef", "empath", "imp", "poisoner", "soldier"],
    }),
    "outside-script",
  );
  assert.deepEqual(outside.vars, { role: "monk" });

  const unknown = problem(
    bagErrors({ count: 5, roles: ["chef", "empath", "monk", "poisoner", "vanggu"], bluffs: [] }),
    "unknown",
  );
  assert.deepEqual(unknown.vars, { role: "vanggu" });

  const team = problem(
    bagErrors({
      count: 7,
      roles: ["chef", "empath", "monk", "soldier", "poisoner", "imp"],
      bluffs: [],
      pool: ALL_ROLES,
    }),
    "team-townsfolk",
  );
  assert.deepEqual(team.vars, { team: "townsfolk", count: 4, required: 5 });

  const bluffs = problem(
    bagErrors({
      count: 7,
      roles: ["chef", "empath", "monk", "soldier", "undertaker", "poisoner", "imp"],
      bluffs: [],
      pool: ALL_ROLES,
    }),
    "bluffs-count",
  );
  assert.deepEqual(bluffs.vars, { needed: 3, count: 0 });

  const inPlay = problem(
    bagErrors({
      count: 7,
      roles: ["chef", "empath", "monk", "soldier", "undertaker", "poisoner", "imp"],
      bluffs: ["chef", "mayor", "virgin"],
      pool: ALL_ROLES,
    }),
    "bluffs-inplay",
  );
  assert.deepEqual(inPlay.vars, { role: "chef" });
});

test("modifier and mask problems name the count and the shown role", () => {
  const godfather = problem(
    bagErrors({
      count: 7,
      roles: [
        "godfather",
        "chambermaid",
        "courtier",
        "exorcist",
        "clockmaker",
        "dreamer",
        "sailor",
      ],
      bluffs: ["gossip", "gambler", "grandmother"],
      pool: BMR_ALL,
      godfatherOutsider: -1,
    }),
    "godfather-minus",
  );
  assert.deepEqual(godfather.vars, { count: 7 });

  const impossible = problem(
    bagErrors({
      count: 5,
      roles: ["baron", "godfather", "fanggu", "chambermaid", "courtier"],
      bluffs: [],
      pool: [...ALL_ROLES, ...BMR_ALL, ...SNV_ALL],
    }),
    "composition-impossible",
  );
  assert.deepEqual(impossible.vars, { count: 5 });

  const drunk = problem(
    bagErrors({
      count: 6,
      roles: ["drunk", "chef", "empath", "monk", "poisoner", "imp"],
      bluffs: [],
      pool: ALL_ROLES,
      drunkShownId: "butler",
    }),
    "drunk-team",
  );
  assert.deepEqual(drunk.vars, { shown: "butler" });

  const lunatic = problem(
    bagErrors({
      count: 7,
      roles: ["lunatic", "chambermaid", "courtier", "exorcist", "clockmaker", "dreamer", "sailor"],
      bluffs: ["gossip", "gambler", "grandmother"],
      pool: BMR_ALL,
      lunaticShownId: "chambermaid",
    }),
    "lunatic-team",
  );
  assert.deepEqual(lunatic.vars, { shown: "chambermaid" });
});

const OUTSIDER_MODIFIERS = ["baron", "godfather", "fanggu", "vigormortis"] as const;

function legacyShift(roles: string[], godfatherOutsider: 1 | -1): number {
  let shift = roles.includes("baron") ? 2 : 0;
  if (roles.includes("godfather")) shift += godfatherOutsider === -1 ? -1 : 1;
  if (roles.includes("fanggu")) shift += 1;
  if (roles.includes("vigormortis")) shift -= 1;
  return shift;
}

function legacyComposition(
  count: number,
  roles: string[],
  godfatherOutsider: 1 | -1,
): { townsfolk: number; outsider: number; minion: number; demon: number } {
  const [townsfolk, baseOutsider, minion, demon] = COMPOSITION[count]!;
  let outsider = baseOutsider;
  if (roles.includes("baron")) outsider += 2;
  if (roles.includes("godfather")) outsider += godfatherOutsider === -1 ? -1 : 1;
  if (roles.includes("fanggu")) outsider += 1;
  if (roles.includes("vigormortis") && outsider > 0) outsider -= 1;
  const shift = outsider - baseOutsider;
  return { townsfolk: townsfolk - shift, outsider, minion, demon };
}

test("the outsider-count modifiers reproduce the legacy formula", () => {
  for (let mask = 0; mask < 1 << OUTSIDER_MODIFIERS.length; mask++) {
    const roles = OUTSIDER_MODIFIERS.filter((_, index) => mask & (1 << index));
    for (let count = 5; count <= 15; count++) {
      for (const godfatherOutsider of [1, -1] as const) {
        const where = `count ${count}, roles ${
          roles.join("+") || "none"
        }, godfather ${godfatherOutsider}`;
        assert.deepEqual(
          compositionFor(count, roles, godfatherOutsider),
          legacyComposition(count, roles, godfatherOutsider),
          where,
        );
        assert.equal(
          outsiderShift(roles, godfatherOutsider),
          legacyShift(roles, godfatherOutsider),
          where,
        );
      }
    }
  }
});

test("guarded rules lookups never read inherited object keys", () => {
  assert.equal(roleTeam("constructor"), null);
  assert.equal(roleLabel("constructor"), "constructor");
});

test("the composition, not the edition label, routes the night engine", () => {
  const tbRoles = ["chef", "empath", "monk", "poisoner", "imp"];

  const snvLabelTbRoles = script("snv", tbRoles);
  assert.equal(isSnvScript(snvLabelTbRoles), false);
  assert.equal(isBmrScript(snvLabelTbRoles), false);

  const tbLabelBmrRole = script("tb", ["sailor"]);
  assert.equal(isBmrScript(tbLabelBmrRole), true);

  const bmrLabelTbRoles = script("bmr", tbRoles);
  assert.equal(isBmrScript(bmrLabelTbRoles), false);

  assert.equal(isSnvScript(null), false);
  assert.equal(isBmrScript(null), false);
});
