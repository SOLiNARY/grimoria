import type { IntelEntry, Notebook } from "./model.ts";

export type PoisonBasis = "choice" | "witness" | "constraint" | "read" | "claim";
type Source = number | "setup";
interface Proof {
  sources: Source[];
  basis: PoisonBasis;
}
export interface ComparisonProof extends Proof {
  basis: "constraint" | "witness" | "claim";
  ids: string[];
}
export interface PoisonCandidate {
  actor: number;
  basis: PoisonBasis;
  independent: number;
  jointSources: number[][];
  evidenceIds: string[];
}
export interface PoisonNight {
  round: number;
  leaders: number[];
  candidates: PoisonCandidate[];
}

export interface PoisonLead {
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
  // Confirming the nominator is a Townsfolk still leaves the nominee's
  // Virgin identity unconfirmed. The witness is context for this claim.
  if (affected.kind === "day" && affected.role === "virgin" && affected.result === "nothing")
    return "claim";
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
  proofs: Map<string, Proof>;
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

function addProof(s: Support, proof: Proof) {
  if (proof.basis === "claim") return;
  const key = JSON.stringify(proof.sources.toSorted());
  const previous = s.proofs.get(key);
  if (!previous || priority[proof.basis] > priority[previous.basis]) s.proofs.set(key, proof);
}

function score(proofs: Proof[]): number[] {
  return [
    proofs.filter((p) => p.basis === "choice").length,
    proofs.filter((p) => p.basis === "witness" || p.basis === "constraint").length,
    proofs.filter((p) => p.basis === "read").length,
  ];
}

function strongestDisjoint(proofs: Proof[]): Proof[] {
  // Only hard numeric comparisons can have several premises. These draw
  // from at most four seats in Trouble Brewing. Readers stay singletons.
  const joint = proofs.filter((p) => p.sources.length > 1);
  const singles = proofs.filter((p) => p.sources.length === 1);
  let best = singles;
  let bestScore = score(best);
  function search(start: number, chosen: Proof[], used: Set<Source>) {
    for (let i = start; i < joint.length; i++) {
      const proof = joint[i]!;
      if (proof.sources.some((s) => used.has(s))) continue;
      const next = [...chosen, proof];
      const taken = new Set([...used, ...proof.sources]);
      const available = [...next, ...singles.filter((p) => !taken.has(p.sources[0]!))];
      const value = score(available);
      if (compare(value, bestScore) < 0) {
        best = available;
        bestScore = value;
      }
      search(i + 1, next, taken);
    }
  }
  search(0, [], new Set());
  return best;
}

function summarize(s: Support) {
  const independent = strongestDisjoint([...s.proofs.values()]);
  const basis =
    independent.toSorted((a, b) => priority[b.basis] - priority[a.basis])[0]?.basis ?? "claim";
  const candidate: PoisonCandidate = {
    actor: s.actor,
    basis,
    independent: independent.length,
    jointSources: independent
      .filter((p) => p.sources.length > 1)
      .map((p) => p.sources.filter((s) => typeof s === "number")),
    evidenceIds: [...s.records.values()].map((e) => e.id),
  };
  return { candidate, score: score(independent) };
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
  leads: Record<string, PoisonLead[]>,
  comparisons: ReadonlyMap<string, ComparisonProof[]> = new Map(),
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
        proofs: new Map(),
      };
      seats.set(lead.actor, s);
      remember(s, affected);
      const groups = comparisons.get(id) ?? [];
      for (const group of groups) addProof(s, group);
      const groupedIds = new Set(groups.flatMap((g) => g.ids));
      for (const ref of lead.clueIds) {
        if (ref === id) continue;
        const other = byId.get(ref);
        if (!other || other.kind === "note" || other.kind === "guess") continue;
        remember(s, other);
        const basis = supportBasis(book, affected, other);
        // Keep every premise linked, but only score the whole comparison.
        // An actual private Poisoner choice is separately direct evidence.
        if (groupedIds.has(ref) && basis !== "choice") continue;
        // A person repeating a claim or giving a second reading cannot
        // independently corroborate their own disputed result.
        if (other.actor !== lead.actor || basis === "witness" || basis === "choice")
          addProof(s, { sources: [other.actor], basis });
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
