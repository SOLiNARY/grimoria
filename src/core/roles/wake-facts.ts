import type { GameState } from "../model/types.ts";

// Roles printed as a choice or a consequence but with no wake of their own.
// The Chambermaid counts characters who woke to use an ability, so these steps
// never count even when the host opens them to mark a death or a choice.
export const NOT_A_WAKE: Readonly<Record<string, true>> = {
  gossip: true,
  tinker: true,
  moonchild: true,
  barber: true,
  sweetheart: true,
  klutz: true,
};

/**
 * How the wake set reads a step the host skipped. The engine decides from the
 * recorded ruleset version and hands the answer in, so this module stays
 * independent of the engine.
 */
export type WakeRules = {
  /** Whether an optional step the actor declined still counts as a wake. */
  readonly countsDeclined: boolean;
};

export const CURRENT_WAKE_RULES: WakeRules = { countsDeclined: true };

/** True when the player has a step tonight that woke them for their ability. */
export function wokeTonight(
  state: GameState,
  playerId: string,
  rules: WakeRules = CURRENT_WAKE_RULES,
): boolean {
  return state.night.queue.some((step) => {
    if (step.kind !== "role" || step.actorId !== playerId) return false;
    if (step.blocked) return false;
    if (NOT_A_WAKE[step.roleId || ""]) return false;
    if (step.noteKey === "note.bmr.grandmotherDeath") return false;
    // A step still ahead of the Chambermaid is a scheduled wake and counts
    // (the Mathematician jinx, JINX-CHAMBERMAID-01).
    if (!step.skipped) return true;
    if (!rules.countsDeclined) return false;
    // The code cannot tell a host decline from any other host skip: both leave
    // an optional step with note.skipped or note.skippedNone. What it enforces:
    // an optional step the host left unused counts as a wake (Chambermaid
    // r3310: the Assassin woke and did not use the ability, so the answer is 1),
    // while a skipped mandatory step or any step skipped because the actor died
    // does not.
    return step.optional === true && step.noteKey !== "note.actorDied";
  });
}
