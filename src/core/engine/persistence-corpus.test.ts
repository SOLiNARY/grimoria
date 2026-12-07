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

test("a Tea Lady night recorded before the good-neighbours fix still replays its prevention", () => {
  // Recorded at tb-bmr-snv-2026-12-05.1, 5 players, second night: the Zombuul's
  // first death and two corrections leave the Tea Lady on seat 2 with a single
  // registered-alive good neighbour on seat 1. Her own true Gossip statement
  // kills seat 1, the Tea Lady prevents it, and the journal records that. The
  // fix requires two good neighbours, so replay must keep the recorded
  // survivor instead of applying the new rule.
  const game = gameOf(
    JSON.parse(
      readFileSync(
        ROOT + "src/core/engine/fixtures/legacy-tealady-single-neighbour-game.json",
        "utf8",
      ),
    ),
  );
  assert.equal(game.night.number, 2);
  assert.equal(game.players["1"].alive, true, "the recorded neighbour survived");
  assert.equal(game.deaths.length, 1, "only the Zombuul's first death is recorded");
  assert.equal(
    game.log.some((entry) => entry.consequence === "prevented"),
    true,
    "the Tea Lady's prevention is in the log",
  );
  const result = replay(game.journal);
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (!result.ok) return;
  assert.deepEqual(canonicalState(result.state), canonicalState(game));
  assert.equal(result.state.players["1"].alive, true, "replay keeps the recorded survivor");
});

test("a Chambermaid night recorded before the declined-wake fix still replays one wake", () => {
  // Recorded at tb-bmr-snv-2026-12-05.1, 8 players, second night: the Sailor
  // woke, the Assassin woke and declined, the Courtier stepped through. The
  // recorded answer is one. The new ruleset counts the declined Assassin too,
  // so replay must keep the count the journal was saved with.
  const game = gameOf(
    JSON.parse(
      readFileSync(
        ROOT + "src/core/engine/fixtures/legacy-chambermaid-declined-wake-game.json",
        "utf8",
      ),
    ),
  );
  const chambermaid = game.night.queue.find((step) => step.roleId === "chambermaid")!;
  assert.deepEqual(
    chambermaid.given,
    { kind: "number", value: 1, impaired: false, needsChoice: false, options: [] },
    "the recorded answer counts only the Sailor",
  );
  const assassin = game.night.queue.find((step) => step.roleId === "assassin")!;
  assert.equal(assassin.skipped, true, "the Assassin woke and declined");
  assert.equal(assassin.optional, true);
  const result = replay(game.journal);
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (!result.ok) return;
  assert.deepEqual(canonicalState(result.state), canonicalState(game));
  const again = result.state.night.queue.find((step) => step.roleId === "chambermaid")!;
  assert.deepEqual(again.given, chambermaid.given, "replay never recounts the declined wake");
});

test("a Shabaloth night recorded before the attack-order fix still replays its marked death order", () => {
  // Recorded at tb-bmr-snv-2026-12-05.1: the step chose players 2 then 3, the
  // outcome marked 3 before 2, and the saved deaths array kept that marked
  // order. The new rule resolves in the chosen order, so replay must keep the
  // recorded order instead (Shabaloth r3265, Po r3266).
  const game = gameOf(
    JSON.parse(
      readFileSync(ROOT + "src/core/engine/fixtures/legacy-attack-order-game.json", "utf8"),
    ),
  );
  const step = game.night.queue.find((candidate) => candidate.roleId === "shabaloth")!;
  assert.deepEqual(step.targetIds, ["2", "3"], "the chosen order is 2 then 3");
  assert.deepEqual(
    game.deaths.map((death) => death.playerId),
    ["3", "2"],
    "the recorded deaths are in the marked order",
  );
  const result = replay(game.journal);
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (!result.ok) return;
  assert.deepEqual(canonicalState(result.state), canonicalState(game));
  assert.deepEqual(
    result.state.deaths.map((death) => death.playerId),
    ["3", "2"],
    "replay keeps the recorded death order",
  );
});

test("a Moonchild choice recorded before the registered-dead rule still replays", () => {
  // Recorded at tb-bmr-snv-2026-12-05.1: the Moonchild asked for the Zombuul
  // after its first death, so the target is alive but registers dead. The old
  // check accepted it; the rule from tb-bmr-snv-2026-12-06.5 refuses it, so the
  // gate must keep the recorded acceptance and its stored choice (Moonchild
  // r3281, issue #629).
  const game = gameOf(
    JSON.parse(
      readFileSync(
        ROOT + "src/core/engine/fixtures/legacy-moonchild-registered-dead-game.json",
        "utf8",
      ),
    ),
  );
  assert.equal(game.players["6"].alive, true);
  assert.equal(game.players["6"].registeredDead, true);
  assert.equal(game.players["4"].used?.moonchildTarget, "6");
  const result = replay(game.journal);
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (!result.ok) return;
  assert.deepEqual(canonicalState(result.state), canonicalState(game));
  assert.equal(result.state.players["4"].used?.moonchildTarget, "6");
});

test("an old Gambler step recorded without a character still replays", () => {
  // Recorded at tb-bmr-snv-2026-12-05.1: the second night's Gambler step was
  // completed on a target alone, so the journal carries no guess and the step
  // has no mandatory-choice marker. A save made before PR #636 must replay to
  // exactly that state (Gambler r3073, issue #629).
  const file = ROOT + "src/core/engine/fixtures/legacy-gambler-guess-game.json";
  const game = gameOf(JSON.parse(readFileSync(file, "utf8")));
  const step = game.night.queue.find((candidate) => candidate.roleId === "gambler")!;
  assert.equal(game.night.number, 2);
  assert.equal(step.done, true);
  assert.deepEqual(step.targetIds, ["2"]);
  assert.equal(step.requiresRoleChoice, undefined, "the old journal has no marker");
  assert.equal(game.deaths.length, 0, "the recorded guess cost the Gambler nothing");
  const result = replay(game.journal);
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (!result.ok) return;
  assert.deepEqual(canonicalState(result.state), canonicalState(game));
  const again = result.state.night.queue.find((candidate) => candidate.roleId === "gambler")!;
  assert.equal(again.done, true, "the recorded completion still stands");
  assert.equal(again.requiresRoleChoice, undefined, "replay never adds the marker");
});

test("an old Innkeeper note recorded before the truth fix still replays", () => {
  // Recorded at tb-bmr-snv-2026-12-05.1: the Innkeeper chose themself and
  // recorded the old note that claimed a protection. Replay must keep that
  // noteKey and text byte-identical, and the state must not be rewritten
  // (Innkeeper r3305, issue #629).
  const file = ROOT + "src/core/engine/fixtures/legacy-innkeeper-note-game.json";
  const game = gameOf(JSON.parse(readFileSync(file, "utf8")));
  const step = game.night.queue.find((candidate) => candidate.roleId === "innkeeper")!;
  assert.equal(step.done, true);
  assert.equal(step.noteKey, "note.bmr.innkeeperChoice");
  assert.equal(step.note, "Защищены: P1, P2. Пьян до заката: P1.");
  assert.deepEqual(step.noteVars, { targets: "P1, P2", drunk: "P1" });
  const result = replay(game.journal);
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (!result.ok) return;
  assert.deepEqual(canonicalState(result.state), canonicalState(game));
  const again = result.state.night.queue.find((candidate) => candidate.roleId === "innkeeper")!;
  assert.equal(again.noteKey, "note.bmr.innkeeperChoice", "replay never rewrites the note");
  assert.equal(again.note, step.note);
});

test("a Professor's old journal still wakes the Grandmother at her printed slot", () => {
  // Recorded at tb-bmr-snv-2026-12-05.1: the Professor brings the dead
  // Grandmother back on night 2, and her start-knowing step stays at her
  // printed slot. The new ruleset would wake her right after the Professor, so
  // replay must keep the queue this journal was built with (Professor r3298).
  const file = ROOT + "src/core/engine/fixtures/legacy-resurrected-knowing-game.json";
  const game = gameOf(JSON.parse(readFileSync(file, "utf8")));
  const recorded = game.night.queue.find((step) => step.roleId === "grandmother")!;
  assert.equal(recorded.order, 17, "the Grandmother's printed slot on every other night");
  assert.equal(recorded.actorId, "2");
  assert.equal(game.players["2"].alive, true, "the recorded resurrection landed");
  const result = replay(game.journal);
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (!result.ok) return;
  assert.deepEqual(canonicalState(result.state), canonicalState(game));
  const again = result.state.night.queue.find((step) => step.roleId === "grandmother")!;
  assert.equal(again.order, 17, "replay keeps the printed slot");
  assert.equal(again.actorId, "2");
  assert.equal(again.infoKind, "character", "still the start-knowing declaration");
});

test("a first night recorded before the pretend fix still replays its Minion tips", () => {
  // Recorded at tb-bmr-snv-2026-12-05.1, 11 players, the Lunatic shown the
  // Pukka: the Lunatic step carries the old 2-target Minion tip and no pretend
  // pick. The new ruleset would give it one pretend target, so replay must
  // keep the queue this journal was built with (Lunatic r3112, Pukka r3249).
  const file = ROOT + "src/core/engine/fixtures/legacy-lunatic-pretend-game.json";
  const game = gameOf(JSON.parse(readFileSync(file, "utf8")));
  const lunatic = game.night.queue.find((step) => step.roleId === "lunatic")!;
  assert.equal(game.setup.lunaticShownId, "pukka");
  assert.equal(lunatic.minTargets, 2, "the recorded step is the two Minion tips");
  assert.equal(lunatic.pretend, undefined, "the old journal has no pretend flag");
  const result = replay(game.journal);
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (!result.ok) return;
  assert.deepEqual(canonicalState(result.state), canonicalState(game));
  const again = result.state.night.queue.find((step) => step.roleId === "lunatic")!;
  assert.deepEqual(again.targetIds, ["3", "4"], "the recorded tips still complete");
  assert.equal(again.pretend, undefined, "replay never adds the flag");
});

test("a Shabaloth journal with one killing death for two targets still replays before #645", () => {
  const game = gameOf(
    JSON.parse(
      readFileSync(ROOT + "src/core/engine/fixtures/legacy-bmr-partial-death-game.json", "utf8"),
    ),
  );
  const recorded = game.journal?.entries.at(-1);
  assert.equal(recorded?.type, "completeNightStep");
  assert.deepEqual(recorded?.payload?.targetIds, ["2", "4"]);
  assert.deepEqual(recorded?.payload?.deathIds, ["2"]);
  const result = replay(game.journal!);
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (!result.ok) return;
  assert.deepEqual(canonicalState(result.state), canonicalState(game));
  assert.equal(result.state.players["2"].alive, false, "the recorded death stays");
  assert.equal(result.state.players["4"].alive, true, "the unrecorded target stays alive");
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
