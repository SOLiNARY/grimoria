import type { SavantTruth } from "../../model/types.ts";
import type { SavantInformationContext } from "../ability.ts";
import type { RoleModule } from "../types.ts";

// Savant r3356 and Vortox r3316. A working Vortox takes precedence over impairment.
function truthChoices({ impaired, vortox }: SavantInformationContext): SavantTruth[] {
  if (vortox) return ["neither"];
  return impaired ? ["first", "second", "both", "neither"] : ["first", "second"];
}

export const role = {
  id: "savant",
  capabilities: [
    {
      kind: "day-action",
      action: "savant-visit",
      truthChoices,
      resolve(context) {
        if (context.visitedToday)
          return {
            ok: false,
            errorCode: "error.69",
            error: "Савант уже посещал ведущего в этот день.",
          };
        const first = String(context.statements?.[0] ?? "").trim();
        const second = String(context.statements?.[1] ?? "").trim();
        if (!first || !second)
          return { ok: false, errorCode: "error.70", error: "Запишите два утверждения Саванта." };
        if (first === second)
          return { ok: false, errorCode: "error.70", error: "Два утверждения должны различаться." };
        const truth = truthChoices(context).find((choice) => choice === context.truth);
        if (!truth)
          return {
            ok: false,
            errorCode: "error.71",
            error:
              "Одно утверждение истинно, другое ложно; при отравлении ведущий может выбрать иначе, а Вортокс делает оба ложными.",
          };
        return { ok: true, statements: [first, second], truth };
      },
    },
  ],
} satisfies RoleModule;
