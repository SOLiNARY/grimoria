import type { RoleId } from "./types.js";
import {
  CHARACTERS,
  SUPPORTED_ROLE_IDS,
  type SupportLevel,
  type SupportedRoleId,
} from "./role-ids.ts";
import { KNOWN_CHARACTER_IDS } from "./known-characters.ts";
import { scriptJinxes, type JinxPair } from "./jinxes.ts";
import { interactionStatusOf } from "./interactions.ts";

export const SUPPORT_LEVELS: readonly SupportLevel[] = [
  "verified",
  "requires-storyteller-choice",
  "unsupported",
];

export type CharacterStatus = "implemented" | "known-unsupported" | "unknown";

export interface SupportVerdict {
  level: SupportLevel;
  status: CharacterStatus;
  reason: string;
}

/** The level a record declares, widened from its literal so filters compare freely. */
function supportOf(id: SupportedRoleId): SupportLevel {
  return CHARACTERS[id].support;
}

export const SUPPORT_VERIFIED: readonly RoleId[] = SUPPORTED_ROLE_IDS.filter(
  (id) => supportOf(id) === "verified",
);

export const SUPPORT_STORYTELLER: readonly RoleId[] = SUPPORTED_ROLE_IDS.filter(
  (id) => supportOf(id) === "requires-storyteller-choice",
);

export const SUPPORT_UNSUPPORTED: readonly RoleId[] = SUPPORTED_ROLE_IDS.filter(
  (id) => supportOf(id) === "unsupported",
);

export const ROLE_SUPPORT: Readonly<Record<RoleId, SupportLevel>> = Object.fromEntries(
  SUPPORTED_ROLE_IDS.map((id) => [id, supportOf(id)] as const),
);

const REASONS: Record<SupportLevel, string> = {
  verified: "the pinned ruleset implements every named behavior and a test asserts it",
  "requires-storyteller-choice": "the Storyteller resolves or verifies at least one printed choice",
  unsupported: "the engine does not model this character's ability",
};

const KNOWN_CHARACTERS = new Set(KNOWN_CHARACTER_IDS);

export function roleSupport(id: RoleId): SupportVerdict {
  if (Object.hasOwn(ROLE_SUPPORT, id)) {
    const level = ROLE_SUPPORT[id]!;
    return { level, status: "implemented", reason: REASONS[level] };
  }
  if (KNOWN_CHARACTERS.has(id))
    return {
      level: "unsupported",
      status: "known-unsupported",
      reason: "known official character that this build does not implement",
    };
  return { level: "unsupported", status: "unknown", reason: "unknown character" };
}

// The screens render this table. Every requested role gets an entry, including
// an unknown one, so a manual fallback is never hidden by an omission.
export type RoleSupportStatus = "verified" | "host-choice" | "unsupported";

export interface RoleSupportEntry {
  roleId: RoleId;
  status: RoleSupportStatus;
  /** Translation key; the screens resolve it in the active language. */
  detail: string;
}

const UI_STATUS: Record<SupportLevel, RoleSupportStatus> = {
  verified: "verified",
  "requires-storyteller-choice": "host-choice",
  unsupported: "unsupported",
};

const DETAIL_KEYS: Partial<Record<RoleId, string>> = {
  goon: "roleSupport.goon",
  lunatic: "roleSupport.lunatic",
  tinker: "roleSupport.tinker",
  pacifist: "roleSupport.pacifist",
  mastermind: "roleSupport.mastermind",
};

export function roleSupportEntries(roles: readonly RoleId[] = []): RoleSupportEntry[] {
  return roles.map((roleId) => {
    const level = Object.hasOwn(ROLE_SUPPORT, roleId) ? ROLE_SUPPORT[roleId]! : "unsupported";
    return {
      roleId,
      status: UI_STATUS[level],
      detail: Object.hasOwn(DETAIL_KEYS, roleId)
        ? DETAIL_KEYS[roleId]!
        : "roleSupport.detail." + level,
    };
  });
}

export interface ScriptSupport {
  /** The weakest level across the pool; a jinx pair also needs the Storyteller. */
  level: SupportLevel;
  counts: Record<SupportLevel, number>;
  roles: Partial<Record<RoleId, SupportLevel>>;
  knownUnsupported: RoleId[];
  unknown: RoleId[];
  jinxes: readonly JinxPair[];
}

// A script's level is never stronger than its weakest role or its registered
// interactions. A jinx whose behavior is missing is `unsupported`; a jinx the
// host must resolve is `requires-storyteller-choice`.
export function scriptSupport(roles: readonly RoleId[]): ScriptSupport {
  const unique = [...new Set(roles)];
  const counts: Record<SupportLevel, number> = {
    verified: 0,
    "requires-storyteller-choice": 0,
    unsupported: 0,
  };
  const levels = Object.create(null) as Partial<Record<RoleId, SupportLevel>>;
  for (const id of unique) {
    const level = Object.hasOwn(ROLE_SUPPORT, id) ? ROLE_SUPPORT[id]! : "unsupported";
    levels[id] = level;
    counts[level] += 1;
  }
  const jinxes = scriptJinxes(unique);
  const interactionLevel = interactionStatusOf(unique);
  const level: SupportLevel =
    counts.unsupported > 0 || interactionLevel === "unsupported"
      ? "unsupported"
      : counts["requires-storyteller-choice"] > 0 ||
          interactionLevel === "requires-storyteller-choice"
        ? "requires-storyteller-choice"
        : "verified";
  return {
    level,
    counts,
    roles: levels,
    knownUnsupported: unique.filter(
      (id) => !Object.hasOwn(ROLE_SUPPORT, id) && KNOWN_CHARACTERS.has(id),
    ),
    unknown: unique.filter((id) => !Object.hasOwn(ROLE_SUPPORT, id) && !KNOWN_CHARACTERS.has(id)),
    jinxes,
  };
}
