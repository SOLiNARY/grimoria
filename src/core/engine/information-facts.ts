// The engine's facts for one information ability. Extracted from
// `information.ts` so an engine path that decorates an answer in place (the
// Sects & Violets answer factory) can hand a role module the same context
// without importing the dispatcher and closing a cycle.
import type { DeadAt, GameState, Player, RoleId } from "../model/types.ts";

import { ALL_ROLES, roleTeam } from "../model/rules.ts";
import { playerById, realTeamOf, executionDeathForDay, registersAlive } from "../model/state.ts";

import { aliveNeighbors } from "./context.ts";
import { excludesOnlyOwnMathematicianMark, readsRegisteredLife } from "./command-versions.ts";
import { isImpaired } from "./effects.ts";
import type { InformationContext } from "../roles/ability.ts";
import { CURRENT_WAKE_RULES, wokeTonight } from "../roles/wake-facts.ts";
import type { WakeRules } from "../roles/wake-facts.ts";
import { countsDeclinedWake } from "./command-versions.ts";

export type Registrations = Record<string, string>;

// Registration is an ability (Spy r3118, Recluse r3007): a drunk or poisoned
// registrant has no ability, so the override never reaches an information path.
function registrationApplies(state: GameState, player: Player | null): boolean {
  return player ? !isImpaired(state, player.id) : false;
}

export function alignmentOf(
  state: GameState,
  player: Player | null,
  registrations: Registrations = {},
): "good" | "evil" | null {
  if (!player) return null;
  const override = registrationApplies(state, player) ? registrations[player.id] : undefined;
  if (override === "good" || override === "evil") return override;
  return realTeamOf(player) === "evil" ? "evil" : "good";
}

export function registersAsDemon(
  state: GameState,
  player: Player | null,
  registrations: Registrations = {},
): boolean {
  if (!player) return false;
  if (roleTeam(player.roleId || "") === "demon") return true;
  if (player.roleId === "recluse") {
    return registrationApplies(state, player) && registrations[player.id] === "demon";
  }
  return false;
}

export function registersAsTownsfolk(
  state: GameState,
  player: Player | null,
  registrations: Registrations = {},
): boolean {
  if (!player) return false;
  if (roleTeam(player.roleId || "") === "townsfolk") return true;
  return (
    player.roleId === "spy" &&
    registrationApplies(state, player) &&
    registrations[player.id] === "townsfolk"
  );
}

export function registersAsMinion(
  state: GameState,
  player: Player | null,
  registrations: Registrations = {},
): boolean {
  if (!player) return false;
  if (roleTeam(player.roleId || "") === "minion") return true;
  return (
    player.roleId === "recluse" &&
    registrationApplies(state, player) &&
    registrations[player.id] === "minion"
  );
}

export function registersAsOutsider(
  state: GameState,
  player: Player | null,
  registrations: Registrations = {},
): boolean {
  if (!player) return false;
  if (roleTeam(player.roleId || "") === "outsider") return true;
  return (
    player.roleId === "spy" &&
    registrationApplies(state, player) &&
    registrations[player.id] === "outsider"
  );
}

export function characterChoices(
  state: GameState,
  targetId: string,
  actorImpaired: boolean = false,
): RoleId[] {
  if (actorImpaired) return ALL_ROLES.slice();
  const player = playerById(state, targetId);
  if (!player) return [];
  // A drunk or poisoned Spy or Recluse has no registration to show.
  if (isImpaired(state, targetId)) return [player.roleId as RoleId];
  if (player.roleId === "recluse") {
    return [player.roleId].concat(
      ALL_ROLES.filter((id) => roleTeam(id) === "minion" || roleTeam(id) === "demon"),
    );
  }
  if (player.roleId === "spy") {
    return [player.roleId].concat(
      ALL_ROLES.filter((id) => roleTeam(id) === "townsfolk" || roleTeam(id) === "outsider"),
    );
  }
  return [player.roleId as RoleId];
}

// Mathematician r3153: the count is the number of characters carrying an
// ABNORMAL reminder since the last Mathematician wake. The Storyteller marks
// each abnormal working; the engine only counts and never infers the cause.
// The step clears the ledger, so the interval is exactly the live marks.
export function abnormalCount(state: GameState, exceptPlayerId?: string): number {
  const ids = new Set<string>();
  for (const mark of state.abnormal || []) {
    if (!mark || !mark.playerId || mark.playerId === exceptPlayerId) continue;
    ids.add(mark.playerId);
  }
  return ids.size;
}

function executedOn(state: GameState, dayNumber: number): InformationContext["executedToday"] {
  const death = executionDeathForDay(state, dayNumber);
  return death ? { playerId: death.playerId, roleId: death.roleId } : null;
}

// Flowergirl r2907 and Town Crier r3145: the day that just ended, read by the
// next night. Aggregate totals and token markers omit voter and nominator
// identities, so their presence never answers from a partial ledger.
export function votesOn(state: GameState, dayNumber: number): InformationContext["votesToday"] {
  const day = state.lastDay;
  if (
    !day ||
    typeof day.number !== "number" ||
    !Array.isArray(day.nominations) ||
    day.number !== dayNumber ||
    day.voteCounts !== undefined
  ) {
    return null;
  }
  return {
    // Flowergirl r2907: the Demon voters recorded at vote time, so a later
    // character change neither hides the original Demon nor adds a new one.
    demonVoted: day.nominations.some((nomination) => {
      if (Array.isArray(nomination.demonVoters)) return nomination.demonVoters.length > 0;
      return (nomination.votes || []).some((id) => {
        const voter = playerById(state, String(id));
        return Boolean(voter && roleTeam(voter.roleId || "") === "demon");
      });
    }),
    // Town Crier r3145: whether the nominator was a Minion when they nominated.
    minionNominated: day.nominations.some((nomination) => {
      if (typeof nomination.minionNomination === "boolean") return nomination.minionNomination;
      const nominator = playerById(state, nomination.nominatorId);
      return Boolean(nominator && roleTeam(nominator.roleId || "") === "minion");
    }),
  };
}

/** The read-only facts an information capability resolves from. */
export function informationFacts(
  state: GameState,
  query: {
    actorId: string;
    infoKind: string;
    targetIds: readonly string[];
    registrations: Registrations;
    impaired: boolean;
    at: DeadAt;
    /** The validated Evil Twin pair, when the caller's engine path has one. */
    twins?: InformationContext["twins"];
    /** The ruleset the command was recorded under. */
    version?: string | undefined;
    /**
     * The recorded ruleset version, when a command supplies one. The wake set
     * reads a declined optional step from it, so an old journal's Chambermaid
     * answer replays exactly as recorded.
     */
    rulesetVersion?: string | undefined;
  },
): InformationContext {
  const { registrations } = query;
  const wakeRules: WakeRules =
    query.rulesetVersion === undefined
      ? CURRENT_WAKE_RULES
      : { countsDeclined: countsDeclinedWake(query.rulesetVersion) };
  return {
    actorId: query.actorId,
    infoKind: query.infoKind,
    targetIds: query.targetIds,
    impaired: query.impaired,
    at: query.at,
    seatIds: state.order.slice(),
    isAlive: (playerId) =>
      readsRegisteredLife(query.version)
        ? registersAlive(playerById(state, playerId))
        : Boolean(playerById(state, playerId)?.alive),
    abnormalCount: abnormalCount(
      state,
      query.infoKind === "mathematician" && excludesOnlyOwnMathematicianMark(query.rulesetVersion)
        ? query.actorId
        : undefined,
    ),
    wokeTonight: (playerId: string) => wokeTonight(state, playerId, wakeRules),
    aliveNeighborIds: (playerId) => aliveNeighbors(state, playerId),
    registeredTeamOf: (playerId) => alignmentOf(state, playerById(state, playerId), registrations),
    // Recluse r3007 and Spy r3118: a sober and healthy Recluse might register
    // as evil and a sober and healthy Spy as good, whatever the host has
    // chosen for this step so far.
    mayRegisterAs: (playerId, team) => {
      const player = playerById(state, playerId);
      if (alignmentOf(state, player) === team) return true;
      return Boolean(
        player &&
        player.roleId === (team === "evil" ? "recluse" : "spy") &&
        registrationApplies(state, player),
      );
    },
    registersAsDemon: (playerId) =>
      registersAsDemon(state, playerById(state, playerId), registrations),
    // The setup secret first, then the top-level field, as before the move.
    redHerringId:
      (state.setup && state.setup.herringId ? state.setup.herringId : state.herringId) ?? null,
    // Undertaker r3115: the death by execution of the day that just ended.
    executedToday: executedOn(state, query.at.number - 1),
    // The Flowergirl and Town Crier read the votes of the day that just ended.
    votesToday: votesOn(state, query.at.number - 1),
    twins: query.twins ?? null,
    // The seat's own character and, for a sober and healthy Spy or Recluse,
    // the characters it might register as, whatever the acting player's state.
    mayRegisterAsCharacters: (playerId) => characterChoices(state, playerId),
    actualRoleOf: (playerId) => playerById(state, playerId)?.roleId ?? null,
    hasPlayer: (playerId) => playerById(state, playerId) != null,
  };
}
