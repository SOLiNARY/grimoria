import { createHash } from "node:crypto";

const STATIC_KEYS = new Set([
  "abnormal",
  "applied",
  "artist",
  "at",
  "bluffs",
  "changes",
  "corrections",
  "createdAt",
  "day",
  "deaths",
  "delayedEffects",
  "effects",
  "entryId",
  "error",
  "errorCode",
  "errors",
  "events",
  "executions",
  "fangguJumped",
  "followUp",
  "gossip",
  "herringId",
  "id",
  "journal",
  "juggler",
  "jugglers",
  "kind",
  "lastDay",
  "log",
  "mastermind",
  "migratedFrom",
  "night",
  "notes",
  "ok",
  "order",
  "payload",
  "pendingInheritance",
  "pendingSteps",
  "phase",
  "players",
  "publicRevealed",
  "reason",
  "resetHistory",
  "result",
  "reviewOpen",
  "revision",
  "rulesetVersion",
  "savant",
  "savantVisits",
  "script",
  "scriptId",
  "setup",
  "state",
  "status",
  "storageError",
  "type",
  "undoable",
  "updatedAt",
  "winner",
]);

function encode(value: unknown): string {
  if (value === undefined) return "undefined";
  try {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? "undefined" : encoded;
  } catch {
    return String(value);
  }
}

function digest(value: unknown): string {
  return createHash("sha256").update(encode(value)).digest("hex").slice(0, 24);
}

function safeKey(key: string): string {
  if (STATIC_KEYS.has(key) || /^(0|[1-9]\d{0,9})$/.test(key)) return key;
  return `key#${digest(key).slice(0, 8)}`;
}

function paths(expected: unknown, actual: unknown, path: string, found: string[]): string[] {
  if (found.length >= 12) return found;
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length !== actual.length) found.push(`${path}.length`);
    for (let index = 0; index < Math.max(expected.length, actual.length); index += 1) {
      if (index >= expected.length || index >= actual.length) {
        found.push(`${path}[${index}]`);
      } else {
        paths(expected[index], actual[index], `${path}[${index}]`, found);
      }
    }
    return found;
  }
  if (
    typeof expected === "object" &&
    expected !== null &&
    typeof actual === "object" &&
    actual !== null
  ) {
    const left = expected as Record<string, unknown>;
    const right = actual as Record<string, unknown>;
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)].sort())) {
      const safe = safeKey(key);
      if (!(key in left) || !(key in right)) found.push(`${path}.${safe}`);
      else paths(left[key], right[key], `${path}.${safe}`, found);
    }
    return found;
  }
  if (expected !== actual) found.push(path || "root");
  return found;
}

/** A privacy-safe mismatch report: field paths and digests, never values. */
export function safeDifference(label: string, expected: unknown, actual: unknown): string {
  const found = paths(expected, actual, "", []);
  return `${label}: fields ${found.join(", ") || "root"}; expected ${digest(expected)}, actual ${digest(actual)}`;
}
