import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { missingTranslations, translationProblems, setUiLang, t } from "./strings.ts";
import ru from "./locales/ru.ts";
import en from "./locales/en.ts";
import az from "./locales/az.ts";
import { PLACARDS } from "../../core/model/reveal.ts";

const CATALOGS: Record<string, Record<string, string>> = { az, en, ru };

test("every reveal placard resolves in all three catalogs", () => {
  const missing = PLACARDS.flatMap((id) =>
    Object.entries(CATALOGS)
      .filter(([, dict]) => !dict["reveal.placard." + id])
      .map(([code]) => code + ":" + id),
  );
  assert.deepEqual([], missing);
});

test("translated messages copy player names literally and only expand placeholders from the template", () => {
  setUiLang("en");
  assert.equal(
    t("infoPairResult", { role: "{pair}", pair: "$& and $$" }),
    "One of these players is {pair}: $& and $$.",
  );
  assert.equal(t("infoPairResult", { role: "Chef" }), "One of these players is Chef: {pair}.");
});

test("English, Russian and Azerbaijani have matching translation keys and parameters (SYS-I18N-01)", () => {
  assert.deepEqual(translationProblems(), []);
  assert.deepEqual(missingTranslations(), { en: [], ru: [], az: [] });
  for (const lang of ["en", "ru", "az"]) {
    setUiLang(lang);
    assert.match(t("voteMinimum", { count: 3, living: 6 }), /3/);
    assert.doesNotMatch(t("voteMinimum", { count: 3, living: 6 }), /\{/);
  }
});

// `missingTranslations` and `translationProblems` compare against the English
// keys, so a key added to ru and az but forgotten in en would pass unnoticed.
test("every catalog holds exactly the same keys", () => {
  const keys = Object.keys(ru).sort();
  assert.deepEqual(Object.keys(en).sort(), keys, "en differs from ru");
  assert.deepEqual(Object.keys(az).sort(), keys, "az differs from ru");
});

const ENGINE_DIR = fileURLToPath(new URL("../../core/engine/", import.meta.url));

// Every `error.<code>` and `note.<name>` the engine emits must resolve in all
// three catalogs, or the console falls back to the Russian engine message.
test("every engine note and error code resolves in all three catalogs", () => {
  const files = readdirSync(ENGINE_DIR)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => join(ENGINE_DIR, name));
  const referenced = new Set<string>();
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/"(note\.[\w.-]+|error\.[\w.-]+)"/g)) {
      referenced.add(match[1]);
    }
  }
  assert.ok(referenced.size > 50, "the engine sources reference catalogued keys");
  const missing = [...referenced].sort().flatMap((key) =>
    Object.entries(CATALOGS)
      .filter(([, dict]) => !dict[key])
      .map(([code]) => code + ":" + key),
  );
  assert.deepEqual(missing, []);
});

const CORE_DIR = fileURLToPath(new URL("../../core/", import.meta.url));

function coreSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return coreSourceFiles(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}

// Import and replay refusals reach the host, so their codes must render in the
// UI language instead of only the Russian engine message.
test("every core import and replay refusal code resolves in all three catalogs", () => {
  const referenced = new Set<string>();
  for (const file of coreSourceFiles(CORE_DIR)) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(
      /"(CYCLIC_[A-Z_]+|journal-[a-z-]+|invariant-violation)"/g,
    )) {
      referenced.add(match[1]);
    }
  }
  assert.ok(referenced.size >= 5, "the core sources reference catalogued refusal codes");
  const missing = [...referenced].sort().flatMap((key) =>
    Object.entries(CATALOGS)
      .filter(([, dict]) => !dict[key])
      .map(([code]) => code + ":" + key),
  );
  assert.deepEqual(missing, []);
});

// A computed hint carries its catalog key as a `textKey` literal; the engine's
// stored Russian sentence is only the fallback, so a missing entry would leave
// the English and Azerbaijani console untranslated.
test("every engine hint key resolves in all three catalogs", () => {
  const referenced = new Set<string>();
  for (const file of coreSourceFiles(CORE_DIR)) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/"(note\.(?:sv|bmr)\.[\w.]+)"/g)) {
      referenced.add(match[1]);
    }
  }
  assert.ok(referenced.size > 20, "the engine hints reference catalogued keys");
  const missing = [...referenced].sort().flatMap((key) =>
    Object.entries(CATALOGS)
      .filter(([, dict]) => !dict[key])
      .map(([code]) => code + ":" + key),
  );
  assert.deepEqual(missing, []);
  for (const [, dict] of Object.entries(CATALOGS)) {
    assert.ok(dict["note.sv.falseSuffix"], "the shared false-information suffix is translated");
  }
});

// The storyteller step contract (issue #45) adds screens and consequences, so
// every one of its keys must reach all three catalogs with the same placeholders.
const STEP_KEYS = [
  "ui.stepWakes",
  "ui.stepAllowed",
  "ui.activeEffects",
  "ui.noActiveEffects",
  "ui.chosenTargets",
  "ui.consequences",
  "ui.previewEmpty",
  "ui.blockedTitle",
  "ui.blockSecrets",
  "ui.blockTargets",
  "ui.blockGiven",
  "ui.blockRedirect",
  "ui.consequence.target",
  "ui.consequence.applied",
  "ui.consequence.death",
  "ui.consequence.scheduled",
  "ui.consequence.prevented",
  "ui.consequence.revived",
  "ui.rejectedTitle",
  "ui.dismiss",
  "ui.resetStep",
  "ui.effect.poison",
  "ui.effect.protected",
  "ui.effect.drunk",
  "ui.effect.butler",
  "ui.effect.devilsadvocate",
  "ui.effect.pukka-death",
];

test("storyteller step guidance is semantically translated in ru, en and az", () => {
  const missing = missingTranslations();
  for (const lang of ["en", "ru", "az"]) {
    assert.deepEqual(
      missing[lang].filter((key) => STEP_KEYS.includes(key)),
      [],
      `${lang} is missing a storyteller step key`,
    );
  }
  const problems = translationProblems().filter((problem) =>
    STEP_KEYS.some((key) => problem.endsWith(":" + key)),
  );
  assert.deepEqual(problems, []);
  const vars = { name: "A", names: "A, B", count: 2 };
  for (const lang of ["en", "ru", "az"]) {
    setUiLang(lang);
    for (const key of STEP_KEYS) {
      const text = t(key, vars);
      assert.ok(text && text !== key, `${lang}:${key} is translated`);
      assert.doesNotMatch(text, /\{\w+\}/, `${lang}:${key} leaves a placeholder`);
    }
  }
  setUiLang("ru");
});

const NOTE_KEYS = [
  "note.bmr.sailor",
  "note.bmr.courtier",
  "note.bmr.devilAdvocateFirst",
  "note.bmr.devilAdvocateOther",
  "note.bmr.pukka",
  "note.bmr.grandmotherDeath",
  "note.bmr.innkeeper",
  "note.bmr.gambler",
  "note.bmr.lunatic",
  "note.bmr.exorcist",
  "note.bmr.zombuul",
  "note.bmr.shabaloth",
  "note.bmr.po",
  "note.bmr.assassin",
  "note.bmr.godfather",
  "note.bmr.gossip",
  "note.bmr.professor",
  "note.bmr.tinker",
  "note.bmr.moonchild",
  "note.abilityFailed",
  "note.pukkaSuspended",
  "note.exorcistBlocked",
  "note.characterChanged",
  "note.abilityUnused",
  "note.philosopherOwner",
  "note.philosopherAbility",
  "note.characterBecame",
  "note.characterSwapPoisoned",
  "note.characterSwap",
  "note.klutzNotEvil",
  "note.klutzEvil",
  "note.madness",
  "note.actorDied",
  "note.poisoned",
  "note.protected",
  "note.butlerMaster",
  "note.impKilled",
  "note.finished",
  "note.skipped",
  "note.skippedNone",
  "note.demonChanged",
  "note.demonChangedDay",
  "note.roleChangedDemon",
  "ui.noNomination",
  "ui.zombuulExecution",
  "ui.tinkerDecision",
  "ui.tinkerHint",
  "ui.tinkerDies",
  "ui.tinkerLives",
  "ui.drunkMaskHint",
  "winReason.demon-executed",
  "backToTableConfirm",
];

test("engine notes and the new console copy are translated in ru, en and az", () => {
  const missing = missingTranslations();
  for (const lang of ["en", "ru", "az"]) {
    assert.deepEqual(
      missing[lang].filter((key) => NOTE_KEYS.includes(key)),
      [],
      `${lang} is missing an engine note key`,
    );
  }
  const problems = translationProblems().filter((problem) =>
    NOTE_KEYS.some((key) => problem.endsWith(":" + key)),
  );
  assert.deepEqual(problems, []);
  const vars = {
    name: "A",
    names: "A, B",
    role: "R",
    owner: "O",
    actor: "A",
    target: "T",
    first: "F",
    second: "S",
    reason: "R",
    demon: "D",
  };
  for (const lang of ["en", "ru", "az"]) {
    setUiLang(lang);
    for (const key of NOTE_KEYS) {
      const text = t(key, vars);
      assert.ok(text && text !== key, `${lang}:${key} is translated`);
      assert.doesNotMatch(text, /\{\w+\}/, `${lang}:${key} leaves a placeholder`);
    }
  }
  setUiLang("ru");
});

const TABLE_LABEL_KEYS = [
  "execute",
  "threshold",
  "dead",
  "deadCount",
  "deaths",
  "dayWithoutExecution",
  "ui.activeSeat",
];

test("table action labels are translated in ru, en and az", () => {
  for (const lang of ["en", "ru", "az"]) {
    setUiLang(lang);
    for (const key of TABLE_LABEL_KEYS) {
      const text = t(key);
      assert.ok(text && text !== key, `${lang}:${key} is translated`);
    }
  }
  setUiLang("ru");
});

const MADNESS_KEYS = [
  "ui.madnessReviewTitle",
  "ui.madnessReviewHint",
  "ui.madnessCerenovus",
  "ui.madnessMutant",
  "ui.madnessPending",
  "ui.madnessNightActive",
  "ui.madnessTransitionBlock",
  "ui.madnessReviewedExecute",
  "ui.madnessReviewedNone",
  "ui.madnessReason",
  "ui.madnessExecute",
  "ui.madnessNone",
];

test("madness review guidance is translated in ru, en and az", () => {
  const missing = missingTranslations();
  for (const lang of ["en", "ru", "az"]) {
    assert.deepEqual(
      missing[lang].filter((key) => MADNESS_KEYS.includes(key)),
      [],
    );
  }
  assert.deepEqual(
    translationProblems().filter((problem) =>
      MADNESS_KEYS.some((key) => problem.endsWith(":" + key)),
    ),
    [],
  );
  for (const lang of ["en", "ru", "az"]) {
    setUiLang(lang);
    for (const key of MADNESS_KEYS) {
      const text = t(key, { name: "A", role: "Clockmaker" });
      assert.ok(text && text !== key, `${lang}:${key} is translated`);
      assert.doesNotMatch(text, /\{\w+\}/, `${lang}:${key} leaves no placeholder`);
    }
  }
  setUiLang("ru");
});

// The pinned text gives each madness source its own window. The copy must name
// it, and the per-day review must say the app records a decision.
const WINDOW_KEYS = ["ui.madnessReviewHint", "ui.madnessCerenovus", "ui.madnessMutant"];

test("the madness copy names the decision window for both sources (Cerenovus r3048, Mutant r1755)", () => {
  for (const lang of ["en", "ru", "az"]) {
    setUiLang(lang);
    const cerenovus = t("ui.madnessCerenovus", { name: "A", role: "Clockmaker" });
    const mutant = t("ui.madnessMutant", { name: "A" });
    assert.match(cerenovus, /day|день|gün/i, `${lang}: the Cerenovus window names the day`);
    assert.match(cerenovus, /night|ночь|gecə/i, `${lang}: the Cerenovus window names the night`);
    assert.match(mutant, /night|ночь|gecə/i, `${lang}: the Mutant window allows night`);
    assert.match(
      t("ui.madnessReviewHint"),
      /decision|решени|qərar/i,
      `${lang}: the review says the app records a decision`,
    );
    for (const key of WINDOW_KEYS) {
      assert.doesNotMatch(
        t(key, { name: "A", role: "B" }),
        /\{\w+\}/,
        `${lang}:${key} placeholders`,
      );
    }
  }
  setUiLang("ru");
});

// Mutant r1755 makes convincing the group a prohibition, not a duty, and a
// night execution neither uses that day's one execution nor costs the next
// day's. Cerenovus r3048 keeps its next-day-and-night window, where a daytime
// execution does use that day's one execution.
const MUST_CONVINCE = /must convince|должен убедить|inandırmalıdır/i;
const NOT_REQUIRED = /not required|не обязан|borclu deyil/i;
const ONE_EXECUTION = /that day's one execution|единственн\S* казн\S* этого дня|yeganə edam/i;

test("the Mutant copy makes madness a prohibition and frees the next day's execution", () => {
  for (const lang of ["en", "ru", "az"]) {
    setUiLang(lang);
    const mutant = t("ui.madnessMutant", { name: "A" });
    const cerenovus = t("ui.madnessCerenovus", { name: "A", role: "Clockmaker" });
    assert.doesNotMatch(mutant, MUST_CONVINCE, `${lang}: the Mutant owes no convincing`);
    assert.match(mutant, NOT_REQUIRED, `${lang}: the Mutant copy says nothing is required`);
    assert.match(mutant, /night|ноч\S*|gecə/i, `${lang}: the Mutant execution can happen at night`);
    assert.match(
      mutant,
      /next day|следующ\S* день|növbəti gün/i,
      `${lang}: the next day stays free`,
    );
    assert.doesNotMatch(
      mutant,
      ONE_EXECUTION,
      `${lang}: a Mutant execution does not spend the day's one execution`,
    );
    assert.match(
      cerenovus,
      ONE_EXECUTION,
      `${lang}: a daytime Cerenovus execution uses the day's one execution`,
    );
  }
  setUiLang("ru");
});

// The engine records one decision per day and only upgrades a `none` decision
// to an execution on the same day; every other revision fails with error.65.
const ONE_DECISION = /one decision|одно решение|bir qərar/i;
const SAME_DAY = /same day|тот же день|həmin gün/i;
const OPEN_WINDOW_REVISION = /while the window is open|пока окно открыто|pəncərə açıq olduqca/i;
const DECISION_KEYS = ["ui.madnessReviewHint", "ui.madnessPending", "ui.madnessNightActive"];

test("the madness decision copy names the one-decision and same-day upgrade contract", () => {
  for (const lang of ["en", "ru", "az"]) {
    setUiLang(lang);
    for (const key of DECISION_KEYS) {
      const text = t(key);
      assert.match(text, ONE_DECISION, `${lang}:${key} records one decision per day`);
      assert.match(text, SAME_DAY, `${lang}:${key} allows the same-day upgrade`);
      assert.doesNotMatch(
        text,
        OPEN_WINDOW_REVISION,
        `${lang}:${key} does not promise free revision while the window is open`,
      );
    }
  }
  setUiLang("ru");
});

// `guideFor` composes these keys for every step card; the five row labels are
// the ones the card renders around them.
const GUIDE_KEYS = [
  "guidedInstructions",
  "hostAction",
  "playerAction",
  "grimoireNote",
  "publicLine",
  "check",
  "guide.generic.host",
  "guide.generic.grimoire",
  "guide.generic.check",
  "guide.player",
  "guide.public",
  "guide.confirm",
  "guide.bmr.host",
  "guide.bmr.grimoire",
  "guide.bmr.check",
  "guide.sv.host",
  "guide.sv.grimoire",
  "guide.sv.check",
];

test("storyteller guidance rows stay semantically equal in ru, en and az", () => {
  const missing = missingTranslations();
  const problems = translationProblems();
  for (const lang of ["en", "ru", "az"]) {
    assert.deepEqual(
      missing[lang].filter((key) => GUIDE_KEYS.includes(key)),
      [],
      `${lang} is missing a guidance key`,
    );
    for (const key of GUIDE_KEYS) {
      setUiLang(lang);
      const text = t(key);
      assert.ok(text && text !== key, `${lang}:${key} is translated`);
    }
  }
  assert.deepEqual(
    problems.filter((problem) => GUIDE_KEYS.some((key) => problem.endsWith(":" + key))),
    [],
  );
  setUiLang("ru");
});

// Issue #171: the audit asked for a sentence per win cause, one answer copy
// for the illegal-answer error, and the host-action copy the step sheet shows.
const AUDIT_KEYS = [
  "winReason.vortox",
  "winReason.evil-twin",
  "winReason.klutz",
  "error.66",
  "ui.blockRole",
  "ui.blockDrunk",
  "ui.chooseTargetOnTable",
  "ui.chooseRedirect",
  "ui.pacifistSurvives",
  "ui.tinkerDay",
  "ui.tinkerDayHint",
  "ui.tinkerDayDies",
  "guide.lunatic.host",
  "guide.lunatic.grimoire",
  "guide.lunatic.check",
  "guide.drunk.host",
  "guide.drunk.grimoire",
  "jugglerCount",
  "jugglerNone",
];

test("the audit win reasons and host copy are translated in ru, en and az", () => {
  const missing = missingTranslations();
  for (const lang of ["en", "ru", "az"]) {
    assert.deepEqual(
      missing[lang].filter((key) => AUDIT_KEYS.includes(key)),
      [],
      `${lang} is missing an audit key`,
    );
  }
  assert.deepEqual(
    translationProblems().filter((problem) =>
      AUDIT_KEYS.some((key) => problem.endsWith(":" + key)),
    ),
    [],
  );
  for (const lang of ["en", "ru", "az"]) {
    setUiLang(lang);
    for (const key of AUDIT_KEYS) {
      const text = t(key, { count: 2 });
      assert.ok(text && text !== key, `${lang}:${key} is translated`);
      assert.doesNotMatch(text, /\{\w+\}/, `${lang}:${key} leaves a placeholder`);
    }
  }
  setUiLang("ru");
});

// Barber r3341: "The Demon may choose 2 players (not another Demon) to swap
// characters." and "The Demon may choose themself to swap." The old copy
// excluded the Demon itself, which the source and the swap test both allow.
const BARBER_COPY: Record<string, { self: RegExp; anotherDemon: RegExp; wrong: RegExp }> = {
  ru: { self: /себя/, anotherDemon: /другого Демона/, wrong: /не Демона/ },
  en: { self: /itself|themself/, anotherDemon: /another Demon/, wrong: /not the Demon/ },
  az: { self: /özü/, anotherDemon: /başqa Demon/, wrong: /özü istisna/ },
};

test("the Barber hint lets the Demon swap itself and forbids another Demon (SNV-BARBER-01)", () => {
  for (const [lang, copy] of Object.entries(BARBER_COPY)) {
    setUiLang(lang);
    const text = t("note.sv.barber");
    assert.ok(text && text !== "note.sv.barber", `${lang}: the hint is translated`);
    assert.match(text, copy.self, `${lang}: the Demon may choose itself`);
    assert.match(text, copy.anotherDemon, `${lang}: another Demon is excluded`);
    assert.doesNotMatch(text, copy.wrong, `${lang}: the hint does not exclude the Demon`);
  }
  setUiLang("ru");
});

// Vortox r3316: "Anytime a Townsfolk player gets information from their
// ability, they get false information." The Artist panel must say so before the
// Storyteller answers, in every catalog.
test("the Artist Vortox warning is translated in ru, en and az", () => {
  for (const lang of ["en", "ru", "az"]) {
    setUiLang(lang);
    const text = t("artistVortox");
    assert.ok(text && text !== "artistVortox", `${lang}: the warning is translated`);
    assert.match(text, /false|ложн|yalan/i, `${lang}: the answer is named false`);
    assert.match(text, /sober|трезв|ayıq/i, `${lang}: the Vortox must be sober`);
    assert.match(
      text,
      /unpoisoned|неотравлен|zəhərlənməmiş/i,
      `${lang}: the Vortox cannot be poisoned`,
    );
    assert.doesNotMatch(
      t("artistHint"),
      /honest|честн|dürüst/i,
      `${lang}: the general hint is neutral`,
    );
  }
  setUiLang("ru");
});

test("the Russian guide and error copy do not drift from the pinned rules", () => {
  setUiLang("ru");
  assert.match(t("error.15"), /[А-Яа-яЁё]/, "error.15 is Russian");
  assert.match(t("error.16"), /[А-Яа-яЁё]/, "error.16 is Russian");
  assert.match(t("guide.saint.host"), /зл/i, "the Saint's execution wins for evil");
  assert.doesNotMatch(t("guide.saint.host"), /проигрывает/i);
  assert.match(t("guide.spy.check"), /ложн/i, "an impaired Spy may show a false picture");
  assert.match(t("guide.spy.grimoire"), /актуальн|текущ/i, "a healthy Spy sees the real grimoire");
  setUiLang("ru");
});
