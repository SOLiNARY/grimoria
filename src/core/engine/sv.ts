import { jugglerRecordFor } from "../model/juggler.ts";
import type {
  DeadAt,
  GameState,
  Juggler,
  JugglerGuess,
  NightStep,
  Player,
  RoleId,
} from "../model/types.ts";

import { recordHostChoice } from "./host-choice.ts";

import type { NightStepSpec, TargetMode } from "../roles/types.ts";
import type { TransformationCause, TransformationContext } from "../roles/ability.ts";

type StepSpec = {
  target?: TargetMode;
  minTargets?: number;
  maxTargets?: number;
  infoKind?: string;
  optional?: boolean;
  canKill?: boolean;
  canResurrect?: boolean;
  targetIds?: string[];
};
type SvOptions = {
  targetIds?: string[];
  given?: Record<string, unknown>;
  redirectId?: string | null;
  registrations?: Record<string, string>;
  roleId?: RoleId | null;
  targetId?: string | null;
  deathIds?: string[];
  poisonId?: string | null;
  resurrectId?: string | null;
};
type SvInfoOptions = { targetIds?: string[]; registrations?: Record<string, string> };

// Sects and Violets scenario support. Host-adjudicated: the Storyteller runs
// the printed abilities; the engine owns the official night order, setup
// prompts, death bookkeeping, No Dashii poison, Fang Gu succession and the
// Vortox/Evil Twin/Witch win conditions.
import {
  isManualScript,
  isSupportedRole,
  nightSequence,
  roleLabel,
  roleTeam,
} from "../model/rules.ts";

import {
  effectiveRoleId,
  hasAbility,
  livingPlayers,
  nowIso,
  orderedPlayers,
  playerById,
  realTeamOf,
  registersAlive,
  seatName,
} from "../model/state.ts";

import {
  addLog,
  currentAt,
  dayAt,
  insertRevealStep,
  insertStepInto,
  nightAt,
  setStepNote,
} from "./context.ts";
import { lifecycleGuard } from "./lifecycle.ts";
import { systemPorts } from "../model/ports.ts";
import type { CommandExecutionContext } from "../model/ports.ts";
import {
  attackNeedsRedirect,
  checkWin,
  evilTwinPair,
  kill,
  mayorRedirectChoices,
  setWinner,
} from "./death.ts";
import { activeEffects, bmrCannotDie, isImpaired, protectionFor, soldierSafe } from "./effects.ts";
import { vigormortisRetainsFor } from "./retention.ts";
import {
  deathStepOf,
  firstNightStepOf,
  nightResolverFor,
  nightStepFor,
} from "../roles/night-step.ts";
import { roleModule } from "../roles/registry.ts";
import {
  applyRoleAbility,
  resolveInformationCapability,
  resolveTransformationCapability,
} from "./ability.ts";
import { alignmentOf, informationFacts } from "./information-facts.ts";
import { demonKillerId, stillWakes } from "../roles/sv-common.ts";
import {
  comparesSeamstressRegistrations,
  excludesOnlyOwnMathematicianMark,
  enforcesSvCommandContracts,
  marksPithagDeathsOnAnyStep,
  perHolderJugglerDays,
  queuesChangeReveals,
  queuesCreatedDemonWake,
  queuesTokenReveals,
  readsRegisteredLife,
  recordsAttackSource,
  recordsEvilTwinShown,
  refusesDeadDemonInBarberPair,
  requiresInfoPair,
  refusesKlutzChoiceAtNight,
  requiresWorkingLedgerClear,
  resolvesDaySweetheart,
  resolvesSvMayorRedirect,
  validatesSvDemonDeath,
} from "./command-versions.ts";

const DEMON_ROLES = new Set(["fanggu", "nodashii", "vigormortis", "vortox"]);

/** Whether an ability that chooses an alive player must refuse this one. */
function targetIsDead(target: Player, version: string | undefined): boolean {
  return readsRegisteredLife(version) ? !registersAlive(target) : !target.alive;
}

// The Fang Gu's ONCE reminder stays in the centre for the whole game, even
// after the Demon changes character (wiki r2974). Older saves recorded it only
// on the acting Demon, so honour that marker too.
function fangguJumpUsed(state: GameState): boolean {
  if (state.fangguJumped) return true;
  return Object.values(state.players || {}).some(
    (player) => player && player.used && player.used.fanggu === true,
  );
}

const GOOD_ROLES = (state: GameState): RoleId[] =>
  (state.script && state.script.roles ? state.script.roles : []).filter(
    (/** @type {RoleId} */ id) => roleTeam(id) === "townsfolk" || roleTeam(id) === "outsider",
  );

export const MADNESS_PENALTIES = ["execute", "none"] as const;

// Madness is a stored requirement, not a table note: an effect names its
// source, the mad player, the character (or the Outsider condition) and its
// expiry. The Cerenovus token lasts until the next night; the Mutant's standing
// requirement lasts while the holder is a living Mutant. The penalty stays a
// Storyteller decision and is recorded through the `madnessPenalty` command.
export function madnessEffects(state: GameState, at: DeadAt = currentAt(state), version?: string) {
  return activeEffects(state, "madness", at, version);
}

export function activeMadness(
  state: GameState,
  playerId: string,
  at: DeadAt = currentAt(state),
  version?: string,
): (typeof state.effects)[number] | null {
  return madnessEffects(state, at, version).find((effect) => effect.targetId === playerId) || null;
}

/** Active madness that still needs a Storyteller decision before this day ends. */
export function madnessReviewsDue(state: GameState, version?: string) {
  const at = dayAt(state);
  return madnessEffects(state, at, version).filter((effect) => effect.decidedDay !== at.number);
}

export function reconcileMutantMadness(state: GameState) {
  for (const effect of state.effects) {
    if (effect.kind !== "madness" || effect.madness !== "mutant") continue;
    const holder = effect.targetId == null ? null : playerById(state, effect.targetId);
    const remains = Boolean(holder && holder.alive && holder.roleId === "mutant");
    if (effect.active !== remains) effect.active = remains;
  }
  for (const player of orderedPlayers(state)) {
    if (player.roleId !== "mutant" || !player.alive) continue;
    const id = "eff-madness-mutant-" + player.id;
    if (state.effects.some((effect) => effect.id === id)) continue;
    state.effects.push({
      id,
      kind: "madness",
      madness: "mutant",
      roleId: null,
      sourceId: player.id,
      targetId: player.id,
      start: currentAt(state),
      expires: null,
      active: true,
    });
  }
}

// The count lives with the information facts now; `index.ts` still imports it
// from here.
export { abnormalCount } from "./information-facts.ts";

export function recordAbnormal(
  state: GameState,
  playerId: string,
  reason: string,
  ports: CommandExecutionContext = systemPorts,
) {
  const guard = lifecycleGuard(state, "recordAbnormal");
  if (guard) return guard;
  const player = playerById(state, playerId);
  if (!player) return { ok: false, errorCode: "error.1", error: "Игрок не найден." };
  // A holder's failure can be relevant to another holder (Mathematician r3365).
  // A lone holder cannot use their own mark, and older commands disallowed every holder.
  if (
    hasAbility(player, "mathematician") &&
    (!excludesOnlyOwnMathematicianMark(ports.rulesetVersion) ||
      !orderedPlayers(state).some(
        (other) => other.id !== player.id && other.alive && hasAbility(other, "mathematician"),
      ))
  )
    return {
      ok: false,
      errorCode: "error.mathematician-self",
      error: "Математик не замечает собственную аномальную способность.",
    };
  const text = String(reason == null ? "" : reason).trim();
  if (!text)
    return { ok: false, errorCode: "error.72", error: "Запишите причину аномальной работы." };
  const at = currentAt(state);
  const duplicate = (state.abnormal || []).some((mark) => mark.playerId === player.id);
  if (duplicate)
    return {
      ok: false,
      errorCode: "error.72",
      error: "У этого игрока уже есть отметка с прошлого пробуждения Математика.",
    };
  state.abnormal = [...(state.abnormal || []), { playerId: player.id, reason: text, at }];
  addLog(
    state,
    {
      secret: true,
      kind: "ability",
      title: "Отметка аномальной способности",
      detail: player.name + ": " + text + ".",
      playerId: player.id,
    },
    ports,
  );
  return { ok: true, mark: state.abnormal.at(-1) };
}

function stepTargets(step: NightStep): string[] {
  const targets = Array.isArray(step.targetIds) ? step.targetIds.map(String) : [];
  if (targets.length) return targets;
  const result = step.result as Record<string, unknown> | null;
  const deathId = result && typeof result.deathId === "string" ? result.deathId : null;
  return deathId ? [deathId] : [];
}

/**
 * The two jinxes that add an ABNORMAL reminder automatically. The reminder is
 * still the one ledger the host uses; these rules only write the mark the
 * pinned jinx says the Mathematician must learn. They are deterministic from
 * the completed steps, so replay writes the same state.
 */
export function recordJinxAbnormalities(
  state: GameState,
  step: NightStep,
  ports: CommandExecutionContext = systemPorts,
  drunkFailed: boolean = true,
): void {
  const roles = state.script?.roles ?? [];
  if (!roles.includes("mathematician")) return;
  const actor = step.actorId ? playerById(state, step.actorId) : null;
  // Drunk r3165 + Mathematician r3153: a false answer or a failed ability
  // counts. The caller compares a scalar answer with the true one; a
  // non-information step is a failed ability and counts as well.
  if (drunkFailed && actor?.roleId === "drunk" && step.kind === "role") {
    recordAbnormal(
      state,
      actor.id,
      "Джинкс: способность Пьяницы дала ложную информацию или не сработала.",
      ports,
    );
  }
  if (!roles.includes("lunatic") || nightAt(state).number <= 1) return;
  const roleId = step.kind === "role" ? step.roleId : null;
  if (!roleId) return;
  const isDemon = roleTeam(roleId) === "demon";
  const isLunatic = roleId === "lunatic";
  if (!isDemon && !isLunatic) return;
  const lunaticStep = state.night.queue.find(
    (candidate) =>
      candidate.kind === "role" &&
      candidate.roleId === "lunatic" &&
      candidate.done &&
      !candidate.skipped &&
      !candidate.blocked,
  );
  // The Demon step closes the normal order. When the Lunatic step is the
  // second closer, compare against the Demon step that already acted.
  const demonStep = isDemon
    ? step
    : state.night.queue.find(
        (candidate) =>
          candidate.kind === "role" &&
          candidate.roleId != null &&
          roleTeam(candidate.roleId) === "demon" &&
          candidate.done &&
          !candidate.skipped &&
          !candidate.blocked,
      );
  // Once the Mathematician has consumed the night's ledger, a later completion
  // must not add a mark to the next cycle.
  const mathematicianDone = state.night.queue.some(
    (candidate) => candidate.roleId === "mathematician" && (candidate.done || candidate.skipped),
  );
  if (mathematicianDone) return;
  if (!lunaticStep || !demonStep || lunaticStep.actorId == null) return;
  const lunatic = playerById(state, lunaticStep.actorId);
  if (!lunatic) return;
  const lunaticTargets = stepTargets(lunaticStep);
  const demonTargets = stepTargets(demonStep);
  if (!lunaticTargets.length && !demonTargets.length) return;
  const same =
    lunaticTargets.length === demonTargets.length &&
    lunaticTargets.every((id) => demonTargets.includes(id));
  if (same) return;
  recordAbnormal(
    state,
    lunatic.id,
    "Джинкс: выбор Безумца отличается от выбора настоящего Демона.",
    ports,
  );
}

// "Townsfolk abilities yield false info" (Vortox r3017). Only a living,
// unimpaired Vortox does so; an impaired actor also gets no true information.
export function vortoxFalsifies(state: GameState, roleId: RoleId | null): boolean {
  if (!roleId || roleTeam(roleId) !== "townsfolk") return false;
  return orderedPlayers(state).some(
    (player) =>
      player.roleId === "vortox" && player.alive && !isImpaired(state, player.id, currentAt(state)),
  );
}

function numberChoices(max: number): number[] {
  const out: number[] = [];
  for (let index = 0; index <= Math.max(0, max); index += 1) out.push(index);
  return out;
}

function everyPair(ids: readonly string[]): string[] {
  const out: string[] = [];
  for (let left = 0; left < ids.length; left += 1) {
    for (let right = left + 1; right < ids.length; right += 1) {
      out.push(ids[left] + "|" + ids[right]);
    }
  }
  return out;
}

// Sage r3009 names the Demon that killed the Sage, not the current holder of a
// Demon character. The attack records its source; a death written before that
// field existed falls back to the current Demon. Recluse r3007 + the Sage jinx
// lets an unimpaired Recluse register as that Demon.
function sageRegistrants(
  state: GameState,
  step: NightStep,
): { demonId: string | null; recluseId: string | null } {
  const killerId = step.actorId ? demonKillerId(state, step.actorId) : null;
  const demon =
    (killerId ? playerById(state, killerId) : null) ||
    orderedPlayers(state).find((player) => roleTeam(player.roleId || "") === "demon") ||
    null;
  const recluse = orderedPlayers(state).find(
    (player) => player.roleId === "recluse" && !isImpaired(state, player.id, currentAt(state)),
  );
  return { demonId: demon?.id ?? null, recluseId: recluse?.id ?? null };
}

/**
 * The true pair keys of a Sage answer: a pair that names the killing Demon or
 * an unimpaired Recluse. The Drunk jinx compares against the same set, so an
 * answer the Sage itself would accept is never marked as false information.
 */
export function sageTruePairKeys(state: GameState, step: NightStep): string[] {
  const pairs = everyPair(orderedPlayers(state).map((player) => player.id));
  const { demonId, recluseId } = sageRegistrants(state, step);
  if (!demonId && !recluseId) return pairs;
  return pairs.filter((option) => {
    const [left, right] = option.split("|");
    return left === demonId || right === demonId || left === recluseId || right === recluseId;
  });
}

// The nearest Townsfolk on each side of a seat, clockwise first. The official
// ability says "1 Townsfolk neighbor" without naming one, so the first entry is
// the deterministic default and every entry is a legal host choice.
function nearestTownsfolkIds(state: GameState, playerId: string): string[] {
  const ids = state.order.map(String);
  const seat = ids.indexOf(playerId);
  if (seat === -1) return [];
  const found: string[] = [];
  for (const direction of [1, -1]) {
    for (let step = 1; step < ids.length; step += 1) {
      const id = ids[(seat + direction * step + ids.length * step) % ids.length]!;
      const player = playerById(state, id);
      if (player && roleTeam(player.roleId || "") === "townsfolk") {
        found.push(id);
        break;
      }
    }
  }
  return found;
}

// The legal poison neighbours of a Minion the Vigormortis killed (r3015). The
// console offers these and `recordSvOutcome` validates the host's choice with
// the same list, so the screen and the engine cannot disagree.
export function vigormortisPoisonChoices(
  state: GameState,
  deathId: string | null | undefined,
): string[] {
  if (!deathId) return [];
  const player = playerById(state, deathId);
  if (!player || roleTeam(player.roleId || "") !== "minion") return [];
  return nearestTownsfolkIds(state, player.id);
}

/** A redirected Minion poisons a neighbour only if the attack would kill it. */
export function redirectedVigormortisPoisonChoices(
  state: GameState,
  victimId: string,
  ports: CommandExecutionContext = systemPorts,
): string[] {
  const at = currentAt(state);
  if (
    !playerById(state, victimId)?.alive ||
    protectionFor(state, victimId, at) ||
    bmrCannotDie(state, victimId, at, { cause: "ability", demonAttack: true }, ports)
  )
    return [];
  return [...new Set(vigormortisPoisonChoices(state, victimId))];
}

function svStepKey(
  state: GameState,
  index: number,
  roleId: RoleId | null,
  actorId: string | null,
): string {
  return ["n" + nightAt(state).number, index, roleId || "system", actorId || "all"].join("-");
}

// The Juggler's public guesses. The command stores a list of pairs because the
// same player may be guessed more than once with different characters; a saved
// game may still carry the legacy player-id map, which both shapes are read for.
export function jugglerRecord(state: GameState, actorId: string | null | undefined) {
  if (!actorId) return state.juggler;
  const scoped = state.jugglers?.[actorId];
  if (scoped) return scoped;
  const legacy = state.juggler;
  if (!legacy) return null;
  if (legacy.holderId) return legacy.holderId === actorId ? legacy : null;
  return Object.keys(state.jugglers || {}).length ? null : legacy;
}

function jugglerGuesses(stored: Juggler["guesses"] | undefined): JugglerGuess[] {
  if (!stored) return [];
  if (Array.isArray(stored)) {
    return stored
      .filter(
        (entry) => entry && typeof entry.playerId === "string" && typeof entry.roleId === "string",
      )
      .map((entry) => ({ playerId: String(entry.playerId), roleId: String(entry.roleId) }));
  }
  return Object.entries(stored).map(([playerId, roleId]) => ({ playerId, roleId: String(roleId) }));
}

function makeStep(
  state: GameState,
  index: number,
  roleId: RoleId,
  actor: Player | null,
  spec: StepSpec,
): NightStep {
  const targetMode = spec.target || "none";
  const minTargets =
    spec.minTargets != null
      ? spec.minTargets
      : targetMode === "none"
        ? 0
        : targetMode === "two"
          ? 2
          : 1;
  const maxTargets =
    spec.maxTargets != null
      ? spec.maxTargets
      : targetMode === "none"
        ? 0
        : targetMode === "two"
          ? 2
          : 1;
  const extra: Record<string, unknown> = {};
  if (roleId === "philosopher" || roleId === "cerenovus") {
    extra.roleChoices = GOOD_ROLES(state);
  }
  if (roleId === "pithag") {
    // The Storyteller may name a character already in play: the rule says
    // nothing happens, so every script character stays selectable.
    extra.roleChoices = (state.script && state.script.roles ? state.script.roles : []).slice();
  }
  return {
    key: svStepKey(state, index, roleId, actor ? actor.id : null),
    kind: "role",
    sv: true,
    roleId,
    actorId: actor ? actor.id : null,
    actorName: actor ? actor.name : "",
    actorAlive: actor ? actor.alive : false,
    order: index,
    targetMode,
    minTargets,
    maxTargets,
    infoKind: spec.infoKind || "none",
    optional: Boolean(spec.optional),
    canKill: Boolean(spec.canKill),
    targetIds: [],
    given: null,
    result: null,
    note: null,
    pending: null,
    done: false,
    skipped: false,
    completedAt: null,
    ...extra,
  };
}

function infoStep(state: GameState, index: number, system: string): NightStep | null {
  const size = orderedPlayers(state).length;
  if (nightAt(state).number !== 1 || size < 7) return null;
  const living = livingPlayers(state);
  const minions = living.filter((player) => roleTeam(player.roleId || "") === "minion");
  const demon = living.find((player) => roleTeam(player.roleId || "") === "demon");
  if (!minions.length || !demon) return null;
  if (system === "minioninfo") {
    return {
      key: svStepKey(state, index, "minioninfo", null),
      kind: "system",
      system: "minioninfo",
      roleId: null,
      actorId: null,
      actorIds: minions.map((player) => player.id),
      order: index,
      targetMode: "none",
      minTargets: 0,
      maxTargets: 0,
      infoKind: "minion-info",
      targetIds: [],
      demonId: demon.id,
      given: null,
      result: null,
      note: null,
      pending: null,
      done: false,
      skipped: false,
      completedAt: null,
    };
  }
  return {
    key: svStepKey(state, index, "demoninfo", null),
    kind: "system",
    system: "demoninfo",
    roleId: null,
    actorId: null,
    actorIds: [demon.id],
    order: index,
    targetMode: "none",
    minTargets: 0,
    maxTargets: 0,
    infoKind: "demon-info",
    targetIds: [],
    demonId: demon.id,
    bluffs: (state.bluffs || []).slice(),
    given: null,
    result: null,
    note: null,
    pending: null,
    done: false,
    skipped: false,
    completedAt: null,
  };
}

type SvStepResult = { ok: true } | { ok: false; errorCode: string; error: string };

function holderOf(state: GameState, roleId: RoleId): Player | null {
  return orderedPlayers(state).find((player) => player.roleId === roleId) || null;
}

// The Philosopher's drunk follows the chosen character: it exists while that
// character is in play and its owner is a different seat only when the
// Philosopher chose their own character. The effect ends when the Philosopher
// dies or is impaired; effectGraph enforces that for philosopher effects.
export function reconcilePhilosopherDrunk(state: GameState) {
  const wanted = new Map<string, { sourceId: string; targetId: string }>();
  for (const player of orderedPlayers(state)) {
    if (player.roleId !== "philosopher") continue;
    const ability = player.used ? player.used.philosopherAbility : null;
    if (typeof ability !== "string") continue;
    const owner = holderOf(state, ability as RoleId);
    if (!owner) continue;
    wanted.set("eff-philosopher-" + player.id + "-" + owner.id, {
      sourceId: player.id,
      targetId: owner.id,
    });
  }
  for (const effect of state.effects) {
    if (effect.philosopher !== true) continue;
    const want = wanted.get(effect.id);
    if (want && want.targetId === effect.targetId && effect.active !== false) continue;
    effect.active = false;
  }
  for (const [id, want] of wanted) {
    const existing = state.effects.find((effect) => effect.id === id);
    if (existing && existing.active !== false) continue;
    const at = currentAt(state);
    if (existing) {
      existing.active = true;
      existing.targetId = want.targetId;
      existing.start = at;
      continue;
    }
    state.effects.push({
      id,
      kind: "drunk",
      philosopher: true,
      sourceId: want.sourceId,
      targetId: want.targetId,
      start: at,
      expires: null,
      active: true,
    });
  }
}

function nightActor(
  spec: NightStepSpec,
  state: GameState,
  night: number,
  candidate: Player | null,
  version: string | undefined,
  gainedThisNight: boolean,
): Player | null {
  if (spec.actor) {
    return spec.actor(state, night, candidate, {
      perHolderJugglerDays: perHolderJugglerDays(version),
      gainedThisNight,
    });
  }
  return stillWakes(state, candidate) ? candidate : null;
}

// Recalculate the current night after a character change: the changed player
// loses their unfinished step of the old character and gains one for the new
// character when its official wake time is still ahead. A wake whose slot has
// already passed is not retroactively added.
function requeueForCharacter(
  state: GameState,
  player: Player,
  order: number,
  currentKey: string | null,
  suppressWake: boolean = false,
  version?: string,
) {
  for (const step of state.night.queue) {
    if (step.done || step.skipped || step.key === currentKey) continue;
    // A reveal or other system handoff is not the old character's wake.
    if (step.system) continue;
    if (step.actorId !== player.id) continue;
    step.done = true;
    step.skipped = true;
    setStepNote(step, "note.characterChanged", null, "Персонаж сменился до пробуждения.");
  }
  if (state.phase !== "night" || !player.roleId) return;
  const night = nightAt(state).number;
  const roleId = player.roleId;
  // Pit-Hag r3326: the host may "wake the Demon, see who they choose to attack,
  // and decide that no one dies". A created Demon that would be suppressed
  // takes its printed step as an optional wake instead; an old journal keeps
  // the suppression (the step is not added at all).
  const createdDemon =
    suppressWake && roleTeam(player.roleId) === "demon" && queuesCreatedDemonWake(version);
  if (suppressWake && roleTeam(player.roleId) === "demon" && !createdDemon) return;
  const declared = roleModule(roleId);
  const current = nightStepFor(declared, night);
  // INFO-006 and Barber r1757: a character created mid-game starts knowing at
  // the point of creation, so a role with only a first-night step wakes right
  // after the step that created it. A role that already woke tonight keeps its
  // own printed slot.
  const spec = current ?? (night > 1 ? firstNightStepOf(declared) : undefined);
  if (!spec) return;
  if (!player.alive) return;
  let index = nightSequence(night, "snv").indexOf(roleId);
  if (current) {
    if (index === -1 || index <= order) return;
  } else {
    index = order + 0.1;
  }
  const actor = nightActor(spec, state, night, player, version, true);
  if (!actor) return;
  const step = makeStep(state, index, roleId, actor, { ...spec });
  if (createdDemon) {
    // Skipping it is the host's "no one dies" answer, and its outcome may
    // record no death at all even for a living, unprotected target.
    step.optional = true;
    step.arbitraryDeaths = true;
  }
  if (state.night.queue.some((candidate) => candidate.key === step.key)) return;
  insertStepInto(state.night.queue, step);
}

// Atomically replace one player's character: the character, the shown
// character, the Evil Twin reference, the demon bluffs and the current night's
// queue. The alignment is not part of the change (Pit-Hag r2998: "The
// character changes, but the alignment does not"). Callers must reject a
// character already in play first.
export function replaceCharacter(
  state: GameState,
  playerId: string,
  roleId: RoleId,
  options: {
    order?: number;
    currentKey?: string | null;
    suppressWake?: boolean;
    cause?: "pithag";
    version?: string | undefined;
  } = {},
): SvStepResult {
  const player = playerById(state, playerId);
  if (!player) return { ok: false, errorCode: "error.1", error: "Игрок не найден." };
  if (player.roleId === roleId) return { ok: true };
  const previous = player.roleId;
  // Pin the current alignment first: a character change never changes it, even
  // when the saved team is still null.
  const previousTeam = realTeamOf(player);
  player.team = previousTeam;
  player.changedFrom = previous;
  player.roleId = roleId;
  player.shownRoleId = roleId;
  player.used = player.used || {};
  if (roleId === "goon" && options.cause === "pithag") {
    // Pit-Hag r2998 + Goon r2977 jinx: only a Goon the Pit-Hag creates from an
    // evil player is barred from turning good through its own ability.
    player.used.goonFromEvil = previousTeam === "evil";
  } else {
    delete player.used.goonFromEvil;
  }
  if (previous === "philosopher") delete player.used.philosopherAbility;
  // A player who gains the character again has a fresh once-per-game ability.
  if (roleId === "philosopher") delete player.used.philosopher;
  if (Array.isArray(state.bluffs)) state.bluffs = state.bluffs.filter((id) => id !== roleId);
  // Evil Twin r3101: "You & an opposing player know each other." The opposing
  // player is the Storyteller's choice, not an inferred default. A character
  // gained mid-game starts unpaired; `endNight` refuses to close the night
  // until the host records the pair with the `twin` correction.
  if (roleId === "eviltwin") {
    state.setup.evilTwinGoodPlayerId = null;
    state.setup.evilTwinPlayerId = null;
  }
  // The reveal precedes the new character's ability: a character created
  // mid-night may wake right after the step that created it (INFO-006).
  if (queuesChangeReveals(options.version)) {
    insertRevealStep(state, "rolechange", player, (options.order || 0) + 0.05, [], options.version);
  }
  requeueForCharacter(
    state,
    player,
    options.order || 0,
    options.currentKey ?? null,
    options.suppressWake === true,
    options.version,
  );
  reconcileNoDashiiPoison(state);
  reconcileVigormortisPoison(state);
  reconcilePhilosopherDrunk(state);
  return { ok: true };
}

// Swap two characters without changing who is seated. The Evil Twin pair is
// tracked by the `evilTwinGoodPlayerId`/`evilTwinPlayerId` player ids, so a swap
// needs no reference rewrite. `alignments` exchanges the current teams instead
// of following the characters: the Snake Charmer swaps alignments (r2905), the
// Barber does not (r1757).
function swapCharacters(
  state: GameState,
  first: Player,
  second: Player,
  options: {
    order?: number;
    currentKey?: string | null;
    alignments?: boolean;
    reveal?: "youare" | "rolechange";
    version?: string | undefined;
  } = {},
) {
  const firstRole = first.roleId;
  const secondRole = second.roleId;
  if (!firstRole || !secondRole || firstRole === secondRole) return;
  const firstTeam = realTeamOf(first);
  const secondTeam = realTeamOf(second);
  for (const [player, roleId, team] of [
    [first, secondRole, secondTeam],
    [second, firstRole, firstTeam],
  ] as Array<[Player, RoleId, "good" | "evil" | null]>) {
    player.changedFrom = player.roleId;
    player.roleId = roleId;
    player.shownRoleId = roleId;
    if (options.alignments) player.team = team;
    player.used = player.used || {};
    delete player.used.goonFromEvil;
    if (roleId !== "philosopher") delete player.used.philosopherAbility;
    else delete player.used.philosopher;
  }
  // Both reveals precede the newly queued abilities: a swapped-in character
  // with only a first-night step wakes at order + 0.1 (INFO-006).
  if (options.reveal && queuesChangeReveals(options.version)) {
    const order = options.order || 0;
    insertRevealStep(state, options.reveal, first, order + 0.05, [], options.version);
    insertRevealStep(state, options.reveal, second, order + 0.1, [], options.version);
  }
  requeueForCharacter(
    state,
    first,
    options.order || 0,
    options.currentKey ?? null,
    false,
    options.version,
  );
  requeueForCharacter(
    state,
    second,
    options.order || 0,
    options.currentKey ?? null,
    false,
    options.version,
  );
  reconcileNoDashiiPoison(state);
  reconcileVigormortisPoison(state);
  reconcilePhilosopherDrunk(state);
}

// A Philosopher keeps using the borrowed ability on later nights, including a
// death-triggered ability after their own death. The step belongs to the
// Philosopher, not to the character they borrowed.
function philosopherAbilityStep(
  state: GameState,
  player: Player,
  chosenNow: boolean,
  version: string | undefined,
): NightStep | null {
  if (player.roleId !== "philosopher") return null;
  const ability = player.used ? player.used.philosopherAbility : null;
  if (typeof ability !== "string") return null;
  const roleId = ability as RoleId;
  const night = nightAt(state).number;
  const declared = roleModule(roleId);
  // r2421: "If this ability is used on the first night only, they use it
  // tonight." A first-night ability gained on a later night has no slot in that
  // night's printed order, so it resolves right after the Philosopher's step.
  const spec =
    nightStepFor(declared, night) ?? (chosenNow ? firstNightStepOf(declared) : undefined);
  let index = nightSequence(night, "snv").indexOf(roleId);
  if (index === -1) {
    if (!chosenNow || night === 1) return null;
    const own = state.night.queue.find(
      (candidate) => candidate.roleId === "philosopher" && candidate.actorId === player.id,
    );
    index = own && own.order != null ? own.order + 0.1 : nightSequence(night, "snv").length;
  }
  if (!spec) return null;
  const actor = nightActor(spec, state, night, player, version, chosenNow);
  if (!actor) return null;
  return makeStep(state, index, roleId, actor, { ...spec });
}

export function buildSvNightQueue(
  state: GameState,
  ports: CommandExecutionContext = systemPorts,
): NightStep[] {
  const night = nightAt(state).number;
  const sequence = nightSequence(night, "snv");
  const steps: NightStep[] = [];
  sequence.forEach((roleId, index) => {
    if (roleId === "info") {
      const minion = infoStep(state, index, "minioninfo");
      if (minion) steps.push(minion);
      const demon = infoStep(state, index + 0.1, "demoninfo");
      if (demon) steps.push(demon);
      return;
    }
    const spec = nightStepFor(roleModule(roleId), night);
    if (!spec) return;
    // A Demon role can have two holders after a Fang Gu jump or a Pit-Hag
    // change: the dead old Demon and the living new one. The living holder is
    // the one that wakes.
    const holders = orderedPlayers(state).filter((player) =>
      roleTeam(roleId) === "demon" ? player.roleId === roleId : effectiveRoleId(player) === roleId,
    );
    const candidate =
      roleTeam(roleId) === "demon"
        ? (holders.find((player) => player.alive) ?? holders[0] ?? null)
        : (holders[0] ?? null);
    const actor = nightActor(spec, state, night, candidate, ports.rulesetVersion, false);
    if (!actor || ownsDaySweetheartChoice(roleId, actor, ports)) return;
    steps.push(makeStep(state, index, roleId, actor, { ...spec }));
  });
  for (const player of orderedPlayers(state)) {
    const step = philosopherAbilityStep(state, player, false, ports.rulesetVersion);
    if (
      step &&
      !ownsDaySweetheartChoice(step.roleId, player, ports) &&
      !steps.some((candidate) => candidate.key === step.key)
    ) {
      insertStepInto(steps, step);
    }
  }
  reconcileNoDashiiPoison(state);
  reconcileVigormortisPoison(state);
  return steps;
}

// The No Dashii poisons the nearest Townsfolk on each side by role, not by
// living status: a dead Townsfolk is still the nearest Townsfolk. Recompute and
// reconcile the active effects after role changes, deaths and source loss.
export function reconcileNoDashiiPoison(state: GameState) {
  const sources = orderedPlayers(state).filter(
    (player) =>
      player.roleId === "nodashii" &&
      player.alive &&
      !isImpaired(state, player.id, currentAt(state)),
  );
  const targets = new Map();
  const at = currentAt(state);
  const protectedTarget = (id: string) =>
    soldierSafe(state, id, at) || Boolean(protectionFor(state, id, at));
  for (const source of sources) {
    const ids = state.order.map(String);
    const seat = ids.indexOf(source.id);
    if (seat === -1) {
      targets.set(source.id, new Set());
      continue;
    }
    const nearestTownsfolk = (direction: number): string | null => {
      for (let step = 1; step < ids.length; step += 1) {
        const id = ids[(seat + direction * step + ids.length * step) % ids.length]!;
        const player = playerById(state, id);
        if (player && roleTeam(player.roleId || "") === "townsfolk") return id;
      }
      return null;
    };
    targets.set(
      source.id,
      new Set(
        [nearestTownsfolk(-1), nearestTownsfolk(1)].filter(
          (id): id is string => Boolean(id) && !protectedTarget(id!),
        ),
      ),
    );
  }
  for (const effect of state.effects) {
    // A permanent poison (the Snake Charmer's) is not a No Dashii poison, even
    // when its source later becomes the No Dashii.
    if (effect.kind !== "poison" || effect.permanent === true) continue;
    const source = effect.sourceId == null ? null : playerById(state, effect.sourceId);
    const isNoDashii = effect.nodashii === true || (source && source.roleId === "nodashii");
    if (!isNoDashii) continue;
    const allowed = targets.get(effect.sourceId);
    if (!allowed || effect.targetId == null || !allowed.has(effect.targetId)) effect.active = false;
  }
  for (const [sourceId, wanted] of targets) {
    for (const targetId of wanted) {
      // No Dashii r3158: a seat that leaves and re-enters Townsfolk becomes
      // poisoned again. Revive its record instead of adding a duplicate id.
      const existing = state.effects.find(
        (effect) =>
          effect.kind === "poison" &&
          (effect.nodashii === true || effect.id.startsWith("eff-nodashii-")) &&
          effect.sourceId === sourceId &&
          effect.targetId === targetId,
      );
      if (existing) {
        if (!existing.active) {
          existing.active = true;
          existing.start = currentAt(state);
          existing.expires = null;
        }
        continue;
      }
      state.effects.push({
        id: "eff-nodashii-" + sourceId + "-" + targetId,
        kind: "poison",
        nodashii: true,
        sourceId,
        targetId,
        start: currentAt(state),
        expires: null,
        active: true,
      });
    }
  }
  // The Mutant's madness is a standing condition, not a nightly choice: it
  // follows the character holder and ends with its life or its impairment.
  reconcileMutantMadness(state);
}

// The killed Minion's poison holds while a living, unimpaired Vigormortis
// exists and the dead source is still a Minion (r3015). Recompute after
// deaths, character changes and source loss.
export function reconcileVigormortisPoison(state: GameState) {
  for (const effect of state.effects) {
    if (effect.vigormortis !== true) continue;
    const source = effect.sourceId == null ? null : playerById(state, effect.sourceId);
    // The permanent poison outlives its dead source, but not the source's own
    // impairment: a drunk or poisoned dead Minion's ability does nothing, so
    // the neighbour is healthy until the Minion is sober and healthy again.
    const shouldBeActive = Boolean(
      source &&
      vigormortisRetainsFor(state, source.id) &&
      roleTeam(source.roleId || "") === "minion" &&
      !isImpaired(state, source.id, currentAt(state)),
    );
    if (effect.active !== shouldBeActive) effect.active = shouldBeActive;
  }
}

export function svInfoForStep(
  state: GameState,
  step: NightStep,
  options: SvInfoOptions = {},
  version?: string,
) {
  const actor = step.actorId ? playerById(state, step.actorId) : null;
  const role = step.roleId;
  const impaired = actor ? isImpaired(state, actor.id, currentAt(state)) : false;
  const targetIds = options.targetIds || step.targetIds || [];
  const target = targetIds[0] ? playerById(state, targetIds[0]) : null;

  if (role === "eviltwin") {
    const declared = roleModule(role);
    const pair = evilTwinPair(state);
    const decision = declared
      ? resolveInformationCapability(
          declared,
          informationFacts(state, {
            actorId: actor ? actor.id : "",
            infoKind: "eviltwin",
            targetIds: [],
            registrations: {},
            impaired,
            at: currentAt(state),
            rulesetVersion: version,
            twins: pair ? { goodId: pair.good.id, evilId: pair.evil.id } : null,
          }),
        )
      : null;
    // The module names the two players and the character each other learns
    // (Evil Twin r3101); the engine keeps the wording, the journal and the
    // projection.
    const shown = decision?.kind === "note" ? decision.shown : undefined;
    const goodShown = shown?.[1];
    const twin = goodShown ? playerById(state, goodShown.playerId) : null;
    const twinRole = goodShown ? goodShown.roleId : null;
    return {
      kind: "note",
      textKey: twin ? "note.sv.evilTwin" : "note.sv.evilTwinMissing",
      textVars: twin
        ? { actor: actor ? actor.name : "—", twin: twin.name, twinRole: twinRole || "" }
        : { actor: actor ? actor.name : "—" },
      text:
        "Покажите Близнецам друг друга: " +
        (actor ? actor.name : "—") +
        " и " +
        (twin ? twin.name + " (" + roleLabel(twinRole) + ")" : "—") +
        ".",
      // A recorded command keeps its bytes: only the current version adds the
      // typed introduction, and only when the note actually showed a pair.
      ...(recordsEvilTwinShown(version) && shown ? { shown: [...shown] } : {}),
    };
  }
  if (role === "clockmaker") {
    const declared = roleModule(role);
    const decision = declared
      ? resolveInformationCapability(
          declared,
          informationFacts(state, {
            actorId: actor ? actor.id : "",
            infoKind: "clockmaker",
            targetIds: [],
            registrations: {},
            impaired,
            at: currentAt(state),
            rulesetVersion: version,
          }),
        )
      : null;
    // The module counts the distance to the nearest Minion in play, alive or
    // dead (Clockmaker r2967); the engine keeps who answers and the wording.
    const value =
      decision?.kind === "answer" && typeof decision.value === "number" ? decision.value : 0;
    const possible = decision?.kind === "answer" ? (decision.possible ?? []) : [];
    const vortox = vortoxFalsifies(state, role);
    const falsified = impaired || vortox;
    return {
      kind: "number",
      value,
      impaired,
      needsChoice: falsified,
      options: falsified ? possible.filter((choice) => !vortox || choice !== value) : [],
      textKey: "note.sv.clockmaker",
      textVars: { value },
      falsifiedSuffix: vortox,
      mayBeFalseSuffix: impaired && !vortox,
      text:
        "Расстояние от Демона до ближайшего Приспешника: " +
        value +
        (falsified ? ". Ведущий может дать ложную информацию: выберите число." : "."),
    };
  }
  if (role === "oracle") {
    const declared = roleModule(role);
    const decision = declared
      ? resolveInformationCapability(
          declared,
          informationFacts(state, {
            actorId: actor ? actor.id : "",
            infoKind: "oracle",
            targetIds: [],
            registrations: {},
            impaired,
            at: currentAt(state),
            version,
            rulesetVersion: version,
          }),
        )
      : null;
    // The module counts the dead evil players (Oracle r2909); the engine keeps
    // who answers and the wording.
    const value =
      decision?.kind === "answer" && typeof decision.value === "number" ? decision.value : 0;
    const possible = decision?.kind === "answer" ? (decision.possible ?? []) : [];
    const vortox = vortoxFalsifies(state, role);
    const falsified = impaired || vortox;
    return {
      kind: "number",
      value,
      impaired,
      needsChoice: falsified,
      options: falsified ? possible.filter((choice) => !vortox || choice !== value) : [],
      textKey: "note.sv.oracle",
      textVars: { value },
      falsifiedSuffix: vortox,
      mayBeFalseSuffix: impaired && !vortox,
      text:
        "Мёртвых злых игроков: " +
        value +
        (falsified ? ". Ведущий может дать ложную информацию: выберите число." : "."),
    };
  }
  if (role === "dreamer") {
    const vortox = vortoxFalsifies(state, role);
    const falsified = impaired || vortox;
    if (!requiresInfoPair(version)) {
      // A command recorded before the pair control kept the free-text note.
      // Replay reproduces that answer instead of demanding a pair.
      return {
        kind: "note",
        impaired,
        needsChoice: falsified,
        textKey: target ? "note.sv.dreamer" : "note.sv.dreamerChoose",
        textVars: target ? { target: target.name } : {},
        falsifiedSuffix: vortox,
        mayBeFalseSuffix: impaired && !vortox,
        text: target
          ? "Сон о " +
            target.name +
            ": покажите 1 добрую и 1 злую роль; одна из них — роль " +
            target.name +
            "." +
            (falsified
              ? " Ведущий может дать ложную информацию: ни одна из ролей не обязана быть верной."
              : "")
          : "Выберите игрока: покажите 1 добрую и 1 злую роль.",
      };
    }
    // The role names the target, the two character pools and what the target
    // may register as. The engine decides which pairs are legal.
    const declared = roleModule(role);
    const decision = declared
      ? resolveInformationCapability(
          declared,
          informationFacts(state, {
            actorId: actor ? actor.id : "",
            infoKind: "dreamer",
            targetIds,
            registrations: {},
            impaired,
            at: currentAt(state),
            rulesetVersion: version,
          }),
        )
      : null;
    const pair = decision?.kind === "role-pair" ? decision : null;
    const possible = pair ? pair.possible : [];
    const trueRole = pair ? (playerById(state, pair.subjectId)?.roleId ?? null) : null;
    const possibleGood = pair ? pair.good.filter((id) => possible.includes(id)) : [];
    const possibleEvil = pair ? pair.evil.filter((id) => possible.includes(id)) : [];
    const pairOptions: string[] = [];
    for (const goodRole of pair ? pair.good : []) {
      for (const evilRole of pair ? pair.evil : []) {
        // Dreamer r2904: the pair holds the chosen player's character and a
        // character of the opposite kind. A Vortox r3017 makes both false.
        const legal = vortox
          ? goodRole !== trueRole && evilRole !== trueRole
          : impaired
            ? true
            : possibleGood.includes(goodRole) || possibleEvil.includes(evilRole);
        if (legal) pairOptions.push(goodRole + "|" + evilRole);
      }
    }
    return {
      kind: "role-pair",
      needsChoice: true,
      options: pairOptions,
      impaired,
      hostAnswer: true,
      textKey: target ? "note.sv.dreamer" : "note.sv.dreamerChoose",
      textVars: target ? { target: target.name } : {},
      falsifiedSuffix: vortox,
      mayBeFalseSuffix: impaired && !vortox,
      text: target
        ? "Сон о " +
          target.name +
          ": покажите 1 добрую и 1 злую роль; одна из них — роль " +
          target.name +
          ". Выберите пару." +
          (falsified
            ? " Ведущий может дать ложную информацию: ни одна из ролей не обязана быть верной."
            : "")
        : "Выберите игрока: покажите 1 добрую и 1 злую роль.",
    };
  }
  if (role === "seamstress") {
    const [a, b] = targetIds.map((id) => playerById(state, id));
    if (!a || !b) {
      return {
        kind: "yes-no",
        needsChoice: true,
        options: [true, false],
        textKey: "note.sv.seamstressChoose",
        text: "Выберите двух игроков.",
      };
    }
    // Seamstress r3354 detects alignment, so per-answer Recluse and Spy
    // registration applies (r3229, r3269). Older journals compared real teams.
    const registrations = options.registrations || step.registrations || {};
    const same = comparesSeamstressRegistrations(version)
      ? alignmentOf(state, a, registrations) === alignmentOf(state, b, registrations)
      : realTeamOf(a) === realTeamOf(b);
    const vortox = vortoxFalsifies(state, role);
    const falsified = impaired || vortox;
    return {
      kind: "yes-no",
      value: same,
      impaired,
      needsChoice: falsified,
      options: falsified ? [true, false].filter((choice) => !vortox || choice !== same) : [],
      textKey: same ? "note.sv.seamstressSame" : "note.sv.seamstressDifferent",
      textVars: { a: a.name, b: b.name },
      falsifiedSuffix: vortox,
      mayBeFalseSuffix: impaired && !vortox,
      text:
        a.name +
        " и " +
        b.name +
        ": " +
        (same ? "на одной стороне." : "на разных сторонах.") +
        (falsified ? " Ведущий может дать ложную информацию." : ""),
    };
  }
  if (role === "sage") {
    const vortox = vortoxFalsifies(state, role);
    const actor = step.actorId ? playerById(state, step.actorId) : null;
    // Drunk r3165: a Drunk shown the Sage wakes as the Sage but has no ability,
    // so the Storyteller may give them false information.
    const drunk = actor?.roleId === "drunk";
    const falsified = impaired || vortox || drunk;
    if (!requiresInfoPair(version)) {
      return {
        kind: "note",
        impaired,
        needsChoice: falsified,
        textKey: "note.sv.sage",
        falsifiedSuffix: vortox,
        mayBeFalseSuffix: drunk || (impaired && !vortox),
        text:
          "Демон убил Мудреца. Покажите 2 игроков, один из которых — Демон." +
          (falsified
            ? " Ведущий может дать ложную информацию: ни один из них не обязан быть Демоном."
            : ""),
      };
    }
    const { demonId, recluseId } = sageRegistrants(state, step);
    const seats = orderedPlayers(state).map((player) => player.id);
    let options = everyPair(seats);
    // Recluse r3007 + Sage r3009 jinx: a living or dead unimpaired Recluse may
    // register as the Demon, so a pair naming it is a legal answer even when
    // the actual killer is not in the pair. The registration is implied only
    // when the pair contains no actual Demon (recordSageRecluseRegistration).
    const candidates = new Set(
      [demonId, recluseId].filter((id): id is string => typeof id === "string"),
    );
    if (candidates.size) {
      // A Vortox r3017 makes the statement false, so neither may be the actual
      // Demon. A Recluse may still be shown, but a Vortox or impaired Sage
      // records no registration. An impaired Sage, or a Drunk, may be shown
      // any pair.
      options = options.filter((option) => {
        const [left, right] = option.split("|");
        if (drunk) return true;
        if (vortox) return !(left === demonId || right === demonId);
        if (impaired) return true;
        return (left != null && candidates.has(left)) || (right != null && candidates.has(right));
      });
    }
    return {
      kind: "player-pair",
      needsChoice: true,
      options,
      impaired,
      hostAnswer: true,
      textKey: "note.sv.sage",
      falsifiedSuffix: vortox,
      mayBeFalseSuffix: drunk || (impaired && !vortox),
      text:
        "Демон убил Мудреца. Покажите 2 игроков, один из которых — Демон. Выберите пару." +
        (falsified
          ? " Ведущий может дать ложную информацию: ни один из них не обязан быть Демоном."
          : ""),
    };
  }
  if (role === "sweetheart") {
    return {
      kind: "note",
      textKey: "note.sv.sweetheart",
      text: "Выберите игрока: он пьян до конца игры.",
    };
  }
  if (role === "barber") {
    return {
      kind: "note",
      textKey: "note.sv.barber",
      text: "Демон может выбрать двух игроков (не Демона) и поменять их роли.",
    };
  }
  if (role === "philosopher") {
    return {
      kind: "note",
      textKey: "note.sv.philosopher",
      text: "Выберите добрую роль; Философ получает её способность, а её владелец пьян.",
    };
  }
  if (role === "cerenovus") {
    return {
      kind: "note",
      textKey: "note.sv.cerenovus",
      text: "Выберите игрока и добрую роль: завтра он должен быть «помешан» на этой роли.",
    };
  }
  if (role === "pithag") {
    return {
      kind: "note",
      textKey: "note.sv.pithag",
      text: "Выберите игрока и роль: если роли нет в игре, он становится ею. Новый Демон убивает по решению ведущего.",
    };
  }
  if (role === "snakecharmer") {
    return {
      kind: "note",
      textKey: "note.sv.snakecharmer",
      text: "Если выбрали Демона, поменяйте роли и стороны; Демон становится отравлен.",
    };
  }
  if (role === "flowergirl" || role === "towncrier") {
    const declared = roleModule(role);
    const facts = declared
      ? informationFacts(state, {
          actorId: actor ? actor.id : "",
          infoKind: role,
          targetIds: [],
          registrations: {},
          impaired,
          at: currentAt(state),
          rulesetVersion: version,
        })
      : null;
    const decision = declared && facts ? resolveInformationCapability(declared, facts) : null;
    // Aggregate totals and token markers omit voter and nominator identities.
    // Their presence never establishes the answer from a partial ledger.
    if (!facts || facts.votesToday === null) {
      return {
        kind: "yes-no",
        impaired,
        needsChoice: true,
        hostAnswer: true,
        options: [true, false],
        textKey: "note.sv.noDay",
        text: "Нет данных о прошедшем дне: ведущий отвечает вручную.",
      };
    }
    const vortox = vortoxFalsifies(state, role);
    const falsified = impaired || vortox;
    const value =
      decision?.kind === "answer" && typeof decision.value === "boolean" ? decision.value : false;
    const possible = decision?.kind === "answer" ? (decision.possible ?? []) : [];
    return {
      kind: "yes-no",
      value,
      impaired,
      needsChoice: falsified,
      options: falsified ? possible.filter((choice) => !vortox || choice !== value) : [],
      textKey:
        role === "flowergirl"
          ? value
            ? "note.sv.flowergirlYes"
            : "note.sv.flowergirlNo"
          : value
            ? "note.sv.towncrierYes"
            : "note.sv.towncrierNo",
      falsifiedSuffix: vortox,
      mayBeFalseSuffix: impaired && !vortox,
      text:
        (role === "flowergirl" ? "Демон голосовал сегодня: " : "Приспешник выдвигал сегодня: ") +
        (value ? "да." : "нет.") +
        (falsified ? " Ведущий может дать ложную информацию." : ""),
    };
  }
  if (role === "juggler") {
    const record =
      perHolderJugglerDays(version) && step.actorId
        ? jugglerRecordFor(state, step.actorId)
        : jugglerRecord(state, step.actorId);
    const guesses = jugglerGuesses(record?.guesses);
    const stored = record?.correct;
    const value =
      typeof stored === "number"
        ? stored
        : guesses.filter((guess) => {
            const player = playerById(state, guess.playerId);
            return Boolean(player && player.roleId === guess.roleId);
          }).length;
    const vortox = vortoxFalsifies(state, role);
    const falsified = impaired || vortox;
    return {
      kind: "number",
      value,
      impaired,
      needsChoice: falsified,
      options: falsified ? numberChoices(5).filter((choice) => !vortox || choice !== value) : [],
      textKey: "note.sv.juggler",
      textVars: { value, total: guesses.length },
      falsifiedSuffix: vortox,
      mayBeFalseSuffix: impaired && !vortox,
      text:
        "Жонглёр угадал верно: " +
        value +
        " из " +
        guesses.length +
        "." +
        (falsified ? " Ведущий может дать ложную информацию: выберите число." : ""),
    };
  }
  if (role === "mathematician") {
    const declared = roleModule(role);
    const decision = declared
      ? resolveInformationCapability(
          declared,
          informationFacts(state, {
            actorId: actor ? actor.id : "",
            infoKind: "mathematician",
            targetIds: [],
            registrations: {},
            impaired,
            at: currentAt(state),
            rulesetVersion: version,
          }),
        )
      : null;
    // The module counts the distinct characters marked abnormal; the engine
    // keeps who answers, the wording and the ledger clear.
    const value =
      decision?.kind === "answer" && typeof decision.value === "number" ? decision.value : 0;
    const possible = decision?.kind === "answer" ? (decision.possible ?? []) : [];
    const vortox = vortoxFalsifies(state, role);
    const falsified = impaired || vortox;
    return {
      kind: "number",
      value,
      impaired,
      needsChoice: falsified,
      options: falsified ? possible.filter((choice) => !vortox || choice !== value) : [],
      textKey: "note.sv.mathematician",
      falsifiedSuffix: vortox,
      mayBeFalseSuffix: impaired && !vortox,
      text:
        "Способности сработали некорректно: " +
        value +
        "." +
        (falsified ? " Ведущий может дать ложное число: выберите число." : ""),
    };
  }
  return { kind: "none" };
}

// Klutz r1758: "When you learn that you died, publicly choose 1 alive player:
// if they are evil, your team loses." The choice happens at the death, so the
// host records it as soon as the player is told instead of waiting for a night
// wake; a player who dies before the choice is replaced, never a strand.
// States r1039: an ability that triggers while drunk or poisoned is wasted,
// even if the player becomes healthy later. The death record stores the
// trigger-time fact; the live effect graph is only a fallback.
export function failedAtDeath(state: GameState, playerId: string): boolean {
  const death = [...state.deaths].reverse().find((entry) => entry.playerId === playerId);
  return typeof death?.impaired === "boolean"
    ? death.impaired
    : isImpaired(state, playerId, currentAt(state));
}

// Sweetheart r3338 and Abilities r1376: a daytime death resolves now, not at
// the reminder in the night order. Match the actual death's private effect.
export function pendingDaySweetheart(state: GameState) {
  if (state.phase !== "day" || state.winner || isManualScript(state.script)) return null;
  for (const death of state.deaths) {
    if (death.fake || death.phase !== "day" || death.number !== state.day.number) continue;
    const actor = playerById(state, death.playerId);
    if (!actor || actor.alive || !hasAbility(actor, "sweetheart")) continue;
    if (death.impaired ?? failedAtDeath(state, actor.id)) continue;
    const resolved = state.effects.some(
      (effect) =>
        effect.onDeath &&
        effect.kind === "drunk" &&
        effect.sourceId === actor.id &&
        effect.start?.phase === "day" &&
        effect.start.number === death.number,
    );
    if (!resolved) return { key: "day-sweetheart:" + death.id, actor, death };
  }
  return null;
}

function ownsDaySweetheartChoice(
  roleId: RoleId | null | undefined,
  actor: Player,
  ports: CommandExecutionContext,
): boolean {
  return (
    roleId === "sweetheart" &&
    actor.deadAt?.phase === "day" &&
    resolvesDaySweetheart(ports.rulesetVersion)
  );
}

function applySweetheartDrunk(state: GameState, actor: Player, targetId: string, start: DeadAt) {
  state.effects.push({
    id: "eff-sweetheart-" + targetId,
    kind: "drunk",
    sourceId: actor.id,
    targetId,
    start,
    expires: null,
    active: true,
    onDeath: true,
  });
}

export function resolveDaySweetheart(
  state: GameState,
  key: string,
  targets: string[],
  ports: CommandExecutionContext,
): SvStepResult {
  const pending = pendingDaySweetheart(state);
  const targetId = targets.length === 1 ? targets[0] : undefined;
  const target = targetId ? playerById(state, targetId) : null;
  if (!pending || pending.key !== key || !target) {
    return {
      ok: false,
      errorCode: "error.sweetheart-before-night",
      error: "Выберите одного игрока для Душечки.",
    };
  }
  applySweetheartDrunk(state, pending.actor, target.id, {
    phase: "day",
    number: pending.death.number,
  });
  addLog(
    state,
    {
      secret: true,
      kind: "ability",
      title: "Душечка",
      detail: target.name + " пьян до конца игры.",
      playerId: pending.actor.id,
    },
    ports,
  );
  return { ok: true };
}

function resolveKlutzChoice(
  state: GameState,
  klutz: Player,
  step: NightStep | null,
  target: Player,
  ports: CommandExecutionContext,
) {
  klutz.used = klutz.used || {};
  klutz.used.klutz = true;
  klutz.used.klutzTarget = target.id;
  let noteKey = "note.klutzNotEvil";
  let note = target.name + " не злой: команда Растяпы не проигрывает.";
  if (failedAtDeath(state, klutz.id)) {
    noteKey = "note.abilityFailed";
    note = "Способность не сработала: игрок отравлен или пьян.";
  } else if (realTeamOf(target) === "evil") {
    // The trigger is the target's evil alignment, not a comparison with the
    // Klutz's own team. An evil Klutz therefore loses for evil and good wins.
    const klutzTeam = realTeamOf(klutz) === "evil" ? "evil" : "good";
    noteKey = "note.klutzEvil";
    note = target.name + " злой: команда Растяпы проигрывает.";
    setWinner(state, klutzTeam === "evil" ? "good" : "evil", "klutz", ports);
  }
  if (step) {
    step.targetIds = [target.id];
    setStepNote(step, noteKey, { name: target.name }, note);
    step.done = true;
    step.completedAt = nowIso(ports);
  }
  addLog(
    state,
    {
      secret: true,
      kind: "ability",
      title: "Растяпа выбирает " + target.name,
      detail: note,
      playerId: klutz.id,
    },
    ports,
  );
}

/** Record the Klutz's public choice at the moment the player learns of the death. */
export function recordKlutzChoice(
  state: GameState,
  targetId: string,
  ports: CommandExecutionContext = systemPorts,
  playerId?: string,
): SvStepResult {
  const guard = lifecycleGuard(state, "recordKlutzChoice");
  if (guard) return guard;
  // Klutz r3335: the player chooses when the death is announced, so the night
  // that hid the death cannot decide the game before dawn.
  if (refusesKlutzChoiceAtNight(ports.rulesetVersion) && state.phase === "night") {
    return {
      ok: false,
      errorCode: "error.81",
      error: "Смерть ещё не объявлена: выбор Растяпы записывается днём.",
    };
  }
  const entry = playerId ? klutzEntryContext(state, playerId) : null;
  if (playerId && (!entry || entry.historical)) {
    return { ok: false, errorCode: "error.29", error: "Растяпа не может выбрать." };
  }
  const klutz =
    entry?.player ??
    orderedPlayers(state).find(
      (player) =>
        hasAbility(player, "klutz") && !player.alive && !(player.used && player.used.klutz),
    );
  if (!klutz) return { ok: false, errorCode: "error.29", error: "Растяпа не может выбрать." };
  const target = playerById(state, targetId);
  if (!target || targetIsDead(target, ports.rulesetVersion)) {
    return { ok: false, errorCode: "error.55", error: "Нельзя выбрать мёртвого игрока." };
  }
  const step =
    state.night.queue.find(
      (candidate) =>
        candidate.roleId === "klutz" && candidate.actorId === klutz.id && !candidate.done,
    ) || null;
  resolveKlutzChoice(state, klutz, step, target, ports);
  return { ok: true };
}

/** The host may annotate an already-made public choice, not make one later. */
export function klutzEntryContext(state: GameState, playerId?: string) {
  if (state.phase !== "day" || state.winner) return null;
  for (const player of orderedPlayers(state)) {
    if (
      (playerId && player.id !== playerId) ||
      player.alive ||
      player.used.klutz ||
      !hasAbility(player, "klutz")
    )
      continue;
    const death = state.deaths.findLast((entry) => entry.playerId === player.id && !entry.fake);
    const historical = Boolean(death && death.number < state.day.number);
    if (
      historical &&
      state.log.some((line) => line.case === "klutz-history" && line.deathId === death?.id)
    )
      continue;
    return { player, death, historical };
  }
  return null;
}

export function recordKlutzHistory(
  state: GameState,
  playerId: string,
  targetId: string,
  ports: CommandExecutionContext = systemPorts,
): SvStepResult {
  const guard = lifecycleGuard(state, "recordKlutzHistory");
  if (guard) return guard;
  const context = klutzEntryContext(state, playerId);
  const target = playerById(state, targetId);
  if (!context?.historical || !context.death)
    return { ok: false, errorCode: "error.29", error: "Нет пропущенной записи выбора Растяпы." };
  if (!target || target.id === playerId)
    return { ok: false, errorCode: "error.31", error: "Цель не найдена." };
  // Do not look up today's life, team or impairment as if they were true
  // when the choice was made. Unlike recordKlutzChoice, this only adds a log.
  const line = addLog(
    state,
    {
      secret: true,
      kind: "note",
      case: "klutz-history",
      title: "Растяпа: ранее сделанный выбор",
      detail: context.player.name + " → " + target.name + ". Только запись, без пересчёта исхода.",
      playerId,
      targetIds: [target.id],
    },
    ports,
  );
  line.deathId = context.death.id;
  line.noteKey = "klutzHistoryLogDetail";
  line.noteVars = { actor: context.player.name, target: target.name };
  return { ok: true };
}

// The read-only facts of a character change. "In play" means a seat holds the
// character: a Philosopher who borrowed an absent character has not put it in
// play, so the Pit-Hag may create it (Philosopher r2421 Summary: "If the
// Philosopher chose a character that was not in play at the time but is in
// play now, that character is drunk").
function transformationFacts(
  state: GameState,
  actor: Player,
  target: Player,
  newRoleId: RoleId,
  cause: TransformationCause,
  impaired: boolean,
  at: DeadAt,
): TransformationContext {
  return {
    actorId: actor.id,
    targetId: target.id,
    newRoleId,
    cause,
    impaired,
    at,
    roleInPlay: (candidate) => Boolean(holderOf(state, candidate)),
    nameOf: (playerId) => playerById(state, playerId)?.name || "",
    actualRoleOf: (playerId) => playerById(state, playerId)?.roleId ?? null,
    hasPlayer: (playerId) => playerById(state, playerId) != null,
  };
}

export function completeSvStep(
  state: GameState,
  step: NightStep,
  options: SvOptions = {},
  ports: CommandExecutionContext = systemPorts,
): SvStepResult {
  const actor = step.actorId ? playerById(state, step.actorId) : null;
  if (!actor) return { ok: false, errorCode: "error.1", error: "Игрок не найден." };
  actor.used = actor.used || {};
  const targets = options.targetIds || [];
  const at = currentAt(state);
  const order = Number(step.order) || 0;
  const impaired = isImpaired(state, actor.id, at);
  // Cerenovus r3329: "choose a player & a good character". From the
  // command-contract version an incomplete choice does not close the step;
  // older journals keep the recorded no-effect completion.
  if (step.roleId === "cerenovus") {
    if (enforcesSvCommandContracts(ports.rulesetVersion)) {
      if (!targets[0] || !options.roleId) {
        return {
          ok: false,
          errorCode: "error.2",
          error: "Выберите игрока и добрую роль из сценария.",
        };
      }
      if (!GOOD_ROLES(state).includes(options.roleId)) {
        return { ok: false, errorCode: "error.2", error: "Выберите добрую роль из сценария." };
      }
    } else if (targets[0] && options.roleId && !GOOD_ROLES(state).includes(options.roleId)) {
      return { ok: false, errorCode: "error.2", error: "Выберите добрую роль из сценария." };
    }
  }
  const declared = step.roleId ? roleModule(step.roleId) : null;
  if (declared && nightResolverFor(declared, at.number)) {
    // A migrated role never falls through to the branches below, so a missing
    // resolution is a visible test failure instead of a silent fallback.
    applyRoleAbility(
      state,
      declared,
      step,
      targets,
      at,
      { chosenRoleId: options.roleId ?? null },
      ports,
    );
    return { ok: true };
  }

  if (step.roleId === "philosopher") {
    const roleId = options.roleId || null;
    if (!roleId) {
      setStepNote(step, "note.abilityUnused", null, "Способность не использована.");
      return { ok: true };
    }
    if (!GOOD_ROLES(state).includes(roleId)) {
      return { ok: false, errorCode: "error.2", error: "Выберите добрую роль из сценария." };
    }
    actor.used.philosopher = true;
    if (impaired) {
      setStepNote(
        step,
        "note.abilityFailed",
        null,
        "Способность не сработала: игрок отравлен или пьян.",
      );
      return { ok: true };
    }
    actor.used.philosopherAbility = roleId;
    const owner = holderOf(state, roleId);
    reconcilePhilosopherDrunk(state);
    if (owner) {
      setStepNote(
        step,
        "note.philosopherOwner",
        { owner: owner.name, role: roleId },
        owner.name + " (" + roleLabel(roleId) + ") пьян: способность у Философа.",
      );
    } else {
      setStepNote(
        step,
        "note.philosopherAbility",
        { role: roleId },
        "Философ получает способность: " + roleLabel(roleId) + ".",
      );
    }
    const borrowed = philosopherAbilityStep(state, actor, true, ports.rulesetVersion);
    if (borrowed && !state.night.queue.some((candidate) => candidate.key === borrowed.key)) {
      insertStepInto(state.night.queue, borrowed);
    }
    return { ok: true };
  }

  if (step.roleId === "pithag") {
    const target = targets[0] ? playerById(state, targets[0]) : null;
    if (!target) return { ok: false, errorCode: "error.31", error: "Цель не найдена." };
    // The impaired Pit-Hag spends the step without choosing a character, as
    // before the migration.
    if (impaired) {
      setStepNote(
        step,
        "note.abilityFailed",
        null,
        "Способность не сработала: игрок отравлен или пьян.",
      );
      return { ok: true };
    }
    const roleId = options.roleId || null;
    if (
      !roleId ||
      !isSupportedRole(roleId) ||
      !(state.script && state.script.roles.includes(roleId))
    ) {
      return { ok: false, errorCode: "error.2", error: "Выберите роль из сценария." };
    }
    const module = roleModule("pithag");
    const decision =
      module &&
      resolveTransformationCapability(
        module,
        transformationFacts(state, actor, target, roleId, "pithag", impaired, at),
      );
    // The Pit-Hag's change replaces one character; it swaps none.
    if (!decision || decision.kind === "swap") {
      return { ok: false, errorCode: "error.5", error: "Способность Pit-Hag не объявлена." };
    }
    if (decision.kind === "no-effect" && decision.reason === "impaired") {
      setStepNote(
        step,
        "note.abilityFailed",
        null,
        "Способность не сработала: игрок отравлен или пьян.",
      );
      return { ok: true };
    }
    if (decision.kind === "no-effect") {
      // Pit-Hag r2998: the change happens only "if that character is not in
      // play". Choosing a character already in play is a legal outcome in
      // which nothing happens, not an error.
      setStepNote(
        step,
        "note.pithagInPlay",
        { role: roleId },
        roleLabel(roleId) + " уже в игре: ничего не происходит.",
      );
      return { ok: true };
    }
    // "If a Demon is made, deaths tonight are arbitrary": the created Demon
    // does not wake in its own slot and the host records the deaths here.
    const createsDemon = roleTeam(decision.roleId) === "demon";
    replaceCharacter(state, decision.playerId, decision.roleId, {
      order,
      currentKey: step.key,
      suppressWake: createsDemon,
      cause: "pithag",
      version: ports.rulesetVersion,
    });
    if (createsDemon) step.canKill = true;
    if (decision.roleId === "eviltwin") {
      // The opposing twin is the Storyteller's choice; the pair stays unset
      // until the host records it with the twin correction.
      setStepNote(
        step,
        "note.sv.pithagEvilTwinPartner",
        { name: target.name },
        target.name + " становится Злым Близнецом. Выберите партнёра правкой «Партнёр Близнецов».",
      );
      return { ok: true };
    }
    setStepNote(
      step,
      "note.characterBecame",
      { name: target.name, role: decision.roleId },
      target.name +
        " становится: " +
        roleLabel(decision.roleId) +
        (createsDemon ? ". Смерти этой ночью выбирает ведущий." : "."),
    );
    return { ok: true };
  }

  if (step.roleId === "snakecharmer") {
    const target = targets[0] ? playerById(state, targets[0]) : null;
    // Snake Charmer r3367: "choose an alive player". A Zombuul registers dead
    // (Zombuul r3263: "counts as a dead player in almost every way").
    if (target && targetIsDead(target, ports.rulesetVersion)) {
      return { ok: false, errorCode: "error.55", error: "Нельзя выбрать мёртвого игрока." };
    }
    if (!target || !target.roleId) return { ok: true };
    const module = roleModule("snakecharmer");
    const decision =
      module &&
      resolveTransformationCapability(
        module,
        transformationFacts(state, actor, target, target.roleId, "snakecharmer", impaired, at),
      );
    if (!decision) {
      return { ok: false, errorCode: "error.5", error: "Способность Заклинателя не объявлена." };
    }
    // Nothing happens for a player who is not the Demon or a failed ability:
    // the step keeps the shared note.
    if (decision.kind !== "swap") return { ok: true };
    const other = playerById(state, decision.playerId);
    if (!other) return { ok: true };
    swapCharacters(state, actor, other, {
      order,
      currentKey: step.key,
      alignments: decision.alignments,
      reveal: "youare",
      version: ports.rulesetVersion,
    });
    if (!decision.poisoned) {
      setStepNote(
        step,
        "note.characterSwap",
        { first: actor.name, second: other.name },
        actor.name + " и " + other.name + " меняются персонажами.",
      );
      return { ok: true };
    }
    // The poison is written after the swap, which reconciles the No Dashii's
    // and the Vigormortis's poison first. It outlives its source: the new
    // Demon may die or be impaired and the new Snake Charmer stays poisoned.
    const id = "eff-" + module!.id + "-" + actor.id + "-" + other.id;
    if (!state.effects.some((effect) => effect.id === id)) {
      state.effects.push({
        id,
        kind: "poison",
        permanent: true,
        sourceId: actor.id,
        targetId: other.id,
        start: at,
        expires: null,
        active: true,
      });
    }
    setStepNote(
      step,
      "note.characterSwapPoisoned",
      { actor: actor.name, target: other.name },
      actor.name + " и " + other.name + " меняются персонажами; " + other.name + " отравлен.",
    );
    return { ok: true };
  }

  if (step.roleId === "barber") {
    // The queued step can outlive the last Demon; the choice needs a living
    // chooser, so the swap is a no-op then (Barber r1757, Glossary r3168).
    if (!livingPlayers(state).some((player) => roleTeam(player.roleId || "") === "demon")) {
      return { ok: true };
    }
    const [first, second] = targets.map((id) => playerById(state, id));
    if (!first || !second || first.id === second.id) return { ok: true };
    // Barber r3341: the Demon chooses two players and may choose itself, but
    // not another Demon. With several living Demons the Storyteller chooses
    // which one makes the swap, so the chosen Demon is the one among the two
    // targets; only a second Demon in the same swap is illegal. A dead Demon
    // cannot be the chooser either, so a pair that holds one is illegal too.
    const demonTargets = [first, second].filter(
      (player) => roleTeam(player.roleId || "") === "demon",
    );
    if (
      demonTargets.length > 1 ||
      (demonTargets.length === 1 &&
        demonTargets[0]!.alive !== true &&
        refusesDeadDemonInBarberPair(ports.rulesetVersion))
    ) {
      return { ok: false, errorCode: "error.53", error: "Нельзя выбрать другого Демона." };
    }
    swapCharacters(state, first, second, {
      order,
      currentKey: step.key,
      reveal: "rolechange",
      version: ports.rulesetVersion,
    });
    setStepNote(
      step,
      "note.characterSwap",
      { first: first.name, second: second.name },
      first.name + " и " + second.name + " меняются персонажами.",
    );
    return { ok: true };
  }

  if (step.roleId === "klutz") {
    // Klutz r3335: the choice happens when the death is announced, so the
    // step the death queued cannot settle the game before dawn.
    if (refusesKlutzChoiceAtNight(ports.rulesetVersion) && state.phase === "night") {
      return {
        ok: false,
        errorCode: "error.81",
        error: "Смерть ещё не объявлена: выбор Растяпы записывается днём.",
      };
    }
    const recordedId = typeof actor.used.klutzTarget === "string" ? actor.used.klutzTarget : null;
    const targetId = targets[0] || recordedId;
    const target = targetId ? playerById(state, targetId) : null;
    if (!target) return { ok: false, errorCode: "error.31", error: "Цель не найдена." };
    // The public choice is made when the Klutz learns of the death, so a new
    // choice must be a living player. A choice recorded at the death stands
    // even if that player dies before the queued step resolves.
    if (!recordedId && targetIsDead(target, ports.rulesetVersion)) {
      return { ok: false, errorCode: "error.55", error: "Нельзя выбрать мёртвого игрока." };
    }
    resolveKlutzChoice(state, actor, step, target, ports);
    return { ok: true };
  }

  if (step.roleId === "seamstress") {
    const [first, second] = targets.map((id) => playerById(state, id));
    if (!first || !second) {
      return { ok: false, errorCode: "error.41", error: "Выберите двух разных игроков." };
    }
    if (first.id === actor.id || second.id === actor.id) {
      return { ok: false, errorCode: "error.40", error: "Нельзя выбрать себя." };
    }
    actor.used.seamstress = true;
  }
  if (step.roleId === "juggler") actor.used.juggler = true;
  if (step.roleId === "witch" && targets[0] && !impaired && livingPlayers(state).length > 3) {
    state.effects.forEach((effect) => {
      if (effect.kind === "witch" && effect.sourceId === actor.id) effect.active = false;
    });
    state.effects.push({
      id: "eff-witch-" + actor.id + "-" + targets[0],
      kind: "witch",
      sourceId: actor.id,
      targetId: targets[0],
      day: at.number,
      start: at,
      expires: { phase: "night", number: at.number + 1 },
      active: true,
    });
  }
  if (step.roleId === "sweetheart" && targets[0] && !failedAtDeath(state, actor.id)) {
    applySweetheartDrunk(state, actor, targets[0], actor.deadAt || at);
  }
  if (step.roleId === "eviltwin") {
    // Evil Twin r3101: "Point at the Evil Twin, then show the Evil Twin token
    // to the Good Twin. Point at the Good Twin, then show the Good Twin's
    // character token to the Evil Twin." A missing partner keeps the
    // correction path and offers no card.
    const pair = evilTwinPair(state);
    if (pair && queuesTokenReveals(ports.rulesetVersion)) {
      insertRevealStep(
        state,
        "eviltwin",
        pair.good,
        order + 0.05,
        [pair.evil.id],
        ports.rulesetVersion,
      );
      insertRevealStep(
        state,
        "eviltwin",
        pair.evil,
        order + 0.1,
        [pair.good.id],
        ports.rulesetVersion,
      );
    }
  }
  if (step.roleId === "mathematician") {
    // Mathematician r3365 removes the reminders at its wake, and States r1039
    // gives a drunk or poisoned player no ability, so only a working holder's
    // completed wake removes them.
    if (!requiresWorkingLedgerClear(ports.rulesetVersion) || !isImpaired(state, actor.id, at)) {
      state.abnormal = [];
    }
  }
  return { ok: true };
}

/** The Pit-Hag's arbitrary deaths are separate from a normal Demon attack. */
export function svMayorRedirectNeeded(
  state: GameState,
  step: NightStep,
  targetId: string,
  ports: CommandExecutionContext = systemPorts,
): boolean {
  if (
    !step.sv ||
    !step.actorId ||
    !step.canKill ||
    step.skipped ||
    !DEMON_ROLES.has(step.roleId || "") ||
    step.arbitraryDeaths
  ) {
    return false;
  }
  const at = currentAt(state);
  return Boolean(
    playerById(state, step.actorId)?.alive &&
    attackNeedsRedirect(state, { attackerId: step.actorId, targetId, at }) &&
    !bmrCannotDie(state, targetId, at, { cause: "ability", demonAttack: true }, ports),
  );
}

export function recordSvOutcome(
  state: GameState,
  stepKey: string,
  options: SvOptions = {},
  ports: CommandExecutionContext = systemPorts,
) {
  const guard = lifecycleGuard(state, "recordSvOutcome");
  if (guard) return guard;
  const step = state.night.queue.find((candidate) => candidate.key === stepKey);
  if (!step || !step.sv) return { ok: false, errorCode: "error.36", error: "Шаг не найден." };
  const at = currentAt(state);
  let deathIds = Array.isArray(options.deathIds)
    ? options.deathIds.map(String).filter((id) => playerById(state, id))
    : [];
  // A step offers deaths only when its ability allows them. The Pit-Hag gains
  // that control when it creates a Demon (r2998); a command recorded before
  // this rule keeps the deaths it marked.
  if (
    deathIds.length &&
    !step.canKill &&
    !(step.roleId === "pithag" && marksPithagDeathsOnAnyStep(ports.rulesetVersion))
  ) {
    return {
      ok: false,
      errorCode: "error.51",
      error: "Движок сам разрешает смерть этого шага.",
    };
  }
  const demon = DEMON_ROLES.has(step.roleId || "");
  const chosenId = step.targetIds?.[0];
  const currentRedirect = resolvesSvMayorRedirect(ports.rulesetVersion);
  const needsRedirect = Boolean(
    currentRedirect && chosenId && svMayorRedirectNeeded(state, step, chosenId, ports),
  );
  const redirectId = currentRedirect ? options.redirectId : null;
  if (currentRedirect && step.redirectId) {
    return { ok: false, errorCode: "error.51", error: "Исход атаки уже записан." };
  }
  if (
    redirectId != null &&
    (!needsRedirect ||
      typeof redirectId !== "string" ||
      (redirectId !== "none" && (redirectId === chosenId || !state.order.includes(redirectId))))
  ) {
    return { ok: false, errorCode: "error.43", error: "Недопустимое перенаправление атаки." };
  }
  if (
    needsRedirect &&
    options.deathIds !== undefined &&
    (!Array.isArray(options.deathIds) || options.deathIds.some((id) => id !== chosenId))
  ) {
    return {
      ok: false,
      errorCode: "error.51",
      error: "Смерть должна совпадать с выбранной целью.",
    };
  }
  // States r1039: a drunk or poisoned player has no ability, so a poisoned
  // Demon cannot kill anyone. The BMR path already enforces this; the S&V
  // outcome path is the only kill writer for its Demons.
  if (demon && step.actorId && deathIds.length && isImpaired(state, step.actorId, at)) {
    return {
      ok: false,
      errorCode: "error.52",
      error: "Способность не сработала: игрок отравлен или пьян.",
    };
  }
  if (demon && validatesSvDemonDeath(ports.rulesetVersion)) {
    const chosenTargets = Array.isArray(step.targetIds) ? step.targetIds.map(String) : [];
    // Fang Gu r2974: "Each night*, choose a player: they die." The Sects &
    // Violets outcome may only repeat the chosen target, and at most the
    // number the step allows. A Demon the Pit-Hag created may kill any players
    // that night (Pit-Hag r3326: "you may choose any players to kill").
    if (!step.arbitraryDeaths && deathIds.some((id) => !chosenTargets.includes(id))) {
      return {
        ok: false,
        errorCode: "error.51",
        error: "Смерть должна совпадать с выбранными целями.",
      };
    }
    const maximum = step.arbitraryDeaths ? 0 : Number(step.maxTargets || 0);
    if (maximum && deathIds.length > maximum) {
      return {
        ok: false,
        errorCode: "error.51",
        error: "Смертей больше, чем позволяет способность.",
      };
    }
    // Sects & Violets has no role that stops a Demon's kill except a dead or
    // protected target and an impaired Demon, so a working Demon cannot record
    // an empty night for a living, unprotected target. A Demon the Pit-Hag
    // created this night is the exception: "deaths tonight are arbitrary"
    // (Pit-Hag r3326), so its step may record none.
    if (needsRedirect && chosenId && !redirectId) {
      return {
        ok: false,
        needsRedirect: true,
        errorCode: "error.43",
        error: "Выберите, умирает Мэр или другой игрок вместо него.",
        options: mayorRedirectChoices(state, chosenId),
      };
    }
    if (
      !needsRedirect &&
      !deathIds.length &&
      step.actorId &&
      !isImpaired(state, step.actorId, at)
    ) {
      const target = chosenTargets[0] ? playerById(state, chosenTargets[0]) : null;
      if (
        !step.arbitraryDeaths &&
        target &&
        target.alive &&
        !protectionFor(state, target.id, at) &&
        !bmrCannotDie(state, target.id, at, { cause: "ability", demonAttack: true }, ports)
      ) {
        return {
          ok: false,
          errorCode: "error.51",
          error: "Демон убивает выбранную цель.",
        };
      }
    }
  }
  // Only the outcome is redirected. The Goon and the Lunatic comparison
  // still read the player the Demon actually chose.
  if (needsRedirect && redirectId && chosenId) {
    deathIds = [redirectId === "none" ? chosenId : redirectId];
  }
  // "Minions you kill ... poison 1 Townsfolk neighbor" (Vigormortis r3015).
  // The legal neighbours are the nearest Townsfolk on each side; the host may
  // name either one, otherwise the clockwise nearest is the default.
  let poisonId: string | null = null;
  let poisonedMinionId: string | null = null;
  if (step.roleId === "vigormortis") {
    const target = deathIds[0] ? playerById(state, deathIds[0]) : null;
    if (redirectId && options.poisonId != null && roleTeam(target?.roleId || "") !== "minion") {
      return { ok: false, errorCode: "error.56", error: "Выберите Горожанина-соседа." };
    }
    if (target && roleTeam(target.roleId || "") === "minion") {
      const legal = redirectId
        ? redirectedVigormortisPoisonChoices(state, target.id, ports)
        : vigormortisPoisonChoices(state, target.id);
      if (redirectId && legal.length > 1 && options.poisonId == null) {
        return { ok: false, errorCode: "error.56", error: "Выберите Горожанина-соседа." };
      }
      if (options.poisonId != null) {
        if (!legal.includes(String(options.poisonId))) {
          return { ok: false, errorCode: "error.56", error: "Выберите Горожанина-соседа." };
        }
        poisonId = String(options.poisonId);
      } else {
        poisonId = legal[0] || null;
      }
      poisonedMinionId = target.id;
    }
  }
  if (needsRedirect && redirectId && chosenId) {
    step.redirectId = redirectId;
    recordHostChoice(state, "mayor-redirect", seatName(state, deathIds[0]!), step.actorId, ports);
  }
  const deaths = [];
  let jumped = false;
  if (step.roleId === "fanggu") {
    const oldDemon = step.actorId ? playerById(state, step.actorId) : null;
    const target = deathIds[0] ? playerById(state, deathIds[0]) : null;
    if (
      oldDemon &&
      target &&
      target.alive &&
      roleTeam(target.roleId || "") === "outsider" &&
      !isImpaired(state, oldDemon.id, at) &&
      !fangguJumpUsed(state) &&
      !protectionFor(state, target.id, at) &&
      !bmrCannotDie(state, target.id, at, { cause: "ability" }, ports)
    ) {
      jumped = true;
      state.fangguJumped = true;
      oldDemon.used = oldDemon.used || {};
      oldDemon.used.fanggu = true;
      target.changedFrom = target.roleId;
      target.roleId = "fanggu";
      target.shownRoleId = "fanggu";
      target.team = "evil";
      target.used = target.used || {};
      if (queuesChangeReveals(ports.rulesetVersion)) {
        insertRevealStep(
          state,
          "youare",
          target,
          (step.order || 0) + 0.05,
          [],
          ports.rulesetVersion,
        );
      }
      addLog(
        state,
        {
          secret: true,
          kind: "ability",
          title: "Фань Гу переселяется",
          detail: target.name + " становится злым Фань Гу; прежний Демон умирает.",
        },
        ports,
      );
      if (oldDemon.alive) {
        const death = kill(
          state,
          oldDemon.id,
          "ability",
          at,
          { demon: false, ability: "fanggu" },
          ports,
        );
        if (death) deaths.push(death);
      }
      // The jump replaces the Fang Gu holder directly instead of going through
      // `replaceCharacter`, so the Philosopher's drunk must be re-pointed here:
      // its chosen character (the Outsider that just became the Fang Gu) left
      // play, and only a current holder may stay drunk (Philosopher r2421).
      reconcilePhilosopherDrunk(state);
    }
  }
  if (!jumped) {
    for (const id of deathIds) {
      // Monk r3124: a protected player is safe from the Demon tonight. The
      // BMR-Fool/Tea Lady/Sailor protections are in `kill`; the Monk's generic
      // protection is not a BMR role, so the S&V death writer checks it here.
      if (demon && protectionFor(state, id, at)) {
        addLog(
          state,
          {
            secret: true,
            kind: "death",
            title: "Смерть предотвращена",
            detail: "Защита сработала.",
            playerId: id,
            consequence: "prevented",
          },
          ports,
        );
        continue;
      }
      const death = kill(
        state,
        id,
        "ability",
        at,
        {
          demon,
          ability: step.roleId || "",
          ...(step.actorId && recordsAttackSource(ports.rulesetVersion)
            ? { attackerId: step.actorId }
            : {}),
          ...(step.roleId === "vigormortis" && enforcesSvCommandContracts(ports.rulesetVersion)
            ? { killerBinding: true }
            : {}),
        },
        ports,
      );
      if (death) deaths.push(death);
    }
  }
  const poisonedDeath = deaths.find(
    (death) => death.playerId === poisonedMinionId && roleTeam(death.roleId || "") === "minion",
  );
  if (poisonId && poisonedMinionId && poisonedDeath) {
    state.effects.push({
      id: "eff-vigormortis-" + poisonedMinionId + "-" + poisonId,
      kind: "poison",
      vigormortis: true,
      // The source is the dead Minion; the poison persists while the
      // Vigormortis lives, so the generic dead-source rule must not drop it.
      permanent: true,
      sourceId: poisonedMinionId,
      targetId: poisonId,
      start: at,
      expires: null,
      active: true,
    });
  }
  reconcileNoDashiiPoison(state);
  reconcileVigormortisPoison(state);
  appendSvConditionalSteps(state, ports);
  checkWin(state, {}, ports);
  return { ok: true, deaths };
}

// Adds Sects and Violets steps that only exist after a death: the Sweetheart's
// drunk choice, the Barber's swap and the Sage's information.
export function appendSvConditionalSteps(
  state: GameState,
  ports: CommandExecutionContext = systemPorts,
) {
  const night = nightAt(state).number;
  const queue = state.night.queue;
  const sequence = nightSequence(night, "snv");
  const add = (roleId: RoleId, spec: NightStepSpec, actorOverride: Player | null = null) => {
    // Barber r1757 leaves the swap choice to the Demon. A dead Demon has no
    // ability (Glossary r3168), so a continuing game without a living Demon
    // (the Evil Twin block) has no chooser and no step.
    if (
      roleId === "barber" &&
      !livingPlayers(state).some((player) => roleTeam(player.roleId || "") === "demon")
    ) {
      return;
    }
    const candidate =
      actorOverride || orderedPlayers(state).find((player) => player.roleId === roleId) || null;
    const actor = spec.actor ? spec.actor(state, night, candidate) : candidate;
    if (!actor || ownsDaySweetheartChoice(roleId, actor, ports)) return;
    // The queue orders by the compressed sequence index, not the printed
    // 0-99 sheet number. A role without a slot wakes after the last step.
    const slot = sequence.indexOf(roleId);
    const step = makeStep(state, slot < 0 ? sequence.length : slot, roleId, actor, { ...spec });
    if (queue.some((candidate) => candidate.key === step.key)) return;
    insertStepInto(queue, step);
  };
  const sweetheart = deathStepOf(roleModule("sweetheart"));
  if (sweetheart) add("sweetheart", sweetheart);
  const barber = deathStepOf(roleModule("barber"));
  if (barber) add("barber", barber);
  const sage = deathStepOf(roleModule("sage"));
  if (sage) {
    // The real Sage and a Drunk shown the Sage both wake for the ability; the
    // Drunk's pair is information only and records no registration.
    for (const holder of orderedPlayers(state)) {
      if (
        holder.roleId === "sage" ||
        (holder.roleId === "drunk" && holder.shownRoleId === "sage")
      ) {
        add("sage", sage, holder);
      }
    }
  }
  const klutz = deathStepOf(roleModule("klutz"));
  if (klutz) add("klutz", klutz);
  // A Philosopher who borrowed a death-triggered ability wakes for it after
  // their own death, because their character is still the Philosopher. The
  // borrowed character has no wake slot of its own, so the step is built here.
  for (const player of orderedPlayers(state)) {
    if (player.roleId !== "philosopher") continue;
    const ability = player.used ? player.used.philosopherAbility : null;
    if (typeof ability !== "string") continue;
    const spec = deathStepOf(roleModule(ability));
    if (!spec) continue;
    add(ability as RoleId, spec, player);
  }
}

export { DEMON_ROLES };
