// One private reveal is an ordered sequence shown to one recipient. A manual
// placard is a conversation aid that writes no state; a rule-driven reveal
// names the night step that produces it, and that step is its only record.
import type { Alignment, GameState, NightStep, Player, RoleId } from "./types.ts";
import { roleTeam } from "./rules.ts";
import { characterTokensOf, playerById, realTeamOf } from "./state.ts";

export type PlacardId =
  | "this-demon"
  | "your-minions"
  | "not-in-play"
  | "selected-you"
  | "player-is"
  | "you-are"
  | "use-ability"
  | "make-choice"
  | "voted-today";

export const PLACARDS: readonly PlacardId[] = [
  "this-demon",
  "your-minions",
  "not-in-play",
  "selected-you",
  "player-is",
  "you-are",
  "use-ability",
  "make-choice",
  "voted-today",
];

export type RevealPart =
  | { readonly kind: "placard"; readonly placard: PlacardId }
  | { readonly kind: "role"; readonly roleId: RoleId }
  | { readonly kind: "player"; readonly playerId: string }
  | { readonly kind: "alignment"; readonly alignment: Alignment };

export type RevealSource =
  | { readonly kind: "manual" }
  | { readonly kind: "step"; readonly stepKey: string };

export interface PrivateReveal {
  readonly recipientId: string | null;
  readonly source: RevealSource;
  readonly parts: readonly RevealPart[];
}

export type RevealStepKind =
  | "youare"
  | "rolechange"
  | "exorcist"
  | "cerenovus"
  | "godfather"
  | "eviltwin"
  | "lunatic"
  | "goonalignment";

/** The change reveals a dead actor still sees: the rules wake the changed player. */
const CHANGE_REVEALS: readonly string[] = ["youare", "rolechange"];

const REVEAL_STEPS: readonly string[] = [
  ...CHANGE_REVEALS,
  "exorcist",
  "cerenovus",
  "godfather",
  "eviltwin",
  "lunatic",
  "goonalignment",
];

/** Whether a step is the reveal of a character or alignment change. */
export function isChangeReveal(step: NightStep): boolean {
  return CHANGE_REVEALS.includes(String(step.system));
}

/** Whether a system step is one of the rule-driven private reveals. */
export function isRevealStep(step: NightStep): boolean {
  return REVEAL_STEPS.includes(String(step.system));
}

/**
 * The reveal a rule-driven step shows its actor. Each source has its own
 * pinned sequence:
 * - Snake Charmer r2905: YOU ARE, the new alignment, YOU ARE, the new character.
 * - Fang Gu r2974: YOU ARE, the Fang Gu token, YOU ARE, thumbs-down.
 * - Barber r1757 and Pit-Hag r2998: YOU ARE, the new character.
 * - Imp r3116 and Scarlet Woman r3117: YOU ARE, the Demon token.
 * - Exorcist r2973: THIS CHARACTER SELECTED YOU, the Exorcist token, the seat.
 * - Cerenovus r3048: THIS CHARACTER SELECTED YOU, the Cerenovus token, the
 *   character the player must be mad about.
 * - Godfather r2394: the character tokens of all Outsiders in play.
 * - Evil Twin r3101: the other twin's seat, then that player's character token.
 * - Goon r3286: just the new alignment.
 * - Lunatic r3112: the Lunatic's seat, the Lunatic token, the picked players.
 */
export function stepReveal(state: GameState, step: NightStep): PrivateReveal | null {
  if (!step.actorId) return null;
  const player = playerById(state, step.actorId);
  if (!player) return null;
  const source: RevealSource = { kind: "step", stepKey: step.key };
  // A card frozen on its step is shown from that step, whether the step is a
  // reveal of its own or the role step that addresses the card to a player.
  if (step.revealParts?.length) {
    return { recipientId: player.id, source, parts: step.revealParts as readonly RevealPart[] };
  }
  if (!player.roleId) return null;
  return derivedReveal(state, step, player, source);
}

/**
 * The parts a reveal shows, computed from the state at the moment its source
 * resolved. The engine freezes this list on the step so the card cannot drift.
 */
export function revealPartsFor(
  state: GameState,
  step: NightStep,
  player: Player,
  includeDeadOutsiders = false,
): RevealPart[] | null {
  const source: RevealSource = { kind: "step", stepKey: step.key };
  const parts = derivedReveal(state, step, player, source, includeDeadOutsiders)?.parts;
  return parts ? [...parts] : null;
}

/** The parts an older step without a frozen payload still derives. */
function derivedReveal(
  state: GameState,
  step: NightStep,
  player: Player,
  source: RevealSource,
  includeDeadOutsiders = false,
): PrivateReveal | null {
  const roleId = player.roleId;
  const youAre: RevealPart = { kind: "placard", placard: "you-are" };
  if (!roleId) return null;
  const role: RevealPart = { kind: "role", roleId };
  if (step.system === "rolechange") {
    return { recipientId: player.id, source, parts: [youAre, role] };
  }
  if (step.system === "demonchange") {
    return { recipientId: player.id, source, parts: [youAre, role] };
  }
  if (step.system === "youare") {
    const alignment = realTeamOf(player);
    if (!alignment) return null;
    // The Fang Gu jump is the only reveal that changes a player into a Fang Gu
    // from an Outsider; its pinned sequence puts the character before the
    // alignment.
    if (roleId === "fanggu" && roleTeam(player.changedFrom || "") === "outsider") {
      return {
        recipientId: player.id,
        source,
        parts: [youAre, role, youAre, { kind: "alignment", alignment }],
      };
    }
    return {
      recipientId: player.id,
      source,
      parts: [youAre, { kind: "alignment", alignment }, youAre, role],
    };
  }
  if (step.system === "goonalignment") {
    const alignment = realTeamOf(player);
    return alignment
      ? { recipientId: player.id, source, parts: [{ kind: "alignment", alignment }] }
      : null;
  }
  if (step.system === "exorcist") {
    const exorcistId = step.targetIds?.[0] ? String(step.targetIds[0]) : null;
    if (!exorcistId || !playerById(state, exorcistId)) return null;
    return {
      recipientId: player.id,
      source,
      parts: [
        { kind: "placard", placard: "selected-you" },
        { kind: "role", roleId: "exorcist" },
        { kind: "player", playerId: exorcistId },
      ],
    };
  }
  if (step.system === "cerenovus") {
    const mad = madnessForStep(state, player.id);
    if (!mad) return null;
    return {
      recipientId: player.id,
      source,
      parts: [
        { kind: "placard", placard: "selected-you" },
        { kind: "role", roleId: "cerenovus" },
        { kind: "role", roleId: mad },
      ],
    };
  }
  if (step.system === "godfather") {
    const outsiders = characterTokensOf(state, "outsider", includeDeadOutsiders);
    if (!outsiders.length) return null;
    return {
      recipientId: player.id,
      source,
      parts: outsiders.map((outsider) => ({ kind: "role", roleId: outsider }) as RevealPart),
    };
  }
  if (step.system === "eviltwin") {
    const partner = step.targetIds?.[0] ? playerById(state, String(step.targetIds[0])) : null;
    if (!partner || !partner.roleId) return null;
    return {
      recipientId: player.id,
      source,
      parts: [
        { kind: "player", playerId: partner.id },
        { kind: "role", roleId: partner.roleId },
      ],
    };
  }
  if (step.system === "lunatic") {
    const ids = (step.targetIds || []).map(String);
    const lunatic = ids[0] ? playerById(state, ids[0]) : null;
    if (!lunatic) return null;
    const picked = ids
      .slice(1)
      .map((id) => playerById(state, id))
      .filter((target): target is NonNullable<typeof target> => Boolean(target));
    return {
      recipientId: player.id,
      source,
      parts: [
        { kind: "player", playerId: lunatic.id },
        { kind: "role", roleId: "lunatic" },
        ...picked.map((target) => ({ kind: "player", playerId: target.id }) as RevealPart),
      ],
    };
  }
  return null;
}

/**
 * The character the Cerenovus forbade: the madness token it placed on this
 * player. A correction that removed the token removes the card, because the
 * pinned reveal names the token the Storyteller actually placed.
 */
function madnessForStep(state: GameState, playerId: string): RoleId | null {
  const roles = state.effects
    .filter(
      (effect) =>
        effect.kind === "madness" &&
        effect.madness === "cerenovus" &&
        effect.targetId === playerId &&
        effect.active !== false &&
        typeof effect.roleId === "string",
    )
    .map((effect) => effect.roleId as RoleId);
  return roles[roles.length - 1] ?? null;
}
