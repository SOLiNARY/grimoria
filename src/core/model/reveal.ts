// One private reveal is an ordered sequence shown to one recipient. A manual
// placard is a conversation aid that writes no state; a rule-driven reveal
// names the night step that produces it, and that step is its only record.
import type { Alignment, RoleId } from "./types.ts";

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
