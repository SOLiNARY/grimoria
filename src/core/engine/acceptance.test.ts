// Acceptance: a game that only ran setup must reach a real finale through the
// engine's own command flow, with no direct state writes and no screen.
//
// Every step is chosen from the engine's legal options: candidate target sets
// come from `targetBounds` and `infoForStep`, a false-information answer comes
// from `infoForStep().options`, and redirects and Demon heirs come from the
// `requires-storyteller-choice` result. Every command is validated before it is
// applied, so a rejected command fails the test instead of being skipped.
import test from "node:test";
import assert from "node:assert/strict";
import { createGame, orderedPlayers, publicGameView, validateState } from "../model/state.ts";
import {
  validateCommand,
  applyCommand,
  canonicalState,
  infoForStep,
  currentStep,
  demonChangePending,
  madnessReviewsDue,
  leader,
  replay,
} from "./index.ts";
import { presetBag } from "../model/presets.ts";
import { badMoonRisingScript, sectsAndVioletsScript } from "../model/scripts.ts";
import { ALL_ROLES, roleTeam } from "../model/rules.ts";
import type { Command, CommandResult, GameState, NightStep, Script } from "../model/types.ts";
import type { InfoResult } from "./index.ts";

type Host = {
  attempt: (type: string, payload?: Record<string, unknown>) => ValidationResult;
  run: (
    type: string,
    payload?: Record<string, unknown>,
    options?: { journal?: boolean },
  ) => HostResult;
  trace: string[];
};

type ValidationResult = {
  status: string;
  errorCode?: string | null;
  reason?: string;
  choice?: { kind: string; options: unknown[]; context: Record<string, unknown> };
};

type HostResult = {
  status: string;
  followUp?: { type?: string; options?: unknown[] } | null;
};

function normalizeValidation(result: CommandResult): ValidationResult {
  if (result.status === "rejected") {
    return { status: result.status, errorCode: result.errorCode, reason: result.reason };
  }
  if (result.status === "requires-storyteller-choice") {
    return {
      status: result.status,
      errorCode: result.errorCode,
      choice: {
        kind: result.choice.kind,
        options: result.choice.options,
        context: (result.choice.context as Record<string, unknown> | null) ?? {},
      },
    };
  }
  return { status: result.status };
}

function normalizeHostResult(result: CommandResult): HostResult {
  return result.status === "allowed"
    ? { status: result.status, followUp: result.followUp }
    : { status: result.status };
}

const INFO_ROLES = ["washerwoman", "librarian", "investigator"];

// One id sequence per test process: a setup host and the driver share the same
// game, so their command ids must not collide in the idempotency ledger.
let hostSequence = 0;

// A small deterministic PRNG: the sampled test must give the same game for the
// same seed on every run.
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(list: T[], rng: () => number): T[] {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function living(state: GameState) {
  return orderedPlayers(state).filter((player) => player.alive);
}

/** The host: it only validates and applies commands, and records the journal. */
function makeHost(state: GameState): Host {
  const trace: string[] = [];
  const attempt = (type: string, payload: Record<string, unknown> = {}): ValidationResult =>
    normalizeValidation(
      validateCommand(state, { id: "acceptance-" + ++hostSequence, type, payload }),
    );
  const run = (
    type: string,
    payload: Record<string, unknown> = {},
    { journal = false }: { journal?: boolean } = {},
  ) => {
    const command: Command = { id: "acceptance-" + ++hostSequence, type, payload };
    const validation = normalizeValidation(validateCommand(state, command));
    assert.equal(
      validation.status,
      "allowed",
      type + " must be a legal option: " + JSON.stringify(validation),
    );
    const before = state.log.length;
    const result = applyCommand(state, command);
    assert.equal(result.status, "allowed", type + " must apply");
    assert.deepEqual(validateState(state), [], type + " must leave a valid state");
    const added = state.log.length - before;
    if (journal) assert.ok(added > 0, type + " must be explained in the journal");
    trace.push(type);
    return normalizeHostResult(result);
  };
  return { attempt, run, trace };
}

/** A false-information answer taken from the engine's own option list. */
function givenFrom(info: InfoResult, rng: () => number): InfoResult | undefined {
  if (!info || !info.needsChoice) return undefined;
  const options = Array.isArray(info.options) && info.options.length ? info.options : [undefined];
  const option = options[Math.floor(rng() * options.length)];
  if (info.kind === "number") return { ...info, value: option ?? 0, needsChoice: false };
  if (info.kind === "yes-no") return { ...info, value: option ?? false, needsChoice: false };
  if (info.kind === "character" || info.kind === "one-of-two")
    return { ...info, roleId: (option as string | null) ?? null, needsChoice: false };
  if (info.kind === "role-pair" || info.kind === "player-pair")
    return { ...info, pair: String(option).split("|"), needsChoice: false };
  return { ...info, needsChoice: false };
}

/** Every legal target set for one step, in the engine's declared target mode. */
function targetCandidates(state: GameState, step: NightStep, rng: () => number): string[][] {
  const alive = living(state);
  const all = orderedPlayers(state);
  const others = alive.filter((player) => player.id !== step.actorId);
  if (step.targetMode === "one-other") {
    return others.length ? shuffled(others, rng).map((player) => [player.id]) : [[]];
  }
  if (step.targetMode === "one-any") {
    const pool = shuffled(alive.length ? alive : all, rng);
    // Bad Moon Rising steps may ask for several targets (the first-night
    // Lunatic's Minion tips take one per Minion in play).
    const need = Math.max(1, step.minTargets || 1);
    if (need > 1) {
      const out: string[][] = [];
      for (let index = 0; index + need <= pool.length; index += 1)
        out.push(pool.slice(index, index + need).map((player) => player.id));
      return out;
    }
    return pool.map((player) => [player.id]);
  }
  if (step.targetMode === "two") {
    // The Fortune Teller may name themself or a dead player, so every distinct
    // pair of existing players is legal; two living players are preferred.
    const pool = others.length >= 2 ? others : all;
    const order = shuffled(pool, rng);
    const out = [];
    for (let i = 0; i < order.length; i += 1) {
      for (let j = i + 1; j < order.length; j += 1) out.push([order[i].id, order[j].id]);
    }
    return out;
  }
  return [[]];
}

function chooseHeir(state: GameState, host: Host, step: NightStep, rng: () => number) {
  const options = (step.pending && step.pending.options) || [];
  if (!options.length) return false;
  const pick = options[Math.floor(rng() * options.length)] as { id: string };
  host.run("chooseDemonHeir", { stepKey: step.key, heirId: pick.id }, { journal: true });
  return true;
}

/** Resolve the whole night from the engine's queue and legal options. */
function playNight(state: GameState, host: Host, rng: () => number) {
  for (let guard = 0; guard < 200; guard += 1) {
    if (state.winner) return;
    const pending = demonChangePending(state);
    if (pending) {
      chooseHeir(state, host, pending, rng);
      continue;
    }
    const step = currentStep(state);
    if (!step) return;
    if (step.kind === "system") {
      host.run("completeNightStep", { key: step.key }, { journal: true });
      continue;
    }

    let completed = false;
    let lastReason = "no candidates";
    for (const targetIds of targetCandidates(state, step, rng)) {
      const info = infoForStep(state, step, { targetIds });
      const payload: {
        key: string;
        targetIds: string[];
        deathIds?: string[];
        drunkId?: string;
        roleId?: string;
        given?: InfoResult;
      } = { key: step.key, targetIds };
      // Cerenovus r3329: the step needs a player and a good character.
      if (step.roleId === "cerenovus" && step.roleChoices && step.roleChoices.length) {
        payload.roleId = step.roleChoices[0];
      }
      // The Sailor and the Innkeeper must name one of their choices as drunk.
      if ((step.roleId === "sailor" || step.roleId === "innkeeper") && targetIds.length) {
        payload.drunkId = targetIds[0];
      }
      // A step that declares characters takes the first offered one. The
      // Gambler's guess is mandatory; the Courtier's is optional and stays
      // empty only when no character is offered.
      if (step.roleChoices?.length) payload.roleId = step.roleChoices[0];
      // A killing step records the chosen deaths the same way the console does.
      if (step.canKill && targetIds.length) payload.deathIds = targetIds.slice();
      const given = givenFrom(info, rng);
      if (given) payload.given = given;
      const validation = host.attempt("completeNightStep", payload);
      lastReason = validation.errorCode || validation.reason || validation.status;
      if (validation.status === "allowed") {
        const result = host.run("completeNightStep", payload, { journal: true });
        if (result.followUp && result.followUp.type === "chooseDemonHeir") {
          const options = result.followUp.options || [];
          const pick = options[Math.floor(rng() * options.length)] as { id: string } | undefined;
          if (pick)
            host.run("chooseDemonHeir", { stepKey: step.key, heirId: pick.id }, { journal: true });
        }
        completed = true;
        break;
      }
      if (validation.status !== "requires-storyteller-choice") continue;
      if (validation.choice!.kind === "redirect") {
        const options = validation.choice!.options || [];
        const pick = options[Math.floor(rng() * options.length)] as { id: string };
        host.run("completeNightStep", { ...payload, redirectId: pick.id }, { journal: true });
        completed = true;
        break;
      }
      if (validation.choice!.kind === "info") {
        const options = validation.choice!.options || [];
        const option = options[Math.floor(rng() * options.length)];
        const answer = {
          ...validation.choice!.context,
          roleId: option,
          needsChoice: false,
        };
        if (host.attempt("completeNightStep", { ...payload, given: answer }).status === "allowed") {
          host.run("completeNightStep", { ...payload, given: answer }, { journal: true });
          completed = true;
          break;
        }
      }
    }
    assert.ok(
      completed ||
        host.attempt("skipStep", { key: step.key, reason: "actor unavailable" }).status ===
          "allowed",
      "no legal completion for " + (step.roleId || step.system) + ": " + lastReason,
    );
    if (!completed) {
      const actor = step.actorId ? state.players[step.actorId] : null;
      assert.ok(
        !actor || !actor.alive,
        "only a dead actor may be skipped: " + (step.roleId || step.system),
      );
      host.run(
        "skipStep",
        { key: step.key, reason: "the actor died or the step cannot resolve" },
        { journal: true },
      );
    }
  }
  assert.fail("the night queue did not finish");
}

/** Resolve one day: open nominations, nominate the first legal pair, execute. */
function playDay(state: GameState, host: Host) {
  if (host.attempt("openNominations", {}).status === "allowed")
    host.run("openNominations", {}, { journal: true });
  const alive = living(state);
  let nomination = null;
  let ballot: Ballot | undefined;
  for (const nominee of alive) {
    if (state.day.nominations.some((candidate) => candidate.nomineeId === nominee.id)) continue;
    for (const nominator of alive) {
      if (nominator.id === nominee.id) continue;
      if (state.day.nominations.some((candidate) => candidate.nominatorId === nominator.id))
        continue;
      if (
        host.attempt("nominate", { nominatorId: nominator.id, nomineeId: nominee.id }).status !==
        "allowed"
      )
        continue;
      host.run("nominate", { nominatorId: nominator.id, nomineeId: nominee.id }, { journal: true });
      ballot = {
        nominatorId: nominator.id,
        nomineeId: nominee.id,
        voterIds: alive.map((player) => player.id),
      };
      nomination = state.day.nominations[state.day.nominations.length - 1] || null;
      break;
    }
    if (nomination) break;
  }
  if (nomination) {
    assert.ok(ballot);
    host.run(
      "recordVotes",
      { nominationId: nomination.id, voterIds: ballot.voterIds },
      { journal: true },
    );
    if (state.scriptId === "tb") assertVotingBlock(state, [ballot], alive.length);
    host.run("execute", { nominationId: nomination.id }, { journal: true });
  }
  if (state.phase !== "over") {
    for (const effect of madnessReviewsDue(state)) {
      host.run(
        "madnessPenalty",
        {
          playerId: effect.targetId,
          effectId: effect.id,
          penalty: "none",
          reason: "The simulated Storyteller reviewed this madness condition.",
        },
        { journal: true },
      );
    }
    host.run("endDay", {}, { journal: true });
  }
}

/** Drive the game to a finale with the engine's own command flow. */
function playToFinale(state: GameState, rng: () => number) {
  const host = makeHost(state);
  for (let guard = 0; guard < 400 && state.phase !== "over"; guard += 1) {
    if (state.phase === "setup" || state.phase === "deal" || state.phase === "seat") {
      const check = host.attempt("startGame", { options: {} });
      assert.equal(check.status, "allowed", "startGame: " + JSON.stringify(check));
      host.run("startGame", { options: {} }, { journal: true });
      continue;
    }
    if (state.phase === "night") {
      if (currentStep(state)) playNight(state, host, rng);
      else host.run("endNight", {}, { journal: true });
      continue;
    }
    if (state.phase === "day") {
      playDay(state, host);
      continue;
    }
    assert.fail("unknown phase " + state.phase);
  }
  assert.equal(state.phase, "over", "the pipeline must reach a finale");
  assert.ok(state.winner, "the finale must declare a winner");
  assert.ok(
    state.log.some((entry) => entry.kind === "winner"),
    "the journal must explain the finale",
  );
  const replayed = replay(state.journal);
  assert.equal(replayed.ok, true, JSON.stringify(replayed));
  assert.deepEqual(
    canonicalState(replayed.state),
    canonicalState(state),
    "the finale replays from its journal",
  );
  assert.deepEqual(replayed.state.log, state.log, "the replay keeps the event log");
  assert.deepEqual(
    replayed.state.corrections,
    state.corrections,
    "the replay keeps the secret corrections",
  );
  return host;
}

test("a game that only ran setup reaches a Trouble Brewing finale through the command flow", () => {
  const state = createGame(5);
  const host = makeHost(state);
  host.run("bagUpdate", {
    patch: {
      count: 5,
      resetRoster: true,
      roles: ["chef", "empath", "soldier", "poisoner", "imp"],
    },
  });
  // `startGame` is the host's one action between a prepared bag and night 1.
  host.run(
    "startGame",
    {
      options: { assignment: { 1: "chef", 2: "empath", 3: "soldier", 4: "poisoner", 5: "imp" } },
    },
    { journal: true },
  );
  const driver = playToFinale(state, mulberry32(20261111));
  const trace = [...host.trace, ...driver.trace];

  assert.ok(["two-alive", "demon-dead"].includes(state.winner!.reason));
  // The path used the public command surface at every phase.
  for (const type of [
    "startGame",
    "completeNightStep",
    "endNight",
    "openNominations",
    "nominate",
    "recordVotes",
    "execute",
  ])
    assert.ok(trace.includes(type), "the path must include " + type);
  // The journal names every phase and every completed night step.
  const entries = state.log.map((entry) => entry.kind);
  for (const kind of ["setup", "phase", "night", "nomination", "vote", "execution", "winner"])
    assert.ok(entries.includes(kind), "the journal must explain every " + kind + " step");
});

// One sampled interval, stated honestly: the Trouble Brewing presets, player
// counts 5-15 inclusive, three seeds per count (seed 1, 2, 3), 33 games in all.
// This samples the shipped preset bags and one deterministic host line per
// seed; it is not exhaustive over every legal bag, role order or night choice.
test("a seeded sample of 33 Trouble Brewing games reaches a finale through the command flow", () => {
  const playSeeded = (count: number, seed: number) => {
    const bag = presetBag("tb", count, seed % 3);
    assert.ok(bag && bag.valid, "preset for " + count + "/" + seed);
    const state = createGame(count);
    const rng = mulberry32(seed * 7919 + count);
    const host = makeHost(state);
    host.run("bagUpdate", {
      patch: {
        count,
        resetRoster: true,
        roles: bag.roles.slice(),
        bluffs: bag.bluffs.slice(),
        drunkShownId: bag.drunkShownId,
        lunaticShownId: bag.lunaticShownId,
      },
    });
    const roles = shuffled(bag.roles, rng);
    const assignment: Record<string, string> = {};
    state.order.forEach((id, index) => {
      assignment[id] = roles[index];
    });
    // A Drunk shown an information role needs the host's false information
    // before the night can start; the value below is a legal host choice.
    host.run("dealGame", { options: { assignment } }, { journal: true });
    const drunk = orderedPlayers(state).find((player) => player.roleId === "drunk");
    const mask = drunk && drunk.shownRoleId;
    if (mask && INFO_ROLES.includes(mask) && !state.setup.info[mask]) {
      const team =
        mask === "washerwoman" ? "townsfolk" : mask === "librarian" ? "outsider" : "minion";
      const falseRole =
        ALL_ROLES.find((id) => roleTeam(id) === team && !state.setup.roles.includes(id)) ||
        ALL_ROLES.find((id) => roleTeam(id) === team);
      const others = orderedPlayers(state).filter((player) => player.id !== drunk!.id);
      host.run("setSetupInfo", {
        roleId: mask,
        info: { roleId: falseRole, forDrunk: true, pair: [others[0].id, others[1].id] },
      });
    }
    host.run("startGame", { options: {} }, { journal: true });
    let driver: Host;
    try {
      driver = playToFinale(state, rng);
    } catch (cause) {
      const prefix = state.journal.entries.length;
      throw new Error(
        `TB seats=${count} seed=${seed} day=${state.day.number} through command ${prefix}`,
        { cause },
      );
    }
    const trace = [...host.trace, ...driver.trace];
    return {
      count,
      seed,
      winner: state.winner!.reason,
      steps: trace.filter((type) => type === "completeNightStep").length,
      journal: state.log.length,
      trace,
    };
  };

  for (let count = 5; count <= 15; count += 1) {
    for (let seed = 1; seed <= 3; seed += 1) {
      const result = playSeeded(count, seed);
      assert.ok(
        ["two-alive", "demon-dead", "saint"].includes(result.winner),
        "count " + count + " seed " + seed + " winner " + result.winner,
      );
      assert.ok(result.steps > 0, "count " + count + " seed " + seed + " completed a night");
      assert.ok(
        result.trace.includes("startGame"),
        "count " + count + " seed " + seed + " started through startGame",
      );
    }
  }

  // Determinism is part of the contract: the same seed gives the same game.
  const first = playSeeded(7, 1);
  const second = playSeeded(7, 1);
  assert.deepEqual(second, first);
});

type Ballot = { nominatorId: string; nomineeId: string; voterIds: string[] };

// Rules Explanation r1310 and Glossary r3403. Derive the expected result only
// from the ballots the players cast, independently of the engine's tallies.
function assertVotingBlock(state: GameState, ballots: Ballot[], livingCount: number) {
  const winner = ballots.find(
    (ballot) =>
      2 * ballot.voterIds.length >= livingCount &&
      ballots.every((other) => other === ballot || other.voterIds.length < ballot.voterIds.length),
  );
  const current = leader(state);
  const onBlock = current.belowThreshold ? null : (current.nomination?.nomineeId ?? null);
  assert.equal(onBlock, winner?.nomineeId ?? null, "nominee on the block");

  assert.deepEqual(
    state.day.nominations.map(({ nomineeId, count, threshold }) => ({
      nomineeId,
      count,
      threshold,
    })),
    ballots.map(({ nomineeId, voterIds }) => ({
      nomineeId,
      count: voterIds.length,
      threshold: Math.ceil(livingCount / 2),
    })),
    "recorded ballot totals and thresholds",
  );
  for (const nomination of state.day.nominations) {
    const result = validateCommand(state, {
      id: "probe-execute-" + nomination.id,
      type: "execute",
      payload: { nominationId: nomination.id },
    });
    assert.equal(
      result.status,
      nomination.nomineeId === winner?.nomineeId ? "allowed" : "rejected",
      "execute nominee " + nomination.nomineeId,
    );
  }
}

test("seeded Trouble Brewing ballots allow execution only for a unique leader with at least half the living votes (SYS-VOTES-02, SYS-VOTES-04)", () => {
  for (const count of [5, 6]) {
    for (const seed of [1, 2, 3]) {
      const rng = mulberry32(count * 7919 + seed);
      // These presets have no ability that changes or restricts the first day's votes.
      const bag = presetBag("tb", count, 1);
      assert.ok(bag?.valid);
      const state = createGame(count);
      const host = makeHost(state);
      host.run("bagUpdate", {
        patch: { count, resetRoster: true, roles: bag.roles, bluffs: bag.bluffs },
      });
      const assignment = Object.fromEntries(
        shuffled(bag.roles, rng).map((role, i) => [state.order[i], role]),
      );
      host.run("startGame", { options: { assignment } });
      playNight(state, host, rng);
      host.run("endNight");
      host.run("openNominations");

      const nominators = shuffled(state.order, rng);
      const nominees = shuffled(state.order, rng);
      const half = Math.ceil(count / 2);
      const lower = Math.floor(rng() * half);
      // Alternate a lower ballot before and after a tie. A later higher vote
      // must put someone back on the block in either order.
      const middle = seed % 2 ? [lower, half] : [half, lower];
      const totals = [half - 1, half, ...middle, half + 1, Math.floor(rng() * (count + 1))];
      const ballots: Ballot[] = [];
      for (const [index, nomineeId] of nominees.entries()) {
        const nominatorId = nominators[index]!;
        const voterIds = shuffled(state.order, rng).slice(0, totals[index]);
        ballots.push({ nominatorId, nomineeId, voterIds });
        try {
          host.run("nominate", { nominatorId, nomineeId });
          const nominationId = state.day.activeNominationId;
          assert.ok(nominationId);
          host.run("recordVotes", { nominationId, voterIds });
          assertVotingBlock(state, ballots, count);
          const rebuilt = replay(state.journal);
          assert.ok(rebuilt.ok);
          assertVotingBlock(rebuilt.state, ballots, count);
        } catch (cause) {
          // Stop at the first mismatch; the seed rebuilds setup and this prefix
          // contains every nomination and vote needed to reproduce it.
          throw new Error(
            `TB seats=${count} seed=${seed} ballot=${ballots.length} ${JSON.stringify(ballots)}`,
            { cause },
          );
        }
      }
    }
  }
});

// The whole script and its bag travel through `bagUpdate`, the same command the
// bag screen sends; the deal uses a seeded assignment, so the game repeats.
function playScript(scriptId: string, script: () => Script, count: number, seed: number) {
  const state = createGame(count);
  const host = makeHost(state);
  const bag = presetBag(scriptId, count, seed % 3);
  assert.ok(bag, "a preset exists for " + scriptId + " with " + count);
  assert.equal(bag.valid, true, JSON.stringify(bag.errors));
  host.run("bagUpdate", {
    patch: {
      script: script(),
      count,
      resetRoster: true,
      roles: bag.roles.slice(),
      bluffs: bag.bluffs.slice(),
      drunkShownId: bag.drunkShownId,
      lunaticShownId: bag.lunaticShownId,
      godfatherOutsider: bag.godfatherOutsider,
      evilTwinGoodId: bag.evilTwinGoodId,
    },
  });
  assert.equal(state.scriptId, scriptId, "the script comes through the command");
  const rng = mulberry32(count * 101 + seed);
  const roles = shuffled(bag.roles, rng);
  const assignment: Record<string, string> = {};
  state.order.forEach((id, index) => {
    assignment[id] = roles[index];
  });
  host.run("startGame", { options: { assignment } }, { journal: true });
  const driver = playToFinale(state, mulberry32(count * 7919 + seed));
  return { state, trace: [...host.trace, ...driver.trace] };
}

for (const [scriptId, script, counts] of [
  ["bmr", badMoonRisingScript, [7, 9, 11]],
  ["snv", sectsAndVioletsScript, [7, 9, 11]],
] as Array<[string, () => Script, number[]]>) {
  test("a prepared " + scriptId + " game reaches a finale through the command flow", () => {
    for (const count of counts) {
      const first = playScript(scriptId, script, count, count);
      assert.ok(first.state.winner, scriptId + " " + count + " must declare a winner");
      assert.ok(
        ["two-alive", "demon-dead", "saint", "klutz", "eviltwin", "vortox", "mastermind"].includes(
          first.state.winner.reason,
        ),
        scriptId + " " + count + " ended with " + first.state.winner.reason,
      );
      for (const type of ["bagUpdate", "startGame", "completeNightStep", "endNight"])
        assert.ok(first.trace.includes(type), scriptId + " " + count + " must include " + type);
      assert.ok(
        first.trace.includes("execute") || first.trace.includes("endDay"),
        scriptId + " " + count + " must visit a day",
      );
      const kinds = first.state.log.map((entry) => entry.kind);
      for (const kind of ["setup", "phase", "night", "winner"])
        assert.ok(kinds.includes(kind), scriptId + " " + count + " journal needs " + kind);

      const second = playScript(scriptId, script, count, count);
      assert.deepEqual(second.trace, first.trace, scriptId + " " + count + " must repeat");
      assert.equal(second.state.winner!.reason, first.state.winner!.reason);
    }
  });
}

// Issue #19, Stage 5: bad input. A seeded sample of malformed commands must be
// rejected without touching the state, the journal or the narrative log. The
// game is started first so the payloads reach real validators, not phase walls.
test("a seeded sample of malformed commands never mutates the state", () => {
  const state = createGame(7);
  const host = makeHost(state);
  host.run("bagUpdate", {
    patch: {
      count: 7,
      resetRoster: true,
      roles: ["chef", "empath", "monk", "soldier", "mayor", "poisoner", "imp"],
      bluffs: ["virgin", "slayer", "undertaker"],
    },
  });
  host.run("startGame", { options: {} }, { journal: true });
  const before = JSON.stringify(canonicalState(state));
  const journalBefore = JSON.stringify(state.journal);
  const logBefore = JSON.stringify(state.log);

  const rng = mulberry32(424242);
  const junk = [null, 0, -1, 1e9, true, [], {}, { a: 1 }];
  const specs: Array<[string, (value: unknown) => Record<string, unknown>]> = [
    ["completeNightStep", (value) => ({ key: value, targetIds: value })],
    ["skipStep", (value) => ({ key: value })],
    ["nominate", (value) => ({ nominatorId: value, nomineeId: value })],
    ["recordVotes", (value) => ({ nominationId: value, voterIds: value })],
    ["execute", (value) => ({ nominationId: value })],
    ["chooseDemonHeir", (value) => ({ stepKey: value, heirId: value })],
    ["executeByDecision", (value) => ({ playerId: value })],
    ["useSlayer", (value) => ({ slayerId: value, targetId: value })],
    ["moonchildChoice", (value) => ({ playerId: value })],
    ["recordBmrOutcome", (value) => ({ key: value, deathIds: value })],
    ["manualCorrection", (value) => ({ kind: value, playerId: value })],
    ["claimSeat", (value) => ({ playerId: value, name: value })],
    ["setOrder", (value) => ({ order: value })],
    ["setSetupInfo", (value) => ({ roleId: value, info: value })],
    ["jugglerGuess", (value) => ({ playerId: value, roleId: value })],
    ["madnessPenalty", (value) => ({ playerId: value, penalty: value, reason: value })],
  ];
  let rejected = 0;
  let allowed = 0;
  for (let index = 0; index < 400; index += 1) {
    const [type, makePayload] = specs[Math.floor(rng() * specs.length)];
    const payload = makePayload(junk[Math.floor(rng() * junk.length)]);
    const command = { id: "bad-" + index, type, payload };
    const validation = validateCommand(state, command);
    if (validation.status === "allowed") {
      allowed += 1;
      continue;
    }
    rejected += 1;
    const result = applyCommand(state, command);
    assert.notEqual(result.status, "allowed", type + " must not apply a malformed payload");
    assert.equal(JSON.stringify(canonicalState(state)), before, type + " must not mutate");
    assert.equal(JSON.stringify(state.journal), journalBefore, type + " must not record");
    assert.equal(JSON.stringify(state.log), logBefore, type + " must not log");
  }
  assert.equal(rejected + allowed, 400);
  assert.equal(rejected, 400, "every sampled command was malformed and rejected");
  assert.equal(allowed, 0, "no malformed command applied");
});

test("a played finale replays to the same state and exposes no secrets", () => {
  const { state } = playScript("snv", sectsAndVioletsScript, 9, 9);
  const journal = state.journal;
  const recorded = JSON.stringify(journal);
  const replayed = replay(journal);
  assert.equal(replayed.ok, true, replayed.ok ? "" : replayed.error);
  if (!replayed.ok) return;
  assert.deepEqual(canonicalState(replayed.state), canonicalState(state));
  assert.equal(JSON.stringify(journal), recorded, "replay must not rewrite its journal");

  const view = publicGameView(replayed.state);
  assert.deepEqual(Object.keys(view).sort(), [
    "day",
    "deaths",
    "living",
    "night",
    "phase",
    "total",
    "winner",
  ]);
  const text = JSON.stringify(view);
  assert.equal(
    /roleId|shownRoleId|ability|notes|setup|effects|journal/.test(text),
    false,
    "the public view names no secret field",
  );
  assert.ok(
    view.deaths.every((name) => !/poison|demon|ability|execution/.test(name)),
    "the public view names deaths, not their causes",
  );
});
