import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

import { exportGame, importGame, validateState } from "./state.ts";
import { freezesScriptDefinition } from "../engine/command-versions.ts";
import type { GameState, ScriptDefinitionRecord } from "./types.ts";

const RAW = readFileSync(
  new URL("../engine/fixtures/frozen-definition-game.json", import.meta.url),
  "utf8",
);

function game(): GameState {
  const save = JSON.parse(RAW) as { game: GameState };
  return structuredClone(save.game);
}

function definition(value: GameState): ScriptDefinitionRecord {
  assert.ok(value.scriptDefinition, "the fixture carries the definition");
  return value.scriptDefinition;
}

test("a game with a frozen definition validates", () => {
  const value = game();
  assert.deepEqual(validateState(value), []);
  assert.equal(definition(value).id, "tb");
  assert.equal(definition(value).rulesetRevision, "tb-bmr-snv-2026-12-02");
  assert.equal(definition(value).roles.length, value.script.roles.length);
});

test("import and export preserve the frozen definition bytes", () => {
  const imported = importGame(RAW);
  assert.equal(imported.ok, true, JSON.stringify(imported));
  if (!imported.ok) return;

  const exported = JSON.parse(exportGame(imported.state)) as { game: GameState };
  assert.equal(
    JSON.stringify(exported.game.scriptDefinition),
    JSON.stringify(game().scriptDefinition),
  );
  assert.equal(JSON.stringify(exported.game), JSON.stringify(game()));
});

test("a malformed definition rejects instead of falling back", () => {
  const broken = (mutate: (value: GameState) => void): string[] => {
    const value = game();
    mutate(value);
    return validateState(value);
  };

  assert.ok(
    broken((value) => {
      // The file boundary is untyped; the validator is what this test checks.
      const incomplete = definition(value) as Partial<ScriptDefinitionRecord>;
      delete incomplete.revision;
      value.scriptDefinition = incomplete as ScriptDefinitionRecord;
    }).some((error) => error.includes("revision")),
  );
  assert.ok(
    broken((value) => {
      definition(value).roles[0]!.id = "imp";
    }).some((error) => error.includes("roles")),
  );
  assert.ok(
    broken((value) => {
      definition(value).rulesetRevision = "tb-bmr-snv-2026-11-24";
    }).some((error) => error.includes("ruleset revision")),
  );
  assert.ok(
    broken((value) => {
      // An unknown field must not survive the boundary validation.
      const withExtra = { ...definition(value), extra: true };
      value.scriptDefinition = withExtra;
    }).some((error) => error.includes("Unknown script definition field")),
  );
  assert.ok(
    broken((value) => {
      definition(value).roles[0]!.firstNight = -1;
    }).some((error) => error.includes("first-night")),
  );
});

test("only the frozen-definition version persists the definition", () => {
  assert.equal(freezesScriptDefinition("tb-bmr-snv-2026-12-02"), true);
  assert.equal(freezesScriptDefinition("tb-bmr-snv-2026-11-24"), false);
  assert.equal(freezesScriptDefinition(undefined), false);
});
