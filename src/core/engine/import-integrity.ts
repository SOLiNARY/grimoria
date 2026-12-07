import type { GameState } from "../model/types.ts";
import { canonicalState } from "./command-state.ts";
import { RULESET_VERSION, SV_COMMAND_CONTRACTS_RULESET_VERSION } from "./command-versions.ts";
import { replay } from "./replay.ts";

const NON_REPRODUCING = "The journal does not reproduce the saved state.";
const AMBIGUOUS_DRAFT =
  "Черновой журнал tb-bmr-snv-2026-12-06.11 имеет два несовместимых значения: " +
  "контракты команд #630 и объединённые правила #629. Этот журнал не воспроизводится " +
  "под выбранным значением .11. Исходный файл не изменён. Новые партии используют " +
  RULESET_VERSION +
  ".";

/**
 * Proves that a state's journal rebuilds it. A journal with entries but no base
 * can never be proved, so an adopted state with one is rejected.
 */
export function journalIntegrity(state: GameState): string | null {
  const journal = state.journal;
  if (!journal) return null;
  const ambiguous = (journal.entries || []).some(
    (entry) => entry.rulesetVersion === SV_COMMAND_CONTRACTS_RULESET_VERSION,
  );
  const failure = ambiguous ? AMBIGUOUS_DRAFT : NON_REPRODUCING;
  if (!journal.base) {
    return journal.entries.length > 0 ? failure : null;
  }
  const replayed = replay(journal);
  if (!replayed.ok) return ambiguous ? AMBIGUOUS_DRAFT : replayed.error;
  if (JSON.stringify(canonicalState(replayed.state)) !== JSON.stringify(canonicalState(state))) {
    return failure;
  }
  return null;
}
