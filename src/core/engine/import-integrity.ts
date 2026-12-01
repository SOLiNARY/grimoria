import type { GameState } from "../model/types.ts";
import { canonicalState } from "./command-state.ts";
import { replay } from "./replay.ts";

const NON_REPRODUCING = "The journal does not reproduce the saved state.";

/**
 * Proves that a state's journal rebuilds it. A journal with entries but no base
 * can never be proved, so an adopted state with one is rejected.
 */
export function journalIntegrity(state: GameState): string | null {
  const journal = state.journal;
  if (!journal) return null;
  if (!journal.base) {
    return journal.entries.length > 0 ? NON_REPRODUCING : null;
  }
  const replayed = replay(journal);
  if (!replayed.ok) return replayed.error;
  if (JSON.stringify(canonicalState(replayed.state)) !== JSON.stringify(canonicalState(state))) {
    return NON_REPRODUCING;
  }
  return null;
}
