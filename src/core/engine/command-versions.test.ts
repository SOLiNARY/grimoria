import test from "node:test";
import assert from "node:assert/strict";
import { canonicalState, applyCommand, replay } from "./index.ts";
import { revealStep } from "./context.ts";
import { revealPartsFor } from "../model/reveal.ts";
import { createGame, playerById } from "../model/state.ts";
import {
  ATTACK_ORDER_RULESET_VERSION,
  BMR_KILLING_OUTCOME_RULESET_VERSION,
  CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION,
  GAMBLER_GUESS_RULESET_VERSION,
  INNKEEPER_NOTE_RULESET_VERSION,
  LUNATIC_FIRST_PRETEND_RULESET_VERSION,
  MOONCHILD_REGISTERED_DEAD_RULESET_VERSION,
  RESURRECTED_KNOWING_RULESET_VERSION,
  REVEAL_STEPS_RULESET_VERSION,
  RULESET_VERSION,
  STEP_CHOICE_LOG_RULESET_VERSION,
  SV_COMMAND_CONTRACTS_RULESET_VERSION,
  SV_DEMON_DEATH_RULESET_VERSION,
  FULL_RULESET_VERSION,
  RULE_FOLLOWUPS_RULESET_VERSION,
  GOON_ALIGNMENT_RULESET_VERSION,
  MOONCHILD_ANNOUNCEMENT_RULESET_VERSION,
  GODFATHER_RETURN_CARD_RULESET_VERSION,
  LATE_TWIN_WIN_RULESET_VERSION,
  SEAMSTRESS_REGISTRATION_RULESET_VERSION,
  REGISTERED_DEAD_NOMINATOR_RULESET_VERSION,
  SV_MAYOR_REDIRECT_RULESET_VERSION,
  SAVANT_VISIT_HISTORY_RULESET_VERSION,
  JUGGLER_HOLDER_DAY_RULESET_VERSION,
  BORROWED_MINSTREL_RULESET_VERSION,
  MIXED_AND_DAY_ACTION_RULESET_VERSION,
  keepsLatestSavantVisit,
  perHolderJugglerDays,
  refusesRegisteredDeadNominator,
  resolvesSvMayorRedirect,
  triggersBorrowedMinstrel,
  SUPPORTED_RULESET_VERSIONS,
  LIBRARIAN_WAKE_ZERO_RULESET_VERSION,
  defersUnpairedTwinWin,
  revalidatesLibrarianZero,
  showsReturnedGodfatherCard,
  requiresMoonchildAnnouncementDay,
  queuesGoonAlignmentReveal,
  MATHEMATICIAN_HOLDERS_RULESET_VERSION,
  DAY_SWEETHEART_RULESET_VERSION,
  excludesOnlyOwnMathematicianMark,
  resolvesDaySweetheart,
  MIDGAME_TWIN_REVEALS_RULESET_VERSION,
  queuesMidgameTwinReveals,
  TOKEN_REVEALS_RULESET_VERSION,
  TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION,
  answersZeroForAnyRole,
  buildsFirstNightTinker,
  countsDeclinedWake,
  enforcesSvCommandContracts,
  lunaticFirstNightPretend,
  marksAnyDeathOnTinkerStep,
  marksPithagDeathsOnAnyStep,
  queuesChangeReveals,
  queuesTokenReveals,
  recordsAttackSource,
  recordsDemonAttackSource,
  recordsEvilTwinShown,
  recordsStepChoice,
  refusesKlutzChoiceAtNight,
  rejectsMandatorySkip,
  rejectsRegisteredDeadChoice,
  repeatsDemonWake,
  requiresBmrKillingOutcome,
  requiresGamblerGuess,
  requiresInfoPair,
  requiresSweetheartDeathChoice,
  requiresTwoGoodNeighbours,
  resolvesDeathsInChosenOrder,
  restrictsSeatOrder,
  resurrectsOnAnyStep,
  validatesOneOfTwoAnswer,
  validatesSvDemonDeath,
  freezesRevealParts,
  queuesCreatedDemonWake,
  readsRegisteredLife,
  refusesDeadDemonInBarberPair,
  requiresSourceCharacter,
  requiresWorkingLedgerClear,
  wakesResurrectedKnowing,
  writesTrueInnkeeperNote,
} from "./command-versions.ts";

const BRANCH_IDENTITIES = [
  SV_MAYOR_REDIRECT_RULESET_VERSION,
  SAVANT_VISIT_HISTORY_RULESET_VERSION,
  JUGGLER_HOLDER_DAY_RULESET_VERSION,
  BORROWED_MINSTREL_RULESET_VERSION,
  MIXED_AND_DAY_ACTION_RULESET_VERSION,
];

const CURRENT_IDENTITIES = [
  REVEAL_STEPS_RULESET_VERSION,
  SV_DEMON_DEATH_RULESET_VERSION,
  SV_COMMAND_CONTRACTS_RULESET_VERSION,
  TOKEN_REVEALS_RULESET_VERSION,
  CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION,
  TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION,
  ATTACK_ORDER_RULESET_VERSION,
  MOONCHILD_REGISTERED_DEAD_RULESET_VERSION,
  GAMBLER_GUESS_RULESET_VERSION,
  INNKEEPER_NOTE_RULESET_VERSION,
  RESURRECTED_KNOWING_RULESET_VERSION,
  LUNATIC_FIRST_PRETEND_RULESET_VERSION,
  BMR_KILLING_OUTCOME_RULESET_VERSION,
  FULL_RULESET_VERSION,
  MATHEMATICIAN_HOLDERS_RULESET_VERSION,
  DAY_SWEETHEART_RULESET_VERSION,
  MIDGAME_TWIN_REVEALS_RULESET_VERSION,
  RULE_FOLLOWUPS_RULESET_VERSION,
  GOON_ALIGNMENT_RULESET_VERSION,
  MOONCHILD_ANNOUNCEMENT_RULESET_VERSION,
  GODFATHER_RETURN_CARD_RULESET_VERSION,
  SEAMSTRESS_REGISTRATION_RULESET_VERSION,
  REGISTERED_DEAD_NOMINATOR_RULESET_VERSION,
  ...BRANCH_IDENTITIES,
];

// The one identity a new game writes today. The list above names every
// identity whose own rule stays on, so a successor never drops one silently.

// The nine #629 rules, each gated by its own identity. The merged identity
// turns all of them on; the last released identity turns none of them on.
const MERGED_FEATURES = [
  requiresTwoGoodNeighbours,
  countsDeclinedWake,
  resolvesDeathsInChosenOrder,
  rejectsRegisteredDeadChoice,
  requiresGamblerGuess,
  writesTrueInnkeeperNote,
  wakesResurrectedKnowing,
  lunaticFirstNightPretend,
  requiresBmrKillingOutcome,
];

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

test("every current ruleset identity enables every shared feature predicate", () => {
  for (const version of CURRENT_IDENTITIES) {
    for (const predicate of SHARED_FEATURES) {
      assert.equal(predicate(version), true, version + " must enable " + predicate.name);
    }
    for (const predicate of RETIRED_FEATURES) {
      assert.equal(predicate(version), false, version + " must not enable " + predicate.name);
    }
  }
  assert.equal(new Set(CURRENT_IDENTITIES).size, CURRENT_IDENTITIES.length);
  assert.equal(queuesTokenReveals(REVEAL_STEPS_RULESET_VERSION), false);
  assert.equal(queuesTokenReveals(SV_DEMON_DEATH_RULESET_VERSION), false);
  assert.equal(queuesTokenReveals(TOKEN_REVEALS_RULESET_VERSION), true);
  assert.notEqual(REVEAL_STEPS_RULESET_VERSION, SV_DEMON_DEATH_RULESET_VERSION);
  assert.notEqual(SV_DEMON_DEATH_RULESET_VERSION, BMR_KILLING_OUTCOME_RULESET_VERSION);
  assert.notEqual(BMR_KILLING_OUTCOME_RULESET_VERSION, SV_COMMAND_CONTRACTS_RULESET_VERSION);
  assert.notEqual(SV_COMMAND_CONTRACTS_RULESET_VERSION, FULL_RULESET_VERSION);
});

test("the full identity enables every #629 rule, while .11 and the token identity enable none", () => {
  for (const predicate of MERGED_FEATURES) {
    assert.equal(
      predicate(FULL_RULESET_VERSION),
      true,
      predicate.name + " must be on for the full build",
    );
    assert.equal(
      predicate(SV_COMMAND_CONTRACTS_RULESET_VERSION),
      false,
      predicate.name + " must be off for the #630 identity tb-bmr-snv-2026-12-06.11",
    );
    assert.equal(
      predicate(TOKEN_REVEALS_RULESET_VERSION),
      false,
      predicate.name + " must be off for the #626 identity tb-bmr-snv-2026-12-06",
    );
    assert.equal(
      predicate(SV_DEMON_DEATH_RULESET_VERSION),
      false,
      predicate.name + " must be off for tb-bmr-snv-2026-12-05.1",
    );
    assert.equal(
      predicate(REVEAL_STEPS_RULESET_VERSION),
      false,
      predicate.name + " must be off for tb-bmr-snv-2026-12-05",
    );
  }
});

test(".11 keeps the #630 contracts without the #629 rules, and 2026-12-06 keeps only the token reveals", () => {
  for (const predicate of [
    enforcesSvCommandContracts,
    requiresSweetheartDeathChoice,
    refusesKlutzChoiceAtNight,
    refusesDeadDemonInBarberPair,
    requiresSourceCharacter,
    queuesCreatedDemonWake,
    readsRegisteredLife,
    requiresWorkingLedgerClear,
  ]) {
    assert.equal(
      predicate(SV_COMMAND_CONTRACTS_RULESET_VERSION),
      true,
      predicate.name + " must be on for the #630 identity",
    );
    assert.equal(
      predicate(TOKEN_REVEALS_RULESET_VERSION),
      false,
      predicate.name + " must be off for the #626 identity",
    );
  }
  for (const predicate of [queuesTokenReveals, freezesRevealParts]) {
    assert.equal(predicate(TOKEN_REVEALS_RULESET_VERSION), true, predicate.name + " at 12-06");
    assert.equal(predicate(SV_COMMAND_CONTRACTS_RULESET_VERSION), true, predicate.name + " at .11");
  }
});

test("the outcome rule is the only new behavior the reveal identity does not have", () => {
  assert.equal(validatesSvDemonDeath(REVEAL_STEPS_RULESET_VERSION), false);
  assert.equal(validatesSvDemonDeath(SV_DEMON_DEATH_RULESET_VERSION), true);
  assert.equal(validatesSvDemonDeath(TOKEN_REVEALS_RULESET_VERSION), true);
  assert.equal(requiresBmrKillingOutcome(SV_DEMON_DEATH_RULESET_VERSION), false);
  assert.equal(requiresBmrKillingOutcome(BMR_KILLING_OUTCOME_RULESET_VERSION), true);
  assert.equal(requiresBmrKillingOutcome(undefined), true, "a direct call uses the current rule");
  assert.equal(validatesSvDemonDeath(undefined), true, "a direct call uses the current rule");
  assert.equal(queuesChangeReveals(STEP_CHOICE_LOG_RULESET_VERSION), false);
  assert.equal(queuesTokenReveals(STEP_CHOICE_LOG_RULESET_VERSION), false);
  assert.equal(validatesSvDemonDeath(STEP_CHOICE_LOG_RULESET_VERSION), false);
});

test("the command-contract identity is the only one that enforces the four audited contracts", () => {
  assert.equal(RULESET_VERSION, MIXED_AND_DAY_ACTION_RULESET_VERSION);
  assert.equal(enforcesSvCommandContracts(SV_COMMAND_CONTRACTS_RULESET_VERSION), true);
  assert.equal(enforcesSvCommandContracts(undefined), true, "a direct call uses the current rule");
  assert.equal(requiresSweetheartDeathChoice(SV_COMMAND_CONTRACTS_RULESET_VERSION), true);
  assert.equal(
    requiresSweetheartDeathChoice(undefined),
    true,
    "a direct call uses the current rule",
  );
  assert.equal(refusesKlutzChoiceAtNight(SV_COMMAND_CONTRACTS_RULESET_VERSION), true);
  assert.equal(refusesKlutzChoiceAtNight(undefined), true, "a direct call uses the current rule");
  for (const version of [
    REVEAL_STEPS_RULESET_VERSION,
    SV_DEMON_DEATH_RULESET_VERSION,
    STEP_CHOICE_LOG_RULESET_VERSION,
  ]) {
    assert.equal(enforcesSvCommandContracts(version), false, version);
    assert.equal(requiresSweetheartDeathChoice(version), false, version);
    assert.equal(refusesKlutzChoiceAtNight(version), false, version);
  }
});

test("the freeze rule is the only behavior the token identity adds", () => {
  assert.equal(freezesRevealParts(undefined), true, "a direct call uses the current rule");
  assert.equal(freezesRevealParts(TOKEN_REVEALS_RULESET_VERSION), true);
  assert.equal(freezesRevealParts(REVEAL_STEPS_RULESET_VERSION), false);
  assert.equal(freezesRevealParts(SV_DEMON_DEATH_RULESET_VERSION), false);
});

test("the reveal writer freezes a card only under the identity that introduced the field", () => {
  // `manualCorrection` queues no reveal, so the payload has to be proven at the
  // writer: the same call under an older identity must not add the field, and
  // the card must still derive from the state at the table.
  const state = createGame(8);
  state.players["1"]!.roleId = "soldier";
  state.players["1"]!.team = "good";
  const player = playerById(state, "1")!;
  const frozen = revealStep(state, "youare", player, 1.05, [], TOKEN_REVEALS_RULESET_VERSION);
  assert.ok(frozen.revealParts?.length, "the current identity freezes the card");
  for (const version of [REVEAL_STEPS_RULESET_VERSION, SV_DEMON_DEATH_RULESET_VERSION]) {
    const legacy = revealStep(state, "youare", player, 1.05, [], version);
    assert.equal(legacy.revealParts, undefined, version + " records no frozen payload");
    assert.ok(revealPartsFor(state, legacy, player)?.length, version + " still derives the card");
  }
});

test("the split identities compose: a new game gets both fixes, each older journal keeps one", () => {
  assert.equal(RULESET_VERSION, MIXED_AND_DAY_ACTION_RULESET_VERSION);
  assert.notEqual(TOKEN_REVEALS_RULESET_VERSION, SV_COMMAND_CONTRACTS_RULESET_VERSION);
  for (const version of [undefined, SV_COMMAND_CONTRACTS_RULESET_VERSION]) {
    assert.equal(queuesTokenReveals(version), true, "token reveals for " + version);
    assert.equal(enforcesSvCommandContracts(version), true, "command contracts for " + version);
    assert.equal(freezesRevealParts(version), true, "frozen cards for " + version);
  }
  assert.equal(queuesTokenReveals(TOKEN_REVEALS_RULESET_VERSION), true);
  assert.equal(freezesRevealParts(TOKEN_REVEALS_RULESET_VERSION), true);
  assert.equal(enforcesSvCommandContracts(TOKEN_REVEALS_RULESET_VERSION), false);
  assert.equal(queuesTokenReveals(SV_DEMON_DEATH_RULESET_VERSION), false);
  assert.equal(freezesRevealParts(SV_DEMON_DEATH_RULESET_VERSION), false);
  assert.equal(enforcesSvCommandContracts(SV_DEMON_DEATH_RULESET_VERSION), false);
  assert.equal(validatesSvDemonDeath(SV_COMMAND_CONTRACTS_RULESET_VERSION), true);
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

test("the full identity turns on every merged fix, and the released identities turn them off", () => {
  assert.equal(RULESET_VERSION, MIXED_AND_DAY_ACTION_RULESET_VERSION);
  const everyFix = [
    ...MERGED_FEATURES,
    enforcesSvCommandContracts,
    requiresSweetheartDeathChoice,
    refusesKlutzChoiceAtNight,
    refusesDeadDemonInBarberPair,
    requiresSourceCharacter,
    queuesCreatedDemonWake,
    readsRegisteredLife,
    requiresWorkingLedgerClear,
    queuesTokenReveals,
    freezesRevealParts,
  ];
  for (const predicate of everyFix) {
    assert.equal(
      predicate(FULL_RULESET_VERSION),
      true,
      predicate.name + " must be on for tb-bmr-snv-2026-12-06.12",
    );
    assert.equal(predicate(RULESET_VERSION), true, predicate.name + " must remain on today");
    assert.equal(predicate(undefined), true, predicate.name + " must be on for a direct call");
    assert.equal(
      predicate(REVEAL_STEPS_RULESET_VERSION),
      false,
      predicate.name + " must be off for tb-bmr-snv-2026-12-05",
    );
    assert.equal(
      predicate(SV_DEMON_DEATH_RULESET_VERSION),
      false,
      predicate.name + " must be off for tb-bmr-snv-2026-12-05.1",
    );
  }
});

test("a late Twin introduction is enabled only for new commands", () => {
  assert.equal(queuesMidgameTwinReveals(FULL_RULESET_VERSION), false);
  assert.equal(queuesMidgameTwinReveals(MIDGAME_TWIN_REVEALS_RULESET_VERSION), true);
  assert.equal(queuesMidgameTwinReveals(undefined), true);
});

test("standalone rule identities never acquire another follow-up, while .16 enables all three", () => {
  const predicates = [
    excludesOnlyOwnMathematicianMark,
    resolvesDaySweetheart,
    queuesMidgameTwinReveals,
  ];
  const cases = [
    [FULL_RULESET_VERSION, [false, false, false]],
    [MATHEMATICIAN_HOLDERS_RULESET_VERSION, [true, false, false]],
    [DAY_SWEETHEART_RULESET_VERSION, [false, true, false]],
    [MIDGAME_TWIN_REVEALS_RULESET_VERSION, [false, false, true]],
    [RULE_FOLLOWUPS_RULESET_VERSION, [true, true, true]],
    [RULESET_VERSION, [true, true, true]],
  ] as const;
  for (const [version, expected] of cases) {
    assert.deepEqual(
      predicates.map((predicate) => predicate(version)),
      expected,
      version,
    );
  }
});

test("the Goon alignment card is enabled from .17, but not .16 or earlier rule identities", () => {
  for (const version of CURRENT_IDENTITIES) {
    assert.equal(
      queuesGoonAlignmentReveal(version),
      version === GOON_ALIGNMENT_RULESET_VERSION ||
        version === MOONCHILD_ANNOUNCEMENT_RULESET_VERSION ||
        version === GODFATHER_RETURN_CARD_RULESET_VERSION ||
        version === SEAMSTRESS_REGISTRATION_RULESET_VERSION ||
        version === REGISTERED_DEAD_NOMINATOR_RULESET_VERSION ||
        BRANCH_IDENTITIES.includes(version),
      version,
    );
  }
  assert.equal(queuesGoonAlignmentReveal(undefined), true);
});

test("the Moonchild limit starts at .18 and stays enabled today", () => {
  assert.equal(requiresMoonchildAnnouncementDay(undefined), true);
  for (const version of CURRENT_IDENTITIES) {
    assert.equal(
      requiresMoonchildAnnouncementDay(version),
      version === MOONCHILD_ANNOUNCEMENT_RULESET_VERSION ||
        version === GODFATHER_RETURN_CARD_RULESET_VERSION ||
        version === SEAMSTRESS_REGISTRATION_RULESET_VERSION ||
        version === REGISTERED_DEAD_NOMINATOR_RULESET_VERSION ||
        BRANCH_IDENTITIES.includes(version),
      version,
    );
  }
});

test("the returned Godfather card is gated to the new identity", () => {
  assert.equal(showsReturnedGodfatherCard(undefined), true);
  for (const version of CURRENT_IDENTITIES) {
    assert.equal(
      showsReturnedGodfatherCard(version),
      version === GODFATHER_RETURN_CARD_RULESET_VERSION ||
        version === SEAMSTRESS_REGISTRATION_RULESET_VERSION ||
        version === REGISTERED_DEAD_NOMINATOR_RULESET_VERSION ||
        BRANCH_IDENTITIES.includes(version),
      version,
    );
  }
});

test("wake-time Librarian validation is new and inherits every previous rule", () => {
  assert.equal(revalidatesLibrarianZero(GODFATHER_RETURN_CARD_RULESET_VERSION), false);
  assert.equal(revalidatesLibrarianZero(RULESET_VERSION), true);
  assert.equal(revalidatesLibrarianZero(undefined), true);
  for (const predicate of [
    showsReturnedGodfatherCard,
    requiresMoonchildAnnouncementDay,
    queuesGoonAlignmentReveal,
    queuesMidgameTwinReveals,
    resolvesDaySweetheart,
    excludesOnlyOwnMathematicianMark,
  ]) {
    assert.equal(predicate(GODFATHER_RETURN_CARD_RULESET_VERSION), true, predicate.name);
    assert.equal(predicate(RULESET_VERSION), true, predicate.name);
  }
});

test("the late-twin ruleset and its successors defer the no-Demon win for an unpaired Evil Twin", () => {
  assert.equal(defersUnpairedTwinWin(RULESET_VERSION), true);
  assert.equal(defersUnpairedTwinWin(LATE_TWIN_WIN_RULESET_VERSION), true);
  assert.equal(defersUnpairedTwinWin(LIBRARIAN_WAKE_ZERO_RULESET_VERSION), false);
});

test("the registered-dead nominator check stays enabled for later rulesets", () => {
  assert.equal(refusesRegisteredDeadNominator(undefined), true);
  for (const version of SUPPORTED_RULESET_VERSIONS) {
    assert.equal(
      refusesRegisteredDeadNominator(version),
      version === REGISTERED_DEAD_NOMINATOR_RULESET_VERSION || BRANCH_IDENTITIES.includes(version),
      version,
    );
  }
});

// Four distinct pre-merge identities were emitted by the two branches.
test("journals retain their recorded Mayor, Minstrel, Savant and Juggler behavior across the merge", () => {
  const enabled = new Map([
    [SV_MAYOR_REDIRECT_RULESET_VERSION, [true, false, false, false]],
    [SAVANT_VISIT_HISTORY_RULESET_VERSION, [false, false, true, false]],
    [JUGGLER_HOLDER_DAY_RULESET_VERSION, [false, false, true, true]],
    [BORROWED_MINSTREL_RULESET_VERSION, [true, true, false, false]],
    [MIXED_AND_DAY_ACTION_RULESET_VERSION, [true, true, true, true]],
  ]);
  const predicates = [
    resolvesSvMayorRedirect,
    triggersBorrowedMinstrel,
    keepsLatestSavantVisit,
    perHolderJugglerDays,
  ];
  for (const version of SUPPORTED_RULESET_VERSIONS) {
    assert.deepEqual(
      predicates.map((predicate) => predicate(version)),
      enabled.get(version) ?? [false, false, false, false],
      version,
    );
  }
  assert.deepEqual(
    predicates.map((predicate) => predicate(undefined)),
    [true, true, true, true],
  );
});
