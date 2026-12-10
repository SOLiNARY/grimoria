import assert from "node:assert/strict";
import { test } from "node:test";
import {
  autoSecrets,
  currentStep,
  dealGame,
  endDay,
  endNight,
  infoForStep,
  previewCommand,
  skipStep,
  startNight,
} from "../../../core/engine/index.ts";
import { systemPorts } from "../../../core/model/ports.ts";
import { ANY_STEP_RESURRECTS_RULESET_VERSION } from "../../../core/engine/command-versions.ts";
import { sectsAndVioletsScript } from "../../../core/model/scripts.ts";
import { createGame } from "../../../core/model/state.ts";
import type { GameState, NightStep, Player, Role } from "../../../core/model/types.ts";
import { setUiLang, t as catalogT } from "../../i18n/strings.ts";
import type { HistoryOutcome, PreviewOutcome } from "../../ports.ts";
import {
  applyGiven,
  blockerActionText,
  blockerText,
  canMarkStepDeaths,
  cardRoleId,
  consequencesOf,
  dayHelpFormCount,
  dayHelpForms,
  dayHostActions,
  defaultCorrectionValue,
  displayName,
  executionDraftKey,
  givenLabelKey,
  grimoireBadges,
  grimoirePairs,
  historyReasonKey,
  infoText,
  logConsequence,
  nextSelection,
  normalizeJugglerGuesses,
  overlayOutlivesWin,
  redirectChoiceValue,
  rejectionOf,
  rejectionOfHistory,
  rejectionText,
  shownCardText,
  stepBlockers,
  stepTitle,
  timerText,
  toPreviewOutcome,
  winReasonKey,
} from "./helpers.ts";
import { dawnReport, seatBadges, tableLayout } from "./ring.ts";

const t = (key: string, vars?: Record<string, string | number>): string =>
  vars ? `${key}:${Object.values(vars).join(",")}` : key;

function player(overrides: Partial<Player> = {}): Player {
  return {
    id: "p1",
    seat: 1,
    name: "",
    roleId: "chef",
    shownRoleId: "",
    alive: true,
    claimed: false,
    reminders: [],
    used: {},
    ...overrides,
  } as Player;
}

test("applyGiven records a number answer without the choice flag", () => {
  const info = { kind: "number", value: 0, needsChoice: true };
  assert.deepEqual(applyGiven(info, "3", "number"), {
    kind: "number",
    value: 3,
    needsChoice: false,
  });
});

test("applyGiven records a yes or no answer as a boolean", () => {
  assert.deepEqual(applyGiven({ kind: "yes-no", needsChoice: true }, "true", "bool"), {
    kind: "yes-no",
    value: true,
    needsChoice: false,
  });
  assert.deepEqual(applyGiven({ kind: "yes-no", needsChoice: true }, "false", "bool"), {
    kind: "yes-no",
    value: false,
    needsChoice: false,
  });
});

test("applyGiven records a role answer as the role id", () => {
  assert.deepEqual(applyGiven({ kind: "character", playerId: "p1" }, "empath", "role"), {
    kind: "character",
    playerId: "p1",
    roleId: "empath",
    needsChoice: false,
  });
});

test("applyGiven keeps the Storyteller's wording in the same answer", () => {
  const info = {
    kind: "one-of-two",
    roleId: "chef",
    pair: ["6", "5"],
    answerText: "P6 или P5 — Монах.",
    needsChoice: true,
    options: ["chef", "monk"],
  };
  const next = applyGiven(info, "monk", "role");
  assert.equal(next!.roleId, "monk");
  assert.equal(next!.answerText, "P6 или P5 — Монах.", "the wording belongs to the answer");
  assert.equal(next!.needsChoice, false);
});

test("applyGiven clears the truthful zero flag when a role replaces it", () => {
  const info = {
    kind: "one-of-two",
    zero: true,
    roleId: "saint",
    needsChoice: true,
    options: ["saint", "mutant", "zero"],
  };
  const falseRole = applyGiven(info, "mutant", "role");
  assert.equal(falseRole!.zero, undefined, "a role answer clears the zero flag");
  assert.equal(falseRole!.roleId, "mutant");
  assert.equal(falseRole!.needsChoice, false);
  const zero = applyGiven(info, "zero", "role");
  assert.equal(zero!.zero, true);
  assert.equal(zero!.roleId, null);
});

test("applyGiven keeps an unknown choice kind unchanged", () => {
  const info = { kind: "one-of-two", needsChoice: true };
  assert.equal(applyGiven(info, "x", "text"), info);
  assert.equal(applyGiven(null, "x", "number"), null);
});

test("the day-help count names the role forms plus the host actions the sheet shows", () => {
  const game = createGame(5);
  game.players["1"].roleId = "slayer";
  game.players["2"].roleId = "mathematician";
  game.phase = "day";
  assert.deepEqual(dayHelpForms(game), ["slayer"]);
  // The abnormal mark is offered while a Mathematician wake can consume the
  // ledger, so the empty forms list still counts one host action.
  assert.deepEqual(dayHostActions(game), ["abnormal"]);
  assert.equal(dayHelpFormCount(game), 2);
  game.players["1"].used.slayer = true;
  assert.deepEqual(dayHelpForms(game), []);
  game.day.ended = true;
  assert.equal(dayHelpFormCount(game), 1);
  // The night sheet hides the role forms, so the dock counts only the host
  // actions even when a death-triggered form still exists.
  game.mastermind = { active: true };
  game.phase = "night";
  assert.deepEqual(dayHelpForms(game), ["mastermind"]);
  assert.deepEqual(dayHostActions(game), ["abnormal"]);
  assert.equal(dayHelpFormCount(game), 1);
});

test("the day-help sheet offers a borrowed ability and hides a Drunk's shown one (SNV-PHILOSOPHER-02)", () => {
  const game = createGame(7);
  game.phase = "day";
  game.players["1"].roleId = "philosopher";
  game.players["1"].used.philosopherAbility = "slayer";
  assert.deepEqual(dayHelpForms(game), ["slayer"], "a borrowed Slayer is offered");
  game.players["1"].used.philosopherAbility = "virgin";
  assert.deepEqual(dayHelpForms(game), ["virgin"], "a borrowed Virgin is offered");
  game.players["1"].roleId = "drunk";
  game.players["1"].used = {};
  game.players["1"].shownRoleId = "virgin";
  assert.deepEqual(dayHelpForms(game), [], "a Drunk's shown Virgin does not act");
  game.players["1"].shownRoleId = "slayer";
  assert.deepEqual(dayHelpForms(game), ["slayer"], "the Drunk may still publicly attempt");
});

test("day help counts an available Savant visit for each living holder (SNV-SAVANT-04)", () => {
  const game = createGame(7);
  game.phase = "day";
  game.day.number = 1;
  game.players["1"].roleId = "philosopher";
  game.players["1"].used.philosopherAbility = "savant";
  game.players["2"].roleId = "savant";
  assert.deepEqual(dayHelpForms(game), ["savant", "savant"]);

  game.savant = { day: 1, playerId: "2", statements: ["A", "B"], truth: "first" };
  assert.deepEqual(
    dayHelpForms(game),
    ["savant"],
    "a legacy latest visit spends only its holder's visit",
  );
  game.savantVisits = [game.savant];
  game.savant = { ...game.savant, playerId: "1" };
  game.savantVisits.push(game.savant);
  assert.deepEqual(dayHelpForms(game), []);

  game.day.number = 2;
  game.players["2"].alive = false;
  assert.deepEqual(dayHelpForms(game), ["savant"], "the living holder can return the next day");
});

test("day help offers each Juggler their own first day to guess (SNV-JUGGLER-01)", () => {
  const game = createGame(7);
  game.script = sectsAndVioletsScript();
  game.phase = "day";
  game.day.number = 1;
  game.players["1"].roleId = "juggler";
  game.players["2"].roleId = "philosopher";
  game.players["2"].used.philosopherAbility = "juggler";
  assert.deepEqual(dayHelpForms(game), ["juggler", "juggler"]);
  game.juggler = { holderId: "1", day: 1, guesses: [] };
  delete game.players["2"].used.philosopherAbility;
  game.day.number = 3;
  assert.deepEqual(dayHelpForms(game), []);
  game.players["2"].used.philosopherAbility = "juggler";
  assert.deepEqual(dayHelpForms(game), ["juggler"], "a late borrower has their own guessing day");
  game.players["2"].alive = false;
  assert.deepEqual(dayHelpForms(game), [], "the earlier holder cannot guess again");
});

test("the day-help sheet offers the Klutz choice after an execution", () => {
  const game = createGame(7);
  game.phase = "day";
  game.players["1"].roleId = "klutz";
  game.players["1"].alive = false;
  game.day.ended = true;
  assert.ok(dayHelpForms(game).includes("klutz"), "a death-triggered choice survives the day end");
  game.players["1"].used.klutz = true;
  assert.equal(dayHelpForms(game).includes("klutz"), false, "a spent Klutz offers no form");
});

test("the execution draft key moves with the day and the phase", () => {
  const game = createGame(5);
  game.phase = "day";
  game.day.number = 1;
  game.night.number = 1;
  const first = executionDraftKey(game);
  game.day.number = 2;
  assert.notEqual(executionDraftKey(game), first, "a new day resets the execution drafts");
  game.phase = "night";
  game.night.number = 2;
  assert.notEqual(executionDraftKey(game), first, "a phase change resets them too");
  const copy = structuredClone(game);
  assert.equal(executionDraftKey(copy), executionDraftKey(game), "unrelated state keeps them");
});

test("timerText formats the remaining time and clamps at zero", () => {
  assert.equal(timerText(null, 0), "—");
  assert.equal(timerText(300_000, 0), "05:00");
  assert.equal(timerText(300_000, 300_000 - 65_000), "01:05");
  assert.equal(timerText(300_000, 400_000), "00:00");
});

test("defaultCorrectionValue toggles life, keeps the role and clears a reminder", () => {
  assert.equal(defaultCorrectionValue("alive", player({ alive: true })), "dead");
  assert.equal(defaultCorrectionValue("alive", player({ alive: false })), "alive");
  assert.equal(defaultCorrectionValue("role", player({ roleId: "empath" })), "empath");
  assert.equal(defaultCorrectionValue("reminder", player()), "");
});

test("displayName prefers the saved name and falls back to the seat", () => {
  assert.equal(displayName(player({ name: "Аня" }), t), "Аня");
  assert.equal(displayName(player({ name: "", seat: 4 }), t), "ui.player 4");
  assert.equal(displayName(null, t), "—");
});

test("stepTitle names the role, the system step or the generic step", () => {
  const roles = (id: string) => (id === "chef" ? ({ id: "chef", name: "Chef" } as never) : null);
  assert.equal(stepTitle({ key: "k", roleId: "chef" } as never, roles, t), "Chef");
  assert.equal(stepTitle({ key: "k", system: "dawn" } as never, roles, t), "system.dawn");
  assert.equal(stepTitle({ key: "k" } as never, roles, t), "step");
});

test("stepBlockers lists every unanswered mandatory decision in priority order", () => {
  assert.deepEqual(
    stepBlockers({
      needsSetup: false,
      targetsIncomplete: true,
      needsGiven: false,
      needsRedirect: false,
    }),
    ["targets"],
  );
  assert.deepEqual(
    stepBlockers({
      needsSetup: true,
      targetsIncomplete: true,
      needsGiven: true,
      needsRedirect: true,
    }),
    ["secrets", "targets", "given", "redirect"],
  );
  assert.deepEqual(
    stepBlockers({
      needsSetup: false,
      targetsIncomplete: false,
      needsGiven: false,
      needsRedirect: false,
    }),
    [],
  );
});

test("stepBlockers reports an unanswered role choice and an unanswered drunk pick", () => {
  assert.deepEqual(
    stepBlockers({
      needsSetup: false,
      targetsIncomplete: false,
      needsGiven: false,
      needsRedirect: false,
      needsRole: true,
      needsDrunk: true,
    }),
    ["role", "drunk"],
  );
  assert.deepEqual(
    stepBlockers({
      needsSetup: false,
      targetsIncomplete: true,
      needsGiven: true,
      needsRedirect: true,
      needsRole: true,
      needsDrunk: false,
    }),
    ["targets", "role", "given", "redirect"],
  );
});

test("infoText prefers the computed note over the static note key", () => {
  const game = createGame(5);
  const step = { key: "n2-imp", roleId: "imp", noteKey: "note.bmr.po" } as NightStep;
  assert.equal(
    infoText(game, step, { kind: "note", text: "Lunatic: A; chose B" }, () => null, t),
    "Lunatic: A; chose B",
  );
  assert.equal(
    infoText(game, step, { kind: "note", text: "" }, () => null, t),
    "note.bmr.po",
  );
  assert.equal(
    infoText(game, step, { kind: "note" }, () => null, t),
    "note.bmr.po",
  );
  const staticStep = {
    key: "n2-demonchange",
    system: "demonchange",
    note: "Demon changed.",
    noteKey: "note.demonChanged",
  } as NightStep;
  assert.equal(
    infoText(game, staticStep, { kind: "note", text: "Demon changed." }, () => null, t),
    "note.demonChanged",
    "a computed copy of the static note keeps the localized key",
  );
});

test("an English hint names roles from the catalog, never the engine label", () => {
  setUiLang("en");
  const names: Record<string, string> = { clockmaker: "Clockmaker", eviltwin: "Evil Twin" };
  const roles = (id: string) => (names[id] ? ({ id, name: names[id] } as Role) : null);
  const game = createGame(5);
  // The engine keeps the Russian sentence as the fallback and passes role ids.
  const evilTwin = {
    kind: "note",
    text: "Покажите Близнецам друг друга: P2 и P1 (Часовщик).",
    textKey: "note.sv.evilTwin",
    textVars: { actor: "P2", twin: "P1", twinRole: "clockmaker" },
  };
  const hint = infoText(
    game,
    { key: "n1-eviltwin", kind: "role", roleId: "eviltwin" } as NightStep,
    evilTwin,
    roles,
    catalogT,
  );
  assert.equal(hint, "Show the Evil Twins to each other: P2 and P1 (Clockmaker).");
  assert.doesNotMatch(hint, /[\u0400-\u04FF]/, "no Cyrillic reaches the English card");

  const pithag = {
    key: "n2-pithag",
    kind: "role",
    roleId: "pithag",
    note: "Часовщик уже в игре: ничего не происходит.",
    noteKey: "note.pithagInPlay",
    noteVars: { role: "clockmaker" },
  } as NightStep;
  const note = infoText(game, pithag, { kind: "note" }, roles, catalogT);
  assert.equal(note, "Clockmaker is already in play: nothing happens.");
  assert.doesNotMatch(note, /[\u0400-\u04FF]/, "the step note names the role too");
  setUiLang("ru");
});

test("a rejected command renders the localized error code, not the engine message", () => {
  const localized = (key: string): string => (key === "error.15" ? "Localized" : key);
  assert.equal(rejectionText({ text: "Русский текст", code: "error.15" }, localized), "Localized");
  assert.equal(
    rejectionText({ text: "Русский текст", code: "error.99" }, localized),
    "Русский текст",
  );
  assert.equal(rejectionText({ text: "", code: null }, localized), "setupErrors");
  assert.equal(rejectionText(null, localized), "");
});

test("an impaired actor card shows the chosen answer and its wording", () => {
  const game = createGame(5);
  game.players["1"]!.roleId = "chef";
  const step = { key: "n1-chef", roleId: "chef", actorId: "1" } as NightStep;
  const roles = (id: string) => (id === "chef" ? ({ id, name: "Chef" } as never) : null);
  assert.equal(
    shownCardText(
      game,
      step,
      { kind: "number", value: 1, needsChoice: true },
      { kind: "number", value: 2, needsChoice: false },
      true,
      roles,
      t,
    ),
    "numberResult:2",
    "the selected given answer is the recorded information",
  );
  assert.equal(
    shownCardText(
      game,
      step,
      { kind: "number", value: 1, needsChoice: true },
      { kind: "number", value: 2, needsChoice: false, answerText: "1 · Yes" },
      true,
      roles,
      t,
    ),
    "1 · Yes",
    "the Storyteller's wording is what the player hears",
  );
  assert.equal(
    shownCardText(
      game,
      step,
      { kind: "number", value: 1, needsChoice: true },
      undefined,
      true,
      roles,
      t,
    ),
    "ui.notSet",
  );
  assert.equal(
    shownCardText(game, step, { kind: "number", value: 1 }, undefined, false, roles, t),
    "numberResult:1",
  );
});

test("the Pit-Hag death control appears only for a not-in-play Demon draft (SNV-PITHAG-01)", () => {
  const game = createGame(5);
  game.players["1"].roleId = "clockmaker";
  game.players["2"].roleId = "fanggu";
  assert.equal(canMarkStepDeaths(game, "pithag", null, false), false);
  assert.equal(canMarkStepDeaths(game, "pithag", "artist", false), false);
  assert.equal(
    canMarkStepDeaths(game, "pithag", "fanggu", false),
    false,
    "a Demon in play creates nothing",
  );
  assert.equal(canMarkStepDeaths(game, "pithag", "nodashii", false), true);
  assert.equal(canMarkStepDeaths(game, "imp", null, true), true);
});

test("a player card names the shown role, not the real role", () => {
  assert.equal(cardRoleId(player({ roleId: "drunk", shownRoleId: "washerwoman" })), "washerwoman");
  assert.equal(cardRoleId(player({ roleId: "drunk", shownRoleId: "" })), "drunk");
  assert.equal(cardRoleId(null), null);
});

test("the seat picker collects every target a step allows", () => {
  assert.deepEqual(nextSelection([], "1", 1), ["1"]);
  assert.deepEqual(nextSelection(["1"], "1", 1), []);
  assert.deepEqual(nextSelection(["1", "2"], "3", 2), ["2", "3"]);
  assert.deepEqual(nextSelection([], "1", 3), ["1"]);
  assert.deepEqual(nextSelection(["1", "2", "3"], "4", 3), ["2", "3", "4"]);
  assert.deepEqual(nextSelection(["1", "2"], "1", 3), ["2"]);
});

test("the Mayor select has no value for an unanswered redirect", () => {
  assert.equal(redirectChoiceValue(undefined), "");
  assert.equal(redirectChoiceValue(null), "");
  assert.equal(redirectChoiceValue("none"), "none");
  assert.equal(redirectChoiceValue("2"), "2");
});

test("only the export and import dialogs outlive a win", () => {
  assert.equal(overlayOutlivesWin("export"), true);
  assert.equal(overlayOutlivesWin("import"), true);
  assert.equal(overlayOutlivesWin("day"), false);
  assert.equal(overlayOutlivesWin("step"), false);
  assert.equal(overlayOutlivesWin("info"), false);
  assert.equal(overlayOutlivesWin("menu"), false);
  assert.equal(overlayOutlivesWin(null), false);
});

test("the Juggler guesses read from both the pair list and the legacy map", () => {
  assert.deepEqual(
    normalizeJugglerGuesses([
      { playerId: "2", roleId: "clockmaker" },
      { playerId: "2", roleId: "dreamer" },
    ]),
    [
      { playerId: "2", roleId: "clockmaker" },
      { playerId: "2", roleId: "dreamer" },
    ],
    "the same player may be guessed twice",
  );
  assert.deepEqual(normalizeJugglerGuesses({ "2": "clockmaker", "6": "fanggu" }), [
    { playerId: "2", roleId: "clockmaker" },
    { playerId: "6", roleId: "fanggu" },
  ]);
  assert.deepEqual(normalizeJugglerGuesses([{ playerId: "2" }, null, { roleId: "chef" }]), []);
  assert.deepEqual(normalizeJugglerGuesses(null), []);
  assert.deepEqual(normalizeJugglerGuesses("x"), []);
});

test("the Juggler panel follows the Juggler's own day, not day one", () => {
  const game = createGame(7);
  game.script = sectsAndVioletsScript();
  game.phase = "day";
  game.day.number = 4;
  game.players["1"].roleId = "juggler";
  game.players["1"].changedFrom = "clockmaker";
  game.juggler = { holderId: "1", day: 4, guesses: [] };
  assert.deepEqual(dayHelpForms(game), ["juggler"], "a stored Juggler day wins");
  game.juggler.day = 2;
  assert.deepEqual(dayHelpForms(game), [], "a stored earlier day is the guess day");
  game.juggler = null;
  game.players["1"].changedFrom = null;
  assert.deepEqual(dayHelpForms(game), [], "a dealt Juggler starts on day one");
  game.players["1"].changedFrom = "clockmaker";
  assert.deepEqual(dayHelpForms(game), ["juggler"], "a created Juggler starts today");
});

test("every step blocker has its own localized sentence", () => {
  assert.equal(blockerText("targets", 2, t), "ui.blockTargets:2");
  assert.equal(blockerText("secrets", 1, t), "ui.blockSecrets");
  assert.equal(blockerText("given", 1, t), "ui.blockGiven");
  assert.equal(blockerText("redirect", 1, t), "ui.blockRedirect");
  assert.equal(blockerText("role", 1, t), "ui.blockRole");
  assert.equal(blockerText("drunk", 1, t), "ui.blockDrunk");
});

test("the dock action label names the first unanswered input", () => {
  assert.equal(blockerActionText("targets", t), "ui.needTarget");
  assert.equal(blockerActionText("secrets", t), "ui.needSecrets");
  assert.equal(blockerActionText("role", t), "ui.needRole");
  assert.equal(blockerActionText("drunk", t), "ui.needDrunk");
  assert.equal(blockerActionText("given", t), "ui.needGiven");
  assert.equal(blockerActionText("redirect", t), "ui.needRedirect");
});

test("rejectionOf reports the engine reason for a rejected or Storyteller-choice command", () => {
  const rejected: PreviewOutcome = {
    status: "rejected",
    reason: "fallback",
    errorCode: "error.36",
    errors: ["Шаг не найден."],
  };
  assert.deepEqual(rejectionOf(rejected), { text: "Шаг не найден.", code: "error.36" });
  const choice: PreviewOutcome = {
    status: "requires-storyteller-choice",
    reason: "Выберите информацию.",
    errorCode: null,
  };
  assert.deepEqual(rejectionOf(choice), { text: "Выберите информацию.", code: null });
  assert.equal(rejectionOf({ status: "allowed" }), null);
  assert.equal(rejectionOf(null), null);
});

test("a failed undo or redo carries its store reason into the rejection banner", () => {
  const failure: HistoryOutcome = {
    ok: false,
    errorCode: "journal-dependency",
    error: "Запись журнала не воспроизводится.",
  };
  assert.deepEqual(rejectionOfHistory(failure), {
    text: "Запись журнала не воспроизводится.",
    code: "journal-dependency",
  });
  assert.equal(rejectionOfHistory({ ok: true }), null);
  for (const code of [
    "nothing-to-undo",
    "nothing-to-redo",
    "persist-failed",
    "journal-dependency",
  ]) {
    assert.ok(historyReasonKey(code).length > 0, code + " names a catalog key");
  }
  assert.equal(
    historyReasonKey("journal-dependency"),
    "journal-dependency",
    "the dock and the banner use the same key",
  );

  setUiLang("en");
  const masked = rejectionOfHistory({
    ok: false,
    errorCode: "nothing-to-undo",
    error: "Nothing to undo.",
  });
  assert.equal(rejectionText(masked, catalogT), catalogT("ui.nothingToUndo"));
  const refusedSave = rejectionText(
    rejectionOfHistory({
      ok: false,
      errorCode: "persist-failed",
      error: "Could not save the game.",
    }),
    catalogT,
  );
  assert.equal(refusedSave, catalogT("ui.undoSaveFailed"));
  setUiLang("ru");
});

test("consequencesOf separates targets, applied state, deaths and revivals", () => {
  const outcome: PreviewOutcome = {
    status: "allowed",
    events: [
      { type: "effect.added", payload: { effect: { id: "e1", kind: "protected" } } },
      { type: "death.recorded", payload: { death: { playerId: "p2" } } },
      { type: "player.alive_changed", payload: { playerId: "p3", alive: true } },
      {
        type: "player.registered_dead_changed",
        payload: { playerId: "p4", registeredDead: true },
      },
    ],
    future: {
      delayedEffects: [{ kind: "pukka-death", targetId: "p5", resolve: { phase: "night" } }],
    },
  };
  const lines = consequencesOf(outcome, ["p1"]);
  assert.deepEqual(
    lines.map((line) => line.kind),
    ["target", "applied", "death", "revived", "prevented", "scheduled"],
  );
  assert.deepEqual(lines.find((line) => line.kind === "target")?.playerIds, ["p1"]);
  assert.deepEqual(lines.find((line) => line.kind === "death")?.playerIds, ["p2"]);
  assert.deepEqual(consequencesOf(null, ["p1"]), []);
});

test("a poison or protection expiry is not a scheduled death", () => {
  const outcome: PreviewOutcome = {
    status: "allowed",
    future: {
      delayedEffects: [
        { kind: "poison", targetId: "p2", expires: { phase: "night" } },
        { kind: "protected", targetId: "p3", expires: { phase: "night" } },
      ],
    },
  };
  assert.deepEqual(consequencesOf(outcome), []);
});

test("a blocked attack result is a prevented death", () => {
  const outcome: PreviewOutcome = {
    status: "allowed",
    result: { noDeath: true, reason: "The Soldier cannot die." },
  };
  assert.deepEqual(
    consequencesOf(outcome, ["p9"]).map((line) => line.kind),
    ["target", "prevented"],
  );
  assert.deepEqual(
    consequencesOf(outcome, ["p9"]).find((line) => line.kind === "prevented")?.playerIds,
    ["p9"],
  );
});

test("logConsequence reads the engine consequence and keeps an old-save fallback", () => {
  assert.equal(logConsequence({ kind: "death", consequence: "revived" }), "revived");
  assert.equal(logConsequence({ kind: "death", consequence: "prevented" }), "prevented");
  assert.equal(logConsequence({ kind: "execution", consequence: "prevented" }), "prevented");
  assert.equal(logConsequence({ kind: "death", consequence: "death" }), "death");
  assert.equal(logConsequence({ kind: "winner" }), null);
  assert.equal(logConsequence({ kind: "death" }), "death");
  assert.equal(logConsequence({ kind: "phase" }), "applied");
});

// Night 1 of a five-player game: the Chef sits next to the Spy, who sits next
// to the Imp, so the Spy may register as good or evil.
/** Fixture setup, not a host action: skip as the recorded ruleset did. */
function fixtureSkip(game: GameState, key: string): void {
  if (skipStep(game, key, "test").ok) return;
  const result = skipStep(game, key, "test", {
    ...systemPorts,
    rulesetVersion: ANY_STEP_RESURRECTS_RULESET_VERSION,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
}

function chefBesideSpy() {
  const game = createGame(5);
  const assignment: Record<string, string> = {
    "1": "chef",
    "2": "spy",
    "3": "imp",
    "4": "empath",
    "5": "soldier",
  };
  for (const player of Object.values(game.players)) {
    player.claimed = true;
    player.name = "Player " + player.seat;
  }
  game.setup.count = 5;
  game.setup.roles = [...new Set(Object.values(assignment))];
  game.setup.bluffs = [];
  dealGame(game, { assignment });
  autoSecrets(game);
  game.phase = "seat";
  startNight(game);
  let step = currentStep(game);
  while (step && step.roleId !== "chef") {
    fixtureSkip(game, step.key);
    step = currentStep(game);
  }
  assert.equal(step?.roleId, "chef");
  return { game, step: step! };
}

test("the host's answer is labelled by why the host gives it (TB-CHEF-02, SYS-EFFECTS-01)", () => {
  // Chef r2510, Example 4: a healthy Chef beside a Spy gets a count the
  // Storyteller picks among the registrations, which is not false information.
  const healthy = chefBesideSpy();
  const counted = infoForStep(healthy.game, healthy.step);
  assert.equal(counted.needsChoice, true, JSON.stringify(counted));
  assert.equal(counted.impaired, false);
  assert.equal(givenLabelKey(counted), "registration");

  // A drunk or poisoned actor's answer may be false.
  assert.equal(givenLabelKey({ ...counted, impaired: true }), "falseInfo");
  assert.equal(givenLabelKey({ kind: "character", impaired: true }), "falseInfo");
  assert.equal(givenLabelKey({ kind: "yes-no", impaired: true, needsChoice: true }), "falseInfo");
  // An impaired actor's answer stays false information when its source is
  // missing too.
  assert.equal(
    givenLabelKey({ kind: "yes-no", impaired: true, needsChoice: true, hostAnswer: true }),
    "falseInfo",
  );
  // A healthy Undertaker's or Ravenkeeper's character is a registration.
  assert.equal(givenLabelKey({ kind: "character", impaired: false }), "registration");
  // The Vortox makes a healthy Townsfolk's answer false (sv.ts).
  assert.equal(
    givenLabelKey({ kind: "number", impaired: false, needsChoice: true, falsifiedSuffix: true }),
    "falseInfo",
  );
  // A missing data source is the Storyteller's answer.
  assert.equal(
    givenLabelKey({ kind: "yes-no", impaired: false, needsChoice: true, hostAnswer: true }),
    "ui.hostAnswer",
  );
});

test("the grimoire badges name every token and its source (TB-SPY-01)", () => {
  const game = createGame(7);
  const rolesById: Record<string, string> = {
    "1": "drunk",
    "2": "chef",
    "3": "monk",
    "4": "cerenovus",
    "5": "poisoner",
    "6": "imp",
    "7": "soldier",
  };
  for (const seat of Object.values(game.players)) {
    seat.claimed = true;
    seat.name = "Player " + seat.seat;
    seat.roleId = rolesById[seat.id]!;
    seat.shownRoleId = seat.id === "1" ? "chef" : seat.roleId;
  }
  game.phase = "day";
  game.day.number = 1;
  game.setup.herringId = "7";
  game.effects.push({
    id: "grimoire-poison",
    kind: "poison",
    sourceId: "5",
    targetId: "2",
    start: { phase: "night", number: 1 },
    expires: { phase: "day", number: 2 },
    active: true,
  });
  game.effects.push({
    id: "grimoire-protection",
    kind: "protected",
    sourceId: "3",
    targetId: "7",
    start: { phase: "night", number: 1 },
    expires: { phase: "day", number: 2 },
    active: true,
  });
  game.effects.push({
    id: "grimoire-madness",
    kind: "madness",
    madness: "cerenovus",
    roleId: "soldier",
    sourceId: "4",
    targetId: "6",
    start: { phase: "night", number: 1 },
    expires: { phase: "day", number: 2 },
    active: true,
  });
  game.effects.push({
    id: "grimoire-pending-death",
    kind: "pukka-death",
    sourceId: "6",
    targetId: "1",
    start: { phase: "night", number: 1 },
    expires: null,
    active: true,
  });
  game.players["1"]!.registeredDead = true;
  game.players["4"]!.reminders = ["NO ABILITY"];

  const names: Record<string, string> = {
    chef: "Chef",
    monk: "Monk",
    poisoner: "Poisoner",
    soldier: "Soldier",
    cerenovus: "Cerenovus",
  };
  const roles = (id: string) => (names[id] ? ({ id, name: names[id] } as Role) : null);
  const badge = (id: string) => grimoireBadges(game, game.players[id]!, roles, t);

  assert.deepEqual(badge("1"), [
    "ui.drunk",
    "ui.grimoireDrunkThinks:Chef",
    "ui.consequence.scheduled",
    "ui.registeredDead",
  ]);
  assert.deepEqual(badge("2"), ["ui.grimoirePoisonedBy:Poisoner"]);
  assert.deepEqual(badge("6"), ["ui.grimoireMadness:Soldier"]);
  assert.deepEqual(badge("7"), ["ui.grimoireProtectedBy:Monk", "ui.herring"]);
  assert.deepEqual(badge("4"), ["NO ABILITY"], "the host's own reminder token is shown");
  assert.deepEqual(badge("3"), []);
});

test("the grimoire shows every live madness token on a seat (TB-SPY-01)", () => {
  const game = createGame(7);
  for (const seat of Object.values(game.players)) {
    seat.claimed = true;
    seat.name = "Player " + seat.seat;
    seat.roleId = seat.id === "4" ? "cerenovus" : "chef";
  }
  game.phase = "night";
  game.night.number = 2;
  for (const [id, roleId, night] of [
    ["madness-older", "chef", 1],
    ["madness-newer", "soldier", 2],
  ] as const) {
    game.effects.push({
      id,
      kind: "madness",
      madness: "cerenovus",
      roleId,
      sourceId: "4",
      targetId: "1",
      start: { phase: "night", number: night },
      expires: { phase: "day", number: night + 1 },
      active: true,
    });
  }
  const names: Record<string, string> = { chef: "Chef", soldier: "Soldier" };
  const roles = (id: string) => (names[id] ? ({ id, name: names[id] } as Role) : null);
  assert.deepEqual(grimoireBadges(game, game.players["1"]!, roles, t), [
    "ui.grimoireMadness:Chef",
    "ui.grimoireMadness:Soldier",
  ]);
});

test("a Mutant token claims an Outsider even beside a character token (TB-SPY-01)", () => {
  const game = createGame(7);
  for (const seat of Object.values(game.players)) {
    seat.claimed = true;
    seat.name = "Player " + seat.seat;
    seat.roleId = seat.id === "1" ? "mutant" : seat.id === "2" ? "cerenovus" : "chef";
  }
  game.phase = "night";
  game.night.number = 1;
  // The 8-player mixed preset can put both tokens on the Mutant: the standing
  // outsider claim and a Cerenovus character claim. The outsider token also
  // carries an incidental character id, so the claim flag must outrank it.
  game.effects.push({
    id: "madness-mutant",
    kind: "madness",
    madness: "mutant",
    roleId: "clockmaker",
    sourceId: "1",
    targetId: "1",
    start: { phase: "night", number: 1 },
    expires: null,
    active: true,
  });
  game.effects.push({
    id: "madness-cerenovus",
    kind: "madness",
    madness: "cerenovus",
    roleId: "soldier",
    sourceId: "2",
    targetId: "1",
    start: { phase: "night", number: 1 },
    expires: { phase: "day", number: 2 },
    active: true,
  });
  const names: Record<string, string> = { soldier: "Soldier" };
  const roles = (id: string) => (names[id] ? ({ id, name: names[id] } as Role) : null);
  assert.deepEqual(grimoireBadges(game, game.players["1"]!, roles, t), [
    "ui.grimoireMadnessOutsider",
    "ui.grimoireMadness:Soldier",
  ]);
});

test("a drunk seat names the source role and keeps poison apart (TB-SPY-01)", () => {
  const game = createGame(6);
  for (const seat of Object.values(game.players)) {
    seat.claimed = true;
    seat.name = "Player " + seat.seat;
    seat.roleId = seat.id === "1" ? "sailor" : "chef";
  }
  game.phase = "day";
  game.day.number = 1;
  game.effects.push({
    id: "sailor-drunk",
    kind: "drunk",
    sourceId: "1",
    targetId: "4",
    start: { phase: "night", number: 1 },
    expires: { phase: "day", number: 2 },
    active: true,
  });
  const names: Record<string, string> = { chef: "Chef", sailor: "Sailor" };
  const roles = (id: string) => (names[id] ? ({ id, name: names[id] } as Role) : null);
  assert.deepEqual(grimoireBadges(game, game.players["4"]!, roles, t), [
    "ui.grimoireDrunkBy:Sailor",
  ]);
});

test("the grimoire pairs list the information role, its seat and the two named players (TB-SPY-01)", () => {
  const game = chefBesideSpy().game;
  game.setup.info.washerwoman = { roleId: "chef", pair: ["1", "2"] };
  const names: Record<string, string> = { washerwoman: "Washerwoman", chef: "Chef" };
  const roles = (id: string) => (names[id] ? ({ id, name: names[id] } as Role) : null);
  // The fixer deals a five-player game without a Washerwoman, so no seat wakes
  // for it and the pair is not a grimoire token.
  assert.deepEqual(grimoirePairs(game, roles, t), []);
  game.players["3"].roleId = "washerwoman";
  game.players["3"].shownRoleId = "washerwoman";
  assert.deepEqual(grimoirePairs(game, roles, t), [
    {
      roleId: "washerwoman",
      holder: "Player 3",
      character: "Chef",
      names: ["Player 1", "Player 2"],
    },
  ]);
});

test("a Drunk's pair is read from the seat that wakes as the mask (TB-SPY-01)", () => {
  const game = createGame(5);
  for (const seat of Object.values(game.players)) {
    seat.claimed = true;
    seat.name = "Player " + seat.seat;
    seat.roleId = seat.id === "4" ? "drunk" : seat.id === "1" ? "chef" : "empath";
    seat.shownRoleId = seat.id === "4" ? "washerwoman" : seat.roleId;
  }
  game.setup.info.washerwoman = { roleId: "soldier", pair: ["1", "2"], forDrunk: true };
  const names: Record<string, string> = { washerwoman: "Washerwoman", soldier: "Soldier" };
  const roles = (id: string) => (names[id] ? ({ id, name: names[id] } as Role) : null);
  assert.deepEqual(grimoirePairs(game, roles, t), [
    {
      roleId: "washerwoman",
      holder: "Player 4",
      character: "Soldier",
      names: ["Player 1", "Player 2"],
    },
  ]);
});

test("the grimoire hides notes and Demon bluffs (TB-SPY-01)", () => {
  const game = chefBesideSpy().game;
  game.setup.bluffs = ["washerwoman", "librarian", "monk"];
  game.players["1"].notes = "secret host note";
  const roles = (id: string) => ({ id, name: id }) as Role;
  for (const seat of Object.values(game.players)) {
    const text = grimoireBadges(game, seat, roles, t).join(" | ");
    assert.equal(text.includes("secret host note"), false, "a note never reaches the grimoire");
    assert.equal(text.includes("librarian"), false, "a Demon bluff never reaches the grimoire");
  }
});

test("an Imp attack on a healthy Soldier previews a prevented death", () => {
  const game = createGame(5);
  const assignment: Record<string, string> = {
    "1": "soldier",
    "2": "chef",
    "3": "empath",
    "4": "poisoner",
    "5": "imp",
  };
  for (const player of Object.values(game.players)) {
    player.claimed = true;
    player.name = "Player " + player.seat;
  }
  game.setup.count = 5;
  game.setup.roles = [...new Set(Object.values(assignment))];
  game.setup.bluffs = [];
  dealGame(game, { assignment });
  autoSecrets(game);
  game.phase = "seat";
  startNight(game);
  while (currentStep(game)) {
    fixtureSkip(game, currentStep(game)!.key);
  }
  endNight(game);
  endDay(game);
  let step = currentStep(game);
  while (step && step.roleId !== "imp") {
    fixtureSkip(game, step.key);
    step = currentStep(game);
  }
  assert.equal(step?.roleId, "imp");
  const raw = previewCommand(game, {
    id: "imp-soldier-preview",
    type: "completeNightStep",
    payload: { key: step!.key, targetIds: ["1"] },
  });
  const outcome = toPreviewOutcome(raw);
  assert.equal(outcome.status, "allowed");
  assert.equal(outcome.result?.noDeath, true);
  assert.ok(consequencesOf(outcome, ["1"]).some((line) => line.kind === "prevented"));
});

test("the stadium contour spaces every seat by arc length", () => {
  // A square contour has straight = 0, so equal arc spacing is equal chord
  // spacing and the test needs no path replay.
  const width = 964;
  const height = 1000;
  const layout = tableLayout(9, width, height);
  assert.equal(layout.vertical, true);
  assert.equal(layout.seats.length, 9);
  const points = layout.seats.map((seat) => ({
    x: (seat.x / 100) * width,
    y: (seat.y / 100) * height,
  }));
  const chords = points.map((point, index) => {
    const next = points[(index + 1) % points.length]!;
    return Math.hypot(next.x - point.x, next.y - point.y);
  });
  for (const chord of chords) assert.ok(Math.abs(chord - chords[0]!) < 0.5, `${chord}`);
});

test("the stadium keeps every seat inside the box and off the bottom centre", () => {
  for (const count of [5, 7, 8, 12, 15]) {
    const layout = tableLayout(count, 390, 531);
    assert.equal(layout.seats.length, count, `${count}: every seat has a place`);
    const bounds = layout.bounds;
    for (const seat of layout.seats) {
      const x = (seat.x / 100) * 390;
      const y = (seat.y / 100) * 531;
      assert.ok(
        x >= bounds.left - 0.1 && x <= bounds.left + bounds.width + 0.1,
        `${count}: ${seat.index} x`,
      );
      assert.ok(
        y >= bounds.top - 0.1 && y <= bounds.top + bounds.height + 0.1,
        `${count}: ${seat.index} y`,
      );
      assert.ok(seat.x > 0 && seat.x < 100 && seat.y > 0 && seat.y < 100);
    }
    const lowest = layout.seats.reduce((low, seat) => (seat.y > low.y ? seat : low));
    assert.ok(
      Math.abs(lowest.x - 50) > 1,
      `${count}: no seat owns the bottom centre (${lowest.x})`,
    );
    assert.equal(layout.vertical, true);
    for (const seat of layout.seats) {
      if (seat.side === "right") assert.ok(seat.x > 50, `${count}: ${seat.index} right`);
      if (seat.side === "left") assert.ok(seat.x < 50, `${count}: ${seat.index} left`);
      if (seat.side === "above") assert.ok(seat.y < 50, `${count}: ${seat.index} above`);
      if (seat.side === "below") assert.ok(seat.y > 50, `${count}: ${seat.index} below`);
    }
  }
});

test("seatBadges lists every true table state in reading order", () => {
  assert.deepEqual(seatBadges({ alive: true, acting: true }), ["acting"]);
  assert.deepEqual(seatBadges({ alive: true, nominated: true }), ["nominated"]);
  assert.deepEqual(seatBadges({ alive: false, voteToken: true }), ["dead", "ghost-vote"]);
  assert.deepEqual(seatBadges({ alive: false, voteToken: false }), ["dead", "no-ghost-vote"]);
  assert.deepEqual(seatBadges({ alive: true, impaired: true, protected: true }), [
    "poison",
    "protection",
  ]);
  assert.deepEqual(seatBadges({ alive: true }), []);
  assert.deepEqual(seatBadges({ alive: true, drunkRole: true }), ["drunk-role"]);
  assert.deepEqual(seatBadges({ alive: true, drunk: true }), ["drunk"]);
  assert.deepEqual(seatBadges({ alive: true, scheduledDeath: true }), ["scheduled"]);
  assert.deepEqual(seatBadges({ alive: true, registeredDead: true }), [
    "ghost-vote",
    "registered-dead",
  ]);
  assert.deepEqual(seatBadges({ alive: true, registeredDead: true, voteToken: false }), [
    "no-ghost-vote",
    "registered-dead",
  ]);
  assert.deepEqual(seatBadges({ alive: true, scheduledDeath: true, registeredDead: true }), [
    "scheduled",
    "ghost-vote",
    "registered-dead",
  ]);
});

test("winReasonKey separates an executed Demon from a night death", () => {
  const game = createGame(5);
  game.players["1"]!.roleId = "imp";
  game.day.execution = { playerId: "1", cause: "execution", at: new Date().toISOString() };
  assert.equal(winReasonKey(game, { reason: "demon-dead" }), "winReason.demon-executed");
  assert.equal(winReasonKey(game, { reason: "saint" }), "winReason.saint");
  game.players["1"]!.roleId = "chef";
  assert.equal(winReasonKey(game, { reason: "demon-dead" }), "winReason.demon-dead");
  assert.equal(winReasonKey(game, null), "");
});

test("dawnReport names the night deaths and counts the survivors", () => {
  const players = [
    { id: "1", name: "Ann", roleName: "Chef", alive: true },
    { id: "2", name: "Bob", roleName: "Empath", alive: false },
    { id: "3", name: "Cid", roleName: "Imp", alive: false },
  ];
  assert.deepEqual(dawnReport(players, [{ playerId: "2" }, { playerId: "3" }]), {
    deaths: [
      { playerId: "2", name: "Bob", roleName: "Empath" },
      { playerId: "3", name: "Cid", roleName: "Imp" },
    ],
    survivors: 1,
    total: 3,
    none: false,
  });
  assert.deepEqual(dawnReport(players, []), {
    deaths: [],
    survivors: 1,
    total: 3,
    none: true,
  });
  assert.deepEqual(dawnReport(players, [{ playerId: "ghost" }]).deaths, []);
});

test("a countdown ticks only while it runs and releases its clock when stopped", async (t) => {
  const { countdownClock } = await import("./countdown-clock.ts");
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: new Date(10_000) });
  const tick = t.mock.fn(() => Date.now());
  const interval = t.mock.method(globalThis, "setInterval");

  countdownClock(null).subscribe(tick)();
  countdownClock(9_000).subscribe(tick)();
  assert.equal(interval.mock.callCount(), 0);

  const stop = countdownClock(13_000).subscribe(tick);
  t.mock.timers.tick(1_000);
  assert.equal(tick.mock.calls.at(-1)?.result, 11_000);
  stop();
  const stopped = tick.mock.callCount();
  t.mock.timers.tick(1_000);
  assert.equal(tick.mock.callCount(), stopped);

  countdownClock(13_000).subscribe(tick);
  t.mock.timers.tick(1_000);
  assert.equal(tick.mock.calls.at(-1)?.result, 13_000);
  const expired = tick.mock.callCount();
  t.mock.timers.tick(4_000);
  assert.equal(tick.mock.callCount(), expired);
});

test("starting or retargeting the countdown displays the new deadline before the first tick", async (t) => {
  const { countdownClock } = await import("./countdown-clock.ts");
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: new Date(10_000) });
  assert.equal(countdownClock(null).getSnapshot(), "—");
  t.mock.timers.tick(10 * 60_000);
  const first = countdownClock(Date.now() + 300_000);
  t.mock.timers.tick(50);
  assert.equal(first.getSnapshot(), "05:00");
  t.mock.timers.tick(190_000);
  assert.equal(first.getSnapshot(), "01:50");
  assert.equal(countdownClock(Date.now() + 300_000).getSnapshot(), "05:00");
  assert.equal(countdownClock(Date.now() - 1).getSnapshot(), "00:00");
  assert.equal(countdownClock(null).getSnapshot(), "—");
});
