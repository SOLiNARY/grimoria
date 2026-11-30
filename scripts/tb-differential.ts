#!/usr/bin/env node
// Trouble Brewing differential harness: TypeScript oracle vs native/WASM kernel.
//
// Each engine keeps its own state and consumes its own output. Every command
// compares validate, preview and apply, then idempotency; journals replay at
// day boundaries. A step-local run from the shared TypeScript pre-state stays
// available as an extra check.
//
// Usage:
//   node scripts/tb-differential.ts --cli target/debug/grimoria-cli[.exe]
//   node scripts/tb-differential.ts --module target/wire-node/grimoria_wasm.js
//   node scripts/tb-differential.ts … --inject-divergence

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

import { applyCommand, previewCommand, validateCommand } from "../src/core/engine/commands.ts";
import { replay } from "../src/core/engine/replay.ts";
import { presetBag } from "../src/core/model/presets.ts";
import { realTeamOf } from "../src/core/model/state.ts";
import { createGame } from "../src/core/model/state.ts";
import type { Command, CommandResult, DomainEvent, GameState } from "../src/core/model/types.ts";
import { safeDifference } from "./set-notes-diagnostics.ts";

const args = process.argv.slice(2);
const cliIndex = args.indexOf("--cli");
const moduleIndex = args.indexOf("--module");
const cli = cliIndex >= 0 ? args[cliIndex + 1] : null;
const modulePath = moduleIndex >= 0 ? args[moduleIndex + 1] : null;
const injectDivergence = args.includes("--inject-divergence");
if (!cli && !modulePath) {
  throw new Error("usage: tb-differential.ts --cli <path> | --module <generated.js>");
}

const wasm = modulePath
  ? (createRequire(import.meta.url)(resolve(modulePath)) as {
      dispatch: (
        version: number,
        operation: string,
        state: string,
        command: string,
        inputs: string,
      ) => string;
    })
  : null;

const AT = "2026-11-30T00:00:00.000Z";
const wire = (value: unknown) => JSON.stringify(value);

let serial = 0;
let compared = 0;
let envelopes = 0;
let retries = 0;
let completeGames = 0;
let partialScenarios = 0;
let historicalVersions = 0;
let regressionScenarios = 0;
const observed = new Map<string, number>();

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function inputs(id: string) {
  return { timestamp: AT, seed: "tb-differential", id };
}

function rust(
  operation: string,
  state: unknown,
  command: unknown,
): { result?: unknown; state?: unknown; ok?: unknown } {
  const request = {
    operation,
    state: wire(state),
    command: command === null ? "" : wire(command),
    inputs: wire(inputs((command as Command | null)?.id ?? "")),
  };
  if (wasm) {
    return JSON.parse(
      wasm.dispatch(1, operation, request.state, request.command, request.inputs),
    ) as { result?: unknown; state?: unknown; ok?: unknown };
  }
  const run = spawnSync(cli!, [], { input: wire(request), encoding: "utf8" });
  if (run.status !== 0) throw new Error(`native dispatch failed: ${run.stderr}`);
  return JSON.parse(run.stdout) as { result?: unknown; state?: unknown; ok?: unknown };
}

/** Exact serialized comparison with a privacy-safe mismatch report. */
function exact(label: string, expected: unknown, actual: unknown): void {
  compared += 1;
  if (wire(expected) !== wire(actual)) {
    throw new Error(safeDifference(label, expected, actual));
  }
}

function reject(label: string, result: CommandResult | Record<string, unknown>): never {
  throw new Error(safeDifference(label + ": unexpected", {}, result));
}

function observe(feature: string): void {
  observed.set(feature, (observed.get(feature) ?? 0) + 1);
}

function nextCommand(
  type: string,
  payload: Record<string, unknown> = {},
  version?: string,
): Command {
  serial += 1;
  return {
    id: `tb-${serial}`,
    type,
    payload,
    at: AT,
    ...(version ? { rulesetVersion: version } : {}),
  };
}

function retryPayload(
  payload: Record<string, unknown>,
  choice: { kind: string; options: unknown[]; context: unknown },
  index: number,
): Record<string, unknown> {
  assert.ok(choice.options.length > 0, "choice without options");
  const option = choice.options[index % choice.options.length];
  const retry = { ...payload };
  if (choice.kind === "info") {
    const context = (choice.context ?? {}) as Record<string, unknown>;
    retry.given = {
      ...context,
      needsChoice: false,
      ...(context.kind === "number" || context.kind === "yes-no"
        ? { value: option }
        : { roleId: option }),
    };
  } else if (choice.kind === "mayor-redirect" || choice.kind === "redirect") {
    const first = option as { id?: string } | string;
    retry.redirectId = typeof first === "string" ? first : (first.id ?? "none");
  } else {
    throw new Error(`unsupported choice kind: ${choice.kind}`);
  }
  return retry;
}

function requireReplay<T extends { ok?: unknown }>(label: string, result: T): void {
  if (result.ok !== true) throw new Error(label + ": replay did not succeed");
}

function checkTerminal(
  ts: GameState,
  rustState: { phase?: string; winner?: { team?: string; reason?: string } },
  expect: { team: "good" | "evil"; reason: string },
  name: string,
): void {
  assert.equal(ts.phase, "over", name + ": complete game phase");
  assert.ok(ts.winner, name + ": complete game winner");
  assert.equal(ts.winner.team, expect.team, name + ": winner team");
  assert.equal(ts.winner.reason, expect.reason, name + ": winner reason");
  assert.equal(rustState.phase, "over", name + ": Rust complete game phase");
  assert.equal(rustState.winner?.team, expect.team, name + ": Rust winner team");
  assert.equal(rustState.winner?.reason, expect.reason, name + ": Rust winner reason");
}

class Game {
  readonly name: string;
  ts: GameState;
  rustState: unknown;
  readonly divergences: string[] = [];
  readonly events: DomainEvent[] = [];
  choiceIndex: number | null = null;
  lastApplied: Command | null = null;
  ruleVersions = new Set<string>();

  readonly ruleset?: string;

  constructor(name: string, count: number, ruleset?: string) {
    this.name = name;
    this.ruleset = ruleset;
    this.ts = createGame(count);
    this.rustState = clone(this.ts);
    exact(`${name}: initial state`, this.ts, this.rustState);
  }

  private assertAlignment(): void {
    const players =
      (this.rustState as { players?: Record<string, { team?: string }> }).players ?? {};
    for (const id of this.ts.order) {
      const expected = realTeamOf(this.ts.players[id]);
      assert.equal(this.ts.players[id]?.team, expected, this.name + ": TS alignment " + id);
      assert.equal(players[id]?.team, expected, this.name + ": Rust alignment " + id);
    }
  }

  private syncRust(state: unknown): void {
    this.rustState = state;
  }

  command(
    type: string,
    payload: Record<string, unknown> = {},
    options: { version?: string; idempotent?: boolean } = {},
  ): Record<string, unknown> {
    const version = options.version ?? this.ruleset;
    const envelope = nextCommand(type, payload, version);
    if (version) this.ruleVersions.add(version);
    envelopes += 1;
    const beforeRust = clone(this.rustState);

    const tsValidate = validateCommand(this.ts, envelope);
    const rustValidate = rust("validate_command", beforeRust, envelope);
    exact(`${this.name}/${type}: validate`, tsValidate, rustValidate);

    const tsPreview = previewCommand(this.ts, envelope);
    const rustPreview = rust("preview_command", beforeRust, envelope);
    exact(`${this.name}/${type}: preview`, tsPreview, rustPreview);

    let applied = envelope;
    let result = this.applyPair(applied);
    for (let guard = 0; guard < 4 && result.status === "requires-storyteller-choice"; guard += 1) {
      const choice = (result as { choice: { kind: string; options: unknown[]; context: unknown } })
        .choice;
      const index = this.choiceIndex ?? serial % choice.options.length;
      this.choiceIndex = null;
      retries += 1;
      applied = { ...applied, payload: retryPayload(applied.payload ?? {}, choice, index) };
      result = this.applyPair(applied);
    }
    if (result.status !== "allowed") reject(this.name + "/" + type, result);
    this.lastApplied = applied;
    const resultEvents = (result as { events?: DomainEvent[] }).events;
    if (Array.isArray(resultEvents)) this.events.push(...resultEvents);

    const conflict = {
      ...applied,
      payload: Object.assign({}, applied.payload, { __conflict: true }),
    };
    const tsConflict = applyCommand(clone(this.ts), conflict);
    const rustConflict = rust("apply_command", clone(this.rustState), conflict).result;
    exact(type + ": conflict result", tsConflict, rustConflict);
    assert.equal(
      tsConflict.status,
      "rejected",
      this.name + "/" + type + ": changed payload conflicts",
    );
    assert.equal(
      (tsConflict as { errorCode?: string }).errorCode,
      "command-id-conflict",
      this.name + "/" + type + ": conflict code",
    );

    const tsBeforeRetry = clone(this.ts);
    const rustBeforeRetry = clone(this.rustState);
    const tsAgain = applyCommand(this.ts, applied);
    const rustAgain = rust("apply_command", clone(this.rustState), applied);
    exact(type + ": idempotent result", tsAgain, rustAgain.result);
    assert.equal(
      (tsAgain as { idempotent?: boolean }).idempotent,
      true,
      this.name + "/" + type + ": TS retry is idempotent",
    );
    assert.equal(
      (rustAgain.result as { idempotent?: boolean }).idempotent,
      true,
      this.name + "/" + type + ": Rust retry is idempotent",
    );
    assert.ok(rustAgain.state !== undefined, this.name + "/" + type + ": Rust retry returns state");
    exact(type + ": idempotent TS state", tsBeforeRetry, this.ts);
    exact(type + ": idempotent Rust state", rustBeforeRetry, rustAgain.state);

    if (injectDivergence && type === "startGame") {
      const corrupted = clone(this.rustState) as GameState;
      corrupted.notes = `${corrupted.notes ?? ""} `;
      assert.throws(
        () => exact(`${type}: injected`, this.ts, corrupted),
        /expected|actual|fields/,
        "injected divergence was not detected",
      );
      observe("injected-divergence");
    }
    return result as unknown as Record<string, unknown>;
  }

  commandAny(
    label: string,
    type: string,
    payload: Record<string, unknown> = {},
    options: { version?: string } = {},
  ): CommandResult {
    const version = options.version ?? this.ruleset;
    const envelope = nextCommand(type, payload, version);
    envelopes += 1;
    if (version) this.ruleVersions.add(version);
    const beforeRust = clone(this.rustState);
    const tsProbe = validateCommand(this.ts, envelope);
    const rustProbe = rust("validate_command", beforeRust, envelope);
    exact(this.name + "/" + label + ": validate", tsProbe, rustProbe);
    exact(
      this.name + "/" + label + ": preview",
      previewCommand(this.ts, envelope),
      rust("preview_command", beforeRust, envelope),
    );
    const result = this.applyPair(envelope);
    if (result.status === "allowed") {
      const events = (result as { events?: DomainEvent[] }).events;
      if (Array.isArray(events)) this.events.push(...events);
    }
    return result;
  }

  probeEnvelope(label: string, envelope: Command, expectCode?: string): void {
    const tsBefore = clone(this.ts);
    const rustBefore = clone(this.rustState);
    exact(
      this.name + "/" + label + ": validate",
      validateCommand(this.ts, envelope),
      rust("validate_command", clone(this.rustState), envelope),
    );
    exact(
      this.name + "/" + label + ": preview",
      previewCommand(this.ts, envelope),
      rust("preview_command", clone(this.rustState), envelope),
    );
    const appliedTs = applyCommand(this.ts, envelope);
    const appliedRust = rust("apply_command", this.rustState, envelope);
    exact(this.name + "/" + label + ": apply", appliedTs, appliedRust.result);
    assert.equal(appliedTs.status, "rejected", this.name + "/" + label + ": apply rejected");
    assert.ok(
      appliedRust.state !== undefined,
      this.name + "/" + label + ": Rust rejection returns state",
    );
    if (expectCode) {
      assert.equal(
        (appliedTs as { errorCode?: string }).errorCode,
        expectCode,
        this.name + "/" + label + ": apply code",
      );
    }
    exact(this.name + "/" + label + ": TS rejection atomicity", tsBefore, this.ts);
    exact(this.name + "/" + label + ": Rust rejection atomicity", rustBefore, this.rustState);
  }

  private applyPair(envelope: Command): CommandResult {
    const stepLocalRust = rust("apply_command", clone(this.ts), envelope);
    const tsResult = applyCommand(this.ts, envelope);
    const independent = rust("apply_command", clone(this.rustState), envelope);
    if (independent.state !== undefined) this.syncRust(independent.state);
    const expected = stepLocalRust.result as CommandResult;
    if (wire(expected) !== wire(independent.result)) {
      throw new Error(
        safeDifference(
          `${envelope.type}#${envelope.id}: local/independent result`,
          expected,
          independent.result,
        ),
      );
    }
    exact(`${envelope.type}#${envelope.id}: result`, tsResult, expected);
    exact(`${this.name}/${envelope.type}: state`, this.ts, this.rustState);
    return tsResult;
  }

  tsPlayerUsed(id: string, flag: string): boolean {
    return this.ts.players[id]?.used?.[flag] === true;
  }

  rustRoleOf(id: string): string | null {
    const players = (this.rustState as { players?: Record<string, { roleId?: string }> })
      .players as Record<string, { roleId?: string }>;
    return players[id]?.roleId ?? null;
  }

  replayCheck(): void {
    const tsReplay = replay(this.ts.journal);
    if (!tsReplay.ok)
      reject(this.name + ": replay", tsReplay as unknown as Record<string, unknown>);
    const rustReplay = rust("replay", this.rustState, null);
    exact(this.name + ": replay", tsReplay, rustReplay);
    if (rustReplay.ok !== true)
      reject(this.name + ": replay", rustReplay as Record<string, unknown>);
    const replayed = tsReplay as { state: GameState; events: DomainEvent[] };
    exact(this.name + ": replayed state", this.ts, replayed.state);
    exact(this.name + ": replayed events", this.events, replayed.events);
    observe("replay");
  }

  undoRedoCheck(): void {
    const journal = this.ts.journal;
    if (!journal || !journal.base || journal.entries.length === 0) return;
    let index = -1;
    for (let at = journal.entries.length - 1; at >= 0; at -= 1) {
      if (journal.entries[at]?.undoable) {
        index = at;
        break;
      }
    }
    if (index < 0) return;
    const entries = journal.entries.filter((_, at) => at !== index);
    const undoneTs = replay({ base: journal.base, entries });
    requireReplay(this.name + ": undo", undoneTs);
    const undone = undoneTs as { state: GameState };
    const undoneState = clone(this.rustState) as GameState;
    undoneState.journal = { base: journal.base, entries: clone(entries) };
    const undoneRust = rust("replay", undoneState, null);
    requireReplay(this.name + ": undo", undoneRust);
    const undoneRustState = undoneRust as { state: unknown };
    exact(this.name + ": undo state", undone.state, undoneRustState.state);

    const redoneTs = replay(journal);
    requireReplay(this.name + ": redo", redoneTs);
    const redone = redoneTs as { state: GameState };
    const redoneRust = rust("replay", this.rustState, null);
    requireReplay(this.name + ": redo", redoneRust);
    const redoneRustState = redoneRust as { state: unknown };
    exact(this.name + ": redo TS state", this.ts, redone.state);
    exact(this.name + ": redo Rust state", this.ts, redoneRustState.state);
    observe("undo-redo");
  }

  complete(expect: { team: "good" | "evil"; reason: string }): void {
    checkTerminal(
      this.ts,
      this.rustState as { phase?: string; winner?: { team?: string; reason?: string } },
      expect,
      this.name,
    );
    this.assertAlignment();
    this.replayCheck();
    this.undoRedoCheck();
    completeGames += 1;
  }

  partial(): void {
    assert.notEqual(this.ts.phase, "over", this.name + ": partial game must not finish");
    assert.equal(this.ts.winner ?? null, null, this.name + ": partial game has no winner");
    this.assertAlignment();
    this.replayCheck();
    this.undoRedoCheck();
    partialScenarios += 1;
  }

  startGame(assignment: Record<string, string>, bluffs: string[], drunkShownId?: string): void {
    const roles = Object.values(assignment);
    this.command("bagUpdate", {
      patch: {
        roles,
        bluffs,
        ...(drunkShownId ? { drunkShownId } : {}),
      },
    });
    this.command("startGame", { options: { assignment } });
    assert.equal(this.ts.phase, "night", `${this.name}: startGame phase`);
    this.assertAlignment();
    this.replayCheck();
  }

  startSeeded(count: number): void {
    const bag = presetBag("tb", count, 0);
    assert.ok(bag?.valid, this.name + ": a legal preset exists at " + count);
    this.command("bagUpdate", {
      patch: {
        roles: bag.roles,
        bluffs: bag.bluffs,
        ...(bag.drunkShownId ? { drunkShownId: bag.drunkShownId } : {}),
      },
    });
    this.command("startGame", { options: {} });
    assert.equal(this.ts.phase, "night", this.name + ": seeded startGame phase");
    assert.equal(Object.keys(this.ts.players).length, count, this.name + ": seeded count");
    this.assertAlignment();
    this.replayCheck();
  }

  finish(expect: { winner?: string; reason?: string; alive?: Record<string, boolean> } = {}): void {
    if (expect.winner) {
      assert.ok(this.ts.winner, `${this.name}: expected winner ${expect.winner}`);
      assert.equal(this.ts.winner.team, expect.winner, `${this.name}: winner team`);
      if (expect.reason) {
        assert.equal(this.ts.winner.reason, expect.reason, `${this.name}: winner reason`);
      }
    }
    for (const [id, alive] of Object.entries(expect.alive ?? {})) {
      assert.equal(this.ts.players[id]?.alive, alive, `${this.name}: player ${id} alive`);
    }
    this.replayCheck();
  }

  private firstStep() {
    return this.ts.night.queue.find((step) => !step.done && !step.skipped) ?? null;
  }

  private targetFor(roleId: string, mode: string, actorId: string | null): string[] {
    const order = this.ts.order;
    const offset = serial % order.length;
    const rotated = order.slice(offset).concat(order.slice(0, offset));
    if (mode === "two") {
      const other = rotated.find((id) => id !== actorId) ?? rotated[0]!;
      return [rotated[0]!, other === rotated[0] ? rotated[1]! : other];
    }
    if (mode === "one-other") {
      return [rotated.find((id) => id !== actorId) ?? rotated[1] ?? rotated[0]!];
    }
    if (mode === "one-any") return [rotated[0]!];
    void roleId;
    return [];
  }

  night(overrides: Record<string, Record<string, unknown>> = {}): void {
    let guard = 0;
    while (this.ts.phase === "night" && !this.ts.winner) {
      guard += 1;
      if (guard > 80) throw new Error(`${this.name}: night loop exhausted`);
      const step = this.firstStep();
      if (!step) {
        const waiting = this.ts.night.queue.find(
          (candidate) => candidate.pending?.kind === "demon-inheritance",
        );
        if (waiting) {
          const options = (waiting.pending?.options as { id: string }[]) ?? [];
          assert.ok(options.length > 0);
          const heir = options[serial % options.length]!;
          this.command("chooseDemonHeir", { stepKey: waiting.key, heirId: heir.id });
          observe("demon-heir");
          continue;
        }
        if (this.ts.night.queue.length === 0) break;
        this.command("endNight");
        break;
      }
      if (step.pending?.kind === "demon-inheritance") {
        const options = (step.pending.options as { id: string }[]) ?? [];
        assert.ok(options.length > 0, `${this.name}: heir options`);
        const heir = options[serial % options.length]!;
        this.command("chooseDemonHeir", { stepKey: step.key, heirId: heir.id });
        observe("demon-heir");
        continue;
      }
      const roleId = step.roleId ?? step.system ?? "system";
      const override = overrides[roleId] ?? {};
      const mode = step.targetMode ?? "none";
      const targets =
        (override.targets as string[] | undefined) ??
        this.targetFor(roleId, mode, step.actorId ?? null);
      const payload: Record<string, unknown> = { key: step.key };
      if (mode !== "none") payload.targetIds = targets;
      if (override.registrations) payload.registrations = override.registrations;
      if (override.redirectId) payload.redirectId = override.redirectId;
      if (override.given) payload.given = override.given;
      const beforeDone = this.ts.night.queue.filter((s) => s.done).length;
      this.command("completeNightStep", payload);
      const afterDone = this.ts.night.queue.filter((s) => s.done).length;
      assert.ok(afterDone > beforeDone, `${this.name}: step ${step.key} did not complete`);
      if (roleId === "imp") observe("imp-attack");
      if (roleId === "monk") observe("monk");
      if (roleId === "ravenkeeper") observe("ravenkeeper");
      if (roleId === "undertaker") observe("undertaker");
      if (roleId === "poisoner") observe("poisoner");
      if (roleId === "butler") observe("butler");
      if (roleId === "spy") observe("spy");
    }
    if (this.ts.phase === "night" && !this.ts.winner) {
      this.command("endNight");
    }
    assert.ok(
      this.ts.phase === "day" || this.ts.winner,
      `${this.name}: night did not reach day or a winner`,
    );
    if (this.ts.phase === "day") this.replayCheck();
  }

  day(
    options: {
      nominator?: string;
      nominee?: string;
      voters?: string[];
      slayer?: { slayer: string; target: string; registrations?: Record<string, boolean> };
      noExecution?: boolean;
      nominateOptions?: Record<string, unknown>;
      onVotes?: (nomination: unknown, game: Game) => void;
    } = {},
  ): void {
    if (this.ts.winner) return;
    if (this.ts.phase !== "day") throw new Error(`${this.name}: day from ${this.ts.phase}`);
    this.command("openNominations");
    if (options.slayer) {
      this.command("useSlayer", {
        slayerId: options.slayer.slayer,
        targetId: options.slayer.target,
        ...(options.slayer.registrations ? { options: { recluseRegistersDemon: true } } : {}),
      });
      observe("slayer");
      if (this.ts.winner) return;
    }
    const alive = this.ts.order.filter((id) => this.ts.players[id]?.alive);
    const nominator = options.nominator ?? alive[serial % alive.length]!;
    const nominee = options.nominee ?? alive.find((id) => id !== nominator) ?? alive[0]!;
    this.command("nominate", {
      nominatorId: nominator,
      nomineeId: nominee,
      ...(options.nominateOptions ? { options: options.nominateOptions } : {}),
    });
    if (this.ts.day.ended) {
      observe("virgin");
      this.replayCheck();
      return;
    }
    const nomination = this.ts.day.nominations.at(-1);
    assert.ok(nomination, `${this.name}: nomination`);
    const voters = options.voters ?? this.ts.order.filter((id) => this.ts.players[id]?.alive);
    this.command("recordVotes", { nominationId: nomination.id, voterIds: voters });
    options.onVotes?.(
      this.ts.day.nominations.find((item) => item.id === nomination.id),
      this,
    );
    if (!options.noExecution) {
      this.command("execute", { nominationId: nomination.id });
      observe("execution");
    }
    if (!this.ts.winner) this.command("endDay");
    assert.ok(
      String(this.ts.phase) === "night" || this.ts.winner,
      `${this.name}: day did not reach night or a winner`,
    );
    if (String(this.ts.phase) === "night") this.replayCheck();
  }
}

function scenarioBaseline8(): void {
  const game = new Game("baseline-8", 8);
  game.startGame(
    {
      "1": "washerwoman",
      "2": "librarian",
      "3": "investigator",
      "4": "chef",
      "5": "empath",
      "6": "butler",
      "7": "poisoner",
      "8": "imp",
    },
    ["soldier", "saint", "recluse"],
  );
  game.night({ poisoner: { targets: ["1"] } });
  game.day({ nominator: "1", nominee: "7" });
  game.night({ imp: { targets: ["5"] } });
  game.day({ nominator: "2", nominee: "8" });
  game.complete({ team: "good", reason: "demon-dead" });
}

function scenarioSlayer(): void {
  const game = new Game("slayer", 7);
  game.startGame(
    {
      "1": "virgin",
      "2": "slayer",
      "3": "soldier",
      "4": "chef",
      "5": "mayor",
      "6": "spy",
      "7": "imp",
    },
    ["saint", "recluse", "butler"],
  );
  game.night({ imp: { targets: ["4"] } });
  game.day({ slayer: { slayer: "2", target: "7" } });
  game.complete({ team: "good", reason: "demon-dead" });
}

function scenarioSaint(): void {
  const game = new Game("saint", 8);
  game.startGame(
    {
      "1": "saint",
      "2": "slayer",
      "3": "soldier",
      "4": "chef",
      "5": "mayor",
      "6": "empath",
      "7": "spy",
      "8": "imp",
    },
    ["virgin", "recluse", "butler"],
  );
  game.night({ imp: { targets: ["4"] } });
  game.day({ nominator: "2", nominee: "1" });
  game.complete({ team: "evil", reason: "saint" });
}

function scenarioMayor(): void {
  const game = new Game("mayor", 7);
  game.startGame(
    {
      "1": "mayor",
      "2": "soldier",
      "3": "chef",
      "4": "empath",
      "5": "undertaker",
      "6": "spy",
      "7": "imp",
    },
    ["saint", "virgin", "slayer"],
  );
  game.night();
  game.day({ noExecution: true });
  game.night({ imp: { targets: ["3"] } });
  game.day({ noExecution: true });
  game.night({ imp: { targets: ["4"] } });
  game.day({ noExecution: true });
  game.night({ imp: { targets: ["5"] } });
  game.day({ noExecution: true });
  game.night({ imp: { targets: ["6"] } });
  game.day({ noExecution: true });
  game.complete({ team: "good", reason: "mayor" });
}

function scenarioMonk(): void {
  const game = new Game("monk", 7);
  game.startGame(
    {
      "1": "monk",
      "2": "soldier",
      "3": "chef",
      "4": "empath",
      "5": "undertaker",
      "6": "spy",
      "7": "imp",
    },
    ["saint", "virgin", "slayer"],
  );
  game.night();
  game.day({ noExecution: true });
  game.night({ monk: { targets: ["3"] }, imp: { targets: ["3"] } });
  assert.equal(game.ts.players["3"]?.alive, true, "the Monk protects the Chef");
  game.day({ nominator: "2", nominee: "7" });
  game.complete({ team: "good", reason: "demon-dead" });
}

function scenarioTwoAlive(): void {
  const game = new Game("two-alive", 5);
  game.startGame(
    {
      "1": "soldier",
      "2": "chef",
      "3": "empath",
      "4": "spy",
      "5": "imp",
    },
    [],
  );
  game.night();
  game.day({ noExecution: true });
  game.night({ imp: { targets: ["2"] } });
  game.day({ noExecution: true });
  game.night({ imp: { targets: ["3"] } });
  game.day({ noExecution: true });
  game.night({ imp: { targets: ["4"] } });
  game.complete({ team: "evil", reason: "two-alive" });
}

function scenarioVirgin(): void {
  const game = new Game("virgin", 7);
  game.startGame(
    {
      "1": "virgin",
      "2": "slayer",
      "3": "soldier",
      "4": "chef",
      "5": "mayor",
      "6": "spy",
      "7": "imp",
    },
    ["saint", "recluse", "butler"],
  );
  game.night({ imp: { targets: ["4"] } });
  game.day({ nominator: "2", nominee: "1" });
  game.partial();
}

function scenarioScarletWoman(): void {
  const game = new Game("scarlet-woman", 7);
  game.startGame(
    {
      "1": "scarletwoman",
      "2": "soldier",
      "3": "chef",
      "4": "empath",
      "5": "undertaker",
      "6": "mayor",
      "7": "imp",
    },
    ["saint", "virgin", "slayer"],
  );
  game.night({ imp: { targets: ["3"] } });
  game.day({ nominator: "2", nominee: "7" });
  assert.equal(game.rustRoleOf("1"), "imp", "the Scarlet Woman inherits");
  game.partial();
}

function scenarioRavenkeeper(): void {
  const game = new Game("ravenkeeper", 8);
  game.startGame(
    {
      "1": "ravenkeeper",
      "2": "soldier",
      "3": "chef",
      "4": "empath",
      "5": "undertaker",
      "6": "saint",
      "7": "spy",
      "8": "imp",
    },
    ["virgin", "slayer", "butler"],
  );
  game.night();
  game.day({ nominator: "2", nominee: "7" });
  game.night({ imp: { targets: ["1"] } });
  assert.equal(
    game.tsPlayerUsed("1", "ravenkeeper") ||
      game.ts.night.queue.some((step) => step.roleId === "ravenkeeper" && step.done),
    true,
    "the Ravenkeeper died at night and used the ability",
  );
  game.partial();
}

function scenarioMayorRedirect(): void {
  const game = new Game("mayor-redirect", 7);
  game.startGame(
    {
      "1": "mayor",
      "2": "soldier",
      "3": "chef",
      "4": "empath",
      "5": "undertaker",
      "6": "spy",
      "7": "imp",
    },
    ["saint", "virgin", "slayer"],
  );
  game.night();
  game.day({ noExecution: true });
  game.choiceIndex = 0;
  game.night({ imp: { targets: ["1"] } });
  game.partial();
}

function scenarioSelfKill(): void {
  const game = new Game("imp-self-kill", 10);
  game.startGame(
    {
      "1": "imp",
      "2": "baron",
      "3": "spy",
      "4": "chef",
      "5": "empath",
      "6": "undertaker",
      "7": "mayor",
      "8": "soldier",
      "9": "butler",
      "10": "saint",
    },
    ["virgin", "slayer", "recluse"],
  );
  game.night();
  game.day({ noExecution: true });
  game.night({ imp: { targets: ["1"] } });
  game.day({ noExecution: true });
  assert.ok(
    game.rustRoleOf("2") === "imp" || game.rustRoleOf("3") === "imp",
    "a living Minion inherits the Imp role",
  );
  game.partial();
}

function scenarioSpyRecluse(): void {
  const game = new Game("spy-recluse", 8);
  game.startGame(
    {
      "1": "slayer",
      "2": "chef",
      "3": "empath",
      "4": "undertaker",
      "5": "soldier",
      "6": "recluse",
      "7": "spy",
      "8": "imp",
    },
    ["virgin", "saint", "butler"],
  );
  game.night();
  game.day({
    slayer: { slayer: "1", target: "6", registrations: { recluseRegistersDemon: true } },
  });
  assert.equal(game.rustRoleOf("6"), "recluse", "the Recluse keeps the real role");
  assert.ok(game.tsPlayerUsed("1", "slayer"), "the Slayer spends the shot");
  game.partial();
}

function scenarioDrunk(): void {
  const game = new Game("drunk", 6);
  game.startGame(
    {
      "1": "drunk",
      "2": "chef",
      "3": "soldier",
      "4": "mayor",
      "5": "spy",
      "6": "imp",
    },
    [],
    "empath",
  );
  game.night();
  assert.equal(game.rustRoleOf("1"), "drunk", "the Drunk keeps the real role");
  game.partial();
}

function scenarioFortuneTeller(): void {
  const game = new Game("fortune-teller", 7);
  game.startGame(
    {
      "1": "fortuneteller",
      "2": "chef",
      "3": "empath",
      "4": "undertaker",
      "5": "soldier",
      "6": "spy",
      "7": "imp",
    },
    ["saint", "virgin", "slayer"],
  );
  game.night({ fortuneteller: { targets: ["7", "2"] } });
  game.partial();
}

function scenarioSoldier(): void {
  const game = new Game("soldier", 7);
  game.startGame(
    {
      "1": "soldier",
      "2": "chef",
      "3": "empath",
      "4": "undertaker",
      "5": "mayor",
      "6": "spy",
      "7": "imp",
    },
    ["saint", "virgin", "slayer"],
  );
  game.night();
  game.day({ noExecution: true });
  game.night({ imp: { targets: ["1"] } });
  assert.equal(game.ts.players["1"]?.alive, true, "the Soldier survives the Demon");
  game.partial();
}

function scenarioDeadVote(): void {
  const game = new Game("dead-vote", 7);
  game.startGame(
    {
      "1": "soldier",
      "2": "chef",
      "3": "empath",
      "4": "undertaker",
      "5": "mayor",
      "6": "spy",
      "7": "imp",
    },
    ["saint", "virgin", "slayer"],
  );
  game.night();
  game.day({ noExecution: true });
  game.night({ imp: { targets: ["3"] } });
  const alive = game.ts.order.filter((id) => game.ts.players[id]?.alive);
  game.day({ voters: [...alive, "3"], noExecution: true });
  assert.equal(game.ts.players["3"]?.voteToken, false, "a dead vote is consumed");
  game.partial();
}

function scenarioButler(): void {
  const game = new Game("butler", 8);
  game.startGame(
    {
      "1": "butler",
      "2": "chef",
      "3": "empath",
      "4": "undertaker",
      "5": "mayor",
      "6": "soldier",
      "7": "spy",
      "8": "imp",
    },
    ["saint", "virgin", "slayer"],
  );
  game.night();
  game.day({ noExecution: true });
  game.night({ butler: { targets: ["2"] }, imp: { targets: ["3"] } });
  const alive = game.ts.order.filter((id) => game.ts.players[id]?.alive);
  game.day({
    voters: alive.filter((id) => id !== "2"),
    noExecution: true,
    onVotes: (nomination) => {
      const votes = (nomination as { votes?: { voterId?: string }[] }).votes ?? [];
      assert.equal(
        votes.some((vote) => vote.voterId === "1"),
        false,
        "the Butler votes only with the master",
      );
    },
  });
  game.partial();
}

function scenarioBaron(): void {
  const game = new Game("baron", 9);
  game.startGame(
    {
      "1": "baron",
      "2": "chef",
      "3": "empath",
      "4": "mayor",
      "5": "butler",
      "6": "drunk",
      "7": "recluse",
      "8": "saint",
      "9": "imp",
    },
    ["washerwoman", "librarian", "investigator"],
    "fortuneteller",
  );
  const values = Object.values(game.ts.players);
  assert.equal(values.filter((player) => player.team === "good").length, 7, "Baron shifts two");
  game.partial();
}

function scenarioPoisonedInfo(): void {
  const game = new Game("poisoned-info", 7);
  game.startGame(
    {
      "1": "poisoner",
      "2": "empath",
      "3": "chef",
      "4": "soldier",
      "5": "mayor",
      "6": "undertaker",
      "7": "imp",
    },
    ["saint", "virgin", "slayer"],
  );
  game.night({ poisoner: { targets: ["2"] } });
  game.partial();
}

function scenarioVirginSpy(): void {
  const game = new Game("virgin-spy", 7);
  game.startGame(
    {
      "1": "virgin",
      "2": "spy",
      "3": "chef",
      "4": "empath",
      "5": "mayor",
      "6": "soldier",
      "7": "imp",
    },
    ["saint", "recluse", "butler"],
  );
  game.night();
  game.day({
    nominator: "2",
    nominee: "1",
    nominateOptions: { spyRegistersTownsfolk: true },
  });
  assert.equal(game.ts.day.ended, true, "the Spy nominator triggers the Virgin");
  game.partial();
}

function scenarioSeededSetups(): void {
  for (let count = 5; count <= 15; count += 1) {
    const game = new Game("seeded-" + count, count);
    game.startSeeded(count);
    game.partial();
  }
}

const RULESET_VERSIONS = [
  "tb-bmr-snv-2026-11-10",
  "tb-bmr-snv-2026-11-16",
  "tb-bmr-snv-2026-11-17",
  "tb-bmr-snv-2026-11-17.1",
  "tb-bmr-snv-2026-11-17.2",
  "tb-bmr-snv-2026-11-17.3",
  "tb-bmr-snv-2026-11-17.4",
  "tb-bmr-snv-2026-11-18",
  "tb-bmr-snv-2026-11-19",
  "tb-bmr-snv-2026-11-20",
  "tb-bmr-snv-2026-11-20.1",
  "tb-bmr-snv-2026-11-21",
  "tb-bmr-snv-2026-11-21.1",
  "tb-bmr-snv-2026-11-23",
  "tb-bmr-snv-2026-11-24",
];

function scenarioHistory(version: string, index: number): void {
  const probe = new Game("history-" + index + "-probe", 7, version);
  probe.startGame(
    {
      "1": "poisoner",
      "2": "washerwoman",
      "3": "chef",
      "4": "empath",
      "5": "soldier",
      "6": "mayor",
      "7": "imp",
    },
    ["saint", "virgin", "slayer"],
  );
  probe.commandAny("set-order", "setOrder", {
    order: [...probe.ts.order].reverse(),
  });
  const livingStep = probe.ts.night.queue.find(
    (step) => step.actorId && probe.ts.players[step.actorId]?.alive,
  );
  if (livingStep) {
    probe.commandAny("skip-living-step", "skipStep", { key: livingStep.key });
  }
  probe.replayCheck();
  probe.undoRedoCheck();

  const attack = new Game("history-" + index + "-attack", 7, version);
  attack.startGame(
    {
      "1": "poisoner",
      "2": "washerwoman",
      "3": "chef",
      "4": "empath",
      "5": "soldier",
      "6": "mayor",
      "7": "imp",
    },
    ["saint", "virgin", "slayer"],
  );
  attack.night();
  attack.day({ noExecution: true });
  attack.night({ imp: { targets: ["3"] } });
  attack.replayCheck();
  attack.undoRedoCheck();

  const succession = new Game("history-" + index + "-succession", 7, version);
  succession.startGame(
    {
      "1": "scarletwoman",
      "2": "soldier",
      "3": "chef",
      "4": "empath",
      "5": "mayor",
      "6": "undertaker",
      "7": "imp",
    },
    ["saint", "virgin", "slayer"],
  );
  succession.night();
  succession.day({ nominator: "2", nominee: "7" });
  assert.notEqual(succession.ts.phase, "over", "history " + index + ": succession continues");
  succession.replayCheck();
  succession.undoRedoCheck();
  historicalVersions += 1;
}

function scenarioHistoricalRulesets(): void {
  RULESET_VERSIONS.forEach((version, index) => scenarioHistory(version, index));
}

function negativeControls(): void {
  assert.throws(
    () =>
      checkTerminal(
        {
          phase: "over",
          winner: { team: "good", reason: "demon-dead" },
        } as unknown as GameState,
        { phase: "over", winner: { team: "good", reason: "demon-dead" } },
        { team: "evil", reason: "demon-dead" },
        "negative-winner",
      ),
    /winner team/,
    "a wrong terminal winner must fail",
  );
  assert.throws(
    () => requireReplay("negative-replay", replay({ base: null, entries: [] })),
    /replay did not succeed/,
    "a replay failure must fail",
  );
  assert.throws(
    () => exact("negative-idempotent", { notes: "before" }, { notes: "after" }),
    /expected|actual|fields/,
    "a changed retry state must fail",
  );
  observe("negative-control");
}

function scenarioEnvelopePrecedence(): void {
  const game = new Game("envelope-precedence", 5);
  game.startGame(
    {
      "1": "soldier",
      "2": "chef",
      "3": "empath",
      "4": "spy",
      "5": "imp",
    },
    [],
  );
  const base = game.lastApplied;
  assert.ok(base, "envelope precedence: a stored command exists");
  const changed: Command = {
    ...base,
    payload: Object.assign({}, base.payload, {
      options: { assignment: { "1": "imp" } },
    }),
  };
  game.probeEnvelope("changed-domain-payload", changed, "command-id-conflict");
  game.probeEnvelope("unknown-type", { ...base, type: "__unknown" }, "command-unknown");
  game.probeEnvelope("invalid-timestamp", { ...base, at: "not-a-date" }, "command-at");
  game.probeEnvelope(
    "unsupported-version",
    { ...base, rulesetVersion: "tb-bmr-snv-1999-01-01" },
    "ruleset-version-unsupported",
  );
  game.probeEnvelope(
    "invalid-payload-type",
    { ...base, payload: "not-an-object" as unknown as Record<string, unknown> },
    "command-payload",
  );
  regressionScenarios += 1;
}

function run(): void {
  if (args.includes("--negative-controls")) {
    negativeControls();
    console.log("Trouble Brewing negative controls: passed");
    return;
  }
  const runIf = (name: string, scenario: () => void) => {
    if (!process.env.TB_ONLY || name.includes(process.env.TB_ONLY)) scenario();
  };
  runIf("scenarioBaseline8", () => {
    scenarioBaseline8();
  });
  runIf("scenarioSlayer", () => {
    scenarioSlayer();
  });
  runIf("scenarioSaint", () => {
    scenarioSaint();
  });
  runIf("scenarioMayor", () => {
    scenarioMayor();
  });
  runIf("scenarioMonk", () => {
    scenarioMonk();
  });
  runIf("scenarioEnvelopePrecedence", () => {
    scenarioEnvelopePrecedence();
  });
  runIf("scenarioTwoAlive", () => {
    scenarioTwoAlive();
  });
  runIf("scenarioHistoricalRulesets", () => {
    scenarioHistoricalRulesets();
  });
  runIf("scenarioSeededSetups", () => {
    scenarioSeededSetups();
  });
  runIf("scenarioVirgin", () => {
    scenarioVirgin();
  });
  runIf("scenarioScarletWoman", () => {
    scenarioScarletWoman();
  });
  runIf("scenarioRavenkeeper", () => {
    scenarioRavenkeeper();
  });
  runIf("scenarioMayorRedirect", () => {
    scenarioMayorRedirect();
  });
  runIf("scenarioSelfKill", () => {
    scenarioSelfKill();
  });
  runIf("scenarioSpyRecluse", () => {
    scenarioSpyRecluse();
  });
  runIf("scenarioDrunk", () => {
    scenarioDrunk();
  });
  runIf("scenarioFortuneTeller", () => {
    scenarioFortuneTeller();
  });
  runIf("scenarioSoldier", () => {
    scenarioSoldier();
  });
  runIf("scenarioDeadVote", () => {
    scenarioDeadVote();
  });
  runIf("scenarioButler", () => {
    scenarioButler();
  });
  runIf("scenarioBaron", () => {
    scenarioBaron();
  });
  runIf("scenarioPoisonedInfo", () => {
    scenarioPoisonedInfo();
  });
  runIf("scenarioVirginSpy", () => {
    scenarioVirginSpy();
  });
  console.log(
    `Trouble Brewing differential: ${compared} comparisons, ${envelopes} command envelopes (${serial} commands, ${retries} retries), ${completeGames} complete games, ${partialScenarios} partial scenarios, ${historicalVersions} historical rulesets, ${regressionScenarios} regression scenarios, ${observed.size} mechanics, no divergence`,
  );
  console.log([...observed].map(([key, count]) => `${key}=${count}`).join(" "));
}

run();
