#!/usr/bin/env node
// Generated-step conformance gate: a deterministic seeded stream of commands
// applied by the real TypeScript engine and the Rust WASM kernel. Every step
// compares the result and the complete state byte for byte; a single divergence
// fails with a command type, step index, field paths and digests only.
//
// The stream starts from committed snapshots (legacy TB setup, TB night and day,
// S&V and BMR) and drives each phase with the commands the phase allows. Host
// choices, impairment, role changes, idempotent re-applies, journal replay,
// deliberately invalid commands and state save/reload are generated from the
// seed, never from ambient time or randomness.
//
// Usage:
//   node scripts/generated-conformance.ts --steps 10000
//   node scripts/generated-conformance.ts --ci
//   node scripts/generated-conformance.ts --module target/wire-node/grimoria_wasm.js
//   node scripts/generated-conformance.ts --steps 500 --inject-divergence
//   node scripts/generated-conformance.ts --self-test

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { applyCommand, validateCommand } from "../src/core/engine/commands.ts";
import { RULESET_VERSION } from "../src/core/engine/command-versions.ts";
import { canSkipStep, currentStep } from "../src/core/engine/night.ts";
import { replay } from "../src/core/engine/replay.ts";
import { presetBag } from "../src/core/model/presets.ts";
import type {
  Command,
  CommandResult,
  GameState,
  GameJournal,
  NightStep,
} from "../src/core/model/types.ts";
import { safeDifference } from "./set-notes-diagnostics.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const DEFAULT_MODULE = "target/wire-node/grimoria_wasm.js";
export const INPUT_SEED = "generated-conformance";
// A fixed instant and one minute per step keeps every command timestamp
// deterministic without consulting the host clock.
const START_AT = Date.UTC(2026, 11, 3, 0, 0, 0);
// A bounded segment keeps each journal and state small enough that replay and
// checkpoints stay linear in the step count.
const SEGMENT_LIMIT = 120;

interface SeedSource {
  name: string;
  path: string;
}

const SEEDS: readonly SeedSource[] = [
  { name: "tb-setup", path: "src/core/engine/fixtures/frozen-definition-game.json" },
  { name: "tb-night", path: "src/core/engine/fixtures/legacy-setup-zero-game.json" },
  { name: "tb-day", path: "src/core/engine/fixtures/legacy-seat-order-game.json" },
  { name: "tb-night-3", path: "src/core/engine/fixtures/legacy-demon-wake-game.json" },
  { name: "snv-day", path: "src/core/engine/fixtures/legacy-dreamer-sage-game.json" },
  { name: "bmr-day", path: "src/core/engine/fixtures/legacy-tinker-night-game.json" },
  { name: "bmr-day-2", path: "src/core/engine/fixtures/legacy-night-resurrection-game.json" },
  { name: "bmr-night", path: "src/core/engine/fixtures/legacy-lunatic-bluffs-game.json" },
];

export interface WasmModule {
  dispatch: (
    version: number,
    operation: string,
    state: string,
    command: string,
    inputs: string,
  ) => string;
  state_roundtrip: (state: string) => string;
}

export type Random = () => number;
export type Intent = "legal" | "invalid" | "idempotent";

interface Choice {
  kind: string;
  options: unknown[];
  context: unknown;
}

interface PendingChoice {
  command: Command;
  choice: Choice;
  next: number;
}

export interface Segment {
  seed: string;
  ts: GameState;
  rust: unknown;
  lastAccepted: Command | null;
  pending: PendingChoice | null;
  entries: number;
  steps: number;
}

interface Draft {
  type: string;
  payload: Record<string, unknown>;
}

interface Stats {
  steps: number;
  allowed: number;
  rejected: number;
  choices: number;
  idempotent: number;
  invalidRejected: number;
  segments: number;
  resets: number;
  checkpoints: number;
  replays: number;
  injectedDetected: number;
}

interface Options {
  steps: number;
  seed: number;
  modulePath: string;
  ci: boolean;
  injectDivergence: boolean;
  checkpointEvery: number;
  selfTest: boolean;
  debugStep: boolean;
  progress: boolean;
}

// ---------------------------------------------------------------------------
// Determinism

export function mulberry32(seed: number): Random {
  let value = seed >>> 0;
  return function random() {
    value = (value + 0x6d2b79f5) | 0;
    let t = Math.imul(value ^ (value >>> 15), 1 | value);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);
}

export function atFor(step: number): string {
  return new Date(START_AT + step * 60_000).toISOString();
}

/** Exact wire comparison. On mismatch only paths and digests leave this call. */
export function compare(label: string, expected: unknown, actual: unknown): void {
  if (JSON.stringify(expected) === JSON.stringify(actual)) return;
  throw new Error(safeDifference(label, expected, actual));
}

// ---------------------------------------------------------------------------
// Seed snapshots

function normaliseSeed(state: GameState): GameState {
  // A snapshot resumes without its previous history: the ledger and journal
  // describe commands that are not part of this stream.
  state.journal = { base: null, entries: [] };
  state.applied = {};
  return state;
}

export function loadSeeds(): { name: string; state: GameState }[] {
  return SEEDS.map((source) => {
    const raw = JSON.parse(readFileSync(resolve(ROOT, source.path), "utf8")) as {
      game?: GameState;
    };
    const state = raw.game ?? (raw as unknown as GameState);
    return { name: source.name, state: normaliseSeed(clone(state)) };
  });
}

// ---------------------------------------------------------------------------
// Command generation

function envelope(step: number, draft: Draft, id?: string): Command {
  return {
    id: id ?? `generated-${step}`,
    type: draft.type,
    payload: draft.payload,
    at: atFor(step),
    rulesetVersion: RULESET_VERSION,
  };
}

function selectable(state: GameState, command: Command): boolean {
  const probe = validateCommand(state, command);
  return probe.status === "allowed" || probe.status === "requires-storyteller-choice";
}

function playersOf(state: GameState, onlyAlive: boolean): string[] {
  return state.order.filter((id) => (onlyAlive ? state.players[id]?.alive === true : true));
}

function rotate<T>(values: T[], random: Random): T[] {
  if (values.length === 0) return values;
  const offset = Math.floor(random() * values.length);
  return [...values.slice(offset), ...values.slice(0, offset)];
}

function targetsFor(state: GameState, step: NightStep, random: Random): string[] {
  const mode = step.targetMode ?? "none";
  if (mode === "none") return [];
  const pool = rotate(playersOf(state, true), random);
  const all = pool.length ? pool : rotate(state.order, random);
  if (mode === "two") {
    const first = all[0]!;
    return [first, all.find((id) => id !== first) ?? first];
  }
  if (mode === "one-other") {
    return [all.find((id) => id !== step.actorId) ?? all[0]!];
  }
  if (mode === "one-any") return [all[0]!];
  return [];
}

function heirDraft(state: GameState, step: NightStep, random: Random): Draft | null {
  const options = Array.isArray(step.pending?.options) ? step.pending.options : [];
  if (!options.length) return null;
  const option = options[Math.floor(random() * options.length)] as { id?: unknown };
  const heirId = typeof option.id === "string" ? option.id : null;
  if (!heirId) return null;
  return { type: "chooseDemonHeir", payload: { stepKey: step.key, heirId } };
}

function nightDrafts(state: GameState, random: Random): Draft[] {
  const step = currentStep(state);
  if (!step) {
    const waiting = state.night.queue.find(
      (candidate) => candidate.pending?.kind === "demon-inheritance",
    );
    if (waiting) {
      const heir = heirDraft(state, waiting, random);
      if (heir) return [heir];
    }
    return [{ type: "endNight", payload: {} }];
  }
  if (step.pending?.kind === "demon-inheritance") {
    const heir = heirDraft(state, step, random);
    if (heir) return [heir];
  }

  const drafts: Draft[] = [];
  const mode = step.targetMode ?? "none";
  const targets = targetsFor(state, step, random);
  const payload: Record<string, unknown> = { key: step.key };
  if (mode !== "none") payload.targetIds = targets;
  if ((step.bmr || step.sv) && step.canKill === true && targets.length && random() < 0.5) {
    payload.deathIds = [targets[0]];
  }
  if (step.canResurrect && random() < 0.3) {
    const dead = state.order.find((id) => state.players[id]?.alive === false);
    if (dead) payload.resurrectId = dead;
  }
  drafts.push({ type: "completeNightStep", payload });
  // A role whose outcome payload is rejected still completes without it.
  const fallback: Record<string, unknown> = { key: step.key };
  if (mode !== "none") fallback.targetIds = targets;
  drafts.push({ type: "completeNightStep", payload: fallback });
  if (canSkipStep(state, step)) {
    drafts.push({ type: "skipStep", payload: { key: step.key } });
  }
  return drafts;
}

function votersFor(state: GameState, random: Random): string[] {
  const alive = playersOf(state, true);
  if (random() < 0.5) {
    const deadVoter = state.order.find(
      (id) => state.players[id]?.alive === false && state.players[id]?.voteToken !== false,
    );
    if (deadVoter) return [...alive, deadVoter];
  }
  return alive;
}

function dayDrafts(state: GameState, random: Random): Draft[] {
  const day = state.day;
  if (day.ended) return [{ type: "endDay", payload: {} }];
  if (!day.open) return [{ type: "openNominations", payload: {} }];

  const alive = playersOf(state, true);
  const active = day.nominations.find((nomination) => nomination.id === day.activeNominationId);
  if (active && !active.recorded) {
    return [
      {
        type: "recordVotes",
        payload: { nominationId: active.id, voterIds: votersFor(state, random) },
      },
      { type: "recordVotes", payload: { nominationId: active.id, voterIds: alive } },
    ];
  }
  if (active) {
    return [
      { type: "execute", payload: { nominationId: active.id } },
      { type: "execute", payload: { nominationId: active.id, options: { survives: true } } },
      { type: "endDay", payload: {} },
    ];
  }

  const drafts: Draft[] = [];
  const slayer = state.order.find(
    (id) =>
      state.players[id]?.alive === true &&
      state.players[id]?.roleId === "slayer" &&
      state.players[id]?.used?.slayer !== true,
  );
  if (slayer && alive.length > 1 && random() < 0.15) {
    const target = alive.find((id) => id !== slayer)!;
    drafts.push({ type: "useSlayer", payload: { slayerId: slayer, targetId: target } });
  }
  if (alive.length >= 2) {
    const nominator = alive[Math.floor(random() * alive.length)]!;
    const nominee = alive.find((id) => id !== nominator)!;
    drafts.push({ type: "nominate", payload: { nominatorId: nominator, nomineeId: nominee } });
    drafts.push({ type: "nominate", payload: { nominatorId: nominee, nomineeId: nominator } });
  }
  drafts.push({ type: "endDay", payload: {} });
  return drafts;
}

function setupDrafts(state: GameState, random: Random): Draft[] {
  if (!state.setup.roles.length) {
    const scriptId = state.scriptId === "bmr" || state.scriptId === "snv" ? state.scriptId : "tb";
    const bag = presetBag(scriptId, state.setup.count, Math.floor(random() * 3));
    if (bag) {
      return [
        {
          type: "bagUpdate",
          payload: {
            patch: {
              roles: bag.roles,
              bluffs: bag.bluffs,
              ...(bag.drunkShownId ? { drunkShownId: bag.drunkShownId } : {}),
              ...(bag.lunaticShownId ? { lunaticShownId: bag.lunaticShownId } : {}),
              ...(bag.lunaticBluffs.length ? { lunaticBluffs: bag.lunaticBluffs } : {}),
              ...(bag.godfatherOutsider !== 1 ? { godfatherOutsider: bag.godfatherOutsider } : {}),
              ...(bag.evilTwinGoodId ? { evilTwinGoodId: bag.evilTwinGoodId } : {}),
            },
          },
        },
        { type: "startGame", payload: {} },
      ];
    }
  }
  return [
    { type: "startGame", payload: {} },
    { type: "autoSecrets", payload: {} },
  ];
}

function overDrafts(state: GameState): Draft[] {
  const drafts: Draft[] = [];
  if (state.winner) {
    drafts.push({
      type: "manualCorrection",
      payload: { change: { kind: "clear-winner", reason: "generated conformance" } },
    });
  }
  drafts.push({ type: "newGame", payload: { count: state.setup.count } });
  return drafts;
}

function legalDrafts(state: GameState, random: Random): Draft[] {
  switch (state.phase) {
    case "setup":
    case "deal":
    case "seat":
      return setupDrafts(state, random);
    case "night":
      return nightDrafts(state, random);
    case "day":
      return dayDrafts(state, random);
    case "over":
      return overDrafts(state);
    default:
      return [];
  }
}

function recordDraft(state: GameState, step: number, random: Random): Draft | null {
  const drafts: Draft[] =
    random() < 0.5
      ? [{ type: "setNotes", payload: { notes: `generated note ${step}` } }]
      : [{ type: "setReviewOpen", payload: { open: step % 2 === 0 } }];
  for (const draft of drafts) {
    if (selectable(state, envelope(step, draft))) return draft;
  }
  return null;
}

function invalidCommands(segment: Segment, step: number, random: Random): Command[] {
  // A non-setNotes type uses the shared envelope path, whose rejection text
  // and id handling are byte-identical to TypeScript. The setNotes slice keeps
  // its own Phase-2 diagnostics, so it is not used for malformed envelopes.
  const base = envelope(step, { type: "startGame", payload: {} });
  const candidates: Command[] = [
    { ...base, type: "notACommand", payload: {} },
    { ...base, payload: "not-an-object" as unknown as Record<string, unknown> },
    { ...base, at: "not-a-date" },
    { ...base, rulesetVersion: "tb-bmr-snv-1999-01-01" },
  ];
  if (segment.lastAccepted) {
    const accepted = segment.lastAccepted;
    const acceptedPayload = accepted.payload ?? {};
    const payload =
      accepted.type === "setNotes"
        ? { ...acceptedPayload, notes: `${acceptedPayload.notes ?? ""} conflict` }
        : { ...acceptedPayload, __generatedConflict: true };
    candidates.push({ ...accepted, payload });
  }
  return rotate(candidates, random).filter((command) => {
    const probe = validateCommand(segment.ts, command);
    if (probe.status !== "rejected") return false;
    const conflict = command.id === segment.lastAccepted?.id;
    return !conflict || probe.errorCode === "command-id-conflict";
  });
}

export function chooseCommand(
  segment: Segment,
  step: number,
  random: Random,
): { command: Command; intent: Intent } | null {
  if (segment.pending) {
    const retry = buildChoiceRetry(segment);
    if (retry) return { command: retry, intent: "legal" };
    segment.pending = null;
  }

  const roll = random();
  if (segment.lastAccepted && roll < 0.04) {
    return { command: clone(segment.lastAccepted), intent: "idempotent" };
  }
  if (roll < 0.12) {
    const invalid = invalidCommands(segment, step, random);
    if (invalid.length) return { command: invalid[0]!, intent: "invalid" };
  }
  if (roll < 0.17) {
    const record = recordDraft(segment.ts, step, random);
    if (record) return { command: envelope(step, record), intent: "legal" };
  }
  for (const draft of legalDrafts(segment.ts, random)) {
    const command = envelope(step, draft);
    if (selectable(segment.ts, command)) return { command, intent: "legal" };
  }
  return null;
}

function retryPayload(
  payload: Record<string, unknown>,
  choice: Choice,
  index: number,
): Record<string, unknown> {
  const option = choice.options[index % choice.options.length];
  const retry = { ...payload };
  if (choice.kind === "info" || choice.kind === "setup") {
    const context = (choice.context ?? {}) as Record<string, unknown>;
    if (context.kind === "role-pair" || context.kind === "player-pair") {
      const [first, second] = String(option).split("|");
      retry.given = { ...context, needsChoice: false, pair: [first, second] };
    } else {
      retry.given = {
        ...context,
        needsChoice: false,
        ...(context.kind === "number" || context.kind === "yes-no"
          ? { value: option }
          : { roleId: option }),
      };
    }
  } else if (
    choice.kind === "redirect" ||
    choice.kind === "mayor-redirect" ||
    choice.kind === "demon-redirect"
  ) {
    const first = option as { id?: unknown } | string;
    retry.redirectId = typeof first === "string" ? first : (first.id ?? "none");
  } else {
    retry.given = {
      ...(choice.context as Record<string, unknown> | null),
      needsChoice: false,
      value: option,
    };
  }
  return retry;
}

function buildChoiceRetry(segment: Segment): Command | null {
  const pending = segment.pending!;
  const options = pending.choice.options;
  if (!Array.isArray(options) || options.length === 0) return null;
  for (let offset = 0; offset < options.length; offset += 1) {
    const index = (pending.next + offset) % options.length;
    const command: Command = {
      ...pending.command,
      payload: retryPayload(pending.command.payload ?? {}, pending.choice, index),
    };
    if (selectable(segment.ts, command)) {
      pending.next = (index + 1) % options.length;
      return command;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Execution and comparison

function rustApply(wasm: WasmModule, segment: Segment, command: Command) {
  const request = {
    state: JSON.stringify(segment.rust),
    command: JSON.stringify(command),
    inputs: JSON.stringify({ timestamp: command.at, seed: INPUT_SEED, id: command.id }),
  };
  const response = JSON.parse(
    wasm.dispatch(1, "apply_command", request.state, request.command, request.inputs),
  ) as { result?: unknown; state?: unknown; errorCode?: string; kind?: string };
  if (response.state === undefined) {
    throw new Error(
      `Rust apply returned no state for ${command.type}: ${String(response.errorCode ?? response.kind)}`,
    );
  }
  return response as { result: unknown; state: unknown };
}

function divergence(label: string, segment: Segment, expected: unknown, actual: unknown): Error {
  const detail = safeDifference(label, expected, actual);
  return new Error(`${detail}; state digests ${digest(segment.ts)}/${digest(segment.rust)}`);
}

function debugStepInfo(command: Command, before: string): string {
  if (command.type !== "completeNightStep") {
    return `; debug: type=${command.type} payload=${JSON.stringify(command.payload ?? {})}`;
  }
  const payload = (command.payload ?? {}) as Record<string, unknown>;
  const key = String(payload.key ?? "");
  let roleId: string | null = null;
  let actorId: string | null = null;
  try {
    const pre = JSON.parse(before) as GameState;
    const queued = pre.night.queue.find((candidate) => candidate.key === key);
    roleId = queued?.roleId ?? null;
    actorId = queued?.actorId ?? null;
  } catch {
    // The diagnostic stays partial if the pre-state cannot be parsed.
  }
  return (
    `; debug: key=${key} roleId=${roleId} actorId=${actorId}` +
    ` targets=${JSON.stringify(payload.targetIds ?? [])}` +
    ` given=${JSON.stringify(payload.given ?? null)}`
  );
}

function applyStep(
  wasm: WasmModule,
  segment: Segment,
  step: number,
  command: Command,
  intent: Intent,
  stats: Stats,
  injectDivergence: boolean,
  debugStep: boolean,
): void {
  const before = JSON.stringify(segment.ts);
  if (before !== JSON.stringify(segment.rust)) {
    throw new Error(
      `step ${step}: engines started from different bytes (${digest(segment.ts)}/${digest(segment.rust)})`,
    );
  }

  const phase = segment.ts.phase;
  const tsResult = applyCommand(segment.ts, command);
  const rust = rustApply(wasm, segment, command);

  try {
    compare(`step ${step} result (${command.type}, phase ${phase})`, tsResult, rust.result);
  } catch {
    const detail = safeDifference(
      `step ${step} result (${command.type}, phase ${phase})`,
      tsResult,
      rust.result,
    );
    const state =
      JSON.stringify(segment.ts) === JSON.stringify(rust.state)
        ? ""
        : "; " + safeDifference(`step ${step} state (${command.type})`, segment.ts, rust.state);
    if (debugStep) {
      writeFileSync(resolve(ROOT, "target/debug-ts.json"), JSON.stringify(segment.ts));
      writeFileSync(resolve(ROOT, "target/debug-rust.json"), JSON.stringify(rust.state));
    }
    throw new Error(
      `${detail}${state}; state digests ${digest(segment.ts)}/${digest(rust.state)}` +
        (debugStep ? debugStepInfo(command, before) : ""),
    );
  }
  try {
    compare(`step ${step} state (${command.type})`, segment.ts, rust.state);
  } catch {
    if (debugStep) {
      writeFileSync(resolve(ROOT, "target/debug-ts.json"), JSON.stringify(segment.ts));
      writeFileSync(resolve(ROOT, "target/debug-rust.json"), JSON.stringify(rust.state));
    }
    throw new Error(
      `${safeDifference(`step ${step} state (${command.type})`, segment.ts, rust.state)}; ` +
        `state digests ${digest(segment.ts)}/${digest(rust.state)}` +
        (debugStep ? debugStepInfo(command, before) : ""),
    );
  }
  segment.rust = rust.state;

  if (injectDivergence && step === 2) {
    const corrupted = {
      ...(clone(rust.result) as Record<string, unknown>),
      id: "injected-divergence",
    };
    let detected = false;
    try {
      compare(`step ${step} injected`, tsResult, corrupted);
    } catch {
      detected = true;
    }
    assert.equal(detected, true, "injected divergence was not detected");
    stats.injectedDetected += 1;
  }

  recordTs(segment, command, intent, tsResult);
  if (tsResult.status === "allowed") {
    stats.allowed += 1;
    if (tsResult.idempotent) stats.idempotent += 1;
    return;
  }
  if (tsResult.status === "requires-storyteller-choice") {
    stats.choices += 1;
    return;
  }

  stats.rejected += 1;
  if (intent === "invalid") {
    stats.invalidRejected += 1;
    return;
  }
  throw new Error(
    `step ${step}: legal ${command.type} was rejected (${tsResult.errorCode ?? "no-code"})`,
  );
}

/**
 * Advances the TypeScript segment's stream bookkeeping after a command, so a
 * second harness can generate the same command stream from its own run.
 */
export function recordTs(
  segment: Segment,
  command: Command,
  intent: Intent,
  tsResult: CommandResult,
): void {
  const wasRetry = segment.pending !== null && command.id === segment.pending.command.id;
  if (tsResult.status === "allowed") {
    if (wasRetry) segment.pending = null;
    if (intent !== "idempotent") {
      segment.lastAccepted = command;
      segment.entries = segment.ts.journal.entries.length;
    }
    return;
  }
  if (tsResult.status === "requires-storyteller-choice") {
    const choice = tsResult.choice as Choice;
    segment.pending = {
      command,
      choice,
      next: segment.pending ? segment.pending.next : 0,
    };
    return;
  }
  if (wasRetry) segment.pending = null;
}

// ---------------------------------------------------------------------------
// Checkpoints and replay

function checkpoint(wasm: WasmModule, segment: Segment, step: number, stats: Stats): void {
  const bytes = JSON.stringify(segment.rust);
  const reloaded = wasm.state_roundtrip(bytes);
  if (reloaded !== bytes) {
    throw new Error(
      `checkpoint ${step}: Rust state did not round-trip byte for byte (${digest(bytes)}/${digest(reloaded)})`,
    );
  }
  if (JSON.stringify(segment.ts) !== bytes) {
    throw new Error(`checkpoint ${step}: TypeScript and Rust bytes differ`);
  }
  segment.rust = JSON.parse(reloaded) as unknown;
  stats.checkpoints += 1;
  replayCheck(wasm, segment, `checkpoint ${step}`, stats);
}

function replayCheck(wasm: WasmModule, segment: Segment, label: string, stats: Stats): void {
  const journal = segment.ts.journal as GameJournal;
  if (!journal || journal.entries.length === 0) return;
  const tsReplay = replay(journal);
  const rustReplay = JSON.parse(
    wasm.dispatch(1, "replay", JSON.stringify(segment.rust), "", ""),
  ) as unknown;
  try {
    compare(`${label} replay`, tsReplay, rustReplay);
  } catch {
    throw divergence(`${label} replay`, segment, tsReplay, rustReplay);
  }
  if (tsReplay.ok !== true) {
    throw new Error(`${label}: generated journal did not replay`);
  }
  stats.replays += 1;
}

// ---------------------------------------------------------------------------
// Modes

function parseOptions(argv: string[]): Options {
  const value = (flag: string): string | null => {
    const index = argv.indexOf(flag);
    return index >= 0 ? (argv[index + 1] ?? null) : null;
  };
  const ci = argv.includes("--ci");
  const requested = value("--steps");
  const steps = requested === null ? (ci ? 500 : 10_000) : Number(requested);
  assert.ok(Number.isInteger(steps) && steps >= 0, "--steps must be a non-negative integer");
  const checkpointEvery = Number(value("--checkpoint") ?? (ci ? 50 : 250));
  assert.ok(
    Number.isInteger(checkpointEvery) && checkpointEvery > 0,
    "--checkpoint must be a positive integer",
  );
  return {
    steps,
    seed: Number(value("--seed") ?? 535),
    modulePath: value("--module") ?? DEFAULT_MODULE,
    ci,
    injectDivergence: argv.includes("--inject-divergence"),
    checkpointEvery,
    selfTest: argv.includes("--self-test"),
    debugStep: argv.includes("--debug-step"),
    progress: argv.includes("--progress"),
  };
}

export function newSegment(seedName: string, state: GameState): Segment {
  return {
    seed: seedName,
    ts: state,
    rust: clone(state),
    lastAccepted: null,
    pending: null,
    entries: 0,
    steps: 0,
  };
}

function run(options: Options): void {
  const generated = resolve(options.modulePath);
  writeFileSync(join(dirname(generated), "package.json"), '{"type":"commonjs"}\n');
  const wasm = createRequire(import.meta.url)(generated) as WasmModule;

  const seeds = loadSeeds();
  const random = mulberry32(options.seed);
  const stats: Stats = {
    steps: 0,
    allowed: 0,
    rejected: 0,
    choices: 0,
    idempotent: 0,
    invalidRejected: 0,
    segments: 0,
    resets: 0,
    checkpoints: 0,
    replays: 0,
    injectedDetected: 0,
  };

  let seedIndex = 0;
  let segment = newSegment(seeds[seedIndex]!.name, clone(seeds[seedIndex]!.state));
  stats.segments += 1;
  const started = Date.now();

  while (stats.steps < options.steps) {
    const step = stats.steps;
    const selected = chooseCommand(segment, step, random);
    if (!selected) {
      stats.resets += 1;
      replayCheck(wasm, segment, `segment ${segment.seed}`, stats);
      seedIndex = (seedIndex + 1) % seeds.length;
      segment = newSegment(seeds[seedIndex]!.name, clone(seeds[seedIndex]!.state));
      stats.segments += 1;
      if (stats.resets > options.steps + 100) {
        throw new Error("generator could not produce a legal step; every seed resets");
      }
      continue;
    }

    applyStep(
      wasm,
      segment,
      step,
      selected.command,
      selected.intent,
      stats,
      options.injectDivergence,
      options.debugStep,
    );
    stats.steps += 1;
    segment.steps += 1;
    if (options.progress && stats.steps % 100 === 0) {
      console.error(
        `progress: ${stats.steps} steps, ${Date.now() - started} ms, seed ${segment.seed}`,
      );
    }

    if (stats.steps % options.checkpointEvery === 0) {
      checkpoint(wasm, segment, stats.steps, stats);
    }
    if (segment.steps >= SEGMENT_LIMIT && stats.steps < options.steps) {
      replayCheck(wasm, segment, `segment ${segment.seed}`, stats);
      seedIndex = (seedIndex + 1) % seeds.length;
      segment = newSegment(seeds[seedIndex]!.name, clone(seeds[seedIndex]!.state));
      stats.segments += 1;
    }
  }

  checkpoint(wasm, segment, stats.steps, stats);
  replayCheck(wasm, segment, "final", stats);
  assert.ok(stats.steps === options.steps, "every requested step ran");

  const elapsed = Date.now() - started;
  console.log(
    `generated conformance passed: ${stats.steps} steps in ${elapsed} ms ` +
      `(seed ${options.seed}, ${stats.segments} segments, ${stats.checkpoints} checkpoints, ` +
      `${stats.replays} replays, ${stats.idempotent} idempotent, ${stats.choices} host choices, ` +
      `${stats.invalidRejected} deliberate invalid, ${stats.allowed} allowed)` +
      (stats.injectedDetected > 0 ? ", injected divergence detected" : "") +
      ".",
  );
}

function selfTest(): void {
  const first = mulberry32(1234);
  const second = mulberry32(1234);
  const other = mulberry32(1235);
  const a = Array.from({ length: 8 }, () => first());
  const b = Array.from({ length: 8 }, () => second());
  const c = Array.from({ length: 8 }, () => other());
  assert.deepEqual(a, b, "the same seed repeats the sequence");
  assert.notDeepEqual(a, c, "a different seed changes the sequence");

  let detected = false;
  try {
    compare("self-test", { id: "expected" }, { id: "actual" });
  } catch {
    detected = true;
  }
  assert.equal(detected, true, "the comparator detects a divergence");

  const seeds = loadSeeds();
  assert.ok(seeds.length >= 8, "every committed seed loads");
  for (const seed of seeds) {
    assert.equal(seed.state.journal.entries.length, 0, "a snapshot starts with an empty journal");
    assert.deepEqual(seed.state.applied, {}, "a snapshot starts with an empty ledger");
  }
  console.log(`generated conformance self-test passed: ${seeds.length} seeds.`);
}

function main(): void {
  const options = parseOptions(process.argv.slice(2));
  if (options.selfTest) {
    selfTest();
    return;
  }
  run(options);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
