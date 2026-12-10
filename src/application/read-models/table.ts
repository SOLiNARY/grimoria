// Screen projections for the storyteller console. The screens render these
// derived values; they never call the engine to compute a rule themselves.
import {
  activeEffects,
  attackNeedsRedirect,
  bmrDrunkEffect,
  bmrKillableTargets,
  butlerMaster,
  bmrCannotDie,
  canSkipStep,
  characterChoices,
  currentAt,
  currentStep,
  demonChangePending,
  DEMON_ROLES,
  executionThreshold,
  evilTwinHolder,
  infoForStep,
  isImpaired,
  jugglerCanGuess,
  jugglerRecordFor,
  madnessEffects,
  madnessReviewsDue,
  pendingDaySweetheart,
  protectionFor,
  professorTargetLegal,
  registrationError,
  savantTruthChoices,
  savantVisitedToday,
  secretsErrors,
  setupErrors,
  soldierSafe,
  stepProgress,
  survivesExecutionAllowed,
  vigormortisPoisonChoices,
  redirectedVigormortisPoisonChoices,
  svMayorRedirectNeeded,
  pendingMoonchild,
} from "../../core/engine/index.ts";
import {
  hasAbility,
  livingPlayers,
  orderedPlayers,
  playerById,
  registersAlive,
} from "../../core/model/state.ts";
import { isManualScript, roleTeam } from "../../core/model/rules.ts";
import type {
  Effect,
  GameState,
  Juggler,
  NightStep,
  Player,
  RoleId,
  SavantTruth,
} from "../../core/model/types.ts";
import type { InfoResult } from "../../core/engine/index.ts";
import { vortoxFalsifies } from "../../core/engine/sv.ts";

export interface SetupProblem {
  code: string;
  message: string;
}

/** How many night steps are done and how many the queue holds. */
export function progressProjection(state: GameState): { done: number; total: number } {
  return stepProgress(state);
}

/** The phase-level facts the night, day and deal cards render. */
/** Living players a nomination may start from; a registered-dead Zombuul cannot nominate. */
export function nominatorChoices(state: GameState): Player[] {
  return livingPlayers(state).filter(registersAlive);
}

/**
 * The Professor's seat rule (r3298): a seat is disabled while its player
 * registers alive. A living Zombuul that registered its first death is a legal
 * choice the engine spends without resurrecting anyone.
 */
export function professorSeatDisabled(player: Player): boolean {
  return !professorTargetLegal(player);
}

export type RegistrationChoice = { player: Player; value: "good" | "evil" | "demon" };

export { klutzEntryContext as klutzEntryProjection } from "../../core/engine/index.ts";

/** Options the table supports and the engine will accept at this moment. */
export function registrationChoicesProjection(
  state: GameState,
  step: NightStep,
): RegistrationChoice[] {
  const alignment =
    step.roleId === "chef" || step.roleId === "empath" || step.roleId === "seamstress";
  const demon = step.roleId === "fortuneteller";
  if (!alignment && !demon) return [];
  return orderedPlayers(state).flatMap((player) => {
    const value =
      player.roleId === "recluse"
        ? demon
          ? "demon"
          : "evil"
        : alignment && player.roleId === "spy"
          ? "good"
          : null;
    return value && !registrationError(state, { [player.id]: value }) ? [{ player, value }] : [];
  });
}

// Only an actual Mathematician wake reads the abnormal ledger
// (Mathematician r3153). A script declaring the Mathematician, the Pit-Hag,
// the Philosopher or the Professor does not consume anything by itself; a
// queued Mathematician step covers a holder created mid-night before that
// step resolves. An inert mark is busywork, so no consumer means no panel.
export function abnormalLedgerConsumer(state: GameState): boolean {
  const queued = state.night.queue.some(
    (step) => !step.done && !step.skipped && step.roleId === "mathematician",
  );
  if (queued) return true;
  return orderedPlayers(state).some(
    (player) => player.alive && hasAbility(player, "mathematician"),
  );
}

export interface TableProjection {
  step: NightStep | null;
  skippable: boolean;
  progress: { done: number; total: number };
  pendingDemonChange: NightStep | null;
  living: number;
  threshold: number;
  twinHolderId: string | null;
}

export function tableProjection(state: GameState): TableProjection {
  const living = livingPlayers(state).length;
  const step = currentStep(state);
  return {
    step,
    skippable: step ? canSkipStep(state, step) : false,
    progress: progressProjection(state),
    pendingDemonChange: demonChangePending(state),
    living,
    threshold: executionThreshold(living),
    twinHolderId: evilTwinHolder(state)?.id ?? null,
  };
}

export interface ArtistProjection {
  playerId: string;
  used: boolean;
  /** A living, unimpaired Vortox in play forces a false answer (Vortox r3316). */
  falseAnswer: boolean;
}

/** The living Artist, a Drunk shown the Artist, or a Philosopher who borrowed it. */
/**
 * Whether the engine would accept the Pacifist's survival for this execution
 * target now: a good target and a living, unimpaired Pacifist in play. The
 * console derives the control from this projection, never from a role list.
 */
export function survivalProjection(state: GameState, targetId: string | null | undefined): boolean {
  return Boolean(targetId) && survivesExecutionAllowed(state, String(targetId));
}

export function artistProjection(state: GameState): ArtistProjection | null {
  const player = orderedPlayers(state).find(
    (candidate) => candidate.alive && hasAbility(candidate, "artist"),
  );
  if (!player) return null;
  return {
    playerId: player.id,
    used: Boolean(player.used.artist),
    falseAnswer: vortoxFalsifies(state, "artist"),
  };
}

export interface JugglerProjection {
  holder: Player;
  guesses: Juggler["guesses"] | null;
}

/** Public guesses as recorded by the Storyteller on each holder's first day. */
export function jugglerProjections(state: GameState): JugglerProjection[] {
  if (isManualScript(state.script) || state.day.execution || state.day.ended) return [];
  return orderedPlayers(state)
    .filter((holder) => !holder.used.juggler && jugglerCanGuess(state, holder.id))
    .map((holder) => ({ holder, guesses: jugglerRecordFor(state, holder.id)?.guesses ?? null }));
}

export interface SavantProjection {
  playerId: string;
  visitedToday: boolean;
  choices: SavantTruth[];
}

/** Each living holder has a private visit and their own legal truth patterns. */
export function savantProjections(state: GameState): SavantProjection[] {
  return orderedPlayers(state)
    .filter((player) => player.alive && hasAbility(player, "savant"))
    .map((player) => ({
      playerId: player.id,
      visitedToday: savantVisitedToday(state, player.id),
      choices: savantTruthChoices(state, player.id),
    }));
}

export function savantProjection(state: GameState): SavantProjection | null {
  return savantProjections(state)[0] ?? null;
}

export interface MadnessReviewProjection {
  effect: Effect;
  playerId: string;
  pending: boolean;
}

/** Active host-only madness and whether it still needs today's review. */
export function madnessReviewProjection(state: GameState): MadnessReviewProjection[] {
  const due = new Set(madnessReviewsDue(state).map((effect) => effect.id));
  const seatOrder = new Map(orderedPlayers(state).map((player, index) => [player.id, index]));
  return (
    madnessEffects(state)
      // A token told on this night is for tomorrow: it must not offer the
      // Storyteller a night execution before the player had that day.
      .filter(
        (effect) =>
          !(
            state.phase === "night" &&
            effect.madness === "cerenovus" &&
            effect.start &&
            effect.start.phase === "night" &&
            effect.start.number === state.night.number
          ),
      )
      .map((effect) => ({
        effect,
        playerId: String(effect.targetId || ""),
        pending: due.has(effect.id),
      }))
      .sort(
        (left, right) =>
          (seatOrder.get(left.playerId) ?? Infinity) - (seatOrder.get(right.playerId) ?? Infinity),
      )
  );
}

export interface StepProjectionInput {
  targetIds?: string[];
  registrations?: Record<string, string>;
}

/** Everything the step card derives for one draft, computed once. */
export interface StepProjection {
  info: InfoResult;
  effects: Effect[];
  needsRedirect: boolean;
  actorImpaired: boolean;
  /** The deaths the outcome control starts with. */
  defaultDeaths: string[];
  /** The seats a Sects & Violets Demon may mark; null keeps the other controls. */
  deathChoices: string[] | null;
  /** The legal death count for a Sects & Violets Demon outcome. */
  minDeaths: number;
  maxDeaths: number;
}

export function stepProjection(
  state: GameState,
  step: NightStep,
  input: StepProjectionInput = {},
): StepProjection {
  const targetIds = input.targetIds || [];
  const ids = [step.actorId || "", ...targetIds];
  const options = input.registrations
    ? { targetIds, registrations: input.registrations }
    : { targetIds };
  const actorImpaired = step.actorId ? isImpaired(state, step.actorId) : false;
  // A Sects & Violets Demon kills the player it chose (Fang Gu r2974). Only
  // the chosen targets are legal, a living unprotected target must die, and an
  // impaired or dead-target night may record no death.
  const svDemon = Boolean(step.sv && DEMON_ROLES.has(step.roleId || ""));
  const chosen = svDemon ? [...new Set(targetIds.map(String))] : [];
  const target = chosen[0] ? playerById(state, chosen[0]) : null;
  const at = currentAt(state);
  const defaultDeaths = step.bmr
    ? bmrKillableTargets(state, step, at, targetIds)
    : target && target.alive && !actorImpaired
      ? [target.id]
      : [];
  const needsRedirect = mayorRedirectNeeded(state, step, targetIds[0] || "");
  const resolvingSvMayor = svDemon && needsRedirect;
  const mandatory =
    svDemon &&
    defaultDeaths.length === 1 &&
    Boolean(step.actorId) &&
    !protectionFor(state, target!.id, at) &&
    !bmrCannotDie(state, target!.id, at, { cause: "ability", demonAttack: true });
  return {
    info: infoForStep(state, step, options),
    effects: activeEffects(state, null).filter(
      (effect) =>
        (effect.sourceId != null && ids.includes(String(effect.sourceId))) ||
        (effect.targetId != null && ids.includes(String(effect.targetId))),
    ),
    needsRedirect,
    actorImpaired,
    defaultDeaths,
    deathChoices: resolvingSvMayor
      ? []
      : svDemon
        ? chosen.filter((id) => playerById(state, id)?.alive && !actorImpaired)
        : null,
    minDeaths: mandatory && !resolvingSvMayor ? 1 : 0,
    maxDeaths: svDemon
      ? Number(step.maxTargets || 0) || Math.max(1, chosen.length)
      : Number.MAX_SAFE_INTEGER,
  };
}

/** The host must redirect only a demon attack that would kill a Mayor. */
export function mayorRedirectNeeded(state: GameState, step: NightStep, targetId: string): boolean {
  if (step.sv) return svMayorRedirectNeeded(state, step, targetId);
  if (step.roleId !== "imp") return false;
  return attackNeedsRedirect(state, { attackerId: step.actorId || "", targetId });
}

/** One active madness on a seat: the character claimed, or the Mutant's outsider claim. */
export interface SeatMadness {
  roleId: RoleId | null;
  outsider: boolean;
}

/** The effect, poison, protection and butler facts of one seat. */
export interface SeatProjection {
  impaired: boolean;
  drunk: boolean;
  poisoned: boolean;
  protected: boolean;
  safeFromAttack: boolean;
  butlerMasterId: string | null;
  registeredDead: boolean;
  scheduledDeath: boolean;
  drunkSourceRoleId: RoleId | null;
  poisonSourceRoleId: RoleId | null;
  protectionSourceRoleId: RoleId | null;
  /** Every active madness on the seat: a Cerenovus retarget can stack tokens. */
  madness: SeatMadness[];
}

function sourceRoleOf(state: GameState, sourceId: string | null | undefined): RoleId | null {
  if (!sourceId) return null;
  const player = playerById(state, String(sourceId));
  return player && player.roleId ? player.roleId : null;
}

export function seatProjection(state: GameState, playerId: string): SeatProjection {
  const protection = protectionFor(state, playerId);
  const drunkEffect = bmrDrunkEffect(state, playerId);
  const effects = activeEffects(state, null).filter(
    (effect) => effect.targetId != null && String(effect.targetId) === playerId,
  );
  const poisonEffect = effects.find((effect) => effect.kind === "poison");
  const madnessOfSeat = madnessEffects(state).filter(
    (effect) => effect.targetId != null && String(effect.targetId) === playerId,
  );
  const player = playerById(state, playerId);
  return {
    impaired: isImpaired(state, playerId),
    drunk: Boolean(drunkEffect) || Boolean(player && player.roleId === "drunk"),
    poisoned: Boolean(poisonEffect),
    protected: Boolean(protection),
    safeFromAttack: Boolean(protection) || soldierSafe(state, playerId),
    butlerMasterId: butlerMaster(state, playerId),
    registeredDead: Boolean(player && player.registeredDead),
    scheduledDeath: effects.some((effect) => effect.kind === "pukka-death"),
    drunkSourceRoleId: sourceRoleOf(state, drunkEffect && drunkEffect.sourceId),
    poisonSourceRoleId: sourceRoleOf(state, poisonEffect && poisonEffect.sourceId),
    protectionSourceRoleId: sourceRoleOf(state, protection && protection.sourceId),
    madness: madnessOfSeat.map((effect) => ({
      roleId: typeof effect.roleId === "string" ? (effect.roleId as RoleId) : null,
      outsider: effect.madness === "mutant",
    })),
  };
}

/** The legal Vigormortis poison neighbours for the first chosen death. */
export function poisonChoicesProjection(
  state: GameState,
  deathIds: string[],
  redirectId?: string | null,
): string[] {
  if (redirectId && redirectId !== "none")
    return redirectedVigormortisPoisonChoices(state, redirectId);
  return vigormortisPoisonChoices(state, deathIds[0]);
}

/**
 * The dead players the engine accepts for the resurrect select. The Professor
 * may only raise the target the step chose; the Shabaloth only a player it
 * chose last night. A role without that restriction offers every dead player.
 */
export function resurrectChoices(state: GameState, step: NightStep, targetIds: string[]): string[] {
  const dead = orderedPlayers(state)
    .filter((player) => !player.alive)
    .map((player) => player.id);
  if (step.roleId === "professor") {
    return dead.filter((id) => targetIds.includes(id));
  }
  if (step.roleId === "shabaloth") {
    const used = (step.actorId ? playerById(state, step.actorId) : null)?.used;
    if (!used || Number(used.shabalothTargetsNight) !== state.night.number - 1) return [];
    const previous = Array.isArray(used.shabalothTargets) ? used.shabalothTargets.map(String) : [];
    return dead.filter((id) => previous.includes(id));
  }
  return dead;
}

/** The role options the host may hand out as false information. */
export function shownRoleChoices(state: GameState, playerId: string): RoleId[] {
  return characterChoices(state, playerId, true);
}

export type { InfoResult } from "../../core/engine/index.ts";
export { targetBounds } from "../../core/engine/index.ts";
export type { TargetBounds } from "../../core/engine/index.ts";

export function setupProjection(state: GameState): { errors: SetupProblem[] } {
  return { errors: setupErrors(state) };
}

export function secretsProjection(state: GameState): { errors: SetupProblem[] } {
  return { errors: secretsErrors(state) };
}

/** Private Storyteller choice triggered by a working daytime death. */
export function daySweetheartProjection(state: GameState) {
  const pending = pendingDaySweetheart(state);
  return pending
    ? { key: pending.key, actor: pending.actor, choices: orderedPlayers(state) }
    : null;
}

export function moonchildProjection(state: GameState): Player | null {
  return pendingMoonchild(state);
}

/**
 * The host-only invitation owed to the acting Demon while the Barber's swap is
 * pending. The step exists only after the Barber's own sober death, so a drunk
 * Barber, or one who became the Barber after dying, has no prompt. The pair
 * may hold the acting Demon and any other player, never a second Demon
 * (Barber r3341).
 */
export interface BarberPromptProjection {
  stepKey: string;
  /** The living Demon the host hands the invitation to, in seat order. */
  demonId: string;
  /** The players a legal pair may name. */
  seats: Player[];
}

export function barberPromptProjection(state: GameState): BarberPromptProjection | null {
  if (state.phase !== "night" || state.winner) return null;
  const step = currentStep(state);
  if (!step || step.roleId !== "barber" || step.done || step.skipped) return null;
  const demons = livingPlayers(state).filter((player) => roleTeam(player.roleId || "") === "demon");
  const demon = demons[0];
  if (!demon) return null;
  return {
    stepKey: step.key,
    demonId: demon.id,
    seats: orderedPlayers(state).filter(
      (player) => player.id === demon.id || roleTeam(player.roleId || "") !== "demon",
    ),
  };
}
