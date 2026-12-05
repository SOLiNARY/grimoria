// One private reveal is an ordered sequence shown to one recipient. A manual
// placard is a conversation aid that writes no state; a rule-driven reveal
// names the night step that produces it, and that step is its only record.
import type { Alignment, GameState, NightStep, RoleId } from "./types.ts";
import { roleTeam } from "./rules.ts";
import { playerById, realTeamOf } from "./state.ts";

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

export type RevealStepKind = "youare" | "rolechange";

/**
 * The reveal a rule-driven step shows its actor. Each source has its own
 * pinned sequence:
 * - Snake Charmer r2905: YOU ARE, the new alignment, YOU ARE, the new character.
 * - Fang Gu r2974: YOU ARE, the Fang Gu token, YOU ARE, thumbs-down.
 * - Barber r1757 and Pit-Hag r2998: YOU ARE, the new character.
 * - Imp r3116 and Scarlet Woman r3117: YOU ARE, the Demon token.
 */
export function stepReveal(state: GameState, step: NightStep): PrivateReveal | null {
  if (!step.actorId) return null;
  const player = playerById(state, step.actorId);
  if (!player || !player.roleId) return null;
  const roleId = player.roleId;
  const source: RevealSource = { kind: "step", stepKey: step.key };
  const youAre: RevealPart = { kind: "placard", placard: "you-are" };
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
  return null;
}
