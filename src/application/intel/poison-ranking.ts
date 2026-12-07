import type { IntelEntry, Notebook } from "./model.ts";

export type PoisonConstraint = "setup" | "token" | "tokenWithClaim";
export type PoisonBasis = "choice" | "witness" | "constraint" | "read" | "claim";
export interface PoisonCandidate {
  actor: number;
  basis: PoisonBasis;
  independent: number;
  evidenceIds: string[];
}
export interface PoisonNight {
  round: number;
  leaders: number[];
  candidates: PoisonCandidate[];
}

interface Lead {
  round: number;
  actor: number;
  clueIds: string[];
}

const priority = { choice: 4, witness: 3, constraint: 3, read: 2, claim: 1 };
const characterReads = new Set(["ravenkeeper", "undertaker"]);

// Entry ids identify notes. This key identifies what actually happened,
// including when the two selected players were named in the opposite order.
function observationKey(e: IntelEntry): string {
  return JSON.stringify([
    e.kind,
    e.actor,
    e.role,
    e.round,
    e.result,
    e.targets.toSorted((a, b) => a - b),
  ]);
}

function supportBasis(book: Notebook, affected: IntelEntry, supporting: IntelEntry): PoisonBasis {
  if (
    book.token === "poisoner" &&
    supporting.source === "observed" &&
    supporting.kind === "night" &&
    supporting.role === "poisoner" &&
    supporting.actor === book.self &&
    supporting.round === affected.round &&
    supporting.targets[0] === affected.actor
  )
    return "choice";
  if (supporting.kind === "day" && supporting.source === "observed") return "witness";
  // Another player's night result can be used simply as their role claim.
  // Count it as a corroborating read only when it actually reads the same seat.
  if (
    affected.kind === "night" &&
    characterReads.has(affected.role) &&
    supporting.kind === "night" &&
    characterReads.has(supporting.role) &&
    supporting.targets[0] !== undefined &&
    supporting.targets[0] === affected.targets[0] &&
    supporting.actor !== affected.actor &&
    supporting.actor !== affected.targets[0]
  )
    return "read";
  return "claim";
}

interface Support {
  actor: number;
  records: Map<string, IntelEntry>;
  sources: Map<number | "setup", PoisonBasis>;
}

function remember(support: Support, e: IntelEntry) {
  const key = observationKey(e);
  const previous = support.records.get(key);
  if (
    !previous ||
    (previous.source === "reported" && e.source === "observed") ||
    (e.source === previous.source &&
      (e.recordedRound ?? e.round) < (previous.recordedRound ?? previous.round))
  )
    support.records.set(key, e);
}

function addBasis(s: Support, source: number | "setup", basis: PoisonBasis) {
  const previous = s.sources.get(source);
  if (!previous || priority[basis] > priority[previous]) s.sources.set(source, basis);
}

function summarize(s: Support) {
  const evidence = [...s.sources.values()];
  // Required role claims may be joint premises for a single contradiction.
  // Extra unchecked declarations alone never break a tie.
  const score = [
    evidence.filter((b) => b === "choice").length,
    evidence.filter((b) => b === "witness" || b === "constraint").length,
    evidence.filter((b) => b === "read").length,
  ];
  const basis = evidence.toSorted((a, b) => priority[b] - priority[a])[0] ?? "claim";
  const candidate: PoisonCandidate = {
    actor: s.actor,
    basis,
    independent: evidence.filter((b) => b !== "claim").length,
    evidenceIds: [...s.records.values()].map((e) => e.id),
  };
  return { candidate, score };
}

function compare(left: number[], right: number[]): number {
  for (const [i, value] of left.entries()) {
    const diff = right[i]! - value;
    if (diff) return diff;
  }
  return 0;
}

export function rankPoison(
  book: Notebook,
  leads: Record<string, Lead[]>,
  constraints: ReadonlyMap<string, PoisonConstraint> = new Map(),
): Record<number, PoisonNight> {
  const byId = new Map(book.entries.map((e) => [e.id, e]));
  const nights = new Map<number, Map<number, Support>>();
  for (const [id, items] of Object.entries(leads)) {
    const affected = byId.get(id);
    if (!affected) continue;
    for (const lead of items) {
      if (lead.actor !== affected.actor || lead.round !== affected.round) continue;
      const seats = nights.get(lead.round) ?? new Map<number, Support>();
      nights.set(lead.round, seats);
      const s = seats.get(lead.actor) ?? {
        actor: lead.actor,
        records: new Map(),
        sources: new Map(),
      };
      seats.set(lead.actor, s);
      remember(s, affected);
      const constraint = constraints.get(id);
      if (constraint === "setup") addBasis(s, "setup", "constraint");
      if (constraint === "token") addBasis(s, book.self, "constraint");
      if (constraint === "tokenWithClaim") addBasis(s, book.self, "claim");
      for (const ref of lead.clueIds) {
        if (ref === id) continue;
        const other = byId.get(ref);
        if (!other || other.kind === "note" || other.kind === "guess") continue;
        remember(s, other);
        const basis = supportBasis(book, affected, other);
        // A person repeating a claim or giving a second reading cannot
        // independently corroborate their own disputed result.
        if (other.actor !== lead.actor || basis === "witness" || basis === "choice")
          addBasis(s, other.actor, basis);
      }
    }
  }
  const ranked: Record<number, PoisonNight> = {};
  for (const [round, supports] of nights) {
    const rows = [...supports.values()]
      .map(summarize)
      .sort((a, b) => compare(a.score, b.score) || a.candidate.actor - b.candidate.actor);
    const best = rows[0]!.score;
    ranked[round] = {
      round,
      leaders: rows.filter((r) => compare(r.score, best) === 0).map((r) => r.candidate.actor),
      candidates: rows.map((r) => r.candidate),
    };
  }
  return ranked;
}
