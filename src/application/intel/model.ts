import { isTbRole, roleTeam } from "../../core/model/rules.ts";

export interface IntelEntry {
  id: string;
  kind: "claim" | "guess" | "note" | "night" | "day";
  actor: number;
  round: number;
  /** When the owner learned this account. Earlier saves use the ability round. */
  recordedRound?: number;
  role: string;
  targets: number[];
  result: string;
  note: string;
  source: "observed" | "reported";
}

export interface Notebook {
  seats: string[];
  self: number;
  token: string;
  entries: IntelEntry[];
}

export type NotebookRead =
  | { ok: true; notebook: Notebook | null; revision: number }
  | { ok: false; error: "invalid" | "unavailable" };
export type NotebookWrite =
  | { ok: true; revision: number }
  | { ok: false; error: "invalid" | "unavailable" | "stale" };
export interface NotebookStorage {
  read(): NotebookRead;
  recover(): Promise<NotebookRead>;
  write(expectedRevision: number, notebook: Notebook): Promise<NotebookWrite>;
}

export const INTEL_NOTE_LIMIT = 2000;
export interface NightIntelShape {
  timing: "first" | "later" | "each";
  targets: "none" | "one" | "pair" | "neighbours";
  answer: "none" | "number" | "yesNo" | "townsfolk" | "outsider" | "minion" | "role";
  excludeActor?: boolean;
}

export const NIGHT_INTEL: Record<string, NightIntelShape> = {
  washerwoman: { timing: "first", targets: "pair", answer: "townsfolk" },
  librarian: { timing: "first", targets: "pair", answer: "outsider" },
  investigator: { timing: "first", targets: "pair", answer: "minion" },
  chef: { timing: "first", targets: "none", answer: "number" },
  empath: { timing: "each", targets: "neighbours", answer: "number", excludeActor: true },
  fortuneteller: { timing: "each", targets: "pair", answer: "yesNo" },
  undertaker: { timing: "later", targets: "one", answer: "role" },
  monk: { timing: "later", targets: "one", answer: "none", excludeActor: true },
  ravenkeeper: { timing: "later", targets: "one", answer: "role" },
  butler: { timing: "each", targets: "one", answer: "none", excludeActor: true },
  poisoner: { timing: "each", targets: "one", answer: "none" },
  imp: { timing: "later", targets: "one", answer: "none" },
};

export const DAY_INTEL: Record<string, readonly string[]> = {
  virgin: ["executed", "nothing"],
  slayer: ["died", "nothing"],
  execution: ["died", "survived", "goodWin"],
  dawn: ["died"],
  mayor: ["goodWin", "continued"],
  saint: ["evilWin", "continued"],
  butler: ["voted", "abstained"],
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function seat(value: unknown, count: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < count;
}
function text(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= limit;
}

function validNight(entry: IntelEntry, count: number): boolean {
  if (!Object.hasOwn(NIGHT_INTEL, entry.role)) return false;
  const shape = NIGHT_INTEL[entry.role]!;
  if (shape.timing === "first" && entry.round !== 1) return false;
  if (shape.timing === "later" && entry.round === 1) return false;
  if (shape.excludeActor && entry.targets.includes(entry.actor)) return false;
  if (entry.role === "librarian" && entry.result === "zero") return entry.targets.length === 0;
  const expected = { none: [0], one: [1], pair: [2], neighbours: [0, 2] };
  if (!expected[shape.targets].includes(entry.targets.length)) return false;
  switch (shape.answer) {
    case "number":
      return (
        /^(0|[1-9]\d*)$/.test(entry.result) &&
        Number(entry.result) <= (entry.role === "empath" ? 2 : count)
      );
    case "none":
      return entry.result === "";
    case "yesNo":
      return entry.result === "yes" || entry.result === "no";
    case "role":
      return isTbRole(entry.result);
    default:
      return isTbRole(entry.result) && roleTeam(entry.result) === shape.answer;
  }
}

function validContent(entry: IntelEntry, count: number): boolean {
  switch (entry.kind) {
    case "claim":
    case "guess":
      return isTbRole(entry.role) && !entry.targets.length && !entry.result;
    case "note":
      return !entry.role && !entry.targets.length && !entry.result && entry.note.trim().length > 0;
    case "night":
      return validNight(entry, count);
    case "day": {
      if (!Object.hasOwn(DAY_INTEL, entry.role) || !DAY_INTEL[entry.role]!.includes(entry.result))
        return false;
      const needsTarget = ["virgin", "slayer", "butler"].includes(entry.role);
      return (
        entry.targets.length === (needsTarget ? 1 : 0) &&
        (entry.role !== "butler" || !entry.targets.includes(entry.actor))
      );
    }
  }
}

const entryKeys = new Set([
  "id",
  "kind",
  "actor",
  "round",
  "recordedRound",
  "role",
  "targets",
  "result",
  "note",
  "source",
]);
const notebookKeys = new Set(["seats", "self", "token", "entries"]);

export function isLegacyRavenkeeperRead(
  entry: Pick<IntelEntry, "kind" | "role" | "round">,
): boolean {
  return entry.kind === "night" && entry.role === "ravenkeeper" && entry.round === 1;
}

export function validEntry(
  value: unknown,
  count: number,
  mode: "current" | "stored" = "current",
): value is IntelEntry {
  if (!record(value) || !Object.keys(value).every((key) => entryKeys.has(key))) return false;
  if (!text(value.id, 160) || !seat(value.actor, count)) return false;
  if (typeof value.round !== "number" || !Number.isSafeInteger(value.round) || value.round < 1)
    return false;
  if (
    "recordedRound" in value &&
    (typeof value.recordedRound !== "number" ||
      !Number.isSafeInteger(value.recordedRound) ||
      value.recordedRound < value.round)
  )
    return false;
  if (value.source !== "observed" && value.source !== "reported") return false;
  if (
    typeof value.kind !== "string" ||
    !["claim", "guess", "note", "night", "day"].includes(value.kind)
  )
    return false;
  if (
    typeof value.role !== "string" ||
    typeof value.result !== "string" ||
    typeof value.note !== "string" ||
    value.note.length > INTEL_NOTE_LIMIT
  )
    return false;
  if (
    !Array.isArray(value.targets) ||
    !Array.from(value.targets).every((target) => seat(target, count)) ||
    new Set(value.targets).size !== value.targets.length
  )
    return false;
  // The field types were checked above; each mode has its own semantic checks.
  const entry: IntelEntry = {
    id: value.id,
    actor: value.actor,
    round: value.round,
    role: value.role,
    result: value.result,
    note: value.note,
    source: value.source,
    targets: value.targets,
    kind: value.kind as IntelEntry["kind"],
  };
  // Old releases accepted this single timing error. Validate every other
  // field normally and retain the recorded round in the notebook.
  if (mode === "stored" && isLegacyRavenkeeperRead(entry))
    return validNight({ ...entry, round: 2 }, count);
  return validContent(entry, count);
}

// A Minion (or a Recluse registering as one) can become the Imp after setup.
function ownResultMatches(entry: IntelEntry, self: number, token: string): boolean {
  if (entry.kind !== "night" || entry.source !== "observed") return true;
  if (entry.actor !== self) return false;
  return (
    !token ||
    entry.role === token ||
    (entry.role === "imp" &&
      entry.round > 1 &&
      (roleTeam(token) === "minion" || token === "recluse"))
  );
}

export function correctNotebookSetup(
  previous: Notebook,
  seats: string[],
  self: number,
  token: string,
): {
  notebook: Notebook;
  reclassified: IntelEntry[];
} {
  const reclassified: IntelEntry[] = [];
  const entries = previous.entries.map((entry): IntelEntry => {
    if (ownResultMatches(entry, self, token)) return entry;
    reclassified.push(entry);
    return { ...entry, source: "reported" };
  });
  return { notebook: { seats, self, token, entries }, reclassified };
}

/** Only an original historical entry can be retained, including a source
 * demotion caused by correcting the player's identity. */
export function preservesHistoricalReads(prior: Notebook | null, next: Notebook): boolean {
  return next.entries.filter(isLegacyRavenkeeperRead).every((entry) => {
    const old = prior?.entries.find((previous) => previous.id === entry.id);
    if (!old || !isLegacyRavenkeeperRead(old)) return false;
    const source = ownResultMatches(old, next.self, next.token) ? old.source : "reported";
    return (
      entry.source === source &&
      entry.actor === old.actor &&
      entry.targets[0] === old.targets[0] &&
      entry.result === old.result &&
      entry.note === old.note &&
      entry.recordedRound === old.recordedRound
    );
  });
}

export function validatedNotebook(
  value: unknown,
  mode: "current" | "stored" = "current",
): Notebook | null {
  if (!record(value) || !Object.keys(value).every((key) => notebookKeys.has(key))) return null;
  const { seats, self, token, entries } = value;
  if (
    !Array.isArray(seats) ||
    seats.length < 5 ||
    seats.length > 15 ||
    !Array.from(seats).every((name) => text(name, 80))
  )
    return null;
  if (
    !seat(self, seats.length) ||
    typeof token !== "string" ||
    (token !== "" && (!isTbRole(token) || token === "drunk"))
  )
    return null;
  if (!Array.isArray(entries)) return null;
  const clean: IntelEntry[] = [];
  const ids = new Set<string>();
  for (const entry of entries) {
    if (
      !validEntry(entry, seats.length, mode) ||
      ids.has(entry.id) ||
      !ownResultMatches(entry, self, token)
    )
      return null;
    ids.add(entry.id);
    clean.push({ ...entry, targets: [...entry.targets] });
  }
  return { seats: [...seats], self, token, entries: clean };
}
