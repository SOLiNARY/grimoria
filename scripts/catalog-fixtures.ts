#!/usr/bin/env node
// Setup and catalog conformance fixtures.
//
// Runs the real TypeScript helpers over the committed script definitions and
// seeded inputs, then records the oracle output for the Rust port in
// `crates/grimoria-domain/src/catalog.rs`. Every random helper receives an
// explicit recorded RNG stream, so the fixture is reproducible and the Rust
// port never needs an ambient generator.
//
// Usage: node scripts/catalog-fixtures.ts

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  HOST_CHOICE_CASES,
  HOST_CHOICE_REASONS,
  caseForStep,
  describeRegistrations,
  givenIsLegal,
  legalRegistrations,
  registrationError,
} from "../src/core/engine/host-choice.ts";
import { COMMAND_STATUS } from "../src/core/engine/commands.ts";
import { MADNESS_PENALTIES } from "../src/core/engine/sv.ts";
import { orderedScriptRoles } from "../src/core/model/night-order.ts";
import {
  bagMechanics,
  deriveBagExtras,
  officialPreset,
  presetBag,
  type PresetBag,
} from "../src/core/model/presets.ts";
import {
  ALL_ROLES,
  BMR_ALL,
  SNV_ALL,
  bagErrors,
  bluffCandidates,
  isBmrScript,
  isManualScript,
  isMixedEdition,
  isSnvScript,
  randomBag,
  requiredBluffs,
  roleLabel,
  swapBagRole,
  swapCandidates,
  type SwappableBag,
} from "../src/core/model/rules.ts";
import {
  badMoonRisingScript,
  sectsAndVioletsScript,
  troubleBrewingScript,
} from "../src/core/model/scripts.ts";
import { hasAbility, hasTrueAbility } from "../src/core/model/state.ts";
import { roleSupportEntries, scriptSupport } from "../src/core/model/support.ts";
import type { GameState, RoleId, Script } from "../src/core/model/types.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type Case = {
  id: string;
  name: string;
  args: Record<string, unknown>;
  expected: unknown;
  state?: GameState | Record<string, unknown>;
};

const cases: Case[] = [];
let nextId = 0;

function add(
  name: string,
  args: Record<string, unknown>,
  expected: unknown,
  state?: GameState | Record<string, unknown>,
) {
  nextId += 1;
  cases.push({ id: `${name}-${nextId}`, name, args, expected, ...(state ? { state } : {}) });
}

function recordedRng(seed: number): { next: () => number; used: number[] } {
  let value = seed >>> 0;
  const used: number[] = [];
  return {
    next: () => {
      value = (value + 0x6d2b79f5) >>> 0;
      let mixed = Math.imul(value ^ (value >>> 15), 1 | value);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
      const result = ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
      used.push(result);
      return result;
    },
    used,
  };
}

function withRng<T>(seed: number, run: (rng: () => number) => T): { expected: T; rng: number[] } {
  const stream = recordedRng(seed);
  const expected = run(stream.next);
  return { expected, rng: stream.used };
}

const SCRIPTS: Record<"tb" | "bmr" | "snv", Script> = {
  tb: troubleBrewingScript(),
  bmr: badMoonRisingScript(),
  snv: sectsAndVioletsScript(),
};

const MIXED: Script = {
  id: "custom-mixed",
  name: "Mixed",
  edition: "custom",
  source: "file",
  roles: ["washerwoman", "chambermaid", "clockmaker", "imp", "po"],
};

const MANUAL: Script = {
  id: "custom-manual",
  name: "Manual",
  edition: "custom",
  source: "file",
  manualOnly: true,
  roles: ["washerwoman", "chambermaid", "clockmaker", "imp", "po"],
};

const POOLS: Record<"tb" | "bmr" | "snv", RoleId[]> = {
  tb: ALL_ROLES,
  bmr: BMR_ALL,
  snv: SNV_ALL,
};

// --- Constants -------------------------------------------------------------

add("COMMAND_STATUS", {}, COMMAND_STATUS);
add("HOST_CHOICE_CASES", {}, HOST_CHOICE_CASES);
add("HOST_CHOICE_REASONS", {}, HOST_CHOICE_REASONS);
add("MADNESS_PENALTIES", {}, MADNESS_PENALTIES);

for (const roleId of [...ALL_ROLES, ...BMR_ALL, ...SNV_ALL, "notarole", "", null]) {
  add("roleLabel", { roleId }, roleLabel(roleId));
}

const bagErrorCases: Array<[string, Record<string, unknown>]> = [
  [
    "tb-outside-bmr",
    {
      count: 5,
      roles: ["chef", "empath", "fortuneteller", "poisoner", "imp"],
      pool: BMR_ALL,
    },
  ],
  [
    "bmr-outside-tb",
    {
      count: 5,
      roles: ["chambermaid", "innkeeper", "fool", "devilsadvocate", "pukka"],
      pool: ALL_ROLES,
    },
  ],
  [
    "snv-outside-tb",
    {
      count: 5,
      roles: ["clockmaker", "dreamer", "seamstress", "witch", "nodashii"],
      pool: ALL_ROLES,
    },
  ],
  [
    "tb-bluffs-team",
    {
      count: 7,
      pool: ALL_ROLES,
      roles: ["chef", "empath", "fortuneteller", "undertaker", "washerwoman", "poisoner", "imp"],
      bluffs: ["imp", "poisoner", "baron"],
    },
  ],
  [
    "tb-bluffs-inplay",
    {
      count: 7,
      pool: ALL_ROLES,
      roles: ["chef", "empath", "fortuneteller", "undertaker", "washerwoman", "poisoner", "imp"],
      bluffs: ["chef", "empath", "fortuneteller"],
    },
  ],
  [
    "tb-bluffs-drunk",
    {
      count: 8,
      pool: ALL_ROLES,
      roles: [
        "chef",
        "empath",
        "fortuneteller",
        "undertaker",
        "washerwoman",
        "butler",
        "poisoner",
        "imp",
      ],
      bluffs: ["chef", "baron", "imp"],
    },
  ],
  [
    "bmr-bluffs-lunatic",
    {
      count: 8,
      pool: BMR_ALL,
      roles: [
        "chambermaid",
        "innkeeper",
        "fool",
        "grandmother",
        "sailor",
        "tinker",
        "devilsadvocate",
        "pukka",
      ],
      bluffs: ["pukka", "goon", "tinker"],
      lunaticShownId: "pukka",
    },
  ],
];
for (const [label, input] of bagErrorCases) {
  add("bagErrors", { label, ...input }, bagErrors(input as never));
}

// --- Script predicates -----------------------------------------------------

for (const script of Object.values({ ...SCRIPTS, mixed: MIXED, manual: MANUAL })) {
  add("isBmrScript", { script }, isBmrScript(script));
  add("isSnvScript", { script }, isSnvScript(script));
  add("isManualScript", { script }, isManualScript(script));
}
add("isManualScript", { script: null }, isManualScript(null));
add("isMixedEdition", { roles: [...ALL_ROLES, "po"] }, isMixedEdition([...ALL_ROLES, "po"]));
add("isMixedEdition", { roles: ALL_ROLES }, isMixedEdition(ALL_ROLES));
add("isMixedEdition", { roles: [] }, isMixedEdition([]));

for (const script of Object.values(SCRIPTS)) {
  for (const night of [1, 2]) {
    add(
      "orderedScriptRoles",
      { roles: script.roles, night },
      orderedScriptRoles(script.roles, night),
    );
  }
}

// --- Bag helpers -----------------------------------------------------------

for (const count of [5, 6, 7, 10, 15]) {
  add("requiredBluffs", { count }, requiredBluffs(count));
}

const tbEight = presetBag("tb", 8, 0)!;
const bmrEight = presetBag("bmr", 8, 0)!;
const snvEight = presetBag("snv", 8, 0)!;

for (const [poolId, pool] of Object.entries(POOLS)) {
  for (const count of [5, 8]) {
    const roles = presetBag(poolId, count, 0)!.roles;
    for (const recipient of ["demon", "lunatic"] as const) {
      add(
        "bluffCandidates",
        { pool, roles, drunkShownId: "chef", recipient },
        bluffCandidates({ pool, roles, drunkShownId: "chef", recipient }),
      );
    }
  }
}

for (const [count, bag] of [
  [8, tbEight],
  [10, bmrEight],
  [12, snvEight],
] as const) {
  for (const from of bag.roles) {
    const candidates = swapCandidates({ count, roles: bag.roles, pool: POOLS.tb, from });
    if (candidates.length) {
      add(
        "swapCandidates",
        { count, roles: bag.roles, pool: POOLS.tb, from, godfatherOutsider: 1 },
        candidates,
      );
    }
  }
}
add(
  "swapCandidates",
  { count: 8, roles: tbEight.roles, pool: ALL_ROLES, from: "imp", godfatherOutsider: -1 },
  swapCandidates({
    count: 8,
    roles: tbEight.roles,
    pool: ALL_ROLES,
    from: "imp",
    godfatherOutsider: -1,
  }),
);

for (const [count, bag, pool] of [
  [8, tbEight, ALL_ROLES],
  [10, bmrEight, BMR_ALL],
  [12, snvEight, SNV_ALL],
] as const) {
  add(
    "deriveBagExtras",
    { count, roles: bag.roles, pool },
    deriveBagExtras(count, bag.roles, pool),
  );
}

for (const scriptId of ["tb", "bmr", "snv"] as const) {
  for (let count = 5; count <= 15; count += 1) {
    for (let variant = 0; variant < 3; variant += 1) {
      add("presetBag", { scriptId, count, variant }, presetBag(scriptId, count, variant));
    }
  }
}
for (const [scriptId, count, variant] of [
  ["tb", 7, 2],
  ["bmr", 11, 1],
  ["snv", 14, 0],
] as const) {
  add("officialPreset", { scriptId, count, variant }, officialPreset(scriptId, count, variant));
}

for (const roles of [
  tbEight.roles,
  bmrEight.roles,
  snvEight.roles,
  ["chef", "empath", "poisoner", "imp", "washerwoman"],
] as RoleId[][]) {
  add("bagMechanics", { roles }, bagMechanics(roles));
}

type RandomInput = [string, number, number, RoleId[], { godfatherOutsider?: 1 | -1 }];
const randomInputs: RandomInput[] = [
  ["tb-5", 5, 0x1234, ALL_ROLES, {}],
  ["tb-8", 8, 0xbeef, ALL_ROLES, {}],
  ["tb-10", 10, 0x51ed, ALL_ROLES, {}],
  ["tb-godfather-minus", 10, 0x77aa, ALL_ROLES, { godfatherOutsider: -1 }],
  ["bmr-7", 7, 0x2bad, BMR_ALL, {}],
  ["bmr-12", 12, 0x900d, BMR_ALL, {}],
  ["snv-6", 6, 0x0dd, SNV_ALL, {}],
  ["snv-13", 13, 0xfeed, SNV_ALL, {}],
];
for (const [label, count, seed, pool, options] of randomInputs) {
  const { expected, rng } = withRng(seed, (random) => randomBag(count, random, pool, options));
  add("randomBag", { label, count, rng, pool, options }, expected);
}

function swappable(bag: PresetBag, count: number): SwappableBag {
  return {
    count,
    roles: bag.roles,
    bluffs: bag.bluffs,
    drunkShownId: bag.drunkShownId,
    lunaticShownId: bag.lunaticShownId,
    lunaticShownExplicit: bag.lunaticShownExplicit,
    lunaticBluffs: bag.lunaticBluffs,
    evilTwinGoodId: bag.evilTwinGoodId,
    godfatherOutsider: 1,
  };
}

for (const [count, bag, pool] of [
  [8, tbEight, ALL_ROLES],
  [10, bmrEight, BMR_ALL],
  [12, snvEight, SNV_ALL],
] as const) {
  const swappableBag = swappable(bag, count);
  for (const from of bag.roles) {
    const candidates = swapCandidates({
      count,
      roles: bag.roles,
      pool,
      from,
      godfatherOutsider: 1,
    });
    const to = candidates[0];
    if (!to) continue;
    const { expected, rng } = withRng(0xc0ffee + count, (random) =>
      swapBagRole(swappableBag, from, to, pool, random),
    );
    add("swapBagRole", { bag: swappableBag, from, to, pool, rng }, expected);
  }
}

// --- Support ---------------------------------------------------------------

const supportPools: Array<[string, RoleId[]]> = [
  ["tb", ALL_ROLES],
  ["bmr", BMR_ALL],
  ["snv", SNV_ALL],
  ["mixed", [...ALL_ROLES, "po"]],
  ["unknown", ["chef", "notarole"]],
  ["jinx", ["recluse", "sage", "chef"]],
];
for (const [label, roles] of supportPools) {
  add("scriptSupport", { label, roles }, scriptSupport(roles));
}
for (const [label, roles] of [
  ["tb", ALL_ROLES],
  ["mixed", ["chef", "goon", "lunatic", "tinker", "pacifist", "mastermind"]],
  ["unknown", ["notarole"]],
] as const) {
  add("roleSupportEntries", { label, roles }, roleSupportEntries(roles));
}

// --- Host choice helpers ---------------------------------------------------

for (const roleId of ["spy", "recluse", "chef", null]) {
  add("legalRegistrations", { roleId }, legalRegistrations(roleId));
}

const step = (roleId: RoleId) => ({ key: `${roleId}-night`, kind: "night", roleId }) as never;
const infoCases = [
  { roleId: "flowergirl" as RoleId, info: null, version: undefined },
  { roleId: "towncrier" as RoleId, info: null, version: undefined },
  { roleId: "dreamer" as RoleId, info: null, version: "tb-bmr-snv-2026-11-18" },
  { roleId: "sage" as RoleId, info: null, version: "tb-bmr-snv-2026-11-17.4" },
  {
    roleId: "empath" as RoleId,
    info: { impaired: false, falsifiedSuffix: false },
    version: undefined,
  },
  {
    roleId: "empath" as RoleId,
    info: { impaired: false, falsifiedSuffix: true },
    version: undefined,
  },
  { roleId: "empath" as RoleId, info: { impaired: true }, version: undefined },
  { roleId: "empath" as RoleId, info: null, version: undefined },
];
for (const entry of infoCases) {
  add(
    "caseForStep",
    { step: step(entry.roleId), info: entry.info, version: entry.version },
    caseForStep(step(entry.roleId), entry.info, entry.version),
  );
}

const players = {
  p1: { id: "p1", name: "Аня", seat: 1, roleId: "washerwoman", alive: true },
  p2: { id: "p2", name: "", seat: 2, roleId: "chef", alive: true },
  p3: { id: "p3", name: "Боря", seat: 3, roleId: "spy", alive: true },
  p4: { id: "p4", name: "Вера", seat: 4, roleId: "recluse", alive: true },
};
const baseState = {
  v: 4,
  phase: "night",
  night: { number: 1, queue: [] },
  day: { number: 1 },
  effects: [],
  players,
} as unknown as GameState;

const registrations = { p3: "good", p4: "evil" };
add(
  "describeRegistrations",
  { state: baseState, registrations },
  describeRegistrations(baseState, registrations),
);
add(
  "describeRegistrations",
  { state: baseState, registrations: {} },
  describeRegistrations(baseState, {}),
);
add(
  "describeRegistrations",
  { state: baseState, registrations: null },
  describeRegistrations(baseState, null),
);

for (const [label, values] of [
  ["spy-good", { p3: "good" }],
  ["recluse-demon", { p4: "demon" }],
  ["chef", { p2: "good" }],
  ["unknown-player", { nope: "good" }],
  ["bad-value", { p3: "evil" }],
  ["empty", {}],
] as const) {
  add(
    "registrationError",
    { label, state: baseState, registrations: values },
    registrationError(baseState, values),
  );
}

const legalInfoCases: Array<[string, unknown, unknown, string | undefined]> = [
  ["null-info", null, { value: 1 }, undefined],
  ["no-choice", { kind: "character", needsChoice: false }, null, undefined],
  [
    "one-of-two-zero",
    { kind: "one-of-two", needsChoice: true, options: ["zero"] },
    { zero: true },
    "tb-bmr-snv-2026-11-20.1",
  ],
  [
    "one-of-two-prepared",
    {
      kind: "one-of-two",
      needsChoice: false,
      roleId: "chef",
      pair: ["p1", "p2"],
      options: ["chef|p1|p2"],
    },
    { roleId: "chef", pair: ["p2", "p1"] },
    "tb-bmr-snv-2026-11-20.1",
  ],
  [
    "one-of-two-prepared-wrong-role",
    {
      kind: "one-of-two",
      needsChoice: false,
      roleId: "chef",
      pair: ["p1", "p2"],
    },
    { roleId: "empath", pair: ["p1", "p2"] },
    "tb-bmr-snv-2026-11-20.1",
  ],
  [
    "one-of-two-missing-pair",
    { kind: "one-of-two", needsChoice: true, options: ["chef|p1|p2"] },
    { roleId: "chef" },
    "tb-bmr-snv-2026-11-20.1",
  ],
  [
    "role-pair",
    { kind: "role-pair", needsChoice: true, options: ["chef|empath", "poisoner|imp"] },
    { pair: ["poisoner", "imp"] },
    undefined,
  ],
  ["number", { kind: "number", needsChoice: true, options: [0, 1, 2] }, { value: 2 }, undefined],
  [
    "number-bad",
    { kind: "number", needsChoice: true, options: [0, 1, 2] },
    { value: 3 },
    undefined,
  ],
  [
    "yes-no",
    { kind: "yes-no", needsChoice: true, options: [true, false] },
    { value: false },
    undefined,
  ],
  [
    "character",
    { kind: "character", needsChoice: true, options: ["chef", "empath"] },
    { roleId: "empath" },
    undefined,
  ],
  ["free-form", { kind: "text", needsChoice: true, options: [] }, { text: "да" }, undefined],
  ["missing-given", { kind: "character", needsChoice: true, options: ["chef"] }, null, undefined],
];
for (const [label, info, given, version] of legalInfoCases) {
  add(
    "givenIsLegal",
    { label, info, given, state: baseState, version },
    givenIsLegal(info as never, given as never, baseState, version),
  );
}

function abilityState(
  players: Record<string, Record<string, unknown>>,
  effects: Record<string, unknown>[] = [],
): GameState {
  return { players, effects } as unknown as GameState;
}

const abilityStates: Array<[string, GameState, string[]]> = [
  ["healthy", abilityState({ p1: { id: "p1", roleId: "chef", alive: true } }), ["chef", "spy"]],
  [
    "drunk",
    abilityState({
      p1: { id: "p1", roleId: "drunk", shownRoleId: "empath", alive: true },
    }),
    ["empath", "drunk", "chef"],
  ],
  [
    "poisoned",
    abilityState({ p1: { id: "p1", roleId: "chef", alive: true } }, [
      { id: "poison-1", kind: "poisoned", targetId: "p1", active: true },
    ]),
    ["chef"],
  ],
  ["dead", abilityState({ p1: { id: "p1", roleId: "chef", alive: false } }), ["chef"]],
  [
    "changed",
    abilityState({
      p1: { id: "p1", roleId: "spy", alive: true, used: { philosopherAbility: "chef" } },
    }),
    ["chef", "spy"],
  ],
  ["missing-player", abilityState({}), ["chef"]],
];

for (const [label, state, roleIds] of abilityStates) {
  for (const roleId of roleIds) {
    const player = state.players.p1;
    add("hasAbility", { label, playerId: "p1", roleId }, hasAbility(player, roleId), state);
    add("hasTrueAbility", { label, playerId: "p1", roleId }, hasTrueAbility(player, roleId), state);
  }
}

const fixture = { source: "scripts/catalog-fixtures.ts", cases };
mkdirSync(resolve(ROOT, "fixtures/conformance"), { recursive: true });
writeFileSync(
  resolve(ROOT, "fixtures/conformance/catalog-cases.json"),
  JSON.stringify(fixture, null, 2) + "\n",
);
console.log(`wrote ${cases.length} catalog cases`);
