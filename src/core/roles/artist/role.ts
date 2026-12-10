import type { RoleModule } from "../types.ts";

export const role = {
  id: "artist",
  capabilities: [
    {
      kind: "day-action",
      action: "artist-question",
      resolve({ spent, question, answer }) {
        if (spent)
          return { ok: false, errorCode: "error.60", error: "Художник уже задал свой вопрос." };
        const text = String(question ?? "").trim();
        if (!text) return { ok: false, errorCode: "error.61", error: "Запишите вопрос Художника." };
        if (answer !== "yes" && answer !== "no" && answer !== "unknown")
          return {
            ok: false,
            errorCode: "error.61",
            error: "Ответ ведущего: «да», «нет» или «не знаю».",
          };
        return { ok: true, question: text, answer };
      },
    },
  ],
} satisfies RoleModule;
