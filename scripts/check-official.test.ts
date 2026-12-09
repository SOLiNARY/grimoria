// verify-exempt: run by the CI lint job
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { KNOWN_CHARACTER_IDS } from "../src/core/model/known-characters.ts";
import type { ManifestEntry } from "./check-official.ts";

const SCRIPT = fileURLToPath(new URL("./check-official.ts", import.meta.url));
const roots: string[] = [];

after(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

// A fixture roster that matches the committed known-character module.
const ROSTER = `${JSON.stringify(
  KNOWN_CHARACTER_IDS.map((id) => ({ id })),
  null,
  2,
)}\n`;

function entry(name: string, content: string, extra: Partial<ManifestEntry> = {}): ManifestEntry {
  return {
    path: `docs/official/${name}`,
    source: `https://example.test/${name}`,
    retrieved: "2026-11-15",
    sha256: sha(content),
    ...extra,
  };
}

async function fixture({
  files = {},
  entries = [],
  matrix = "",
}: {
  entries?: ManifestEntry[];
  files?: Record<string, string>;
  matrix?: string;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "official-check-"));
  roots.push(root);
  await mkdir(join(root, "docs", "official"), { recursive: true });
  await writeFile(join(root, "docs", "rules-matrix.md"), matrix);
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, "docs", "official", name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  const manifest = { version: 1, files: entries };
  await writeFile(
    join(root, "docs", "official", "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return root;
}

function run(root: string) {
  return spawnSync(process.execPath, [SCRIPT, "--root", root], { encoding: "utf8" });
}

test("a tree that matches the manifest passes and writes nothing", async () => {
  const root = await fixture({
    files: { "roles.json": ROSTER },
    entries: [entry("roles.json", ROSTER)],
  });
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 entr/);
});

test("one changed byte fails with a hash mismatch", async () => {
  const root = await fixture({
    files: { "roles.json": ROSTER + "\n" },
    entries: [entry("roles.json", ROSTER)],
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /hash mismatch/);
  assert.match(result.stderr, /roles\.json/);
});

test("a file without a manifest entry fails", async () => {
  const root = await fixture({
    files: { "roles.json": ROSTER, "extra.json": "{}\n" },
    entries: [entry("roles.json", ROSTER)],
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no manifest entry/);
  assert.match(result.stderr, /extra\.json/);
});

test("a manifest entry without a file fails", async () => {
  const root = await fixture({
    files: {},
    entries: [entry("gone.json", "[]\n")],
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing/);
  assert.match(result.stderr, /gone\.json/);
});

test("a localOnly marker on a committed snapshot fails", async () => {
  const root = await fixture({
    files: { "roles.json": ROSTER },
    entries: [
      entry("roles.json", ROSTER),
      entry("wiki/Washerwoman.r2630.wikitext", "text", { localOnly: true }),
    ],
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /must not be marked localOnly/);
  assert.match(result.stderr, /missing from the working tree/);
});

test("a present localOnly snapshot fails on the marker and the hash", async () => {
  const root = await fixture({
    files: { "wiki/Washerwoman.r2630.wikitext": "edited" },
    entries: [entry("wiki/Washerwoman.r2630.wikitext", "text", { localOnly: true })],
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /must not be marked localOnly/);
  assert.match(result.stderr, /hash mismatch/);
});

test("manifest.json and README.md need no entry", async () => {
  const root = await fixture({
    files: { "README.md": "# Official\n" },
    entries: [],
  });
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
});

const PIN_MATRIX =
  "| [Washerwoman](https://wiki.bloodontheclocktower.com/index.php?title=Washerwoman&oldid=2630) | r2630 |\n";

test("a pinned revision without a manifest entry fails", async () => {
  const root = await fixture({
    files: { "roles.json": ROSTER },
    entries: [entry("roles.json", ROSTER)],
    matrix: PIN_MATRIX,
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Washerwoman r2630 has no manifest entry/);
});

test("a covered pin passes", async () => {
  const root = await fixture({
    files: { "wiki/Washerwoman.r2630.wikitext": "text" },
    entries: [
      entry("wiki/Washerwoman.r2630.wikitext", "text", {
        title: "Washerwoman",
        revid: 2630,
      }),
    ],
    matrix: PIN_MATRIX,
  });
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
});

test("a missing shared-rule snapshot fails", async () => {
  const root = await fixture({
    entries: [
      entry("wiki/Glossary.r1.wikitext", "text", {
        title: "Glossary",
        revid: 1,
      }),
    ],
    matrix:
      "| [Glossary](https://wiki.bloodontheclocktower.com/index.php?title=Glossary&oldid=1) | r1 |\n",
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Glossary r1 has no committed snapshot/);
});

const ABILITY = "You start knowing that 1 of 2 players is a particular Townsfolk.";
const SNAPSHOT = `== Summary ==\n"${ABILITY}"\n`;
const abilityMatrix = (ability: string): string =>
  "| `washerwoman` [r2630](https://wiki.bloodontheclocktower.com/index.php?title=Washerwoman&oldid=2630) " +
  `\`TB-WASHERWOMAN-01\` | ${ability} | First night |\n`;

test("a matrix ability that matches the pinned Summary passes", async () => {
  const root = await fixture({
    files: { "wiki/Washerwoman.r2630.wikitext": SNAPSHOT },
    entries: [
      entry("wiki/Washerwoman.r2630.wikitext", SNAPSHOT, {
        title: "Washerwoman",
        revid: 2630,
      }),
    ],
    matrix: abilityMatrix(ABILITY),
  });
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
});

test("a matrix ability that differs from the pinned Summary fails", async () => {
  const root = await fixture({
    files: { "wiki/Washerwoman.r2630.wikitext": SNAPSHOT },
    entries: [
      entry("wiki/Washerwoman.r2630.wikitext", SNAPSHOT, {
        title: "Washerwoman",
        revid: 2630,
      }),
    ],
    matrix: abilityMatrix("You start knowing that 1 of 3 players is a particular Townsfolk."),
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /matrix line 1 ability for washerwoman differs from Washerwoman r2630/,
  );
});

test("a pinned ability row without a snapshot fails", async () => {
  const root = await fixture({
    entries: [
      entry("wiki/Washerwoman.r2630.wikitext", SNAPSHOT, {
        title: "Washerwoman",
        revid: 2630,
      }),
    ],
    matrix: abilityMatrix(ABILITY),
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /snapshot is missing/);
});

test("a roster that drifts from the known ids fails with the regeneration hint", async () => {
  const drift = `${JSON.stringify(
    [...KNOWN_CHARACTER_IDS, "extrarole"].map((id) => ({ id })),
    null,
    2,
  )}\n`;
  const root = await fixture({
    files: { "roles.json": drift },
    entries: [entry("roles.json", drift)],
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /differs from src\/core\/model\/known-characters\.ts/);
  assert.match(result.stderr, /--write-known-roster/);
});

test("--write-known-roster writes nothing outside the repo root", async () => {
  const root = await fixture({
    files: { "roles.json": ROSTER },
    entries: [entry("roles.json", ROSTER)],
  });
  const result = spawnSync(process.execPath, [SCRIPT, "--root", root, "--write-known-roster"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(root, "src", "core", "model", "known-characters.ts")), false);
});
