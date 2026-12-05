import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { canonicalState, fingerprintOf, identityOf } from "./command-state.ts";
import { SUPPORTED_RULESET_VERSIONS } from "./command-versions.ts";
import { replay } from "./replay.ts";
import type { GameState } from "../model/types.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MANIFEST = JSON.parse(
  readFileSync(ROOT + "fixtures/persistence/released-saves.json", "utf8"),
) as {
  released: {
    id: string;
    path: string;
    blob: string;
    firstRelease: string;
    releases: string[];
    script: string;
  }[];
  totals: Record<string, number>;
};
const VERSIONS = JSON.parse(
  readFileSync(ROOT + "fixtures/persistence/ruleset-versions.json", "utf8"),
) as { versions: { version: string; releasedSave: boolean }[] };

function gameOf(raw: unknown): GameState {
  const value = raw as { game?: GameState };
  return value.game ?? (raw as GameState);
}

function gitBlob(text: string): string {
  return createHash("sha1")
    .update("blob " + Buffer.byteLength(text) + "\0")
    .update(text)
    .digest("hex");
}

function assertLedger(entry: { fingerprint?: unknown; identity?: unknown }, where: string): void {
  const fingerprint = typeof entry.fingerprint === "string" ? entry.fingerprint : null;
  const identity = typeof entry.identity === "string" ? entry.identity : null;
  assert.ok(fingerprint || identity, where + " has a fingerprint or identity");
  if (identity) assert.match(identity, /^[0-9a-f]{32}$/, where + " identity");
  if (fingerprint && identity) {
    assert.equal(identity, identityOf(fingerprint), where + " identity matches fingerprint");
  }
}

test("every committed released save has exact provenance and a valid ledger", () => {
  assert.equal(MANIFEST.released.length, MANIFEST.totals.releasedSaves);
  for (const script of ["tb", "bmr", "snv"])
    assert.equal(
      MANIFEST.released.filter((item) => item.script === script).length,
      MANIFEST.totals[script],
      script + " saves",
    );
  for (const item of MANIFEST.released) {
    const text = readFileSync(ROOT + item.path, "utf8");
    assert.equal(gitBlob(text), item.blob, item.id + " blob");
    assert.ok(item.firstRelease.startsWith("v"), item.id + " release");
    assert.equal(item.releases[0], item.firstRelease, item.id + " first release");
    assert.ok(item.releases.includes("v0.14.0"), item.id + " released through v0.14.0");
    const game = gameOf(JSON.parse(text));
    assert.equal(game.v, 4, item.id + " schema");
    for (const [id, record] of Object.entries(game.applied || {})) {
      assertLedger(
        { fingerprint: record.fingerprint, identity: record.identity },
        item.id + " applied " + id,
      );
    }
    for (const entry of game.journal?.entries || []) {
      assertLedger({ fingerprint: entry.fingerprint }, item.id + " entry " + entry.id);
      assert.equal(
        entry.fingerprint,
        fingerprintOf(
          {
            id: entry.id,
            type: entry.type,
            payload: entry.payload || {},
            at: entry.at,
            rulesetVersion: entry.rulesetVersion,
          },
          entry.rulesetVersion,
        ),
        item.id + " fingerprint " + entry.id,
      );
    }
  }
});

test("every committed released save replays to its canonical state", () => {
  for (const item of MANIFEST.released) {
    const game = gameOf(JSON.parse(readFileSync(ROOT + item.path, "utf8")));
    const result = replay(game.journal);
    assert.equal(result.ok, true, item.id + ": " + (result.ok ? "" : result.error));
    if (!result.ok) continue;
    assert.deepEqual(canonicalState(result.state), canonicalState(game), item.id);
  }
});

test("the corpus covers every accepted ruleset identity", () => {
  assert.deepEqual(
    VERSIONS.versions.map((entry) => entry.version),
    [...SUPPORTED_RULESET_VERSIONS],
  );
  assert.equal(
    VERSIONS.versions.filter((entry) => entry.releasedSave).length,
    MANIFEST.totals.releasedRulesetVersions,
  );
  assert.equal(
    VERSIONS.versions.filter((entry) => !entry.releasedSave).length,
    MANIFEST.totals.rulesetVersionsRequired - MANIFEST.totals.releasedRulesetVersions,
  );
});

test("the 18-entry legacy journal is present and replays", () => {
  const game = gameOf(
    JSON.parse(readFileSync(ROOT + "src/core/engine/fixtures/legacy-setup-zero-game.json", "utf8")),
  );
  assert.equal(game.journal?.entries.length, 18);
  assert.equal(game.journal?.entries[2]?.id, "zero-3");
  const result = replay(game.journal);
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (result.ok) assert.deepEqual(canonicalState(result.state), canonicalState(game));
});
