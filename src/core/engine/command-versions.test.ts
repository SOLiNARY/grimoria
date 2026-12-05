import test from "node:test";
import assert from "node:assert/strict";
import { canonicalState, applyCommand, replay } from "./index.ts";
import { createGame } from "../model/state.ts";
import {
  REVEAL_STEPS_RULESET_VERSION,
  STEP_CHOICE_LOG_RULESET_VERSION,
  SV_DEMON_DEATH_RULESET_VERSION,
  answersZeroForAnyRole,
  buildsFirstNightTinker,
  marksAnyDeathOnTinkerStep,
  marksPithagDeathsOnAnyStep,
  queuesChangeReveals,
  recordsAttackSource,
  recordsDemonAttackSource,
  recordsEvilTwinShown,
  recordsStepChoice,
  rejectsMandatorySkip,
  repeatsDemonWake,
  requiresInfoPair,
  restrictsSeatOrder,
  resurrectsOnAnyStep,
  validatesOneOfTwoAnswer,
  validatesSvDemonDeath,
} from "./command-versions.ts";

const CURRENT_IDENTITIES = [REVEAL_STEPS_RULESET_VERSION, SV_DEMON_DEATH_RULESET_VERSION];

const SHARED_FEATURES = [
  requiresInfoPair,
  recordsAttackSource,
  recordsDemonAttackSource,
  recordsStepChoice,
  rejectsMandatorySkip,
  restrictsSeatOrder,
  buildsFirstNightTinker,
  validatesOneOfTwoAnswer,
  recordsEvilTwinShown,
  queuesChangeReveals,
];

const RETIRED_FEATURES = [
  repeatsDemonWake,
  marksAnyDeathOnTinkerStep,
  marksPithagDeathsOnAnyStep,
  resurrectsOnAnyStep,
  answersZeroForAnyRole,
];

test("both current ruleset identities enable every shared feature predicate", () => {
  for (const version of CURRENT_IDENTITIES) {
    for (const predicate of SHARED_FEATURES) {
      assert.equal(predicate(version), true, version + " must enable " + predicate.name);
    }
    for (const predicate of RETIRED_FEATURES) {
      assert.equal(predicate(version), false, version + " must not enable " + predicate.name);
    }
  }
  assert.notEqual(REVEAL_STEPS_RULESET_VERSION, SV_DEMON_DEATH_RULESET_VERSION);
});

test("the outcome rule is the only new behavior the reveal identity does not have", () => {
  assert.equal(validatesSvDemonDeath(REVEAL_STEPS_RULESET_VERSION), false);
  assert.equal(validatesSvDemonDeath(SV_DEMON_DEATH_RULESET_VERSION), true);
  assert.equal(validatesSvDemonDeath(undefined), true, "a direct call uses the current rule");
  assert.equal(queuesChangeReveals(STEP_CHOICE_LOG_RULESET_VERSION), false);
  assert.equal(validatesSvDemonDeath(STEP_CHOICE_LOG_RULESET_VERSION), false);
});

test("a journal recorded under either current identity replays deterministically", () => {
  for (const version of CURRENT_IDENTITIES) {
    const state = createGame(5);
    const result = applyCommand(state, {
      id: "replay-" + version,
      type: "manualCorrection",
      payload: {
        change: { kind: "alive", playerId: "1", value: false, reason: "version matrix" },
      },
      rulesetVersion: version,
    });
    assert.equal(result.status, "allowed", version + ": " + JSON.stringify(result));
    assert.equal(state.journal?.entries.at(-1)?.rulesetVersion, version);
    const replayed = replay(state.journal);
    assert.equal(replayed.ok, true, version + ": " + (replayed.ok ? "" : replayed.error));
    if (!replayed.ok) continue;
    assert.deepEqual(
      canonicalState(replayed.state),
      canonicalState(state),
      version + " replays to its canonical state",
    );
  }
});
