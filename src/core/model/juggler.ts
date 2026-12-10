import { hasAbility, orderedPlayers } from "./state.ts";
import type { GameState, Juggler } from "./types.ts";

/** Before per-holder ledgers, a report used the first living holder in seat order. */
export function latestJugglerHolderId(state: GameState): string | null {
  if (state.juggler?.holderId) return state.juggler.holderId;
  if (!state.juggler || Object.keys(state.jugglers || {}).length) return null;
  const holders = orderedPlayers(state).filter((player) => hasAbility(player, "juggler"));
  if (state.juggler.day < state.day.number) {
    const answered = holders.find((player) => player.used.juggler);
    if (answered) return answered.id;
  }
  return holders.find((player) => player.alive)?.id ?? null;
}

export function jugglerRecordFor(state: GameState, holderId: string): Juggler | null {
  // A redeal clears the latest record, even in old saves that retained the per-seat map.
  if (!state.juggler) return null;
  return (
    state.jugglers?.[holderId] ?? (latestJugglerHolderId(state) === holderId ? state.juggler : null)
  );
}
