import type { DeadAt, GameState, NightStep, Player, RoleId } from "../model/types.ts";

import type { AbilityNote } from "../roles/ability.ts";
import type { NightStepSpec, TargetMode } from "../roles/types.ts";

type StepSpec = {
  target?: TargetMode;
  minTargets?: number;
  maxTargets?: number;
  infoKind?: string;
  optional?: boolean;
  canKill?: boolean;
  canResurrect?: boolean;
  noteKey?: string | null;
  targetIds?: string[];
  requiresRoleChoice?: boolean;
  /** Whether a first-night Lunatic step is the shown Demon's pretend attack. */
  pretend?: boolean;
};
type BmrOptions = {
  targetIds?: string[];
  given?: Record<string, unknown>;
  redirectId?: string | null;
  registrations?: Record<string, string>;
  roleId?: RoleId | null;
  resurrectId?: string | null;
  drunkId?: string | null;
  deathIds?: string[];
  deaths?: Array<{ playerId: string }>;
};
type BmrInfoOptions = { targetIds?: string[]; registrations?: Record<string, string> };

// Bad Moon Rising scenario support. The Storyteller runs the printed
// abilities; the engine owns the official night order, conditional wakes,
// death/resurrection bookkeeping, and the Mastermind win condition.
import { BMR_ALL, isGoodRole, roleTeam, nightSequence, roleLabel } from "../model/rules.ts";

import {
  effectiveRoleId,
  characterTokensOf,
  livingPlayers,
  orderedPlayers,
  playerById,
  realTeamOf,
  registersAlive,
} from "../model/state.ts";

import { applyRoleAbility } from "./ability.ts";
import { moduleInfoForStep, type InfoResult } from "./information.ts";
import {
  addLog,
  currentAt,
  insertRevealStep,
  insertStepInto,
  nightAt,
  setStepNote,
} from "./context.ts";
import { lifecycleGuard } from "./lifecycle.ts";
import { idSuffix, systemPorts } from "../model/ports.ts";
import type { CommandExecutionContext } from "../model/ports.ts";
import { kill, checkWin } from "./death.ts";
import { bmrCannotDie, isImpaired, mayorRedirects, protectionFor } from "./effects.ts";
import { pukkaPendings, resolvePukkaDeath } from "./pukka.ts";
import {
  firstNightStepOf,
  nightResolverFor,
  nightStepFor,
  otherNightStepOf,
} from "../roles/night-step.ts";
import { roleModule } from "../roles/registry.ts";
import {
  queuesGoonAlignmentReveal,
  buildsFirstNightTinker,
  LEGACY_RULESET_VERSION,
  lunaticFirstNightPretend,
  marksAnyDeathOnTinkerStep,
  queuesTokenReveals,
  showsReturnedGodfatherCard,
  recordsStepChoice,
  resolvesDeathsInChosenOrder,
  requiresGamblerGuess,
  requiresBmrKillingOutcome,
  resurrectsOnAnyStep,
  wakesResurrectedKnowing,
} from "./command-versions.ts";

const DEMON_ROLES = new Set(["po", "pukka", "shabaloth", "zombuul"]);

// A step whose target is a Storyteller or simulated choice, not the actor's
// own working ability. The Lunatic only pretends to be a Demon, the
// Grandmother's grandchild is picked by the host, the Gossip's victim is a
// Storyteller consequence and the Moonchild's player already chose in public,
// so none of them can trigger the Goon (Goon r2977: "choose you with their
// ability"; the Gossip and the Moonchild choose no one at night).
const NO_GOON_CHOICE: Record<string, true> = {
  lunatic: true,
  grandmother: true,
  gossip: true,
  moonchild: true,
};

// Once-per-game and first-death abilities. A regurgitated player regains every
// one of them (Shabaloth r1790: "regains their ability, even a 'once per game'
// ability already used").
const RESTORED_ON_RESURRECTION = [
  "professor",
  "assassin",
  "courtier",
  "fool",
  "zombuul",
  "moonchildTarget",
  "moonchildTargetEvil",
  "moonchildResolved",
];

// A "start knowing" ability wakes the resurrected player at once, not at its
// printed slot (Professor r3298, Shabaloth r3265). Both Bad Moon Rising roles
// whose ability begins "You start knowing" are here; the Lunatic's first-night
// note is its bluff report, not a start-knowing ability.
const START_KNOWING: Record<string, true> = {
  grandmother: true,
  godfather: true,
};

// Roles whose deaths are recorded through the outcome panel; their ability must
// work for a death to land (Goon r2977, Godfather r2394, Po r3104).
const IMPAIRABLE_DEATH: Record<string, true> = {
  po: true,
  pukka: true,
  zombuul: true,
  shabaloth: true,
  godfather: true,
  gossip: true,
  assassin: true,
  moonchild: true,
};

// "Alive"/"living" appears in the printed ability of these roles.
const ALIVE_TARGET_ROLES: Record<string, true> = {
  sailor: true,
  devilsadvocate: true,
};

// Roles whose printed night ability kills a player the host marks on the step's
// outcome: "choose a player: they die" (Gossip r3302, Godfather r3279, Zombuul
// r3263, Shabaloth r3265, Po r3266). The Assassin and the Moonchild resolve
// their own kill, and the Pukka's death is the ability's own pending.
const OUTCOME_KILL_ROLES: Record<string, true> = {
  gossip: true,
  godfather: true,
  zombuul: true,
  shabaloth: true,
  po: true,
};

/** The state as it stands after the earlier deaths of this same step fall. */
function withDeaths(state: GameState, deadIds: readonly string[]): GameState {
  if (!deadIds.length) return state;
  const players = { ...state.players };
  for (const id of deadIds) {
    const player = players[id];
    if (player) players[id] = { ...player, alive: false };
  }
  return { ...state, players };
}

export function bmrKillableTargets(
  state: GameState,
  step: NightStep,
  at: DeadAt = currentAt(state),
  targetIds: string[] | undefined = step.targetIds,
): string[] {
  const roleId = String(step.roleId || "");
  if (!step.bmr || !step.canKill || !OUTCOME_KILL_ROLES[roleId]) return [];
  // An Exorcist-blocked Demon does not wake (Exorcist r3131).
  if (step.blocked) return [];
  const actor = step.actorId ? playerById(state, step.actorId) : null;
  if (!actor || !actor.alive || isImpaired(state, actor.id, at)) return [];
  const chosen = Array.isArray(targetIds) ? [...new Set(targetIds.map(String))] : [];
  // The Goon makes its chooser drunk as soon as it is chosen, but targets
  // chosen before it still die (Po r3104).
  const goonIndex = step.goonImpaired ? chosen.indexOf(String(step.goonId)) : -1;
  const demon = DEMON_ROLES.has(roleId);
  const kills: string[] = [];
  chosen.forEach((id, index) => {
    if (goonIndex >= 0 && index >= goonIndex) return;
    // The ability resolves the chosen targets in order: a protection whose
    // source dies on an earlier target is gone for the next one (Tea Lady
    // r3132: "your alive neighbours ... cannot die"; States r1039).
    const view = withDeaths(state, kills);
    const target = playerById(view, id);
    if (!target || !target.alive) return;
    if (protectionFor(view, id, at)) return;
    if (bmrCannotDie(view, id, at, { cause: "ability", demonAttack: demon })) return;
    // The Mayor's death is a Storyteller redirect, not an ability outcome.
    if (mayorRedirects(view, id, at)) return;
    kills.push(id);
  });
  return kills;
}

/**
 * The chosen, living, unprotected player a working killing ability must have
 * killed but whose death is not recorded. `null` means the empty outcome is
 * lawful: nobody was chosen, the ability was blocked or impaired, the target is
 * already dead, protected, or the Mayor redirect leaves the death to the host.
 */
export function unrecordedBmrDeath(
  state: GameState,
  step: NightStep,
  deathIds: string[] = [],
  at: DeadAt = currentAt(state),
): string | null {
  const recorded = new Set(deathIds.map(String));
  return bmrKillableTargets(state, step, at).find((id) => !recorded.has(id)) ?? null;
}

function livingLunatic(state: GameState): Player | null {
  return (
    orderedPlayers(state).find((player) => player.roleId === "lunatic" && player.alive) || null
  );
}

function lunaticBluffIds(state: GameState, ports: CommandExecutionContext): string[] {
  const separate = state.setup.lunaticBluffs;
  const demon = state.bluffs ?? state.setup.bluffs ?? [];
  // Notes and given information are persisted and seed later random commands.
  // Old histories must retain their original empty-list result during replay.
  if (ports.rulesetVersion === LEGACY_RULESET_VERSION) return (separate ?? demon).map(String);
  const stored = (separate?.length ? separate : demon).map(String);
  if (stored.length) return stored;
  // Lunatic r3112: the Lunatic always learns three good characters, including
  // at 5–6 players where no demon bluffs are dealt. The list is stable so a
  // replayed note is byte-identical; in-play characters are legal.
  const inPlay = new Set(state.setup.roles);
  const good = BMR_ALL.filter((id) => isGoodRole(id));
  const absent = good.filter((id) => !inPlay.has(id));
  return (absent.length >= 3 ? absent : good).slice(0, 3);
}

function bmrStepKey(
  state: GameState,
  index: number,
  roleId: RoleId | null,
  actorId: string | null,
): string {
  return ["n" + nightAt(state).number, index, roleId || "system", actorId || "all"].join("-");
}

function makeBmrStep(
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
  const specExtra: Record<string, unknown> = {};
  if (Array.isArray(spec.targetIds)) specExtra.targetIds = spec.targetIds.slice();
  if (spec.requiresRoleChoice) specExtra.requiresRoleChoice = true;
  if (spec.pretend !== undefined) specExtra.pretend = spec.pretend;
  if (roleId === "courtier" || roleId === "gambler") {
    specExtra.roleChoices = (state.script && state.script.roles ? state.script.roles : []).slice();
  }
  if (roleId === "exorcist" || roleId === "devilsadvocate") {
    // "Different to last night" compares with the immediately previous night,
    // not with the last night the ability happened to be used.
    const used = actor && actor.used;
    const target = used && (used[roleId + "Target"] as string | undefined);
    const targetNight = used && (used[roleId + "TargetNight"] as number | undefined);
    if (target && targetNight === nightAt(state).number - 1) {
      specExtra.previousTarget = target;
    }
  }
  return {
    key: bmrStepKey(state, index, roleId, actor ? actor.id : null),
    kind: "role",
    bmr: true,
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
    canResurrect: Boolean(spec.canResurrect),
    note: null,
    noteKey: spec.noteKey || null,
    targetIds: [],
    registrations: {},
    given: null,
    result: null,
    pending: null,
    done: false,
    skipped: false,
    completedAt: null,
    ...specExtra,
  };
}

function minionInfoStep(state: GameState, index: number): NightStep | null {
  const size = orderedPlayers(state).length;
  const night = nightAt(state).number;
  if (night !== 1 || size < 7) return null;
  const living = livingPlayers(state);
  const minions = living.filter((p) => roleTeam(p.roleId || "") === "minion");
  const demon = living.find((p) => roleTeam(p.roleId || "") === "demon");
  if (!minions.length || !demon) return null;
  return {
    key: bmrStepKey(state, index, "minioninfo", null),
    kind: "system",
    system: "minioninfo",
    roleId: null,
    actorId: null,
    actorIds: minions.map((p) => p.id),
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

function demonInfoStep(state: GameState, index: number): NightStep | null {
  const size = orderedPlayers(state).length;
  const night = nightAt(state).number;
  if (night !== 1 || size < 7) return null;
  const demon = livingPlayers(state).find((p) => roleTeam(p.roleId || "") === "demon");
  if (!demon) return null;
  const lunatic = livingLunatic(state);
  return {
    key: bmrStepKey(state, index, "demoninfo", null),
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
    lunaticId: lunatic ? lunatic.id : null,
    given: null,
    result: null,
    note: null,
    pending: null,
    done: false,
    skipped: false,
    completedAt: null,
  };
}

/**
 * The first-night Lunatic step. The Lunatic always learns the Minion tips and
 * three bluffs, but when the Demon they were shown acts on the first night, the
 * step is also that Demon's pretend attack (Lunatic r3112: "During the first
 * night, wake the Lunatic and act as if they are the Demon"; Pukka r3249:
 * "Unlike other Demons, the Pukka acts during the first night", issue #629).
 * A journal recorded before `LUNATIC_FIRST_PRETEND_RULESET_VERSION` keeps the
 * Minion-tip bounds, so its recorded completion still replays as written.
 */
function lunaticFirstNightPlan(
  state: GameState,
  ports: CommandExecutionContext,
): { minions: number; pretend: boolean } {
  const minions = livingPlayers(state).filter(
    (player) => roleTeam(player.roleId || "") === "minion",
  ).length;
  if (!lunaticFirstNightPretend(ports.rulesetVersion)) return { minions, pretend: false };
  return { minions, pretend: lunaticFirstNightPretendRule(state) };
}

/**
 * Whether this first-night Lunatic step is the pretend attack rather than only
 * the Minion tips: the shown Demon wakes tonight (Lunatic r3112, Pukka r3249).
 * The queue stamps the rule on the step, so a completion and a replay read the
 * same decision instead of recomputing it.
 */
function lunaticFirstNightPretendRule(state: GameState, step?: NightStep): boolean {
  if (step && typeof step.pretend === "boolean") return step.pretend;
  const mask = state.setup.lunaticShownId;
  return Boolean(mask && firstNightStepOf(roleModule(mask)));
}

export function buildBmrNightQueue(
  state: GameState,
  ports: CommandExecutionContext = systemPorts,
): NightStep[] {
  const night = nightAt(state).number;
  const sequence = nightSequence(night, "bmr");
  const steps: NightStep[] = [];
  const firstNight = night === 1 ? lunaticFirstNightPlan(state, ports) : null;
  sequence.forEach((roleId, index) => {
    if (roleId === "info") {
      // Official order: Minion info, then the Lunatic, then Demon info. The
      // Demon information is inserted after the Lunatic below.
      if (night !== 1) return;
      const minion = minionInfoStep(state, index);
      if (minion) steps.push(minion);
      return;
    }
    if (roleId === "minioninfo") {
      const step = minionInfoStep(state, index);
      if (step) steps.push(step);
      return;
    }
    if (roleId === "demoninfo") {
      const step = demonInfoStep(state, index);
      if (step) steps.push(step);
      return;
    }
    if (roleId === "grandmother" && night !== 1) return;
    const declaration = nightStepFor(roleModule(roleId), night);
    if (!declaration) return;
    const actor = declaration.actor
      ? declaration.actor(state, night)
      : (livingPlayers(state).find((player) => effectiveRoleId(player) === roleId) ?? null);
    if (!actor) return;
    const spec: StepSpec = { ...declaration };
    // A journal recorded before `GAMBLER_GUESS_RULESET_VERSION` carries a
    // Gambler step without the mandatory-guess marker, so replay must not add
    // one and break equality (Gambler r3073, issue #629).
    if (!requiresGamblerGuess(ports.rulesetVersion)) spec.requiresRoleChoice = false;
    if (DEMON_ROLES.has(roleId) && bmrDemonHasLunatic(state)) spec.infoKind = "note";
    if (roleId === "po") {
      const three = Boolean(actor.used && actor.used.poNoOne);
      spec.minTargets = three ? 3 : 0;
      spec.maxTargets = three ? 3 : 1;
    }
    if (roleId === "lunatic" && night !== 1) {
      // The Lunatic attacks as the Demon they were shown (Lunatic r3112).
      const mask = state.setup.lunaticShownId;
      const maskStep = mask ? otherNightStepOf(roleModule(mask)) : null;
      if (maskStep && mask !== "po") {
        if (maskStep.target != null) spec.target = maskStep.target;
        if (maskStep.minTargets != null) spec.minTargets = maskStep.minTargets;
        if (maskStep.maxTargets != null) spec.maxTargets = maskStep.maxTargets;
      }
      if (mask === "po") {
        const three = Boolean(actor.used && actor.used.poNoOne);
        spec.target = "po";
        spec.minTargets = three ? 3 : 0;
        spec.maxTargets = three ? 3 : 1;
      }
    }
    if (roleId === "moonchild") {
      const chosen = actor.used && actor.used.moonchildTarget;
      if (!chosen) return;
      spec.targetIds = [chosen];
    }
    // The first-night Lunatic step is the Minion tips: the Storyteller points
    // at any players (Lunatic r3112), so the picks are the step targets.
    const lunaticMinions = roleId === "lunatic" && night === 1 ? firstNight!.minions : 0;
    if (lunaticMinions > 0) {
      spec.target = "one-any";
      spec.minTargets = lunaticMinions;
      spec.maxTargets = lunaticMinions;
    }
    if (roleId === "lunatic" && firstNight?.pretend) {
      // When the shown Demon acts on the first night, the Lunatic acts as it
      // does (Lunatic r3112, Pukka r3249). The Minion tip is host narration in
      // the same note; the pick itself is the pretend attack.
      spec.target = "one-any";
      spec.minTargets = 1;
      spec.maxTargets = 1;
    }
    const step = makeBmrStep(state, index, roleId, actor, {
      ...spec,
      ...(roleId === "lunatic" && night === 1 && firstNight!.pretend ? { pretend: true } : {}),
    });
    if (roleId === "lunatic" && night === 1) {
      // "Learn three bluffs and the appropriate number of Minions, but this
      // information may be wrong" (Lunatic r3112). The bluffs may be in play.
      const minions = firstNight!.minions;
      const bluffIds = lunaticBluffIds(state, ports);
      const bluffs = bluffIds.map((id) => roleLabel(id));
      setStepNote(
        step,
        "note.bmr.lunaticFirst",
        { minions, bluffs: bluffIds.join(", ") },
        "Покажите Безумцу " +
          minions +
          " указаний на Приспешников и 3 добрые роли (они могут быть и в игре): " +
          (bluffs.join(", ") || "—") +
          ".",
      );
    }
    if (roleId === "godfather" && night === 1) {
      const note = godfatherOutsidersNote(state, ports.rulesetVersion);
      setStepNote(step, note.textKey, note.textVars, note.text);
    }
    steps.push(step);
  });
  // Tinker r1782: "You might die at any time." The role never wakes and has no
  // printed slot, so the host's first-night death step is appended with the
  // sequence length; older journals keep their old queue and step keys.
  if (night === 1 && buildsFirstNightTinker(ports.rulesetVersion)) {
    const declaration = nightStepFor(roleModule("tinker"), 1);
    const actor =
      livingPlayers(state).find((player) => effectiveRoleId(player) === "tinker") ?? null;
    if (declaration && actor) {
      steps.push(makeBmrStep(state, sequence.length, "tinker", actor, { ...declaration }));
    }
  }
  if (night === 1) {
    const demon = demonInfoStep(state, sequence.indexOf("lunatic") + 0.5);
    if (demon) insertStepInto(steps, demon);
  }
  return steps;
}

/**
 * The Godfather's start-knowing note (Godfather r3279: "You start knowing
 * which Outsiders are in play"). Built once for the first-night step and every
 * restored step, so a returning Godfather learns the list again.
 */
function godfatherOutsidersNote(state: GameState, version?: string) {
  const outsiders = characterTokensOf(state, "outsider", showsReturnedGodfatherCard(version));
  return {
    textKey: "note.bmr.godfatherOutsiders",
    textVars: { outsiders: outsiders.join(", ") || "—" },
    text: "Изгои в игре: " + (outsiders.map(roleLabel).join(", ") || "—") + ".",
  };
}

export function appendBmrConditionalSteps(
  state: GameState,
  ports: CommandExecutionContext = systemPorts,
) {
  const night = nightAt(state).number;
  const grandmother = orderedPlayers(state).find(
    (player) => player.roleId === "grandmother" && player.alive,
  );
  const grandchildId = state.setup && state.setup.grandmotherId;
  if (!grandmother || !grandchildId) return;
  // "If the Demon kills them, you die too": a drunk or poisoned Grandmother has
  // no ability (Grandmother r2978).
  if (isImpaired(state, grandmother.id, currentAt(state))) return;
  const grandchildDeath = state.deaths.find(
    (death) =>
      death.playerId === grandchildId &&
      death.phase === "night" &&
      death.number === night &&
      death.demon === true,
  );
  if (!grandchildDeath) return;
  if (
    state.night.queue.some(
      (step) => step.roleId === "grandmother" && step.noteKey === "note.bmr.grandmotherDeath",
    )
  )
    return;
  // The queue orders by the compressed sequence index, not the printed 0-99
  // sheet number; the Grandmother sits before the Chambermaid on every night.
  const sequence = nightSequence(night, "bmr");
  const slot = sequence.indexOf("grandmother");
  const declaration = otherNightStepOf(roleModule("grandmother"));
  if (!declaration) return;
  const step = makeBmrStep(state, slot < 0 ? sequence.length : slot, "grandmother", grandmother, {
    ...declaration,
  });
  insertStepInto(state.night.queue, step);
  const death = kill(
    state,
    grandmother.id,
    "ability",
    currentAt(state),
    {
      ability: "grandmother",
      bmr: true,
    },
    ports,
  );
  addLog(
    state,
    {
      secret: true,
      kind: "night",
      title: "Бабушка: внук убит Демоном",
      detail: death ? grandmother.name + " умирает." : grandmother.name + " защищена от смерти.",
    },
    ports,
  );
}

/**
 * Keeps the Demon on one seat from waking tonight (Exorcist r2973: "the Demon,
 * if chosen, learns who you are then doesn't wake tonight"). Its other
 * abilities still resolve: the Storyteller may still regurgitate the
 * Shabaloth's last target (Shabaloth r1790), and the Pukka's waiting death
 * happens now and is reported on the blocking step.
 */
export function keepDemonAsleep(
  state: GameState,
  step: NightStep,
  demon: Player,
  note: AbilityNote,
  log: { readonly title: string; readonly detail: string },
  at: DeadAt,
  ports: CommandExecutionContext,
): void {
  const demonStep = state.night.queue.find(
    (candidate) =>
      candidate.kind === "role" && candidate.roleId === demon.roleId && !candidate.done,
  );
  if (demonStep) {
    if (demon.roleId === "shabaloth") {
      demonStep.canKill = false;
      demonStep.canResurrect = true;
      demonStep.blocked = true;
      demonStep.targetMode = "none";
      demonStep.minTargets = 0;
      demonStep.maxTargets = 0;
    } else {
      demonStep.done = true;
      demonStep.skipped = true;
    }
    setStepNote(demonStep, note.key, note.vars || null, note.text);
    // The Demon does not wake, so the Lunatic card addressed to that wake is
    // removed with it. The Exorcist card is inserted after this call and does
    // not carry a demonKey, so it stays.
    for (let index = state.night.queue.length - 1; index >= 0; index -= 1) {
      const candidate = state.night.queue[index]!;
      if (candidate.system === "lunatic" && candidate.demonKey === demonStep.key) {
        state.night.queue.splice(index, 1);
      }
    }
  }
  addLog(state, { secret: true, kind: "night", title: log.title, detail: log.detail }, ports);
  // Exorcist r2973: "wake the Demon. Show them the THIS CHARACTER SELECTED YOU
  // info token and the Exorcist token, then point at the Exorcist player."
  if (queuesTokenReveals(ports.rulesetVersion) && step.actorId) {
    insertRevealStep(
      state,
      "exorcist",
      demon,
      (step.order || 0) + 0.05,
      [String(step.actorId)],
      ports.rulesetVersion,
    );
  }
  if (demon.roleId === "pukka") {
    const pending =
      pukkaPendings(state, demon.id).find((candidate) => !candidate.resumeOnHealthy) || null;
    const resolved = resolvePukkaDeath(state, pending, at, {}, ports);
    if (resolved) step.result = { ...step.result, pukkaDeath: resolved };
  }
}

export function completeBmrStep(
  state: GameState,
  step: NightStep,
  options: BmrOptions,
  ports: CommandExecutionContext = systemPorts,
) {
  const role = step.roleId;
  const actor = step.actorId ? playerById(state, step.actorId) : null;
  const targets = options.targetIds || [];
  const at = currentAt(state);
  if (actor) actor.used = actor.used || {};
  const module = role ? roleModule(role) : null;
  if (module && nightResolverFor(module, at.number)) {
    // A migrated role never falls through to the branches below, so a missing
    // resolution is a visible test failure instead of a silent fallback.
    applyRoleAbility(
      state,
      module,
      step,
      targets,
      at,
      { chosenRoleId: options.roleId ?? null, drunkId: options.drunkId || null },
      ports,
    );
    return;
  }
  if (role === "lunatic" && actor) {
    // The first night is not a night where the pretended Po chose no one
    // (Po r3104), and the Lunatic's own choice is only a report. A shown Demon
    // that acts on the first night makes the first-night pick its pretend
    // attack (Lunatic r3112, Pukka r3249); every first-night pick is reported.
    if (state.setup.lunaticShownId === "po" && at.number > 1)
      actor.used.poNoOne = targets.length === 0;
    if (targets[0] && (at.number > 1 || lunaticFirstNightPretendRule(state, step)))
      reportLunaticChoice(state, step, actor, targets, ports);
    return;
  }
  const returnedGodfatherCard = showsReturnedGodfatherCard(ports.rulesetVersion);
  if (
    role === "godfather" &&
    actor &&
    step.kind === "role" &&
    (at.number === 1 || (returnedGodfatherCard && step.noteKey === "note.bmr.godfatherOutsiders"))
  ) {
    // Shabaloth r3265 restores the Godfather's start-knowing information.
    // Glossary r3403 includes dead characters in play. Keep the revenge step
    // separate, and leave false information to the host when impaired.
    if (returnedGodfatherCard) {
      const note = godfatherOutsidersNote(state, ports.rulesetVersion);
      setStepNote(step, note.textKey, note.textVars, note.text);
    }
    if (
      queuesTokenReveals(ports.rulesetVersion) &&
      !isImpaired(state, actor.id, at) &&
      characterTokensOf(state, "outsider", returnedGodfatherCard).length
    ) {
      insertRevealStep(
        state,
        "godfather",
        actor,
        (Number(step.order) || 0) + 0.05,
        [],
        ports.rulesetVersion,
      );
    }
    return;
  }
  if (role === "courtier" && actor) {
    const roleId = options.roleId;
    // The once-per-game is spent only after a character is chosen (Courtier
    // r1797). An empty choice costs nothing.
    if (!roleId) return;
    actor.used.courtier = true;
    // Choosing the Goon character triggers the Goon before the Courtier's own
    // effect resolves, so the Courtier is drunk and the three-night drunk does
    // not land (Courtier r2968 example, Goon r2977).
    if (roleId === "goon") {
      const goon = orderedPlayers(state).find((player) => player.roleId === "goon" && player.alive);
      if (goon) applyGoonTrigger(state, goon, actor, at, step, ports);
    }
    if (isImpaired(state, actor.id, at)) {
      if (recordsStepChoice(ports.rulesetVersion)) {
        setStepNote(
          step,
          "note.bmr.courtierFailed",
          { role: roleId },
          "Выбран персонаж: " + roleLabel(roleId) + ". Способность не сработала.",
        );
      } else {
        setStepNote(
          step,
          "note.abilityFailed",
          null,
          "Способность не сработала: игрок отравлен или пьян.",
        );
      }
      return;
    }
    for (const player of orderedPlayers(state)) {
      if (player.roleId !== roleId) continue;
      state.effects.push({
        id: "eff-" + (state.effects.length + 1) + "-" + idSuffix(ports, 4),
        kind: "drunk",
        sourceId: actor.id,
        targetId: player.id,
        start: at,
        expires: { phase: "night", number: at.number + 3 },
        active: true,
      });
    }
    // The choice is a character: name it and every player it made drunk.
    const drunkNames = orderedPlayers(state)
      .filter((player) => player.roleId === roleId)
      .map((player) => player.name)
      .join(", ");
    if (recordsStepChoice(ports.rulesetVersion)) {
      setStepNote(
        step,
        "note.bmr.courtierChoice",
        { role: roleId, players: drunkNames || "—" },
        "Выбран персонаж: " + roleLabel(roleId) + ". Пьяны до заката: " + (drunkNames || "—") + ".",
      );
    }
    return;
  }
  if (role === "professor" && actor && targets[0]) {
    actor.used.professor = true;
    const target = playerById(state, targets[0]);
    if (
      !isImpaired(state, actor.id, at) &&
      target &&
      !target.alive &&
      roleTeam(target.roleId || "") === "townsfolk"
    ) {
      resurrectPlayer(state, target.id, { afterOrder: step.order || 0 }, ports);
    }
    return;
  }
  if (role === "assassin" && actor && targets[0]) {
    actor.used.assassin = true;
    // The protection bypass is not an exception to being drunk or poisoned.
    // The one exception is the Goon's granted drunk: r2977 says the Assassin's
    // victim (the Goon) still dies and the Goon still turns evil.
    const goonException = Boolean(step.goonImpaired && step.goonImpairedOnly);
    if (isImpaired(state, actor.id, at) && !goonException) {
      setStepNote(
        step,
        "note.abilityFailed",
        null,
        "Способность не сработала: игрок отравлен или пьян.",
      );
      return;
    }
    const target = playerById(state, targets[0]);
    if (target && target.alive) {
      kill(
        state,
        target.id,
        "ability",
        at,
        {
          demon: false,
          ability: "assassin",
          bmr: true,
          bypassProtection: true,
        },
        ports,
      );
    }
    return;
  }
  if (role === "moonchild" && actor && targets[0]) {
    const target = playerById(state, targets[0]);
    actor.used.moonchildResolved = true;
    // Moonchild r1783: the night resolution uses the Moonchild's state then,
    // not the state when they chose. A legacy save may still carry
    // `used.moonchildImpaired`; it is ignored so it cannot override this.
    const goonException = Boolean(step.goonImpaired && step.goonImpairedOnly);
    if (isImpaired(state, actor.id, at) && !goonException) {
      setStepNote(
        step,
        "note.abilityFailed",
        null,
        "Способность не сработала: игрок отравлен или пьян.",
      );
      return;
    }
    const chosenEvil = actor.used.moonchildTargetEvil;
    const wasGood =
      typeof chosenEvil === "boolean"
        ? !chosenEvil
        : target?.team === "good" || target?.team == null;
    if (target && target.alive && wasGood) {
      kill(state, target.id, "ability", at, { ability: "moonchild", bmr: true }, ports);
    }
    return;
  }
  if (role === "grandmother" && actor && step.noteKey === "note.bmr.grandmotherDeath") {
    addLog(
      state,
      {
        secret: true,
        kind: "night",
        title: "Бабушка умирает",
        detail: "Демон убил её внука.",
      },
      ports,
    );
  }
}

/** Records the Lunatic's choice on its own step, on the real Demon's, and its card. */
function reportLunaticChoice(
  state: GameState,
  step: NightStep,
  lunatic: Player,
  targets: string[],
  ports: CommandExecutionContext,
) {
  const demon = orderedPlayers(state).find((player) => roleTeam(player.roleId || "") === "demon");
  if (!demon) return;
  const chosen = targets
    .map((id) => playerById(state, id))
    .filter((player): player is Player => Boolean(player));
  const vars = {
    name: lunatic.name,
    target: chosen.map((player) => player.name).join(", ") || "—",
  };
  const text =
    "Безумец: " +
    lunatic.name +
    (chosen.length ? "; выбрал " + vars.target : "") +
    ". Сообщите это Демону.";
  // The report lives on the Lunatic step too: the Demon may not wake tonight
  // (a Zombuul after a death today, an Exorcist block), so a report attached
  // only to the Demon step would be lost (Lunatic r3112). A first-night step
  // keeps its Minion and bluff note: the Demon always wakes then, and the
  // Lunatic is not shown its own report.
  if (step.noteKey !== "note.bmr.lunaticFirst")
    setStepNote(step, "note.bmr.lunaticReport", vars, text);
  const demonStep = state.night.queue.find(
    (candidate) =>
      candidate.kind === "role" &&
      roleTeam(String(candidate.roleId)) === "demon" &&
      !candidate.done &&
      !candidate.skipped,
  );
  if (!demonStep) return;
  demonStep.noteKey = "note.bmr.lunaticReport";
  demonStep.noteVars = vars;
  demonStep.note = text;
  // Lunatic r3112: "Wake the real Demon, point at the Lunatic, show the Lunatic
  // token, and point at the players that the Lunatic chose." The card is its own
  // reveal step just before the wake; a blocked wake splices it out here, and a
  // wake removed by death splices it in pruneDeadSteps, so a role step never
  // carries a reveal payload.
  if (queuesTokenReveals(ports.rulesetVersion) && !demonStep.blocked) {
    // The card belongs to the Demon that actually wakes; with several living
    // Demons the first seat is not necessarily the one the host chose.
    const recipient = (demonStep.actorId && playerById(state, demonStep.actorId)) || demon;
    const card = insertRevealStep(
      state,
      "lunatic",
      recipient,
      (Number(demonStep.order) || 0) - 0.05,
      [lunatic.id, ...chosen.map((player) => player.id)],
      ports.rulesetVersion,
    );
    card.demonKey = demonStep.key;
  }
}

// The Goon's trigger resolves before the chooser's ability and is granted as a
// drunk sourced by that same player, so the chooser's own effects (including a
// poison or drunk aimed at the Goon) depend on it and stay inactive. That also
// keeps the effect graph acyclic. "Until dusk" is the next night, and the
// granted effect keeps its lifetime even if the chooser is impaired again.
type GoonTrigger = { goonId: string; actorId: string; alignment: "good" | "evil" | null };

function livingGoon(state: GameState): Player | null {
  return orderedPlayers(state).find((player) => player.roleId === "goon" && player.alive) || null;
}

function goonChosenThisNight(state: GameState, at: DeadAt): boolean {
  return state.effects.some(
    (effect) =>
      effect.bmr === "goon" &&
      effect.start &&
      effect.start.phase === "night" &&
      Number(effect.start.number) === at.number,
  );
}

/**
 * Makes the chooser drunk until dusk and turns the Goon to their alignment. The
 * trigger resolves before the chooser's ability, so an ability that would fire
 * later tonight does not fire at all.
 */
function applyGoonTrigger(
  state: GameState,
  goon: Player,
  actor: Player,
  at: DeadAt,
  step: NightStep,
  ports: CommandExecutionContext,
): boolean {
  // A drunk or poisoned Goon has no ability. A drunk or poisoned chooser still
  // chooses; their ability fails, but the Goon still changes alignment.
  if (isImpaired(state, goon.id, at)) return false;
  if (goonChosenThisNight(state, at)) return false;
  const wasImpaired = isImpaired(state, actor.id, at);
  const alignment = realTeamOf(actor);
  state.effects.push({
    id: "eff-goon-" + at.number + "-" + goon.id,
    kind: "drunk",
    bmr: "goon",
    sourceId: actor.id,
    targetId: actor.id,
    start: at,
    expires: { phase: "night", number: at.number + 1 },
    active: true,
    // The granted drunk keeps its printed lifetime even if its source is
    // impaired again or dies later.
    permanent: true,
  });
  const before = realTeamOf(goon);
  const staysEvil = goon.used?.goonFromEvil === true && alignment === "good";
  if (alignment && !staysEvil) goon.team = alignment;
  // Goon r3286: finish the selector's turn, then show only the new alignment.
  // A blocked change (e.g. the Pit-Hag jinx) or the same alignment gives no card.
  if (before !== realTeamOf(goon) && queuesGoonAlignmentReveal(ports.rulesetVersion)) {
    insertRevealStep(
      state,
      "goonalignment",
      goon,
      (Number(step.order) || 0) + 0.05,
      [],
      ports.rulesetVersion,
    );
  }
  step.goonImpaired = true;
  step.goonId = goon.id;
  // True when the Goon's drunk is the only impairment: the Assassin still
  // resolves its printed effect (Goon r2977: the Assassin's victim is the Goon).
  step.goonImpairedOnly = !wasImpaired;
  addLog(
    state,
    {
      secret: true,
      kind: "effect",
      title: "Наёмник выбран: " + actor.name,
      detail:
        actor.name +
        " пьян до заката. Наёмник " +
        (staysEvil
          ? "остаётся злым: его создала Яга из злого игрока."
          : "теперь " + (alignment === "evil" ? "злой" : "добрый") + "."),
      playerId: goon.id,
    },
    ports,
  );
  return true;
}

function goonTriggerFor(
  state: GameState,
  step: NightStep,
  targets: string[],
  at: DeadAt,
): GoonTrigger | null {
  if (step.kind !== "role" || !step.actorId || !step.roleId) return null;
  if (step.roleId === "goon" || NO_GOON_CHOICE[step.roleId]) return null;
  const actor = playerById(state, step.actorId);
  const goon = livingGoon(state);
  if (!actor || !goon || !targets.map(String).includes(goon.id)) return null;
  if (isImpaired(state, goon.id, at)) return null;
  if (goonChosenThisNight(state, at)) return null;
  return { goonId: goon.id, actorId: actor.id, alignment: realTeamOf(actor) };
}

/** True while the chosen targets would trigger the Goon on this step. */
export function bmrGoonWouldTrigger(state: GameState, step: NightStep, targets: string[]): boolean {
  return Boolean(goonTriggerFor(state, step, targets, nightAt(state)));
}

/**
 * Applies the Goon trigger before the chooser's ability resolves: the chooser
 * is drunk immediately, so their ability does not work tonight or the next day.
 */
export function applyBmrGoonTrigger(
  state: GameState,
  step: NightStep,
  targets: string[],
  ports: CommandExecutionContext = systemPorts,
): boolean {
  const at = currentAt(state);
  const trigger = goonTriggerFor(state, step, targets, at);
  if (!trigger) return false;
  const goon = playerById(state, trigger.goonId);
  const actor = playerById(state, trigger.actorId);
  if (!goon || !actor) return false;
  return applyGoonTrigger(state, goon, actor, at, step, ports);
}

export function bmrInfoForStep(
  state: GameState,
  step: NightStep,
  options: BmrInfoOptions = {},
  ports: CommandExecutionContext = systemPorts,
): InfoResult {
  const actor = step.actorId ? playerById(state, step.actorId) : null;
  const role = step.roleId;
  const at = nightAt(state);
  const targetIds = options.targetIds || step.targetIds || [];
  // The preview runs before completion, so the Goon trigger is still pending.
  // Treat it as impairment now so the false information matches the stored one.
  const impaired = Boolean(
    actor && (isImpaired(state, actor.id, at) || bmrGoonWouldTrigger(state, step, targetIds)),
  );
  const owned = moduleInfoForStep(
    state,
    role ? roleModule(role) : null,
    step,
    options,
    ports,
    impaired,
  );
  if (owned) return owned;
  if (role === "grandmother") {
    const target = targetIds[0] ? playerById(state, targetIds[0]) : null;
    return {
      kind: "character",
      roleId: target ? target.roleId : null,
      playerId: target ? target.id : null,
      impaired,
      needsChoice: impaired,
      options: impaired ? orderedPlayers(state).map((player) => player.roleId) : [],
    };
  }
  if (
    role === "godfather" &&
    step.kind === "role" &&
    (state.night.number === 1 || step.noteKey === "note.bmr.godfatherOutsiders")
  ) {
    return { kind: "note", ...godfatherOutsidersNote(state, ports.rulesetVersion) };
  }
  if (role === "lunatic") {
    if (state.night.number === 1) {
      const bluffIds = lunaticBluffIds(state, ports);
      const bluffs = bluffIds.map((id) => roleLabel(id));
      const minions = livingPlayers(state).filter(
        (player) => roleTeam(player.roleId || "") === "minion",
      ).length;
      return {
        kind: "note",
        textKey: "note.bmr.lunaticFirst",
        textVars: { minions, bluffs: bluffIds.join(", ") },
        text:
          "Покажите Безумцу " +
          minions +
          " указаний на Приспешников и 3 добрые роли (они могут быть и в игре): " +
          (bluffs.join(", ") || "—") +
          ".",
      };
    }
    return {
      kind: "note",
      textKey: "note.bmr.lunatic",
      text: "Безумец выбирает как Демон. Смертей нет; покажите выбор настоящему Демону.",
    };
  }
  if (role && DEMON_ROLES.has(role)) {
    const lunatic = livingLunatic(state);
    if (lunatic) {
      const choseTonight =
        Number(lunatic.used && lunatic.used.lunaticTargetNight) === nightAt(state).number;
      const target =
        choseTonight && lunatic.used && lunatic.used.lunaticTarget
          ? playerById(state, lunatic.used.lunaticTarget)
          : null;
      return {
        kind: "note",
        textKey: target ? "note.bmr.lunaticReport" : "note.bmr.lunaticReportNoTarget",
        textVars: target ? { name: lunatic.name, target: target.name } : { name: lunatic.name },
        text:
          "Безумец: " +
          lunatic.name +
          (target ? "; выбрал " + target.name : "") +
          ". Сообщите это Демону.",
      };
    }
  }
  if (role === "exorcist") {
    if (impaired) {
      return {
        kind: "note",
        textKey: "note.abilityFailed",
        text: "Способность не сработала: игрок отравлен или пьян.",
      };
    }
    const target = targetIds[0] ? playerById(state, targetIds[0]) : null;
    if (target && roleTeam(target.roleId || "") === "demon") {
      return {
        kind: "note",
        textKey: "note.exorcistBlocked",
        text: "Демон узнаёт Экзорциста и не просыпается этой ночью.",
      };
    }
    return {
      kind: "note",
      textKey: "note.bmr.exorcistMiss",
      text: "Цель не Демон: способность не сработала.",
    };
  }
  return { kind: "none" };
}

export function recordBmrOutcome(
  state: GameState,
  stepKey: string,
  options: BmrOptions = {},
  ports: CommandExecutionContext = systemPorts,
) {
  const guard = lifecycleGuard(state, "recordBmrOutcome");
  if (guard) return guard;
  const step = state.night.queue.find((candidate) => candidate.key === stepKey);
  if (!step || !step.bmr) return { ok: false, errorCode: "error.36", error: "Шаг не найден." };
  if (step.roleId === "pukka") {
    // The Pukka's deaths are resolved by the ability itself; outcome controls
    // must not add a second, host-computed death.
    return { ok: true, deaths: (step.result && step.result.deaths) || [], resurrected: null };
  }
  if (state.winner) return { ok: false, errorCode: "error.6", error: "Игра уже окончена." };
  const at = currentAt(state);
  const deathIds = Array.isArray(options.deathIds)
    ? options.deathIds.map(String).filter((id) => playerById(state, id))
    : [];
  const resurrectId = options.resurrectId || null;
  const actor = step.actorId ? playerById(state, step.actorId) : null;
  const chosenTargets = Array.isArray(step.targetIds) ? step.targetIds.map(String) : [];
  // An Exorcist-blocked Demon does not wake: only its regurgitation resolves.
  if (step.blocked && deathIds.length) {
    return {
      ok: false,
      errorCode: "error.52",
      error: "Демон не проснулся этой ночью: смерти невозможны.",
    };
  }
  const goonException = Boolean(
    step.goonImpaired &&
    step.goonImpairedOnly &&
    (step.roleId === "assassin" || step.roleId === "moonchild"),
  );
  if (step.goonImpaired && !goonException) {
    // The chooser was drunk as soon as it chose the Goon, so every target that
    // comes after the Goon does not die. Targets chosen before it still do
    // (Po r3104: "Only the Moonchild dies, because the Po became drunk when
    // they attacked the Goon").
    const goonIndex = chosenTargets.indexOf(String(step.goonId));
    const blocked = deathIds.filter((id) => {
      const index = chosenTargets.indexOf(id);
      return goonIndex < 0 || index < 0 || index >= goonIndex;
    });
    if (blocked.length) {
      return {
        ok: false,
        errorCode: "error.52",
        error: "Способность не сработала: Наёмник сделал игрока пьяным.",
      };
    }
  }
  // A drunk or poisoned ability that records deaths does nothing, so no marked
  // death may land. The Assassin, the Moonchild and the Professor check their
  // own impairment, and the Tinker's step is checked below.
  if (
    actor &&
    IMPAIRABLE_DEATH[String(step.roleId)] &&
    !goonException &&
    !step.goonImpaired &&
    isImpaired(state, actor.id, at)
  ) {
    return {
      ok: false,
      errorCode: "error.52",
      error: "Способность не сработала: игрок отравлен или пьян.",
    };
  }
  // The Moonchild's outcome path must spare an evil target just as the step
  // completion does: r1783 kills only when the chosen player is good.
  if (step.roleId === "moonchild" && deathIds.length) {
    const chosenEvil = actor?.used.moonchildTargetEvil;
    const illegal = deathIds.some((id) => {
      const target = playerById(state, id);
      const wasGood =
        typeof chosenEvil === "boolean"
          ? !chosenEvil
          : target?.team === "good" || target?.team == null;
      return !target || !wasGood;
    });
    if (illegal) {
      return {
        ok: false,
        errorCode: "error.51",
        error: "Лунный ребёнок убивает только добрую цель.",
      };
    }
  }
  // The Tinker chooses no one: the host decides whether the Tinker dies.
  const tinkerStep = step.roleId === "tinker";
  // A death must be one of the step's chosen targets and must not exceed the
  // ability's maximum (Shabaloth 2, Po 1 or 3, the others 1).
  if (deathIds.length && !tinkerStep) {
    if (!step.canKill) {
      return {
        ok: false,
        errorCode: "error.51",
        error: "Движок сам разрешает смерть этого шага.",
      };
    }
    if (!chosenTargets.length || deathIds.some((id) => !chosenTargets.includes(id))) {
      return {
        ok: false,
        errorCode: "error.51",
        error: "Смерть должна совпадать с выбранными целями.",
      };
    }
    const maximum = Number(step.maxTargets || 0);
    if (maximum && deathIds.length > maximum) {
      return {
        ok: false,
        errorCode: "error.51",
        error: "Смертей больше, чем позволяет способность.",
      };
    }
  }
  // Tinker r1782: "At any time, you may decide that the Tinker dies." The step
  // is the Tinker's own ability, so only the Tinker dies on it, and only while
  // the ability works, as by day (States r1039: "A drunk or poisoned player has
  // no ability"). A command recorded before this rule keeps the deaths it
  // marked.
  if (deathIds.length && tinkerStep && !marksAnyDeathOnTinkerStep(ports.rulesetVersion)) {
    if (deathIds.some((id) => id !== String(step.actorId))) {
      return {
        ok: false,
        errorCode: "error.51",
        error: "На шаге Механика может погибнуть только сам Механик.",
      };
    }
    if (actor && isImpaired(state, actor.id, at)) {
      return {
        ok: false,
        errorCode: "error.59",
        error: "Механик отравлен или пьян: способность не работает.",
      };
    }
  }
  if (resurrectId) {
    // Professor r1775 and Shabaloth r1790 are the Bad Moon Rising abilities
    // that bring a player back, so a step whose ability does not resurrect
    // brings no one back. A command recorded before this rule keeps the
    // resurrection it marked.
    if (!step.canResurrect && !resurrectsOnAnyStep(ports.rulesetVersion)) {
      return {
        ok: false,
        errorCode: "error.51",
        error: "Способность этого шага никого не возвращает.",
      };
    }
    const target = playerById(state, resurrectId);
    if (step.roleId === "professor") {
      // The step owns the ability: the outcome may only repeat the chosen
      // target, after the step completed under a working ability. The step
      // already resurrects that target, so a matching call is idempotent and
      // a second, different resurrection is rejected.
      const chosen = Array.isArray(step.targetIds) ? String(step.targetIds[0] ?? "") : "";
      const usable = Boolean(actor && actor.used && actor.used.professor);
      const unimpaired = actor ? !isImpaired(state, actor.id, at) : false;
      const alreadyAlive = Boolean(target && target.alive);
      const allowed = Boolean(
        step.done &&
        usable &&
        unimpaired &&
        chosen !== "" &&
        String(resurrectId) === chosen &&
        target &&
        (alreadyAlive || (!target.alive && roleTeam(target.roleId || "") === "townsfolk")),
      );
      if (!allowed) {
        return {
          ok: false,
          errorCode: "error.51",
          error: "Профессор может вернуть только выбранную цель.",
        };
      }
    }
    if (step.roleId === "shabaloth") {
      // "A dead player you chose last night": only the immediately preceding
      // night's chosen targets. A blocked night records no choices, so the
      // previous slot can be older than the current slot; read whichever
      // record belongs to the immediately preceding night.
      const used = (actor && actor.used) || {};
      const wantedNight = nightAt(state).number - 1;
      const previous = [
        Number(used.shabalothPreviousNight) === wantedNight ? used.shabalothPreviousTargets : null,
        Number(used.shabalothTargetsNight) === wantedNight ? used.shabalothTargets : null,
      ].flatMap((targets) => (Array.isArray(targets) ? targets.map(String) : []));
      if (!previous.includes(String(resurrectId))) {
        return {
          ok: false,
          errorCode: "error.51",
          error: "Шабало может поднять только цель прошлой ночи.",
        };
      }
    }
  }
  const demon = DEMON_ROLES.has(step.roleId || "");
  let resurrected = null;
  // The Shabaloth's regurgitation happens "just before waking the Shabaloth",
  // so the resurrected player's protection is already active for the new kills
  // (Shabaloth r1790).
  if (resurrectId && step.roleId === "shabaloth") {
    resurrected = resurrectPlayer(state, resurrectId, { afterOrder: step.order || 0 }, ports);
  }
  const deaths = [];
  // "They point at any two players, one at a time. In the order chosen, each
  // chosen player dies" (Shabaloth r3265, Po r3266). The outcome carries which
  // of the chosen players die; the order is always the order they were chosen
  // in, so a Tea Lady picked first stops protecting her neighbour for the
  // later death even when the host marks the deaths in another order. A step
  // that records a death without chosen targets (the Tinker) keeps its list.
  // A command recorded before either rule keeps the order its outcome marked.
  const orderedDeaths =
    chosenTargets.length &&
    (resolvesDeathsInChosenOrder(ports.rulesetVersion) ||
      requiresBmrKillingOutcome(ports.rulesetVersion))
      ? chosenTargets.filter((id) => deathIds.includes(id))
      : deathIds;
  for (const id of orderedDeaths) {
    const death = kill(
      state,
      id,
      "ability",
      at,
      {
        demon,
        ability: step.roleId || "",
        bmr: true,
        bypassProtection: step.roleId === "assassin",
      },
      ports,
    );
    if (death) deaths.push(death);
  }
  if (resurrectId && step.roleId !== "shabaloth") {
    resurrected = resurrectPlayer(state, resurrectId, { afterOrder: step.order || 0 }, ports);
  }
  if (step.roleId === "shabaloth" && chosenTargets.length) {
    if (actor) {
      actor.used = actor.used || {};
      actor.used.shabalothTargets = chosenTargets.slice();
      actor.used.shabalothTargetsNight = nightAt(state).number;
    }
  }
  appendBmrConditionalSteps(state, ports);
  checkWin(state, {}, ports);
  addLog(
    state,
    {
      secret: true,
      kind: "night",
      title: "Итог: " + roleLabel(step.roleId),
      detail: deaths.length
        ? "Погибли: " +
          deaths.map((death) => (playerById(state, death.playerId) || {}).name).join(", ") +
          "."
        : "Смертей нет.",
    },
    ports,
  );
  return { ok: true, deaths, resurrected };
}

/**
 * The printed target restriction for one Bad Moon Rising step. The counts are
 * checked by the night flow; this function owns "alive", "not yourself" and the
 * Grandmother's good Townsfolk/Outsider grandchild (r1768 Sailor, r1784
 * Chambermaid, r3013 Devil's Advocate, r1777 Grandmother).
 */
export function bmrTargetError(
  state: GameState,
  step: NightStep,
  targets: string[],
): string | null {
  const ids = targets.map(String);
  const role = step.roleId || "";
  if (ids.some((id) => !playerById(state, id))) return "Цель не найдена.";
  const deadId = ids.find((id) => !registersAlive(playerById(state, id)!));
  if (deadId && ALIVE_TARGET_ROLES[role]) return "Цель должна быть жива.";
  if (role === "chambermaid") {
    if (ids.length === 2 && ids[0] === ids[1]) return "Нужны два разных игрока.";
    if (step.actorId && ids.includes(step.actorId)) return "Нельзя выбрать себя.";
    if (deadId) return "Обе цели должны быть живы.";
  }
  if (role === "grandmother" && ids.length === 1) {
    const team = roleTeam(playerById(state, ids[0]!)!.roleId || "");
    if (team !== "townsfolk" && team !== "outsider")
      return "Внук должен быть добрым Горожанином или Изгоем.";
  }
  return null;
}

/**
 * The Professor's printed target restriction, "choose a dead player" (r3298).
 * A player is dead to the Professor as soon as they do not register alive, so
 * a Zombuul that faked its first death is a legal choice that resurrects
 * nobody. The table and the night flow share this predicate so they cannot
 * drift.
 */
export function professorTargetLegal(player: Player | null | undefined): boolean {
  return !registersAlive(player);
}

/**
 * Brings a dead player back. The resurrected player regains every ability,
 * including a used once-per-game one, and wakes later tonight if their step is
 * still to come (Shabaloth r1790: "The regurgitated player regains their
 * ability, even a 'once per game' ability already used ... They wake later
 * tonight if they normally would").
 */
export function resurrectPlayer(
  state: GameState,
  playerId: string,
  { afterOrder = Infinity }: { afterOrder?: number } = {},
  ports: CommandExecutionContext = systemPorts,
): Player | null {
  const player = playerById(state, playerId);
  if (!player || player.alive) return null;
  player.alive = true;
  player.deadAt = null;
  player.registeredDead = false;
  player.voteToken = true;
  if (player.used) {
    for (const flag of RESTORED_ON_RESURRECTION) delete player.used[flag];
  }
  restoreResurrectedSteps(state, player, afterOrder, ports);
  addLog(
    state,
    {
      secret: true,
      kind: "death",
      title: player.name + " возвращается",
      detail: "Роль: " + roleLabel(player.roleId) + ".",
      playerId: player.id,
      consequence: "revived",
    },
    ports,
  );
  return player;
}

/**
 * Re-opens the resurrected player's wake when it is still to come tonight. A
 * "first night only" or "start knowing" ability wakes at once, as soon as the
 * reviving step goes to sleep (Professor r3298: "they immediately wake to use
 * it again, as soon as the Professor goes to sleep"); a step that already
 * passed does not, and every other role keeps its printed slot (Shabaloth
 * r3265: "They wake later tonight if they normally would").
 */
function restoreResurrectedSteps(
  state: GameState,
  player: Player,
  afterOrder: number,
  ports: CommandExecutionContext,
) {
  const roleId = player.roleId;
  if (!roleId) return;
  const night = nightAt(state).number;
  const sequence = nightSequence(night, "bmr");
  const slot = sequence.indexOf(roleId);
  if (slot < 0 || slot <= afterOrder) return;
  const queue = state.night.queue;
  const pruned = queue.find(
    (step) =>
      step.kind === "role" &&
      step.actorId === player.id &&
      (step.done || step.skipped) &&
      step.noteKey !== "note.bmr.grandmotherDeath",
  );
  if (pruned) {
    pruned.done = false;
    pruned.skipped = false;
    pruned.completedAt = null;
    pruned.note = null;
    pruned.noteKey = null;
    pruned.noteVars = null;
    return;
  }
  if (!wakesResurrectedKnowing(ports.rulesetVersion)) {
    // A journal recorded before the wake change kept the revived player's step
    // at the printed slot, so replay must place it there again.
    if (queue.some((step) => step.kind === "role" && step.actorId === player.id)) return;
    const declared = roleModule(roleId);
    const declaration =
      night === 1 || roleId === "grandmother"
        ? firstNightStepOf(declared)
        : otherNightStepOf(declared);
    if (!declaration) return;
    if (declaration.actor) {
      const holder = declaration.actor(state, night);
      if (holder?.id !== player.id) return;
    } else if (!player.alive) {
      return;
    }
    insertStepInto(queue, makeBmrStep(state, slot, roleId, player, { ...declaration }));
    return;
  }
  if (queue.some((step) => step.kind === "role" && step.actorId === player.id)) {
    // A start-knowing role prints a second sentence too: the Godfather also
    // kills when an Outsider died today (Godfather r3279). That printed step
    // may already be queued, so the information is added beside it rather than
    // skipped. Every other role keeps the guard: its normal wake is not
    // duplicated.
    if (START_KNOWING[roleId] !== true) return;
  }
  const declared = roleModule(roleId);
  const startKnowing = START_KNOWING[roleId] === true;
  const declaration =
    night === 1 || startKnowing ? firstNightStepOf(declared) : otherNightStepOf(declared);
  if (!declaration) return;

  const restore = (spec: NightStepSpec, order: number) => {
    if (
      queue.some(
        (step) =>
          step.kind === "role" &&
          step.actorId === player.id &&
          step.roleId === roleId &&
          step.infoKind === (spec.infoKind || "none") &&
          step.targetMode === (spec.target || "none"),
      )
    )
      return;
    if (spec.actor) {
      const holder = spec.actor(state, night);
      if (holder?.id !== player.id) return;
    } else if (!player.alive) {
      return;
    }
    const step = makeBmrStep(state, order, roleId, player, { ...spec });
    if (roleId === "godfather" && (spec.infoKind || "none") === "note") {
      const note = godfatherOutsidersNote(state, ports.rulesetVersion);
      setStepNote(step, note.textKey, note.textVars, note.text);
    }
    insertStepInto(queue, step);
  };
  restore(declaration, startKnowing ? afterOrder + 0.1 : slot);
  if (startKnowing && night !== 1) {
    const printed = otherNightStepOf(declared);
    // Only a printed wake that qualifies for this holder tonight is restored;
    // the Grandmother's death note declares no actor and never is.
    if (printed?.actor) restore(printed, slot);
  }
}

export function bmrDemonHasLunatic(state: GameState): boolean {
  return Boolean(livingLunatic(state));
}
