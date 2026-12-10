// Journals captured from the two draft identities: tb-bmr-snv-2026-12-06
// (PR #626) and tb-bmr-snv-2026-12-06.11 (the #647 head at 4bc545c0). The
// full build is .12. One number, .11, also named the local #629 merge; its
// journal must be refused, not guessed, and the source file must stay as it is.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createGame, importGame } from "../model/state.ts";
import { canonicalState } from "./command-state.ts";
import { applyCommand } from "./index.ts";
import { journalIntegrity } from "./import-integrity.ts";
import { replay } from "./replay.ts";
import {
  FULL_RULESET_VERSION,
  RULE_FOLLOWUPS_RULESET_VERSION,
  GOON_ALIGNMENT_RULESET_VERSION,
  MOONCHILD_ANNOUNCEMENT_RULESET_VERSION,
  GODFATHER_RETURN_CARD_RULESET_VERSION,
  LIBRARIAN_WAKE_ZERO_RULESET_VERSION,
  LATE_TWIN_WIN_RULESET_VERSION,
  SEAMSTRESS_REGISTRATION_RULESET_VERSION,
  REGISTERED_DEAD_NOMINATOR_RULESET_VERSION,
  SV_MAYOR_REDIRECT_RULESET_VERSION,
  SAVANT_VISIT_HISTORY_RULESET_VERSION,
  JUGGLER_HOLDER_DAY_RULESET_VERSION,
  BORROWED_MINSTREL_RULESET_VERSION,
  RULESET_VERSION,
  SV_COMMAND_CONTRACTS_RULESET_VERSION,
  TOKEN_REVEALS_RULESET_VERSION,
} from "./command-versions.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MANIFEST = JSON.parse(
  readFileSync(ROOT + "fixtures/persistence/draft-saves.json", "utf8"),
) as {
  saves: Array<{
    id: string;
    path: string;
    rulesetVersion: string;
    capturedFrom: string;
    status: "compatible" | "incompatible";
    reason: string;
  }>;
};

function load(entry: { path: string }) {
  const text = readFileSync(ROOT + entry.path, "utf8");
  const imported = importGame(text);
  if (!imported.ok) throw new Error(imported.error);
  assert.equal(imported.ok, true, entry.path);
  return { text, state: imported.state };
}

test("new games combine the mixed-script and day-action fixes and keep earlier ruleset identities readable", () => {
  assert.equal(RULESET_VERSION, "tb-bmr-snv-2026-12-11.2");
  assert.equal(BORROWED_MINSTREL_RULESET_VERSION, "tb-bmr-snv-2026-12-11.1");
  assert.equal(JUGGLER_HOLDER_DAY_RULESET_VERSION, "tb-bmr-snv-2026-12-11");
  assert.equal(SAVANT_VISIT_HISTORY_RULESET_VERSION, "tb-bmr-snv-2026-12-10.1");
  assert.equal(SV_MAYOR_REDIRECT_RULESET_VERSION, "tb-bmr-snv-2026-12-10");
  assert.equal(REGISTERED_DEAD_NOMINATOR_RULESET_VERSION, "tb-bmr-snv-2026-12-06.23");
  assert.equal(SEAMSTRESS_REGISTRATION_RULESET_VERSION, "tb-bmr-snv-2026-12-06.22");
  assert.equal(LATE_TWIN_WIN_RULESET_VERSION, "tb-bmr-snv-2026-12-06.21");
  assert.equal(LIBRARIAN_WAKE_ZERO_RULESET_VERSION, "tb-bmr-snv-2026-12-06.20");
  assert.equal(GODFATHER_RETURN_CARD_RULESET_VERSION, "tb-bmr-snv-2026-12-06.19");
  assert.equal(MOONCHILD_ANNOUNCEMENT_RULESET_VERSION, "tb-bmr-snv-2026-12-06.18");
  assert.equal(GOON_ALIGNMENT_RULESET_VERSION, "tb-bmr-snv-2026-12-06.17");
  assert.equal(RULE_FOLLOWUPS_RULESET_VERSION, "tb-bmr-snv-2026-12-06.16");
  assert.equal(FULL_RULESET_VERSION, "tb-bmr-snv-2026-12-06.12");
});

test("both draft identities are kept apart: .12-06 is the token reveal, .11 is the #630 contracts", () => {
  assert.equal(TOKEN_REVEALS_RULESET_VERSION, "tb-bmr-snv-2026-12-06");
  assert.equal(SV_COMMAND_CONTRACTS_RULESET_VERSION, "tb-bmr-snv-2026-12-06.11");
  assert.notEqual(TOKEN_REVEALS_RULESET_VERSION, SV_COMMAND_CONTRACTS_RULESET_VERSION);
  assert.notEqual(SV_COMMAND_CONTRACTS_RULESET_VERSION, FULL_RULESET_VERSION);
});

test("every compatible draft journal replays to its captured state", () => {
  for (const entry of MANIFEST.saves.filter((save) => save.status === "compatible")) {
    const { state } = load(entry);
    assert.equal(state.journal?.entries.at(-1)?.rulesetVersion, entry.rulesetVersion, entry.id);
    assert.equal(journalIntegrity(state), null, entry.id + " has no integrity failure");
    const replayed = replay(state.journal!);
    assert.equal(replayed.ok, true, entry.id + ": " + (replayed.ok ? "" : replayed.error));
    if (!replayed.ok) continue;
    assert.deepEqual(canonicalState(replayed.state), canonicalState(state), entry.id);
  }
});

test("the .11 journal recorded with the #629 rules is refused, not migrated", () => {
  const entry = MANIFEST.saves.find((save) => save.status === "incompatible");
  assert.ok(entry, "the manifest names the incompatible draft save");
  const { text, state } = load(entry);
  if (entry.rulesetVersion === SV_COMMAND_CONTRACTS_RULESET_VERSION) {
    assert.equal(
      state.journal?.entries.every(
        (candidate) => candidate.rulesetVersion === SV_COMMAND_CONTRACTS_RULESET_VERSION,
      ),
      true,
      "the captured journal is really recorded at .11",
    );
  }
  const integrity = journalIntegrity(state);
  assert.ok(integrity, "the ambiguous journal is refused");
  assert.match(integrity, /tb-bmr-snv-2026-12-06\.11/);
  assert.match(integrity, /несовместимых/);
  assert.match(integrity, /Исходный файл не изменён/);
  assert.ok(integrity.includes(RULESET_VERSION), "the message names the current version");

  const replayed = replay(state.journal!);
  const same =
    replayed.ok &&
    JSON.stringify(canonicalState(replayed.state)) === JSON.stringify(canonicalState(state));
  assert.equal(same, false, "the recorded #629 order is not the .11 (#630) order");
  assert.equal(readFileSync(ROOT + entry.path, "utf8"), text, "the source file is unchanged");
});

test("importing the ambiguous draft through a command rejects it and leaves the game unchanged", () => {
  const entry = MANIFEST.saves.find((save) => save.status === "incompatible")!;
  const incompatible = readFileSync(ROOT + entry.path, "utf8");
  const live = createGame(8);
  const before = canonicalState(live);
  const result = applyCommand(live, {
    id: "draft-import-incompatible",
    type: "importGame",
    payload: { text: incompatible },
    at: "2026-12-06T20:00:00.000Z",
    rulesetVersion: RULESET_VERSION,
  });
  assert.equal(result.status, "rejected", JSON.stringify(result));
  assert.match(JSON.stringify(result), /tb-bmr-snv-2026-12-06\.11/);
  assert.deepEqual(canonicalState(live), before, "the live game is not replaced");
  assert.equal(readFileSync(ROOT + entry.path, "utf8"), incompatible, "the file is unchanged");
});
