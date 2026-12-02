// Read-model differential: the committed states are evaluated by the real
// TypeScript engine and by the WASM query surface. Every case must match
// structurally; ordered collections are also compared byte for byte.
//
// Usage:
//   node scripts/read-model-differential.ts --module target/wire-node/grimoria_wasm.js

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import {
  activeEffects,
  attackNeedsRedirect,
  bmrDrunkEffect,
  bmrInfoForStep,
  butlerMaster,
  canSkipStep,
  characterChoices,
  currentStep,
  demonChangePending,
  executionThreshold,
  evilTwinHolder,
  infoForStep,
  isImpaired,
  madnessEffects,
  madnessReviewsDue,
  protectionFor,
  savantTruthChoices,
  secretsErrors,
  setupErrors,
  soldierSafe,
  stepProgress,
  survivesExecutionAllowed,
  vigormortisPoisonChoices,
} from "../src/core/engine/index.ts";
import { svInfoForStep } from "../src/core/engine/sv.ts";
import { systemPorts } from "../src/core/model/ports.ts";
import type { GameState, NightStep } from "../src/core/model/types.ts";
import { safeDifference } from "./set-notes-diagnostics.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const moduleIndex = args.indexOf("--module");
const modulePath = moduleIndex >= 0 ? args[moduleIndex + 1] : null;
assert.ok(modulePath, "usage: node scripts/read-model-differential.ts --module <generated.js>");

const generated = resolve(modulePath);
writeFileSync(join(dirname(generated), "package.json"), '{"type":"commonjs"}\n');
const wasm = createRequire(import.meta.url)(generated) as {
  query_state: (state: string, name: string, argsJson: string) => string;
};

interface Fixture {
  states: Record<string, GameState>;
  cases: { query: string; state: string; args: Record<string, unknown> }[];
}

const fixture = JSON.parse(
  readFileSync(resolve(ROOT, "fixtures/conformance/read-model-cases.json"), "utf8"),
) as Fixture;

function stepOf(state: GameState, key: unknown): NightStep {
  const step = state.night.queue.find((candidate) => candidate.key === key);
  assert.ok(step, `no step ${String(key)}`);
  return step;
}

function expectedFor(query: string, state: GameState, input: Record<string, unknown>): unknown {
  switch (query) {
    case "activeEffects":
      return activeEffects(
        state,
        (input.kind as string | null | undefined) ?? null,
        input.at as never,
      );
    case "attackNeedsRedirect":
      return attackNeedsRedirect(state, {
        attackerId: String(input.attackerId),
        targetId: String(input.targetId),
        at: input.at as never,
      });
    case "bmrDrunkEffect":
      return bmrDrunkEffect(state, String(input.playerId), input.at as never);
    case "butlerMaster":
      return butlerMaster(state, String(input.playerId), input.at as never);
    case "canSkipStep":
      return canSkipStep(state, stepOf(state, input.stepKey));
    case "characterChoices":
      return characterChoices(state, String(input.targetId), Boolean(input.actorImpaired));
    case "currentStep":
      return currentStep(state);
    case "demonChangePending":
      return demonChangePending(state);
    case "executionThreshold":
      return executionThreshold(Number(input.livingCount));
    case "evilTwinHolder":
      return evilTwinHolder(state);
    case "infoForStep":
      return infoForStep(
        state,
        stepOf(state, input.stepKey),
        {
          targetIds: input.targetIds as string[] | undefined,
          registrations: input.registrations as Record<string, string> | undefined,
        },
        {
          ...systemPorts,
          rulesetVersion:
            (input.rulesetVersion as string | undefined) ?? systemPorts.rulesetVersion,
        },
      );
    case "bmrInfoForStep":
      return bmrInfoForStep(
        state,
        stepOf(state, input.stepKey),
        {
          targetIds: input.targetIds as string[] | undefined,
          registrations: input.registrations as Record<string, string> | undefined,
        },
        {
          ...systemPorts,
          rulesetVersion:
            (input.rulesetVersion as string | undefined) ?? systemPorts.rulesetVersion,
        },
      );
    case "svInfoForStep":
      return svInfoForStep(
        state,
        stepOf(state, input.stepKey),
        {
          targetIds: input.targetIds as string[] | undefined,
          registrations: input.registrations as Record<string, string> | undefined,
        },
        (input.rulesetVersion as string | undefined) ?? systemPorts.rulesetVersion,
      );
    case "isImpaired":
      return isImpaired(state, String(input.playerId), input.at as never);
    case "madnessEffects":
      return madnessEffects(state, input.at as never);
    case "madnessReviewsDue":
      return madnessReviewsDue(state);
    case "protectionFor":
      return protectionFor(state, String(input.targetId), input.at as never);
    case "savantTruthChoices":
      return savantTruthChoices(state, String(input.playerId));
    case "secretsErrors":
      return secretsErrors(state);
    case "setupErrors":
      return setupErrors(state);
    case "soldierSafe":
      return soldierSafe(state, String(input.playerId), input.at as never);
    case "stepProgress":
      return stepProgress(state);
    case "survivesExecutionAllowed":
      return survivesExecutionAllowed(state, String(input.playerId));
    case "vigormortisPoisonChoices":
      return vigormortisPoisonChoices(
        state,
        typeof input.deathId === "string" ? input.deathId : null,
      );
    default:
      throw new Error(`unknown query ${query}`);
  }
}

let compared = 0;
for (const testCase of fixture.cases) {
  const state = fixture.states[testCase.state];
  assert.ok(state, `unknown fixture state ${testCase.state}`);
  const expected = expectedFor(testCase.query, state, testCase.args);
  const response = JSON.parse(
    wasm.query_state(JSON.stringify(state), testCase.query, JSON.stringify(testCase.args)),
  ) as { ok?: boolean; result?: unknown };
  assert.equal(response.ok, true, `${testCase.query}: WASM query failed`);
  const actual = response.result;
  if (!isDeepStrictEqual(actual, expected) || JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      safeDifference(
        `${testCase.query}/${testCase.state}/${String(testCase.args.stepKey)}`,
        expected,
        actual,
      ),
    );
  }
  compared += 1;
}

console.log(`Read-model differential passed: ${compared} cases.`);
