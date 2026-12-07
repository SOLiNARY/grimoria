import type { Role, RoleId, Script } from "./types.js";

export type ParseFailureCode = "unknown" | "unsupported" | "traveller" | "script";

export interface ParseFailure {
  ok: false;
  code: ParseFailureCode;
  error: string;
  unknown: RoleId[];
  knownUnsupported: RoleId[];
  travellers: RoleId[];
}

type ParseResult = { ok: true; script: Script; travellers: RoleId[] } | ParseFailure;

// Scenario (script) definitions and Blood on the Clocktower script import.
// Pure data and parsing: no DOM, no storage, no window access.
import { ALL_ROLES, BMR_ALL, SNV_ALL, roleTeam } from "./rules.ts";
import { roleSupport } from "./support.ts";

// Official scripts known to the picker. All three core scenarios have a rules
// implementation; Sects and Violets is host-adjudicated like Bad Moon Rising.
export const OFFICIAL_SCRIPTS = [
  {
    id: "tb",
    name: "Trouble Brewing",
    edition: "tb",
    supported: true,
    roleCount: ALL_ROLES.length,
  },
  {
    id: "bmr",
    name: "Bad Moon Rising",
    edition: "bmr",
    supported: true,
    roleCount: BMR_ALL.length,
  },
  {
    id: "snv",
    name: "Sects and Violets",
    edition: "snv",
    supported: true,
    roleCount: SNV_ALL.length,
  },
];

export const SCRIPT_SOURCES = ["official", "file", "url", "clipboard", "text"];

export function troubleBrewingScript(): Script {
  return {
    id: "tb",
    name: "Trouble Brewing",
    edition: "tb",
    source: "official",
    roles: ALL_ROLES.slice(),
  };
}

export function badMoonRisingScript(): Script {
  return {
    id: "bmr",
    name: "Bad Moon Rising",
    edition: "bmr",
    source: "official",
    roles: BMR_ALL.slice(),
  };
}

export function sectsAndVioletsScript(): Script {
  return {
    id: "snv",
    name: "Sects and Violets",
    edition: "snv",
    source: "official",
    roles: SNV_ALL.slice(),
  };
}

function scriptIdFor(name: string, roles: RoleId[]): string {
  const text = name + "|" + roles.join(",");
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return "custom-" + hash.toString(36);
}

const record = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function metaOf(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) {
    const entry = value.find((item) => record(item).id === "_meta");
    return record(entry);
  }
  const holder = record(value);
  return record(holder._meta || holder.meta);
}

function collectIds(value: unknown): RoleId[] | null {
  if (Array.isArray(value)) {
    const ids: RoleId[] = [];
    for (const item of value) {
      if (typeof item === "string") ids.push(item);
      else {
        const id = record(item).id;
        if (typeof id === "string" && id !== "_meta") ids.push(id);
      }
    }
    return ids;
  }
  const holder = record(value);
  if (Array.isArray(holder.roles)) return collectIds(holder.roles);
  if (Array.isArray(holder.script)) return collectIds(holder.script);
  if (typeof holder.id === "string" && holder.id !== "_meta") return [holder.id];
  return null;
}

function scriptName(value: unknown, meta: Record<string, unknown>, fallback: string): string {
  const holder = record(value);
  const candidates = [meta.name, holder.name, holder.title, fallback];
  const found = candidates.find(
    (name): name is string => typeof name === "string" && Boolean(name.trim()),
  );
  return found ? found.trim().slice(0, 80) : "Свой сценарий";
}

function scriptAuthor(value: unknown, meta: Record<string, unknown>): string {
  const holder = record(value);
  const candidates = [meta.author, holder.author];
  const found = candidates.find(
    (name): name is string => typeof name === "string" && Boolean(name.trim()),
  );
  return found ? found.trim().slice(0, 80) : "";
}

// Accepts the formats produced by the official script tool and common
// community archives: an array of role objects with an optional _meta entry,
// an array of role ids, or an object with `roles` and `_meta`.
export function parseScript(
  text: unknown,
  catalog: Role[] = [],
  source: string = "file",
  fallbackName: string = "Свой сценарий",
): ParseResult {
  const found = {
    unknown: [] as RoleId[],
    knownUnsupported: [] as RoleId[],
    travellers: [] as RoleId[],
  };
  const fail = (code: ParseFailureCode, error: string): ParseFailure => ({
    ok: false,
    code,
    error,
    unknown: found.unknown,
    knownUnsupported: found.knownUnsupported,
    travellers: found.travellers,
  });
  let value;
  if (typeof text === "string") {
    try {
      value = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch (error) {
      return fail(
        "script",
        "Не удалось прочитать JSON: " + (error instanceof Error ? error.message : String(error)),
      );
    }
  } else {
    value = text;
  }
  if (!value || typeof value !== "object") {
    return fail("script", "Сценарий должен быть JSON-массивом ролей или объектом с полем roles.");
  }

  const ids = collectIds(value);
  if (!ids || !ids.length) {
    return fail("script", "В сценарии не найдено ни одной роли.");
  }

  const meta = metaOf(value);
  const byId = new Map(catalog.map((role) => [role.id, role]));
  const { unknown, knownUnsupported, travellers } = found;
  const roles: RoleId[] = [];
  for (const id of ids) {
    if (byId.get(id)?.team === "traveller") {
      if (!travellers.includes(id)) travellers.push(id);
      continue;
    }
    const status = roleSupport(id).status;
    if (status === "implemented") {
      if (!roles.includes(id)) roles.push(id);
    } else if (status === "known-unsupported") {
      if (!knownUnsupported.includes(id)) knownUnsupported.push(id);
    } else if (!unknown.includes(id)) {
      unknown.push(id);
    }
  }

  const name = scriptName(value, meta, fallbackName);
  if (unknown.length) {
    return fail(
      "unknown",
      "Неизвестные роли: " + unknown.join(", ") + ". Проверьте написание идентификаторов.",
    );
  }
  if (knownUnsupported.length) {
    const labels = knownUnsupported.map((id) => {
      const role = byId.get(id);
      return role && role.name ? role.name : id;
    });
    return fail(
      "unsupported",
      "Движок поддерживает Trouble Brewing, Bad Moon Rising и Sects and Violets. Не поддерживаются: " +
        labels.join(", ") +
        ".",
    );
  }
  if (roles.length < 5) {
    return fail("script", "В сценарии должно быть не меньше пяти ролей.");
  }
  for (const team of ["townsfolk", "minion", "demon"]) {
    if (!roles.some((id) => roleTeam(id) === team)) {
      return fail("script", "В сценарии нет ни одной роли команды «" + teamLabel(team) + "».");
    }
  }

  return {
    ok: true,
    script: {
      id: scriptIdFor(name, roles),
      name,
      edition: "custom",
      source: SCRIPT_SOURCES.includes(source) ? source : "file",
      author: scriptAuthor(value, meta),
      roles,
    },
    travellers,
  };
}

function teamLabel(team: string): string {
  return (
    {
      townsfolk: "Горожане",
      outsider: "Изгои",
      minion: "Приспешники",
      demon: "Демоны",
    }[team] || team
  );
}
