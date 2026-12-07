import {
  preservesHistoricalReads,
  validatedNotebook,
  type NotebookRead,
  type NotebookStorage,
  type NotebookWrite,
} from "../../application/intel/model.ts";

export const INTEL_NOTEBOOK_KEY = "pg.intel.tb.v1";
type Disk = Pick<Storage, "getItem" | "setItem"> &
  Partial<Pick<Storage, "key" | "length" | "removeItem">>;
const invalid = { ok: false, error: "invalid" } as const;
const unavailable = { ok: false, error: "unavailable" } as const;
const stale = { ok: false, error: "stale" } as const;

function decode(raw: string | null): NotebookRead {
  if (raw === null) return { ok: true, notebook: null, revision: 0 };
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object" || !("revision" in data) || !("notebook" in data))
      return invalid;
    if (
      typeof data.revision !== "number" ||
      !Number.isSafeInteger(data.revision) ||
      data.revision < 1
    )
      return invalid;
    if (data.notebook === null && "recovered" in data && data.recovered === true)
      return { ok: true, notebook: null, revision: data.revision };
    const notebook = validatedNotebook(data.notebook, "stored");
    return notebook ? { ok: true, notebook, revision: data.revision } : invalid;
  } catch {
    return invalid;
  }
}

// In browsers without Web Locks, a short-lived per-writer intent prevents
// overlapping read/compare/write operations. Abandoned intents expire.
function withIntent<T>(disk: Disk, commit: () => T, busy: T): T {
  if (!disk.key || disk.length === undefined || !disk.removeItem) return commit();
  const prefix = INTEL_NOTEBOOK_KEY + ".intent.";
  const writer =
    prefix + (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2));
  const expires = Date.now() + 5000;
  disk.setItem(writer, String(expires));
  try {
    const keys = Array.from({ length: disk.length }, (_, i) => disk.key?.(i));
    for (const key of keys) {
      if (!key || !key.startsWith(prefix) || key === writer) continue;
      if (Number(disk.getItem(key)) > Date.now()) return busy;
      disk.removeItem(key);
    }
    if (Date.now() >= expires || disk.getItem(writer) !== String(expires)) return busy;
    return commit();
  } finally {
    try {
      disk.removeItem(writer);
    } catch {
      // The already committed result remains valid; an orphaned intent expires.
    }
  }
}

export function createIntelNotebookStorage(target?: Disk): NotebookStorage {
  const storage = (): Disk => target ?? localStorage;
  let damaged: { raw: string; backup?: string } | null = null;
  const read = (): NotebookRead => {
    try {
      const raw = storage().getItem(INTEL_NOTEBOOK_KEY);
      const current = decode(raw);
      if (current.ok) damaged = null;
      else if (raw !== null && damaged?.raw !== raw) damaged = { raw };
      return current;
    } catch {
      return unavailable;
    }
  };
  async function exclusive<T extends NotebookRead | NotebookWrite>(
    work: () => T,
    busy: T,
  ): Promise<T | typeof unavailable> {
    const attempt = () => {
      try {
        return withIntent(storage(), work, busy);
      } catch {
        return unavailable;
      }
    };
    try {
      if (globalThis.navigator?.locks)
        return await globalThis.navigator.locks.request(INTEL_NOTEBOOK_KEY, attempt);
    } catch {
      // A denied lock manager still permits the localStorage intent path.
    }
    return attempt();
  }
  return {
    read,
    recover() {
      const confirmed = damaged;
      return exclusive<NotebookRead>(() => {
        const disk = storage();
        const raw = disk.getItem(INTEL_NOTEBOOK_KEY);
        const current = decode(raw);
        if (current.ok) return current;
        if (!confirmed || confirmed.raw !== raw) return invalid;
        if (!confirmed.backup || disk.getItem(confirmed.backup) !== raw) {
          const prefix = INTEL_NOTEBOOK_KEY + ".broken." + Date.now();
          let key = prefix,
            suffix = 0;
          while (disk.getItem(key) !== null) key = prefix + "." + ++suffix;
          disk.setItem(key, confirmed.raw);
          if (disk.getItem(key) !== raw) return unavailable;
          confirmed.backup = key;
        }
        const beforeReset = disk.getItem(INTEL_NOTEBOOK_KEY);
        if (beforeReset !== raw) return decode(beforeReset);
        // Begin a new revision range so a writer from the damaged notebook
        // cannot overwrite a newly recovered book with its old counter.
        const revision = Date.now();
        disk.setItem(
          INTEL_NOTEBOOK_KEY,
          JSON.stringify({ revision, notebook: null, recovered: true }),
        );
        damaged = null;
        return { ok: true, notebook: null, revision };
      }, unavailable);
    },
    async write(expectedRevision, proposed) {
      const notebook = validatedNotebook(proposed, "stored");
      if (
        !notebook ||
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0 ||
        expectedRevision === Number.MAX_SAFE_INTEGER
      )
        return invalid;
      const commit = (): NotebookWrite => {
        const prior = read();
        if (!prior.ok) return prior;
        if (prior.revision !== expectedRevision) return stale;
        if (!preservesHistoricalReads(prior.notebook, notebook)) return invalid;
        const revision = prior.revision + 1;
        storage().setItem(INTEL_NOTEBOOK_KEY, JSON.stringify({ revision, notebook }));
        return { ok: true, revision };
      };
      return exclusive<NotebookWrite>(commit, stale);
    },
  };
}
