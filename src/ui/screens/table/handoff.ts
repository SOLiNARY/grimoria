import { barberPromptProjection, tableProjection } from "../../../application/read-models/table.ts";
import type { GameState } from "../../../core/model/types.ts";
import { handoffSession } from "../player-projection.ts";
import { cardRoleId } from "./helpers.ts";

export type PrivateOverlay = "player" | "info" | "grimoire" | "reveal" | "bluffs" | "barberPrompt";

export function correctionContext(state: GameState): string {
  return JSON.stringify([
    handoffSession(state),
    state.order.map((id) => {
      const player = state.players[id];
      return [id, player?.name, player?.roleId, player?.shownRoleId];
    }),
  ]);
}

export function privateContext(
  state: GameState,
  kind: PrivateOverlay,
  key: string | null,
): string | null {
  const session = handoffSession(state);
  // A manual reveal is a conversation aid, not a night step: only another game,
  // a phase change or a winner replaces the card the recipient is reading.
  if (kind === "reveal") {
    return JSON.stringify([session, state.phase, Boolean(state.winner)]);
  }
  // The bluffs card freezes the list exactly as the Demon learns it: another
  // game, a phase change, a winner or a redrawn list replaces the card.
  if (kind === "bluffs") {
    const bluffs = state.bluffs?.length ? state.bluffs : state.setup.bluffs;
    return JSON.stringify([session, state.phase, Boolean(state.winner), bluffs]);
  }
  // The Barber invitation belongs to the pending swap: a declared swap, a
  // decline or any change of the acting Demon closes it, so the change cards
  // that follow a real swap are never replaced or duplicated.
  if (kind === "barberPrompt") {
    const prompt = barberPromptProjection(state);
    return prompt && prompt.stepKey === key
      ? JSON.stringify([
          session,
          state.phase,
          Boolean(state.winner),
          prompt.stepKey,
          prompt.demonId,
          prompt.seats.map((player) => player.id),
        ])
      : null;
  }
  if (kind === "player") {
    const player = key ? state.players[key] : null;
    const role = cardRoleId(player);
    return player && role && state.order.includes(player.id)
      ? JSON.stringify([
          session,
          state.phase,
          Boolean(state.winner),
          player.id,
          player.name,
          state.order.indexOf(player.id),
          player.seat,
          player.roleId,
          role,
        ])
      : null;
  }
  const { step, pendingDemonChange } = tableProjection(state);
  if (state.phase !== "night" || state.winner || pendingDemonChange || !step || step.key !== key)
    return null;
  if (kind === "grimoire" && step.roleId !== "spy") return null;
  return JSON.stringify([
    session,
    state.night.number,
    step,
    state.order,
    state.players,
    state.effects,
    state.setup,
    state.bluffs,
    state.herringId,
  ]);
}
