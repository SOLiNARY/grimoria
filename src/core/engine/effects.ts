import type { DeadAt, Effect, EffectGraphResult, GameState } from "../model/types.ts";

type Graph = EffectGraphResult;

// Trouble Brewing domain: effects. No DOM or persistence.

import { hasAbility, playerById, registersAlive } from "../model/state.ts";
import { effectGraph } from "../model/effect-graph.ts";
import { systemPorts, type CommandExecutionContext } from "../model/ports.ts";

import { requiresTwoGoodNeighbours } from "./command-versions.ts";
import { currentAt, cycleOf } from "./context.ts";
import { minionRetainsAbility } from "./retention.ts";
import { requiresSourceCharacter } from "./command-versions.ts";

export function effectActive(
  state: GameState,
  effect: Effect,
  at: DeadAt = currentAt(state),
  graph: Graph | null = null,
  version?: string,
): boolean {
  if (!effect || effect.active === false) return false;
  if (effect.start && cycleOf(at) < cycleOf(effect.start)) return false;
  if (effect.expires && cycleOf(at) >= cycleOf(effect.expires)) return false;
  if (effect.kind === "role-change") return true;
  // The Cerenovus's madness is a persistent ability effect: it stops while the
  // source is drunk, poisoned or dead, and resumes when the source is healthy
  // again (States r1039). A Vigormortis-retained Minion keeps it (r3015).

  const resolved = graph || effectGraph(state, at);
  if (!resolved.ok) return false;
  if (effect.kind === "drunk") return resolved.activeDrunk.has(effect.id);
  if (effect.kind === "poison") return resolved.activePoison.has(effect.id);

  const source = effect.sourceId == null ? null : playerById(state, effect.sourceId);
  if (!source) return false;
  // Vigormortis r3015 explicitly preserves a killed Witch's curse and a killed
  // Cerenovus's madness.
  if (
    !source.alive &&
    !(
      (effect.kind === "witch" || effect.kind === "madness") &&
      minionRetainsAbility(state, source.id)
    )
  )
    return false;
  // The ability belongs to the character, so a source who no longer holds it
  // owns no curse and no madness (States r1039, Glossary r3403). The
  // Vigormortis retention above is the one exception: the dead Minion still
  // holds the character it was killed with.
  if (requiresSourceCharacter(version)) {
    if (effect.kind === "witch" && !hasAbility(source, "witch")) return false;
    if (
      effect.kind === "madness" &&
      effect.madness === "cerenovus" &&
      !hasAbility(source, "cerenovus")
    )
      return false;
  }
  return !resolved.impaired.has(String(source.id));
}

export function activeEffects(
  state: GameState,
  kind: string | null,
  at: DeadAt = currentAt(state),
  version?: string,
): Effect[] {
  const graph = effectGraph(state, at);
  return state.effects.filter(
    (effect) => (!kind || effect.kind === kind) && effectActive(state, effect, at, graph, version),
  );
}

export function isImpaired(
  state: GameState,
  playerId: string,
  at: DeadAt = currentAt(state),
): boolean {
  if (!playerById(state, playerId)) return false;
  const graph = effectGraph(state, at);
  return graph.ok && graph.impaired.has(String(playerId));
}

export function protectionFor(
  state: GameState,
  targetId: string,
  at: DeadAt = currentAt(state),
): Effect | null {
  return (
    activeEffects(state, "protected", at).find((effect) => effect.targetId === targetId) || null
  );
}

export function soldierSafe(
  state: GameState,
  playerId: string,
  at: DeadAt = currentAt(state),
): boolean {
  const player = playerById(state, playerId);
  return Boolean(player && player.roleId === "soldier" && !isImpaired(state, playerId, at));
}

export function mayorRedirects(
  state: GameState,
  playerId: string,
  at: DeadAt = currentAt(state),
): boolean {
  const player = playerById(state, playerId);
  return Boolean(player && player.roleId === "mayor" && !isImpaired(state, playerId, at));
}

export function butlerMaster(
  state: GameState,
  playerId: string,
  at: DeadAt = currentAt(state),
): string | null {
  const player = playerById(state, playerId);
  if (!player || player.roleId !== "butler" || isImpaired(state, playerId, at)) return null;
  const effect = activeEffects(state, "butler", at).find(
    (candidate) => candidate.sourceId === playerId,
  );
  return effect ? effect.targetId : null;
}

// ---------------------------------------------------------------------------
// Registration choices. Only Spy and Recluse can change how they register.

// ---------------------------------------------------------------------------
// Bad Moon Rising protection and drunk effects

/**
 * How the Innkeeper's safety is stored: a protection the death path tells
 * from the Monk's by its marker, because it holds against every ability, not
 * only the Demon (Innkeeper r3160).
 */
export const SAFE_EFFECT = { kind: "protected", bmr: "innkeeper" } as const;

/**
 * How the engine stores the Devil's Advocate's protection: its own kind, with
 * the day whose execution it covers (Devil's Advocate r2594: "if executed
 * tomorrow, they don't die"). The execution check reads both.
 */
export const SURVIVES_EXECUTION_EFFECT = { kind: "devilsadvocate", withDay: true } as const;

/**
 * Whether the ability of the seat named as the source gave the effect. The
 * Goon's drunkenness names its chooser as the source but is the Goon's own
 * (Goon r2977).
 */
export function givenBy(effect: Effect, playerId: string): boolean {
  return effect.sourceId === playerId && effect.bmr !== "goon";
}

export function bmrDrunkEffect(
  state: GameState,
  playerId: string,
  at: DeadAt = currentAt(state),
): Effect | null {
  return (
    state.effects.find(
      (effect) =>
        effect.kind === "drunk" && effect.targetId === playerId && effectActive(state, effect, at),
    ) || null
  );
}

// The Tea Lady's neighbours are the nearest living players on each side of
// her seat, not necessarily the adjacent seats: dead players are skipped. Both
// sides must find two different players; with a single living neighbour (or a
// registered-dead Zombuul on one side) there is no pair to protect.
function neighbourPair(state: GameState, playerId: string, version: string | undefined): string[] {
  const ids = (state.order || []).map(String);
  const seat = ids.indexOf(String(playerId));
  if (seat === -1) return [];
  const nearest = (direction: number): string | null => {
    for (let step = 1; step < ids.length; step += 1) {
      const id = ids[(seat + direction * step + ids.length * step) % ids.length]!;
      const player = playerById(state, id);
      if (player && registersAlive(player)) return id;
    }
    return null;
  };
  const before = nearest(-1);
  const after = nearest(1);
  if (!requiresTwoGoodNeighbours(version)) {
    // Recorded before the fix: a lone surviving neighbour was the pair.
    return [...new Set([before, after].filter((id) => id !== null))];
  }
  if (before === null || after === null || before === after) return [];
  return [before, after];
}

function teaLadyProtects(
  state: GameState,
  targetId: string,
  at: DeadAt,
  version: string | undefined,
): string | null {
  if (
    !state.script ||
    !Array.isArray(state.script.roles) ||
    !state.script.roles.includes("tealady")
  )
    return null;
  const players = Object.values(state.players || {});
  const teaLady = players.find(
    (player) => player.roleId === "tealady" && player.alive && !isImpaired(state, player.id, at),
  );
  if (!teaLady) return null;
  const neighbours = neighbourPair(state, teaLady.id, version);
  if (!neighbours.includes(String(targetId))) return null;
  // A drunk or poisoned neighbour still counts as good: only their alignment
  // matters for the Tea Lady. The Tea Lady herself must not be impaired.
  const bothGood = neighbours.every((id) => {
    const player = playerById(state, id);
    return player !== null && registersAlive(player) && player.team === "good";
  });
  if (!bothGood) return null;
  return "tea-lady";
}

export function bmrCannotDie(
  state: GameState,
  playerId: string,
  at: DeadAt = currentAt(state),
  context: { cause?: string; bypassProtection?: boolean; demonAttack?: boolean } = {},
  ports: CommandExecutionContext = systemPorts,
): string | null {
  const player = playerById(state, playerId);
  if (!player) return null;
  const cause = context.cause || "";
  const bypass = context.bypassProtection === true;
  const demonAttack = context.demonAttack === true;
  const sober = !isImpaired(state, playerId, at);
  // Devil's Advocate r2594 Example 2: a protected Zombuul executed today does
  // not die and does not flip its life token. The execution protection resolves
  // before the Zombuul's own first-death replacement.
  if (cause === "execution") {
    const advocate = state.effects.find(
      (effect) =>
        effect.kind === SURVIVES_EXECUTION_EFFECT.kind &&
        effect.targetId === playerId &&
        effectActive(state, effect, at) &&
        effect.day === at.number,
    );
    if (advocate) return "devilsadvocate";
  }
  // Innkeeper r3160: "they can't die tonight". Its safety is a prevention
  // before the Zombuul's first-death replacement; the Assassin bypasses it.
  if (!bypass) {
    const innkeeper = state.effects.find(
      (effect) =>
        effect.kind === SAFE_EFFECT.kind &&
        effect.targetId === playerId &&
        effectActive(state, effect, at) &&
        effect.bmr === SAFE_EFFECT.bmr &&
        (cause === "demon" || cause === "ability"),
    );
    if (innkeeper) return "innkeeper";
  }
  // The Zombuul's first death is replaced, not prevented, so even an Assassin
  // cannot take it while the ability works. Every other protection is bypassed
  // by the Assassin.
  if (player.roleId === "zombuul" && sober && !(player.used && player.used.zombuul))
    return "zombuul";
  if (bypass) return null;
  if (
    player.roleId === "soldier" &&
    sober &&
    (cause === "demon" || (cause === "ability" && demonAttack))
  )
    return "soldier";
  // Sailor r1768: "You can't die." The sober Sailor survives any cause,
  // including an execution; only a bypassing ability (the Assassin) kills.
  if (player.roleId === "sailor" && sober) return "sailor";
  if (teaLadyProtects(state, playerId, at, ports.rulesetVersion)) return "tea-lady";
  // Fool r2636: the ability is spent only when it was the reason the death was
  // prevented, so the Tea Lady and Innkeeper protections resolve first.
  if (player.roleId === "fool" && sober && !(player.used && player.used.fool)) return "fool";
  return null;
}
