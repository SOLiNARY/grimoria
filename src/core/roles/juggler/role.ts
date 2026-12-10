import { jugglerRecordFor } from "../../model/juggler.ts";
import type { JugglerGuess } from "../../model/types.ts";
import { stillWakes } from "../sv-common.ts";
import type { RoleModule } from "../types.ts";

export const role = {
  id: "juggler",
  capabilities: [
    {
      kind: "day-action",
      action: "juggler-guess",
      canGuess({ day, storedDay, firstDay }) {
        return (storedDay == null || day === storedDay) && (firstDay == null || day <= firstDay);
      },
      resolve({ guesses, player, hasRole }) {
        if (!Array.isArray(guesses))
          return { ok: false, errorCode: "error.39", error: "Передайте список догадок Жонглёра." };
        if (guesses.length > 5)
          return {
            ok: false,
            errorCode: "error.39",
            error: "Можно угадать не больше пяти игроков.",
          };
        const clean: JugglerGuess[] = [];
        let correct = 0;
        for (const guess of guesses) {
          const target = player(String(guess.playerId));
          if (!target) return { ok: false, errorCode: "error.31", error: "Цель не найдена." };
          if (!hasRole(guess.roleId))
            return { ok: false, errorCode: "error.2", error: "Выберите роль из сценария." };
          clean.push({ playerId: target.id, roleId: guess.roleId });
          // Juggler r3347: place a CORRECT reminder for each match when it is guessed.
          if (target.roleId === guess.roleId) correct += 1;
        }
        return { ok: true, guesses: clean, correct };
      },
    },
    {
      kind: "night-step",
      timing: "other",
      step: {
        target: "none",
        infoKind: "number",
        // Juggler r3347: the count follows the holder's own first guessing day.
        actor(state, night, candidate, context) {
          if (!candidate || !stillWakes(state, candidate)) return null;
          if (candidate.used?.juggler) return null;
          const scoped = context?.perHolderJugglerDays ?? true;
          if (scoped && context?.gainedThisNight) return null;
          const record = scoped ? jugglerRecordFor(state, candidate.id) : state.juggler;
          return record?.day === night - 1 ? candidate : null;
        },
      },
    },
  ],
} satisfies RoleModule;
