import { compositionFor, isEvilRole, roleTeam } from "../../core/model/rules.ts";
import {
  rankPoison,
  type ComparisonProof,
  type PoisonLead,
  type PoisonNight,
} from "./poison-ranking.ts";
import type { IntelEntry, Notebook } from "./model.ts";
import { ownerRoleTimeline } from "./owner-role.ts";

export type IntelClue = { key: string; ids: string[] };
type Status = "good" | "evil" | "conflict" | "open";
type SeatEvidence = { status: Status; clues: IntelClue[]; claimedRole?: string };
type Evidence = {
  seats: SeatEvidence[];
  poison: Record<string, PoisonLead[]>;
  poisonNights: Record<number, PoisonNight>;
};
type Claim = {
  role: string;
  ids: string[];
  privateToken?: boolean;
  couldBeImp?: boolean;
  alignment?: "good" | "evil";
};

const pairReads = new Set(["washerwoman", "librarian", "investigator"]);
const directReads = new Set(["undertaker", "ravenkeeper"]);
const infoRoles = new Set([...pairReads, ...directReads, "empath", "chef", "fortuneteller"]);

function registersAs(claimed: string, seen: string): boolean {
  if (claimed === seen) return true;
  if (claimed === "spy") return !isEvilRole(seen);
  if (claimed === "recluse") return isEvilRole(seen);
  return seen === "drunk" && roleTeam(claimed) === "townsfolk";
}

function fitsReading(claim: Claim, seen: string): boolean {
  return registersAs(claim.role, seen) || (claim.couldBeImp === true && seen === "imp");
}

function byAbilityRound(a: IntelEntry, b: IntelEntry): number {
  return a.round - b.round || (a.recordedRound ?? a.round) - (b.recordedRound ?? b.round);
}

function reportedClaim(book: Notebook, seat: number, round: number, exclude: string): Claim {
  // A later good-character claim can describe an earlier reading. An Imp or Minion
  // claim from another round cannot pin a character across Demon succession.
  const claims = book.entries.filter(
    (e) =>
      (e.kind === "claim" || e.kind === "night") && e.actor === seat && e.role && e.id !== exclude,
  );
  const ordered = claims.toSorted(byAbilityRound);
  const atRound = ordered.filter((e) => e.round <= round);
  const candidate = atRound.at(-1) ?? ordered[0];
  if (!candidate || (candidate.round !== round && isEvilRole(candidate.role)))
    return { role: "", ids: [] };
  let first = candidate;
  for (const entry of atRound.toReversed()) {
    if (
      entry.role !== candidate.role ||
      (isEvilRole(entry.role) && entry.round !== candidate.round)
    )
      break;
    first = entry;
  }
  return { role: candidate.role, ids: [first.id] };
}

function evilRange(claim: Claim): [number, number] {
  if (!claim.role || claim.role === "spy" || claim.role === "recluse") return [0, 1];
  const evil = claim.alignment ? claim.alignment === "evil" : isEvilRole(claim.role);
  return evil ? [1, 1] : [0, 0];
}

function outsideCount(result: number, registrations: Claim[], chef: boolean): boolean {
  const ranges = registrations.map(evilRange);
  let min = 0;
  let max = 0;
  for (const [i, [lo, hi]] of ranges.entries()) {
    const next = ranges[(i + 1) % ranges.length]!;
    min += chef ? lo * next[0] : lo;
    max += chef ? hi * next[1] : hi;
  }
  return result < min || result > max;
}

function numericProofsFor(
  result: number,
  fixed: Claim[],
  audience: number[],
  chef: boolean,
  beyondSetup: boolean,
): ComparisonProof[] {
  const proofs: ComparisonProof[] = beyondSetup
    ? [{ sources: ["setup"], basis: "constraint", ids: [] }]
    : [];
  if (!outsideCount(result, fixed, chef)) return proofs;
  // The shown token, a witnessed Virgin, Slayer and day-one Demon are the
  // only fixed registrations. Find every minimal sufficient subset of them.
  const facts = fixed.flatMap((fact, i) => {
    const [lo, hi] = evilRange(fact);
    return lo === hi ? [{ fact, i }] : [];
  });
  const sufficient: number[] = [];
  for (let mask = 1; mask < 2 ** facts.length; mask++) {
    if (sufficient.some((other) => (other & mask) === other)) continue;
    const group = facts.filter((_, i) => (mask & (1 << i)) !== 0);
    const registrations = fixed.map((): Claim => ({ role: "", ids: [] }));
    for (const { fact, i } of group) registrations[i] = fact;
    if (!outsideCount(result, registrations, chef)) continue;
    sufficient.push(mask);
    proofs.push({
      sources: group.map(({ i }) => audience[i]!),
      basis: group.some(({ fact }) => fact.privateToken) ? "constraint" : "witness",
      ids: group.flatMap(({ fact }) => fact.ids),
    });
  }
  return proofs;
}

function victimOfExecution(e: IntelEntry): number | undefined {
  if (e.kind !== "day" || e.source !== "observed") return;
  if (e.role === "execution" && ["died", "goodWin"].includes(e.result)) return e.actor;
  if (e.role === "saint") return e.actor;
  if (e.role === "virgin" && e.result === "executed") return e.targets[0];
}

function publicDeath(e: IntelEntry): number | undefined {
  if (e.kind !== "day" || e.source !== "observed") return;
  if (e.role === "dawn" && e.result === "died") return e.actor;
  if (e.role === "slayer" && e.result === "died") return e.targets[0];
  return victimOfExecution(e);
}

function success(e: IntelEntry): boolean {
  return (
    (e.role === "virgin" && e.result === "executed") || (e.role === "slayer" && e.result === "died")
  );
}

function conflictingDeaths(e: IntelEntry, day: IntelEntry[]): IntelEntry[] {
  const requiredAlive =
    e.role === "virgin"
      ? [...e.targets, ...(success(e) ? [e.actor] : [])]
      : success(e)
        ? [e.actor, ...e.targets]
        : e.role === "execution" && e.result === "goodWin"
          ? [e.actor]
          : [];
  if (!requiredAlive.length) return [];
  return day.filter((other) => {
    if (other.id === e.id) return false;
    const dead = publicDeath(other);
    if (dead === undefined || !requiredAlive.includes(dead)) return false;
    if (other.round < e.round) return true;
    if (other.round !== e.round) return false;
    if (other.role === "dawn") return true;
    // An execution log can describe the same death as the Virgin's trigger.
    // An execution and a Slayer hit cannot describe the same death.
    return dead === publicDeath(e) && (e.role === "slayer") !== (other.role === "slayer");
  });
}

function fiveSeatProof(book: Notebook, day: IntelEntry[]): "yes" | "inconsistent" | "open" {
  const virgin = day.find((e) => e.source === "observed" && e.role === "virgin" && success(e));
  const slayer = day.find((e) => e.source === "observed" && e.role === "slayer" && success(e));
  if (
    book.seats.length !== 5 ||
    !virgin ||
    !slayer ||
    [virgin.actor, slayer.actor].includes(book.self)
  )
    return "open";
  const good = [book.self, virgin.actor, slayer.actor];
  // Two real Townsfolk rule out the five-player Baron setup. There is no
  // Recluse or Drunk, so the third good seat is another distinct Townsfolk.
  if (
    roleTeam(book.token) !== "townsfolk" ||
    ["virgin", "slayer"].includes(book.token) ||
    good.includes(slayer.targets[0]!)
  )
    return "inconsistent";
  if (slayer.round <= virgin.round) {
    // A Virgin execution ends the day. If the Slayer hit first, the Demon
    // must have passed to the Scarlet Woman at five alive for play to continue.
    if (
      !good.includes(virgin.targets[0]!) ||
      (slayer.round > 1 && !["monk", "soldier"].includes(book.token))
    )
      return "inconsistent";
  }
  // Additional firsthand information may constrain registration, poison or
  // succession. Withhold the count proof unless the two public events and
  // shown token alone are the complete set of hard observations.
  if (
    book.entries.some(
      (e) =>
        e.source === "observed" &&
        (e.kind === "day" || e.kind === "night") &&
        e.id !== virgin.id &&
        e.id !== slayer.id,
    )
  )
    return "open";
  return "yes";
}

function sameWake(a: IntelEntry, b: IntelEntry): boolean {
  return a.actor === b.actor && a.role === b.role && a.round === b.round;
}

function ownPoisonChoice(book: Notebook, round: number): IntelEntry | undefined {
  if (book.token !== "poisoner") return;
  const choices = book.entries.filter(
    (e) =>
      e.kind === "night" &&
      e.role === "poisoner" &&
      e.round === round &&
      e.actor === book.self &&
      e.source === "observed",
  );
  const targets = new Set(choices.map((e) => e.targets[0]));
  return targets.size === 1 ? choices[0] : undefined;
}

export function analyzeNotebook(book: Notebook): Evidence {
  const seats: SeatEvidence[] = book.seats.map(() => ({ status: "open", clues: [] }));
  const conflict = new Set<number>();
  const day = book.entries.filter((e) => e.kind === "day");
  const night = book.entries.filter((e) => e.kind === "night");
  const ownerRole = ownerRoleTimeline(book, publicDeath);
  function ownerLacksAbility(e: IntelEntry): boolean {
    if (e.actor !== book.self || !book.token) return false;
    const own = ownerRole(e);
    return e.role !== own.role && !(own.couldBeImp && e.role === "imp");
  }
  function claimAt(seat: number, e: IntelEntry): Claim {
    return seat === book.self && book.token
      ? ownerRole(e, e.kind === "night" && e.role === "undertaker" && e.targets[0] === seat)
      : reportedClaim(book, seat, e.round, e.id);
  }
  const config = compositionFor(book.seats.length);
  const soleOtherMinion =
    config?.minion === 1 &&
    ((roleTeam(book.token) === "minion" && book.token !== "poisoner") ||
      (config.outsider === 0 && roleTeam(book.token) === "outsider"));
  const leads = new Map<string, Set<string>>();
  const comparisons = new Map<string, ComparisonProof[]>();
  const ineffectiveRead = new Set<string>();
  const competingProofs = new Set<number>();
  const hardConflicts = new Set<string>();
  const virginMisses: IntelEntry[] = [];

  function clue(key: string, people: number[], ids: string[], contested = false) {
    const distinct = [...new Set(ids)];
    for (const id of new Set(people)) {
      const seat = seats[id];
      if (!seat) continue;
      if (!seat.clues.some((c) => c.key === key && c.ids.join("|") === distinct.join("|")))
        seat.clues.push({ key, ids: distinct });
      if (contested) conflict.add(id);
    }
  }
  function poisonIfPossible(e: IntelEntry, ids: string[]) {
    const choice = ownPoisonChoice(book, e.round);
    if (
      soleOtherMinion ||
      ineffectiveRead.has(e.id) ||
      ownerLacksAbility(e) ||
      (choice && choice.targets[0] !== e.actor)
    )
      return;
    if (
      book.token === "poisoner" &&
      (day.some(
        (d) =>
          publicDeath(d) === book.self &&
          (d.round < e.round || (d.round === e.round && d.role === "dawn")),
      ) ||
        ownerRole(e).role === "imp")
    )
      return;
    const evidence = leads.get(e.id) ?? new Set<string>([e.id]);
    for (const id of ids) evidence.add(id);
    if (choice) evidence.add(choice.id);
    leads.set(e.id, evidence);
  }
  function contrast(
    e: IntelEntry,
    key: string,
    people: number[],
    claims: Claim[],
    corroborators: string[] = [],
  ) {
    const ids = [e.id, ...claims.flatMap((c) => c.ids), ...corroborators];
    clue(key, [e.actor, ...people], ids, true);
    // An unverified claim about a second seat keeps a pair comparison at
    // claim strength. Only a sufficient private token earns its own check.
    const owner = claims.find((c) => c.privateToken);
    if (owner)
      comparisons.set(e.id, [
        {
          sources: [book.self],
          basis: claims.every((c) => c.privateToken) ? "constraint" : "claim",
          ids: owner.ids,
        },
      ]);
    poisonIfPossible(e, ids);
  }
  if (book.token && seats[book.self]) {
    seats[book.self]!.status = isEvilRole(book.token) ? "evil" : "good";
    clue("token", [book.self], []);
  }
  // A discrepancy between two retellings is not two independent ability results.
  for (const [index, e] of night.entries()) {
    for (const other of night.slice(0, index)) {
      if (!sameWake(e, other)) continue;
      const targets = (r: IntelEntry) => r.targets.toSorted((a, b) => a - b).join(",");
      if (e.result === other.result && targets(e) === targets(other)) continue;
      clue("retold", [e.actor], [other.id, e.id], true);
      ineffectiveRead.add(e.id);
      ineffectiveRead.add(other.id);
    }
  }
  // A newly disclosed wake implies a role claim when the listener hears it.
  // Details of an already stated role for that wake do not undo a retraction.
  const active = new Map<number, IntelEntry>();
  const disclosedRoles = new Set<string>();
  const byDisclosure = book.entries.toSorted(
    (a, b) => (a.recordedRound ?? a.round) - (b.recordedRound ?? b.round),
  );
  for (const e of byDisclosure) {
    if (e.kind !== "claim" && e.kind !== "night") continue;
    if (e.kind === "night" && e.actor === book.self && e.source === "observed") continue;
    const wake = [e.actor, e.role, e.round].join("/");
    if (e.kind === "night" && disclosedRoles.has(wake)) continue;
    disclosedRoles.add(wake);
    if (active.get(e.actor)?.role !== e.role) active.set(e.actor, e);
  }
  for (const [actor, entry] of active) seats[actor]!.claimedRole = entry.role;
  const claims = [...active.values()].filter((e) => e.role !== "imp");
  for (const [index, e] of claims.entries()) {
    if (
      e.actor !== book.self &&
      e.role === book.token &&
      active.get(book.self)?.role !== book.token
    ) {
      clue("tokenClaim", [book.self, e.actor], [e.id], true);
    }
    for (const other of claims.slice(0, index)) {
      if (other.role !== e.role) continue;
      clue("doubleClaim", [other.actor, e.actor], [other.id, e.id], true);
    }
  }
  for (const e of day) {
    const people = [e.actor, ...e.targets];
    const dead = e.source === "observed" ? conflictingDeaths(e, day) : [];
    if (dead.length) {
      const ids = [e.id, ...dead.map((d) => d.id)];
      for (const id of ids) hardConflicts.add(id);
      for (const id of people) competingProofs.add(id);
      clue("inconsistentObservation", people, ids, true);
      continue;
    }
    if (
      e.role === "execution" &&
      e.result === "goodWin" &&
      e.round === 1 &&
      e.source === "observed"
    ) {
      const incompatible = book.entries.filter(
        (o) =>
          o.id !== e.id &&
          o.source === "observed" &&
          (o.kind === "night" || o.kind === "day") &&
          (o.round > 1 ||
            (victimOfExecution(o) !== undefined && victimOfExecution(o) !== e.actor) ||
            (o.role === "execution" && (o.actor !== e.actor || o.result === "survived")) ||
            (o.role === "virgin" && success(o)) ||
            o.role === "mayor" ||
            o.role === "saint"),
      );
      if (
        incompatible.length ||
        (e.actor === book.self && book.token && !["imp", "scarletwoman"].includes(book.token))
      ) {
        competingProofs.add(e.actor);
        for (const id of [e.id, ...incompatible.map((o) => o.id)]) hardConflicts.add(id);
        clue("inconsistentObservation", people, [e.id, ...incompatible.map((o) => o.id)], true);
      } else {
        if (seats[e.actor]) seats[e.actor]!.status = "evil";
        clue("dayOneDemon", people, [e.id]);
      }
      continue;
    }
    if (e.role !== "virgin" && e.role !== "slayer") {
      const actorClaim = claimAt(e.actor, e);
      const winCondition = e.role === "saint" || e.role === "mayor";
      const previouslyDead = day.some(
        (other) =>
          other.id !== e.id &&
          publicDeath(other) === e.actor &&
          (other.round < e.round ||
            (other.round === e.round &&
              (e.role === "mayor" || other.role === "dawn" || other.role === "slayer"))),
      );
      const mayorDayHadExecution =
        e.role === "mayor" &&
        day.some(
          (other) =>
            other.round === e.round &&
            other.source === "observed" &&
            (other.role === "execution" || victimOfExecution(other) !== undefined),
        );
      if (
        winCondition &&
        actorClaim.role === e.role &&
        e.source === "observed" &&
        e.result === "continued" &&
        !previouslyDead &&
        !mayorDayHadExecution
      ) {
        contrast(
          e,
          e.role === "saint" ? "saintContinued" : "mayorContinued",
          [e.actor],
          [actorClaim],
        );
      } else clue(e.source === "observed" ? "dayRecord" : "reportedDay", people, [e.id]);
      continue;
    }
    if (e.source !== "observed") {
      clue("reportedDay", people, [e.id]);
      continue;
    }
    if (success(e)) {
      const opposing = day.filter(
        (other) =>
          other.id !== e.id &&
          other.source === "observed" &&
          ((success(other) &&
            ((other.role === e.role &&
              (other.actor !== e.actor ||
                other.round !== e.round ||
                other.targets[0] !== e.targets[0])) ||
              (other.actor === e.actor && other.role !== e.role))) ||
            (other.actor === e.actor &&
              other.role === "execution" &&
              other.result === "goodWin" &&
              other.round === 1) ||
            (other.actor === e.actor &&
              other.role === e.role &&
              (other.round < e.round ||
                (e.role === "virgin" &&
                  (other.result !== e.result || other.targets[0] !== e.targets[0]))))),
      );
      const ownTarget = e.targets[0] === book.self && !!book.token;
      const own = ownTarget ? ownerRole(e) : undefined;
      const impossibleOwnTarget =
        own &&
        (e.role === "slayer"
          ? !fitsReading(own, "imp")
          : roleTeam(own.role) !== "townsfolk" && own.role !== "spy");
      if (
        opposing.length ||
        impossibleOwnTarget ||
        (e.actor === book.self && book.token && book.token !== e.role)
      ) {
        for (const seat of [e.actor, ...opposing.map((o) => o.actor)]) competingProofs.add(seat);
        for (const id of [e.id, ...opposing.map((o) => o.id)]) hardConflicts.add(id);
        clue(
          "inconsistentObservation",
          [e.actor, ...opposing.map((o) => o.actor)],
          [e.id, ...opposing.map((o) => o.id)],
          true,
        );
      } else if (seats[e.actor]) {
        seats[e.actor]!.status = "good";
        const claim = claimAt(e.actor, e);
        if (claim.role && claim.role !== e.role && claim.ids.length)
          clue("actorRoleMismatch", [e.actor], [e.id, ...claim.ids], true);
      }
      clue(e.role === "virgin" ? "virginTrigger" : "slayerHit", people, [e.id]);
    } else if (e.role === "slayer") {
      clue("slayerMiss", people, [e.id]);
    }
    const target = e.targets[0];
    if (target === undefined) continue;
    const claim = claimAt(target, e);
    const prior = day.some(
      (o) =>
        o !== e &&
        o.actor === e.actor &&
        o.role === e.role &&
        o.source === "observed" &&
        o.round < e.round,
    );
    const alreadyDead = day.some((o) => publicDeath(o) === target && o.round < e.round);
    if (
      e.role === "virgin" &&
      success(e) &&
      claim.role &&
      roleTeam(claim.role) !== "townsfolk" &&
      claim.role !== "spy"
    ) {
      clue("nominatorMismatch", people, [e.id, ...claim.ids], true);
    }
    if (e.role === "slayer" && success(e) && claim.role && !fitsReading(claim, "imp")) {
      clue("slayerTargetMismatch", people, [e.id, ...claim.ids], true);
    }
    if (e.result === "nothing") {
      if (e.role === "virgin") {
        if (!prior && !alreadyDead) virginMisses.push(e);
        else clue("virginMiss", people, [e.id]);
      } else if (!prior && !alreadyDead && claim.role === "imp") {
        contrast(e, "dayMismatch", [target], [claim]);
      }
    }
  }
  const witnessedRoles = new Map<number, IntelEntry>();
  for (const d of day.toSorted(byAbilityRound)) {
    if (
      d.source === "observed" &&
      success(d) &&
      !hardConflicts.size &&
      !competingProofs.has(d.actor) &&
      !witnessedRoles.has(d.actor)
    )
      witnessedRoles.set(d.actor, d);
  }
  // Check which night reports can be used as ability evidence before comparing readers.
  for (const e of night) {
    if (e.source === "reported" && ownerLacksAbility(e)) {
      ineffectiveRead.add(e.id);
      clue("privateAbilityBluff", [e.actor, ...e.targets], [e.id]);
      continue;
    }
    if (e.role === "undertaker") {
      const other = day.find(
        (o) =>
          o.round === e.round - 1 &&
          victimOfExecution(o) !== undefined &&
          victimOfExecution(o) !== e.targets[0],
      );
      if (other) {
        ineffectiveRead.add(e.id);
        clue(
          "executionMismatch",
          [e.actor, ...e.targets, victimOfExecution(other)!],
          [e.id, other.id],
          true,
        );
      }
    }
  }
  const byFirstReport = night.toSorted(
    (a, b) => (a.recordedRound ?? a.round) - (b.recordedRound ?? b.round),
  );
  for (const e of night) {
    if (!infoRoles.has(e.role)) {
      clue("nightRecord", [e.actor, ...e.targets], [e.id]);
      continue;
    }
    if (ineffectiveRead.has(e.id)) continue;
    const people = e.targets;
    const referred = people.map((id) => claimAt(id, e));
    if ((pairReads.has(e.role) || directReads.has(e.role)) && people.length) {
      const required = pairReads.has(e.role) ? 2 : 1;
      // A firsthand public trigger identifies the ability holder. A second
      // player's role read can independently support the same comparison.
      // Two retellings of the same source's clue count as one source.
      if (directReads.has(e.role)) {
        const target = people[0]!;
        const witnessed = witnessedRoles.get(target);
        const claimed = referred[0]!;
        const expected = witnessed?.role || claimed.role;
        if (witnessed && expected === e.result) {
          clue("observedRoleMatch", [e.actor, target], [e.id, witnessed.id]);
          continue;
        }
        if (expected && (witnessed || !fitsReading(claimed, e.result))) {
          const support = new Map<string, string>();
          if (witnessed) support.set("event", witnessed.id);
          for (const r of byFirstReport) {
            if (
              r.actor === e.actor ||
              r.actor === target ||
              !directReads.has(r.role) ||
              r.targets[0] !== target ||
              r.result !== expected ||
              ineffectiveRead.has(r.id)
            )
              continue;
            if (r.round !== e.round && isEvilRole(expected)) {
              // Successions can alter evil roles between readings. A fixed
              // private role on both dates still permits this corroboration.
              if (!claimed.privateToken || claimed.couldBeImp) continue;
              const earlier = claimAt(target, r);
              if (earlier.role !== expected || earlier.couldBeImp) continue;
            }
            const source = "reader-" + r.actor;
            if (!support.has(source)) support.set(source, r.id);
          }
          contrast(
            e,
            claimed.privateToken && !witnessed ? "privateRoleMismatch" : "roleMismatch",
            [target],
            [claimed.role === expected ? claimed : { role: expected, ids: [] }],
            [...support.values()],
          );
          continue;
        }
      }
      const ids = [e.id, ...referred.flatMap((c) => c.ids)];
      const owner = referred.find((c) => c.privateToken);
      if (owner && fitsReading(owner, e.result)) {
        const inherited = owner.couldBeImp && e.result === "imp" && !registersAs(owner.role, "imp");
        clue(inherited ? "privateImpPossible" : "privateRoleFits", [e.actor, ...people], ids);
      } else if (referred.some((c) => c.role === e.result))
        clue("roleMatch", [e.actor, ...people], ids);
      else if (
        people.length === required &&
        referred.every((c) => c.role && !fitsReading(c, e.result))
      )
        contrast(e, "roleMismatch", people, referred);
      else clue("roleOpen", [e.actor, ...people], ids);
    } else if (e.role === "fortuneteller") {
      if (e.result === "no" && referred.some((c) => c.role === "imp")) {
        const idx = referred.findIndex((c) => c.privateToken && c.role === "imp");
        const demon = idx >= 0 ? idx : referred.findIndex((c) => c.role === "imp");
        contrast(e, "demonMismatch", [people[demon]!], [referred[demon]!]);
      } else clue("fortunePair", [e.actor, ...people], [e.id, ...referred.flatMap((c) => c.ids)]);
    } else if (e.role === "chef" || e.role === "empath") {
      const chef = e.role === "chef";
      const audience = chef ? book.seats.map((_, id) => id) : people;
      const evidence = audience.map((id) => claimAt(id, e));
      const result = Number(e.result);
      const fixed = audience.map((id, i): Claim => {
        if (hardConflicts.size) return { role: "", ids: [] };
        if (id === book.self && book.token) return evidence[i]!;
        const proof = witnessedRoles.get(id);
        if (proof) return { role: proof.role, ids: [proof.id] };
        const dayOne =
          e.round === 1 ? seats[id]?.clues.find((c) => c.key === "dayOneDemon") : undefined;
        return dayOne ? { role: "imp", ids: dayOne.ids } : { role: "", ids: [] };
      });
      // The Recluse can add one registering evil seat. Even in a single
      // contiguous block, k registering evil seats create at most k - 1 pairs.
      const beyondSetup = chef && !!config && result > config.minion + config.demon;
      const groups =
        chef || people.length === 2
          ? numericProofsFor(result, fixed, audience, chef, beyondSetup)
          : [];
      if (groups.length) {
        const hardIds = [e.id, ...new Set(groups.flatMap((g) => g.ids))];
        const known = groups.flatMap((g) => g.sources).filter((seat) => typeof seat === "number");
        clue(chef ? "chefMismatch" : "empathMismatch", [e.actor, ...known], hardIds);
        conflict.add(e.actor);
        comparisons.set(e.id, groups);
        poisonIfPossible(e, hardIds);
      } else if ((chef || people.length === 2) && outsideCount(result, evidence, chef)) {
        const withClaims = audience.filter((_, i) => evidence[i]!.role !== "");
        clue(
          chef ? "chefClaimDifference" : "empathClaimDifference",
          [e.actor, ...withClaims],
          [e.id, ...evidence.flatMap((c) => c.ids)],
        );
      } else
        clue(chef ? "chefCount" : "empathCount", chef ? [e.actor] : [e.actor, ...people], [e.id]);
    } else if (e.role === "librarian" && e.result === "zero") {
      const others = book.seats.map((_, id) => claimAt(id, e));
      const isOutsider = (c: Claim) => roleTeam(c.role) === "outsider" && c.role !== "recluse";
      const outsider =
        isOutsider(others[book.self]!) && others[book.self]!.privateToken
          ? book.self
          : others.findIndex(isOutsider);
      if (outsider >= 0) contrast(e, "outsiderMismatch", [outsider], [others[outsider]!]);
      else clue("nightRecord", [e.actor], [e.id]);
    } else clue("nightRecord", [e.actor, ...people], [e.id]);
  }
  for (const [index, e] of night.entries()) {
    if (!directReads.has(e.role) || ineffectiveRead.has(e.id)) continue;
    const seat = e.targets[0];
    if (seat === undefined || witnessedRoles.has(seat)) continue;
    for (const other of night.slice(0, index)) {
      if (
        !directReads.has(other.role) ||
        ineffectiveRead.has(other.id) ||
        other.actor === e.actor ||
        other.round !== e.round ||
        other.targets[0] !== seat ||
        other.result === e.result
      )
        continue;
      const ids = [other.id, e.id];
      const spy = [other.result, e.result].every((role) => role === "spy" || !isEvilRole(role));
      const recluse = [other.result, e.result].every(
        (role) => role === "recluse" || isEvilRole(role),
      );
      const claim = claimAt(seat, e);
      // Both accounts concern the executed player's character. A dead Minion
      // cannot inherit between the execution and the Ravenkeeper's reading.
      const earlier = claimAt(seat, other);
      const privatePair = claim.privateToken && earlier.privateToken;
      const sameRegistration = privatePair
        ? claim.role === earlier.role &&
          registersAs(claim.role, other.result) &&
          registersAs(claim.role, e.result)
        : spy || recluse;
      clue(
        sameRegistration ? "registrationDifference" : "readDifference",
        [other.actor, e.actor, seat],
        ids,
      );
      const bothPlausible =
        privatePair && fitsReading(claim, e.result) && fitsReading(earlier, other.result);
      if (!sameRegistration && (!claim.role || bothPlausible)) {
        for (const read of [other, e]) {
          conflict.add(read.actor);
          poisonIfPossible(read, ids);
        }
      }
    }
  }
  for (const id of competingProofs) conflict.add(id);
  if (config && hardConflicts.size === 0) {
    const evilCount = config.minion + config.demon;
    const knownGood = seats.filter((s) => s.status === "good");
    const knownEvil = seats.filter((s) => s.status === "evil");
    if (knownGood.length > seats.length - evilCount || knownEvil.length > evilCount) {
      for (const seat of [...knownGood, ...knownEvil])
        for (const c of seat.clues) for (const id of c.ids) hardConflicts.add(id);
    } else if (knownGood.length === seats.length - evilCount) {
      const ids = knownGood.flatMap((s) =>
        s.clues.filter((c) => ["virginTrigger", "slayerHit"].includes(c.key)).flatMap((c) => c.ids),
      );
      const proof = fiveSeatProof(book, day);
      if (proof === "inconsistent") for (const id of ids) hardConflicts.add(id);
      if (proof === "yes") {
        for (const [id, seat] of seats.entries()) {
          if (seat.status === "open") {
            seat.status = "evil";
            clue("remainingEvil", [id], ids);
          }
        }
      }
    }
  }
  if (hardConflicts.size) {
    const disputed = seats.flatMap((seat, id) =>
      seat.status === "good" || seat.status === "evil" || competingProofs.has(id) ? [id] : [],
    );
    for (const id of disputed) {
      seats[id]!.status = "conflict";
      clue("inconsistentObservation", [id], [...hardConflicts], true);
    }
  }
  // A public ability can only establish the nominator after conflicting
  // observations have been checked, including those entered after the miss.
  const actualVirgin = [...witnessedRoles.values()].find((d) => d.role === "virgin");
  for (const e of virginMisses) {
    const target = e.targets[0]!;
    const people = [e.actor, target];
    const death = day.find(
      (d) =>
        publicDeath(d) === e.actor &&
        !hardConflicts.has(d.id) &&
        (d.round < e.round || (d.round === e.round && d.role === "dawn")),
    );
    if (death) {
      clue("virginNomineeDead", people, [e.id, death.id]);
      continue;
    }
    if (hardConflicts.size) {
      clue("virginMiss", people, [e.id]);
      continue;
    }
    const nominee = claimAt(e.actor, e);
    const nomineeIds = nominee.role === "virgin" ? nominee.ids : [];
    if (actualVirgin && actualVirgin.actor !== e.actor) {
      const ids = [e.id, actualVirgin.id, ...nomineeIds];
      const currentClaim = active.get(e.actor);
      if (currentClaim?.role === "virgin") {
        conflict.add(e.actor);
        ids.push(currentClaim.id);
      }
      clue("virginElsewhere", [...people, actualVirgin.actor], ids);
      continue;
    }
    const knownNominee = witnessedRoles.get(e.actor);
    if (knownNominee && knownNominee.role !== "virgin") {
      clue("virginNomineeOtherRole", people, [e.id, knownNominee.id, ...nomineeIds]);
      continue;
    }
    if (ownerLacksAbility(e)) {
      clue("virginNomineePrivateRole", people, [e.id, ...nominee.ids]);
      continue;
    }
    const proof = witnessedRoles.get(target);
    const claim = claimAt(target, e);
    if (proof || roleTeam(claim.role) === "townsfolk") {
      const ids = [e.id, ...(proof ? [proof.id] : claim.ids), ...nomineeIds];
      clue(proof ? "virginTownsfolkNominator" : "virginNominatorDrunk", people, ids);
      poisonIfPossible(e, ids);
    } else clue("virginMiss", people, [e.id]);
  }
  for (const id of conflict)
    if (seats[id]!.status === "open" || competingProofs.has(id)) seats[id]!.status = "conflict";
  const poison: Evidence["poison"] = Object.create(null);
  for (const e of book.entries) {
    const choice = ownPoisonChoice(book, e.round);
    const affectedAbility =
      e.kind === "night"
        ? infoRoles.has(e.role)
        : e.kind === "day" && ["virgin", "slayer", "mayor", "saint", "butler"].includes(e.role);
    if (affectedAbility && choice?.targets[0] === e.actor && !success(e)) {
      poisonIfPossible(e, [choice.id]);
      if (leads.has(e.id)) clue("myPoisonChoice", [e.actor, book.self], [e.id, choice.id]);
    }
    const ids = leads.get(e.id);
    if (ids)
      poison[e.id] = [
        {
          round: e.round,
          actor: e.actor,
          clueIds: [...ids],
        },
      ];
  }
  return {
    seats,
    poison,
    poisonNights: rankPoison(book, poison, comparisons),
  };
}
