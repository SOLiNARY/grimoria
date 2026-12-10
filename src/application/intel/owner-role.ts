import { roleTeam } from "../../core/model/rules.ts";
import type { IntelEntry, Notebook } from "./model.ts";

export interface OwnerRole {
  role: string;
  ids: string[];
  privateToken: true;
  couldBeImp?: boolean;
  alignment?: "good" | "evil";
}

type Moment = [round: number, step: number];
const beforeImp = 0,
  afterImp = 1,
  daytime = 2;
function order(a: Moment, b: Moment): number {
  return a[0] - b[0] || a[1] - b[1];
}

function comparedAt(e: IntelEntry, executionVictim: boolean): Moment {
  if (executionVictim && e.kind === "night" && e.role === "undertaker")
    return [e.round - 1, daytime];
  if (e.kind === "day" && e.role === "dawn") return [e.round, afterImp];
  if (e.kind !== "night") return [e.round, daytime];
  return [e.round, ["imp", "monk", "poisoner"].includes(e.role) ? beforeImp : afterImp];
}

export function ownerRoleTimeline(
  book: Notebook,
  publicDeath?: (e: IntelEntry) => number | undefined,
): (event: IntelEntry, executionVictim?: boolean) => OwnerRole {
  const { token, self } = book;
  const starting = (e?: IntelEntry): OwnerRole => ({
    role: token,
    ids: e ? [e.id] : [],
    privateToken: true,
  });
  if (roleTeam(token) !== "minion" && token !== "recluse") return () => starting();

  const scarlet = token === "scarletwoman";
  const earliest: Moment = scarlet ? [1, daytime] : [2, afterImp];
  const dated = book.entries.toSorted(
    (a, b) => (a.recordedRound ?? a.round) - (b.recordedRound ?? b.round),
  );
  const deaths = dated.filter((e) => publicDeath?.(e) === self);
  const death = deaths[0];
  // A player killed at night cannot also receive the Imp's star-pass that night.
  const lastAlive: Moment | undefined = death && [
    death.round,
    death.role === "dawn" ? beforeImp : daytime,
  ];
  const actions = dated.filter(
    (e) => e.kind === "night" && e.source === "observed" && e.actor === self,
  );
  const attacks = actions.filter((e) => e.role === "imp").sort((a, b) => a.round - b.round);
  const originals = actions.filter((e) => e.role === token).sort((a, b) => b.round - a.round);
  const attack = attacks[0],
    original = originals[0];
  // A non-Scarlet successor received the role during a prior Imp turn. A
  // Scarlet Woman could have inherited later, during the day before the attack.
  const latest: Moment | undefined =
    attack && (scarlet ? [attack.round, beforeImp] : [attack.round - 1, afterImp]);
  const beforeChange: Moment | undefined = original && [original.round, beforeImp];
  const wakes = new Set(actions.map((e) => [e.round, e.role].join("/")));
  const choices = new Set(actions.map((e) => [e.round, e.role, ...e.targets].join("/")));
  const inconsistent =
    wakes.size !== choices.size ||
    (latest && order(latest, earliest) < 0) ||
    (attack && original && original.round >= attack.round) ||
    (death && actions.some((e) => e.round > death.round)) ||
    deaths.some(
      (e) => e.round !== death!.round || (e.role === "dawn") !== (death!.role === "dawn"),
    );
  return (event, executionVictim = false) => {
    const at = comparedAt(event, executionVictim);
    if (order(at, earliest) < 0) return starting();
    if (!inconsistent) {
      if (lastAlive && order(lastAlive, earliest) < 0) return starting(death);
      if (beforeChange && order(at, beforeChange) <= 0) return starting(original);
      if (original && death?.role === "dawn" && death.round === original.round)
        return { role: token, ids: [original.id, death.id], privateToken: true };
      if (latest && order(at, latest) >= 0)
        return {
          role: "imp",
          ids: [attack!.id],
          privateToken: true,
          ...(token === "recluse" ? { alignment: "good" } : {}),
        };
    }
    return { ...starting(), couldBeImp: true };
  };
}
