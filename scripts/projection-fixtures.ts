#!/usr/bin/env node
// Projection and save-envelope conformance fixtures.
//
// Builds representative states with the real TypeScript engine and records the
// oracle output for the Rust port. Every projection is privacy-safe: seats are
// named P1..Pn, never a real player.
//
// Usage: node scripts/projection-fixtures.ts

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { RULESET_VERSION } from "../src/core/engine/command-versions.ts";
import { journalIntegrity } from "../src/core/engine/import-integrity.ts";
import {
  autoSecrets,
  dealGame,
  endNight,
  kill,
  recordAbnormal,
  startNight,
} from "../src/core/engine/index.ts";
import { presetBag } from "../src/core/model/presets.ts";
import { ALL_ROLES, BMR_ALL, SNV_ALL } from "../src/core/model/rules.ts";
import type { CommandExecutionContext } from "../src/core/model/ports.ts";
import {
  createGame,
  exportGame,
  importGame,
  publicGameView,
  validateState,
} from "../src/core/model/state.ts";
import type { GameState, RoleId } from "../src/core/model/types.ts";
import { handoffSession, projectSeats, revealedSeat } from "../src/ui/screens/player-projection.ts";

const AT = "2026-11-30T00:00:00.000Z";
const EXPORTED_AT = "2026-11-30T00:00:01.000Z";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const POOLS: Record<string, RoleId[]> = { tb: ALL_ROLES, bmr: BMR_ALL, snv: SNV_ALL };

const ports: CommandExecutionContext = {
  clock: { now: () => AT },
  rng: { next: () => 0 },
  idFactory: { suffix: () => "fixture" },
};

const exportPorts: CommandExecutionContext = {
  ...ports,
  clock: { now: () => EXPORTED_AT },
};

function setup(scriptId: "tb" | "bmr" | "snv", count: number, variant = 0) {
  const bag = presetBag(scriptId, count, variant);
  if (!bag) throw new Error(`no preset ${scriptId}/${count}/${variant}`);
  const state = createGame(count, ports);
  state.script = {
    id: scriptId,
    name:
      scriptId === "tb"
        ? "Trouble Brewing"
        : scriptId === "bmr"
          ? "Bad Moon Rising"
          : "Sects and Violets",
    edition: scriptId,
    source: "official",
    roles: POOLS[scriptId]!.slice(),
  };
  state.scriptId = scriptId;
  state.setup.count = count;
  state.setup.roles = bag.roles.slice();
  state.setup.bluffs = bag.bluffs.slice();
  state.setup.drunkShownId = bag.drunkShownId;
  state.setup.lunaticShownId = bag.lunaticShownId;
  state.setup.evilTwinGoodId = bag.evilTwinGoodId;
  const assignment: Record<string, string> = {};
  state.order.forEach((id, index) => {
    assignment[id] = bag.roles[index]!;
    state.players[id]!.name = "P" + id;
  });
  return { state, bag, assignment };
}

function deal(scriptId: "tb" | "bmr" | "snv", count: number, variant = 0) {
  const { state, bag, assignment } = setup(scriptId, count, variant);
  const result = dealGame(state, { assignment }, ports);
  if (!("ok" in result) || result.ok !== true) throw new Error(JSON.stringify(result));
  const secrets = autoSecrets(state);
  if ("ok" in secrets && secrets.ok === false) throw new Error(JSON.stringify(secrets));
  return { state, bag };
}

function markStepsDone(state: GameState) {
  state.night.queue.forEach((step) => {
    step.done = true;
    step.skipped = false;
  });
}

function withNotes(state: GameState, id: string) {
  state.notes = "SECRET-HOST-NOTE-" + id;
  state.order.forEach((playerId) => {
    state.players[playerId]!.notes = "SECRET-PLAYER-NOTE-" + id + "-" + playerId;
  });
  return state;
}

function customTb(roles: RoleId[], bluffs: RoleId[]) {
  const count = roles.length;
  const state = createGame(count, ports);
  state.setup.count = count;
  state.setup.roles = roles.slice();
  state.setup.bluffs = bluffs.slice();
  const assignment: Record<string, string> = {};
  state.order.forEach((id, index) => {
    assignment[id] = roles[index]!;
    state.players[id]!.name = "P" + id;
  });
  const result = dealGame(state, { assignment }, ports);
  if (!("ok" in result) || result.ok !== true) throw new Error(JSON.stringify(result));
  const secrets = autoSecrets(state);
  if ("ok" in secrets && secrets.ok === false) throw new Error(JSON.stringify(secrets));
  return { state, assignment };
}

function tbSetupCase() {
  const state = createGame(8, ports);
  state.notes = "SECRET-HOST-NOTE-tb-setup";
  state.order.forEach((id) => {
    state.players[id]!.notes = "SECRET-PLAYER-NOTE-tb-setup-" + id;
  });
  return state;
}

function tbNightCase() {
  const { state } = deal("tb", 8, 0);
  startNight(state, ports);
  return withNotes(state, "tb-night");
}

function tbDayCase() {
  const { state } = deal("tb", 8, 0);
  startNight(state, ports);
  kill(state, "3", "demon", undefined, { demon: true }, ports);
  markStepsDone(state);
  endNight(state, ports);
  return withNotes(state, "tb-day");
}

function bmrCase() {
  const { state } = deal("bmr", 8, 0);
  startNight(state, ports);
  return withNotes(state, "bmr");
}

function snvVortoxCase() {
  const { state } = deal("snv", 8, 2);
  startNight(state, ports);
  return withNotes(state, "snv-vortox");
}

function spyRecluseCase() {
  const roles: RoleId[] = [
    "chef",
    "empath",
    "fortuneteller",
    "virgin",
    "monk",
    "recluse",
    "spy",
    "imp",
  ];
  const bluffs: RoleId[] = ["slayer", "soldier", "mayor"];
  const { state } = customTb(roles, bluffs);
  const night = startNight(state, ports);
  if ("ok" in night && night.ok !== true) throw new Error(JSON.stringify(night));
  const marked = recordAbnormal(state, "6", "Spy registered as the Recluse", ports);
  if ("ok" in marked && marked.ok !== true) throw new Error(JSON.stringify(marked));
  return withNotes(state, "tb-spy-recluse");
}

function goonHandoffCase() {
  const { state } = deal("bmr", 6, 2);
  const goon = state.order.find((id) => state.players[id]!.roleId === "goon")!;
  state.players[goon]!.team = "evil";
  state.journal.entries.push({
    id: "deal-1",
    type: "dealGame",
    payload: null,
    at: AT,
    rulesetVersion: RULESET_VERSION,
    fingerprint: "deal-fixture",
    undoable: false,
  });
  return withNotes(state, "bmr-handoff");
}

const BUILDERS: Record<string, () => GameState> = {
  "tb-setup": tbSetupCase,
  "tb-night": tbNightCase,
  "tb-day": tbDayCase,
  "tb-dead-player": tbDayCase,
  bmr: bmrCase,
  "snv-vortox": snvVortoxCase,
  "tb-spy-recluse": spyRecluseCase,
  "bmr-handoff": goonHandoffCase,
};

const cases = Object.entries(BUILDERS).map(([id, build]) => {
  const state = build();
  const exported = exportGame(state, exportPorts);
  const imported = importGame(exported);
  const seats = projectSeats(state);
  const session = handoffSession(state);
  const selection = { session, seat: seats[0]! };
  return {
    id,
    state,
    public: publicGameView(state),
    seats,
    handoff: session,
    reveal: {
      selection,
      result: revealedSeat(seats, session, selection),
    },
    exportPretty: exported,
    exportWire: JSON.stringify(JSON.parse(exported)),
    import: imported.ok
      ? { ok: true, state: imported.state }
      : {
          ok: false,
          error: imported.error,
          ...("errorCode" in imported ? { errorCode: imported.errorCode } : {}),
        },
    validate: validateState(state),
    journalIntegrity: journalIntegrity(state),
  };
});

type Outcome = { ok: true; state: GameState } | { ok: false; error: string; errorCode?: string };

function outcome(value: unknown): Outcome {
  const imported = importGame(value);
  return imported.ok
    ? { ok: true, state: imported.state }
    : {
        ok: false,
        error: imported.error,
        ...("errorCode" in imported ? { errorCode: imported.errorCode } : {}),
      };
}

const tbNight = structuredClone(cases.find((entry) => entry.id === "tb-night")!.state);
const noJournal: Record<string, unknown> = { ...structuredClone(tbNight) };
delete noJournal.journal;
const v3: Record<string, unknown> = { ...structuredClone(tbNight) };
v3.v = 3;
v3.scriptId = "tb";
delete v3.script;
delete v3.journal;

const V2_UPDATED_AT = "2026-11-01T00:00:00.000Z";
const v2 = {
  v: 2,
  updatedAt: V2_UPDATED_AT,
  notes: "SECRET-HOST-NOTE-v2",
  night: 2,
  players: {
    1: { name: "P1", roleId: "chef", alive: true },
    2: { name: "P2", roleId: "empath", alive: false },
    3: { name: "P3", roleId: "fortuneteller", alive: true },
    4: { name: "P4", roleId: "spy", alive: true },
    5: { name: "P5", roleId: "imp", alive: true },
  },
  bluffs: [],
  log: [],
  nightOrder: [{ role: "Chef", roleId: "chef", step: "Покажите пару", done: true }],
};
const v2Result = outcome(v2);
if (!v2Result.ok) throw new Error(v2Result.error);
// migrateV2 stamps `updatedAt` from the ambient clock; pin it so the fixture
// is reproducible. `createdAt` comes from the legacy `updatedAt` field.
v2Result.state.updatedAt = V2_UPDATED_AT;

const saveCases = [
  { id: "v4-without-journal", input: noJournal, result: outcome(noJournal) },
  { id: "v3-migration", input: v3, result: outcome(v3) },
  { id: "v2-migration", input: v2, at: V2_UPDATED_AT, result: v2Result },
  { id: "non-object", input: [], result: outcome([]) },
  {
    id: "empty-envelope",
    input: { format: "pocket-grimoire", version: 4 },
    result: outcome({ format: "pocket-grimoire", version: 4 }),
  },
  { id: "unsupported-schema", input: { v: 4 }, result: outcome({ v: 4 }) },
];

const fixture = {
  fixtureVersion: 1,
  schemaVersion: 4,
  exportedAt: EXPORTED_AT,
  cases,
  saveCases,
};

mkdirSync(resolve(ROOT, "fixtures/conformance"), { recursive: true });
writeFileSync(
  resolve(ROOT, "fixtures/conformance/projection-cases.json"),
  JSON.stringify(fixture, null, 2) + "\n",
);
console.log(`wrote ${cases.length} projection cases`);
