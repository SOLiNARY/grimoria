import type { DeadAt, GameState, NightStep, Player, RoleId } from "../model/types.ts";
import {
  caseForStep,
  describeGiven,
  describeRegistrations,
  givenIsLegal,
  recordHostChoice,
  registrationError,
} from "./host-choice.ts";

type NightOptions = {
  given?: Record<string, unknown>;
  redirectId?: string | null;
  registrations?: Record<string, string>;
  targetIds?: string[];
  resurrectId?: string | null;
  roleId?: RoleId | null;
  drunkId?: string | null;
  deathIds?: string[];
};

const givenRejected = (info: unknown) => ({
  ok: false as const,
  needsChoice: true,
  info,
  errorCode: "error.66",
  error: "Выберите один из предложенных вариантов.",
});

type PendingChoice = { caseId: Parameters<typeof recordHostChoice>[1]; detail: string };

// The host answer must be one of the offered options. Validation happens before
// any mutation; the journal line is written only after the step succeeds.
function validateGiven(
  state: GameState,
  step: NightStep,
  info: { kind?: string; needsChoice?: boolean; options?: unknown[]; impaired?: boolean },
  options: NightOptions,
  version?: string,
): { rejection: Record<string, unknown> } | { pending: PendingChoice | null } {
  const hasOptions = Array.isArray(info.options) && info.options.length > 0;
  const pairKind = info.kind === "role-pair" || info.kind === "player-pair";
  // A checked pair without a legal option must not fall through to the
  // free-text path: an empty list can never admit an answer.
  if (pairKind && info.needsChoice && !hasOptions) {
    return { rejection: givenRejected(info) };
  }
  if (info.needsChoice && !options.given) {
    return { rejection: { ok: false as const, needsChoice: true, info } };
  }
  if (
    options.given &&
    (hasOptions || info.kind === "one-of-two") &&
    !givenIsLegal(info, options.given, state, version)
  ) {
    return { rejection: givenRejected(info) };
  }
  step.given = options.given || info;
  if (hasOptions && options.given) {
    return {
      pending: {
        caseId: caseForStep(step, info, version),
        detail: describeGiven(options.given, state),
      },
    };
  }
  return { pending: null };
}

function recordPending(
  state: GameState,
  pending: PendingChoice | null,
  step: NightStep,
  ports: CommandExecutionContext,
): void {
  if (pending) recordHostChoice(state, pending.caseId, pending.detail, step.actorId || null, ports);
}

// Trouble Brewing domain: night. No DOM or persistence.
import {
  isBmrScript,
  isManualScript,
  isMixedEdition,
  isSnvScript,
  nightSequence,
  roleLabel,
  roleTeam,
} from "../model/rules.ts";
import { nightOrderRank, officialNightOrder } from "../model/night-order.ts";
import { scriptRunsAutomatically } from "../model/script-definition.ts";
import {
  effectiveRoleId,
  livingPlayers,
  nowIso,
  orderedPlayers,
  playerById,
  realTeamOf,
  registersAlive,
  seatName,
} from "../model/state.ts";

import { nightAt, addLog, insertStepInto, setStepNote, stepKey } from "./context.ts";
import { isChangeReveal, isRevealStep } from "../model/reveal.ts";
import { lifecycleGuard } from "./lifecycle.ts";
import {
  queuesChangeReveals,
  recordsStepChoice,
  rejectsMandatorySkip,
  requiresSweetheartDeathChoice,
  resolvesDaySweetheart,
  requiresWorkingLedgerClear,
  enforcesSvCommandContracts,
  resolvesSvMayorRedirect,
  requiresGamblerGuess,
} from "./command-versions.ts";
import type { CommandExecutionContext } from "../model/ports.ts";
import { systemPorts } from "../model/ports.ts";
import { applyRoleAbility } from "./ability.ts";
import type { AttackResult } from "./ability.ts";
import { bmrCannotDie, isImpaired, mayorRedirects, protectionFor, soldierSafe } from "./effects.ts";

import { infoForStep } from "./information.ts";
import { characterChoices } from "./information-facts.ts";
import { demonKillerId } from "../roles/sv-common.ts";
import { checkWin, evilTwinPartnerMissing } from "./death.ts";
import { secretsErrors, setupErrors } from "./setup.ts";
import {
  appendBmrConditionalSteps,
  applyBmrGoonTrigger,
  buildBmrNightQueue,
  completeBmrStep,
  professorTargetLegal,
} from "./bmr.ts";
import {
  appendSvConditionalSteps,
  buildSvNightQueue,
  completeSvStep,
  failedAtDeath,
  reconcileVigormortisPoison,
  recordJinxAbnormalities,
  resolveDaySweetheart,
  sageTruePairKeys,
  vortoxFalsifies,
} from "./sv.ts";
import { minionRetainsAbility } from "./retention.ts";
import { informationOf, nightResolverFor, nightStepFor } from "../roles/night-step.ts";
import { roleModule } from "../roles/registry.ts";

export { stepKey };

// Steps kept when their owner dies: the dead actor may still complete them.
const DEATH_TRIGGERED: Record<string, true> = {
  ravenkeeper: true,
  grandmother: true,
  moonchild: true,
  barber: true,
  sweetheart: true,
  sage: true,
  klutz: true,
};

/** The target count a step takes; mirrors the bounds the completion check enforces. */
export interface TargetBounds {
  min: number;
  max: number;
}

export function targetBounds(step: NightStep): TargetBounds {
  const min =
    step.bmr || step.sv
      ? step.minTargets || 0
      : step.targetMode === "none"
        ? 0
        : step.targetMode === "two"
          ? 2
          : 1;
  return { min, max: step.bmr || step.sv ? step.maxTargets || 0 : min };
}

export function makeRoleStep(
  state: GameState,
  sequenceIndex: number,
  roleId: RoleId,
  actor: Player | null,
  extra: Record<string, unknown> = {},
): NightStep {
  const declared = nightStepFor(roleModule(roleId), nightAt(state).number);
  return {
    key: stepKey(state, sequenceIndex, roleId, actor ? actor.id : null),
    kind: "role",
    roleId,
    actorId: actor ? actor.id : null,
    actorName: actor ? actor.name : "",
    actorAlive: actor ? actor.alive : false,
    order: sequenceIndex,
    targetMode: declared?.target ?? "none",
    // A role declares the shape of its answer with its step.
    infoKind: declared?.infoKind ?? "none",
    targetIds: [],
    redirectId: null,
    registrations: {},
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

export function makeSystemStep(
  state: GameState,
  sequenceIndex: number,
  system: string,
  extra: Record<string, unknown> = {},
): NightStep {
  return {
    key: stepKey(state, sequenceIndex, system, null),
    kind: "system",
    system,
    roleId: null,
    actorId: null,
    actorIds: [],
    order: sequenceIndex,
    targetMode: "none",
    infoKind:
      system === "demonchange"
        ? "note"
        : system === "minioninfo"
          ? "minion-info"
          : system === "demoninfo"
            ? "demon-info"
            : "none",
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

export function demonChangePending(state: GameState): NightStep | null {
  return (
    state.night.queue.find((step) => step.pending && step.pending.kind === "demon-inheritance") ||
    null
  );
}

export function buildNightQueue(
  state: GameState,
  ports: CommandExecutionContext = systemPorts,
): NightStep[] {
  // Manual-only games have no automatic night steps. The host resolves every
  // ability and records deaths and changes through corrections.
  if (isManualScript(state.script)) return [];
  // A certified mixed script composes every edition's declarations. The
  // script chooses data, not one edition's engine; an uncertified pool keeps
  // the explicit manual fallback and never reaches this builder.
  if (isMixedEdition(state.script.roles) && scriptRunsAutomatically(state.script)) {
    return buildMixedNightQueue(state, ports);
  }
  // Defense in depth: an uncertified mixed pool must never fall through to one
  // edition's builder. The setup path rejects it before play.
  if (isMixedEdition(state.script.roles)) return [];
  if (isBmrScript(state.script)) return buildBmrNightQueue(state, ports);
  if (isSnvScript(state.script)) return buildSvNightQueue(state, ports);
  return buildTbNightQueue(state);
}

/** The Trouble Brewing queue, also the shared role steps of a mixed script. */
function buildTbNightQueue(state: GameState): NightStep[] {
  const night = nightAt(state).number;
  const sequence = nightSequence(night);
  const steps: NightStep[] = [];
  const size = orderedPlayers(state).length;
  const living = livingPlayers(state);

  sequence.forEach((roleId, index) => {
    if (roleId === "minioninfo") {
      if (night !== 1 || size < 7) return;
      const minions = living.filter((p) => roleTeam(p.roleId || "") === "minion");
      const demon = living.find((p) => roleTeam(p.roleId || "") === "demon");
      if (!minions.length || !demon) return;
      steps.push(
        makeSystemStep(state, index, "minioninfo", {
          actorIds: minions.map((p) => p.id),
          demonId: demon.id,
        }),
      );
      return;
    }

    if (roleId === "demoninfo") {
      if (night !== 1 || size < 7) return;
      const demon = living.find((p) => roleTeam(p.roleId || "") === "demon");
      if (!demon) return;
      steps.push(
        makeSystemStep(state, index, "demoninfo", {
          actorIds: [demon.id],
          demonId: demon.id,
          bluffs: (state.bluffs || []).slice(),
        }),
      );
      return;
    }

    const spec = nightStepFor(roleModule(roleId), night);
    if (!spec) return;
    const actor = spec.actor
      ? spec.actor(state, night)
      : (living.find((p) => effectiveRoleId(p) === roleId) ?? null);
    if (!actor) return;
    steps.push(makeRoleStep(state, index, roleId, actor, spec.extra?.(state, night) ?? {}));
  });

  return steps;
}

/**
 * Composes the queues of every supported edition present in a certified mixed
 * script. Each builder keeps its own role declarations and step keys; only the
 * merged order comes from the official nightsheet. An exact single-edition
 * script still uses its own builder, so its keys and saved journals are
 * unchanged.
 */
export function buildMixedNightQueue(
  state: GameState,
  ports: CommandExecutionContext = systemPorts,
): NightStep[] {
  const night = nightAt(state).number;
  const steps = [
    ...buildTbNightQueue(state),
    ...buildBmrNightQueue(state, ports),
    ...buildSvNightQueue(state, ports),
  ].filter(
    // The introduction pair is rebuilt below at its official position. Every
    // other system step is a rule-driven reveal with its own pinned placement,
    // so dropping it would silently remove a card the rules require.
    (step) =>
      step.kind !== "system" || (step.system !== "minioninfo" && step.system !== "demoninfo"),
  );
  return normalizeMixedQueue([...buildMixedSystemSteps(state, night), ...steps], night);
}

/** The one system-introduction pair, at its official position. */
function buildMixedSystemSteps(state: GameState, night: number): NightStep[] {
  if (night !== 1 || orderedPlayers(state).length < 7) return [];
  const living = livingPlayers(state);
  const minions = living.filter((player) => roleTeam(player.roleId || "") === "minion");
  const demon = living.find((player) => roleTeam(player.roleId || "") === "demon");
  if (!minions.length || !demon) return [];
  const order = officialNightOrder(1);
  const lunatic = living.find((player) => player.roleId === "lunatic") ?? null;
  return [
    makeSystemStep(state, order.indexOf("minioninfo"), "minioninfo", {
      actorIds: minions.map((player) => player.id),
      demonId: demon.id,
    }),
    makeSystemStep(state, order.indexOf("demoninfo"), "demoninfo", {
      actorIds: [demon.id],
      demonId: demon.id,
      bluffs: (state.bluffs || []).slice(),
      lunaticId: lunatic ? lunatic.id : null,
    }),
  ];
}

/** The official position of a step; an unprinted step follows the printed ones. */
function mixedStepRank(step: NightStep, night: number): number {
  if (step.system === "minioninfo" || step.system === "demoninfo") {
    return officialNightOrder(1).indexOf(step.system);
  }
  if (step.system === "demonchange") {
    // The shared succession already placed this step next to the Demon's
    // printed slot; keep that rank instead of naming the Demon here.
    return Number(step.order) || 1000;
  }
  if (isRevealStep(step)) {
    // The reveal placed itself right after the step that caused it; keep that
    // rank instead of naming the character here.
    return Number(step.order) || 1000;
  }
  const rank = step.roleId ? nightOrderRank(step.roleId, night) : -1;
  if (rank >= 0) return rank;
  const edition = step.bmr ? 1 : step.sv ? 2 : 0;
  // The key keeps the compressed edition index even after `order` is rewritten
  // to the mixed rank, so repeated normalizations do not drift.
  const local = Number(step.key.split("-")[1]) || 0;
  return 1000 + edition * 100 + local / 100;
}

/**
 * Sorts a mixed queue by the official nightsheet and records that rank on each
 * step. Step keys are untouched, so a later command still addresses the same
 * step; every conditional insert is followed by this call.
 */
export function normalizeMixedQueue(queue: NightStep[], night: number): NightStep[] {
  const ranks = new Map(queue.map((step) => [step, mixedStepRank(step, night)] as const));
  queue.sort(
    (left, right) =>
      (ranks.get(left) ?? 0) - (ranks.get(right) ?? 0) ||
      (Number(left.order) || 0) - (Number(right.order) || 0) ||
      left.key.localeCompare(right.key),
  );
  for (const step of queue) {
    const rank = ranks.get(step);
    if (rank != null) step.order = rank;
  }
  return queue;
}

export function insertStepByOrder(state: GameState, step: NightStep) {
  insertStepInto(state.night.queue, step);
}

export function pruneDeadSteps(state: GameState, ports: CommandExecutionContext) {
  const pruned = new Set<string>();
  for (const step of state.night.queue) {
    if (step.done || step.skipped) continue;
    if (!step.actorId) continue;
    // Barber r3341 and Pit-Hag r3326 wake the changed player without an alive
    // restriction, so death must not prune that legal handoff. A reveal is an
    // information handoff, so every reveal kind survives the death sweep.
    if (isRevealStep(step)) continue;
    if (DEATH_TRIGGERED[step.roleId || ""]) continue;
    const actor = playerById(state, step.actorId);
    if (!actor || actor.alive) continue;
    if (minionRetainsAbility(state, actor.id)) continue;
    step.done = true;
    step.skipped = true;
    pruned.add(step.key);
    if (step.roleId === "mathematician" && !requiresWorkingLedgerClear(ports.rulesetVersion))
      state.abnormal = [];
    setStepNote(step, "note.actorDied", null, "Игрок погиб до своего шага.");
    addLog(
      state,
      {
        secret: true,
        kind: "night",
        title: "Шаг пропущен: " + (step.roleId ? roleLabel(step.roleId) : "система"),
        detail: (actor ? actor.name : "Игрок") + " погиб до пробуждения.",
      },
      ports,
    );
  }
  if (!pruned.size) return;
  // A Lunatic card names the wake it belongs to (Lunatic r3112), so a wake
  // removed by death cannot leave a card addressed to a seat that never wakes.
  for (let index = state.night.queue.length - 1; index >= 0; index -= 1) {
    const card = state.night.queue[index]!;
    if (card.demonKey && pruned.has(card.demonKey) && !card.done && !card.skipped) {
      state.night.queue.splice(index, 1);
    }
  }
}

export function appendConditionalSteps(
  state: GameState,
  ports: CommandExecutionContext = systemPorts,
  demonChangeCause: "day" | "night" = "night",
) {
  // A mixed script runs every conditional contributor, then one official
  // order. The contributors stay role-driven; running them for a pool that
  // does not contain their roles adds nothing.
  if (isMixedEdition(state.script.roles) && scriptRunsAutomatically(state.script)) {
    appendBmrConditionalSteps(state, ports);
    appendSvConditionalSteps(state, ports);
    reconcileVigormortisPoison(state);
    appendTbConditionalSteps(state, ports, demonChangeCause);
    normalizeMixedQueue(state.night.queue, nightAt(state).number);
    return;
  }
  if (isBmrScript(state.script)) {
    appendBmrConditionalSteps(state, ports);
    pruneDeadSteps(state, ports);
    return;
  }
  if (isSnvScript(state.script)) {
    appendSvConditionalSteps(state, ports);
    reconcileVigormortisPoison(state);
    pruneDeadSteps(state, ports);
    return;
  }
  appendTbConditionalSteps(state, ports, demonChangeCause);
}

function appendTbConditionalSteps(
  state: GameState,
  ports: CommandExecutionContext,
  demonChangeCause: "day" | "night",
) {
  const night = nightAt(state).number;
  const queue = state.night.queue;

  const ravenkeeper = orderedPlayers(state).find(
    (p) =>
      effectiveRoleId(p) === "ravenkeeper" &&
      !p.alive &&
      p.deadAt &&
      p.deadAt.phase === "night" &&
      p.deadAt.number === night,
  );
  if (
    ravenkeeper &&
    !queue.some((step) => step.roleId === "ravenkeeper" && step.actorId === ravenkeeper.id)
  ) {
    const sequence = nightSequence(night);
    const order = sequence.indexOf("ravenkeeper");
    const step = makeRoleStep(state, order, "ravenkeeper", ravenkeeper, {
      actorAlive: false,
      deadTonight: true,
    });
    insertStepByOrder(state, step);
  }

  if (state.night.demonChanged && !queue.some((step) => step.system === "demonchange")) {
    const impIndex = queue.findIndex((step) => step.roleId === "imp");
    const impOrder = impIndex === -1 ? 100 : queue[impIndex]!.order || 0;
    // Scarlet Woman r3267: a daytime succession is woken on the following
    // night, before the Imp step the new Demon will act in (the official order
    // puts Scarlet Woman before Imp). A change at night has already spent the
    // Demon's action, so it is woken after the Imp step and does not act again.
    const dayWake = demonChangeCause === "day";
    const order = dayWake ? impOrder - 0.5 : impOrder + 0.5;
    const demon = queuesChangeReveals(ports.rulesetVersion)
      ? orderedPlayers(state).find(
          (player) => player.alive && roleTeam(player.roleId || "") === "demon",
        )
      : null;
    const demonName = demon && demon.roleId ? roleLabel(demon.roleId) : null;
    insertStepByOrder(
      state,
      makeSystemStep(state, order, "demonchange", {
        note: demonName
          ? dayWake
            ? "Демон сменился. Разбудите нового Демона, покажите жетон «Ты — Демон», затем жетон " +
              demonName +
              ". Новый Демон действует этой ночью."
            : "Демон сменился. Разбудите нового Демона и покажите жетон " +
              demonName +
              ". Новый Демон не действует этой ночью повторно."
          : dayWake
            ? "Демон сменился. Разбудите нового Демона, покажите жетон «Ты — Демон», затем жетон Чёрта. Новый Демон действует этой ночью."
            : "Демон сменился. Разбудите нового Демона и покажите жетон Чёрта. Новый Демон не действует этой ночью повторно.",
        noteKey: dayWake ? "note.demonChangedDay" : "note.demonChanged",
        ...(demon && demon.roleId
          ? {
              actorId: demon.id,
              actorName: demon.name,
              actorAlive: demon.alive,
              noteVars: { demon: demon.roleId },
            }
          : {}),
      }),
    );
  }
  pruneDeadSteps(state, ports);
}

export function startNight(state: GameState, ports: CommandExecutionContext = systemPorts) {
  const guard = lifecycleGuard(state, "startNight");
  if (guard) return guard;
  if (state.phase === "night" && state.night.queue.length) {
    return { ok: true, queue: state.night.queue, resumed: true };
  }
  const errors = isManualScript(state.script) ? setupErrors(state) : secretsErrors(state);
  if (errors.length) return { ok: false, errors };
  if (!state.setup.roles.length)
    return { ok: false, errorCode: "error.34", error: "Сначала раздайте роли." };
  if (!orderedPlayers(state).every((player) => player.roleId)) {
    return { ok: false, errorCode: "error.35", error: "Раздайте роли всем игрокам." };
  }

  if (!state.night.number || state.night.number < 1) state.night.number = 1;
  state.phase = "night";
  state.day.number = state.night.number;
  state.night.demonChanged = false;
  state.night.queue = buildNightQueue(state, ports);
  state.night.currentIndex = 0;
  state.setup.ready = true;
  addLog(
    state,
    {
      kind: "phase",
      title: "Ночь " + state.night.number,
      detail: "Разбудите роли по порядку. Не называйте роли вслух.",
    },
    ports,
  );
  return { ok: true, queue: state.night.queue };
}

export function completeStep(
  state: GameState,
  key: string,
  options: NightOptions = {},
  ports: CommandExecutionContext = systemPorts,
) {
  if (
    state.phase === "day" &&
    key.startsWith("day-sweetheart:") &&
    resolvesDaySweetheart(ports.rulesetVersion)
  ) {
    return resolveDaySweetheart(state, key, options.targetIds || [], ports);
  }
  const guard = lifecycleGuard(state, "completeStep");
  if (guard) return guard;
  const step = state.night.queue.find((candidate) => candidate.key === key);
  if (!step) return { ok: false, errorCode: "error.36", error: "Шаг не найден." };
  if (step.done) return { ok: false, errorCode: "error.37", error: "Этот шаг уже выполнен." };
  const badRegistration = registrationError(state, options.registrations);
  if (badRegistration) {
    return { ok: false, errorCode: "error.67", error: badRegistration };
  }

  const at = nightAt(state);
  const actor = (step.actorId ? playerById(state, step.actorId) : null) as Player;
  let targets = Array.isArray(options.targetIds) ? options.targetIds.map(String) : [];
  if (step.roleId === "moonchild") {
    // The public choice made when the Moonchild died is the only legal target.
    // A missing target reuses the record; a different one is a rejection.
    const recorded = Array.isArray(step.targetIds) ? step.targetIds.map(String) : [];
    if (recorded.length) {
      if (!targets.length) {
        targets = recorded.slice();
        options = { ...options, targetIds: targets.slice() };
      } else if (
        targets.length !== recorded.length ||
        targets.some((id, index) => id !== recorded[index])
      ) {
        return {
          ok: false,
          errorCode: "error.51",
          error: "Цель не совпадает с публичным выбором Дитя Луны.",
        };
      }
    }
  }
  if (
    actor &&
    !actor.alive &&
    !isRevealStep(step) &&
    !DEATH_TRIGGERED[step.roleId || ""] &&
    !minionRetainsAbility(state, actor.id)
  ) {
    step.done = true;
    step.skipped = true;
    setStepNote(step, "note.actorDied", null, "Игрок погиб до своего шага.");
    return { ok: false, errorCode: "error.38", error: "Игрок погиб до своего шага." };
  }

  if (step.bmr || step.sv) {
    if (targets.length < (step.minTargets || 0) || targets.length > (step.maxTargets || 0)) {
      return {
        ok: false,
        errorCode: "error.39",
        error:
          "Нужно выбрать от " +
          (step.minTargets || 0) +
          " до " +
          (step.maxTargets || 0) +
          " целей.",
      };
    }
    if (
      step.sv &&
      step.roleId != null &&
      ["dreamer", "seamstress"].includes(step.roleId) &&
      step.actorId != null &&
      targets.includes(step.actorId)
    ) {
      return { ok: false, errorCode: "error.40", error: "Нельзя выбрать себя." };
    }
  } else if (!step.sv && step.targetMode === "one-any" && targets.length !== 1) {
    return { ok: false, errorCode: "error.39", error: "Выберите одну цель." };
  }
  if (!step.bmr && step.targetMode === "one-other" && targets.length !== 1) {
    return { ok: false, errorCode: "error.39", error: "Выберите одну цель." };
  }
  if (!step.bmr && !step.sv && step.targetMode === "one-other" && targets[0]! === step.actorId) {
    return { ok: false, errorCode: "error.40", error: "Нельзя выбрать себя." };
  }
  for (const id of targets) {
    if (!playerById(state, id))
      return { ok: false, errorCode: "error.31", error: "Цель не найдена." };
  }
  // Every step that takes more than one seat requires distinct players. The
  // printed text says "two/three players" (Innkeeper r3305, Shabaloth r3265,
  // Po r3266, Barber r3341), and one seat cannot be chosen twice.
  if (
    ((step.maxTargets || 0) > 1 || step.targetMode === "two") &&
    new Set(targets).size !== targets.length
  ) {
    return { ok: false, errorCode: "error.42", error: "Выберите разных игроков." };
  }
  // Bad Moon Rising target text: Sailor r3311 and Devil's Advocate r3278 choose
  // an alive/living player, Chambermaid r3310 chooses 2 alive players (not
  // themself). A registered-dead Zombuul counts as dead for the ability.
  const registeredLiving = (id: string): boolean => registersAlive(playerById(state, id));
  if (
    step.bmr &&
    (step.roleId === "sailor" || step.roleId === "devilsadvocate") &&
    targets.some((id) => !registeredLiving(id))
  ) {
    return { ok: false, errorCode: "error.55", error: "Нельзя выбрать мёртвого игрока." };
  }
  if (step.bmr && step.roleId === "chambermaid") {
    if (step.actorId != null && targets.includes(step.actorId)) {
      return { ok: false, errorCode: "error.40", error: "Нельзя выбрать себя." };
    }
    if (targets.some((id) => !registeredLiving(id))) {
      return { ok: false, errorCode: "error.55", error: "Нельзя выбрать мёртвого игрока." };
    }
  }
  // A step whose printed ability names a character as well as a player cannot
  // complete on a target alone; the generic field comes from the role module.
  // A journal recorded before `GAMBLER_GUESS_RULESET_VERSION` kept its
  // target-only completion, so the gate leaves it replayable.
  if (
    step.bmr &&
    step.requiresRoleChoice &&
    !options.roleId &&
    requiresGamblerGuess(ports.rulesetVersion)
  ) {
    return {
      ok: false,
      errorCode: "error.gambler-guess",
      error: "Выберите персонажа, которого называет Игрок.",
    };
  }
  if (step.previousTarget && targets.includes(step.previousTarget)) {
    return {
      ok: false,
      errorCode: "error.50",
      error: "Нельзя выбрать ту же цель, что в прошлую ночь.",
    };
  }
  if (!step.bmr && !step.sv && step.targetMode === "two" && targets.length !== 2) {
    return { ok: false, errorCode: "error.41", error: "Выберите двух разных игроков." };
  }

  if (step.kind === "system") {
    return completeSystemStep(state, step, options, ports);
  }

  if (step.sv) {
    let pending: PendingChoice | null = null;
    if (step.infoKind !== "none") {
      const checked = validateGiven(
        state,
        step,
        infoForStep(state, step, options, ports),
        options,
        ports.rulesetVersion,
      );
      if ("rejection" in checked) return checked.rejection;
      pending = checked.pending;
    }
    const result = completeSvStep(state, step, options, ports);
    if (result && result.ok === false) return result;
    const finished = finishStep(state, step, options, targets, at, ports);
    recordPending(state, pending, step, ports);
    return finished;
  }

  if (step.bmr) {
    if (step.roleId === "professor" && targets[0]) {
      const target = playerById(state, targets[0]);
      // Professor r3298: "choose a dead player". A registered-dead Zombuul is
      // dead to every ability, so it is a legal choice that resurrects nobody.
      if (target && !professorTargetLegal(target)) {
        return {
          ok: false,
          errorCode: "error.professor-dead-only",
          error: "Профессор выбирает мёртвого игрока.",
        };
      }
    }
    if (step.roleId === "sailor" || step.roleId === "innkeeper") {
      const legalDrunk = step.roleId === "sailor" ? [step.actorId, ...targets] : targets;
      const holder = step.actorId ? playerById(state, step.actorId) : null;
      const functioning = holder ? !isImpaired(state, holder.id, at) : false;
      if (functioning && !options.drunkId) {
        return {
          ok: false,
          errorCode: "error.drunk-required",
          error: "Выберите, кто из выбранных игроков пьян.",
        };
      }
      if (options.drunkId != null && !legalDrunk.includes(options.drunkId)) {
        return {
          ok: false,
          errorCode: "error.drunk-recipient",
          error: "Пьяным становится только один из выбранных игроков.",
        };
      }
    }
    let pending: PendingChoice | null = null;
    if (step.infoKind !== "none") {
      // A note-only Bad Moon Rising answer is free-form narration; a step that
      // computes options is held to them like every other information step.
      const checked = validateGiven(
        state,
        step,
        infoForStep(state, step, options, ports),
        options,
        ports.rulesetVersion,
      );
      if ("rejection" in checked) return checked.rejection;
      pending = checked.pending;
    }
    const actor = step.actorId ? playerById(state, step.actorId) : null;
    // The Goon makes its first chooser drunk immediately, before the ability
    // resolves. Apply it after the information gate so a rejected completion
    // does not leave a half-applied effect.
    applyBmrGoonTrigger(state, step, targets, ports);
    if (step.roleId === "grandmother" && step.kind === "role" && nightAt(state).number === 1) {
      const grandchild = targets[0] ? playerById(state, targets[0]) : null;
      const team = grandchild ? roleTeam(grandchild.roleId || "") : "";
      if (
        !grandchild ||
        realTeamOf(grandchild) === "evil" ||
        (team !== "townsfolk" && team !== "outsider")
      ) {
        return {
          ok: false,
          errorCode: "error.grandchild",
          error: "Внук должен быть добрым Горожанином или Изгоем.",
        };
      }
      state.setup.grandmotherId = grandchild.id;
    }
    if (
      step.roleId === "lunatic" &&
      actor &&
      targets[0]! &&
      (nightAt(state).number > 1 || step.pretend === true)
    ) {
      actor.used = actor.used || {};
      actor.used.lunaticTarget = targets[0]!;
      actor.used.lunaticTargetNight = nightAt(state).number;
    }
    completeBmrStep(state, step, options, ports);
    const finished = finishStep(state, step, options, targets, at, ports);
    recordPending(state, pending, step, ports);
    return finished;
  }

  const role = step.roleId;

  const module = role ? roleModule(role) : null;
  if (module && nightResolverFor(module, at.number)) {
    // A migrated role never falls through to the branches below, so a missing
    // resolution is a visible test failure instead of a silent fallback.
    const outcome = applyRoleAbility(
      state,
      module,
      step,
      targets,
      at,
      { redirectId: options.redirectId || null },
      ports,
    );
    if (outcome.kind === "needs-redirect") {
      return {
        ok: false,
        needsRedirect: true,
        options: outcome.options,
        errorCode: "error.43",
        error: "Выберите, умирает Мэр, кто-то вместо него или никто.",
      };
    }
    if (outcome.kind === "attack") {
      return finishAttackStep(state, step, options, targets, outcome.attack, outcome.title, ports);
    }
    return finishStep(state, step, options, targets, at, ports);
  }

  // A role that owns its answer is an information step by its declaration.
  if (informationOf(module)) {
    const info = infoForStep(state, step, options, ports);
    if (info.missing) {
      return {
        ok: false,
        needsSetup: true,
        info,
        errorCode: "error.44",
        error: "Секретная информация ещё не настроена.",
      };
    }
    if (info.kind === "grimoire") {
      // The Grimoire is shown, not told. No answer can stand in its place, so
      // one sent with the step is not stored.
      step.given = info;
      return finishStep(state, step, options, targets, at, ports);
    }
    const checked = validateGiven(state, step, info, options, ports.rulesetVersion);
    if ("rejection" in checked) return checked.rejection;
    const finished = finishStep(state, step, options, targets, at, ports);
    recordPending(state, checked.pending, step, ports);
    return finished;
  }

  return finishStep(state, step, options, targets, at, ports);
}

/**
 * Completes a step whose ability was an attack. The attack keeps its own
 * record, which differs from the shared one: the outcome is the step result,
 * the note names the victim or the reason nobody died, and the secret log line
 * carries the title the role gave and a `prevented` mark when nobody died.
 */
function finishAttackStep(
  state: GameState,
  step: NightStep,
  options: NightOptions,
  targets: string[],
  attack: AttackResult,
  title: string,
  ports: CommandExecutionContext,
) {
  // The Lunatic jinx compares the Demon's decision, not the death (a Mayor
  // redirect or a protected target breaks that equality). Store the chosen
  // target only when that comparison can run, so a single-edition attack keeps
  // its existing step record and older saved games replay unchanged.
  const roles = state.script?.roles ?? [];
  if (roles.includes("lunatic") && roles.includes("mathematician")) {
    step.targetIds = targets.slice();
  }
  step.result = attack;
  // The redirect is a Storyteller decision: it belongs in the secret journal
  // even though this path completes the step itself.
  if (options.redirectId) {
    const redirectId = String(options.redirectId);
    const mayorTarget =
      Array.isArray(step.targetIds) &&
      step.targetIds.some((id) => playerById(state, String(id))?.roleId === "mayor");
    const answer = attack.deathId
      ? "Погибает: " + seatName(state, attack.deathId)
      : redirectId === "none" && mayorTarget
        ? "Мэр погибает"
        : attack.reason || "Никто не погибает.";
    recordHostChoice(state, "mayor-redirect", answer, step.actorId || null, ports);
  }
  if (attack.noDeath) {
    step.note = attack.reason || "";
  } else {
    setStepNote(
      step,
      "note.impKilled",
      { name: seatName(state, attack.deathId || "") },
      "Погиб: " + seatName(state, attack.deathId || "") + ".",
    );
  }
  step.done = true;
  step.completedAt = nowIso(ports);
  step.given = null;
  addLog(
    state,
    {
      secret: true,
      kind: "night",
      title,
      detail: step.note || "",
      ...logChoiceFields(state, step, targets, ports.rulesetVersion),
      ...(attack.noDeath ? { consequence: "prevented" as const } : {}),
    },
    ports,
  );
  appendConditionalSteps(state, ports);
  recordJinxAbnormalities(state, step, ports);
  if (attack.pendingInheritance) {
    step.pending = attack.pendingInheritance;
  }
  checkWin(state, {}, ports);
  return { ok: true, step, result: step.result };
}

/**
 * Recluse r3229 + Sage r3346 jinx: choosing a pair that names the Recluse is
 * the Storyteller's choice to make it register as the Demon. The pair is
 * already a journaled host answer; record the implied registration as the
 * existing secret registration choice so the grimoire and replay show it.
 */
function recordSageRecluseRegistration(state: GameState, step: NightStep): void {
  if (step.roleId !== "sage" || !step.actorId) return;
  const given = step.given as { kind?: string; pair?: unknown } | null;
  if (!given || given.kind !== "player-pair" || !Array.isArray(given.pair)) return;
  const sage = playerById(state, step.actorId);
  if (!sage || isImpaired(state, sage.id, nightAt(state))) return;
  // A Drunk shown the Sage has no Sage ability, so its pair implies no
  // registration. A borrowed Sage ability still registers.
  if (sage.roleId !== "sage" && sage.used?.philosopherAbility !== "sage") return;
  if (vortoxFalsifies(state, "sage")) return;
  const pair = given.pair.map(String);
  const killerId = demonKillerId(state, sage.id);
  const demon =
    (killerId ? playerById(state, killerId) : null) ||
    orderedPlayers(state).find((player) => roleTeam(player.roleId || "") === "demon") ||
    null;
  // The Recluse registration is implied only when the pair needs it: no actual
  // Demon is in the pair. A pair that already names the Demon does not force a
  // registration, and an impaired/Vortox Sage may be shown any pair.
  if (demon && pair.includes(demon.id)) return;
  const recluse = orderedPlayers(state).find(
    (player) => player.roleId === "recluse" && pair.includes(player.id),
  );
  if (!recluse) return;
  if (step.registrations?.[recluse.id] === "demon") return;
  step.registrations = { ...step.registrations, [recluse.id]: "demon" };
}

function drunkAnswerIsFalse(
  state: GameState,
  step: NightStep,
  ports: CommandExecutionContext,
): boolean {
  const info = infoForStep(state, step, {}, ports);
  const given = step.given as Record<string, unknown> | null;
  if (info.kind === "number" || info.kind === "yes-no") {
    return !(given && "value" in given && given.value === info.value);
  }
  if (info.kind === "character") {
    return !(given && given.roleId === info.roleId);
  }
  if (info.kind === "one-of-two") {
    if (!given) return true;
    // The legacy fallback invents a pair and labels it false. It is not a
    // prepared record, so accepting it is false information.
    if (step.roleId != null && state.setup.info[step.roleId] == null) return true;
    if (given.zero === true) {
      return orderedPlayers(state).some((player) =>
        characterChoices(state, player.id).some((role) => roleTeam(role) === "outsider"),
      );
    }
    if (typeof given.roleId !== "string" || !Array.isArray(given.pair)) return true;
    const role = given.roleId as RoleId;
    return !given.pair.map(String).some((id) => characterChoices(state, id).includes(role));
  }
  if (info.kind === "player-pair") {
    // Only the Sage produces a player pair. A pair that names the killing
    // Demon or an unimpaired Recluse is true information, so it is not marked.
    if (!given || !Array.isArray(given.pair) || step.roleId !== "sage") return true;
    return !sageTruePairKeys(state, step).includes(given.pair.map(String).join("|"));
  }
  // A note from a Drunk has no prepared true record to compare; it stays the
  // Storyteller's answer and is marked as the jinx says.
  return true;
}

/**
 * The structured choice for a step line. A note that already names every
 * chosen player needs no duplicate fields; a prompt or a consequence note does.
 */
function logChoiceFields(
  state: GameState,
  step: NightStep,
  targets: string[],
  version: string | undefined,
): { actorId?: string | null; targetIds?: string[] } {
  // A journal recorded before this version has no choice fields; replay must
  // not add them.
  if (!recordsStepChoice(version)) return {};
  // An information step records the answer as its own host-choice line; the
  // chosen players are part of that answer, not a separate choice.
  if (step.infoKind && step.infoKind !== "none" && step.infoKind !== "note") return {};
  const names = targets.map((id) => seatName(state, id)).filter(Boolean);
  if (!names.length) return {};
  const note = step.note || "";
  if (names.every((name) => note.includes(name))) return {};
  return { actorId: step.actorId ?? null, targetIds: targets.slice() };
}

export function finishStep(
  state: GameState,
  step: NightStep,
  options: NightOptions,
  targets: string[],
  at: DeadAt,
  ports: CommandExecutionContext,
) {
  step.targetIds = targets.slice();
  step.registrations = options.registrations || {};
  if (step.roleId === "sage" && step.sv) recordSageRecluseRegistration(state, step);
  if (Object.keys(step.registrations).length) {
    recordHostChoice(
      state,
      "registration",
      describeRegistrations(state, step.registrations),
      step.actorId || null,
      ports,
    );
  }
  if (options.redirectId && !(step.sv && resolvesSvMayorRedirect(ports.rulesetVersion))) {
    recordHostChoice(
      state,
      "mayor-redirect",
      seatName(state, String(options.redirectId)),
      step.actorId || null,
      ports,
    );
  }
  step.impaired = step.actorId ? isImpaired(state, step.actorId, at) : false;
  step.done = true;
  step.completedAt = nowIso(ports);
  if (!step.note) setStepNote(step, "note.finished", null, "Шаг выполнен.");
  const line = addLog(
    state,
    {
      secret: true,
      kind: "night",
      title: (step.roleId ? roleLabel(step.roleId) : step.system) || "Ночной шаг",
      detail: step.note ?? "",
      ...logChoiceFields(state, step, targets, ports.rulesetVersion),
    },
    ports,
  );
  // The console renders the localized note, role and phase instead of the
  // Russian detail, title and prefix.
  if (step.roleId) line.roleId = step.roleId;
  line.phaseCode = "night";
  line.phaseNumber = nightAt(state).number;
  if (step.noteKey) {
    line.noteKey = step.noteKey;
    line.noteVars = step.noteVars ?? null;
  }
  appendConditionalSteps(state, ports);
  const actor = step.actorId ? playerById(state, step.actorId) : null;
  const drunkFailed = actor?.roleId === "drunk" ? drunkAnswerIsFalse(state, step, ports) : true;
  recordJinxAbnormalities(state, step, ports, drunkFailed);
  checkWin(state, {}, ports);
  return { ok: true, step };
}

export function completeSystemStep(
  state: GameState,
  step: NightStep,
  _options: NightOptions,
  ports: CommandExecutionContext = systemPorts,
) {
  if (step.system === "demonchange") {
    step.done = true;
    step.completedAt = nowIso(ports);
    step.given = { kind: "note", text: step.note || "Демон сменился." };
    addLog(
      state,
      {
        secret: true,
        kind: "night",
        title: "Смена Демона",
        detail: step.note || "Демон сменился.",
      },
      ports,
    );
    return { ok: true, step };
  }
  if (isRevealStep(step)) {
    step.done = true;
    step.completedAt = nowIso(ports);
    step.given = { kind: "note", text: step.note || "Роль показана." };
    addLog(
      state,
      {
        secret: true,
        kind: "night",
        title: isChangeReveal(step) ? "Смена роли" : "Личная карточка",
        detail:
          step.note || (isChangeReveal(step) ? "Игрок увидел новую роль." : "Карточка показана."),
      },
      ports,
    );
    return { ok: true, step };
  }
  step.done = true;
  step.completedAt = nowIso(ports);
  if (step.system === "minioninfo") {
    step.given = { kind: "minion-info", demonId: step.demonId, actorIds: step.actorIds };
  } else if (step.system === "demoninfo") {
    step.given = {
      kind: "demon-info",
      bluffs: step.bluffs,
      lunaticId: step.lunaticId ?? null,
      actorIds: step.actorIds,
    };
  } else {
    step.given = { kind: "note", text: step.note || "Шаг выполнен." };
  }
  addLog(
    state,
    {
      secret: true,
      kind: "night",
      title: step.system === "minioninfo" ? "Знакомство Приспешников" : "Знакомство Демона",
      detail: "Информация показана.",
    },
    ports,
  );
  return { ok: true, step };
}

// ---------------------------------------------------------------------------
// Information

// A done Sects & Violets Demon step must leave the chosen living, unprotected
// target dead unless the ability could not kill. The legacy completeStep
// command records no death, so its handler runs this check.
export function svDemonOutcomeMissing(state: GameState, version?: string): RoleId | null {
  if (!enforcesSvCommandContracts(version)) return null;
  const night = nightAt(state).number;
  for (const step of state.night.queue) {
    if (!step.sv || !step.done || step.skipped || step.arbitraryDeaths) continue;
    if (roleTeam(step.roleId || "") !== "demon") continue;
    if (resolvesSvMayorRedirect(version) && step.redirectId) continue;
    const actor = step.actorId ? playerById(state, step.actorId) : null;
    if (!actor || !actor.alive || isImpaired(state, actor.id)) continue;
    const targetId = Array.isArray(step.targetIds) ? step.targetIds[0] : null;
    const target = targetId ? playerById(state, String(targetId)) : null;
    if (!target || !target.alive) continue;
    if (protectionFor(state, target.id) || soldierSafe(state, target.id)) continue;
    const died = state.deaths.some(
      (death) =>
        !death.fake &&
        death.playerId === target.id &&
        death.phase === "night" &&
        death.number === night,
    );
    // A working Mayor may redirect the attack to another player.
    if (!died && mayorRedirects(state, target.id)) {
      if (resolvesSvMayorRedirect(version)) {
        if (bmrCannotDie(state, target.id, nightAt(state), { cause: "ability", demonAttack: true }))
          continue;
        return step.roleId || null;
      }
      const redirected = state.deaths.some(
        (death) => !death.fake && death.phase === "night" && death.number === night,
      );
      if (redirected) continue;
    }
    if (!died) return step.roleId || null;
  }
  return null;
}

export function endNight(state: GameState, ports: CommandExecutionContext = systemPorts) {
  const guard = lifecycleGuard(state, "endNight");
  if (guard) return guard;
  const pending = demonChangePending(state);
  if (pending)
    return { ok: false, errorCode: "error.45", error: "Сначала выберите наследника Демона." };
  if (evilTwinPartnerMissing(state)) {
    return {
      ok: false,
      errorCode: "error.77",
      error: "Выберите партнёра Злого Близнеца: без него ночь не завершится.",
    };
  }
  const unfinished = state.night.queue.filter((step) => !step.done && !step.skipped);
  if (unfinished.length) {
    return { ok: false, error: "Остались ночные шаги: " + unfinished.length + "." };
  }

  const night = nightAt(state).number;
  const morning = state.deaths
    .filter((death) => death.phase === "night" && death.number === night)
    .map((death) => ({ playerId: death.playerId }));
  state.phase = "day";
  state.day = {
    number: night,
    morning,
    nominations: [],
    activeNominationId: null,
    execution: null,
    ended: false,
    open: false,
  };
  // Mastermind r3253 retains the intervening night: the extra day starts only
  // at the following dawn, after the other characters had their night steps.
  if (
    state.mastermind?.active &&
    state.script.roles.includes("mastermind") &&
    !state.mastermind.extraDay &&
    night > Number(state.mastermind.triggerDay)
  ) {
    state.mastermind.extraDay = true;
  }
  addLog(
    state,
    {
      kind: "phase",
      title: "Утро " + night,
      detail: morning.length
        ? "Погибли: " + morning.map((death) => seatName(state, death.playerId)).join(", ") + "."
        : "Ночью никто не погиб.",
    },
    ports,
  );
  if (!isManualScript(state.script)) checkWin(state, {}, ports);
  return { ok: true, day: state.day };
}

/**
 * Whether the host may leave a step unrecorded. A living actor's mandatory
 * wake must resolve or be refused by its own ability, so only optional steps,
 * steps without a living actor, the death-triggered wakes and a Sweetheart
 * whose ability failed at the death can be skipped.
 */
export function canSkipStep(state: GameState, step: NightStep): boolean {
  if (step.done || step.skipped) return false;
  if (step.optional) return true;
  // A system handoff names an actor only to address the reveal; it never
  // becomes a mandatory wake the host cannot skip.
  if (step.system) return true;
  if (!step.actorId) return true;
  if (DEATH_TRIGGERED[step.roleId || ""]) {
    // Sweetheart r3338: the death choice is owed while the ability works, so
    // only an ability that failed at the death leaves nothing to record.
    if (step.roleId === "sweetheart" && !failedAtDeath(state, step.actorId)) return false;
    return true;
  }
  const actor = playerById(state, step.actorId);
  return !actor || !actor.alive;
}

export function skipStep(
  state: GameState,
  key: string,
  reason: string = "",
  ports: CommandExecutionContext = systemPorts,
) {
  const guard = lifecycleGuard(state, "skipStep");
  if (guard) return guard;
  const step = state.night.queue.find((candidate) => candidate.key === key);
  if (!step) return { ok: false, errorCode: "error.36", error: "Шаг не найден." };
  if (step.done) return { ok: false, errorCode: "error.46", error: "Шаг уже выполнен." };
  const mandatory = !canSkipStep(state, step);
  const gated =
    step.roleId === "sweetheart"
      ? requiresSweetheartDeathChoice(ports.rulesetVersion)
      : rejectsMandatorySkip(ports.rulesetVersion);
  if (mandatory && gated) {
    return {
      ok: false,
      errorCode: "error.80",
      error: "Обязательный шаг живого игрока нельзя пропустить.",
    };
  }
  const note = String(reason || "").trim();
  step.skipped = true;
  step.done = true;
  if (step.roleId === "mathematician" && !requiresWorkingLedgerClear(ports.rulesetVersion))
    state.abnormal = [];
  if (note) {
    setStepNote(step, "note.skipped", { reason: note }, "Пропущено: " + note);
  } else {
    setStepNote(step, "note.skippedNone", null, "Пропущено");
  }
  addLog(
    state,
    {
      secret: true,
      kind: "night",
      title: "Шаг пропущен",
      detail: note
        ? (step.roleId || step.system || "") + ": " + note
        : step.roleId || step.system || "",
    },
    ports,
  );
  appendConditionalSteps(state, ports);
  checkWin(state, {}, ports);
  return { ok: true, step };
}

export function currentStep(state: GameState): NightStep | null {
  return state.night.queue.find((step) => !step.done && !step.skipped) || null;
}

export function stepProgress(state: GameState): { done: number; total: number } {
  const total = state.night.queue.length;
  const done = state.night.queue.filter((step) => step.done || step.skipped).length;
  return { done, total };
}
