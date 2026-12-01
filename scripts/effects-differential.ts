import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { effectGraph, orderCascade } from "../src/core/model/effect-graph.ts";
import {
  activeEffects,
  butlerMaster,
  effectActive,
  isImpaired,
  protectionFor,
  soldierSafe,
  mayorRedirects,
} from "../src/core/engine/effects.ts";
import { checkInvariants } from "../src/core/engine/command-state.ts";
import { applyCommand, previewCommand } from "../src/core/engine/commands.ts";
import { replay } from "../src/core/engine/replay.ts";
import {
  SUPPORTED_RULESET_VERSIONS,
  answersZeroForAnyRole,
  buildsFirstNightTinker,
  marksAnyDeathOnTinkerStep,
  marksPithagDeathsOnAnyStep,
  recordsAttackSource,
  recordsDemonAttackSource,
  recordsEvilTwinShown,
  recordsStepChoice,
  rejectsMandatorySkip,
  repeatsDemonWake,
  requiresInfoPair,
  restrictsSeatOrder,
  resurrectsOnAnyStep,
  validatesOneOfTwoAnswer,
} from "../src/core/engine/command-versions.ts";
import { safeDifference } from "./set-notes-diagnostics.ts";
import type { DeadAt, GameState } from "../src/core/model/types.ts";

const args = process.argv.slice(2);
const moduleIndex = args.indexOf("--module");
const modulePath = moduleIndex >= 0 ? args[moduleIndex + 1] : null;
assert.ok(modulePath, "usage: node scripts/effects-differential.ts --module <generated.js>");
const generated = resolve(modulePath);
writeFileSync(join(dirname(generated), "package.json"), '{"type":"commonjs"}\n');
const wasm = createRequire(import.meta.url)(generated) as {
  effect_graph: (state: string, at: string) => string;
  effect_roundtrip: (effect: string) => string;
  cascade_order: (items: string) => string;
  invariants_check: (state: string) => string;
  lifecycle_check: (state: string) => string;
  ruleset_predicates: (version: string) => string;
  set_notes_preview: (state: string, command: string, inputs: string) => string;
  set_notes_apply: (state: string, command: string, inputs: string) => string;
  set_notes_replay: (state: string) => string;
  effect_active: (state: string, effectId: string, at: string) => string;
  active_effects: (state: string, kind: string, at: string) => string;
  is_impaired: (state: string, playerId: string, at: string) => string;
  soldier_safe: (state: string, playerId: string, at: string) => string;
  mayor_redirects: (state: string, playerId: string, at: string) => string;
  butler_master: (state: string, playerId: string, at: string) => string;
  protection_for: (state: string, targetId: string, at: string) => string;
  collation_compare: (left: string, right: string) => string;
};

function compare(label: string, expected: unknown, actual: unknown) {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(safeDifference(label, expected, actual));
  }
}

function copyState<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function normalizedGraph(state: GameState, at: DeadAt) {
  const result = effectGraph(state, at);
  if (!result.ok) return result;
  return {
    ok: true,
    activePoison: [...result.activePoison].sort(),
    activeDrunk: [...result.activeDrunk].sort(),
    impaired: [...result.impaired].sort(),
  };
}

function state(effects: unknown, players: Record<string, unknown> = {}): GameState {
  return {
    v: 4,
    phase: "night",
    night: { number: 2 },
    day: {
      number: 1,
      nominations: [],
      morning: [],
      activeNominationId: null,
      execution: null,
      ended: false,
      open: false,
    },
    deaths: [],
    executions: [],
    players: {
      "1": { id: "1", roleId: "poisoner", alive: true, team: "evil" },
      "2": { id: "2", roleId: "imp", alive: true, team: "evil" },
      "3": { id: "3", roleId: "chef", alive: true, team: "good" },
      "4": { id: "4", roleId: "soldier", alive: true, team: "good" },
      ...players,
    },
    order: ["1", "2", "3", "4"],
    script: { roles: ["poisoner", "imp", "chef", "soldier"] },
    effects,
  } as unknown as GameState;
}

const at: DeadAt = { phase: "night", number: 2 };
let checks = 0;

const effectCases = [
  {
    name: "suspension",
    effects: [
      {
        id: "e1",
        kind: "poison",
        sourceId: "1",
        targetId: "3",
        start: { phase: "night", number: 1 },
        active: true,
      },
      {
        id: "e2",
        kind: "poison",
        sourceId: "2",
        targetId: "1",
        start: { phase: "night", number: 1 },
        active: true,
      },
    ],
  },
  {
    name: "future-expired-permanent-on-death",
    effects: [
      {
        id: "future",
        kind: "poison",
        sourceId: "1",
        targetId: "3",
        start: { phase: "night", number: 3 },
        active: true,
      },
      {
        id: "expired",
        kind: "poison",
        sourceId: "1",
        targetId: "3",
        start: { phase: "night", number: 1 },
        expires: { phase: "night", number: 2 },
        active: true,
      },
      {
        id: "permanent",
        kind: "poison",
        sourceId: "1",
        targetId: "4",
        start: { phase: "night", number: 1 },
        permanent: true,
        active: true,
      },
      {
        id: "death",
        kind: "drunk",
        sourceId: "2",
        targetId: "3",
        start: { phase: "night", number: 1 },
        onDeath: true,
        active: true,
      },
    ],
  },
  {
    name: "start-less-history",
    effects: [
      { id: "origin", kind: "poison", sourceId: "2", targetId: "1", active: true },
      {
        id: "later",
        kind: "poison",
        sourceId: "1",
        targetId: "3",
        start: { phase: "night", number: 2 },
        active: true,
      },
    ],
  },
  {
    name: "cycle",
    effects: [
      {
        id: "a",
        kind: "poison",
        sourceId: "1",
        targetId: "2",
        start: { phase: "night", number: 1 },
        active: true,
      },
      {
        id: "b",
        kind: "poison",
        sourceId: "2",
        targetId: "1",
        start: { phase: "night", number: 1 },
        active: true,
      },
    ],
  },
  {
    name: "protection",
    effects: [
      {
        id: "guard",
        kind: "protected",
        sourceId: "1",
        targetId: "3",
        start: { phase: "night", number: 1 },
        active: true,
      },
      {
        id: "poison",
        kind: "poison",
        sourceId: "2",
        targetId: "1",
        start: { phase: "night", number: 1 },
        active: true,
      },
    ],
  },
];

for (const effectCase of effectCases) {
  const value = state(effectCase.effects);
  const expected = normalizedGraph(value, at);
  const actual = JSON.parse(wasm.effect_graph(JSON.stringify(value), JSON.stringify(at)));
  compare(`graph ${effectCase.name}`, expected, actual);
  checks += 1;
  const before = JSON.stringify(effectCase.effects[0]);
  compare(
    `roundtrip ${effectCase.name}`,
    JSON.parse(before),
    JSON.parse(wasm.effect_roundtrip(before)),
  );
  checks += 1;
}

const predicateCases = [
  {
    name: "impaired-protection",
    effects: [
      {
        id: "guard",
        kind: "protected",
        sourceId: "1",
        targetId: "3",
        start: { phase: "night", number: 1 },
        active: true,
      },
      {
        id: "poison",
        kind: "poison",
        sourceId: "2",
        targetId: "1",
        start: { phase: "night", number: 1 },
        active: true,
      },
    ],
    players: {},
  },
  {
    name: "expired-protection",
    effects: [
      {
        id: "guard",
        kind: "protected",
        sourceId: "1",
        targetId: "3",
        start: { phase: "night", number: 1 },
        expires: { phase: "night", number: 2 },
        active: true,
      },
    ],
    players: {},
  },
  {
    name: "permanent-effect",
    effects: [
      {
        id: "permanent",
        kind: "poison",
        sourceId: "1",
        targetId: "4",
        start: { phase: "night", number: 1 },
        permanent: true,
        active: true,
      },
      {
        id: "suspend",
        kind: "poison",
        sourceId: "2",
        targetId: "1",
        start: { phase: "night", number: 1 },
        active: true,
      },
    ],
    players: {},
  },
  {
    name: "dead-source",
    effects: [
      {
        id: "guard",
        kind: "protected",
        sourceId: "1",
        targetId: "3",
        start: { phase: "night", number: 1 },
        active: true,
      },
    ],
    players: { "1": { id: "1", roleId: "monk", alive: false, team: "good" } },
  },
  {
    name: "missing-target",
    effects: [
      {
        id: "guard",
        kind: "protected",
        sourceId: "1",
        targetId: "missing",
        start: { phase: "night", number: 1 },
        active: true,
      },
    ],
    players: {},
  },
  {
    name: "role-predicates",
    effects: [
      {
        id: "b",
        kind: "butler",
        sourceId: "1",
        targetId: "3",
        start: { phase: "night", number: 1 },
        active: true,
      },
    ],
    players: {
      "1": { id: "1", roleId: "butler", alive: true, team: "good" },
      "2": { id: "2", roleId: "soldier", alive: true, team: "good" },
      "3": { id: "3", roleId: "mayor", alive: true, team: "good" },
    },
  },
] as const;

for (const predicateCase of predicateCases) {
  const value = state(predicateCase.effects, predicateCase.players);
  const stateJson = JSON.stringify(value);
  const atJson = JSON.stringify(at);
  for (const effect of predicateCase.effects) {
    compare(
      `${predicateCase.name}: effectActive ${effect.id}`,
      effectActive(value, effect as never, at),
      JSON.parse(wasm.effect_active(stateJson, JSON.stringify(effect.id), atJson)),
    );
    checks += 1;
  }
  compare(
    `${predicateCase.name}: activeEffects`,
    activeEffects(value, null, at).map((effect) => effect.id),
    JSON.parse(wasm.active_effects(stateJson, "", atJson)),
  );
  checks += 1;
  for (const player of ["1", "2", "3", "missing"]) {
    compare(
      `${predicateCase.name}: impaired ${player}`,
      isImpaired(value, player, at),
      JSON.parse(wasm.is_impaired(stateJson, JSON.stringify(player), atJson)),
    );
    compare(
      `${predicateCase.name}: soldier ${player}`,
      soldierSafe(value, player, at),
      JSON.parse(wasm.soldier_safe(stateJson, JSON.stringify(player), atJson)),
    );
    compare(
      `${predicateCase.name}: mayor ${player}`,
      mayorRedirects(value, player, at),
      JSON.parse(wasm.mayor_redirects(stateJson, JSON.stringify(player), atJson)),
    );
    compare(
      `${predicateCase.name}: butler ${player}`,
      butlerMaster(value, player, at),
      JSON.parse(wasm.butler_master(stateJson, JSON.stringify(player), atJson)),
    );
    compare(
      `${predicateCase.name}: protection ${player}`,
      protectionFor(value, player, at)?.id ?? null,
      JSON.parse(wasm.protection_for(stateJson, JSON.stringify(player), atJson)),
    );
    checks += 5;
  }
}

// Lone-surrogate effect, source, target and cascade identities survive.
{
  const source = "p\ud800";
  const target = "t\ud800";
  const effectId = "e\ud800";
  const value = state(
    [
      {
        id: effectId,
        kind: "poison",
        sourceId: source,
        targetId: target,
        start: { phase: "night", number: 1 },
        active: true,
      },
    ],
    {
      [source]: { id: source, roleId: "imp", alive: true, team: "evil" },
      [target]: { id: target, roleId: "chef", alive: true, team: "good" },
    },
  );
  value.order = ["1", "2", "3", "4", source, target];
  compare(
    "lone-surrogate graph",
    normalizedGraph(value, at),
    JSON.parse(wasm.effect_graph(JSON.stringify(value), JSON.stringify(at))),
  );
  checks += 1;
  compare(
    "lone-surrogate active effects",
    activeEffects(value, null, at).map((effect) => effect.id),
    JSON.parse(wasm.active_effects(JSON.stringify(value), "", JSON.stringify(at))),
  );
  checks += 1;
  compare(
    "lone-surrogate effect lookup",
    effectActive(value, value.effects[0] as never, at),
    JSON.parse(
      wasm.effect_active(JSON.stringify(value), JSON.stringify(effectId), JSON.stringify(at)),
    ),
  );
  compare(
    "lone-surrogate impairment",
    isImpaired(value, target, at),
    JSON.parse(wasm.is_impaired(JSON.stringify(value), JSON.stringify(target), JSON.stringify(at))),
  );
  compare(
    "lone-surrogate protection",
    protectionFor(value, target, at)?.id ?? null,
    JSON.parse(
      wasm.protection_for(JSON.stringify(value), JSON.stringify(target), JSON.stringify(at)),
    ),
  );
  checks += 3;
  const cascade = [{ key: effectId, kind: "delayed" as const }];
  const ordered = orderCascade(cascade);
  compare(
    "lone-surrogate cascade",
    ordered.ok ? { ok: true, order: ordered.order.map((item) => item.key) } : ordered,
    JSON.parse(wasm.cascade_order(JSON.stringify(cascade))),
  );
  checks += 1;
}

const cascades = [
  [
    { key: "win", kind: "win" },
    { key: "death", kind: "death" },
    { key: "wake", kind: "on-death", after: ["death"] },
    { key: "z", kind: "delayed" },
    { key: "a", kind: "delayed" },
  ],
  [
    { key: "a", after: ["b"] },
    { key: "b", after: ["a"] },
  ],
  ["a", "A", "_", "-", ".", " ", "!", "10", "2", "Ab", "ac"].map((key) => ({
    key,
    kind: "delayed" as const,
  })),
  [
    { key: "a", after: ["b"] },
    { key: "b", after: ["a"] },
    { key: "c", after: ["d"] },
    { key: "d", after: ["c"] },
  ],
];
const unsupportedCascade = [
  { key: "à", kind: "delayed" as const },
  { key: "á", kind: "delayed" as const },
];
compare(
  "unsupported cascade fails closed",
  { ok: false, errorCode: "UNSUPPORTED_EFFECT_IDENTITY", keys: ["à"] },
  JSON.parse(wasm.cascade_order(JSON.stringify(unsupportedCascade))),
);
checks += 1;

for (const items of cascades) {
  const expected = orderCascade(items as never);
  compare(
    "cascade",
    expected.ok ? { ok: true, order: expected.order.map((item) => item.key) } : expected,
    JSON.parse(wasm.cascade_order(JSON.stringify(items))),
  );
  checks += 1;
}

const invariantCases: GameState[] = [
  state([]),
  state([
    {
      id: "same",
      kind: "poison",
      sourceId: "missing",
      targetId: "3",
      start: { phase: "night", number: 1 },
      active: true,
    },
    {
      id: "same",
      kind: "drunk",
      sourceId: "1",
      targetId: "missing",
      start: { phase: "night", number: 1 },
      active: true,
    },
  ]),
];
{
  const emptyScript = state([]);
  emptyScript.script = { roles: [] } as never;
  invariantCases.push(emptyScript);

  const shown = state([]);
  shown.players["1"].shownRoleId = "notarole" as never;
  invariantCases.push(shown);

  const setup = state([]);
  setup.setup = {
    grandmotherId: "missing",
    evilTwinGoodPlayerId: "also-missing",
  } as never;
  invariantCases.push(setup);

  const winner = state([]);
  winner.winner = { team: "good", reason: "test" } as never;
  winner.night = {
    number: 2,
    queue: [{ key: "heir", pending: { kind: "demon-inheritance" } }],
  } as never;
  invariantCases.push(winner);

  const day = state([]);
  day.day = {
    ...day.day,
    activeNominationId: "missing",
    nominations: [{ id: "n1", nominatorId: "missing", nomineeId: "2" }],
    morning: [{ playerId: "missing" }],
    execution: { playerId: "missing" },
  } as never;
  day.deaths = [{ playerId: "missing" }] as never;
  day.executions = [{ playerId: "missing" }] as never;
  day.mastermind = { playerId: "missing" } as never;
  invariantCases.push(day);

  const order = state([]);
  order.order = ["1", "1", "3"];
  invariantCases.push(order);

  const badPhase = state([]);
  badPhase.phase = "bogus" as never;
  invariantCases.push(badPhase);

  const badPlayer = state([]);
  badPlayer.players["1"].id = "2" as never;
  badPlayer.players["1"].butlerMasterId = "missing" as never;
  invariantCases.push(badPlayer);

  const badEffect = state([{ kind: "marker", active: true } as never]);
  invariantCases.push(badEffect);

  const badQueue = state([]);
  badQueue.night = {
    number: 2,
    queue: [
      { key: "same", actorId: "missing" },
      { key: "same", actorId: "1" },
    ],
  } as never;
  invariantCases.push(badQueue);

  const surrogateId = "p\ud800";
  const surrogate = state([], {
    [surrogateId]: { id: surrogateId, roleId: "notarole", alive: true },
  });
  surrogate.order = ["1", "2", "3", "4", surrogateId];
  invariantCases.push(surrogate);
}
for (const [index, value] of invariantCases.entries()) {
  const expectedInvariants = checkInvariants(value);
  const actualInvariants = JSON.parse(wasm.invariants_check(JSON.stringify(value)));
  compare(`invariants ${index}`, expectedInvariants, actualInvariants);
  checks += 1;
}

const predicates = {
  answersZeroForAnyRole,
  requiresInfoPair,
  recordsAttackSource,
  recordsDemonAttackSource,
  recordsStepChoice,
  repeatsDemonWake,
  marksAnyDeathOnTinkerStep,
  marksPithagDeathsOnAnyStep,
  resurrectsOnAnyStep,
  rejectsMandatorySkip,
  restrictsSeatOrder,
  buildsFirstNightTinker,
  validatesOneOfTwoAnswer,
  recordsEvilTwinShown,
};
for (const version of SUPPORTED_RULESET_VERSIONS) {
  const expected = Object.fromEntries(
    Object.entries(predicates).map(([name, predicate]) => [name, predicate(version)]),
  );
  const actual = JSON.parse(wasm.ruleset_predicates(version)) as Record<string, unknown>;
  delete actual.version;
  compare(`ruleset ${version}`, expected, actual);
  checks += 1;
}

// Effect-bearing state survives preview, apply and replay identically.
{
  const effects = [
    {
      id: "marker",
      kind: "marker",
      sourceId: "1",
      targetId: "3",
      start: { phase: "night", number: 1 },
      active: true,
    },
  ];
  const value = state(effects);
  const command = {
    id: "effects-notes",
    type: "setNotes",
    payload: { notes: "effects" },
    at: "2026-11-28T03:00:00.000Z",
  };
  const inputs = {
    timestamp: "2026-11-28T03:00:00.000Z",
    seed: "effects-notes",
    id: "effects-notes",
  };
  const preview = previewCommand(copyState(value), command as never);
  compare(
    "effect state preview",
    preview,
    JSON.parse(
      wasm.set_notes_preview(
        JSON.stringify(value),
        JSON.stringify(command),
        JSON.stringify(inputs),
      ),
    ),
  );
  checks += 1;
  const appliedState = copyState(value);
  const applied = applyCommand(appliedState, command as never);
  const rustApplied = JSON.parse(
    wasm.set_notes_apply(JSON.stringify(value), JSON.stringify(command), JSON.stringify(inputs)),
  ) as { result: unknown; state: GameState };
  compare("effect state apply", applied, rustApplied.result);
  compare("effect state applied state", appliedState, rustApplied.state);
  checks += 2;
  const tsReplay = replay(appliedState.journal as never);
  const rustReplay = JSON.parse(wasm.set_notes_replay(JSON.stringify(appliedState)));
  compare("effect state replay", tsReplay, rustReplay);
  checks += 1;
}

// Every printable ASCII pair matches Intl.Collator("en-US").
{
  const collator = new Intl.Collator("en-US");
  for (let left = 0x20; left <= 0x7e; left += 1) {
    for (let right = 0x20; right <= 0x7e; right += 1) {
      const leftText = String.fromCharCode(left);
      const rightText = String.fromCharCode(right);
      compare(
        `ascii collation ${left.toString(16)}/${right.toString(16)}`,
        Math.sign(collator.compare(leftText, rightText)),
        Number(
          JSON.parse(wasm.collation_compare(JSON.stringify(leftText), JSON.stringify(rightText))),
        ),
      );
      checks += 1;
    }
  }
}

// Unsupported graphs surface as typed errors from every predicate.
{
  const value = state([
    {
      id: "à",
      kind: "poison",
      sourceId: "1",
      targetId: "2",
      start: { phase: "night", number: 1 },
      active: true,
    },
    {
      id: "á",
      kind: "poison",
      sourceId: "2",
      targetId: "1",
      start: { phase: "night", number: 1 },
      active: true,
    },
  ]);
  const expected = {
    ok: false,
    errorCode: "UNSUPPORTED_EFFECT_IDENTITY",
    effectIds: ["à"],
  };
  const stateJson = JSON.stringify(value);
  const atJson = JSON.stringify(at);
  for (const [label, actual] of [
    ["impaired", wasm.is_impaired(stateJson, JSON.stringify("1"), atJson)],
    ["protection", wasm.protection_for(stateJson, JSON.stringify("1"), atJson)],
    ["soldier", wasm.soldier_safe(stateJson, JSON.stringify("1"), atJson)],
    ["mayor", wasm.mayor_redirects(stateJson, JSON.stringify("1"), atJson)],
    ["butler", wasm.butler_master(stateJson, JSON.stringify("1"), atJson)],
    ["active", wasm.effect_active(stateJson, JSON.stringify("à"), atJson)],
    ["activeEffects", wasm.active_effects(stateJson, "", atJson)],
  ] as const) {
    compare(`unsupported predicate ${label}`, expected, JSON.parse(actual));
    checks += 1;
  }
}

// Owner decision 2026-12-01: cyclic execution queries fail closed with the
// existing approved error contract. Diagnostic inspection remains available.
{
  const value = state([
    {
      id: "a",
      kind: "poison",
      sourceId: "1",
      targetId: "2",
      start: { phase: "night", number: 1 },
      active: true,
    },
    {
      id: "b",
      kind: "poison",
      sourceId: "2",
      targetId: "1",
      start: { phase: "night", number: 1 },
      active: true,
    },
  ]);
  const stateJson = JSON.stringify(value);
  const atJson = JSON.stringify(at);
  const cyclic = {
    ok: false,
    errorCode: "CYCLIC_EFFECT_DEPENDENCY",
    effectIds: ["a", "b"],
  };
  for (const [label, actual] of [
    ["cyclic impaired", wasm.is_impaired(stateJson, JSON.stringify("1"), atJson)],
    ["cyclic protection", wasm.protection_for(stateJson, JSON.stringify("1"), atJson)],
    ["cyclic soldier", wasm.soldier_safe(stateJson, JSON.stringify("1"), atJson)],
    ["cyclic mayor", wasm.mayor_redirects(stateJson, JSON.stringify("1"), atJson)],
    ["cyclic butler", wasm.butler_master(stateJson, JSON.stringify("1"), atJson)],
  ] as const) {
    compare(label, cyclic, JSON.parse(actual));
    checks += 1;
  }
}

// Deferred character semantics reject before mutation.
{
  const value = state([]);
  value.effects = [
    {
      id: "vig",
      kind: "drunk",
      vigormortis: true,
      start: { phase: "night", number: 1 },
      active: true,
    },
  ] as never;
  const command = {
    id: "deferred-notes",
    type: "setNotes",
    payload: { notes: "deferred" },
    at: "2026-11-28T03:00:00.000Z",
  };
  const inputs = {
    timestamp: "2026-11-28T03:00:00.000Z",
    seed: "deferred-notes",
    id: "deferred-notes",
  };
  const preview = JSON.parse(
    wasm.set_notes_preview(JSON.stringify(value), JSON.stringify(command), JSON.stringify(inputs)),
  ) as { status: string; errorCode: string };
  assert.equal(preview.status, "rejected");
  assert.equal(preview.errorCode, "unsupported-state");
  const applied = JSON.parse(
    wasm.set_notes_apply(JSON.stringify(value), JSON.stringify(command), JSON.stringify(inputs)),
  ) as { result: { status: string; errorCode: string }; state: GameState };
  assert.equal(applied.result.status, "rejected");
  assert.equal(applied.result.errorCode, "unsupported-state");
  assert.deepEqual(applied.state, value);
  const replayState = {
    ...value,
    journal: { base: { ...value, journal: undefined }, entries: [] },
  };
  const replayed = JSON.parse(wasm.set_notes_replay(JSON.stringify(replayState))) as {
    ok: boolean;
  };
  assert.equal(replayed.ok, false);
  checks += 4;
}

// A seeded temporal command sequence exercises lifecycle on every apply.
{
  const effects = [
    {
      id: "p",
      kind: "poison",
      sourceId: "1",
      targetId: "2",
      start: { phase: "night", number: 1 },
      active: true,
    },
    {
      id: "d",
      kind: "drunk",
      sourceId: "2",
      targetId: "3",
      start: { phase: "night", number: 1 },
      expires: { phase: "night", number: 3 },
      active: true,
    },
    {
      id: "g",
      kind: "protected",
      sourceId: "1",
      targetId: "4",
      start: { phase: "night", number: 1 },
      permanent: true,
      active: true,
    },
  ];
  const base = state(effects);
  base.journal = { base: null, entries: [] } as never;
  base.applied = {};
  let tsState = copyState(base);
  let rustState = copyState(base);
  let seed = 0x540;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  for (let index = 0; index < 10; index += 1) {
    const gameTime = 1 + Math.floor(index / 3);
    tsState.night = { number: gameTime } as never;
    rustState.night = { number: gameTime } as never;
    if (index === 3) {
      const suspend = {
        id: "suspender",
        kind: "poison",
        sourceId: "4",
        targetId: "2",
        start: { phase: "night", number: 2 },
        active: true,
      };
      tsState.effects = [...tsState.effects, suspend] as never;
      rustState.effects = [...rustState.effects, suspend] as never;
    }
    if (index === 6) {
      tsState.effects = (tsState.effects as never[]).filter(
        (effect: { id?: string }) => effect.id !== "suspender",
      ) as never;
      rustState.effects = (rustState.effects as never[]).filter(
        (effect: { id?: string }) => effect.id !== "suspender",
      ) as never;
    }
    const id = `effect-seq-${index}-${next().toString(36)}`;
    const command = {
      id,
      type: "setNotes",
      payload: { notes: `step-${index}` },
      at: "2026-11-28T03:00:00.000Z",
    };
    const inputs = { timestamp: "2026-11-28T03:00:00.000Z", seed: "effects", id };
    const tsPreview = previewCommand(copyState(tsState), command as never);
    const rustPreview = JSON.parse(
      wasm.set_notes_preview(
        JSON.stringify(rustState),
        JSON.stringify(command),
        JSON.stringify(inputs),
      ),
    );
    compare(`effect sequence ${index}: preview`, tsPreview, rustPreview);
    const tsResult = applyCommand(tsState, command as never);
    const rust = JSON.parse(
      wasm.set_notes_apply(
        JSON.stringify(rustState),
        JSON.stringify(command),
        JSON.stringify(inputs),
      ),
    ) as { result: unknown; state: GameState };
    compare(`effect sequence ${index}: result`, tsResult, rust.result);
    compare(`effect sequence ${index}: state`, tsState, rust.state);
    rustState = copyState(rust.state);
    checks += 3;
  }
  const tsReplay = replay(tsState.journal as never);
  const rustReplay = JSON.parse(wasm.set_notes_replay(JSON.stringify(rustState)));
  compare("effect sequence: replay", tsReplay, rustReplay);
  checks += 1;
}

// A cyclic effect graph rejects through the real command pipeline.
{
  const value = state([
    {
      id: "a",
      kind: "poison",
      sourceId: "1",
      targetId: "2",
      start: { phase: "night", number: 1 },
      active: true,
    },
    {
      id: "b",
      kind: "poison",
      sourceId: "2",
      targetId: "1",
      start: { phase: "night", number: 1 },
      active: true,
    },
  ]);
  const command = {
    id: "effects-cycle",
    type: "setNotes",
    payload: { notes: "cycle" },
    at: "2026-11-28T03:00:00.000Z",
  };
  const inputs = {
    timestamp: "2026-11-28T03:00:00.000Z",
    seed: "effects-cycle",
    id: "effects-cycle",
  };
  const before = copyState(value);
  const tsState = copyState(value);
  const tsApply = applyCommand(tsState, command as never);
  const rustApply = JSON.parse(
    wasm.set_notes_apply(JSON.stringify(value), JSON.stringify(command), JSON.stringify(inputs)),
  ) as { result: unknown; state: GameState };
  compare("cyclic apply result", tsApply, rustApply.result);
  compare("cyclic apply state", tsState, rustApply.state);
  compare("cyclic state unchanged", before, value);
  checks += 3;
}

// Complete command responses preserve lone-surrogate identities.
{
  const source = "p\ud800";
  const target = "t\ud800";
  const effectId = "e\ud800";
  const value = state(
    [
      {
        id: effectId,
        kind: "poison",
        sourceId: source,
        targetId: target,
        start: { phase: "night", number: 1 },
        active: true,
      },
    ],
    {
      [source]: { id: source, roleId: "imp", alive: true, team: "evil" },
      [target]: { id: target, roleId: "chef", alive: true, team: "good" },
    },
  );
  value.order = ["1", "2", "3", "4", source, target];
  value.journal = { base: null, entries: [] } as never;
  value.applied = {};
  const command = {
    id: "surrogate-command",
    type: "setNotes",
    payload: { notes: "surrogate" },
    at: "2026-11-28T03:00:00.000Z",
  };
  const inputs = {
    timestamp: "2026-11-28T03:00:00.000Z",
    seed: "surrogate",
    id: "surrogate-command",
  };
  const tsPreview = previewCommand(copyState(value), command as never);
  const rustPreview = JSON.parse(
    wasm.set_notes_preview(JSON.stringify(value), JSON.stringify(command), JSON.stringify(inputs)),
  );
  compare("surrogate preview", tsPreview, rustPreview);
  const tsState = copyState(value);
  const tsApply = applyCommand(tsState, command as never);
  const rustApply = JSON.parse(
    wasm.set_notes_apply(JSON.stringify(value), JSON.stringify(command), JSON.stringify(inputs)),
  ) as { result: unknown; state: GameState };
  compare("surrogate apply", tsApply, rustApply.result);
  compare("surrogate state", tsState, rustApply.state);
  const tsReplay = replay(tsState.journal as never);
  const rustReplay = JSON.parse(wasm.set_notes_replay(JSON.stringify(tsState)));
  compare("surrogate replay", tsReplay, rustReplay);
  checks += 4;
}

// Seeded cross-effect sequences over the same generated states.
{
  let seed = 0x519;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  for (let index = 0; index < 100; index += 1) {
    const effects = Array.from({ length: 6 }, (_, item) => {
      const kind = next() % 3 === 0 ? "drunk" : next() % 3 === 0 ? "protected" : "poison";
      const source = String(1 + (next() % 4));
      const target = String(1 + (next() % 4));
      return {
        id: `s${index}-${item}`,
        kind,
        sourceId: source,
        targetId: target,
        start: { phase: "night", number: 1 + (next() % 2) },
        expires: next() % 5 === 0 ? { phase: "night", number: 3 } : null,
        active: next() % 7 !== 0,
        permanent: next() % 11 === 0,
        onDeath: kind === "drunk" && next() % 9 === 0,
      };
    });
    const value = state(effects);
    compare(
      `seeded graph ${index}`,
      normalizedGraph(value, at),
      JSON.parse(wasm.effect_graph(JSON.stringify(value), JSON.stringify(at))),
    );
    checks += 1;
  }
}

console.log(`effects differential passed: ${checks} checks.`);
