// Optional browser verification. Set PLAYWRIGHT_MODULE to an installed Playwright ESM entry.
// No browser package is required to run or deploy the application.
import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, readFile, mkdir } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import type {
  Browser,
  BrowserContext,
  Page,
  PageDialog,
  PageResponse,
  Playwright,
} from "./playwright.ts";
import type { AddressInfo } from "node:net";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createDistServer } from "./serve-dist.ts";
import { timed } from "./harness.ts";
import { setUiLang, t } from "../src/ui/i18n/strings.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const BASE = "/pocket/";
const run = promisify(execFile);
const screenshots = join(tmpdir(), "pocket-grimoire-check");
const errors: string[] = [];
const failed: string[] = [];
let page: Page;
let browser: Browser;
let context: BrowserContext;
let url = "";
let dist = "";
let distRoot = "";
let releaseOverride: string | null = null;

// #591: the demon bluffs have a private card of their own in the table menu.
// It reads the same list as the first-night demon info card of the same save,
// so the two compare token for token in both phases.
async function bluffsCard() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(7);
  await route("/table");
  const opened = await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    const game = structuredClone(store.state);
    const step = game.night.queue.find((entry) => entry.system === "demoninfo");
    if (!step) return "no demoninfo step";
    for (let index = 0; index < game.night.queue.length; index++) {
      const entry = game.night.queue[index];
      if (entry === step) break;
      engine.completeStep(game, entry.key, {});
    }
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return "ok";
  });
  assert.equal(opened, "ok", "the demon info step is reached");
  await settled();
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="show-info"]').click();
  await page.waitForSelector("[data-info-bluffs]");
  const nightBluffs = await page
    .locator("[data-info-bluffs] > *")
    .evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim() ?? ""));
  assert.equal(nightBluffs.length, 3, "the demon info card lists the three bluffs");
  await page.locator('[data-act="hide-card"]').click();
  await settled();
  // The info card returns to the step sheet; close it before the menu opens.
  await page.keyboard.press("Escape");
  await settled();

  const cardTokens = async () => {
    await page.locator('[data-act="menu"]').click();
    await page.locator('[data-act="bluffs-card"]').click();
    await page.waitForSelector("[data-bluffs-card]");
    const ids = await page
      .locator("[data-bluffs-card] [data-role-token]")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-role-token") ?? ""));
    const names = await page
      .locator("[data-bluffs-card] [data-role-token]")
      .evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim() ?? ""));
    const body = await page.locator("[data-bluffs-card]").innerText();
    await page.keyboard.press("Escape");
    await page.locator("[data-bluffs-card]").waitFor({ state: "detached" });
    return { ids, names, body };
  };
  const nightCard = await cardTokens();
  assert.deepEqual(
    nightCard.ids,
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.bluffs),
    "the card renders exactly the saved bluffs",
  );
  assert.deepEqual(
    nightCard.names,
    nightBluffs,
    "the card names the same three bluffs as the demon info card",
  );
  for (const leak of ["herring", "notes", "shownRoleId", "Селёдка"]) {
    assert.equal(nightCard.body.includes(leak), false, `the bluffs card leaks ${leak}`);
  }

  // The card opens after the first night too, and keeps the same three tokens.
  await finishNight();
  const dayCard = await cardTokens();
  assert.deepEqual(dayCard.ids, nightCard.ids, "the bluffs card survives into the day phase");
  assert.deepEqual(dayCard.names, nightBluffs, "the day card names the same bluffs");

  // The card is a private handoff, not a live read: a changed bluffs list
  // published while the recipient holds it is replaced by the covered surface
  // instead of redrawing under their eyes.
  await page.locator('[data-act="menu"]').click();
  await page.locator('[data-act="bluffs-card"]').click();
  await page.waitForSelector("[data-bluffs-card]");
  const changed = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const next = structuredClone(store.state);
    next.bluffs = ["soldier", "monk", "butler"];
    const replaced = store.replaceState(next);
    return { ok: replaced.ok, bluffs: next.bluffs };
  });
  assert.equal(changed.ok, true, "a changed bluffs list is an accepted save");
  await page.locator("[data-handoff-covered]").waitFor();
  assert.equal(
    await page.locator("[data-bluffs-card]").count(),
    0,
    "a changed bluffs list replaces the open card instead of redrawing it",
  );
  assert.equal(
    await page.locator("[data-bluffs-empty]").count(),
    0,
    "the live list never reaches the open card",
  );
  await page.locator('[data-act="hide-card"]').click();
  await page.waitForSelector("[data-console]");

  // A 5–6 player game deals no bluffs: the card says so instead of rendering empty.
  const five = await page.evaluate(async () => {
    const { model, engine, store } = await window.PG_MODULES();
    const game = model.createGame(5);
    const assignment = { "1": "chef", "2": "empath", "3": "soldier", "4": "poisoner", "5": "imp" };
    game.setup.roles = Object.values(assignment);
    game.setup.bluffs = [];
    game.order.forEach((id) => {
      game.players[id].name = "P" + id;
      game.players[id].claimed = true;
    });
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(five.ok, true, JSON.stringify(five));
  await route("/table");
  await page.locator('[data-act="menu"]').click();
  await page.locator('[data-act="bluffs-card"]').click();
  await page.waitForSelector("[data-bluffs-card]");
  assert.equal(await page.locator("[data-bluffs-card]").getAttribute("data-bluffs-card"), "none");
  assert.match(
    await page.locator("[data-bluffs-empty]").innerText(),
    /Нет блефов|No bluffs|Blef yoxdur/,
    "a game without bluffs says so",
  );
  await page.keyboard.press("Escape");
  await page.locator("[data-bluffs-card]").waitFor({ state: "detached" });
}

// Issue #675: the Spy's grimoire overlay carries every Storyteller token: the
// impairment and protection with their source role, a Drunk's mask, madness, a
// scheduled and a registered death, the red herring and the prepared pairs.
// Notes and Demon bluffs stay out of it.
async function spyGrimoireOverlay() {
  await page.setViewportSize({ width: 390, height: 844 });
  // The token labels are asserted in Russian; an earlier case may have switched
  // the stored language, so boot again under the pinned locale.
  await page.evaluate(() => localStorage.setItem("pg.lang", "ru"));
  await page.reload();
  const seeded = await page.evaluate(async () => {
    const { model, engine, store } = await window.PG_MODULES();
    const assignment: Record<string, string> = {
      1: "washerwoman",
      2: "fortuneteller",
      3: "monk",
      4: "empath",
      5: "undertaker",
      6: "virgin",
      7: "drunk",
      8: "saint",
      9: "poisoner",
      10: "spy",
      11: "imp",
      12: "slayer",
    };
    const game = model.createGame(12);
    game.order.forEach((id) => {
      game.players[id].name = "P" + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 12;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = ["soldier", "mayor", "ravenkeeper"];
    game.setup.drunkShownId = "chef";
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.setup.info.washerwoman = { roleId: "slayer", pair: ["12", "2"] };
    game.setup.herringId = "3";
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    const spy = game.night.queue.find((entry) => entry.roleId === "spy");
    if (!spy) return { ok: false, errors: [{ code: "step", message: "spy" }] };
    // Fixture setup: the tokens the Storyteller places in play.
    game.effects.push({
      id: "check-poison",
      kind: "poison",
      sourceId: "9",
      targetId: "2",
      start: { phase: "night", number: 1 },
      expires: { phase: "day", number: 2 },
      active: true,
    });
    game.effects.push({
      id: "check-protection",
      kind: "protected",
      sourceId: "3",
      targetId: "8",
      start: { phase: "night", number: 1 },
      expires: { phase: "day", number: 2 },
      active: true,
    });
    game.effects.push({
      id: "check-madness",
      kind: "madness",
      madness: "mutant",
      roleId: null,
      sourceId: "5",
      targetId: "5",
      start: { phase: "night", number: 1 },
      expires: null,
      active: true,
    });
    game.effects.push({
      id: "check-death",
      kind: "pukka-death",
      sourceId: "11",
      targetId: "12",
      start: { phase: "night", number: 1 },
      expires: null,
      active: true,
    });
    game.players["6"].registeredDead = true;
    game.players["1"].notes = "host secret";
    for (const step of game.night.queue) {
      if (step === spy) break;
      step.done = true;
      step.skipped = true;
    }
    if (engine.currentStep(game)?.key !== spy.key) return { ok: false, errors: [spy.key] };
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="show-grimoire"]').click();
  await page.waitForSelector("[data-grimoire-seat]");
  const seatText = async (id: string) =>
    (await page.locator(`[data-grimoire-seat="${id}"]`).innerText()).replace(/\s+/g, " ").trim();
  assert.match(await seatText("2"), /Отравлен: Отравитель/, "the poison chip names the Poisoner");
  assert.match(await seatText("8"), /Защищён: Монах/, "the protection chip names the Monk");
  assert.match(
    await seatText("7"),
    /Пьяница.*Думает, что он Повар/,
    "the Drunk is marked and the shown role is named",
  );
  assert.match(await seatText("5"), /Безумие: Аутсайдер/, "the madness is a token");
  assert.match(await seatText("12"), /Смерть запланирована/, "the pending death is a token");
  assert.match(await seatText("6"), /Считается мёртвым/, "the registered death is a token");
  assert.match(await seatText("3"), /Селёдка/, "the red herring is a token");
  const pairs = await page.locator("[data-grimoire-pairs]").innerText();
  assert.match(pairs, /Прачка.*P1.*Истребитель.*P12 или P2/, "the prepared pair is listed");
  const body = await page.locator('[role="dialog"][aria-label="Гримуар"]').innerText();
  assert.equal(body.includes("host secret"), false, "a host note stays out of the grimoire");
  // Bluffs render as localized names, so a raw role id can never appear and an
  // assertion on it would pass whatever the overlay printed.
  for (const bluff of ["Солдат", "Мэр", "Смотритель Воронов"]) {
    assert.equal(body.includes(bluff), false, `the Demon bluff ${bluff} stays out of the grimoire`);
  }
  await page.locator('[data-act="hide-grimoire"]').click();
  await page.locator("[data-grimoire-seat]").waitFor({ state: "detached" });
}

// The game-over review shows the whole narrative log, not only the side-panel
// preview. The chronicle is rebuilt from the saved log and keeps the winner.
async function gameEndChronicle() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store } = await window.PG_MODULES();
    const assignment = {
      1: "chef",
      2: "empath",
      3: "soldier",
      4: "poisoner",
      5: "imp",
    } as Record<string, string>;
    const game = model.createGame(5);
    game.order.forEach((id) => {
      game.players[id].name = "P" + id;
    });
    game.setup.count = 5;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const night = engine.endNight(game);
    if (!night.ok) return night;
    const ports = {
      clock: { now: () => new Date().toISOString() },
      rng: { next: () => 0.5 },
      idFactory: { suffix: (length: number) => "c".repeat(length) },
    };
    engine.addLog(
      game,
      { secret: true, kind: "game", title: "Хроника: проверка", detail: "Ночная запись." },
      ports,
    );
    engine.addLog(
      game,
      {
        secret: true,
        kind: "night",
        title: "Хроника: выбор",
        detail: "Шаг выполнен.",
        actorId: "1",
        targetIds: ["2"],
      },
      ports,
    );
    engine.setWinner(game, "good", "demon-dead");
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    return store.replaceState(game);
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");
  await page.locator('[data-step="over"]').waitFor();
  await page.locator('[data-act="review"]').click();
  const chronicle = page.locator('[data-step="over"] [data-log]');
  await chronicle.waitFor();
  const text = (await chronicle.innerText()) ?? "";
  assert.ok(text.includes("Хроника: проверка"), "the review keeps the narrative lines");
  assert.ok(text.includes("P1 → P2"), "the chronicle names the actor and the target");
  assert.ok(text.includes("Победа добра"), "the winner line is part of the chronicle");
  const groups = page.locator('[data-step="over"] [data-log-group]');
  assert.ok((await groups.count()) >= 2, "the chronicle is grouped by phase");
  const labels = await groups.evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("data-log-group")),
  );
  assert.ok(labels.includes("Ночь 1"), "the first section is the night");
  await page.screenshot({ path: join(screenshots, "over-chronicle-390.png") });
}

// A Sects & Violets Demon kills the player it chose (Fang Gu r2974). The
// outcome control marks that death by itself, and the Storyteller can clear it
// when a protection, an impairment or an already dead seat stops the kill.
async function svDemonOutcomePrefill() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment = {
      1: "clockmaker",
      2: "oracle",
      3: "towncrier",
      4: "klutz",
      5: "flowergirl",
      6: "savant",
      7: "cerenovus",
      8: "vortox",
    };
    const game = model.createGame(Object.keys(assignment).length);
    game.scriptId = "snv";
    game.script = {
      ...game.script,
      id: "snv",
      name: "Sects & Violets",
      edition: "snv",
      source: "official",
      roles: rules.SNV_ALL.slice(),
    };
    game.setup.count = Object.keys(assignment).length;
    game.setup.roles = Object.values(assignment);
    game.setup.bluffs = ["sage", "mathematician", "seamstress"];
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    if (!engine.startNight(game).ok) return { ok: false, error: "night 1 did not start" };
    for (let guard = 0; guard < 40; guard += 1) {
      const step = engine.currentStep(game);
      if (!step) break;
      window.fixtureSkip(engine, game, step.key, "browser check");
    }
    if (!engine.endNight(game).ok) return { ok: false, error: "night 1 did not end" };
    if (!engine.executeByDecision(game, "6").ok)
      return { ok: false, error: "the day did not execute" };
    if (!engine.endDay(game).ok) return { ok: false, error: "day 1 did not end" };
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "vortox") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    if (engine.currentStep(game)?.roleId !== "vortox") {
      return { ok: false, error: "the Vortox does not wake" };
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");

  await page.locator('[data-target][data-id="2"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-bmr-death][data-id="2"]').waitFor();
  const marked = await page
    .locator('[data-bmr-death][data-id="2"]')
    .evaluate((element) => element.className.includes("!bg-selected"));
  assert.equal(marked, true, "the chosen target is pre-marked as the night's death");
  assert.equal(
    await page.locator('[data-bmr-death][data-id="3"]').count(),
    0,
    "an unchosen seat is not offered as a death",
  );
  await page.locator('[data-bmr-death][data-id="2"]').click();
  await settled();
  const stillMarked = await page
    .locator('[data-bmr-death][data-id="2"]')
    .evaluate((element) => element.className.includes("!bg-selected"));
  assert.equal(stillMarked, true, "the mandatory chosen death cannot be cleared");
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  const after = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return {
      alive: store.state.players["2"].alive,
      lastDeath: store.state.deaths.at(-1)?.playerId ?? null,
    };
  });
  assert.deepEqual(after, { alive: false, lastDeath: "2" }, "the prefilled death lands on confirm");
  await overflow();
  await page.screenshot({ path: join(screenshots, "sv-demon-prefill-390.png") });
}

// Issue #662: the Barber's swap belongs to the Demon, so the host needs an
// explicit private invitation. The card must name no other role, no other
// player and no pair before the Demon points; another Demon is never offered;
// a decline is a first-class answer; and the change cards after a real swap
// stay exactly one per swapped player.
async function seedBarberPrompt() {
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment = {
      1: "clockmaker",
      2: "barber",
      3: "oracle",
      4: "klutz",
      5: "flowergirl",
      6: "pithag",
      7: "savant",
      8: "fanggu",
    };
    const game = model.createGame(Object.keys(assignment).length);
    game.scriptId = "snv";
    game.script = {
      ...game.script,
      id: "snv",
      name: "Sects & Violets",
      edition: "snv",
      source: "official",
      roles: rules.SNV_ALL.slice(),
    };
    game.setup.count = Object.keys(assignment).length;
    game.setup.roles = Object.values(assignment);
    game.setup.bluffs = ["sage", "mathematician", "seamstress"];
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    if (!engine.startNight(game).ok) return { ok: false, error: "night 1 did not start" };
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    if (!engine.endNight(game).ok) return { ok: false, error: "night 1 did not end" };
    if (!engine.endDay(game).ok) return { ok: false, error: "day 1 did not end" };
    if (!engine.startNight(game).ok) return { ok: false, error: "night 2 did not start" };
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "pithag") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const pithag = engine.currentStep(game);
    if (pithag?.roleId !== "pithag") return { ok: false, error: "the Pit-Hag does not wake" };
    // The Pit-Hag makes a second living Demon and kills the Barber in the same
    // step, so both the invitation and the "no other Demon" rule are real.
    const created = engine.applyCommand(game, {
      id: "browser-barber-pithag",
      type: "completeNightStep",
      payload: { key: pithag.key, targetIds: ["3"], roleId: "vortox", deathIds: ["2"] },
    });
    if (created.status !== "allowed") return { ok: false, created };
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "barber") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    if (engine.currentStep(game)?.roleId !== "barber") {
      return {
        ok: false,
        error: "the Barber swap does not wake",
        queue: game.night.queue.map((step) => step.roleId),
      };
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");
}

async function barberPromptRevealsToTheActingDemon() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedBarberPrompt();

  // The host action exists only while the swap is pending.
  assert.equal(
    await page.locator('[data-act="barber-prompt"]').count(),
    1,
    "the pending Barber swap offers one host action",
  );
  await page.locator('[data-act="barber-prompt"]').click();
  await page.locator("[data-player-card]").waitFor();
  assert.equal(
    await page.locator("[data-table-stage]").isVisible(),
    false,
    "the invitation covers the console before the Demon reads it",
  );
  assert.equal(
    await page.locator("[data-barber-invite]").count(),
    1,
    "the card states the Demon's decision",
  );
  assert.equal(
    await page.locator('[data-reveal-placard="selected-you"]').count(),
    1,
    "the pinned THIS CHARACTER SELECTED YOU placard opens the card",
  );
  assert.equal(
    await page.locator('[data-role-token="barber"]').count(),
    1,
    "the pinned Barber token follows the placard",
  );
  assert.equal(
    await page.locator("[data-player-card] [data-role-token]").count(),
    1,
    "the invitation names no other role",
  );
  assert.equal(
    await page.locator("[data-reveal-recipient]").count(),
    0,
    "the invitation names no player",
  );
  assert.equal(
    await page.locator("[data-barber-seat]").count(),
    0,
    "the pair is not chosen before the Demon points",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "barber-prompt-390.png") });

  // Refusal is a first-class answer: the step is skipped and nothing changes.
  const before = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return JSON.stringify({
      players: store.state.players,
      cards: store.state.night.queue
        .filter((candidate) => candidate.system === "rolechange")
        .map((candidate) => candidate.key),
    });
  });
  await page.locator('[data-act="barber-decline"]').click();
  await page.locator("[data-handoff-covered]").waitFor();
  await page.locator('[data-act="hide-card"]').click();
  await page.locator("[data-player-card]").waitFor({ state: "detached" });
  const declined = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const step = store.state.night.queue.find((candidate) => candidate.roleId === "barber");
    return {
      skipped: step?.skipped === true,
      after: JSON.stringify({
        players: store.state.players,
        cards: store.state.night.queue
          .filter((candidate) => candidate.system === "rolechange")
          .map((candidate) => candidate.key),
      }),
    };
  });
  assert.equal(declined.skipped, true, "a refusal closes the pending swap");
  assert.equal(declined.after, before, "a refusal moves no character and queues no card");
  assert.equal(
    await page.locator('[data-act="barber-prompt"]').count(),
    0,
    "the host action disappears once the swap is answered",
  );

  // Desktop: the same card, then a real swap with the acting Demon selectable
  // and the second living Demon never offered.
  await page.setViewportSize({ width: 1280, height: 900 });
  await seedBarberPrompt();
  await overflow();
  await page.locator('[data-act="barber-prompt"]').click();
  await page.locator("[data-player-card]").waitFor();
  await overflow();
  await page.screenshot({ path: join(screenshots, "barber-prompt-1280.png") });
  await page.locator('[data-act="barber-choose"]').click();
  await page.locator("[data-barber-pick]").waitFor();
  assert.equal(
    await page.locator('[data-barber-seat="3"]').count(),
    1,
    "the acting Demon may point at itself",
  );
  assert.equal(
    await page.locator('[data-barber-seat="8"]').count(),
    0,
    "the second living Demon is never selectable",
  );
  const leak = await page.evaluate(async () => {
    const { model, store } = await window.PG_MODULES();
    return JSON.stringify(model.publicGameView(store.state));
  });
  for (const secret of ["barber", "vortox", "fanggu", "swap", "token"]) {
    assert.equal(leak.includes(secret), false, "the public view exposes no " + secret);
  }
  await page.locator('[data-barber-seat="3"]').click();
  await page.locator('[data-barber-seat="4"]').click();
  await settled();
  const cardsBefore = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return store.state.night.queue
      .filter((candidate) => candidate.system === "rolechange")
      .map((candidate) => candidate.key);
  });
  await page.locator('[data-act="barber-apply"]').click();
  await page.locator("[data-handoff-covered]").waitFor();
  await page.locator('[data-act="hide-card"]').click();
  await page.locator("[data-player-card]").waitFor({ state: "detached" });
  const swapped = await page.evaluate(async (before: string[]) => {
    const { store } = await window.PG_MODULES();
    const queue = store.state.night.queue;
    const cards = queue.filter((candidate) => candidate.system === "rolechange");
    return {
      three: store.state.players["3"].roleId,
      four: store.state.players["4"].roleId,
      added: cards
        .filter((candidate) => !before.includes(candidate.key))
        .map((candidate) => String(candidate.actorId))
        .sort(),
      unique: new Set(cards.map((candidate) => candidate.key)).size === cards.length,
    };
  }, cardsBefore);
  assert.equal(swapped.three, "klutz", "the acting Demon took the swapped character");
  assert.equal(swapped.four, "vortox", "the partner took the Demon's character");
  assert.deepEqual(
    swapped.added.sort(),
    ["3", "4"],
    "a real swap adds exactly one change card per swapped player",
  );
  assert.equal(swapped.unique, true, "no change card is duplicated");
  assert.equal(
    await page.locator('[data-act="barber-prompt"]').count(),
    0,
    "the invitation cannot reopen over the change cards",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await overflow();
}

export interface BrowserCase {
  name: string;
  run: () => Promise<void>;
  /** A legacy sequence shares page state with its predecessors, so only a full run may start it. */
  focused: boolean;
}

/** One canonical registry. Focused execution, the full run and the manifest all read it. */
async function checkIntelNotebook() {
  const squareButton = page.locator('[data-intel-pane="square"]:visible');
  const playerButton = page.locator('[data-intel-pane="player"]:visible');
  const addButton = page.locator("[data-intel-add]:visible");
  const dossier = page.locator("[data-intel-dossier]:visible");
  const seats = page.locator("[data-intel-seat]:visible");
  async function expectSquare(count = 7) {
    await seats.first().waitFor();
    assert.equal(await seats.count(), count);
    assert.equal(await dossier.count(), 0, "the phone square displays only the town");
  }
  async function expectPlayer(name: string) {
    await dossier.waitFor();
    assert.equal(await dossier.locator("h2").innerText(), name);
    assert.equal(await seats.count(), 0, "the phone player pane displays only the dossier");
  }
  async function showSquare(count = 7) {
    await squareButton.click();
    await expectSquare(count);
  }
  async function expectBottomActions() {
    const actions = page.locator("[data-intel-pane]:visible, [data-intel-add]:visible");
    const controls = await actions.evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return {
          control: node.getAttribute("data-intel-pane") ?? "add",
          usable:
            rect.width >= 44 &&
            rect.height >= 44 &&
            rect.top >= innerHeight / 2 &&
            rect.bottom <= innerHeight + 1 &&
            rect.left >= 0 &&
            rect.right <= innerWidth + 1 &&
            hit !== null &&
            node.contains(hit),
        };
      }),
    );
    assert.deepEqual(controls.map((c) => c.control).sort(), ["add", "player", "square"]);
    assert.ok(
      controls.every((c) => c.usable),
      JSON.stringify(controls),
    );
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
  await route("/table");
  await seed(7);
  await page.evaluate(() => localStorage.removeItem("pg.intel.tb.v1"));
  const before = await page.evaluate(() => localStorage.getItem("pg.game.v4"));
  await route("/intel");
  await page.locator("[data-intel-roster]").fill("Ada\nBen\nCaro\nDia\nEli\nFinn\nGia");
  await page.locator("[data-intel-token]").selectOption("fortuneteller");
  await page.locator("[data-intel-create]").click();
  await expectSquare();
  await expectBottomActions();
  await playerButton.click();
  await expectPlayer("Ada");
  setUiLang((await page.locator("html").getAttribute("lang")) ?? "ru");
  // Ada's Fortune Teller token rules out her public Chef story as a real Chef result.
  await addButton.click();
  await page.locator('[name="source"]').selectOption("reported");
  await page.locator('[name="role"]').selectOption("chef");
  await page.locator('[name="result"]').selectOption("7");
  await page.locator('main form button[type="submit"]').click();
  await expectPlayer("Ada");
  assert.ok(
    (await dossier.locator("li > p:visible").allTextContents()).includes(
      t("intelClue_privateAbilityBluff"),
    ),
  );
  assert.equal(await dossier.locator("[data-intel-poison]:visible").count(), 0);
  await showSquare();
  await page.locator('[data-intel-seat="6"]').click();
  await expectPlayer("Gia");
  await addButton.click();
  await page.locator('[name="role"]').selectOption("chef");
  await page.locator('main form button[type="submit"]').click();
  await expectPlayer("Gia");
  assert.ok(
    (await dossier.locator("li > p:visible").allTextContents()).includes(
      t("intelClue_doubleClaim"),
    ),
  );
  await showSquare();
  await page.locator('[data-intel-seat="2"]:visible').click();
  await expectPlayer("Caro");
  await addButton.click();
  await page.locator('[name="kind"]').selectOption("day");
  await page.locator('[name="round"]').fill("4");
  await page.locator('[name="role"]').selectOption("slayer");
  await page.locator('[name="targetA"]').selectOption("1");
  await page.locator('[name="result"]').selectOption("died");
  await page.locator('[name="source"]').selectOption("observed");
  await page.locator('main form button[type="submit"]').click();
  await expectPlayer("Caro");
  await showSquare();
  await page.waitForSelector('[data-intel-seat="2"][data-verdict="good"]');
  assert.equal(await page.locator("#intel-round").inputValue(), "4");
  assert.equal(await page.locator('[data-intel-seat="1"]').getAttribute("data-verdict"), "open");
  // The Slayer can be executed after shooting. Both readers learn about that
  // executed seat on Night 5 and disclose their results in Round 6.
  await addButton.click();
  await page.locator('[name="kind"]').selectOption("day");
  await page.locator('[name="role"]').selectOption("execution");
  await page.locator('[name="result"]').selectOption("died");
  await page.locator('[name="source"]').selectOption("observed");
  await page.locator('main form button[type="submit"]').click();
  await expectPlayer("Caro");
  await page.reload();
  await expectSquare();
  await page.waitForSelector('[data-intel-seat="2"][data-verdict="good"]');
  await page.locator('[data-intel-seat="2"]').click();
  await expectPlayer("Caro");
  await showSquare();
  await page.locator("#intel-round").fill("6");
  await page.locator("#intel-round").evaluate((element) => element.blur());
  await page.locator('[data-intel-seat="4"]').click();
  await expectPlayer("Eli");
  await addButton.click();
  await page.locator('[name="kind"]').selectOption("night");
  await page.locator('[name="round"]').fill("5");
  await page.locator('[name="role"]').selectOption("ravenkeeper");
  await page.locator('[name="targetA"]').selectOption("2");
  await page.locator('[name="result"]').selectOption("chef");
  await page.locator('main form button[type="submit"]').click();
  await expectPlayer("Eli");
  await page.waitForSelector('[data-intel-poison="5"]');
  assert.ok((await dossier.innerText()).includes("Caro"));
  await showSquare();
  await page.waitForSelector('[data-intel-seat="4"][data-verdict="conflict"]');
  await page.locator('[data-intel-seat="3"]').click();
  await expectPlayer("Dia");
  await addButton.click();
  await page.locator('[name="kind"]').selectOption("night");
  await page.locator('[name="round"]').fill("5");
  await page.locator('[name="role"]').selectOption("undertaker");
  await page.locator('[name="targetA"]').selectOption("2");
  await page.locator('[name="result"]').selectOption("mayor");
  await page.locator('main form button[type="submit"]').click();
  await expectPlayer("Dia");
  const tied = page.locator('[data-intel-poison="5"][data-poison-leaders="3,4"]');
  await tied.first().waitFor();
  assert.match(await tied.first().innerText(), /Dia/);
  assert.match(await tied.first().innerText(), /Eli/);
  await showSquare();
  await page.locator('[data-intel-night-leaders="5"] button[data-leader-seat="4"]').click();
  await expectPlayer("Eli");
  await showSquare();
  await page.locator("#intel-round").fill("5");
  await page.locator("#intel-round").evaluate((element) => element.blur());
  await page.waitForSelector('[data-intel-seat="4"][data-verdict="open"]');
  assert.equal(await page.locator("[data-intel-night-leaders]:visible").count(), 0);
  await page.locator('[data-intel-seat="4"]').click();
  await expectPlayer("Eli");
  assert.equal(await page.locator("[data-intel-poison]:visible").count(), 0);
  await overflow();

  // Ada saw the Fortune Teller token. Her nomination can miss a healthy Virgin if Ada is the Drunk.
  await showSquare();
  await page.locator('[data-intel-seat="5"]').click();
  await expectPlayer("Finn");
  await addButton.click();
  await page.locator('[name="kind"]').selectOption("claim");
  await page.locator('[name="round"]').fill("2");
  await page.locator('[name="recordedRound"]').fill("2");
  await page.locator('[name="role"]').selectOption("virgin");
  await page.locator('main form button[type="submit"]').click();
  await expectPlayer("Finn");
  await addButton.click();
  await page.locator('[name="kind"]').selectOption("day");
  await page.locator('[name="round"]').fill("2");
  await page.locator('[name="role"]').selectOption("virgin");
  await page.locator('[name="targetA"]').selectOption("0");
  await page.locator('[name="result"]').selectOption("nothing");
  await page.locator('[name="source"]').selectOption("observed");
  await page.locator('main form button[type="submit"]').click();
  await expectPlayer("Finn");
  const explanations = await dossier.locator("li > p:visible").allTextContents();
  assert.ok(explanations.includes(t("intelClue_virginNominatorDrunk")), explanations.join("\n"));
  const lead = dossier.locator('[data-intel-poison="2"][data-poison-actor="5"]');
  assert.equal(await lead.locator(":scope > p:visible").innerText(), t("intelPoisonBasis_claim"));
  await showSquare();
  assert.equal(await page.locator('[data-intel-seat="5"]').getAttribute("data-verdict"), "open");

  // Ada publicly claims Virgin. Gia's Chef claim cannot turn Ada's missed nomination into a poison clue.
  await page.locator('[data-intel-seat="0"]').click();
  await expectPlayer("Ada");
  await addButton.click();
  await page.locator('[name="kind"]').selectOption("claim");
  await page.locator('[name="round"]').fill("7");
  await page.locator('[name="role"]').selectOption("virgin");
  const virgin = await page.locator('[name="role"] option:checked').innerText();
  await page.locator('main form button[type="submit"]').click();
  await expectPlayer("Ada");
  await addButton.click();
  await page.locator('[name="kind"]').selectOption("day");
  await page.locator('[name="role"]').selectOption("virgin");
  await page.locator('[name="targetA"]').selectOption("6");
  await page.locator('[name="result"]').selectOption("nothing");
  await page.locator('[name="source"]').selectOption("observed");
  await page.locator('main form button[type="submit"]').click();
  await expectPlayer("Ada");
  const claims = await dossier.locator('li[id^="intel-e-"] p:visible').allTextContents();
  assert.ok(claims.includes(t("intelClaimsRole", { who: "Ada", role: virgin })));
  assert.equal(await dossier.locator('[data-intel-poison="7"]').count(), 0);
  await showSquare();
  await page.locator('[data-intel-seat="6"]').click();
  await expectPlayer("Gia");
  const nominatorClues = await dossier.locator("li > p:visible").allTextContents();
  assert.ok(nominatorClues.includes(t("intelClue_virginNomineePrivateRole")));
  assert.ok(!nominatorClues.includes(t("intelClue_virginNominatorDrunk")));

  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => localStorage.removeItem("pg.intel.tb.v1"));
  await page.reload();
  const names = Array.from(
    { length: 15 },
    (_, i) => `AlexandrovnaKonstantinopoulouGulnarHasanli${i + 1}`,
  );
  await page.locator("[data-intel-roster]").fill(names.join("\n"));
  await page.locator("[data-intel-token]").selectOption("poisoner");
  await overflow();
  await page.locator("[data-intel-create]").click();
  await expectSquare(15);
  await overflow();
  const buttons = await seats.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return {
        label: node.getAttribute("aria-label"),
        width: rect.width,
        height: rect.height,
        inside: rect.left >= 0 && rect.right <= innerWidth + 1,
      };
    }),
  );
  for (const [i, button] of buttons.entries()) {
    assert.ok(button.label?.includes(names[i]!), "each seat retains its full accessible name");
    assert.ok(button.width >= 44 && button.height >= 44 && button.inside, JSON.stringify(button));
  }
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expectBottomActions();
  await page.locator('[data-intel-seat="14"]:visible').click();
  await expectPlayer(names[14]!);
  await overflow();
  await expectBottomActions();
  await addButton.click();
  await page.locator('[name="kind"]').selectOption("note");
  await page.locator('[name="actor"]').selectOption("13");
  await page.locator('[name="note"]').fill("Recorded for the adjacent seat");
  await page.locator('main form button[type="submit"]').click();
  await expectPlayer(names[13]!);
  assert.ok((await dossier.innerText()).includes("Recorded for the adjacent seat"));
  await showSquare(15);
  await page.locator('[data-intel-seat="14"]:visible').click();
  await expectPlayer(names[14]!);
  assert.ok(!(await dossier.innerText()).includes("Recorded for the adjacent seat"));

  // The owner's public Chef bluff remains in the notebook after another player reads their role.
  const editor = page.locator("[data-intel-editor]:visible");
  const field = (name: string) => editor.locator('[name="' + name + '"]');
  async function logEntry(
    actor: number,
    round: number,
    kind: "claim" | "day" | "night",
    role: string,
    details: Record<string, string> = {},
  ) {
    await addButton.click();
    await field("kind").selectOption(kind);
    await field("actor").selectOption(String(actor));
    await field("round").fill(String(round));
    await field("role").selectOption(role);
    const roleName = await field("role").locator("option:checked").innerText();
    for (const [control, value] of Object.entries(details))
      await field(control).selectOption(value);
    await editor.locator('button[type="submit"]').click();
    await expectPlayer(names[actor]!);
    return roleName;
  }
  const chef = await logEntry(0, 1, "claim", "chef");
  await logEntry(1, 2, "day", "virgin", { targetA: "0", result: "nothing", source: "observed" });
  assert.ok(
    (await dossier.locator("li > p:visible").allTextContents()).includes(t("intelClue_virginMiss")),
  );
  assert.equal(await dossier.locator("[data-intel-poison]:visible").count(), 0);

  await logEntry(2, 3, "day", "dawn", { result: "died", source: "observed" });
  await logEntry(2, 3, "night", "ravenkeeper", { targetA: "0", result: "poisoner" });
  assert.equal(await dossier.locator("[data-intel-poison]:visible").count(), 0);

  await page.reload();
  await expectSquare(15);
  for (const seat of [1, 2])
    assert.equal(
      await page.locator('[data-intel-seat="' + seat + '"]').getAttribute("data-verdict"),
      "open",
    );
  await page.locator('[data-intel-seat="0"][data-verdict="evil"]').click();
  await expectPlayer(names[0]!);
  const history = await dossier.locator('li[id^="intel-e-"] p:visible').allTextContents();
  assert.ok(history.includes(t("intelClaimsRole", { who: names[0], role: chef })));

  assert.equal(await page.evaluate(() => localStorage.getItem("pg.game.v4")), before);
  await page.setViewportSize({ width: 390, height: 844 });
}

export const browserCases: BrowserCase[] = [
  { name: "load and identity", run: legacyLoadAndIdentity, focused: false },
  { name: "fallback matrix", run: legacyFallbackMatrix, focused: false },
  { name: "demo isolation", run: legacyDemoIsolation, focused: false },
  { name: "table surface", run: legacyTableSurface, focused: false },
  { name: "script switching", run: legacyScriptSwitching, focused: false },
  { name: "bag", run: legacyBag, focused: false },
  { name: "manual play", run: legacyManualPlay, focused: false },
  { name: "role steps", run: legacyRoleSteps, focused: false },
  { name: "console dialogs", run: legacyConsoleDialogs, focused: false },
  { name: "privacy and seat", run: legacyPrivacyAndSeat, focused: false },
  { name: "routes and sheet", run: legacyRoutesAndSheet, focused: false },
  { name: "offline and update", run: legacyOfflineAndUpdate, focused: false },
  { name: "phone acceptance", run: legacyPhoneAcceptance, focused: false },
  { name: "reference-reading", run: referenceReading, focused: true },
  { name: "language-retry", run: languageRetry, focused: true },
  { name: "first-bag-race", run: firstBagRace, focused: true },
  { name: "bag-edit-races", run: bagEditRaces, focused: true },
  { name: "saved-custom-bag", run: savedCustomBagRestoresPool, focused: true },
  { name: "mixed-script", run: mixedScriptDiagnostics, focused: true },
  { name: "verified-jinx", run: verifiedJinxDiagnostics, focused: true },
  { name: "mobile-bag-order", run: mobileBagOrder, focused: true },
  { name: "random-swap", run: randomTabSwap, focused: true },
  { name: "no-beta-labels", run: officialScriptsAreNotBeta, focused: true },
  { name: "role-corrections", run: currentScriptRoleCorrections, focused: true },
  { name: "madness-execution", run: madnessExecutionFromTable, focused: true },
  { name: "abnormal-ledger", run: abnormalLedgerNeedsAWake, focused: true },
  { name: "sweetheart-day", run: sweetheartChoiceAtExecution, focused: true },
  { name: "player-voting", run: playerBubbleVoting, focused: true },
  { name: "player-card", run: playerCardHasNoCountdown, focused: true },
  { name: "seat-lock", run: seatOrderIsFixedAfterStart, focused: true },
  { name: "minion-intro", run: minionIntroHighlight, focused: true },
  { name: "drunk-slayer", run: drunkSlayerFromTable, focused: true },
  { name: "queue-panel", run: queuePanelReachable, focused: true },
  { name: "notes-debounce", run: notesDebounce, focused: true },
  { name: "secrets-checks", run: secretsChecks, focused: true },
  { name: "corrections", run: correctionSurface, focused: true },
  { name: "pacifist-survival", run: pacifistSurvivalControl, focused: true },
  { name: "day-reset", run: dayChangeClearsExecutionDrafts, focused: true },
  { name: "lunatic-setup", run: lunaticSetupControls, focused: true },
  { name: "verification-contracts", run: verificationContracts, focused: true },
  { name: "setup-zero", run: setupZeroIsTheLibrariansAlone, focused: true },
  { name: "tb-wake-registration", run: tbWakeRegistration, focused: true },
  { name: "washerwoman", run: washerwomanFalseInformationCard, focused: true },
  { name: "demon-wake", run: newDemonWakesOnce, focused: true },
  { name: "pukka-goon", run: pukkaChoosesGoonWhileSelfPoisoned, focused: true },
  { name: "goon-alignment", run: goonAlignmentReveal, focused: true },
  { name: "mayor-redirect", run: mayorRedirectIsAsked, focused: true },
  { name: "heir-question", run: heirQuestionLeadsTheNight, focused: true },
  { name: "heir-sheet", run: heirQuestionLeadsAnOpenSheet, focused: true },
  { name: "chef-label", run: chefRegistrationIsLabelled, focused: true },
  { name: "pithag-deaths", run: pithagArbitraryDeathReachable, focused: true },
  { name: "tinker-first-night", run: tinkerFirstNightDeathReachable, focused: true },
  { name: "journal-pairs", run: journalInformationPairsInspectable, focused: true },
  { name: "dreamer-pair", run: dreamerInformationPairThroughTable, focused: true },
  { name: "evil-twin-introduction", run: evilTwinIntroductionThroughTable, focused: true },
  { name: "tinker-night", run: tinkerNightDeathNeedsTheAbility, focused: true },
  { name: "night-resurrection", run: nightResurrectionNeedsTheAbility, focused: true },
  { name: "notes-4000", run: notesInputStaysCompact, focused: true },
  { name: "moonchild-day", run: moonchildAnnouncementDay, focused: true },
  { name: "klutz-day", run: klutzDayChoice, focused: true },
  { name: "step-action", run: stepActionOpensReadyStep, focused: true },
  { name: "mandatory-skip", run: mandatoryStepHasNoSkip, focused: true },
  { name: "step-role-ability", run: stepRoleAbility, focused: true },
  { name: "execute-stale", run: executionConfirmRejectsStaleSelection, focused: true },
  { name: "table-handoff-replacement", run: tableHandoffReplacement, focused: true },
  { name: "reveal-placards", run: privateRevealPlacards, focused: true },
  { name: "step-reveal", run: stepRevealThroughTable, focused: true },
  { name: "token-reveal", run: tokenRevealThroughTable, focused: true },
  { name: "godfather-card", run: godfatherCardThroughTable, focused: true },
  { name: "evil-twin-card", run: evilTwinCardsThroughTable, focused: true },
  { name: "lunatic-card", run: lunaticCardThroughTable, focused: true },
  { name: "storefront-welcome", run: storefrontWelcomeAt390, focused: true },
  { name: "heir-reload", run: heirChoiceSurvivesReload, focused: true },
  { name: "vortox-label", run: vortoxFalseInformationLabel, focused: true },
  { name: "artist-vortox", run: artistVortoxWarning, focused: true },
  { name: "savant-visits", run: savantVisitsFromTable, focused: true },
  { name: "juggler-guesses", run: jugglerGuessesFromTable, focused: true },
  { name: "sv-demon-prefill", run: svDemonOutcomePrefill, focused: true },
  { name: "cerenovus-privacy", run: cerenovusMadnessStaysPrivate, focused: true },
  { name: "adjudication-persistence", run: adjudicationPersistence, focused: true },
  { name: "game-end-chronicle", run: gameEndChronicle, focused: true },
  { name: "bluffs-card", run: bluffsCard, focused: true },
  { name: "spy-grimoire", run: spyGrimoireOverlay, focused: true },
  { name: "barber-prompt", run: barberPromptRevealsToTheActingDemon, focused: true },
  { name: "intel-notebook", run: checkIntelNotebook, focused: true },
];

const browserCaseByName = new Map<string, BrowserCase>();
for (const entry of browserCases) {
  if (browserCaseByName.has(entry.name)) throw new Error("Duplicate browser check: " + entry.name);
  browserCaseByName.set(entry.name, entry);
}

const executed = new Set<string>();

async function runCase(name: string): Promise<void> {
  const entry = browserCaseByName.get(name);
  if (!entry) throw new Error("Unknown browser check: " + name);
  if (executed.has(name)) throw new Error("Browser check ran twice: " + name);
  await timed(name, entry.run);
  executed.add(name);
}

async function runFull(): Promise<void> {
  for (const entry of browserCases) if (!executed.has(entry.name)) await runCase(entry.name);
  assert.equal(
    executed.size,
    browserCases.length,
    `the full run executed ${executed.size} of ${browserCases.length} browser checks`,
  );
}

async function main(): Promise<void> {
  const { chromium } = (await import(
    process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright"
  )) as Playwright;
  const focusedName = process.env.PG_BROWSER_CHECK;
  const focused = focusedName ? browserCaseByName.get(focusedName) : undefined;
  if (focusedName && !focused) throw new Error("Unknown browser check: " + focusedName);
  if (focused && !focused.focused) {
    throw new Error("Browser check is full-run only: " + focusedName);
  }

  // Build and serve a private artifact. A shared dist/ is rewritten by every
  // build, so a concurrent build can swap assets under a running check.
  const artifacts = process.env.PG_SKIP_BUILD
    ? null
    : await mkdtemp(join(tmpdir(), "pg-browsercheck-"));
  if (artifacts) {
    process.on("exit", () => {
      try {
        rmSync(artifacts, { recursive: true, force: true });
      } catch {
        /* the OS temp directory is cleaned eventually */
      }
    });
  }
  dist = artifacts ? join(artifacts, "dist") : join(root, "dist");
  distRoot = artifacts ? join(artifacts, "dist-root") : join(root, "dist-root");

  // The harness drives the built artifact, not the source tree. Build once with
  // the subpath base (and again at the root base for the fallback matrix), then
  // generate the fallback document and the worker from each build.
  if (!process.env.PG_SKIP_BUILD) {
    const build = (base: string, outDir?: string) =>
      run(
        process.execPath,
        [
          join(root, "node_modules/vite/bin/vite.js"),
          "build",
          "--mode",
          "test",
          ...(outDir ? ["--outDir", outDir] : []),
        ],
        { cwd: root, env: { ...process.env, BASE_PATH: base } },
      );
    const post = (base: string, target: string) =>
      Promise.all([
        run(process.execPath, [join(root, "scripts/build-fallback.ts"), "--root", target], {
          cwd: root,
          env: { ...process.env, BASE_PATH: base },
        }),
        run(
          process.execPath,
          [
            join(root, "scripts/build-offline.ts"),
            "--root",
            target,
            "--out",
            join(target, "sw.js"),
          ],
          { cwd: root, env: { ...process.env, BASE_PATH: base } },
        ),
      ]);
    await build(BASE, dist);
    await post(BASE, dist);
    if (!focusedName) {
      await build("/", distRoot);
      await post("/", distRoot);
    }
  }
  if (focusedName) {
    console.log(`Focused check: ${focusedName}; project-base artifact only.`);
  }

  // A mutable release lets the update-flow check deploy a second worker version.
  async function before(request: IncomingMessage, response: ServerResponse, pathname: string) {
    if (!pathname.startsWith(BASE)) return false;
    const relative = pathname.slice(BASE.length);
    if (relative === "sw.js" && releaseOverride !== null) {
      response.writeHead(200, {
        "content-type": "text/javascript",
        "cache-control": "no-store",
      });
      response.end(releaseOverride);
      return true;
    }
    return false;
  }

  const server = createDistServer({ root: dist, prefix: BASE, before });
  await new Promise<void>((done) =>
    server.listen(0, "127.0.0.1", () => {
      done();
    }),
  );
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${BASE}`;
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(() => {
    try {
      sessionStorage.setItem(
        "pg-test-loads",
        String(Number(sessionStorage.getItem("pg-test-loads") || "0") + 1),
      );
    } catch {
      /* storage can be unavailable during teardown */
    }
    // Test-mode entry: the page resolves this specifier at runtime, so the
    // harness never bundles it.
    window.PG_MODULES = () => import(String("/pocket/test-entry.js"));
    // Fixtures advance the night without playing an ability. A permitted skip is
    // the engine's; a mandatory living step is marked directly, because the host
    // rule is not what the fixture exercises.
    window.fixtureSkip = (engine, game, key, reason = "browser check") => {
      const step = game.night.queue.find((entry) => entry.key === key);
      if (!step || step.done || step.skipped) return false;
      if (engine.skipStep(game, key, reason).ok) return true;
      step.done = true;
      step.skipped = true;
      return true;
    };
  });
  page = await context.newPage();
  context.on("page", (tab) => tab.on("pageerror", (error) => errors.push(error.message)));
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) failed.push(`${response.status()} ${response.url()}`);
  });
  await mkdir(screenshots, { recursive: true });

  try {
    if (focused) {
      await page.goto(url);
      await route("/table");
      await runCase(focused.name);
      assert.deepEqual(errors, [], `console: ${errors.join(" | ")}; failed: ${failed.join(" | ")}`);
      console.log("Browser check passed: " + focused.name);
    } else {
      await runFull();
      assert.deepEqual(errors, [], `console: ${errors.join(" | ")}; failed: ${failed.join(" | ")}`);
      console.log(`Browser checks passed: ${browserCases.length} cases.`);
      console.log("Screenshots: " + screenshots);
    }
  } finally {
    await browser.close();
    await new Promise((done) => server.close(done));
  }
}

const stepRole = () =>
  page.evaluate(async () => {
    const { currentStep } = (await window.PG_MODULES()).engine;
    const { state } = (await window.PG_MODULES()).store;
    const step = currentStep(state);
    return step && (step.roleId || step.system);
  });

async function settled(target: Page = page) {
  await target.evaluate(
    () =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
  );
}

/** One icon of the web app manifest the identity check reads. */
interface ManifestIcon {
  sizes?: string;
  src: string;
  type?: string;
}

/** The web app manifest fields the identity check reads. */
interface ManifestBody {
  icons?: ManifestIcon[];
  name?: string;
  short_name?: string;
}

async function route(path: string) {
  // Mirror real navigation: stay inside the app's project subpath so that a
  // reload still resolves to a served document.
  await page.evaluate((href) => {
    history.pushState(null, "", href);
    dispatchEvent(new PopStateEvent("popstate"));
  }, "/pocket" + path);
  await page.waitForFunction((path) => document.body.dataset.route === path.slice(1), path);
  await settled();
}

async function languageRetry() {
  const reader = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await reader.addInitScript(() => {
      localStorage.setItem("pg.lang", "en");
      const append = Element.prototype.append;
      Element.prototype.append = function (...nodes) {
        for (const node of nodes) {
          if (node instanceof HTMLScriptElement && node.src.endsWith("/ru_RU.js")) {
            node.src = "data:text/javascript,void%200";
            Element.prototype.append = append;
          }
        }
        append.apply(this, nodes);
      };
    });
    const tab = await reader.newPage();
    await tab.goto(new URL("reference/chef", url).href);
    await tab.getByRole("button", { name: /^RU$/ }).click();
    await tab.getByRole("button", { name: /^Retry$/ }).waitFor();
    assert.equal(await tab.locator("html").getAttribute("lang"), "en");
    assert.equal(await tab.getByRole("heading", { name: /^Chef$/ }).count(), 1);
    await tab.getByRole("button", { name: /^Retry$/ }).click();
    await tab.getByRole("heading", { name: /^Повар$/ }).waitFor();
    assert.equal(await tab.locator("html").getAttribute("lang"), "ru");
    assert.equal(
      await tab.getByRole("button", { name: "RU" }).getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(await tab.locator("#language-status").isVisible(), false);
  } finally {
    await reader.close();
  }
}

async function referenceReading() {
  const reader = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await reader.addInitScript(() => {
      localStorage.setItem("pg.lang", "en");
      const fetch = window.fetch.bind(window);
      const failedRequest = new Promise<Response>((resolve) => {
        window.addEventListener(
          "reference-test-offline",
          () => resolve(new Response(null, { status: 503 })),
          { once: true },
        );
      });
      window.fetch = (input, options) => {
        if (String(input).endsWith("/assets/data/reference.json")) {
          window.fetch = fetch;
          return failedRequest;
        }
        return fetch(input, options);
      };
    });
    const tab = await reader.newPage();
    await tab.goto(new URL("reference/pithag", url).href);
    await tab.getByRole("heading", { name: "Ability" }).waitFor();
    const status = tab.locator("article [role=status]");
    assert.match(await status.innerText(), /Loading/);
    assert.doesNotMatch(await tab.locator("article").innerText(), /no separate interactions/i);
    await tab.evaluate(() => window.dispatchEvent(new Event("reference-test-offline")));
    await tab.getByRole("button", { name: "Retry" }).waitFor();
    assert.match(await status.innerText(), /could not be loaded/);
    assert.doesNotMatch(await tab.locator("article").innerText(), /no separate interactions/i);
    await tab.getByRole("button", { name: "Retry" }).click();
    await tab.getByRole("link", { name: "Goon" }).waitFor();
    const readingUrl = new URL("reference/pithag?from=sheet#ability", url).href;
    await tab.evaluate((href) => {
      history.replaceState(history.state, "", href);
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    }, readingUrl);
    await settled(tab);
    assert.equal(tab.url(), readingUrl);
    await tab.getByRole("link", { name: "Goon" }).waitFor();
    await tab.getByRole("link", { name: /All characters/ }).click();
    const search = tab.getByRole("searchbox");
    await search.fill("Chef");
    const chef = tab.locator("a[href$='/reference/chef']");
    await chef.click();
    await tab.getByRole("heading", { name: "Chef" }).waitFor();
    await tab.evaluate(() => history.back());
    await search.waitFor();
    assert.equal(await search.inputValue(), "Chef");
    await chef.click();
    await tab.getByRole("link", { name: /All characters/ }).click();
    await search.waitFor();
    assert.equal(await search.inputValue(), "Chef");

    await tab.getByRole("button", { name: "Bad Moon Rising" }).click();
    await tab.getByRole("button", { name: "Reset filters" }).waitFor();
    assert.equal(await chef.count(), 0, "edition and name filters intersect");
    await tab.getByRole("button", { name: "Reset filters" }).click();
    assert.equal(await search.inputValue(), "");
    await chef.waitFor();

    for (const path of ["sheets", "sheet/en/nope", "reference/chef/extra"]) {
      await tab.goto(new URL(path, url).href);
      await tab.waitForSelector("body[data-route=table]");
    }
    await tab.goto(new URL("table", url).href);
    await tab.waitForSelector("body[data-route=table]");
    await tab.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
    );
    await tab.waitForSelector("body[data-route=player]");
    assert.equal(tab.url(), new URL("player", url).href);
  } finally {
    await reader.close();
  }
}

async function sheetRoute(path: string) {
  await page.evaluate((href) => {
    history.pushState(null, "", href);
    dispatchEvent(new PopStateEvent("popstate"));
  }, "/pocket" + path);
  await page.waitForFunction(() => document.body.dataset.route === "sheet");
  await settled();
}
async function overflow() {
  const detail = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > innerWidth,
    route: location.pathname,
    width: innerWidth,
    elements: [...document.querySelectorAll("#screen *")]
      .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
      .slice(0, 6)
      .map((el) => ({
        tag: el.tagName,
        class: el.className,
        right: el.getBoundingClientRect().right,
      })),
  }));
  assert.equal(detail.overflow, false, JSON.stringify(detail));
}
// Issue #143: a role card must show its complete role. The ability text comes
// from the loaded catalog, no clamp applies, and the card grows instead of
// clipping the text.
async function sheetLegibility(widths: number[], expected = 77) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await settled();
    assert.equal(
      await page.locator(".sheet-role").count(),
      expected,
      `${width}px: every standard role and Traveller is present`,
    );
    const problems = await page.evaluate(() => {
      const abilityById = new Map(
        (window.PG?.roles ?? []).map((role) => [role.id, role.ability ?? ""]),
      );
      const problems = [];
      for (const card of document.querySelectorAll<HTMLElement>(".sheet-role")) {
        const id = card.dataset.roleId ?? "";
        const article = card.querySelector("article");
        const name = card.querySelector("h3");
        const text = card.querySelector("p");
        if (!article || !name || !text) {
          problems.push(`${id}: incomplete card markup`);
          continue;
        }
        if (text.textContent !== abilityById.get(id))
          problems.push(`${id}: ability text differs from the catalog`);
        const clamp = getComputedStyle(text).webkitLineClamp;
        if (clamp !== "none") problems.push(`${id}: -webkit-line-clamp is ${clamp}`);
        if (text.scrollHeight > text.clientHeight + 1)
          problems.push(`${id}: ability clips ${text.scrollHeight}>${text.clientHeight}`);
        if (article.scrollHeight > article.clientHeight + 1)
          problems.push(`${id}: card clips ${article.scrollHeight}>${article.clientHeight}`);
        const abilitySize = parseFloat(getComputedStyle(text).fontSize);
        if (abilitySize < 12) problems.push(`${id}: ability font size ${abilitySize}px`);
        const nameSize = parseFloat(getComputedStyle(name).fontSize);
        if (nameSize < 16) problems.push(`${id}: name font size ${nameSize}px`);
      }
      return problems.slice(0, 8);
    });
    assert.deepEqual(problems, [], `${width}px: ${problems.join("; ")}`);
    await overflow();
  }
}
async function chooseLanguage(lang: string) {
  const toggle = page.locator("[data-app-bar-toggle]");
  const usesMenu = await toggle.isVisible();
  if (usesMenu && (await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
    await page.locator("[data-app-bar-menu]").waitFor({ state: "visible" });
  }
  await page.locator(`.lang-switch [data-lang="${lang}"]`).click();
  await page.waitForSelector(`html[lang="${lang}"]`);
  if (usesMenu && (await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
  await settled();
}
// The host tools live in the table menu; open it only when it is closed.
async function openTableMenu(target: Page = page) {
  if (await target.locator("[data-menu]").count()) return;
  await target.locator('[data-act="menu"]:visible').click();
  await target.waitForSelector("[data-menu]");
}
// The day-help sheet owns the host actions. Open it from the dock when the
// table is showing, otherwise from the menu's plain link to the sheet.
async function openDayHelp(target: Page = page) {
  const dock = target.locator('footer [data-act="day-help"]');
  if (await dock.count()) {
    await dock.click();
  } else {
    await openTableMenu(target);
    await target.locator('[data-menu] [data-act="day-help"]').click();
  }
  await target.locator('[role="dialog"]').waitFor();
}
// Execution is a two-step control: arm from the dock, confirm in the sheet.
async function executeNow(target: Page = page) {
  await target.locator('[data-act="execute"]').click();
  await target.waitForSelector('[data-act="execute-confirm"]');
  await target.locator('[data-act="execute-confirm"]').click();
}

// The dock action opens the sheet only when the step holds every required
// input, and that sheet can confirm.
async function stepActionOpensReadyStep() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedMayorNight2();
  await route("/table");
  await page.locator('[data-target][data-id="1"]').click();
  await settled();
  const target = page.locator('[data-target][data-id="1"]');
  assert.equal(await target.getAttribute("aria-pressed"), "true", "the choice is selected");
  const initialUrl = page.url();
  const hubRule = page.locator('[data-act="table-rule"]');
  await hubRule.click();
  const rulePane = page.locator("[data-table-rule-sheet]");
  await rulePane.waitFor();
  const ruleDialog = page.locator('[role="dialog"]:has([data-table-rule-sheet])');
  const bounds = await ruleDialog.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
  assert.ok(bounds.y + bounds.height >= 843, "the quick reference is a bottom sheet");
  await rulePane.locator('a[href*="oldid="]').waitFor();
  assert.equal(
    await rulePane.locator('a[href*="/reference/"]').getAttribute("target"),
    "_blank",
    "reading the full reference leaves the table open",
  );
  await ruleDialog.locator('[data-act="close"]').click();
  await rulePane.waitFor({ state: "hidden" });
  assert.equal(page.url(), initialUrl, "the reference does not navigate");
  assert.equal(await target.getAttribute("aria-pressed"), "true", "closing keeps the choice");
  await page.waitForFunction(
    (selector) => Boolean(document.activeElement?.matches(selector)),
    '[data-act="table-rule"]',
    { timeout: 3000 },
  );

  const action = page.locator('[data-act="complete"]');
  assert.equal(await action.isEnabled(), true, "a ready step enables the dock action");
  await action.click();
  const confirm = page.locator('[data-act="step-confirm"]');
  await confirm.waitFor();
  assert.equal(await confirm.isEnabled(), true, "a ready step opens a confirmable sheet");
  const nestedRule = page.locator('[data-step-sheet] [data-act="table-rule"]');
  await nestedRule.click();
  await rulePane.waitFor();
  await page.keyboard.press("Escape");
  await rulePane.waitFor({ state: "hidden" });
  assert.equal(await confirm.isEnabled(), true, "Escape closes only the rule, not the step");
  await page.waitForFunction(
    (selector) => Boolean(document.activeElement?.matches(selector)),
    '[data-step-sheet] [data-act="table-rule"]',
    { timeout: 3000 },
  );
  await settled();
  const previewKeys = () =>
    page.evaluate(async () => {
      const { engine } = await window.PG_MODULES();
      return [...engine.defaultRuntime.timestamps.keys()];
    });
  const beforeTick = await previewKeys();
  // One second used to re-render the whole console and allocate a new preview.
  await page.waitForTimeout(1100);
  assert.deepEqual(
    await previewKeys(),
    beforeTick,
    "the idle step sheet does not rerun its preview",
  );
  await confirm.click();
  await settled();
  assert.equal(
    await page.locator('[data-act="step-confirm"]').count(),
    0,
    "a confirmed step closes the sheet",
  );
  assert.equal(
    await page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      return engine.currentStep(store.state)?.roleId ?? null;
    }),
    "imp",
    "the confirmed step advances the wake",
  );
}

// A living actor's mandatory step offers no Skip control, the command is
// refused, and the Po records "no one" through the ordinary confirmation.
async function mandatoryStepHasNoSkip() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedImpAttackNight2();
  await route("/table");
  await page.locator('[data-target][data-id="1"]').click();
  await settled();
  assert.equal(
    await page.locator('[data-table-dock] [data-act="skip"]').count(),
    0,
    "the dock offers no skip on the Imp's mandatory step",
  );
  await page.locator('[data-act="complete"]').click();
  const confirm = page.locator('[data-act="step-confirm"]');
  await confirm.waitFor();
  assert.equal(
    await page.locator('[data-act="step-skip"]').count(),
    0,
    "the step sheet offers no skip",
  );
  const refused = await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    return store.dispatch({
      id: "mandatory-skip-" + crypto.randomUUID(),
      type: "skipStep",
      payload: { key: engine.currentStep(store.state)!.key },
    });
  });
  assert.equal(refused.status, "rejected", "the command is refused");
  assert.equal(refused.errorCode, "error.80");
  await page.keyboard.press("Escape");
  await settled();

  await seedPoNight2();
  await route("/table");
  assert.equal(
    await page.locator('[data-act="no-one"]').count(),
    1,
    "the dock names the Po's no-one choice",
  );
  assert.equal(
    await page.locator('[data-table-dock] [data-act="skip"]').count(),
    0,
    "the dock offers no skip on the Po's step",
  );
  await page.locator('[data-act="complete"]').click();
  const poConfirm = page.locator('[data-act="step-confirm"]');
  await poConfirm.waitFor();
  assert.equal(await page.locator('[data-act="step-skip"]').count(), 0, "the Po offers no skip");
  assert.equal(
    await page.locator('[data-act="step-no-one"]').count(),
    1,
    "the sheet names the Po's no-one choice",
  );
  assert.equal(
    await page.locator("[data-step-no-one-hint]").count(),
    1,
    "the sheet explains what the choice does",
  );
  await page.locator('[data-act="step-no-one"]').click();
  await settled();
  const recorded = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return store.state.players["6"].used.poNoOne === true;
  });
  assert.equal(recorded, true, "the no-one choice is recorded");
  const next = await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    const game = structuredClone(store.state);
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    for (const type of ["endNight", "endDay", "startNight"]) {
      const result = engine.applyCommand(game, { id: "po-next-" + type, type, payload: {} });
      if (result.status !== "allowed") throw new Error(type + ": " + JSON.stringify(result));
    }
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "po") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const step = engine.currentStep(game);
    return {
      role: step?.roleId ?? null,
      min: step?.minTargets ?? null,
      max: step?.maxTargets ?? null,
    };
  });
  assert.deepEqual(next, { role: "po", min: 3, max: 3 }, "the next Po step takes three targets");
  await seedPoNight2(true);
  await route("/table");
  await page.locator('[data-act="table-rule"]').click();
  const rulePane = page.locator("[data-table-rule-sheet]");
  await rulePane.waitFor();
  const lang = await page.locator("html").getAttribute("lang");
  const three = lang === "ru" ? "Три игрока" : lang === "az" ? "Üç oyunçu" : "Three players";
  assert.deepEqual(
    (await rulePane.locator("dd").allTextContents()).slice(-1),
    [three],
    "the quick rule reports three targets on the charged Po's 390px layout",
  );
  await page.keyboard.press("Escape");
  await rulePane.waitFor({ state: "hidden" });
}

// A Bad Moon Rising role wake shows the character's ability: its guide check
// is the shared edition sentence, not a role-specific prompt. A system step
// keeps the generic guide text.
async function stepRoleAbility() {
  await page.setViewportSize({ width: 390, height: 844 });
  const result = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment: Record<string, string> = {
      1: "tinker",
      2: "courtier",
      3: "chambermaid",
      4: "gossip",
      5: "sailor",
      6: "exorcist",
      7: "assassin",
      8: "po",
    };
    const game = model.createGame(8);
    game.scriptId = "bmr";
    game.script = {
      ...game.script,
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [...rules.BMR_ALL],
    };
    Object.keys(assignment).forEach((id) => {
      game.players[id].name = id === "1" ? "Alice" : "Player " + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 8;
    game.setup.roles = Object.values(assignment);
    game.setup.bluffs = ["innkeeper", "grandmother", "minstrel"];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) return start;
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  await settled();
  await route("/table");
  await page.waitForSelector("[data-dock-hint]");
  const abilities = await page.evaluate(() =>
    (window.PG?.roles ?? []).map((role) => role.ability || ""),
  );
  const systemHint = await page.locator("[data-dock-hint]").innerText();
  assert.equal(
    abilities.some((text) => text && systemHint.includes(text)),
    false,
    "a system step's dock hint is not a role ability",
  );
  const currentRole = () =>
    page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      return engine.currentStep(store.state)?.roleId ?? null;
    });
  for (let i = 0; i < 4 && (await currentRole()) !== "sailor"; i++) {
    await page.locator('[data-act="complete"]').click();
    await settled();
    const confirm = page.locator('[data-act="step-confirm"]');
    if (await confirm.count()) {
      await confirm.click();
      await settled();
    }
  }
  assert.equal(await currentRole(), "sailor", "the Sailor step is current");
  const ability = await page.evaluate(
    () => window.PG?.roles?.find((role) => role.id === "sailor")?.ability || "",
  );
  assert.ok(ability, "the catalog states the Sailor's ability");
  assert.ok(
    (await page.locator("[data-dock-hint]").innerText()).includes(ability),
    "the dock hint names the Sailor's ability",
  );
  // A role-specific guide check wins over the ability itself, so the hint must
  // name the check, not repeat the Poisoner's ability text.
  await seed(7);
  await route("/table");
  await page.waitForSelector("[data-dock-hint]");
  for (let i = 0; i < 6 && (await currentRole()) !== "poisoner"; i++) {
    await page.locator('[data-act="complete"]').click();
    await settled();
    const confirm = page.locator('[data-act="step-confirm"]');
    if (await confirm.count()) {
      await confirm.click();
      await settled();
    }
  }
  assert.equal(await currentRole(), "poisoner", "the Poisoner step is current");
  const poisonerAbility = await page.evaluate(
    () => window.PG?.roles?.find((role) => role.id === "poisoner")?.ability || "",
  );
  assert.ok(poisonerAbility, "the catalog states the Poisoner's ability");
  const poisonerHint = await page.locator("[data-dock-hint]").innerText();
  assert.ok(poisonerHint.trim(), "the Poisoner step's dock hint is not empty");
  assert.equal(
    poisonerHint.includes(poisonerAbility),
    false,
    "the role-specific guide check beats the Poisoner's ability",
  );
  await seed(7);
  await route("/table");
}

// Fixture setup, not a host action: advance the current night step even when the
// console rightly offers no Skip control for a mandatory wake.
async function advanceFixtureStep(target: Page = page) {
  await target.evaluate(async () => {
    const { store, engine } = await window.PG_MODULES();
    const step = engine.currentStep(store.state);
    if (!step) return;
    const applied = store.dispatch({ type: "skipStep", payload: { key: step.key } });
    if (applied.status === "allowed") return;
    const next = structuredClone(store.state);
    const entry = next.night.queue.find((candidate) => candidate.key === step.key);
    if (!entry) return;
    entry.done = true;
    entry.skipped = true;
    store.replaceState(next);
  });
  await settled(target);
}

async function tableHandoffReplacement() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(7);
  await route("/table");
  const openPlayer = async () => {
    await page.locator('[data-act="roster"]').click();
    await page.locator('[data-roster-player="1"] [data-act="role-card"]').click();
  };
  const returnCoveredDevice = async () => {
    await page.locator("[data-handoff-covered]").waitFor();
    assert.equal(await page.locator("[data-player-card-role]").count(), 0);
    assert.equal(await page.locator('[data-act="hide-grimoire"]').count(), 0);
    assert.equal(await page.locator("[data-console]").isVisible(), false);
    await page.locator('[data-act="hide-card"]').click();
    await page.locator("[data-console]").waitFor();
  };
  await openPlayer();
  await page.locator('[data-act="player-card"]').click();
  const role = await page.locator("[data-player-card-role]").innerText();
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const result = store.dispatch({ type: "setNotes", payload: { notes: "host note" } });
    if (result.status !== "allowed") throw new Error(JSON.stringify(result));
  });
  assert.equal(await page.locator("[data-player-card-role]").innerText(), role);
  await seed(15);
  await returnCoveredDevice();

  await openPlayer();
  await page.locator('[data-act="player-correct"]').click();
  await page.locator('[data-correct="reason"]').fill("old correction");
  await seed(7);
  assert.equal(await page.locator('[data-act="apply-correction"]').count(), 0);
  assert.equal(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.players["1"].alive),
    true,
  );

  // Advance fixture wakes without changing the route behind the open card.
  await seed(15);
  for (const roleId of ["chef", "spy"]) {
    await page.evaluate(async (roleId) => {
      const { engine, store } = await window.PG_MODULES();
      const next = structuredClone(store.state);
      const target = next.night.queue.find((step) => step.roleId === roleId);
      if (!target) throw new Error("Missing fixture wake " + roleId);
      // Present either fixture independently of the edition's wake order.
      for (const step of next.night.queue) {
        step.done = step !== target;
        step.skipped = false;
      }
      if (engine.currentStep(next)?.key !== target.key) throw new Error("Wrong fixture wake");
      store.replaceState(next);
    }, roleId);
    await page.locator('[data-act="complete"]').click();
    await page
      .locator(roleId === "chef" ? '[data-act="show-info"]' : '[data-act="show-grimoire"]')
      .click();
    await advanceFixtureStep();
    await returnCoveredDevice();
  }
}

// Issue #600: the private reveal shows one player the chosen placards behind
// the privacy surface and records nothing in the game state.
async function privateRevealPlacards() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(7);
  await route("/table");
  await page.keyboard.press("Escape");
  await settled();
  const before = await page.evaluate(async () =>
    JSON.stringify((await window.PG_MODULES()).store.state),
  );

  const openPicker = async () => {
    await openTableMenu();
    await page.locator('[data-act="reveal-open"]').click();
    await page.locator("[data-reveal-picker]").waitFor();
  };

  await openPicker();
  await page.screenshot({ path: join(screenshots, "reveal-picker-390.png") });
  await page.locator("select[data-reveal-placard]").selectOption("you-are");
  for (const role of ["chef", "empath"]) {
    await page.locator("select[data-reveal-role]").selectOption(role);
    await page.locator('[data-act="reveal-add-role"]').click();
  }
  for (const player of ["2", "3"]) {
    await page.locator("select[data-reveal-player]").selectOption(player);
    await page.locator('[data-act="reveal-add-player"]').click();
  }
  await page.locator("select[data-reveal-recipient]").selectOption("1");
  await page.locator('[data-act="reveal-show"]').click();
  await page.locator("[data-player-card]").waitFor();
  assert.match(
    await page.locator('[data-reveal-placard="you-are"]').innerText(),
    /Ваша роль|You are the|Sizin rolunuz/i,
    "the card shows the chosen placard",
  );
  assert.equal(
    await page.locator('[data-reveal-part="role"]').count(),
    2,
    "the card holds every chosen character token",
  );
  for (const role of ["chef", "empath"]) {
    assert.equal(
      await page.locator(`[data-reveal-part="role"] [data-role-token="${role}"]`).count(),
      1,
      "the chosen role " + role + " is present",
    );
  }
  assert.ok(
    (await page.locator('[data-reveal-part="role"]').first().innerText()).trim().length > 0,
    "the chosen role is named",
  );
  assert.equal(
    await page.locator('[data-reveal-part="player"]').count(),
    2,
    "the card holds every chosen player reference",
  );
  assert.match(
    await page.locator('[data-reveal-part="player"]').first().innerText(),
    /Player 2/,
    "the chosen player is named",
  );
  assert.match(
    await page.locator("[data-reveal-recipient]").innerText(),
    /Alice/,
    "the card names the chosen recipient",
  );
  assert.equal(
    await page.locator("[data-console]").isVisible(),
    false,
    "the console stays covered by the handoff",
  );
  await page.screenshot({ path: join(screenshots, "reveal-card-390.png") });

  await page.keyboard.press("Escape");
  await page.locator("[data-reveal-card]").waitFor({ state: "detached" });
  assert.equal(await page.locator("[data-reveal-card]").count(), 0, "Escape closes the reveal");
  await page.waitForSelector("[data-console]");
  assert.equal(await page.locator("[data-console]").isVisible(), true, "the console returns");

  await openPicker();
  await page.locator("select[data-reveal-recipient]").selectOption("");
  await page.locator("select[data-reveal-placard]").selectOption("this-demon");
  await page.locator('[data-act="reveal-show"]').click();
  await page.locator("[data-player-card]").waitFor();
  assert.match(
    await page.locator('[data-reveal-placard="this-demon"]').innerText(),
    /Этот игрок — Демон|This is the Demon|Bu Şeytandır/i,
    "the card shows the chosen placard",
  );
  assert.equal(
    await page.locator('[data-reveal-part="role"]').count(),
    0,
    "an unchosen role part is absent",
  );
  assert.equal(
    await page.locator('[data-reveal-part="player"]').count(),
    0,
    "an unchosen player part is absent",
  );
  assert.equal(
    await page.locator('[data-reveal-part="alignment"]').count(),
    0,
    "an unchosen alignment part is absent",
  );
  assert.equal(
    await page.locator("[data-reveal-recipient]").count(),
    0,
    "an unchosen recipient is absent",
  );
  await page.locator('[data-act="hide-card"]').click();
  await page.locator("[data-player-card]").waitFor({ state: "detached" });

  const after = await page.evaluate(async () =>
    JSON.stringify((await window.PG_MODULES()).store.state),
  );
  assert.equal(after, before, "the reveal leaves the game state untouched");

  await finishNight();
  if (await page.locator('[data-act="dawn-dismiss"]').count())
    await page.locator('[data-act="dawn-dismiss"]').click();
  await openTableMenu();
  assert.equal(
    await page.locator('[data-act="reveal-open"]').count(),
    1,
    "the day menu still offers the reveal",
  );
  await page.locator('[data-act="reveal-open"]').click();
  await page.locator("[data-reveal-picker]").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("[data-reveal-picker]").waitFor({ state: "detached" });
  assert.equal(await page.locator("[data-reveal-picker]").count(), 0, "Escape closes the picker");
}

// A rule-driven character change queues a private reveal step; that step must
// offer the handoff and the card must show the new role to its owner.
async function stepRevealThroughTable() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const roles = [
      "clockmaker",
      "dreamer",
      "artist",
      "sweetheart",
      "klutz",
      "snakecharmer",
      "eviltwin",
      "fanggu",
    ];
    const game = model.createGame(roles.length);
    game.scriptId = "snv";
    game.script = {
      ...game.script,
      id: "snv",
      name: "Sects & Violets",
      edition: "snv",
      roles: [...rules.SNV_ALL],
    };
    game.setup.count = roles.length;
    game.setup.roles = [...roles];
    game.setup.bluffs = ["juggler", "savant", "mutant"];
    game.setup.evilTwinGoodId = "clockmaker";
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    const dealt = engine.dealGame(game, {
      assignment: {
        "1": "clockmaker",
        "2": "dreamer",
        "3": "snakecharmer",
        "4": "artist",
        "5": "sweetheart",
        "6": "klutz",
        "7": "eviltwin",
        "8": "fanggu",
      },
    });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    if (!engine.startNight(game).ok) return { ok: false, error: "night 1 did not start" };
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const endedNight = engine.endNight(game);
    if (!endedNight.ok) return { ok: false, step: "night 1", endedNight };
    const endedDay = engine.endDay(game);
    if (!endedDay.ok) return { ok: false, step: "day 1", endedDay };
    if (!engine.startNight(game).ok) return { ok: false, error: "night 2 did not start" };
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "snakecharmer") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    if (engine.currentStep(game)?.roleId !== "snakecharmer") {
      return { ok: false, error: "the Snake Charmer does not wake" };
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");

  await page.locator('[data-target][data-id="8"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  await page.waitForFunction(
    async () => {
      const { store } = await window.PG_MODULES();
      const current = store.state.night.queue.find((step) => !step.done && !step.skipped);
      return current?.system === "youare" && current.actorId === "3";
    },
    undefined,
    { timeout: 5000 },
  );
  await settled();

  const queued = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return store.state.night.queue
      .filter((step) => step.system === "youare")
      .map((step) => String(step.actorId))
      .sort();
  });
  assert.deepEqual(
    queued,
    ["3", "8"],
    "the swap queues a reveal for the new Demon and the new Snake Charmer",
  );

  const stateBefore = await page.evaluate(async () =>
    JSON.stringify((await window.PG_MODULES()).store.state),
  );
  // The step sheet renders the current reveal step and offers the handoff.
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').waitFor();
  await page.locator('[data-act="show-step-reveal"]').first().click();
  await page.locator("[data-player-card]").waitFor();
  assert.equal(
    await page.locator('[data-reveal-placard="you-are"]').count(),
    2,
    "the Snake Charmer sequence repeats the YOU ARE placard",
  );
  assert.match(
    await page.locator('[data-reveal-placard="you-are"]').first().innerText(),
    /Ваша роль|You are the|Sizin rolunuz/i,
    "the reveal step opens the you-are placard",
  );
  assert.equal(
    await page.locator('[data-reveal-part="role"] [data-role-token="fanggu"]').count(),
    1,
    "the new Demon sees the Demon token",
  );
  assert.equal(
    await page.locator('[data-reveal-part="alignment"]').count(),
    1,
    "the new Demon sees the alignment placard",
  );
  assert.match(
    await page.locator("[data-reveal-recipient]").innerText(),
    /Player 3/,
    "the reveal names its owner",
  );
  await page.screenshot({ path: join(screenshots, "step-reveal-390.png") });
  await page.locator('[data-act="hide-card"]').click();
  await page.locator("[data-player-card]").waitFor({ state: "detached" });
  const stateAfter = await page.evaluate(async () =>
    JSON.stringify((await window.PG_MODULES()).store.state),
  );
  assert.equal(stateAfter, stateBefore, "opening the reveal step changes no state");

  const confirmReveal = page.locator('[data-act="step-confirm"]');
  if (await confirmReveal.count()) {
    await confirmReveal.click();
  } else {
    await page.locator('[data-act="complete"]').click();
    await confirmReveal.click();
  }
  await settled();
  await page.waitForFunction(
    async () => {
      const { store } = await window.PG_MODULES();
      const current = store.state.night.queue.find((step) => !step.done && !step.skipped);
      return current?.system === "youare" && current.actorId === "8";
    },
    undefined,
    { timeout: 5000 },
  );
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').waitFor();
  await page.locator('[data-act="show-step-reveal"]').first().click();
  await page.locator("[data-player-card]").waitFor();
  assert.equal(
    await page.locator('[data-reveal-part="role"] [data-role-token="snakecharmer"]').count(),
    1,
    "the new Snake Charmer sees the Snake Charmer token",
  );
  await page.locator('[data-act="hide-card"]').click();
  await page.locator("[data-player-card]").waitFor({ state: "detached" });
}

// The Cerenovus and the Exorcist address a card to one player: the mad target
// learns the character they must be mad about, and the blocked Demon learns who
// blocked it. Both open from the step that wrote them and expose nothing else.
async function tokenRevealThroughTable() {
  await page.setViewportSize({ width: 390, height: 844 });

  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    // Eight seats: the Fang Gu adds an Outsider, so the bag holds four
    // Townsfolk, two Outsiders, the Cerenovus and the Demon (Fang Gu r2974).
    const roles = [
      "clockmaker",
      "dreamer",
      "artist",
      "towncrier",
      "klutz",
      "sweetheart",
      "cerenovus",
      "fanggu",
    ];
    const game = model.createGame(8);
    game.scriptId = "snv";
    game.script = {
      ...game.script,
      id: "snv",
      name: "Sects & Violets",
      edition: "snv",
      roles: [...rules.SNV_ALL],
    };
    game.setup.count = 8;
    game.setup.roles = [...roles];
    game.setup.bluffs = ["oracle", "sage", "savant"];
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    const dealt = engine.dealGame(game, {
      assignment: {
        "1": "clockmaker",
        "2": "dreamer",
        "3": "towncrier",
        "4": "klutz",
        "5": "sweetheart",
        "6": "artist",
        "7": "cerenovus",
        "8": "fanggu",
      },
    });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    if (!engine.startNight(game).ok) return { ok: false, error: "night 1 did not start" };
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "cerenovus") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    if (engine.currentStep(game)?.roleId !== "cerenovus") {
      return { ok: false, error: "the Cerenovus does not wake" };
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");

  // The Cerenovus picks seat 3 and a character; the card names that character.
  await page.locator('[data-target][data-id="3"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  await page.locator("[data-bmr-role]").selectOption("artist");
  await settled();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  await page.waitForFunction(
    async () => {
      const { store } = await window.PG_MODULES();
      const current = store.state.night.queue.find((step) => !step.done && !step.skipped);
      return current?.system === "cerenovus" && current.actorId === "3";
    },
    undefined,
    { timeout: 5000 },
  );
  await settled();
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').waitFor();
  await page.locator('[data-act="show-step-reveal"]').first().click();
  await page.locator("[data-player-card]").waitFor();
  assert.equal(
    await page.locator('[data-reveal-placard="selected-you"]').count(),
    1,
    "the Cerenovus card opens the THIS CHARACTER SELECTED YOU placard",
  );
  assert.equal(
    await page.locator('[data-reveal-part="role"] [data-role-token="cerenovus"]').count(),
    1,
    "the card shows the Cerenovus token",
  );
  assert.equal(
    await page.locator('[data-reveal-part="role"]').count(),
    2,
    "the card shows the Cerenovus token and the forbidden character",
  );
  assert.match(
    await page.locator("[data-reveal-recipient]").innerText(),
    /Player 3/,
    "the card names the mad player",
  );
  await page.screenshot({ path: join(screenshots, "cerenovus-card-390.png") });
  await page.locator('[data-act="hide-card"]').click();
  await page.locator("[data-player-card]").waitFor({ state: "detached" });

  // The Exorcist block is a different game: the Demon learns the Exorcist.
  const blocked = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const roles = ["exorcist", "chambermaid", "sailor", "courtier", "devilsadvocate", "po"];
    const game = model.createGame(7);
    game.scriptId = "bmr";
    game.script = {
      ...game.script,
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [...rules.BMR_ALL],
    };
    game.setup.count = 7;
    game.setup.roles = [...roles, "grandmother"];
    game.setup.bluffs = ["innkeeper", "gambler", "gossip"];
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    const dealt = engine.dealGame(game, {
      assignment: {
        "1": "chambermaid",
        "2": "courtier",
        "3": "sailor",
        "4": "exorcist",
        "5": "devilsadvocate",
        "6": "po",
        "7": "grandmother",
      },
    });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    if (!engine.startNight(game).ok) return { ok: false, error: "night 1 did not start" };
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    if (!engine.endNight(game).ok || !engine.endDay(game).ok) {
      return { ok: false, error: "day 1 did not end" };
    }
    if (!engine.startNight(game).ok) return { ok: false, error: "night 2 did not start" };
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "exorcist") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    if (engine.currentStep(game)?.roleId !== "exorcist") {
      return { ok: false, error: "the Exorcist does not wake" };
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(blocked.ok, true, JSON.stringify(blocked));
  await settled();
  await route("/table");

  await page.locator('[data-target][data-id="6"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  await page.waitForFunction(
    async () => {
      const { store } = await window.PG_MODULES();
      const current = store.state.night.queue.find((step) => !step.done && !step.skipped);
      return current?.system === "exorcist" && current.actorId === "6";
    },
    undefined,
    { timeout: 5000 },
  );
  await settled();
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').waitFor();
  await page.locator('[data-act="show-step-reveal"]').first().click();
  await page.locator("[data-player-card]").waitFor();
  assert.equal(
    await page.locator('[data-reveal-placard="selected-you"]').count(),
    1,
    "the blocked Demon opens the THIS CHARACTER SELECTED YOU placard",
  );
  assert.equal(
    await page.locator('[data-reveal-part="role"] [data-role-token="exorcist"]').count(),
    1,
    "the card shows the Exorcist token",
  );
  assert.equal(
    await page.locator('[data-reveal-part="player"]').count(),
    1,
    "the card points at one player",
  );
  assert.match(
    await page.locator("[data-reveal-recipient]").innerText(),
    /Player 6/,
    "the card goes to the Demon",
  );
  await page.screenshot({ path: join(screenshots, "exorcist-card-390.png") });
  await page.locator('[data-act="hide-card"]').click();
  await page.locator("[data-player-card]").waitFor({ state: "detached" });
}

// Three rule-driven reveals the pinned pages address to one player: the
// Godfather's in-play Outsider tokens (r2394), the Twin pair (r3101) and the
// Lunatic's pick (r3112). Each opens from the step that produced it and stops
// at the end of that step's own form.
async function godfatherCardThroughTable() {
  await page.setViewportSize({ width: 390, height: 844 });
  await godfatherCardCase(false);
  await godfatherCardCase(true);
}

async function godfatherCardCase(returned: boolean) {
  const seeded = await page.evaluate(async (returned) => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const roles = [
      "godfather",
      "chambermaid",
      "sailor",
      "gambler",
      "courtier",
      "moonchild",
      "tinker",
      returned ? "shabaloth" : "po",
    ];
    const game = model.createGame(8);
    game.scriptId = "bmr";
    game.script = {
      ...game.script,
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [...rules.BMR_ALL],
    };
    game.setup.count = 8;
    game.setup.roles = [...roles];
    game.setup.bluffs = ["innkeeper", "gossip", "fool"];
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    const dealt = engine.dealGame(game, {
      assignment: {
        "1": "godfather",
        "2": "chambermaid",
        "3": "sailor",
        "4": "gambler",
        "5": "courtier",
        "6": "moonchild",
        "7": "tinker",
        "8": returned ? "shabaloth" : "po",
      },
    });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    if (!engine.startNight(game).ok) return { ok: false, error: "night 1 did not start" };
    if (returned) {
      const advanceUntil = (role: string | null) => {
        let current = engine.currentStep(game);
        for (let n = 0; current && current.roleId !== role && n < 40; n += 1) {
          window.fixtureSkip(engine, game, current.key, "browser check");
          current = engine.currentStep(game);
        }
        return current;
      };
      // Finish all steps, including the initial information cards.
      const finish = () => {
        for (let n = 0; engine.currentStep(game) && n < 40; n += 1) {
          window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
        }
        return engine.endNight(game).ok;
      };
      if (!finish() || !engine.endDay(game).ok)
        return { ok: false, error: "night 2 did not start" };
      const first = advanceUntil("shabaloth");
      if (
        !first ||
        !engine.completeStep(game, first.key, { targetIds: ["1", "2"] }).ok ||
        !engine.recordBmrOutcome(game, first.key, { deathIds: ["1"] }).ok ||
        !finish()
      ) {
        return { ok: false, error: "the first Shabaloth attack failed" };
      }
      if (
        !engine.kill(game, "6", "execution", { phase: "day", number: game.day.number }) ||
        !engine.endDay(game).ok
      ) {
        return { ok: false, error: "the Outsider death was not recorded" };
      }
      const second = advanceUntil("shabaloth");
      if (
        !second ||
        !engine.completeStep(game, second.key, { targetIds: ["2", "3"] }).ok ||
        !engine.recordBmrOutcome(game, second.key, { resurrectId: "1" }).ok
      ) {
        return { ok: false, error: "regurgitation failed" };
      }
    }
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "godfather") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    if (engine.currentStep(game)?.roleId !== "godfather") {
      return { ok: false, error: "the Godfather does not wake" };
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  }, returned);
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");

  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  await page.waitForFunction(
    async () => {
      const { store } = await window.PG_MODULES();
      const current = store.state.night.queue.find((step) => !step.done && !step.skipped);
      return current?.system === "godfather";
    },
    undefined,
    { timeout: 5000 },
  );
  await settled();
  const outsiders = await page.evaluate(async () => {
    const { store, model } = await window.PG_MODULES();
    const { state } = store;
    return state.order
      .filter((id) => model.realTeamOf(state.players[id]) === "good")
      .filter((id) => {
        const role = state.players[id].roleId;
        return role === "moonchild" || role === "tinker";
      })
      .map((id) => state.players[id].roleId)
      .sort();
  });

  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').waitFor();
  await page.locator('[data-act="show-step-reveal"]').first().click();
  await page.locator("[data-player-card]").waitFor();
  const tokens = await page
    .locator('[data-reveal-part="role"] [data-role-token]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-role-token")).sort());
  assert.deepEqual(tokens, outsiders, "the card shows exactly the in-play Outsider tokens");
  assert.equal(
    await page.locator('[data-reveal-part="placard"]').count(),
    0,
    "the Godfather card carries tokens only",
  );
  assert.match(await page.locator("[data-reveal-recipient]").innerText(), /Player 1/);
  await page.screenshot({
    path: join(
      screenshots,
      returned ? "godfather-returned-card-390.png" : "godfather-card-390.png",
    ),
  });
  await page.locator('[data-act="hide-card"]').click();
  await page.locator("[data-player-card]").waitFor({ state: "detached" });
  if (returned) {
    assert.ok(tokens.includes("moonchild"), "the dead Outsider remains in play");
  }
}

async function evilTwinCardsThroughTable() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const roles = [
      "clockmaker",
      "dreamer",
      "artist",
      "snakecharmer",
      "klutz",
      "sweetheart",
      "eviltwin",
      "fanggu",
    ];
    const game = model.createGame(8);
    game.scriptId = "snv";
    game.script = {
      ...game.script,
      id: "snv",
      name: "Sects & Violets",
      edition: "snv",
      roles: [...rules.SNV_ALL],
    };
    game.setup.count = 8;
    game.setup.roles = [...roles];
    game.setup.bluffs = ["juggler", "savant", "mutant"];
    game.setup.evilTwinGoodId = "clockmaker";
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    const dealt = engine.dealGame(game, {
      assignment: {
        "1": "clockmaker",
        "2": "dreamer",
        "3": "artist",
        "4": "snakecharmer",
        "5": "klutz",
        "6": "sweetheart",
        "7": "eviltwin",
        "8": "fanggu",
      },
    });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    if (!engine.startNight(game).ok) return { ok: false, error: "night 1 did not start" };
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "eviltwin") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    if (engine.currentStep(game)?.roleId !== "eviltwin") {
      return { ok: false, error: "the Evil Twin does not wake" };
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true, pair: [game.setup.evilTwinGoodPlayerId, game.setup.evilTwinPlayerId] };
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");

  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  await page.waitForFunction(
    async () => {
      const { store } = await window.PG_MODULES();
      const current = store.state.night.queue.find((step) => !step.done && !step.skipped);
      return current?.system === "eviltwin";
    },
    undefined,
    { timeout: 5000 },
  );
  await settled();
  assert.equal(
    await page.evaluate(async () => {
      const { store } = await window.PG_MODULES();
      return store.state.night.queue.filter((step) => step.system === "eviltwin").length;
    }),
    2,
    "each twin has a card",
  );

  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').waitFor();
  await page.locator('[data-act="show-step-reveal"]').first().click();
  await page.locator("[data-player-card]").waitFor();
  assert.equal(
    await page.locator('[data-reveal-part="player"]').count(),
    1,
    "a twin card points at the other twin",
  );
  assert.equal(
    await page.locator('[data-reveal-part="role"] [data-role-token]').count(),
    1,
    "a twin card shows the other twin's character",
  );
  await page.screenshot({ path: join(screenshots, "evil-twin-card-390.png") });
  await page.locator('[data-act="hide-card"]').click();
  await page.locator("[data-player-card]").waitFor({ state: "detached" });
}

async function lunaticCardThroughTable() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    // Nine seats: five Townsfolk, two Outsiders, the Devil's Advocate and the
    // Zombuul. The Lunatic is shown the Zombuul, so both steps take one target
    // through the ordinary seat control (Lunatic r3112).
    const roles = [
      "lunatic",
      "chambermaid",
      "sailor",
      "courtier",
      "exorcist",
      "gambler",
      "moonchild",
      "devilsadvocate",
      "zombuul",
    ];
    const game = model.createGame(9);
    game.scriptId = "bmr";
    game.script = {
      ...game.script,
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [...rules.BMR_ALL],
    };
    game.setup.count = 9;
    game.setup.roles = [...roles];
    game.setup.bluffs = ["innkeeper", "gossip", "fool"];
    game.setup.lunaticShownId = "zombuul";
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    const dealt = engine.dealGame(game, {
      assignment: {
        "1": "lunatic",
        "2": "chambermaid",
        "3": "sailor",
        "4": "courtier",
        "5": "exorcist",
        "6": "gambler",
        "7": "moonchild",
        "8": "devilsadvocate",
        "9": "zombuul",
      },
    });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    if (!engine.startNight(game).ok) return { ok: false, error: "night 1 did not start" };
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    if (!engine.endNight(game).ok || !engine.endDay(game).ok) {
      return { ok: false, error: "day 1 did not end" };
    }
    if (!engine.startNight(game).ok) return { ok: false, error: "night 2 did not start" };
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "lunatic") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    if (engine.currentStep(game)?.roleId !== "lunatic") {
      return { ok: false, error: "the Lunatic does not wake" };
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");

  // The Lunatic picks seat 3 through the same command the dock sends; the
  // confirmation form is exercised by the other reveal cases.
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const current = store.state.night.queue.find((step) => !step.done && !step.skipped)!;
    const result = store.dispatch({
      id: "browser-lunatic-pick",
      type: "completeNightStep",
      payload: { key: current.key, targetIds: ["3"] },
    });
    if (result.status !== "allowed") throw new Error(JSON.stringify(result));
  });
  await settled();
  // The Exorcist acts before the Demon's wake. Choosing a seat that is not the
  // Demon leaves the wake, and its Lunatic card, intact.
  await page.waitForFunction(
    async () => {
      const { store } = await window.PG_MODULES();
      const current = store.state.night.queue.find((step) => !step.done && !step.skipped);
      return current?.roleId === "exorcist";
    },
    undefined,
    { timeout: 5000 },
  );
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const current = store.state.night.queue.find((step) => !step.done && !step.skipped)!;
    const result = store.dispatch({
      id: "browser-exorcist-miss",
      type: "completeNightStep",
      payload: { key: current.key, targetIds: ["2"] },
    });
    if (result.status !== "allowed") throw new Error(JSON.stringify(result));
  });
  await settled();
  await page.waitForFunction(
    async () => {
      const { store } = await window.PG_MODULES();
      const current = store.state.night.queue.find((step) => !step.done && !step.skipped);
      return current?.system === "lunatic" && Boolean(current.revealParts?.length);
    },
    undefined,
    { timeout: 5000 },
  );
  await settled();
  const position = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const queue = store.state.night.queue;
    const card = queue.find((step) => step.system === "lunatic");
    const demon = queue.find((step) => step.roleId === "zombuul");
    return {
      cardAfterDemonStep: Boolean(card && demon && queue.indexOf(card) < queue.indexOf(demon)),
      demonCarriesParts: Boolean(demon && demon.revealParts?.length),
    };
  });
  assert.equal(position.cardAfterDemonStep, true, "the card sits before the Demon's wake");
  assert.equal(position.demonCarriesParts, false, "the Demon's role step carries no payload");

  // The card is its own step; the dock opens its sheet and the sheet carries
  // the handoff button.
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').waitFor();
  await page.locator('[data-act="show-step-reveal"]').first().click();
  await page.locator("[data-player-card]").waitFor();
  assert.equal(
    await page.locator('[data-reveal-part="role"] [data-role-token="lunatic"]').count(),
    1,
    "the card shows the Lunatic token to the real Demon",
  );
  assert.equal(
    await page.locator('[data-reveal-part="player"]').count(),
    2,
    "the card points at the Lunatic and at the pick",
  );
  assert.match(await page.locator("[data-reveal-recipient]").innerText(), /Player 9/);
  await page.screenshot({ path: join(screenshots, "lunatic-card-390.png") });
  await page.locator('[data-act="hide-card"]').click();
  await page.locator("[data-player-card]").waitFor({ state: "detached" });
}

// A confirmation opened for one player must not execute that player when the
// day already recorded another execution behind the sheet.
async function executionConfirmRejectsStaleSelection() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(7);
  await route("/table");
  await finishNight();
  await page.locator('[data-act="dawn-dismiss"]').click();
  await page.locator('[data-seat-open="2"]').click();
  const playerSheet = page.locator("[data-player-sheet]");
  await playerSheet.waitFor();
  await playerSheet.locator('[data-act="table-rule"]').click();
  const rulePane = page.locator("[data-table-rule-sheet]");
  await rulePane.waitFor();
  await page.keyboard.press("Escape");
  await rulePane.waitFor({ state: "hidden" });
  await playerSheet.waitFor();
  assert.equal(await playerSheet.isVisible(), true, "closing the rule returns to the player");
  await playerSheet.locator('[data-act="player-execute"]').click();
  const execute = page.locator('[data-table-dock] [data-act="execute"]');
  assert.equal(await execute.isEnabled(), true, "the selected player arms execution");
  await execute.click();
  await page.waitForSelector('[data-act="execute-confirm"]');
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const result = store.dispatch({
      id: "browser-stale-" + crypto.randomUUID(),
      type: "executeByDecision",
      payload: { playerId: "3" },
    });
    if (result.status !== "allowed") throw new Error(JSON.stringify(result));
  });
  await page.locator('[data-act="execute-confirm"]').click();
  await settled();
  const outcome = await page.evaluate(async () => {
    const { state } = (await window.PG_MODULES()).store;
    return {
      executed: state.day.execution?.playerId ?? null,
      selectedAlive: state.players["2"].alive,
    };
  });
  assert.deepEqual(
    outcome,
    { executed: "3", selectedAlive: true },
    "the stale selection is rejected and the recorded execution stays",
  );
}
async function seed(count: number, phase = "night") {
  const result = await page.evaluate(
    async ({ count, phase }) => {
      const model = (await window.PG_MODULES()).model;
      const engine = (await window.PG_MODULES()).engine;
      const store = (await window.PG_MODULES()).store;
      const seedBags: Record<
        number,
        { bluffs: string[]; drunkShownId: string | null; roles: string[] }
      > = {
        7: {
          roles: ["chef", "empath", "fortuneteller", "undertaker", "virgin", "poisoner", "imp"],
          bluffs: ["washerwoman", "librarian", "monk"],
          drunkShownId: null,
        },
        8: {
          roles: [
            "chef",
            "empath",
            "fortuneteller",
            "undertaker",
            "virgin",
            "butler",
            "poisoner",
            "imp",
          ],
          bluffs: ["washerwoman", "librarian", "monk"],
          drunkShownId: null,
        },
        12: {
          roles: [
            "chef",
            "empath",
            "fortuneteller",
            "undertaker",
            "monk",
            "slayer",
            "mayor",
            "drunk",
            "saint",
            "poisoner",
            "scarletwoman",
            "imp",
          ],
          bluffs: ["soldier", "virgin", "ravenkeeper"],
          drunkShownId: "washerwoman",
        },
        // The fifteen-player pool from the console's demo deal: nine
        // Townsfolk, two Outsiders, three Minions and the Imp.
        15: {
          roles: [
            "washerwoman",
            "librarian",
            "investigator",
            "chef",
            "empath",
            "fortuneteller",
            "undertaker",
            "monk",
            "ravenkeeper",
            "butler",
            "saint",
            "poisoner",
            "spy",
            "scarletwoman",
            "imp",
          ],
          bluffs: ["virgin", "slayer", "soldier"],
          drunkShownId: null,
        },
      };
      const game = model.createGame(count);
      Object.assign(game.setup, structuredClone(seedBags[count]));
      const assignment = Object.fromEntries(
        game.order.map((id, index) => [id, game.setup.roles[index]]),
      );
      const result = engine.dealGame(game, { assignment });
      if (!result.ok) return result;
      game.order.forEach((id) => {
        game.players[id].name = id === "1" ? "Alice" : "Player " + id;
        game.players[id].claimed = phase !== "deal";
      });
      engine.autoSecrets(game);
      if (count === 12)
        game.setup.info.washerwoman = { forDrunk: true, roleId: "chef", pair: ["1", "2"] };
      if (phase !== "deal") {
        game.phase = "seat";
        const start = engine.startNight(game);
        if (!start.ok) return start;
      }
      const errors = model.validateState(game);
      if (errors.length) return { ok: false, errors };
      store.replaceState(game);
      dispatchEvent(new PopStateEvent("popstate"));
      return { ok: true };
    },
    { count, phase },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  await settled();
}

// The random tab lists the rolled bag by type and swaps one role for another
// legal role of the same type; picked cards in the role grid wear their team.
async function randomTabSwap() {
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/table");
  const configured = await page.evaluate(async () => {
    const { store, rules } = await window.PG_MODULES();
    return store.dispatch({
      type: "bagUpdate",
      payload: {
        patch: {
          script: {
            id: "bmr",
            name: "Bad Moon Rising",
            edition: "bmr",
            source: "official",
            roles: rules.BMR_ALL.slice(),
          },
          count: 8,
          resetRoster: true,
          phase: "setup",
          roles: [
            "grandmother",
            "sailor",
            "courtier",
            "gossip",
            "minstrel",
            "goon",
            "devilsadvocate",
            "po",
          ],
          bluffs: ["professor", "fool", "pacifist"],
          drunkShownId: null,
          lunaticShownId: null,
          evilTwinGoodId: null,
        },
      },
    });
  });
  assert.equal(configured.status, "allowed", JSON.stringify(configured));
  await route("/bag");
  await page.locator('[data-tab="random"]').click();
  assert.equal(await page.locator("[data-rolled]").count(), 8, "every rolled role is listed");
  assert.deepEqual(
    await page
      .locator("[data-rolled-team]")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-rolled-team"))),
    ["townsfolk", "outsider", "minion", "demon"],
    "the rolled roles are grouped by type",
  );

  await page.locator('[data-rolled="devilsadvocate"]').click();
  const minions = await page
    .locator("[data-swap-to]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-swap-to")));
  assert.deepEqual(
    minions.sort(),
    ["assassin", "mastermind"],
    "the Godfather is not offered: it would need another Outsider",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "random-swap-390.png") });

  await page.locator('[data-rolled="sailor"]').click();
  assert.equal(
    await page.locator('[data-swap-from="devilsadvocate"]').count(),
    0,
    "one swap list is open at a time",
  );
  await page.locator('[data-swap-to="professor"]').click();
  const after = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const { setup } = store.state;
    return { roles: setup.roles.slice(), bluffs: setup.bluffs.slice() };
  });
  assert.ok(after.roles.includes("professor") && !after.roles.includes("sailor"));
  assert.equal(after.bluffs.length, 3, "the bluffs are refilled");
  assert.ok(!after.bluffs.includes("professor"), "an in-play role is no bluff");
  assert.ok(after.bluffs.includes("fool") && after.bluffs.includes("pacifist"));
  assert.equal(await page.locator("[data-swap-from]").count(), 0, "the swap list closes");
  assert.equal(await page.locator('[data-rolled="professor"]').count(), 1);
  await page.locator('[data-tab="manual"]').click();
  await page.locator('[data-act="undo"]').click();
  await page.waitForFunction(
    async () => (await window.PG_MODULES()).store.state.setup.roles.includes("sailor"),
    undefined,
    { timeout: 3000 },
  );

  assert.equal(await page.locator(".bag-role.is-on").count(), 8);
  assert.equal(
    await page.locator(".bag-role.is-on .bag-role-check").count(),
    8,
    "every picked card carries the team check",
  );
  assert.equal(await page.locator(".bag-role.is-off .bag-role-check").count(), 0);

  for (const [lang, title, team] of [
    ["en", "Rolled roles", "Townsfolk"],
    ["az", "Düşən rollar", "Şəhər sakinləri"],
    ["ru", "Выпавшие роли", "Горожане"],
  ] as const) {
    await page.evaluate((code) => localStorage.setItem("pg.lang", code), lang);
    await page.reload();
    await page.waitForSelector(".setup");
    await page.locator('[data-tab="random"]').click();
    assert.equal((await page.locator(".bag-random h3").innerText()).trim(), title);
    assert.equal(
      (await page.locator('[data-rolled-team="townsfolk"] h4').innerText()).trim(),
      team,
      `the team name is localized in ${lang}`,
    );
    await page.locator('[data-rolled="goon"]').click();
    assert.ok((await page.locator("[data-swap-to]").count()) > 0, `swaps render in ${lang}`);
    await overflow();
  }
}

// The circle is fixed during play (SYS-LIFECYCLE-02): the seat screen must not
// offer a reorder once the first night starts.
async function seatOrderIsFixedAfterStart() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(7);
  await route("/seat");
  await page.waitForSelector("[data-seat-locked]");
  assert.equal(
    await page.locator("[data-seat-locked]").count(),
    1,
    "night renders the locked seat screen",
  );
  assert.equal(
    await page.locator('[data-act="use"]').count(),
    0,
    "the locked screen offers no commit control",
  );
  const result = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const before = store.state.order.slice();
    const outcome = store.dispatch({
      type: "setOrder",
      payload: { order: before.slice().reverse() },
    });
    return { status: outcome.status, before, after: store.state.order.slice() };
  });
  assert.equal(result.status, "rejected", "the engine refuses a mid-game reorder");
  assert.deepEqual(result.after, result.before, "the circle is unchanged");
  await seed(7, "deal");
  await route("/seat");
  await page.waitForSelector(".seat-ring");
  assert.equal(await page.locator("[data-seat-locked]").count(), 0, "setup renders the ring");
  assert.equal(
    await page.locator('[data-act="use"]').count(),
    1,
    "setup offers the commit control",
  );
  // An in-flight interaction is announced again in the new UI language.
  await page.setViewportSize({ width: 1180, height: 844 });
  const seats = page.locator(".seat-item");
  const status = page.locator(".seat-status");
  const previousLang = await page.locator("html").getAttribute("lang");
  try {
    await chooseLanguage("ru");
    await seats.first().click();
    assert.match(await status.innerText(), /Выбрано место 1/);
    assert.match((await seats.first().getAttribute("aria-label")) ?? "", /Место 1/);
    await chooseLanguage("az");
    assert.match(await status.innerText(), /Yer 1 seçildi/);
    await seats.nth(1).click();
    assert.match(await status.innerText(), /Yer 1 ilə yer 2|Yer 2 indi/);
    await page.locator('[data-act="undo"]').click();
    assert.match(await status.innerText(), /geri alındı/);
  } finally {
    if (previousLang && (await page.locator("html").getAttribute("lang")) !== previousLang) {
      await chooseLanguage(previousLang);
    }
    await page.setViewportSize({ width: 390, height: 844 });
  }
}

// The night-one Minion introduction marks every Minion seat, and only then.
async function minionIntroHighlight() {
  await page.setViewportSize({ width: 390, height: 844 });

  const assertMarkedMinions = async (label: string, count: number) => {
    const { marked, minions } = await page.evaluate(async () => {
      const { rules, store } = await window.PG_MODULES();
      const state = store.state;
      return {
        marked: Array.from(document.querySelectorAll("[data-seat-minion-intro]"), (node) => ({
          id: node.getAttribute("data-seat-open"),
          mark: node.getAttribute("data-seat-minion-intro"),
        })),
        minions: state.order.filter((id) => {
          const roleId = state.players[id].roleId;
          return Boolean(roleId && rules.roleTeam(roleId) === "minion");
        }),
      };
    });
    assert.equal(minions.length, count, `the ${label} bag has ${count} Minions`);
    assert.deepEqual(
      marked.map((seat) => seat.mark),
      minions.map(() => "true"),
      `every marked seat carries data-seat-minion-intro="true": ${label}`,
    );
    assert.deepEqual(
      marked.map((seat) => seat.id).sort(),
      [...minions].sort(),
      `the marked seats are exactly the Minions: ${label}`,
    );
  };

  await seed(7);
  await route("/table");
  await assertMarkedMinions("one-Minion", 1);
  assert.match(
    (await page.locator('[data-seat-minion-intro="true"]').first().getAttribute("aria-label")) ??
      "",
    /приспешники|minions|qulluqçular/i,
    "the highlighted seat names the Minion introduction",
  );
  await completeStep();
  await settled();
  assert.equal(
    await page.locator("[data-seat-minion-intro]").count(),
    0,
    "the next step clears the Minion highlight",
  );

  await seed(12);
  await route("/table");
  await assertMarkedMinions("two-Minion", 2);

  await page.setViewportSize({ width: 1440, height: 900 });
}

// Night 2 of a 5-player Mayor game, with the Poisoner's step waiting. Night 1
// is completed with the Chef poisoned so the Mayor starts healthy.
async function seedMayorNight2() {
  const result = await page.evaluate(async () => {
    const model = (await window.PG_MODULES()).model;
    const engine = (await window.PG_MODULES()).engine;
    const store = (await window.PG_MODULES()).store;
    const assignment = { 1: "mayor", 2: "chef", 3: "empath", 4: "poisoner", 5: "imp" };
    const game = model.createGame(5);
    Object.entries(assignment).forEach(([id]) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 5;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) return start;
    engine.completeStep(game, game.night.queue.find((step) => step.roleId === "poisoner")!.key, {
      targetIds: ["2"],
    });
    while (engine.currentStep(game))
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    engine.endNight(game);
    engine.endDay(game);
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  await settled();
}
// Night 2 of a 5-player game with the Imp's mandatory attack waiting.
async function seedImpAttackNight2() {
  const result = await page.evaluate(async () => {
    const { model, engine, store } = await window.PG_MODULES();
    const assignment = { 1: "soldier", 2: "chef", 3: "empath", 4: "poisoner", 5: "imp" };
    const game = model.createGame(5);
    Object.entries(assignment).forEach(([id]) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 5;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) return start;
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const night = engine.endNight(game);
    if (!night.ok) return night;
    const day = engine.endDay(game);
    if (!day.ok) return day;
    const second = engine.startNight(game);
    if (!second.ok) return second;
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "imp") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(
    await page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      return engine.currentStep(store.state)?.roleId ?? null;
    }),
    "imp",
    "the Imp's attack waits",
  );
  await settled();
}

// Night 2 of an 8-player Bad Moon Rising game with the Po's step waiting.
async function seedPoNight2(charged = false) {
  const result = await page.evaluate(async (charged) => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment = {
      1: "chambermaid",
      2: "courtier",
      3: "sailor",
      4: "gossip",
      5: "devilsadvocate",
      6: "po",
      7: "tinker",
      8: "exorcist",
    };
    const game = model.createGame(8);
    game.script = {
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [...rules.BMR_ALL],
    };
    game.scriptId = "bmr";
    Object.entries(assignment).forEach(([id]) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 8;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = ["fool", "moonchild", "grandmother"];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) return start;
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const night = engine.endNight(game);
    if (!night.ok) return night;
    if (charged) game.players["6"].used.poNoOne = true;
    const day = engine.endDay(game);
    if (!day.ok) return day;
    const second = engine.startNight(game);
    if (!second.ok) return second;
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "po") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  }, charged);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(
    await page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      return engine.currentStep(store.state)?.roleId ?? null;
    }),
    "po",
    "the Po's step waits",
  );
  await settled();
}

// Night 2 of a 5-player game where the healthy Soldier is the Imp's target:
// the attack is blocked and the preview must show a prevented death.
async function seedSoldierNight() {
  const result = await page.evaluate(async () => {
    const model = (await window.PG_MODULES()).model;
    const engine = (await window.PG_MODULES()).engine;
    const store = (await window.PG_MODULES()).store;
    const assignment = { 1: "soldier", 2: "chef", 3: "empath", 4: "poisoner", 5: "imp" };
    const game = model.createGame(5);
    Object.entries(assignment).forEach(([id]) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 5;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) return start;
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    engine.endNight(game);
    engine.endDay(game);
    while (engine.currentStep(game)!.roleId !== "imp") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  await settled();
}

// Night 2 of a 7-player Mayor game. P2 is already dead, the Monk
// protects P3 tonight, and P5 is a healthy Soldier. All three are valid Mayor
// replacements, but a dead or protected replacement must not die.
async function seedMayorRedirectTargets(demon: "imp" | "vigormortis" = "imp") {
  const result = await page.evaluate(async (demon) => {
    const model = (await window.PG_MODULES()).model;
    const engine = (await window.PG_MODULES()).engine;
    const store = (await window.PG_MODULES()).store;
    const assignment = {
      1: "mayor",
      2: "chef",
      3: "empath",
      4: "monk",
      5: "soldier",
      6: "poisoner",
      7: demon,
    };
    const game = model.createGame(7);
    Object.entries(assignment).forEach(([id]) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 7;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = ["washerwoman", "librarian", "investigator"];
    if (demon === "vigormortis") {
      game.script = {
        id: "custom-mayor-vigormortis",
        name: "Mayor and Vigormortis",
        source: "file",
        edition: "custom",
        roles: [...game.setup.roles, ...game.setup.bluffs],
      };
      game.scriptId = game.script.id;
    }
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    let start = engine.startNight(game);
    if (!start.ok) return start;
    engine.completeStep(game, game.night.queue.find((step) => step.roleId === "poisoner")!.key, {
      targetIds: ["5"],
    });
    while (engine.currentStep(game)) {
      const step = engine.currentStep(game)!;
      if (step.roleId === "imp") engine.completeStep(game, step.key, { targetIds: ["2"] });
      else window.fixtureSkip(engine, game, step.key, "browser check");
    }
    engine.endNight(game);
    // P2 died away from a night wake: the Imp does not wake on night 1, so the
    // host records the death before night 2 begins.
    engine.kill(game, "2", "test");
    engine.endDay(game);
    start = engine.startNight(game);
    if (!start.ok) return start;
    engine.completeStep(game, game.night.queue.find((step) => step.roleId === "poisoner")!.key, {
      targetIds: ["2"],
    });
    engine.completeStep(game, game.night.queue.find((step) => step.roleId === "monk")!.key, {
      targetIds: ["3"],
    });
    const current = engine.currentStep(game);
    if (!current || current.roleId !== demon)
      return { ok: false, errors: [{ code: "step", message: String(current && current.roleId) }] };
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  }, demon);
  assert.equal(result.ok, true, JSON.stringify(result));
  await settled();
}

// Night 1 of a 7-player Fortune Teller game, stopped on the Fortune Teller step
// with a known red herring so the self-target read is deterministic.
async function seedFortuneTellerNight() {
  const result = await page.evaluate(async () => {
    const model = (await window.PG_MODULES()).model;
    const engine = (await window.PG_MODULES()).engine;
    const store = (await window.PG_MODULES()).store;
    const assignment = {
      1: "fortuneteller",
      2: "chef",
      3: "empath",
      4: "monk",
      5: "soldier",
      6: "poisoner",
      7: "imp",
    };
    const game = model.createGame(7);
    Object.entries(assignment).forEach(([id]) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 7;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = ["washerwoman", "librarian", "investigator"];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.setup.herringId = "3";
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) return start;
    while (engine.currentStep(game)!.roleId !== "fortuneteller") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const current = engine.currentStep(game);
    if (!current || current.roleId !== "fortuneteller")
      return { ok: false, errors: [{ code: "step", message: String(current && current.roleId) }] };
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  await settled();
}

// Night 1 of an 8-player Bad Moon Rising game, stopped on the Lunatic step.
// The Lunatic is shown the Po, the same Demon as the real Demon.
async function seedLunaticNight(independentBluffs = true) {
  const result = await page.evaluate(async (independentBluffs) => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment = {
      1: "lunatic",
      2: "exorcist",
      3: "courtier",
      4: "gambler",
      5: "gossip",
      6: "grandmother",
      7: "assassin",
      8: "po",
    };
    const game = model.createGame(8);
    game.scriptId = "bmr";
    game.script = {
      ...game.script,
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [...rules.BMR_ALL],
    };
    Object.entries(assignment).forEach(([id]) => {
      game.players[id].name = "Player " + id;
    });
    game.setup.count = 8;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [...rules.BMR_ALL]
      .filter(
        (id) =>
          !game.setup.roles.includes(id) &&
          ["townsfolk", "outsider"].includes(rules.roleTeam(id) ?? ""),
      )
      .slice(0, 3);
    game.setup.lunaticShownId = "po";
    if (independentBluffs) game.setup.lunaticBluffs = ["exorcist", "courtier", "gambler"];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) return start;
    while (engine.currentStep(game)!.roleId !== "lunatic") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const current = engine.currentStep(game);
    if (!current || current.roleId !== "lunatic")
      return { ok: false, errors: [{ code: "step", message: String(current && current.roleId) }] };
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  }, independentBluffs);
  assert.equal(result.ok, true, JSON.stringify(result));
  await settled();
}

// with seat 1 already dead, so the picker must not offer that seat.
async function seedSnakeCharmerNight() {
  const result = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment = {
      1: "clockmaker",
      2: "dreamer",
      3: "snakecharmer",
      4: "artist",
      5: "mutant",
      6: "witch",
      7: "fanggu",
    };
    const game = model.createGame(7);
    game.scriptId = "snv";
    // The script catalog is not exposed to the harness; the edition flag is
    // what routes the night into the Sects & Violets queue.
    game.script = {
      ...game.script,
      id: "snv",
      name: "Sects and Violets",
      edition: "snv",
      roles: [...rules.SNV_ALL],
    };
    Object.entries(assignment).forEach(([id]) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 7;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [...rules.SNV_ALL]
      .filter((id) => !game.setup.roles.includes(id))
      .slice(0, 3);
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.players["1"].alive = false;
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) return start;
    while (engine.currentStep(game)!.roleId !== "snakecharmer") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const current = engine.currentStep(game);
    if (!current || current.roleId !== "snakecharmer")
      return { ok: false, errors: [{ code: "step", message: String(current && current.roleId) }] };
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  await settled();
}

// The Evil Twin holder is dead but keeps the ability through the living
// Vigormortis, and the Storyteller has not chosen the other Twin yet. The night
// gate must offer the choice in the dock, not only in the manual-correction
// menu (Evil Twin r3101, Vigormortis r3015).
async function seedRetainedTwinNight() {
  const result = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment = {
      1: "clockmaker",
      2: "dreamer",
      3: "snakecharmer",
      4: "mathematician",
      5: "artist",
      6: "eviltwin",
      7: "vigormortis",
      8: "oracle",
    };
    const game = model.createGame(8);
    game.scriptId = "snv";
    game.script = {
      ...game.script,
      id: "snv",
      name: "Sects and Violets",
      edition: "snv",
      roles: [...rules.SNV_ALL],
    };
    Object.entries(assignment).forEach(([id]) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 8;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [...rules.SNV_ALL]
      .filter((id) => !game.setup.roles.includes(id))
      .slice(0, 3);
    game.setup.evilTwinGoodId = "artist";
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) return start;
    // The Vigormortis killed the Evil Twin. The death record is the shape the
    // engine writes, so the retention predicate accepts it.
    game.players["6"].alive = false;
    game.deaths.push({
      id: "browser-evil-twin-death",
      playerId: "6",
      roleId: "eviltwin",
      cause: "demon",
      phase: "night",
      number: 1,
      at: new Date().toISOString(),
      impaired: false,
      livingBefore: 8,
      demon: true,
      ability: "vigormortis",
    });
    // The other Twin is the Storyteller's pending choice, and every step is
    // resolved so the partner gate is the only reason the night cannot end.
    game.players["5"].alive = false;
    game.setup.evilTwinPlayerId = null;
    game.setup.evilTwinGoodPlayerId = null;
    for (const step of game.night.queue) {
      step.done = true;
      step.skipped = true;
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  await settled();
}

async function finishNight() {
  for (let i = 0; i < 30; i++) {
    if (await page.locator('[data-act="end-night"]').count()) {
      await page.locator('[data-act="end-night"]').click();
      return;
    }
    const targets = page.locator("[data-target]:not(:disabled)");
    if (await targets.count()) {
      const mode = await page.evaluate(async () => {
        const { state } = (await window.PG_MODULES()).store;
        const { currentStep } = (await window.PG_MODULES()).engine;
        return currentStep(state)!.targetMode;
      });
      await targets.nth(0).click();
      if (mode === "two") await page.locator("[data-target]:not(:disabled)").nth(1).click();
    }
    const complete = page.locator('[data-act="complete"]');
    assert.equal(await complete.isEnabled(), true, "night step should be completable");
    await complete.click();
    const roleChoice = page.locator('[data-bmr-decision="role"] select:visible');
    if (await roleChoice.count()) {
      const value = await roleChoice
        .locator("option")
        .evaluateAll((options) =>
          options.map((option) => (option as HTMLOptionElement).value).find(Boolean),
        );
      if (value) await roleChoice.selectOption(value);
    }
    const given = page.locator("select[data-given]:visible");
    if (await given.count()) {
      const value = await given
        .locator("option")
        .evaluateAll((options) =>
          options.map((option) => (option as HTMLOptionElement).value).find(Boolean),
        );
      if (value) await given.selectOption(value);
    }
    const confirm = page.locator('[data-act="step-confirm"]');
    assert.equal(await confirm.isEnabled(), true, "the step sheet should be confirmable");
    await confirm.click();
  }
  throw new Error("Night did not end");
}

/** Opens the step sheet from the dock and confirms the prepared step. */
async function completeStep() {
  const complete = page.locator('[data-act="complete"]');
  await complete.click();
  const confirm = page.locator('[data-act="step-confirm"]');
  if (await confirm.count()) await confirm.click();
}

async function notesInputStaysCompact() {
  if (!(await page.locator("[data-notes]").count())) {
    await route("/table");
    await seed(7, "night");
    await openTableMenu();
  }
  const intermediate = "n2000:" + "x".repeat(1994);
  const final = "n4000:" + "x".repeat(3994);
  await page.locator("[data-notes]").fill(intermediate);
  await page.waitForFunction(
    async (expected) => (await window.PG_MODULES()).store.state.notes === expected,
    intermediate,
  );
  await page.locator("[data-notes]").fill(final);
  await page.waitForFunction(
    async (expected) => (await window.PG_MODULES()).store.state.notes === expected,
    final,
  );
  const measured = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const applied = Object.values(store.state.applied);
    return {
      bytes: (localStorage.getItem("pg.game.v4") ?? "").length,
      compact: applied.every((entry) => typeof entry.identity === "string"),
      intermediate: JSON.stringify(store.state.applied).includes("n2000:"),
    };
  });
  assert.ok(measured.bytes < 2_000_000, "4000 notes stay compact: " + measured.bytes);
  assert.equal(measured.compact, true, "applied entries use compact identities");
  assert.equal(measured.intermediate, false, "applied entries keep no intermediate text");
  await page.locator("[data-notes]").fill("Browser verification");
  await page.waitForFunction(() => {
    const raw = localStorage.getItem("pg.game.v4");
    return raw ? JSON.parse(raw).notes === "Browser verification" : false;
  });
  const persisted = await page.evaluate(() => {
    const raw = localStorage.getItem("pg.game.v4");
    return raw ? JSON.parse(raw).notes : null;
  });
  assert.equal(persisted, "Browser verification", "the 4000 character edit is saved");
}

// Issue #467: on a phone the scenario picker and the composition summary must
// follow the player-count header, before the preset and manual pickers.
async function mobileBagOrder() {
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/bag");
  const tops = await page.evaluate(() => {
    const top = (selector: string) =>
      Math.round(document.querySelector(selector)?.getBoundingClientRect().top ?? -1);
    return {
      count: top("#bag-composition"),
      script: top('[aria-labelledby="bag-script"]'),
      composition: top('[aria-labelledby="bag-composition-left"]'),
      tabs: top(".bag-tabs"),
    };
  });
  assert.ok(
    tops.script > tops.count,
    `the scenario card follows the count: ${JSON.stringify(tops)}`,
  );
  assert.ok(
    tops.composition > tops.script,
    `the composition card follows the scenario card: ${JSON.stringify(tops)}`,
  );
  assert.ok(
    tops.tabs > tops.composition,
    `the pickers follow the composition: ${JSON.stringify(tops)}`,
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "mobile-bag-order-390.png") });
}

// The certification removed the beta label: all three official scenarios are
// production-ready, so neither the bag editor nor the picker may show Beta.
async function officialScriptsAreNotBeta() {
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/bag");
  for (const id of ["tb", "bmr", "snv"]) {
    assert.doesNotMatch(
      (await page.locator(`[data-scenario="${id}"]`).innerText()) ?? "",
      /beta|бета/i,
      `${id} has no beta badge in the bag editor`,
    );
  }
  await page.locator('[data-act="script"]').click();
  await page.waitForSelector(".script-modal");
  for (const id of ["tb", "bmr", "snv"]) {
    const label = page.locator(`input[name="script-pick"][value="${id}"]`).locator("..");
    assert.doesNotMatch(
      await label.innerText(),
      /beta|бета/i,
      `${id} has no beta badge in the picker`,
    );
  }
  await page.keyboard.press("Escape");
  await settled();
}

async function savedCustomBagRestoresPool() {
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/table");
  const configured = await page.evaluate(async () => {
    const { store, rules } = await window.PG_MODULES();
    return store.dispatch({
      type: "bagUpdate",
      payload: {
        patch: {
          script: {
            id: "custom-draft",
            name: "Saved custom pool",
            edition: "custom",
            source: "manual",
            author: "Browser regression",
            roles: rules.ALL_ROLES.slice(),
            manualOnly: false,
          },
          count: 5,
          resetRoster: true,
          phase: "setup",
          roles: ["chef", "empath", "soldier", "poisoner", "imp"],
          bluffs: [],
          drunkShownId: null,
          lunaticShownId: null,
          evilTwinGoodId: null,
        },
      },
    });
  });
  assert.equal(configured.status, "allowed", JSON.stringify(configured));
  await route("/bag");
  await page.locator('[data-tab="manual"]').click();
  const saved = await page.evaluate(async () => {
    const { state } = (await window.PG_MODULES()).store;
    return { script: structuredClone(state.script), roles: state.setup.roles.slice() };
  });
  await page.locator('[data-act="library"]').click();
  await page.locator('[data-act="export-library"]').focus();
  await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() => document.activeElement?.matches('[data-act="import-library"]')),
    true,
    "keyboard navigation reaches library import",
  );
  await page.locator("[data-library-name]").fill("Same-ID custom bag regression");
  await page.locator('[data-act="save-bag"]').click();
  await page.waitForFunction(
    () => document.querySelector<HTMLInputElement>("[data-library-name]")?.value === "",
  );
  const savedBagId = await page.evaluate(() => {
    const library = JSON.parse(localStorage.getItem("pg.library.v1") || "{}");
    return library.bags.find(
      (bag: { name: string }) => bag.name === "Same-ID custom bag regression",
    ).id as string;
  });
  await page.locator('[data-act="close-library"]').last().click();
  await page.locator('[data-act="edit-pool"]').click();
  await page.locator('.bag-role[data-role="chef"]').click();
  assert.equal(
    await page.evaluate(async () =>
      (await window.PG_MODULES()).store.state.script.roles.includes("chef"),
    ),
    false,
    "editing the pool removes a role from the saved bag without changing the script ID",
  );
  await page.locator('[data-act="library"]').click();
  await page.locator(`[data-load-bag="${savedBagId}"]`).click();
  const restored = await page.evaluate(async () => {
    const { state } = (await window.PG_MODULES()).store;
    return { script: structuredClone(state.script), roles: state.setup.roles.slice() };
  });
  assert.deepEqual(
    restored,
    saved,
    "loading a same-ID custom bag restores its pool and selected roles",
  );
  await page.waitForSelector("[data-library-name]", { state: "detached" });
  await page.reload();
  await page.waitForSelector(".setup");
  assert.deepEqual(
    await page.evaluate(async () => {
      const { state } = (await window.PG_MODULES()).store;
      return { script: structuredClone(state.script), roles: state.setup.roles.slice() };
    }),
    saved,
    "the restored custom pool and bag survive a reload",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "restored-custom-bag-390.png") });
  await page.setViewportSize({ width: 1280, height: 900 });
  await overflow();
  await page.screenshot({ path: join(screenshots, "restored-custom-bag-1280.png") });

  const previousLibrary = await page.evaluate(() => localStorage.getItem("pg.library.v1"));
  assert.ok(previousLibrary);
  const library = JSON.parse(previousLibrary) as { bags: { id: string; name: string }[] };
  const template = library.bags.find((bag) => bag.id === savedBagId);
  assert.ok(template);
  const bags = Array.from({ length: 200 }, (_, i) => ({
    ...template,
    id: `capacity-${i}`,
    name: `Saved bag ${i}`,
  }));
  await page.locator('[data-act="library"]').click();
  await page.locator("[data-library-file]").setInputFiles({
    name: "full-library.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({ ...library, format: "pocket-grimoire-library", version: 1, bags }),
    ),
  });
  await page.locator('[data-load-bag="capacity-199"]').waitFor({ state: "attached" });
  const nameInput = page.locator("[data-library-name]");
  await nameInput.fill("One more bag");
  await page.locator('[data-act="save-bag"]').click();
  assert.match(
    await page.locator('[aria-labelledby="library-title"] [role="alert"]').innerText(),
    /200/,
  );
  assert.equal(await nameInput.inputValue(), "One more bag");
  await page.reload();
  await page.locator('[data-act="library"]').click();
  assert.deepEqual(
    await page
      .locator("[data-load-bag]")
      .evaluateAll((buttons) => buttons.map((button) => button.dataset.loadBag)),
    bags.map((bag) => bag.id),
    "rejecting the 201st bag preserves every saved ID after reload",
  );
  const damaged = '{"bags":';
  await page.evaluate((raw) => localStorage.setItem("pg.library.v1", raw), damaged);
  await page.reload();
  await page.locator('[data-act="library"]').click();
  const backupFile = {
    name: "last-good-library.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        format: "pocket-grimoire-library",
        version: 1,
        ...JSON.parse(previousLibrary),
      }),
    ),
  };
  await page.locator("[data-library-file]").setInputFiles(backupFile);
  await page.locator(`[data-load-bag="${savedBagId}"]`).waitFor({ state: "attached" });
  assert.equal(
    await page.evaluate(
      (raw) =>
        Object.keys(localStorage).some(
          (key) => key.startsWith("pg.library.v1.broken.") && localStorage.getItem(key) === raw,
        ),
      damaged,
    ),
    true,
    "a confirmed import keeps the damaged original",
  );
  const changed = '{"pools":';
  await page.evaluate((raw) => localStorage.setItem("pg.library.v1", raw), changed);
  await page.locator("[data-library-file]").setInputFiles(backupFile);
  await page.locator('[aria-labelledby="library-title"] [role="alert"]').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("pg.library.v1")), changed);
  await page.locator("[data-library-file]").setInputFiles(backupFile);
  await page.locator(`[data-load-bag="${savedBagId}"]`).waitFor({ state: "attached" });
  const restoredBytes = await page.evaluate(() => localStorage.getItem("pg.library.v1"));
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = async function () {
      File.prototype.text = read;
      const text = await read.call(this);
      return new Promise<string>((resolve) => {
        document.body.dataset.pendingLibrary = "yes";
        window.addEventListener("release-library-file", () => resolve(text), { once: true });
      });
    };
  });
  await page.locator("[data-library-file]").setInputFiles({
    ...backupFile,
    buffer: Buffer.from(JSON.stringify({ format: "pocket-grimoire-library", version: 1, bags })),
  });
  await page.waitForSelector("body[data-pending-library]");
  await page.keyboard.press("Escape");
  await page.waitForSelector('[aria-labelledby="library-title"]', { state: "detached" });
  await page.evaluate(() => window.dispatchEvent(new Event("release-library-file")));
  await settled();
  assert.equal(
    await page.evaluate(() => localStorage.getItem("pg.library.v1")),
    restoredBytes,
    "closing the library discards an unfinished import",
  );
  await page.reload();
}

async function mixedScriptDiagnostics() {
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/bag");
  const unsupported = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return store.dispatch({
      type: "bagUpdate",
      payload: {
        patch: {
          script: {
            id: "custom-mixed-manual",
            name: "Mixed manual fallback",
            edition: "custom",
            source: "file",
            manualOnly: true,
            roles: [
              "fanggu",
              "scarletwoman",
              "monk",
              "chef",
              "empath",
              "soldier",
              "clockmaker",
              "ravenkeeper",
              "oracle",
              "tealady",
            ],
          },
          count: 7,
          resetRoster: true,
          phase: "setup",
          roles: ["monk", "chef", "empath", "soldier", "clockmaker", "scarletwoman", "fanggu"],
          bluffs: ["ravenkeeper", "oracle", "tealady"],
        },
      },
    });
  });
  assert.equal(unsupported.status, "allowed", JSON.stringify(unsupported));
  await page.locator('[data-tab="manual"]').click();
  assert.equal(
    await page.locator('[data-mixed-mode="manual"]').count(),
    1,
    "the explicit manual fallback is shown",
  );

  const certified = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return store.dispatch({
      type: "bagUpdate",
      payload: {
        patch: {
          script: {
            id: "custom-mixed-proof",
            name: "Mixed proof",
            edition: "custom",
            source: "file",
            roles: [
              "soldier",
              "monk",
              "sailor",
              "courtier",
              "clockmaker",
              "poisoner",
              "imp",
              "ravenkeeper",
              "oracle",
              "tealady",
            ],
          },
          count: 7,
          resetRoster: true,
          phase: "setup",
          roles: ["soldier", "monk", "sailor", "courtier", "clockmaker", "poisoner", "imp"],
          bluffs: ["ravenkeeper", "oracle", "tealady"],
        },
      },
    });
  });
  assert.equal(certified.status, "allowed", JSON.stringify(certified));
  await route("/bag");
  await page.locator('[data-tab="manual"]').click();
  assert.equal(
    await page.locator('[data-mixed-mode="automatic"]').count(),
    1,
    "a certified pool is shown as automatic",
  );
  assert.equal(
    await page.locator("[data-manual-only]").isChecked(),
    false,
    "the manual fallback is off for a certified pool",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "mixed-script-390.png") });

  const started = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const result = store.dispatch({
      type: "startGame",
      payload: {
        options: {
          assignment: {
            "1": "soldier",
            "2": "monk",
            "3": "sailor",
            "4": "courtier",
            "5": "clockmaker",
            "6": "poisoner",
            "7": "imp",
          },
        },
      },
    });
    return {
      status: result.status,
      roles: store.state.night.queue.map((step) => step.roleId || step.system),
    };
  });
  assert.equal(started.status, "allowed", JSON.stringify(started));
  assert.deepEqual(started.roles, [
    "minioninfo",
    "demoninfo",
    "sailor",
    "poisoner",
    "courtier",
    "clockmaker",
  ]);
  await route("/table");
  await overflow();
  await page.screenshot({ path: join(screenshots, "mixed-script-table-390.png") });
}

async function verifiedJinxDiagnostics() {
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/table");
  const configured = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return store.dispatch({
      type: "bagUpdate",
      payload: {
        patch: {
          script: {
            id: "custom-verified-jinx",
            name: "Verified jinx",
            edition: "custom",
            source: "file",
            roles: [
              "fanggu",
              "scarletwoman",
              "soldier",
              "monk",
              "chef",
              "empath",
              "clockmaker",
              "klutz",
              "oracle",
              "tealady",
              "ravenkeeper",
            ],
          },
          count: 7,
          resetRoster: true,
          phase: "setup",
          roles: ["fanggu", "scarletwoman", "soldier", "monk", "chef", "empath", "klutz"],
          bluffs: ["clockmaker", "oracle", "tealady"],
        },
      },
    });
  });
  assert.equal(configured.status, "allowed", JSON.stringify(configured));
  await route("/bag");
  await page.locator('[data-tab="manual"]').click();
  assert.equal(
    await page.locator('[data-mixed-mode="automatic"]').count(),
    1,
    "a verified jinxed pool is automatic",
  );
  assert.equal(
    await page.locator('[data-interaction="jinx:fanggu+scarletwoman"]').count(),
    0,
    "the verified pair is not listed as a gap",
  );
  const started = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const result = store.dispatch({
      type: "startGame",
      payload: {
        options: {
          assignment: {
            "1": "fanggu",
            "2": "scarletwoman",
            "3": "soldier",
            "4": "monk",
            "5": "chef",
            "6": "empath",
            "7": "klutz",
          },
        },
      },
    });
    return { status: result.status, queue: store.state.night.queue.length };
  });
  assert.equal(started.status, "allowed", JSON.stringify(started));
  assert.ok(started.queue > 0, "the composed night queue is reachable");
  await overflow();
  await page.screenshot({ path: join(screenshots, "verified-jinx-390.png") });
}

async function playerBubbleVoting() {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await seed(7);
    await page.evaluate(async () => {
      const { store, engine } = await window.PG_MODULES();
      const game = structuredClone(store.state);
      while (engine.currentStep(game)) {
        window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser vote controls");
      }
      engine.endNight(game);
      game.players["3"].alive = false;
      store.replaceState(game);
    });
    await route("/table");
    await page.locator('[data-seat-open="2"]').click();
    assert.equal(
      await page.locator("[data-vote-count]").count(),
      1,
      "a player bubble offers a vote count",
    );
    await page.locator("[data-vote-count]").fill("8");
    await page.keyboard.press("Enter");
    assert.equal(
      await page.locator('[data-seat-open="2"] [data-seat-vote-count]').count(),
      0,
      "an out-of-range count is not recorded",
    );
    await page.locator("[data-vote-count]").fill("4");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    assert.equal(
      await page
        .locator('[data-seat-open="2"] [data-seat-vote-count]')
        .getAttribute("data-seat-vote-count"),
      "4",
    );
    await page.locator('[data-seat-open="3"]').click();
    await page.locator('[data-act="toggle-dead-vote"]').click();
    await page.keyboard.press("Escape");
    assert.equal(
      await page.locator('[data-seat-open="3"] [data-seat-badge="no-ghost-vote"]').count(),
      1,
    );
    await page.reload();
    await page.waitForSelector("[data-game-table]");
    const persisted = await page.evaluate(async () => {
      const { state } = (await window.PG_MODULES()).store;
      return {
        count: state.day.voteCounts?.["2"],
        token: state.players["3"].voteToken,
        nominations: state.day.nominations.length,
        execution: state.day.execution,
        phase: state.phase,
        alive: state.players["2"].alive,
      };
    });
    assert.deepEqual(
      persisted,
      { count: 4, token: false, nominations: 0, execution: null, phase: "day", alive: true },
      "vote totals and spent token persist without inventing a nomination or execution",
    );
    await page.locator('[data-seat-open="2"]').click();
    assert.equal(await page.locator("[data-vote-count]").inputValue(), "4");
    assert.equal(
      await page.locator('[data-act="toggle-dead-vote"]').count(),
      0,
      "living players have no dead-vote control",
    );
    await page.locator("[data-vote-count]").fill("0");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await page.locator('[data-seat-open="3"]').click();
    await page.locator('[data-act="toggle-dead-vote"]').click();
    await overflow();
    await page.screenshot({ path: join(screenshots, `player-voting-${width}.png`) });
    await page.keyboard.press("Escape");
    assert.equal(
      await page.evaluate(
        async () => (await window.PG_MODULES()).store.state.players["3"].voteToken,
      ),
      true,
      "the host can correct a mistaken spent-vote marker",
    );
  }
  const registeredDead = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const game = model.createGame(5);
    // The Virgin form is the day's nominator picker; a custom list keeps it
    // legal beside the BMR seats this fixture needs.
    game.script = {
      id: "custom",
      name: "Custom",
      edition: "custom",
      source: "custom",
      roles: [...rules.BMR_ALL, "virgin"],
    };
    game.scriptId = "custom";
    const assignment = { 1: "virgin", 2: "courtier", 3: "gambler", 4: "assassin", 5: "zombuul" };
    game.setup.roles = Object.values(assignment);
    game.setup.bluffs = [];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    game.phase = "seat";
    engine.startNight(game);
    while (engine.currentStep(game))
      window.fixtureSkip(
        engine,
        game,
        engine.currentStep(game)!.key,
        "registered dead browser check",
      );
    engine.kill(game, "5", "demon");
    engine.endNight(game);
    const invalid = model.validateState(game);
    if (invalid.length) return { ok: false, invalid };
    store.replaceState(game);
    return {
      ok: true,
      alive: game.players["5"].alive,
      registeredDead: game.players["5"].registeredDead,
    };
  });
  assert.deepEqual(registeredDead, { ok: true, alive: true, registeredDead: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/table");
  await page.locator('[data-seat-open="5"]').click();
  await page.locator('[data-act="toggle-dead-vote"]').click();
  await page.keyboard.press("Escape");
  assert.equal(
    await page.locator('[data-seat-open="5"] [data-seat-badge="no-ghost-vote"]').count(),
    1,
    "a registered-dead Zombuul shows its spent vote on the bubble",
  );
  await page.reload();
  await page.waitForSelector("[data-game-table]");
  assert.equal(
    await page.locator('[data-seat-open="5"] [data-seat-badge="no-ghost-vote"]').count(),
    1,
  );

  // #573: the day nomination picker never offers the registered-dead Zombuul
  // as a nominator, while a living seat stays available.
  await page.locator('[data-act="day-help"]').click();
  const nominatorForm = page.locator('[data-virgin-form] select[name="nominator"]');
  await nominatorForm.waitFor();
  const nominatorOptions = await nominatorForm.evaluateAll((nodes) =>
    nodes.flatMap((node) =>
      Array.from((node as HTMLSelectElement).options).map((option) => option.value),
    ),
  );
  assert.equal(
    nominatorOptions.includes("5"),
    false,
    "the registered-dead Zombuul is not offered as a nominator",
  );
  assert.ok(nominatorOptions.includes("1"), "a living seat is offered as a nominator");
  await page.keyboard.press("Escape");
}

async function verificationContracts() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedLunaticNight(false);
  const names = await page.evaluate(() =>
    (window.PG?.roles ?? [])
      .filter((role) => ["po", "lunatic", "imp"].includes(role.id))
      .map((role) => role.name),
  );
  await route("/player");
  await page.locator("[data-seat]:not([disabled])").first().click();
  const card = page.locator(".player-card");
  await card.waitFor();
  const cardText = await card.innerText();
  assert.ok(cardText.length > 0, "the handoff card is visible");
  assert.equal(
    cardText.includes(names[1] ?? ""),
    false,
    "the handoff card never names the real Lunatic role",
  );
  await page.keyboard.press("Escape");
  await route("/table");
  await page.waitForSelector("[data-hub-step]", { timeout: 5000 });
  assert.ok(
    (await page.locator("[data-hub-step]").innerText()).length > 0,
    "the table keeps the current step",
  );
}

async function lunaticSetupControls() {
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/bag");
  const configured = await page.evaluate(async () => {
    const { store, rules } = await window.PG_MODULES();
    return store.dispatch({
      type: "bagUpdate",
      payload: {
        patch: {
          script: {
            id: "bmr",
            name: "Bad Moon Rising",
            edition: "bmr",
            source: "official",
            roles: [...rules.BMR_ALL],
          },
          count: 8,
          resetRoster: true,
          phase: "setup",
          roles: [
            "lunatic",
            "exorcist",
            "courtier",
            "gambler",
            "gossip",
            "grandmother",
            "assassin",
            "po",
          ],
          bluffs: ["sailor", "chambermaid", "innkeeper"],
          lunaticShownExplicit: false,
          lunaticBluffs: [],
          drunkShownId: null,
          evilTwinGoodId: null,
        },
      },
    });
  });
  assert.equal(configured.status, "allowed", JSON.stringify(configured));
  await route("/bag");
  await page.locator('[data-tab="manual"]').click();
  const lunaticBluffNames = () => page.locator("[data-lunatic-bluff-slot] b").allTextContents();
  const demonBluffNames = () =>
    page.evaluate(async () => {
      const { setup } = (await window.PG_MODULES()).store.state;
      return setup.bluffs.map((id) => window.PG?.roles?.find((role) => role.id === id)?.name ?? id);
    });
  assert.deepEqual(
    await lunaticBluffNames(),
    await demonBluffNames(),
    "an unchosen Lunatic bluff list displays the real Demon's three bluffs",
  );
  assert.equal(
    (await page.locator('[aria-labelledby="bag-lunatic-bluffs"] > div > b').textContent())?.trim(),
    "3/3",
    "the default Lunatic bluff count matches the real Demon's list",
  );
  await page.reload();
  await page.waitForSelector(".setup");
  await page.locator('[data-tab="manual"]').click();
  assert.deepEqual(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.setup.lunaticBluffs),
    [],
    "reload preserves the unchosen Lunatic list without copying a default into state",
  );
  assert.deepEqual(
    await lunaticBluffNames(),
    await demonBluffNames(),
    "the inherited Lunatic bluffs survive reload",
  );
  await page.locator('[data-act="library"]').click();
  await page.locator("[data-library-name]").fill("Legacy Lunatic defaults");
  await page.locator('[data-act="save-bag"]').click();
  await page.waitForFunction(
    () => document.querySelector<HTMLInputElement>("[data-library-name]")?.value === "",
  );
  const legacyBagId = await page.evaluate(() => {
    const library = JSON.parse(localStorage.getItem("pg.library.v1") || "{}") as {
      bags: { id: string; name: string; lunaticBluffs?: string[] }[];
    };
    const bag = library.bags.find((entry) => entry.name === "Legacy Lunatic defaults")!;
    delete bag.lunaticBluffs;
    localStorage.setItem("pg.library.v1", JSON.stringify(library));
    return bag.id;
  });
  await page.reload();
  await page.waitForSelector(".setup");
  await page.locator('[data-act="library"]').click();
  await page.locator(`[data-load-bag="${legacyBagId}"]`).click();
  assert.deepEqual(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.setup.lunaticBluffs),
    [],
    "loading a legacy saved bag keeps the Lunatic list following the Demon",
  );
  await page.locator('[data-shuffle-bluffs="demon"]').click();
  assert.deepEqual(
    await lunaticBluffNames(),
    await demonBluffNames(),
    "the Lunatic inherits a later Demon shuffle after a legacy saved bag loads",
  );
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const legacy = structuredClone(store.state);
    delete legacy.setup.lunaticBluffs;
    store.replaceState(legacy);
  });
  await route("/bag");
  await page.locator('[data-tab="manual"]').click();
  await page.locator('[data-shuffle-bluffs="demon"]').click();
  await page.locator('[data-act="undo"]').click();
  assert.deepEqual(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.setup.lunaticBluffs),
    [],
    "setup undo keeps an absent legacy Lunatic list following the Demon",
  );
  await page.locator('[data-shuffle-bluffs="demon"]').click();
  assert.deepEqual(
    await lunaticBluffNames(),
    await demonBluffNames(),
    "the Lunatic bluffs still follow a Demon shuffle after legacy setup undo",
  );
  assert.equal(
    await page.locator('[data-act="lunatic-follow-demon"]').count(),
    1,
    "Lunatic setup offers an explicit follow-Demon default",
  );
  const mask = () =>
    page.evaluate(async () => {
      const { setup } = (await window.PG_MODULES()).store.state;
      return { role: setup.lunaticShownId, explicit: setup.lunaticShownExplicit };
    });
  assert.deepEqual(await mask(), { role: "po", explicit: false });
  await page.locator('.bag-role[data-role="po"]').click();
  await page.locator('.bag-role[data-role="shabaloth"]').click();
  assert.deepEqual(await mask(), { role: "shabaloth", explicit: false });
  await page.locator('[data-lunatic-role="zombuul"]').click();
  await page.locator('.bag-role[data-role="shabaloth"]').click();
  await page.locator('.bag-role[data-role="pukka"]').click();
  assert.deepEqual(
    await mask(),
    { role: "zombuul", explicit: true },
    "an explicit shown Demon survives a real Demon change",
  );
  await page.locator('[data-act="lunatic-follow-demon"]').click();
  assert.deepEqual(await mask(), { role: "pukka", explicit: false });
  await page.locator('[data-shuffle-bluffs="demon"]').click();
  const demonBluffs = await page.evaluate(async () => {
    const { store, rules } = await window.PG_MODULES();
    const { setup } = store.state;
    return {
      ids: setup.bluffs,
      legal: setup.bluffs.every(
        (id) =>
          !setup.roles.includes(id) && ["townsfolk", "outsider"].includes(rules.roleTeam(id) ?? ""),
      ),
    };
  });
  assert.equal(demonBluffs.ids.length, 3);
  assert.equal(new Set(demonBluffs.ids).size, 3);
  assert.equal(demonBluffs.legal, true);
  assert.deepEqual(
    await lunaticBluffNames(),
    await demonBluffNames(),
    "the unchosen Lunatic bluffs follow a real Demon bluff shuffle",
  );
  await page.locator('[data-act="edit-bluffs"]').click();
  assert.equal(
    await page.locator('[data-bluff-role="exorcist"]').count(),
    0,
    "the real Demon picker excludes an occupied good character",
  );
  await page.locator('[data-shuffle-bluffs="lunatic"]').click();
  assert.deepEqual(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.setup.bluffs),
    demonBluffs.ids,
    "Lunatic shuffle leaves the real Demon's bluffs alone",
  );
  for (let index = 0; index < 2; index++)
    await page.locator('[data-lunatic-bluff-slot="0"]').click();
  const remainingBluff = await page.evaluate(
    async () => (await window.PG_MODULES()).store.state.setup.lunaticBluffs?.[0],
  );
  if (remainingBluff !== "exorcist") {
    await page.locator('[data-lunatic-bluff-role="exorcist"]').click();
    await page.locator('[data-lunatic-bluff-slot="0"]').click();
  }
  for (const id of ["courtier", "gambler"])
    await page.locator(`[data-lunatic-bluff-role="${id}"]`).click();
  const independentNames = await lunaticBluffNames();
  await page.locator('[data-lunatic-bluff-slot="2"]').click();
  assert.deepEqual(
    await lunaticBluffNames(),
    independentNames.slice(0, 2),
    "a partial explicit Lunatic list keeps its choices without adding Demon bluffs",
  );
  await page.locator('[data-lunatic-bluff-role="gambler"]').click();
  assert.deepEqual(await lunaticBluffNames(), independentNames);
  assert.equal(
    await page.locator('[data-bluff-role="exorcist"]').count(),
    0,
    "an occupied good role is not offered to the real Demon",
  );
  const openedBluffs = await page.evaluate(
    async () => (await window.PG_MODULES()).store.state.setup.bluffs,
  );
  const offeredBluff = page.locator("[data-bluff-role]").first();
  const pickedBluff = await offeredBluff.getAttribute("data-bluff-role");
  await offeredBluff.click();
  const replacedBluffs = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const { setup } = store.state;
    return {
      ids: setup.bluffs,
      outsideBag: setup.bluffs.every((id: string) => !setup.roles.includes(id)),
    };
  });
  assert.equal(replacedBluffs.ids.length, 3, "a full Demon list keeps three bluffs");
  assert.equal(
    replacedBluffs.ids[2],
    pickedBluff,
    "a full Demon list accepts the picked character",
  );
  assert.notDeepEqual(replacedBluffs.ids, openedBluffs, "the pick replaces the oldest bluff");
  assert.equal(replacedBluffs.outsideBag, true, "the replacement stays outside the bag");
  await page.locator('[data-act="library"]').click();
  await page.locator("[data-library-name]").fill("Independent Lunatic setup");
  await page.locator('[data-act="save-bag"]').click();
  await page.waitForFunction(
    () => document.querySelector<HTMLInputElement>("[data-library-name]")?.value === "",
  );
  const savedBagId = await page.evaluate(() => {
    const library = JSON.parse(localStorage.getItem("pg.library.v1") || "{}");
    return library.bags.find((bag: { name: string }) => bag.name === "Independent Lunatic setup")
      .id as string;
  });
  await page.locator('[data-act="close-library"]').last().click();
  await page.locator('[data-lunatic-role="po"]').click();
  await page.locator('[data-shuffle-bluffs="lunatic"]').click();
  await page.locator('[data-act="library"]').click();
  await page.locator(`[data-load-bag="${savedBagId}"]`).click();
  await page.reload();
  await page.waitForSelector(".setup");
  assert.deepEqual(await mask(), { role: "pukka", explicit: false });
  assert.deepEqual(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.setup.lunaticBluffs),
    ["exorcist", "courtier", "gambler"],
    "independent occupied Lunatic bluffs survive reload",
  );
  await overflow();
  await page.locator('[data-act="lunatic-follow-demon"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(screenshots, "lunatic-setup-390.png") });
  await page.locator('[aria-labelledby="bag-lunatic-bluffs"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(screenshots, "lunatic-bluffs-390.png") });
  await page.setViewportSize({ width: 1280, height: 900 });
  await overflow();
  await page.screenshot({ path: join(screenshots, "lunatic-setup-1280.png") });
  for (let index = 0; index < 3; index++)
    await page.locator('[data-lunatic-bluff-slot="0"]').click();
  assert.deepEqual(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.setup.lunaticBluffs),
    [],
    "removing the final explicit bluff clears the Lunatic override",
  );
  assert.deepEqual(
    await lunaticBluffNames(),
    await demonBluffNames(),
    "clearing the Lunatic override resumes the real Demon's bluffs",
  );

  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const legacy = structuredClone(store.state);
    delete legacy.setup.lunaticShownExplicit;
    delete legacy.setup.lunaticBluffs;
    legacy.setup.lunaticShownId = null;
    legacy.setup.roles = legacy.setup.roles.filter((id) => id !== "lunatic" && id !== "pukka");
    store.replaceState(legacy);
  });
  await route("/bag");
  await page.locator('[data-tab="manual"]').click();
  await page.locator('.bag-role[data-role="lunatic"]').click();
  await page.locator('.bag-role[data-role="shabaloth"]').click();
  assert.deepEqual(
    await mask(),
    { role: "shabaloth", explicit: false },
    "editing an old setup with no mask adopts the follow-Demon default",
  );
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const legacy = structuredClone(store.state);
    delete legacy.setup.lunaticShownExplicit;
    legacy.setup.lunaticShownId = "po";
    store.replaceState(legacy);
  });
  await route("/bag");
  await page.locator('[data-tab="manual"]').click();
  await page.locator('.bag-role[data-role="shabaloth"]').click();
  await page.locator('.bag-role[data-role="pukka"]').click();
  assert.deepEqual(
    await mask(),
    { role: "po", explicit: true },
    "editing an old setup preserves a previously chosen mask",
  );

  await page.setViewportSize({ width: 390, height: 844 });
  await seedLunaticNight(false);
  await route("/table");
  await page.locator('[data-target][data-id="3"]').click();
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="show-info"]').click();
  await page.waitForSelector("[data-lunatic-card]");
  const defaultCardBluffs = await page
    .locator("[data-lunatic-card] [data-info-bluffs] > *")
    .allTextContents();
  assert.deepEqual(
    defaultCardBluffs.map((name) => name.trim()),
    await demonBluffNames(),
    "the Lunatic's first-night card shows all three inherited Demon bluffs",
  );
  const defaultCard = await page.locator("[data-lunatic-card]").innerText();
  assert.ok(!defaultCard.includes("Player 7"), "inheriting bluffs keeps the real Minion private");
  assert.ok(!defaultCard.includes("Player 8"), "inheriting bluffs keeps the real Demon private");
  await overflow();
  await page.screenshot({ path: join(screenshots, "lunatic-default-bluffs-390.png") });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
}

// Issue #200: "Or that zero are in play" is the Librarian's answer alone
// (Librarian r1721). A zero held for the Washerwoman is no prepared answer: the
// step asks for setup instead of telling her about Outsiders, and the secrets
// screen keeps the fields the host repairs it with.
async function setupZeroIsTheLibrariansAlone() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(15);
  await route("/table");
  const stepRole = () =>
    page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      return engine.currentStep(store.state)?.roleId ?? null;
    });
  for (let guard = 0; guard < 12 && (await stepRole()) !== "washerwoman"; guard += 1) {
    await advanceFixtureStep();
  }
  assert.equal(await stepRole(), "washerwoman", "the Washerwoman's step is open");

  // The table offers the zero for the Librarian only, so this record needs a
  // command sent after the night began, an import or an older save.
  const stored = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return (["washerwoman", "librarian"] as const).map(
      (roleId) => store.dispatch({ type: "setSetupInfoZero", payload: { roleId } }).status,
    );
  });
  assert.deepEqual(stored, ["allowed", "allowed"]);
  await settled();

  assert.equal(
    await page.locator('[data-act="open-secrets"]').count(),
    1,
    "a Washerwoman step that holds a zero offers the secret setup route",
  );
  assert.equal(
    await page.locator('[data-act="step-confirm"]').count(),
    0,
    "a step blocked by missing setup opens no sheet",
  );
  // What the table reads for the step: no answer is prepared, in any language.
  assert.deepEqual(
    await page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      const step = engine.currentStep(store.state);
      return step ? engine.infoForStep(store.state, step, {}) : null;
    }),
    { kind: "one-of-two", missing: true, needsChoice: true },
    "the Washerwoman is not told that no Outsiders are in play",
  );
  assert.ok(
    (await page.locator('[data-blocker-reason="secrets"]').count()) > 0,
    "the step names the missing setup as what blocks it",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "setup-zero-washerwoman-step-390.png") });

  await page.locator('[data-act="open-secrets"]').click();
  await page.waitForFunction(() => document.body.dataset.route === "secrets");
  await settled();
  // The checksheet opens one obligation at a time, so each editor is read
  // through its index item.
  await page.locator('[data-obligation="washerwoman"]').click();
  await settled();
  assert.equal(
    await page.locator('[data-info-role="washerwoman"]').isVisible(),
    true,
    "the Washerwoman's editor keeps the character select",
  );
  assert.equal(await page.locator('[data-player="pair-a-washerwoman"]').isVisible(), true);
  assert.equal(await page.locator('[data-player="pair-b-washerwoman"]').isVisible(), true);
  assert.equal(
    await page.locator('[data-info-zero="washerwoman"]').count(),
    0,
    "the zero is not a choice of the Washerwoman's editor",
  );
  // The Librarian's stored zero is shown as the zero and stays editable.
  await page.locator('[data-obligation="librarian"]').click();
  await settled();
  assert.equal(await page.locator('[data-info-zero="librarian"]').isChecked(), true);
  assert.equal(await page.locator('[data-info-role="librarian"]').count(), 0);
  await overflow();
  await page.screenshot({ path: join(screenshots, "setup-zero-secrets-390.png"), fullPage: true });

  await page.locator('[data-obligation="washerwoman"]').click();
  await settled();
  await page.locator('[data-info-role="washerwoman"]').selectOption("chef");
  await page.locator('[data-player="pair-a-washerwoman"]').selectOption("4");
  await page.locator('[data-player="pair-b-washerwoman"]').selectOption("5");
  await route("/table");
  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-act="step-confirm"]');
  assert.equal(
    await page.locator('[data-act="step-confirm"]').isEnabled(),
    true,
    "the step completes once a character and two players are prepared",
  );
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  assert.deepEqual(
    await page.evaluate(async () => {
      const { state } = (await window.PG_MODULES()).store;
      const step = state.night.queue.find((entry) => entry.roleId === "washerwoman");
      const given = step?.given as { pair?: string[]; roleId?: string; zero?: boolean } | null;
      return {
        done: step?.done,
        roleId: given?.roleId,
        pair: [...(given?.pair ?? [])].sort(),
        zero: given?.zero ?? false,
      };
    }),
    { done: true, roleId: "chef", pair: ["4", "5"], zero: false },
    "the Washerwoman learns the prepared character and players",
  );
}

async function tbWakeRegistration() {
  await page.setViewportSize({ width: 390, height: 844 });
  async function seedFor(actor: "librarian" | "chef", poisoned: string) {
    const result = await page.evaluate(
      async ({ actor, poisoned }) => {
        const { model, engine, store } = await window.PG_MODULES();
        const assignment = {
          1: actor,
          2: "recluse",
          3: "empath",
          4: "soldier",
          5: "poisoner",
          6: "imp",
        };
        const game = model.createGame(6);
        game.setup.roles = Object.values(assignment);
        for (const [id, player] of Object.entries(game.players)) {
          player.name = "P" + id;
          player.claimed = true;
        }
        const dealt = engine.dealGame(game, { assignment });
        if (!dealt.ok) return dealt;
        engine.autoSecrets(game);
        if (actor === "librarian") game.setup.info.librarian = { zero: true, pair: [] };
        const started = engine.startNight(game);
        if (!started.ok) return started;
        const step = engine.currentStep(game);
        if (step?.roleId !== "poisoner") return { ok: false, step };
        const completed = engine.completeStep(game, step.key, { targetIds: [poisoned] });
        if (!completed.ok) return completed;
        store.replaceState(game);
        dispatchEvent(new PopStateEvent("popstate"));
        return { ok: true };
      },
      { actor, poisoned },
    );
    assert.equal(result.ok, true, JSON.stringify(result));
    await route("/table");
  }

  const registration = page.locator('[data-reg-player="2"][data-reg-value="evil"]');
  for (const poisoned of ["2", "4"]) {
    await seedFor("chef", poisoned);
    await page.locator('[data-act="complete"]').click();
    await page.waitForSelector('[data-act="step-confirm"]');
    assert.equal(await registration.count(), poisoned === "2" ? 0 : 1);
    if (poisoned === "4") {
      await registration.check();
      await page.locator('[data-act="step-confirm"]').click();
      await settled();
      assert.equal(
        await page.evaluate(async () => {
          const { store } = await window.PG_MODULES();
          return store.state.night.queue.find((entry) => entry.roleId === "chef")?.registrations?.[
            "2"
          ];
        }),
        "evil",
      );
    } else {
      await page.keyboard.press("Escape");
      await page.waitForSelector('[data-act="step-confirm"]', { state: "hidden" });
    }
  }

  await seedFor("librarian", "2");
  assert.equal(await page.locator('[data-act="open-secrets"]').count(), 1);
  assert.equal(await page.locator('[data-act="complete"]').count(), 0);
  await page.locator('[data-act="open-secrets"]').click();
  await page.waitForFunction(() => document.body.dataset.route === "secrets");
  await page.locator('[data-obligation="librarian"]').click();
  await page.locator('[data-info-zero="librarian"]').click();
  await page.locator('[data-info-role="librarian"]').selectOption("recluse");
  await page.locator('[data-player="pair-a-librarian"]').selectOption("2");
  await page.locator('[data-player="pair-b-librarian"]').selectOption("4");
  await route("/table");
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="show-info"]').click();
  const card = page.locator("[data-player-card]");
  await card.waitFor();
  assert.match(await card.innerText(), /Затворник/);
  await page.keyboard.press("Escape");
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  assert.equal(
    await page.evaluate(async () => {
      const { store } = await window.PG_MODULES();
      return store.state.night.queue.find((entry) => entry.roleId === "librarian")?.given?.roleId;
    }),
    "recluse",
  );
  await overflow();
}

async function washerwomanFalseInformationCard() {
  await page.setViewportSize({ width: 390, height: 844 });
  const text = "P2 или P3 — Монах.";

  const seed = async (poisoned: boolean) => {
    const result = await page.evaluate(async (poisoned) => {
      const { model, engine, store } = await window.PG_MODULES();
      const assignment = {
        1: "washerwoman",
        2: "librarian",
        3: "investigator",
        4: "saint",
        5: "chef",
        6: "empath",
        7: "poisoner",
        8: "imp",
      };
      const game = model.createGame(8);
      Object.entries(assignment).forEach(([id]) => {
        game.players[id].name = "P" + id;
        game.players[id].claimed = true;
      });
      game.setup.count = 8;
      game.setup.roles = [...new Set(Object.values(assignment))];
      game.setup.bluffs = ["monk", "virgin", "mayor"];
      const dealt = engine.dealGame(game, { assignment });
      if (!dealt.ok) return dealt;
      engine.autoSecrets(game);
      game.setup.info.washerwoman = { roleId: "chef", pair: ["6", "5"], matchIndex: 1 };
      game.phase = "seat";
      const start = engine.startNight(game);
      if (!start.ok) return start;
      for (const system of ["minioninfo", "demoninfo"]) {
        const step = game.night.queue.find((entry) => entry.system === system);
        if (!step) return { ok: false, errors: [{ code: "step", message: system }] };
        engine.completeStep(game, step.key, {});
      }
      const poisoner = game.night.queue.find((entry) => entry.roleId === "poisoner");
      if (!poisoner) return { ok: false, errors: [{ code: "step", message: "poisoner" }] };
      const poisonedTarget = poisoned ? "1" : "4";
      engine.completeStep(game, poisoner.key, { targetIds: [poisonedTarget] });
      const errors = model.validateState(game);
      if (errors.length) return { ok: false, errors };
      store.replaceState(game);
      dispatchEvent(new PopStateEvent("popstate"));
      return { ok: true };
    }, poisoned);
    assert.equal(result.ok, true, JSON.stringify(result));
    await settled();
    await route("/table");
  };

  const recorded = () =>
    page.evaluate(async () => {
      const { store } = await window.PG_MODULES();
      const step = store.state.night.queue.find((entry) => entry.roleId === "washerwoman");
      const given = step?.given as Record<string, unknown> | null | undefined;
      return {
        done: Boolean(step?.done),
        roleId: given?.roleId ?? null,
        pair: given?.pair ?? null,
        answerText: given?.answerText ?? null,
      };
    });

  await seed(true);
  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-given-kind="role"]');
  assert.equal(
    await page.locator('[data-act="show-info"]').count(),
    0,
    "a poisoned actor is never offered the computed card",
  );
  await page.locator('select[data-given-kind="role"]').selectOption("monk");
  await page.locator('[data-player-pair="0"]').selectOption("2");
  await page.locator('[data-player-pair="1"]').selectOption("3");
  assert.equal(
    await page.locator('[data-act="show-template"]').isDisabled(),
    false,
    "a chosen answer alone opens the card",
  );
  await page.locator('[data-act="show-template"]').click();
  await page.waitForSelector("[data-player-card-text]");
  const chosen = await page.locator("[data-player-card-text]").innerText();
  assert.match(chosen, /Monk|Монах/, "the card shows the chosen Townsfolk");
  assert.match(chosen, /P2/, "the card shows the chosen first player");
  assert.match(chosen, /P3/, "the card shows the chosen second player");
  await page.keyboard.press("Escape");

  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-act="step-confirm"]');
  await page.locator('[data-act="step-confirm"]').click();
  await page.waitForFunction(async () => {
    const { store } = await window.PG_MODULES();
    const step = store.state.night.queue.find((entry) => entry.roleId === "washerwoman");
    return Boolean(step?.done);
  });
  assert.deepEqual(
    await recorded(),
    { done: true, roleId: "monk", pair: ["2", "3"], answerText: null },
    "the command records the chosen role and both players",
  );
  assert.equal(
    await page.evaluate(() => localStorage.getItem("pg.stepDraft")),
    "",
    "the completed step leaves no draft behind",
  );
  await openTableMenu();
  const firstJournal = await page.locator("[data-menu]").innerText();
  assert.match(firstJournal, /Monk|Монах/, "the journal names the chosen Townsfolk");
  assert.match(firstJournal, /P2/, "the journal names the first player");
  assert.match(firstJournal, /P3/, "the journal names the second player");
  await page.keyboard.press("Escape");
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.route === "table");
  await openTableMenu();
  assert.match(
    await page.locator("[data-menu]").innerText(),
    /P3/,
    "the recorded pair survives a reload",
  );
  await page.keyboard.press("Escape");

  // The same answer with the Storyteller's own wording: one draft, one
  // command, and the wording is what the journal and the card show.
  await seed(true);
  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-given-kind="role"]');
  await page.locator('select[data-given-kind="role"]').selectOption("monk");
  await page.locator('[data-player-pair="0"]').selectOption("2");
  await page.locator('[data-player-pair="1"]').selectOption("3");
  await page.locator("[data-info-template]").fill(text);
  await page.locator('[data-act="show-template"]').click();
  await page.waitForSelector("[data-player-card-text]");
  assert.equal(
    await page.locator("[data-player-card-text]").innerText(),
    text,
    "the card shows the Storyteller's wording",
  );
  await page.keyboard.press("Escape");

  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-given-kind="role"]');
  assert.equal(
    await page.locator("[data-info-template]").inputValue(),
    text,
    "the wording survives closing the sheet",
  );
  await page.locator('[data-act="step-confirm"]').click();
  await page.waitForFunction(async () => {
    const { store } = await window.PG_MODULES();
    const step = store.state.night.queue.find((entry) => entry.roleId === "washerwoman");
    return Boolean(step?.done);
  });
  assert.deepEqual(
    await recorded(),
    { done: true, roleId: "monk", pair: ["2", "3"], answerText: text },
    "the command records the role, both players and the wording",
  );
  await openTableMenu();
  assert.match(
    await page.locator("[data-menu]").innerText(),
    /P2 или P3 — Монах\./,
    "the journal shows the recorded wording",
  );
  await page.keyboard.press("Escape");
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.route === "table");
  await openTableMenu();
  assert.match(
    await page.locator("[data-menu]").innerText(),
    /P2 или P3 — Монах\./,
    "the recorded answer survives a reload",
  );
  await page.keyboard.press("Escape");

  // A healthy Washerwoman keeps the prepared answer and never shows a
  // false-information control.
  await seed(false);
  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-act="show-info"]');
  assert.equal(
    await page.locator("[data-info-template]").count(),
    0,
    "a healthy actor has no false-information control",
  );
  await page.locator('[data-act="show-info"]').click();
  await page.waitForSelector("[data-player-card-text]");
  const card = await page.locator("[data-player-card-text]").innerText();
  assert.match(card, /Chef|Повар/, "the card names the prepared Townsfolk");
  assert.match(card, /P6/, "the card names the prepared player");
  await page.keyboard.press("Escape");
  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-act="step-confirm"]');
  await page.locator('[data-act="step-confirm"]').click();
  await page.waitForFunction(async () => {
    const { store } = await window.PG_MODULES();
    const step = store.state.night.queue.find((entry) => entry.roleId === "washerwoman");
    return Boolean(step?.done);
  });
  assert.deepEqual(
    await recorded(),
    { done: true, roleId: "chef", pair: ["6", "5"], answerText: null },
    "the healthy answer is the prepared one",
  );
}

async function drunkSlayerFromTable() {
  await page.setViewportSize({ width: 390, height: 844 });
  const result = await page.evaluate(async () => {
    const { model, engine, store } = await window.PG_MODULES();
    const assignment = {
      1: "drunk",
      2: "chef",
      3: "empath",
      4: "soldier",
      5: "poisoner",
      6: "imp",
    };
    const game = model.createGame(6);
    game.setup.roles = Object.values(assignment);
    game.setup.drunkShownId = "slayer";
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    for (const player of Object.values(game.players)) player.claimed = true;
    engine.autoSecrets(game);
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const ended = engine.endNight(game);
    if (!ended.ok) return ended;
    return store.replaceState(game);
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  await settled();
  await route("/table");
  const seat = page.locator('[data-seat-open="1"]');
  const badge = seat.locator('[data-seat-badge="drunk-role"]');
  assert.equal(await badge.count(), 1, "the actual Drunk gets one host-only badge");
  assert.equal(
    await seat.locator('[data-seat-role="slayer"]').count(),
    1,
    "the shown role owns the large seat token",
  );
  assert.equal(await seat.locator('[data-seat-role="drunk"]').count(), 0);
  assert.equal(
    await page.locator('[data-seat-open="2"] [data-seat-badge="drunk-role"]').count(),
    0,
  );
  await page.locator('[data-act="roster"]').click();
  await page.locator('[data-roster-player="1"] [data-act="role-card"]').click();
  await page.locator('[data-act="player-card"]').click();
  const handoff = page.locator("[data-player-card-role]");
  await handoff.waitFor();
  assert.match(await handoff.innerText(), /Slayer|Истребитель|Qatil/i);
  assert.equal(
    await page.locator('[data-seat-badge="drunk-role"]').isVisible(),
    false,
    "the host badge is not visible in the handoff",
  );
  await page.locator('[data-act="hide-card"]').click();
  await page.locator("[data-console]").waitFor();
  await seat.click();
  const sheet = page.locator("[data-player-sheet]");
  await sheet.locator("[data-slayer-target]").selectOption("6");
  await sheet.locator('[data-act="slayer"]').click();
  await page.waitForFunction(
    async () => (await window.PG_MODULES()).store.state.players["1"].used.slayer === true,
  );
  assert.equal(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.players["6"].alive),
    true,
  );
  assert.equal(await sheet.locator('[data-act="slayer"]').count(), 0);
}

// Night 2 of a ten-player game with a Poisoner, a Scarlet Woman and the Imp.
// Two Minions, so the host names the heir; only seat 3 (the Empath, or the
// Fortune Teller, who takes targets) wakes after the Imp.
async function klutzDayChoice() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment: Record<string, string> = {
      1: "klutz",
      2: "clockmaker",
      3: "dreamer",
      4: "artist",
      5: "savant",
      6: "witch",
      7: "fanggu",
    };
    const game = model.createGame(7);
    game.scriptId = "snv";
    game.script = {
      ...game.script,
      id: "snv",
      name: "Sects and Violets",
      edition: "snv",
      roles: [...rules.SNV_ALL],
    };
    for (const id of Object.keys(assignment)) {
      game.players[id].name = "P" + id;
      game.players[id].claimed = true;
    }
    game.setup.count = 7;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [...rules.SNV_ALL]
      .filter((id) => !game.setup.roles.includes(id))
      .slice(0, 3);
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const night = engine.endNight(game);
    if (!night.ok) return night;
    const executed = engine.executeByDecision(game, "1");
    if (!executed.ok) return executed;
    if (game.players["1"].alive) return { ok: false, errorCode: "klutz-alive" };
    if (game.players["1"].used.klutz) return { ok: false, errorCode: "klutz-preused" };
    return store.replaceState(game);
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");
  await page.keyboard.press("Escape");
  await settled();
  await page.locator('[data-act="day-help"]').click();
  const panel = page.locator("[data-klutz-target]");
  await panel.waitFor();
  assert.equal(
    await page.evaluate(
      async () => (await window.PG_MODULES()).store.state.players["1"].used.klutz,
    ),
    undefined,
    "the executed Klutz has not chosen yet",
  );
  await panel.selectOption("6");
  await page.locator('[data-act="klutz-choice"]').click();
  await page.waitForFunction(
    async () => (await window.PG_MODULES()).store.state.winner?.reason === "klutz",
  );
  const result = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return {
      winner: store.state.winner,
      used: store.state.players["1"].used.klutzTarget,
      log: store.state.log
        .map((entry) => entry.title)
        .filter((title) => title.startsWith("Растяпа")),
    };
  });
  assert.equal(result.winner?.team, "evil", "an evil target loses the game for the Klutz's team");
  assert.equal(result.used, "6", "the choice is recorded");
  assert.ok(result.log.length >= 1, "the journal names the Klutz choice");
  await settled();
  await page.reload();
  await page.waitForSelector(".host");
  await route("/table");
  assert.equal(
    await page.locator("[data-klutz-target]").count(),
    0,
    "a recorded choice does not offer the panel again",
  );
}

async function pacifistSurvivalControl() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seed = async (variant: "healthy" | "dead" | "impaired" | "absent") => {
    const result = await page.evaluate(async (variant) => {
      const { model, engine, store, rules } = await window.PG_MODULES();
      const assignment = {
        1: "pacifist",
        2: "chambermaid",
        3: "sailor",
        4: "fool",
        5: "exorcist",
        6: "goon",
        7: "assassin",
        8: "po",
      } as Record<string, string>;
      const game = model.createGame(8);
      game.scriptId = "bmr";
      game.script = {
        ...game.script,
        id: "bmr",
        name: "Bad Moon Rising",
        edition: "bmr",
        roles: [...rules.BMR_ALL],
      };
      for (const id of Object.keys(assignment)) {
        game.players[id].name = "P" + id;
        game.players[id].claimed = true;
      }
      game.setup.count = 8;
      game.setup.roles = [...new Set(Object.values(assignment))];
      game.setup.bluffs = [...rules.BMR_ALL]
        .filter((id) => !game.setup.roles.includes(id))
        .slice(0, 3);
      const dealt = engine.dealGame(game, { assignment });
      if (!dealt.ok) return dealt;
      engine.autoSecrets(game);
      game.phase = "seat";
      const started = engine.startNight(game);
      if (!started.ok) return started;
      while (engine.currentStep(game)) {
        window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
      }
      const night = engine.endNight(game);
      if (!night.ok) return night;
      if (variant === "dead") game.players["1"].alive = false;
      if (variant === "impaired")
        game.effects.push({
          id: "pacifist-check-drunk",
          kind: "drunk",
          sourceId: "7",
          targetId: "1",
          start: { phase: "day", number: 1 },
          expires: null,
          active: true,
        });
      if (variant === "absent") game.players["1"].roleId = "minstrel";
      return store.replaceState(game);
    }, variant);
    assert.equal(result.ok, true, variant + ": " + JSON.stringify(result));
    await settled();
    await route("/table");
    await page.keyboard.press("Escape");
    await settled();
    await page.locator('[data-seat-open="2"]').click();
    await page.locator('[data-act="player-execute"]').click();
    return page.locator("[data-exec-survives]").count();
  };

  assert.equal(
    await seed("healthy"),
    1,
    "a living healthy Pacifist offers survival for a good target",
  );
  await page.locator('[data-seat-open="7"]').click();
  await page.locator('[data-act="player-execute"]').click();
  assert.equal(
    await page.locator("[data-exec-survives]").count(),
    0,
    "an evil target cannot survive",
  );
  assert.equal(await seed("dead"), 0, "a dead Pacifist offers no control");
  assert.equal(await seed("impaired"), 0, "an impaired Pacifist offers no control");
  assert.equal(await seed("absent"), 0, "a script without a living Pacifist offers no control");
}

async function dayChangeClearsExecutionDrafts() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment = {
      1: "pacifist",
      2: "chambermaid",
      3: "sailor",
      4: "fool",
      5: "exorcist",
      6: "goon",
      7: "assassin",
      8: "po",
    } as Record<string, string>;
    const game = model.createGame(8);
    game.scriptId = "bmr";
    game.script = {
      ...game.script,
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [
        ...rules.BMR.townsfolk,
        ...rules.BMR.outsider,
        ...rules.BMR.minion,
        ...rules.BMR.demon,
      ],
    };
    for (const id of Object.keys(assignment)) {
      game.players[id].name = "P" + id;
      game.players[id].claimed = true;
    }
    game.setup.count = 8;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [
      ...rules.BMR.townsfolk,
      ...rules.BMR.outsider,
      ...rules.BMR.minion,
      ...rules.BMR.demon,
    ]
      .filter((id) => !game.setup.roles.includes(id))
      .slice(0, 3);
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const night = engine.endNight(game);
    if (!night.ok) return night;
    return store.replaceState(game);
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");
  await page.keyboard.press("Escape");
  await settled();
  await page.locator('[data-seat-open="2"]').click();
  await page.locator('[data-act="player-execute"]').click();
  await page.locator("[data-exec-survives]").check();
  assert.equal(await page.locator("[data-exec-survives]").isChecked(), true);

  const changed = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const next = structuredClone(store.state);
    next.day.number += 1;
    return store.replaceState(next);
  });
  assert.equal(changed.ok, true);
  await settled();
  assert.equal(
    await page.locator("[data-exec-survives]").count(),
    0,
    "the survival flag does not survive a new day",
  );
  assert.equal(
    await page.locator('[data-act="execute"]').isDisabled(),
    true,
    "the previous execution target is cleared",
  );
}

async function correctionSurface() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment = {
      1: "chef",
      2: "empath",
      3: "soldier",
      4: "poisoner",
      5: "imp",
      6: "butler",
    } as Record<string, string>;
    const game = model.createGame(6);
    game.scriptId = "tb";
    game.script = {
      ...game.script,
      id: "tb",
      name: "Trouble Brewing",
      edition: "tb",
      roles: [...rules.TB.townsfolk, ...rules.TB.outsider, ...rules.TB.minion, ...rules.TB.demon],
    };
    for (const id of Object.keys(assignment)) {
      game.players[id].name = "P" + id;
      game.players[id].claimed = true;
    }
    game.setup.count = 6;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const night = engine.endNight(game);
    if (!night.ok) return night;
    game.effects.push({
      id: "eff-check-poison",
      kind: "poison",
      sourceId: "4",
      targetId: "2",
      start: { phase: "day", number: 1 },
      expires: null,
      active: true,
    });
    game.players["3"].shownRoleId = "chef";
    return store.replaceState(game);
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");
  await page.keyboard.press("Escape");
  await settled();

  await page.locator('[data-seat-open="2"]').click();
  await page.locator('[data-act="player-correct"]').click();
  await page.locator('[data-correct="kind"]').selectOption("effect");
  await page.locator('[data-correct="effect"]').selectOption("eff-check-poison");
  await page.locator('[data-correct="reason"]').fill("The effect ended.");
  await page.locator('[data-act="apply-correction"]').click();
  await page.waitForFunction(async () => {
    const { store } = await window.PG_MODULES();
    const effect = store.state.effects.find((item) => item.id === "eff-check-poison");
    return effect ? effect.active === false : false;
  });

  await page.locator('[data-seat-open="3"]').click();
  await page.locator('[data-act="player-correct"]').click();
  await page.locator('[data-correct="kind"]').selectOption("shown");
  await page.locator('[data-correct="shown"]').selectOption("soldier");
  await page.locator('[data-correct="reason"]').fill("The shown card was wrong.");
  await page.locator('[data-act="apply-correction"]').click();
  await page.waitForFunction(
    async () => (await window.PG_MODULES()).store.state.players["3"].shownRoleId === "soldier",
  );
  const journal = await page.evaluate(async () =>
    (await window.PG_MODULES()).store.state.log.map((entry) => entry.title),
  );
  assert.ok(
    journal.some((title) => title.includes("правк") || title.includes("Правк")),
    "the journal records the correction reason: " + JSON.stringify(journal.slice(-4)),
  );
}

async function secretsChecks() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store } = await window.PG_MODULES();
    const assignment = {
      1: "washerwoman",
      2: "chef",
      3: "soldier",
      4: "saint",
      5: "spy",
      6: "imp",
    } as Record<string, string>;
    const game = model.createGame(6);
    game.setup.count = 6;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    game.phase = "seat";
    return store.replaceState(game);
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/secrets");
  const label = () =>
    page
      .locator('[data-obligation="washerwoman"]')
      .innerText()
      .then((value) => value || "");
  assert.match(await label(), /○/, "an unanswered obligation is not done");

  const setInfo = (roleId: string, pair: string[]) =>
    page.evaluate(
      async ({ roleId, pair }) => {
        const { store } = await window.PG_MODULES();
        return store.dispatch({
          id: "secrets-" + crypto.randomUUID(),
          type: "setSetupInfo",
          payload: { roleId: "washerwoman", info: { roleId, pair } },
        });
      },
      { roleId, pair },
    );

  assert.equal((await setInfo("empath", ["1", "2"])).status, "allowed");
  assert.match(await label(), /○/, "a not-in-play role without the Spy is not done");
  assert.equal((await setInfo("chef", ["1", "2"])).status, "allowed");
  assert.match(await label(), /✓/, "the real Chef with a fitting pair is done");
  assert.equal((await setInfo("empath", ["1", "5"])).status, "allowed");
  assert.match(await label(), /✓/, "the Spy in the pair makes the not-in-play role legal");
}

async function notesDebounce() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store } = await window.PG_MODULES();
    const assignment = {
      1: "chef",
      2: "empath",
      3: "soldier",
      4: "poisoner",
      5: "imp",
      6: "butler",
    } as Record<string, string>;
    const game = model.createGame(6);
    game.setup.count = 6;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const night = engine.endNight(game);
    if (!night.ok) return night;
    return store.replaceState(game);
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");
  await page.keyboard.press("Escape");
  await settled();
  await page.locator('[data-act="menu"]').click();
  await page.locator("[data-notes]").waitFor();
  const before = await page.evaluate(
    async () => (await window.PG_MODULES()).store.state.journal.entries.length,
  );
  const text = "Заметка ведущего ".repeat(6).slice(0, 100);
  const field = page.locator("[data-notes]");
  for (let index = 10; index <= text.length; index += 10) {
    await field.fill(text.slice(0, index));
  }
  await field.fill(text);
  await page.waitForTimeout(1200);
  const after = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return { entries: store.state.journal.entries.length, notes: store.state.notes };
  });
  assert.equal(after.notes, text, "the debounced commit stores the whole note");
  assert.ok(
    after.entries - before <= 1,
    "100 typed characters journal at most one command, got " + (after.entries - before),
  );
  await page.reload();
  await page.waitForSelector(".host");
  await route("/table");
  await page.locator('[data-act="menu"]').click();
  assert.equal(await page.locator("[data-notes]").inputValue(), text, "the note survives a reload");

  // Suspend during the next input event, before the timer or blur can commit it.
  await page.evaluate(() => {
    window.addEventListener("input", () => window.dispatchEvent(new Event("pagehide")), {
      once: true,
    });
  });
  await field.fill("Last edit before suspension");
  assert.equal(
    await page.evaluate(() => JSON.parse(localStorage.getItem("pg.game.v4")!).notes),
    "Last edit before suspension",
  );
}

async function queuePanelReachable() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store } = await window.PG_MODULES();
    const assignment = {
      1: "chef",
      2: "empath",
      3: "soldier",
      4: "poisoner",
      5: "imp",
      6: "butler",
    } as Record<string, string>;
    const game = model.createGame(6);
    game.setup.count = 6;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const night = engine.endNight(game);
    if (!night.ok) return night;
    return store.replaceState(game);
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");
  await page.keyboard.press("Escape");
  await settled();
  await page.locator('[data-act="menu"]').click();
  await page.locator('[data-panel="queue"]').waitFor();
  assert.equal(await page.locator('[data-panel="queue"]').count(), 1, "the queue is reachable");
  await page.locator('[data-act="show-order"]').click();
  assert.equal(
    await page.locator('[data-act="show-order"]').getAttribute("aria-expanded"),
    "true",
    "the night order opens",
  );
  assert.ok(
    (await page.locator('[data-panel="queue"] ol li').count()) > 0,
    "the order lists steps",
  );
}

async function seedImpHeirNight2(third: "empath" | "fortuneteller" = "empath") {
  const result = await page.evaluate(async (third) => {
    const { model, engine, store } = await window.PG_MODULES();
    const assignment: Record<string, string> = {
      1: "soldier",
      2: "mayor",
      3: third,
      4: "chef",
      5: "virgin",
      6: "slayer",
      7: "washerwoman",
      8: "poisoner",
      9: "scarletwoman",
      10: "imp",
    };
    const game = model.createGame(10);
    Object.keys(assignment).forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 10;
    game.setup.roles = Object.values(assignment);
    game.setup.bluffs = ["monk", "ravenkeeper", "undertaker"];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) return start;
    while (engine.currentStep(game))
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    const night = engine.endNight(game);
    if (!night.ok) return night;
    const day = engine.endDay(game);
    if (!day.ok) return day;
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  }, third);
  assert.equal(result.ok, true, JSON.stringify(result));
}

// Issue #200, Imp r3116: after a night self-kill the host names the new Imp,
// who is woken once that night ("Wake the new Imp, show them the YOU ARE info
// token") and not again the next night, when it wakes only for its own step.
async function newDemonWakesOnce() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedImpHeirNight2();
  await settled();
  await route("/table");
  const current = () =>
    page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      const step = engine.currentStep(store.state);
      if (!step) return null;
      return step.system ? step.system : step.roleId + ":" + step.actorId;
    });
  const wakes = () =>
    page.evaluate(async () => {
      const { store } = await window.PG_MODULES();
      return store.state.night.queue.filter((step) => step.system === "demonchange").length;
    });
  const confirmWith = async (targetId: string) => {
    await page.locator(`[data-target][data-id="${targetId}"]`).click();
    await completeStep();
    await settled();
  };

  // The Poisoner poisons the Scarlet Woman, so she does not take the role, and
  // the Imp kills itself.
  assert.equal(await current(), "poisoner:8", "night 2 opens on the Poisoner");
  await confirmWith("9");
  assert.equal(await current(), "imp:10");
  await confirmWith("10");

  // The host names the Poisoner as the new Imp, from the dock.
  await page.waitForSelector("[data-dock-heir] [data-heir]");
  await overflow();
  await page.screenshot({ path: join(screenshots, "demon-wake-heir-390.png") });
  await page.locator('[data-dock-heir] [data-heir][data-id="8"]').click();
  await settled();
  assert.equal(await current(), "demonchange", "the new Imp is woken next, before the Empath");
  assert.equal(await wakes(), 1);
  await overflow();
  await page.screenshot({ path: join(screenshots, "demon-wake-step-390.png") });
  const confirm = page.locator('[data-act="step-confirm"]');
  if (!(await confirm.count())) await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  assert.equal(await current(), "empath:3");
  await finishNight();
  await page.waitForFunction(
    async () => (await window.PG_MODULES()).store.state.phase === "day",
    null,
    { timeout: 3000 },
  );

  // Day 2 ends with no execution. On night 3 the new Imp wakes for its own
  // step only.
  await page.locator('[data-act="end-day"]').click();
  await page.waitForFunction(
    async () => (await window.PG_MODULES()).store.state.phase === "night",
    null,
    { timeout: 3000 },
  );
  assert.equal(await wakes(), 0, "the new Imp is not shown the YOU ARE token again");
  assert.equal(await current(), "imp:8", "night 3 opens on the new Imp's own step");
  await overflow();
  await page.screenshot({ path: join(screenshots, "demon-wake-night-3-390.png") });
}

// Issue #200, Goon r2977: "The Goon still changes alignment, and makes the
// player drunk, if the player choosing the Goon was already drunk or poisoned."
// A Pukka poisoned by its own poison chooses the sober Goon on night 3.
async function pukkaChoosesGoonWhileSelfPoisoned() {
  await page.setViewportSize({ width: 390, height: 844 });
  const result = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment: Record<string, string> = {
      1: "pukka",
      2: "goon",
      3: "chambermaid",
      4: "pacifist",
      5: "professor",
      6: "gossip",
      7: "sailor",
      8: "mastermind",
    };
    const game = model.createGame(8);
    game.scriptId = "bmr";
    game.script = {
      ...game.script,
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [...rules.BMR_ALL],
    };
    Object.keys(assignment).forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 8;
    game.setup.roles = Object.values(assignment);
    game.setup.bluffs = ["exorcist", "innkeeper", "grandmother"];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) return start;
    const toPukka = () => {
      while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "pukka")
        window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
      return engine.currentStep(game)!;
    };
    // Night 1 the Pukka poisons the Chambermaid, night 2 itself.
    for (const targetId of ["3", "1"]) {
      const done = engine.completeStep(game, toPukka().key, { targetIds: [targetId] });
      if (!done.ok) return done;
      while (engine.currentStep(game))
        window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
      const night = engine.endNight(game);
      if (!night.ok) return night;
      const day = engine.endDay(game);
      if (!day.ok) return day;
    }
    toPukka();
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  await settled();
  await route("/table");
  const read = () =>
    page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      const { state } = store;
      const step = state.night.queue.find((entry) => entry.roleId === "pukka");
      return {
        night: state.night.number,
        current: engine.currentStep(state)?.roleId ?? engine.currentStep(state)?.system ?? null,
        pukkaImpaired: engine.isImpaired(state, "1"),
        done: step?.done ?? false,
        goonTeam: state.players["2"].team,
        goonDrunk: state.effects.filter((effect) => effect.bmr === "goon").length,
      };
    });
  assert.deepEqual(
    await read(),
    {
      night: 3,
      current: "pukka",
      pukkaImpaired: true,
      done: false,
      goonTeam: "good",
      goonDrunk: 0,
    },
    "night 3 opens on the Pukka's step, the Pukka poisoned by its own poison",
  );

  await page.locator('[data-target][data-id="2"]').click();
  await settled();
  assert.equal(
    await page.locator("[data-preview-reason]").count(),
    0,
    "the preview of the choice names no rejection",
  );
  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-act="step-confirm"]');
  await overflow();
  await page.screenshot({ path: join(screenshots, "pukka-goon-step-390.png") });
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  assert.equal(await page.locator("[data-rejection]").count(), 0, "the step is not refused");
  assert.deepEqual(
    await read(),
    {
      night: 3,
      current: "goonalignment",
      pukkaImpaired: true,
      done: true,
      goonTeam: "evil",
      goonDrunk: 1,
    },
    "the Pukka is drunk and the Goon receives a dedicated handoff before the next wake",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "pukka-goon-done-390.png") });
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="show-step-reveal"]').click();
  const card = page.locator("[data-player-card]");
  await card.waitFor();
  assert.match(await card.locator("[data-reveal-recipient]").innerText(), /Player 2/);
  assert.equal(
    await card.locator('[data-reveal-part="alignment"][data-reveal-alignment="evil"]').count(),
    1,
  );
  assert.equal(
    await card.locator('[data-reveal-part="role"], [data-reveal-part="player"]').count(),
    0,
  );
  assert.doesNotMatch(
    await card.innerText(),
    /Player 1|Pukka|Пукка/i,
    "the chooser is not on the card",
  );
  await page.locator('[data-act="hide-card"]').click();
  await card.waitFor({ state: "detached" });
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  assert.equal((await read()).current, "professor", "the next wake follows the private handoff");
}

// Issue #200, Goon r2977 §How to Run: when the Goon's alignment changes, wake
// the Goon and give a thumbs-up or thumbs-down indicating the new alignment.
// The player handoff shows it on the role card; the host journal keeps the
// consequence. No real role, note or effect joins the handoff.
async function goonAlignmentReveal() {
  await page.setViewportSize({ width: 390, height: 844 });
  const result = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment: Record<string, string> = {
      1: "pukka",
      2: "goon",
      3: "chambermaid",
      4: "pacifist",
      5: "professor",
      6: "gossip",
      7: "sailor",
      8: "mastermind",
    };
    const game = model.createGame(8);
    game.scriptId = "bmr";
    game.script = {
      ...game.script,
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [...rules.BMR_ALL],
    };
    Object.keys(assignment).forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = id !== "2";
    });
    game.setup.count = 8;
    game.setup.roles = Object.values(assignment);
    game.setup.bluffs = ["exorcist", "innkeeper", "grandmother"];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    game.phase = "seat";
    engine.autoSecrets(game);
    const start = engine.startNight(game);
    if (!start.ok) return start;
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "pukka")
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    const step = engine.currentStep(game);
    if (!step) return { ok: false, error: "no Pukka step" };
    const done = engine.completeStep(game, step.key, { targetIds: ["2"] });
    if (!done.ok) return done;
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  await settled();

  const goon = await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    return {
      team: store.state.players["2"].team,
      drunk: engine.isImpaired(store.state, "1"),
      shownRoleId: store.state.players["2"].shownRoleId,
    };
  });
  assert.deepEqual(
    goon,
    { team: "evil", drunk: true, shownRoleId: "goon" },
    "the Pukka is drunk and the Goon turns evil",
  );

  await route("/table");
  await openTableMenu();
  const hostLog = await page.locator("[data-log]").innerText();
  assert.match(hostLog, /Наёмник теперь злой/, "the host journal records the new alignment");
  await overflow();
  await page.screenshot({ path: join(screenshots, "goon-alignment-table-390.png") });

  await route("/player");
  await page.locator('[data-seat="1"]').click();
  await page.waitForSelector('[data-role-card="revealed"]');
  const card = await page.locator('[data-role-card="revealed"]').innerText();
  assert.match(card, /evil|злой/i, "the Goon sees the evil alignment after turning");
  assert.doesNotMatch(
    card,
    /outsider|изгои/i,
    "the printed role team is replaced by the revealed alignment",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "goon-alignment-player-390.png") });
}

// Mayor r3261: "If you die at night, another player might die instead." The
// Storyteller decides, so the table asks and never answers (AGENTS.md): a seat
// tap on the Mayor leaves the redirect unanswered and the step blocked.
async function mayorRedirectIsAsked() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedMayorNight2();
  await route("/table");
  const stepRole = () =>
    page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      const step = engine.currentStep(store.state);
      return step && (step.roleId || step.system);
    });
  assert.equal(await stepRole(), "poisoner");
  await page.locator('[data-target][data-id="2"]').click();
  await settled();
  await completeStep();
  await settled();
  assert.equal(await stepRole(), "imp");

  await page.locator('[data-target][data-id="1"]').click();
  await settled();
  assert.equal(
    await page.locator('[data-table-dock] [data-blocker-reason="redirect"]').count(),
    1,
    "the dock asks for the Mayor's fate",
  );
  await page.locator('[data-act="complete"]').click();
  const select = page.locator("select[data-redirect]");
  assert.equal(await select.count(), 1, "a healthy Mayor offers a redirection");
  assert.equal(await select.inputValue(), "", "the seat tap leaves the Mayor's fate unanswered");
  assert.equal(
    await page.locator('[data-act="step-confirm"]').isDisabled(),
    true,
    "the step waits for the host's answer",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "mayor-redirect-asked-390.png") });

  await select.selectOption("none");
  await settled();
  assert.equal(await page.locator('[data-act="step-confirm"]').isDisabled(), false);
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  const after = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return { mayorAlive: store.state.players["1"].alive, deaths: store.state.deaths.length };
  });
  assert.deepEqual(after, { mayorAlive: false, deaths: 1 }, "the host let the Mayor die");

  await seedMayorRedirectTargets("vigormortis");
  await route("/table");
  await page.locator('[data-target][data-id="1"]').click();
  await page.locator('[data-table-dock] [data-blocker-reason="redirect"]').waitFor();
  await page.locator('[data-act="complete"]').click();
  const confirm = page.locator('[data-act="step-confirm"]');
  assert.equal(await select.inputValue(), "");
  assert.equal(await confirm.isDisabled(), true);
  assert.equal(await select.locator('option[value="1"]').count(), 0);
  assert.equal(await select.locator('option[value="none"]').count(), 1);
  await select.selectOption("6");
  const poison = page.locator("select[data-bmr-poison]");
  assert.equal(await poison.inputValue(), "");
  assert.equal(await confirm.isDisabled(), true);
  await poison.selectOption("5");
  assert.equal(await confirm.isDisabled(), false);
  await select.selectOption("2");
  assert.equal(await poison.count(), 0, "a dead replacement leaves no poison choice");
  assert.equal(await confirm.isDisabled(), false);
  await overflow();
  await confirm.click();
  await settled();
  const mixed = await page.evaluate(async () => {
    const { state } = (await window.PG_MODULES()).store;
    return {
      mayorAlive: state.players["1"].alive,
      minionAlive: state.players["6"].alive,
      nightDeaths: state.deaths.filter((death) => death.phase === "night" && death.number === 2)
        .length,
      completed: state.night.queue.find((step) => step.roleId === "vigormortis")?.done,
    };
  });
  assert.deepEqual(mixed, { mayorAlive: true, minionAlive: true, nightDeaths: 0, completed: true });
}

// Imp r3116: "If the Imp killed themself at night, choose an alive Minion [...]
// Wake the new Imp". The heir is the night's question until the host answers:
// the dock and the table show it at once and offer no control of the step
// that waits behind it.
async function heirQuestionLeadsTheNight() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedImpHeirNight2("fortuneteller");
  await settled();
  await route("/table");
  const current = () =>
    page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      const step = engine.currentStep(store.state);
      if (!step) return null;
      return step.system ? step.system : step.roleId + ":" + step.actorId;
    });
  for (const targetId of ["9", "10"]) {
    await page.locator(`[data-target][data-id="${targetId}"]`).click();
    await completeStep();
    await settled();
  }
  assert.equal(
    await current(),
    "fortuneteller:3",
    "the engine's next step is the Fortune Teller's",
  );

  const heirLabel = /Choose the Demon heir|Выберите наследника Демона|Demonun varisini seç/;
  assert.match(await page.locator("[data-dock-step]").innerText(), heirLabel);
  assert.match(await page.locator("[data-hub-step]").innerText(), heirLabel);
  assert.deepEqual(
    await page
      .locator("[data-dock-heir] [data-heir]")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-id"))),
    ["8", "9"],
    "the dock offers both Minions",
  );
  for (const act of ["complete", "skip", "reset-step", "end-night"]) {
    assert.equal(
      await page.locator(`[data-table-dock] [data-act="${act}"]`).count(),
      0,
      `the dock offers no ${act} while the heir is unnamed`,
    );
  }
  assert.equal(
    await page.locator("[data-target]").count(),
    0,
    "no seat is a target of the Fortune Teller",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "heir-question-dock-390.png") });
  // A seat tap opens the player's correction, as on a step without targets,
  // and chooses no target for the Fortune Teller.
  await page.locator('[data-seat-open="4"]').click();
  await page.waitForSelector('[data-correct="player"]');
  assert.equal(
    await page.locator('[data-correct="player"]').inputValue(),
    "4",
    "the seat tap opens that player's correction",
  );
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-correct="player"]', { state: "detached" });

  await page.locator('[data-dock-heir] [data-heir][data-id="8"]').click();
  await settled();
  assert.equal(await current(), "demonchange", "the named heir is woken next");
  assert.equal(await page.locator("[data-dock-heir]").count(), 0);
  assert.equal(await page.locator('[data-table-dock] [data-act="complete"]').count(), 1);
  const roles = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return { heir: store.state.players["8"].roleId, other: store.state.players["9"].roleId };
  });
  assert.deepEqual(roles, { heir: "imp", other: "scarletwoman" });

  // The wake done, the Fortune Teller's step opens with no target chosen.
  await completeStep();
  await settled();
  assert.equal(await current(), "fortuneteller:3");
  assert.equal(
    await page.locator('[data-target][aria-pressed="true"]').count(),
    0,
    "the earlier seat tap chose no target",
  );
}

// Imp r3116: the heir comes first even in a step sheet that was open when
// another window recorded the Imp's self-kill. The sheet adopts the saved game
// and asks only for the heir; it offers no control of the step behind it.
async function heirQuestionLeadsAnOpenSheet() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedImpHeirNight2("fortuneteller");
  await settled();
  await route("/table");
  // The sheet can only open once the step has its targets (issue #311).
  await page.locator('[data-target][data-id="1"]').click();
  await page.locator('[data-target][data-id="2"]').click();
  await page.locator('[data-table-dock] [data-act="complete"]').click();
  await page.waitForSelector('[data-act="step-confirm"]');

  const other = await context.newPage();
  await other.goto(url);
  await other.evaluate(() => {
    history.pushState(null, "", "/pocket/table");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await other.waitForSelector(".host");
  const recorded = await other.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    const statuses: string[] = [];
    for (const targetId of ["9", "10"]) {
      const step = engine.currentStep(store.state);
      if (!step) return { statuses, pending: false };
      statuses.push(
        store.dispatch({
          type: "completeNightStep",
          payload: { key: step.key, targetIds: [targetId] },
        }).status,
      );
    }
    return { statuses, pending: Boolean(engine.demonChangePending(store.state)) };
  });
  await other.close();
  assert.deepEqual(recorded, { statuses: ["allowed", "allowed"], pending: true });

  // The host's window adopts the other window's save with the sheet open.
  await page.waitForFunction(async () => {
    const { engine, store } = await window.PG_MODULES();
    return Boolean(engine.demonChangePending(store.state));
  });
  await page.waitForSelector('[role="dialog"] [data-heir]');
  assert.deepEqual(
    await page
      .locator('[role="dialog"] [data-heir]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-id"))),
    ["8", "9"],
    "the open sheet offers both Minions",
  );
  for (const act of ["step-skip", "step-confirm"]) {
    assert.equal(
      await page.locator(`[data-act="${act}"]`).count(),
      0,
      `the open sheet offers no ${act} while the heir is unnamed`,
    );
  }
  await overflow();
  await page.screenshot({ path: join(screenshots, "heir-question-sheet-390.png") });

  await page.locator('[role="dialog"] [data-heir][data-id="8"]').click();
  await page.waitForFunction(async () => {
    const { store } = await window.PG_MODULES();
    return store.state.players["8"].roleId === "imp";
  });
  // The sheet goes on with the new Imp's wake; close it for the next check.
  await page.waitForSelector('[data-act="step-confirm"]');
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-act="step-confirm"]', { state: "detached" });
}

// Chef r2510, Example 4: beside a Spy the Chef's count is one the Storyteller
// picks among the registrations. It is a registration, not false information.
async function chefRegistrationIsLabelled() {
  await page.setViewportSize({ width: 390, height: 844 });
  const result = await page.evaluate(async () => {
    const { model, engine, store } = await window.PG_MODULES();
    const assignment: Record<string, string> = {
      1: "chef",
      2: "spy",
      3: "imp",
      4: "empath",
      5: "soldier",
    };
    const game = model.createGame(5);
    Object.keys(assignment).forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 5;
    game.setup.roles = Object.values(assignment);
    game.setup.bluffs = [];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) return start;
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "chef")
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true, step: engine.currentStep(game)?.roleId };
  });
  assert.deepEqual(result, { ok: true, step: "chef" });
  await settled();
  await route("/table");
  await page.locator('[data-act="complete"]').click();
  const select = page.locator("select[data-given]");
  await select.waitFor();
  // The label is upper-cased by CSS; read its text, not its rendering.
  const label = (
    (await page.locator("label:has(select[data-given]) > .label").textContent()) ?? ""
  ).trim();
  assert.match(
    label,
    /^(Registration|Регистрация|Qeydəalma)$/,
    "the Chef's count is a registration",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "chef-registration-label-390.png") });
  await page.keyboard.press("Escape");
}

// Pit-Hag r2998: "If a Demon is made, deaths tonight are arbitrary." The death
// control must appear after the host drafts a not-in-play Demon, and the
// outcome must land a real death that the journal replays and undo returns.
async function pithagArbitraryDeathReachable() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const roles = [
      "clockmaker",
      "dreamer",
      "artist",
      "juggler",
      "sweetheart",
      "klutz",
      "barber",
      "pithag",
      "fanggu",
    ];
    const game = model.createGame(roles.length);
    game.scriptId = "snv";
    game.script = {
      ...game.script,
      id: "snv",
      name: "Sects & Violets",
      edition: "snv",
      roles: [...rules.SNV_ALL],
    };
    game.setup.count = roles.length;
    game.setup.roles = [...roles];
    game.setup.bluffs = ["sage", "oracle", "savant"];
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    const assignment = Object.fromEntries(game.order.map((id, index) => [id, roles[index]]));
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    if (!engine.startNight(game).ok) return { ok: false, error: "night 1 did not start" };
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const endedNight = engine.endNight(game);
    if (!endedNight.ok) return { ok: false, step: "night 1", endedNight };
    const endedDay = engine.endDay(game);
    if (!endedDay.ok) return { ok: false, step: "day 1", endedDay };
    if (!engine.startNight(game).ok) return { ok: false, error: "night 2 did not start" };
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "pithag") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    if (engine.currentStep(game)?.roleId !== "pithag") {
      return {
        ok: false,
        error: "the Pit-Hag does not wake",
        queue: game.night.queue.map((s) => s.roleId),
      };
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");

  await page.locator('[data-target][data-id="1"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  await page.locator("[data-bmr-role]").waitFor();
  // A character already in play is a legal no-op and must not expose deaths.
  await page.locator("[data-bmr-role]").selectOption("clockmaker");
  await settled();
  assert.equal(
    await page.locator('[data-bmr-decision="marking"]').count(),
    0,
    "an in-play character exposes no arbitrary death",
  );
  const refused = await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    const step = store.state.night.queue.find((candidate) => candidate.roleId === "pithag")!;
    const preview = engine.previewCommand(store.state, {
      id: "browser-pithag-in-play",
      type: "completeNightStep",
      payload: { key: step.key, targetIds: ["1"], roleId: "clockmaker", deathIds: ["2"] },
    });
    return {
      status: preview.status,
      errorCode: "errorCode" in preview ? (preview.errorCode ?? null) : null,
    };
  });
  assert.deepEqual(
    refused,
    { status: "rejected", errorCode: "error.51" },
    "an arbitrary death without a created Demon is refused",
  );

  await page.locator("[data-bmr-role]").selectOption("nodashii");
  await settled();
  assert.equal(
    await page.locator('[data-bmr-decision="marking"]').count(),
    1,
    "a drafted not-in-play Demon exposes the death control",
  );
  await page.locator('[data-bmr-death][data-id="2"]').click();
  await settled();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();

  const after = await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    const { state } = store;
    return {
      roleId: state.players["1"].roleId,
      victimAlive: state.players["2"].alive,
      deaths: state.deaths.map((death) => death.playerId),
      current: engine.currentStep(state)?.roleId ?? null,
      currentSystem: engine.currentStep(state)?.system ?? null,
      currentActor: engine.currentStep(state)?.actorId ?? null,
      journal: state.journal.entries.length,
    };
  });
  assert.deepEqual(
    after,
    {
      roleId: "nodashii",
      victimAlive: false,
      deaths: ["2"],
      current: null,
      currentSystem: "rolechange",
      currentActor: "1",
      journal: 1,
    },
    "the created Demon and the arbitrary death are applied together, and the new Demon sees the reveal first",
  );
  const lifecycle = await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    const journal = structuredClone(store.state.journal);
    const replayed = engine.replay(journal);
    const same =
      replayed.ok &&
      JSON.stringify(engine.canonicalState(replayed.state)) ===
        JSON.stringify(engine.canonicalState(store.state));
    const undone = store.undo();
    const afterUndo = {
      roleId: store.state.players["1"].roleId,
      victimAlive: store.state.players["2"].alive,
    };
    const redone = store.redo();
    const afterRedo = {
      roleId: store.state.players["1"].roleId,
      victimAlive: store.state.players["2"].alive,
    };
    return { same, undone, afterUndo, redone, afterRedo };
  });
  assert.deepEqual(
    lifecycle,
    {
      same: true,
      undone: true,
      afterUndo: { roleId: "clockmaker", victimAlive: true },
      redone: true,
      afterRedo: { roleId: "nodashii", victimAlive: false },
    },
    "the Pit-Hag outcome replays and undo and redo restore both seats",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "pithag-arbitrary-death-390.png") });
}

// Tinker r1782: "You might die at any time." The first night has a Tinker step,
// the host marks the death there, and a protected Tinker cannot die from it.
async function tinkerFirstNightDeathReachable() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seed = (protectedByTeaLady: boolean) =>
    page.evaluate(async (protectedByTeaLady) => {
      const { model, engine, store, rules } = await window.PG_MODULES();
      const roles = protectedByTeaLady
        ? ["tinker", "tealady", "chambermaid", "courtier", "gossip", "fool", "assassin", "po"]
        : ["tinker", "chambermaid", "courtier", "gossip", "fool", "sailor", "assassin", "po"];
      const game = model.createGame(roles.length);
      game.scriptId = "bmr";
      game.script = {
        ...game.script,
        id: "bmr",
        name: "Bad Moon Rising",
        edition: "bmr",
        roles: [...rules.BMR_ALL],
      };
      game.setup.count = roles.length;
      game.setup.roles = [...roles];
      game.setup.bluffs = ["innkeeper", "grandmother", "minstrel"];
      game.order.forEach((id) => {
        game.players[id].name = "Player " + id;
        game.players[id].claimed = true;
      });
      const assignment = Object.fromEntries(game.order.map((id, index) => [id, roles[index]]));
      const dealt = engine.dealGame(game, { assignment });
      if (!dealt.ok) return dealt;
      engine.autoSecrets(game);
      game.phase = "seat";
      if (!engine.startNight(game).ok) return { ok: false, error: "night 1 did not start" };
      while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "tinker") {
        window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
      }
      if (engine.currentStep(game)?.roleId !== "tinker") {
        return { ok: false, error: "the Tinker has no first-night step", night: game.night.number };
      }
      const errors = model.validateState(game);
      if (errors.length) return { ok: false, errors };
      store.replaceState(game);
      dispatchEvent(new PopStateEvent("popstate"));
      return { ok: true };
    }, protectedByTeaLady);
  const read = () =>
    page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      const { state } = store;
      const step = state.night.queue.find((candidate) => candidate.roleId === "tinker");
      return {
        night: state.night.number,
        current: engine.currentStep(state)?.roleId ?? null,
        alive: state.players["1"].alive,
        done: step?.done ?? false,
        deaths: state.deaths.map((death) => death.playerId),
        prevented: state.log.some((entry) => entry.consequence === "prevented"),
        winner: state.winner ? state.winner.reason : null,
      };
    });
  const replay = () =>
    page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      const replayed = engine.replay(structuredClone(store.state.journal));
      return {
        ok: replayed.ok,
        same:
          replayed.ok &&
          JSON.stringify(engine.canonicalState(replayed.state)) ===
            JSON.stringify(engine.canonicalState(store.state)),
      };
    });
  const reloadTable = async () => {
    await page.reload();
    await page.waitForSelector(".host");
    await page.waitForFunction(() => document.body.dataset.route === "table");
    await settled();
  };

  const sober = await seed(false);
  assert.equal(sober.ok, true, JSON.stringify(sober));
  await settled();
  await route("/table");
  assert.deepEqual(
    await read(),
    {
      night: 1,
      current: "tinker",
      alive: true,
      done: false,
      deaths: [],
      prevented: false,
      winner: null,
    },
    "night 1 opens on the Tinker's step",
  );
  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-act="step-confirm"]');
  await page.locator('[data-tinker-decision="die"]').click();
  await settled();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  assert.deepEqual(
    await read(),
    {
      night: 1,
      current: null,
      alive: false,
      done: true,
      deaths: ["1"],
      prevented: false,
      winner: null,
    },
    "the first-night Tinker dies and the step advances",
  );
  const applied = await read();
  assert.deepEqual(await replay(), { ok: true, same: true }, "the Tinker journal replays");
  assert.equal(
    await page.evaluate(async () => (await window.PG_MODULES()).store.undo()),
    true,
    "the Tinker death is undoable",
  );
  assert.deepEqual(
    await read(),
    {
      night: 1,
      current: "tinker",
      alive: true,
      done: false,
      deaths: [],
      prevented: false,
      winner: null,
    },
    "undo restores the Tinker and reopens the step",
  );
  assert.equal(
    await page.evaluate(async () => (await window.PG_MODULES()).store.redo()),
    true,
    "the Tinker death is redoable",
  );
  assert.deepEqual(await read(), applied, "redo restores the Tinker death");
  await reloadTable();
  assert.deepEqual(await read(), applied, "the first-night Tinker death survives reload");
  assert.deepEqual(await replay(), { ok: true, same: true }, "the saved Tinker journal replays");
  await overflow();

  const protectedSeed = await seed(true);
  assert.equal(protectedSeed.ok, true, JSON.stringify(protectedSeed));
  await settled();
  await route("/table");
  assert.equal((await read()).current, "tinker");
  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-act="step-confirm"]');
  await page.locator('[data-tinker-decision="die"]').click();
  await settled();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  assert.deepEqual(
    await read(),
    {
      night: 1,
      current: null,
      alive: true,
      done: true,
      deaths: [],
      prevented: true,
      winner: null,
    },
    "the Tea Lady protects the Tinker from the first-night ability death",
  );
  await page.screenshot({ path: join(screenshots, "tinker-first-night-390.png") });
}

// Dreamer r2904 and Sage r3009 record host-shown pairs in the journal. The
// full history stays inspectable after the preview limit, and reload keeps it.
async function journalInformationPairsInspectable() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const roles = [
      "dreamer",
      "clockmaker",
      "sage",
      "artist",
      "sweetheart",
      "klutz",
      "witch",
      "fanggu",
    ];
    const game = model.createGame(roles.length);
    game.scriptId = "snv";
    game.script = {
      ...game.script,
      id: "snv",
      name: "Sects & Violets",
      edition: "snv",
      roles: [...rules.SNV_ALL],
    };
    game.setup.count = roles.length;
    game.setup.roles = [...roles];
    game.setup.bluffs = ["oracle", "savant", "mutant"];
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    const assignment = Object.fromEntries(game.order.map((id, index) => [id, roles[index]]));
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    if (!engine.startNight(game).ok) return { ok: false, error: "night 1 did not start" };

    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "dreamer") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const dreamerStep = engine.currentStep(game);
    if (!dreamerStep) return { ok: false, error: "the Dreamer does not wake" };
    const dreamerInfo = engine.infoForStep(game, dreamerStep, { targetIds: ["2"] });
    if (
      !dreamerInfo.needsChoice ||
      !Array.isArray(dreamerInfo.options) ||
      !dreamerInfo.options.length
    )
      return { ok: false, error: "the Dreamer has no pair to show" };
    const dreamerPair = String(dreamerInfo.options[0]).split("|");
    const dreamerBase = structuredClone(game);
    delete (dreamerBase as Partial<typeof dreamerBase>).journal;
    dreamerBase.applied = {};
    game.journal = { base: dreamerBase, entries: [] };
    game.applied = {};
    const dreamerResult = engine.applyCommand(game, {
      id: "journal-dreamer-pair",
      type: "completeNightStep",
      payload: {
        key: dreamerStep.key,
        targetIds: ["2"],
        given: { kind: dreamerInfo.kind, pair: dreamerPair },
      },
    });
    if (dreamerResult.status !== "allowed") return { ok: false, dreamerResult };
    const dreamerReplay = engine.replay(game.journal);
    const dreamerReplayedPair = dreamerReplay.ok
      ? dreamerReplay.state.log.filter((entry) => entry.case === "information-pair").length
      : -1;

    // Sage r3009: the Demon killed the Sage, so the host records the pair the
    // dead Sage is shown. The kill is a direct engine call in this fixture; the
    // answer still goes through the command boundary and its own journal base.
    game.night.number = 2;
    const death = engine.kill(
      game,
      "3",
      "ability",
      { phase: "night", number: 2 },
      { demon: true, ability: "fanggu" },
    );
    if (!death) return { ok: false, error: "the Sage did not die" };
    engine.appendConditionalSteps(game);
    const sageStep = game.night.queue.find(
      (candidate) => candidate.roleId === "sage" && !candidate.done && !candidate.skipped,
    );
    if (!sageStep) return { ok: false, error: "the dead Sage has no step" };
    const sageInfo = engine.infoForStep(game, sageStep);
    if (!sageInfo.needsChoice || !Array.isArray(sageInfo.options) || !sageInfo.options.length)
      return { ok: false, error: "the Sage has no pair to show" };
    const sagePair = String(sageInfo.options[0]).split("|");
    const sageBase = structuredClone(game);
    delete (sageBase as Partial<typeof sageBase>).journal;
    sageBase.applied = {};
    game.journal = { base: sageBase, entries: [] };
    game.applied = {};
    const sageResult = engine.applyCommand(game, {
      id: "journal-sage-pair",
      type: "completeNightStep",
      payload: { key: sageStep.key, given: { kind: sageInfo.kind, pair: sagePair } },
    });
    if (sageResult.status !== "allowed") return { ok: false, sageResult };
    const sageReplay = engine.replay(game.journal);
    const sageReplayedPair = sageReplay.ok
      ? sageReplay.state.log.filter((entry) => entry.case === "information-pair").length
      : -1;

    // Push both answers beyond the eight-line preview with ordinary journal
    // lines, using the same log writer the engine uses.
    const ports = {
      clock: { now: () => new Date().toISOString() },
      rng: { next: () => 0.5 },
      idFactory: { suffix: (length: number) => "f".repeat(length) },
    };
    for (let index = 0; index < 12; index += 1) {
      engine.addLog(
        game,
        { secret: true, kind: "game", title: "Journal filler " + index, detail: "Filler." },
        ports,
      );
    }
    const pairIndexes = game.log
      .map((entry, index) => (entry.case === "information-pair" ? index : -1))
      .filter((index) => index >= 0);
    const hidden =
      pairIndexes.length >= 2 && pairIndexes.every((index) => game.log.length - index > 8);
    const sageLabel = sagePair.map((id) => game.players[id].name).join(" / ");
    const publicView = JSON.stringify(model.publicGameView(game));
    const pairHiddenInPublic =
      !publicView.includes(dreamerPair.join("|")) && !publicView.includes(sagePair.join("|"));
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return {
      ok: true,
      hidden,
      sageLabel,
      dreamerReplayedPair,
      sageReplayedPair,
      pairHiddenInPublic,
    };
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  const result = seeded as {
    hidden: boolean;
    pairHiddenInPublic: boolean;
    dreamerReplayedPair: number;
    sageReplayedPair: number;
    sageLabel: string;
  };
  await settled();
  await route("/table");
  assert.equal(result.hidden, true, "both answers are older than the preview window");
  assert.equal(result.pairHiddenInPublic, true, "the public projection omits both pairs");
  assert.equal(result.dreamerReplayedPair, 1, "the Dreamer pair survives replay");
  assert.equal(result.sageReplayedPair, 2, "the Sage pair survives replay");

  await openTableMenu();
  assert.equal(await page.locator("[data-log]").count(), 1, "the journal panel is present");
  const pairEntries = page.locator('[data-entry-case="information-pair"]');
  assert.equal(await pairEntries.count(), 0, "the preview hides both historical pairs");
  const toggle = page.locator("[data-log-toggle]");
  assert.equal(await toggle.count(), 1, "the journal offers the full history");
  await toggle.click();
  await settled();
  assert.equal(await pairEntries.count(), 2, "both historical pairs are inspectable");
  const pairTexts = await pairEntries.allTextContents();
  assert.ok(
    pairTexts.some((text: string) => text.includes(result.sageLabel)),
    "the Sage pair names the two players it was shown",
  );
  await overflow();

  await page.reload();
  await page.waitForFunction(() => document.body.dataset.route === "table");
  await settled();
  await openTableMenu();
  await page.locator("[data-log-toggle]").click();
  await settled();
  assert.equal(await pairEntries.count(), 2, "both pairs survive reload");
  await page.screenshot({ path: join(screenshots, "journal-pairs-390.png") });
  await page.keyboard.press("Escape");
  await settled();
}

// Dreamer r2904: the pair is chosen on /table, recorded as a secret host choice
// and survives reload and replay. The capability declares the pools; the host
// still picks the two characters.
async function dreamerInformationPairThroughTable() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const roles = [
      "dreamer",
      "clockmaker",
      "sage",
      "artist",
      "sweetheart",
      "klutz",
      "witch",
      "fanggu",
    ];
    const game = model.createGame(roles.length);
    game.scriptId = "snv";
    game.script = {
      ...game.script,
      id: "snv",
      name: "Sects & Violets",
      edition: "snv",
      roles: [...rules.SNV_ALL],
    };
    game.setup.count = roles.length;
    game.setup.roles = [...roles];
    game.setup.bluffs = ["oracle", "savant", "mutant"];
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    const assignment = Object.fromEntries(game.order.map((id, index) => [id, roles[index]]));
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    if (!engine.startNight(game).ok) return { ok: false, error: "night 1 did not start" };
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "dreamer") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    if (engine.currentStep(game)?.roleId !== "dreamer") {
      return { ok: false, error: "the Dreamer does not wake" };
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true, target: "2" };
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");

  await page.locator('[data-target][data-id="2"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  const select = page.locator('select[data-given][data-given-kind="pair"]');
  await select.waitFor();
  const pair = await select.locator("option").evaluateAll((options) => {
    const values = options
      .map((option) => (option as HTMLOptionElement).value)
      .filter((value) => value.includes("|"));
    return values[0] ?? "";
  });
  assert.match(pair, /^[a-z]+\|[a-z]+$/, "the Dreamer offers a legal good|evil pair");
  await select.selectOption(pair);
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  await page.waitForFunction(
    async () => {
      const { store } = await window.PG_MODULES();
      const step = store.state.night.queue.find((entry) => entry.roleId === "dreamer");
      return step?.given?.kind === "role-pair";
    },
    undefined,
    { timeout: 5000 },
  );

  const applied = await page.evaluate(async () => {
    const { model, engine, store } = await window.PG_MODULES();
    const step = store.state.night.queue.find((entry) => entry.roleId === "dreamer")!;
    const given = step.given as { kind?: string; pair?: string[] } | null;
    const choice = store.state.log.find((entry) => entry.case === "information-pair");
    return {
      given: step.given,
      secret: choice?.secret === true,
      inPublic: JSON.stringify(model.publicGameView(store.state)).includes(
        String(given?.pair?.join("|")),
      ),
      replayed: (() => {
        const result = engine.replay(structuredClone(store.state.journal));
        return (
          result.ok &&
          JSON.stringify(engine.canonicalState(result.state)) ===
            JSON.stringify(engine.canonicalState(store.state))
        );
      })(),
    };
  });
  assert.deepEqual(
    {
      kind: (applied.given as { kind?: string } | null)?.kind,
      pair: (applied.given as { pair?: string[] } | null)?.pair,
      secret: applied.secret,
      inPublic: applied.inPublic,
    },
    { kind: "role-pair", pair: pair.split("|"), secret: true, inPublic: false },
    "the pair is stored, journaled in secret and kept out of the public view",
  );
  assert.equal(applied.replayed, true, "the Dreamer pair replays");

  await openTableMenu();
  const entries = page.locator('[data-entry-case="information-pair"]');
  assert.equal(await entries.count(), 1, "the journal holds the Dreamer pair");
  assert.equal(
    (await entries.first().textContent())?.trim().length ? true : false,
    true,
    "the journal names the pair it recorded",
  );
  await page.keyboard.press("Escape");
  await settled();

  await page.reload();
  await page.waitForFunction(() => document.body.dataset.route === "table");
  await settled();
  const reloaded = await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    const step = store.state.night.queue.find((entry) => entry.roleId === "dreamer")!;
    const result = engine.replay(structuredClone(store.state.journal));
    return {
      given: step.given,
      replayed:
        result.ok &&
        JSON.stringify(engine.canonicalState(result.state)) ===
          JSON.stringify(engine.canonicalState(store.state)),
    };
  });
  assert.deepEqual(
    {
      kind: (reloaded.given as { kind?: string } | null)?.kind,
      pair: (reloaded.given as { pair?: string[] } | null)?.pair,
      replayed: reloaded.replayed,
    },
    { kind: "role-pair", pair: pair.split("|"), replayed: true },
    "the Dreamer pair survives reload and replays",
  );
  await page.screenshot({ path: join(screenshots, "dreamer-pair-390.png") });
}

// Evil Twin r3101: the Storyteller points at each Twin and shows the other's
// token. The record keeps the two players and the characters, stays out of the
// public view and survives reload and replay.
async function evilTwinIntroductionThroughTable() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const roles = [
      "clockmaker",
      "dreamer",
      "sage",
      "artist",
      "sweetheart",
      "klutz",
      "eviltwin",
      "fanggu",
    ];
    const game = model.createGame(roles.length);
    game.scriptId = "snv";
    game.script = {
      ...game.script,
      id: "snv",
      name: "Sects & Violets",
      edition: "snv",
      roles: [...rules.SNV_ALL],
    };
    game.setup.count = roles.length;
    game.setup.roles = [...roles];
    game.setup.bluffs = ["oracle", "savant", "mutant"];
    game.setup.evilTwinGoodId = "clockmaker";
    game.order.forEach((id) => {
      game.players[id].name = "P" + id;
      game.players[id].claimed = true;
    });
    const dealt = engine.dealGame(game, {
      assignment: {
        "1": "clockmaker",
        "2": "dreamer",
        "3": "sage",
        "4": "artist",
        "5": "sweetheart",
        "6": "klutz",
        "7": "fanggu",
        "8": "eviltwin",
      },
    });
    if (!dealt.ok) return dealt;
    game.phase = "seat";
    if (!engine.startNight(game).ok) return { ok: false, error: "night 1 did not start" };
    for (const system of ["minioninfo", "demoninfo"]) {
      const step = game.night.queue.find((entry) => entry.system === system);
      if (!step) return { ok: false, error: system };
      engine.completeStep(game, step.key, {});
    }
    if (engine.currentStep(game)?.roleId !== "eviltwin") {
      return { ok: false, error: "the Evil Twin does not wake" };
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
  await route("/table");

  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="show-info"]').waitFor();
  await page.locator('[data-act="show-info"]').click();
  await page.waitForSelector("[data-player-card-text]");
  const card = await page.locator("[data-player-card-text]").innerText();
  assert.match(card, /P8/, "the card names the Evil Twin");
  assert.match(card, /P1/, "the card names the Good Twin");
  assert.match(card, /Часовщик|Clockmaker/, "the card shows the Good Twin's character");
  await page.locator('[data-act="hide-card"]').click();
  await settled();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  await page.waitForFunction(
    async () => {
      const { store } = await window.PG_MODULES();
      const step = store.state.night.queue.find((entry) => entry.roleId === "eviltwin");
      return Array.isArray((step?.given as { shown?: unknown[] } | null)?.shown);
    },
    undefined,
    { timeout: 5000 },
  );

  const applied = await page.evaluate(async () => {
    const { model, engine, store } = await window.PG_MODULES();
    const step = store.state.night.queue.find((entry) => entry.roleId === "eviltwin")!;
    const given = step.given as { shown?: { playerId: string; roleId: string | null }[] } | null;
    const publicView = JSON.stringify(model.publicGameView(store.state));
    const result = engine.replay(structuredClone(store.state.journal));
    return {
      shown: given?.shown ?? null,
      leaked: ["shown", "eviltwin", "clockmaker"].filter((secret) => publicView.includes(secret)),
      replayed:
        result.ok &&
        JSON.stringify(engine.canonicalState(result.state)) ===
          JSON.stringify(engine.canonicalState(store.state)),
    };
  });
  assert.deepEqual(
    applied.shown,
    [
      { playerId: "8", roleId: "eviltwin" },
      { playerId: "1", roleId: "clockmaker" },
    ],
    "the step records the Evil Twin first and the Good Twin's character second",
  );
  assert.deepEqual(applied.leaked, [], "the introduction stays out of the public view");
  assert.equal(applied.replayed, true, "the Evil Twin introduction replays");

  await page.reload();
  await page.waitForFunction(() => document.body.dataset.route === "table");
  await settled();
  const reloaded = await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    const step = store.state.night.queue.find((entry) => entry.roleId === "eviltwin")!;
    const result = engine.replay(structuredClone(store.state.journal));
    return {
      shown: (step.given as { shown?: unknown[] } | null)?.shown ?? null,
      replayed:
        result.ok &&
        JSON.stringify(engine.canonicalState(result.state)) ===
          JSON.stringify(engine.canonicalState(store.state)),
    };
  });
  assert.deepEqual(
    reloaded,
    {
      shown: [
        { playerId: "8", roleId: "eviltwin" },
        { playerId: "1", roleId: "clockmaker" },
      ],
      replayed: true,
    },
    "the introduction survives reload and replays",
  );
  await page.screenshot({ path: join(screenshots, "evil-twin-introduction-390.png") });
}

async function currentScriptRoleCorrections() {
  for (const { edition, width } of [
    { edition: "bmr", width: 390 },
    { edition: "snv", width: 390 },
    { edition: "bmr", width: 1280 },
    { edition: "snv", width: 1280 },
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await route("/bag");
    const configured = await page.evaluate(async (edition) => {
      const { store, rules } = await window.PG_MODULES();
      const roles =
        edition === "bmr"
          ? ["gambler", "courtier", "fool", "pacifist", "professor", "assassin", "shabaloth"]
          : ["artist", "savant", "seamstress", "dreamer", "oracle", "witch", "vortox"];
      const pool = (edition === "bmr" ? rules.BMR_ALL : rules.SNV_ALL).slice();
      const result = store.dispatch({
        type: "bagUpdate",
        payload: {
          patch: {
            script: { id: edition, name: edition, edition, source: "official", roles: pool },
            count: 7,
            resetRoster: true,
            phase: "setup",
            roles,
            bluffs:
              edition === "bmr"
                ? ["chambermaid", "exorcist", "sailor"]
                : ["clockmaker", "mathematician", "sage"],
            drunkShownId: null,
            lunaticShownId: null,
            evilTwinGoodId: null,
          },
        },
      });
      if (result.status !== "allowed") return result;
      return store.dispatch({
        type: "dealGame",
        payload: {
          options: {
            assignment: Object.fromEntries(roles.map((role, index) => [String(index + 1), role])),
          },
        },
      });
    }, edition);
    assert.equal(configured.status, "allowed", JSON.stringify(configured));
    await route("/table");
    // A service-worker prompt can cover the dock during a long run; this check
    // is about role corrections, so dismiss it the way a host would.
    if (await page.locator("#update-banner").isVisible()) {
      await page
        .waitForFunction(
          () => {
            const banner = document.getElementById("update-banner");
            return !banner || banner.hidden || banner.dataset.state !== "applying";
          },
          { timeout: 7000 },
        )
        .catch(() => {});
      const later = page.locator("#update-later");
      if (await later.isEnabled()) await later.click();
      else
        await page.evaluate(() => {
          const banner = document.getElementById("update-banner");
          if (banner) banner.hidden = true;
        });
    }
    await page.locator('[data-act="roster"]').click();
    await page.locator('[data-roster-player="1"] [data-act="role-card"]').click();
    await page.locator('[data-act="player-correct"]').click();
    await page.locator('[data-correct="kind"]').selectOption("role");
    const expected = await page.evaluate(
      async () => (await window.PG_MODULES()).store.state.script.roles,
    );
    const options = await page
      .locator('[data-correct="role-value"] option')
      .evaluateAll((elements) => elements.map((element) => (element as HTMLOptionElement).value));
    assert.deepEqual(
      options,
      expected,
      `${edition}: correction offers the active script's characters`,
    );
    const corrected = edition === "bmr" ? "chambermaid" : "clockmaker";
    await page.locator('[data-correct="role-value"]').selectOption(corrected);
    await page.locator('[data-correct="reason"]').fill("Correct the recorded character.");
    await overflow();
    await page.screenshot({ path: join(screenshots, `role-correction-${edition}-${width}.png`) });
    await page.locator('[data-act="apply-correction"]').click();
    await page.waitForSelector('[data-correct="kind"]', { state: "detached" });
    await page.reload();
    await page.waitForSelector(".host");
    assert.deepEqual(
      await page.evaluate(async () => {
        const { state } = (await window.PG_MODULES()).store;
        const player = state.players["1"];
        return {
          roleId: player.roleId,
          shownRoleId: player.shownRoleId,
          reason: state.corrections.at(-1)?.reason,
        };
      }),
      { roleId: corrected, shownRoleId: corrected, reason: "Correct the recorded character." },
      `${edition}: the selected correction persists across reload`,
    );
  }
}

async function madnessExecutionFromTable() {
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/bag");
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const game = model.createGame(7);
    game.script = {
      id: "snv",
      name: "Sects & Violets",
      edition: "snv",
      source: "official",
      roles: rules.SNV_ALL.slice(),
    };
    game.scriptId = "snv";
    game.setup.roles = [
      "artist",
      "savant",
      "seamstress",
      "mathematician",
      "oracle",
      "cerenovus",
      "vortox",
    ];
    game.setup.bluffs = ["clockmaker", "sage", "dreamer"];
    const dealt = engine.dealGame(game, {
      assignment: Object.fromEntries(
        game.setup.roles.map((role, index) => [String(index + 1), role]),
      ),
    });
    if (!dealt.ok) return dealt;
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    for (const step of game.night.queue) {
      if (step.roleId === "cerenovus") {
        const completed = engine.completeStep(game, step.key, {
          targetIds: ["2"],
          roleId: "clockmaker",
        });
        if (!completed.ok) return completed;
      } else {
        window.fixtureSkip(engine, game, step.key, "Unrelated wake in the browser fixture");
      }
    }
    const ended = engine.endNight(game);
    if (!ended.ok) return ended;
    return store.replaceState(game);
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await route("/table");
  // The dock counts every entry the sheet holds: the Artist and Savant forms
  // plus the madness review and the abnormal mark.
  assert.match(
    await page.locator('footer [data-act="day-help"]').innerText(),
    /·\s*4\b/,
    "the dock counts the role forms and the host actions the sheet holds",
  );
  await openDayHelp();
  assert.equal(await page.locator("[data-abnormal-panel]").count(), 1);
  const review = page.locator('[data-madness-player="2"]');
  await review
    .locator('[data-madness-reason="2"]')
    .fill("The player did not try to convince the group.");
  await review.locator('[data-madness-action="execute"]').click();
  await page.waitForFunction(
    async () => !(await window.PG_MODULES()).store.state.players["2"].alive,
  );
  const execution = await page.evaluate(async () => {
    const { state } = (await window.PG_MODULES()).store;
    const command = state.journal.entries.findLast((entry) => entry.type === "madnessPenalty");
    return {
      commandAt: command?.at,
      deathAt: state.deaths.findLast((death) => death.playerId === "2")?.at,
      executionAt: state.day.execution?.at,
      executedPlayer: state.day.execution?.playerId,
    };
  });
  assert.equal(execution.executedPlayer, "2", "the host's madness decision executes its target");
  assert.ok(execution.commandAt);
  assert.equal(execution.deathAt, execution.commandAt, "madness death uses the command timestamp");
  assert.equal(
    execution.executionAt,
    execution.commandAt,
    "madness execution uses the command timestamp",
  );
  // #589: the abnormal ability mark is a host action of the same sheet.
  await page.locator("[data-abnormal-player]").selectOption("3");
  await page.locator("[data-abnormal-reason]").fill("The Clockmaker's information was false.");
  await page.locator('[data-act="record-abnormal"]').click();
  await page.waitForFunction(
    async () => ((await window.PG_MODULES()).store.state.abnormal || []).length === 1,
  );
  const abnormal = await page.evaluate(async () => {
    const { state } = (await window.PG_MODULES()).store;
    return {
      mark: state.abnormal?.[0]?.playerId,
      reason: state.abnormal?.[0]?.reason,
      logged: state.log.some((entry) => entry.title === "Отметка аномальной способности"),
    };
  });
  assert.deepEqual(
    abnormal,
    { mark: "3", reason: "The Clockmaker's information was false.", logged: true },
    "the abnormal mark is recorded from the day-help sheet and read back from the state",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "madness-execution-390.png") });
  await page.keyboard.press("Escape");
}

// #592: the abnormal ledger has exactly one consumer, the Mathematician's
// wake. A standard Sects & Violets script that names the Pit-Hag, the
// Philosopher and the Professor still offers no mark while nobody holds the
// ability; a living holder offers it.
async function seedSnvDayTable({
  mathematician = false,
  sweetheart = false,
  borrowedAbility,
  waitToBorrow = false,
}: {
  mathematician?: boolean;
  sweetheart?: boolean;
  borrowedAbility?: "savant" | "juggler";
  waitToBorrow?: boolean;
} = {}) {
  const seeded = await page.evaluate(
    async ({ mathematician, sweetheart, borrowedAbility, waitToBorrow }) => {
      const { model, engine, store, rules } = await window.PG_MODULES();
      const game = model.createGame(10);
      game.script = {
        id: "snv",
        name: "Sects & Violets",
        edition: "snv",
        source: "official",
        roles: rules.SNV_ALL.slice(),
      };
      game.scriptId = "snv";
      game.setup.roles = [
        "clockmaker",
        "dreamer",
        "savant",
        "oracle",
        "sage",
        "artist",
        "mutant",
        "cerenovus",
        "pithag",
        "fanggu",
      ];
      if (mathematician) game.setup.roles[5] = "mathematician";
      if (borrowedAbility) {
        game.setup.roles[2] = borrowedAbility;
        game.setup.roles[5] = "philosopher";
      }
      // Keep the Mutant's separate daily madness review out of the multi-day fixture.
      if (waitToBorrow) game.setup.roles[6] = "klutz";
      if (sweetheart) game.setup.roles[6] = "sweetheart";
      game.setup.bluffs = [sweetheart ? "mutant" : "sweetheart", "barber", "seamstress"];
      const dealt = engine.dealGame(game, {
        assignment: Object.fromEntries(
          game.setup.roles.map((role, index) => [String(index + 1), role]),
        ),
      });
      if (!dealt.ok) return dealt;
      game.order.forEach((id) => {
        game.players[id].name = "Player " + id;
        game.players[id].claimed = true;
      });
      game.phase = "seat";
      const started = engine.startNight(game);
      if (!started.ok) return started;
      for (let step = engine.currentStep(game); step; step = engine.currentStep(game)) {
        if (step.roleId === "philosopher" && borrowedAbility) {
          const borrowed = engine.completeStep(
            game,
            step.key,
            waitToBorrow ? {} : { roleId: borrowedAbility },
          );
          if (!borrowed.ok) return borrowed;
        } else {
          window.fixtureSkip(engine, game, step.key, "Unrelated wake in the browser fixture");
        }
      }
      const ended = engine.endNight(game);
      if (!ended.ok) return ended;
      const errors = model.validateState(game);
      if (errors.length) return { ok: false, errors };
      return store.replaceState(game);
    },
    { mathematician, sweetheart, borrowedAbility, waitToBorrow },
  );
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await settled();
}

async function savantVisitsFromTable() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedSnvDayTable({ borrowedAbility: "savant" });
  await route("/table");
  const publicView = () =>
    page.evaluate(async () => {
      const { model, store } = await window.PG_MODULES();
      return model.publicGameView(store.state);
    });
  const before = await publicView();
  await openDayHelp();
  assert.equal(await page.locator("[data-savant-panel]").count(), 2, "each holder may visit today");
  await overflow();

  // Seat 6 borrowed the ability. The original Savant in seat 3 is drunk.
  // Visit in reverse seat order to prove the Storyteller may choose either.
  const visits = [
    { day: 1, playerId: "6", statements: ["Private violet", "Private amber"], truth: "second" },
    { day: 1, playerId: "3", statements: ["Private jade", "Private copper"], truth: "both" },
  ] as const;
  const nativeDraft = page.locator('[data-savant-panel="3"] [data-savant-first]');
  await nativeDraft.fill(visits[1].statements[0]);
  for (const visit of visits) {
    const panel = page.locator(`[data-savant-panel="${visit.playerId}"]`);
    assert.match(
      await panel.locator(".label").innerText(),
      new RegExp("Player " + visit.playerId, "i"),
    );
    const options = await panel
      .locator("[data-savant-truth] option")
      .evaluateAll((nodes) => nodes.map((node) => (node as HTMLOptionElement).value));
    assert.deepEqual(
      options,
      visit.playerId === "6" ? ["first", "second"] : ["first", "second", "both", "neither"],
    );
    if (visit.playerId === "6") {
      assert.equal(await panel.locator("[data-savant-first]").inputValue(), "");
      await panel.locator("[data-savant-first]").fill(visit.statements[0]);
    } else {
      assert.equal(
        await nativeDraft.inputValue(),
        visit.statements[0],
        "the other holder keeps their draft",
      );
    }
    await panel.locator("[data-savant-second]").fill(visit.statements[1]);
    await panel.locator("[data-savant-truth]").selectOption(visit.truth);
    await panel.locator('[data-act="savant-visit"]').click();
    await panel.waitFor({ state: "detached" });
  }

  await page.reload();
  await page.waitForSelector(".host");
  assert.deepEqual(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.savantVisits),
    visits,
    "both visits survive reload with their holder, statements and truth pattern",
  );
  assert.deepEqual(await publicView(), before);
  for (const where of ["/seat", "/player"]) {
    await route(where);
    const text = await page.locator("body").innerText();
    for (const visit of visits) {
      for (const statement of visit.statements) assert.equal(text.includes(statement), false);
    }
  }
}

async function jugglerGuessesFromTable() {
  await page.setViewportSize({ width: 390, height: 844 });
  const panelFor = (id: string) => page.locator('[data-juggler-panel="' + id + '"]');
  const playerScreens = async () => {
    const screens = [];
    for (const path of ["/seat", "/player"]) {
      await route(path);
      screens.push(await page.locator("#screen").innerText());
    }
    return screens;
  };
  for (const order of [
    ["3", "6"],
    ["6", "3"],
  ]) {
    await seedSnvDayTable({ borrowedAbility: "juggler" });
    const before = await playerScreens();
    await route("/table");
    await openDayHelp();
    assert.equal(await page.locator("[data-juggler-target]").count(), 2, "each holder can guess");
    await overflow();

    await panelFor("3").locator("[data-juggler-target]").selectOption("2");
    await panelFor("3").locator("[data-juggler-role]").selectOption("dreamer");
    assert.equal(await panelFor("6").locator("[data-juggler-target]").inputValue(), "");
    assert.equal(await panelFor("6").locator("[data-juggler-role]").inputValue(), "");

    // The native Juggler makes no guesses. The Philosopher guesses the
    // Clockmaker correctly five times. Both orders must produce the same ledgers.
    for (const holderId of order) {
      const panel = panelFor(holderId);
      assert.match(await panel.innerText(), new RegExp("Player " + holderId, "i"));
      const zero = panel.locator('[data-act="juggler-none"]');
      if (holderId === "3") {
        await zero.click();
        assert.equal(await zero.isDisabled(), true);
        continue;
      }
      const target = panel.locator("[data-juggler-target]");
      const role = panel.locator("[data-juggler-role]");
      const add = panel.locator('[data-act="juggler-guess"]');
      await role.selectOption("clockmaker");
      for (let count = 1; count <= 5; count++) {
        await target.selectOption("1");
        await add.click();
        assert.match(
          await panel.locator("[data-juggler-count]").innerText(),
          new RegExp(count + " / 5"),
        );
      }
      await target.selectOption("1");
      assert.equal(await add.isDisabled(), true, "a sixth guess is unavailable");
    }

    await page.reload();
    await page.waitForSelector(".host");
    const saved = await page.evaluate(async () => (await window.PG_MODULES()).store.state.jugglers);
    assert.deepEqual(saved, {
      "3": { day: 1, holderId: "3", guesses: [], correct: 0 },
      "6": {
        day: 1,
        holderId: "6",
        guesses: Array.from({ length: 5 }, () => ({ playerId: "1", roleId: "clockmaker" })),
        correct: 5,
      },
    });
    assert.deepEqual(
      await playerScreens(),
      before,
      "the private tallies stay off both player screens",
    );
  }
  await seedSnvDayTable({ borrowedAbility: "juggler", waitToBorrow: true });
  await route("/table");
  await openDayHelp();
  const native = panelFor("3");
  await native.locator("[data-juggler-target]").selectOption("1");
  await native.locator("[data-juggler-role]").selectOption("clockmaker");
  await native.locator('[data-act="juggler-guess"]').click();
  await page.keyboard.press("Escape");
  await page.locator('[data-act="end-day"]').click();

  const advanceTo = async (role: string | null) => {
    let current = await stepRole();
    while (current && current !== role) {
      await advanceFixtureStep();
      current = await stepRole();
    }
    assert.equal(current ?? null, role);
  };
  await advanceTo("philosopher");
  await page.locator('[data-act="complete"]').click();
  await page.locator("[data-bmr-role]").selectOption("juggler");
  await page.locator('[data-act="step-confirm"]').click();
  const jugglerWakes = () =>
    page.evaluate(async () =>
      (await window.PG_MODULES()).store.state.night.queue
        .filter((step) => step.roleId === "juggler")
        .map((step) => step.actorId),
    );
  assert.deepEqual(
    await jugglerWakes(),
    ["3"],
    "only the day-one guesser learns a night-two answer",
  );
  await advanceTo("juggler");
  await page.locator('[data-act="complete"]').click();
  await page.locator('select[data-given-kind="number"]').selectOption("2");
  await page.locator('[data-act="step-confirm"]').click();
  await advanceTo(null);
  await page.locator('[data-act="end-night"]').click();

  await openDayHelp();
  assert.equal(await native.count(), 0, "the native Juggler has already heard their answer");
  await panelFor("6").locator('[data-act="juggler-none"]').click();
  await page.keyboard.press("Escape");
  await page.locator('[data-act="end-day"]').click();
  assert.deepEqual(
    await jugglerWakes(),
    ["6"],
    "only the day-two guesser learns a night-three answer",
  );
  await advanceTo("juggler");
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="show-info"]').click();
  assert.match(
    await page.locator("[data-player-card-text]").innerText(),
    /\b0\b/,
    "the borrowed Juggler sees their own zero",
  );
  await page.keyboard.press("Escape");
  await completeStep();
}

async function abnormalLedgerNeedsAWake() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedSnvDayTable();
  await route("/table");
  await openTableMenu();
  const noConsumerSheet = page.locator('[data-menu] [data-act="day-help"]');
  if (await noConsumerSheet.count()) {
    await noConsumerSheet.click();
  }
  assert.equal(
    await page.locator("[data-abnormal-panel]").count(),
    0,
    "a script naming the creators does not offer the abnormal mark without a holder",
  );
  assert.equal(
    await page.locator('[data-act="record-abnormal"]').count(),
    0,
    "the abnormal action is absent too",
  );
  await page.screenshot({ path: join(screenshots, "abnormal-ledger-idle-390.png") });
  await page.keyboard.press("Escape");
  await settled();

  await seedSnvDayTable({ mathematician: true });
  await route("/table");
  await openTableMenu();
  await page.locator('[data-menu] [data-act="day-help"]').click();
  await page.locator("[data-abnormal-panel]").waitFor();
  assert.equal(
    await page.locator('[data-act="record-abnormal"]').count(),
    1,
    "a living Mathematician offers the abnormal mark",
  );
  await page.screenshot({ path: join(screenshots, "abnormal-ledger-holder-390.png") });
  await page.keyboard.press("Escape");
}

async function moonchildAnnouncementDay() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const roles = [
      "moonchild",
      "courtier",
      "sailor",
      "chambermaid",
      "fool",
      "professor",
      "devilsadvocate",
      "po",
    ];
    const game = model.createGame(roles.length);
    game.scriptId = "bmr";
    game.script = {
      ...game.script,
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [...rules.BMR_ALL],
    };
    game.setup.roles = [...roles];
    game.setup.bluffs = ["innkeeper", "gossip", "tinker"];
    const dealt = engine.dealGame(game, {
      assignment: Object.fromEntries(roles.map((role, index) => [String(index + 1), role])),
    });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    for (const step of game.night.queue) {
      if (!step.done && !step.skipped)
        window.fixtureSkip(engine, game, step.key, "Browser fixture");
    }
    const dawn = engine.endNight(game);
    if (!dawn.ok) return dawn;
    return store.replaceState(game);
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await route("/table");
  await page.locator('[data-seat-open="1"]').click();
  await page.waitForSelector("[data-player-sheet]");
  await page.locator('[data-act="player-execute"]').click();
  await executeNow();
  await openDayHelp();
  const sheet = page.locator('[role="dialog"]');
  const choice = sheet.locator("[data-moonchild-target]");
  await choice.selectOption("2");
  await sheet.locator('[data-act="moonchild-choice"]').click();
  await page.waitForFunction(async () => {
    const { state } = (await window.PG_MODULES()).store;
    return state.players["1"].used.moonchildTarget === "2";
  });
  await choice.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
}

async function sweetheartChoiceAtExecution() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedSnvDayTable({ sweetheart: true });
  await route("/table");
  await page.locator('[data-seat-open="7"]').click();
  await page.waitForSelector("[data-player-sheet]");
  await page.locator('[data-act="player-execute"]').click();
  await executeNow();
  const choice = page.locator("[data-day-sweetheart]");
  await choice.waitFor();
  assert.equal(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.phase),
    "day",
  );
  await choice.locator("[data-day-sweetheart-target]").selectOption("10");
  await choice.locator('[data-act="day-sweetheart-choice"]').click();
  await choice.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await page.locator('[data-act="end-day"]').click();
  await page.waitForFunction(async () => {
    const { engine, store } = await window.PG_MODULES();
    return store.state.phase === "night" && engine.isImpaired(store.state, "10");
  });
}

// #216/#222: the four residual Storyteller choices — the Mayor's redirect, the
// Pacifist's survival, a Cerenovus madness execution and a Slayer shot at a
// Recluse that registers as the Demon — must survive a real page reload and
// replay from their journals, and undo/redo must restore them. Every decision
// goes through the production /table controls; only the fixture seeding writes
// the store directly.
type PersistenceState =
  | { mayorAlive: boolean; redirectedVictimAlive: boolean; deaths: string[] }
  | {
      day: number;
      executed: string | null;
      dayEnded: boolean;
      executedAlive: boolean;
      deaths: string[];
    }
  | {
      executed: string | null;
      executedAlive: boolean;
      winner: string | null;
      deaths: string[];
    }
  | {
      shotAlive: boolean;
      slayerUsed: boolean;
      winner: string | null;
      registrations: number;
    };

async function adjudicationPersistence() {
  await page.setViewportSize({ width: 390, height: 844 });

  const read = (choice: "mayor" | "pacifist" | "madness" | "slayer") =>
    page.evaluate(async (choice): Promise<PersistenceState> => {
      const { store } = await window.PG_MODULES();
      const state = store.state;
      if (choice === "mayor")
        return {
          mayorAlive: state.players["1"].alive,
          redirectedVictimAlive: state.players["3"].alive,
          deaths: state.deaths.map((death) => death.playerId),
        };
      if (choice === "pacifist")
        return {
          day: state.day.number,
          executed: state.day.execution?.playerId ?? null,
          dayEnded: state.day.ended,
          executedAlive: state.players["2"].alive,
          deaths: state.deaths.map((death) => death.playerId),
        };
      if (choice === "madness")
        return {
          executed: state.day.execution?.playerId ?? null,
          executedAlive: state.players["2"].alive,
          winner: state.winner?.team ?? null,
          deaths: state.deaths.map((death) => death.playerId),
        };
      return {
        shotAlive: state.players["4"].alive,
        slayerUsed: state.players["1"].used.slayer === true,
        winner: state.winner?.team ?? null,
        registrations: state.log.filter(
          (entry) => entry.case === "registration" && entry.playerId === "4",
        ).length,
      };
    }, choice);

  const replay = () =>
    page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      const replayed = engine.replay(structuredClone(store.state.journal));
      return {
        ok: replayed.ok,
        same:
          replayed.ok &&
          JSON.stringify(engine.canonicalState(replayed.state)) ===
            JSON.stringify(engine.canonicalState(store.state)),
      };
    });

  const reloadTable = async () => {
    await page.reload();
    await page.waitForSelector(".host");
    await page.waitForFunction(() => document.body.dataset.route === "table");
    await settled();
  };

  const assertLifecycle = async (
    choice: "mayor" | "pacifist" | "madness" | "slayer",
    applied: PersistenceState,
    undone: PersistenceState,
    label: string,
  ) => {
    assert.deepEqual(await replay(), { ok: true, same: true }, label + ": the journal replays");
    assert.equal(
      await page.evaluate(async () => (await window.PG_MODULES()).store.undo()),
      true,
      label + ": the decision is undoable",
    );
    assert.deepEqual(await read(choice), undone, label + ": undo restores the state before it");
    assert.equal(
      await page.evaluate(async () => (await window.PG_MODULES()).store.redo()),
      true,
      label + ": the decision is redoable",
    );
    assert.deepEqual(await read(choice), applied, label + ": redo restores the decision");
    await reloadTable();
    assert.deepEqual(await read(choice), applied, label + ": the decision survives a reload");
    assert.deepEqual(
      await replay(),
      { ok: true, same: true },
      label + ": the saved journal replays",
    );
  };

  // Mayor r2995: the redirect is a Storyteller answer, not a seat tap.
  await seedMayorNight2();
  await route("/table");
  await page.locator('[data-target][data-id="2"]').click();
  await settled();
  await completeStep();
  await settled();
  await page.locator('[data-target][data-id="1"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  const redirect = page.locator("select[data-redirect]");
  await redirect.waitFor();
  await redirect.selectOption("3");
  await settled();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  const mayor = await read("mayor");
  assert.deepEqual(
    mayor,
    { mayorAlive: true, redirectedVictimAlive: false, deaths: ["3"] },
    "the Mayor redirect kills Player 3 instead of the Mayor",
  );
  // Undo and redo are host controls, not only store methods.
  const redo = page.locator('[data-act="redo"]');
  assert.equal(await redo.isDisabled(), true, "no redo before an undo");
  await page.locator('[data-act="undo"]').click();
  await settled();
  assert.equal(await redo.isEnabled(), true, "undo opens the redo control");
  assert.deepEqual(
    await read("mayor"),
    { mayorAlive: true, redirectedVictimAlive: true, deaths: [] },
    "the dock undo restores the state before the redirect",
  );
  await redo.click();
  await settled();
  assert.deepEqual(await read("mayor"), mayor, "the dock redo reapplies the redirect");
  await assertLifecycle(
    "mayor",
    mayor,
    { mayorAlive: true, redirectedVictimAlive: true, deaths: [] },
    "Mayor redirect",
  );

  // Pacifist r2096: a living healthy Pacifist lets the executed survive.
  const pacifistSeed = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment = {
      1: "pacifist",
      2: "chambermaid",
      3: "sailor",
      4: "fool",
      5: "exorcist",
      6: "goon",
      7: "assassin",
      8: "po",
    } as Record<string, string>;
    const game = model.createGame(8);
    game.scriptId = "bmr";
    game.script = {
      ...game.script,
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [...rules.BMR_ALL],
    };
    for (const id of Object.keys(assignment)) {
      game.players[id].name = "P" + id;
      game.players[id].claimed = true;
    }
    game.setup.count = 8;
    game.setup.roles = [...new Set(Object.values(assignment))];
    game.setup.bluffs = [...rules.BMR_ALL]
      .filter((id) => !game.setup.roles.includes(id))
      .slice(0, 3);
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    engine.autoSecrets(game);
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const night = engine.endNight(game);
    if (!night.ok) return night;
    return store.replaceState(game);
  });
  assert.equal(pacifistSeed.ok, true, JSON.stringify(pacifistSeed));
  await settled();
  await route("/table");
  await page.keyboard.press("Escape");
  await settled();
  await page.locator('[data-seat-open="2"]').click();
  await page.locator('[data-act="player-execute"]').click();
  const survives = page.locator("[data-table-dock] [data-exec-survives]");
  await survives.waitFor();
  await survives.check();
  await page.locator('[data-table-dock] [data-act="execute"]').click();
  await page.waitForSelector('[data-act="execute-confirm"]');
  await page.locator('[data-act="execute-confirm"]').click();
  await settled();
  const pacifist = await read("pacifist");
  assert.deepEqual(
    pacifist,
    { day: 1, executed: "2", dayEnded: true, executedAlive: true, deaths: [] },
    "the Pacifist's survival prevents the execution's death and closes the day",
  );
  await assertLifecycle(
    "pacifist",
    pacifist,
    { day: 1, executed: null, dayEnded: false, executedAlive: true, deaths: [] },
    "Pacifist survival",
  );

  // Cerenovus r2907: a failed madness is the host's penalty decision.
  const madnessSeed = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const game = model.createGame(7);
    game.script = {
      id: "snv",
      name: "Sects & Violets",
      edition: "snv",
      source: "official",
      roles: rules.SNV_ALL.slice(),
    };
    game.scriptId = "snv";
    game.setup.roles = [
      "artist",
      "savant",
      "seamstress",
      "dreamer",
      "oracle",
      "cerenovus",
      "vortox",
    ];
    game.setup.bluffs = ["clockmaker", "mathematician", "sage"];
    const dealt = engine.dealGame(game, {
      assignment: Object.fromEntries(
        game.setup.roles.map((role, index) => [String(index + 1), role]),
      ),
    });
    if (!dealt.ok) return dealt;
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    for (const step of game.night.queue) {
      if (step.roleId === "cerenovus") {
        const completed = engine.completeStep(game, step.key, {
          targetIds: ["2"],
          roleId: "clockmaker",
        });
        if (!completed.ok) return completed;
      } else {
        window.fixtureSkip(engine, game, step.key, "Unrelated wake in the browser fixture");
      }
    }
    const ended = engine.endNight(game);
    if (!ended.ok) return ended;
    return store.replaceState(game);
  });
  assert.equal(madnessSeed.ok, true, JSON.stringify(madnessSeed));
  await route("/table");
  await openDayHelp();
  const review = page.locator('[data-madness-player="2"]');
  await review
    .locator('[data-madness-reason="2"]')
    .fill("The player did not try to convince the group.");
  await review.locator('[data-madness-action="execute"]').click();
  await page.waitForFunction(
    async () => !(await window.PG_MODULES()).store.state.players["2"].alive,
  );
  const madness = await read("madness");
  assert.deepEqual(
    madness,
    { executed: "2", executedAlive: false, winner: null, deaths: ["2"] },
    "the madness penalty executes its target without ending the game",
  );
  await assertLifecycle(
    "madness",
    madness,
    { executed: null, executedAlive: true, winner: null, deaths: [] },
    "Cerenovus madness execution",
  );

  // Recluse r3007: the Storyteller may register the Recluse as the Demon for
  // the Slayer's public shot; the shot kills the Recluse and no game ends.
  const slayerSeed = await page.evaluate(async () => {
    const { model, engine, store } = await window.PG_MODULES();
    const assignment = {
      1: "slayer",
      2: "chef",
      3: "empath",
      4: "recluse",
      5: "poisoner",
      6: "imp",
    } as Record<string, string>;
    const game = model.createGame(6);
    game.setup.roles = Object.values(assignment);
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    for (const player of Object.values(game.players)) player.claimed = true;
    engine.autoSecrets(game);
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    while (engine.currentStep(game)) {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    const ended = engine.endNight(game);
    if (!ended.ok) return ended;
    return store.replaceState(game);
  });
  assert.equal(slayerSeed.ok, true, JSON.stringify(slayerSeed));
  await settled();
  await route("/table");
  await page.locator('[data-seat-open="1"]').click();
  const sheet = page.locator("[data-player-sheet]");
  await sheet.locator("[data-slayer-target]").selectOption("4");
  const registration = sheet.locator("[data-recluse-slayer]");
  await registration.waitFor();
  assert.equal(
    await registration.isChecked(),
    false,
    "the Recluse's registration starts unanswered",
  );
  await registration.check();
  await sheet.locator('[data-act="slayer"]').click();
  await page.waitForFunction(
    async () => (await window.PG_MODULES()).store.state.players["1"].used.slayer === true,
  );
  const recorded = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const entry = store.state.journal.entries.findLast(
      (candidate) => candidate.type === "useSlayer",
    );
    const options = entry?.payload?.options as { recluseRegistersDemon?: boolean } | undefined;
    return options?.recluseRegistersDemon ?? null;
  });
  assert.equal(recorded, true, "the Slayer command records the legal Recluse registration");
  const slayer = await read("slayer");
  assert.deepEqual(
    slayer,
    { shotAlive: false, slayerUsed: true, winner: null, registrations: 1 },
    "the Recluse registers as the Demon and dies without ending the game",
  );
  await assertLifecycle(
    "slayer",
    slayer,
    { shotAlive: true, slayerUsed: false, winner: null, registrations: 0 },
    "Slayer x Recluse",
  );
}

// Tinker r1782: "At any time, you may decide that the Tinker dies." States
// r1039: "A drunk or poisoned player has no ability." On a drunk Tinker's step
// the table refuses the death the host marks, keeps the step open and the
// Tinker alive; the Tinker who survives completes it. A sober Tinker still
// dies there.
async function tinkerNightDeathNeedsTheAbility() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seed = (drunk: boolean) =>
    page.evaluate(async (drunk) => {
      const { model, engine, store, rules } = await window.PG_MODULES();
      const assignment: Record<string, string> = {
        1: "tinker",
        2: "courtier",
        3: "chambermaid",
        4: "gossip",
        5: "sailor",
        6: "exorcist",
        7: "assassin",
        8: "po",
      };
      const game = model.createGame(8);
      game.scriptId = "bmr";
      game.script = {
        ...game.script,
        id: "bmr",
        name: "Bad Moon Rising",
        edition: "bmr",
        roles: [...rules.BMR_ALL],
      };
      Object.keys(assignment).forEach((id) => {
        game.players[id].name = "Player " + id;
        game.players[id].claimed = true;
      });
      game.setup.count = 8;
      game.setup.roles = Object.values(assignment);
      game.setup.bluffs = ["innkeeper", "grandmother", "minstrel"];
      const dealt = engine.dealGame(game, { assignment });
      if (!dealt.ok) return dealt;
      game.phase = "seat";
      const start = engine.startNight(game);
      if (!start.ok) return start;
      while (engine.currentStep(game))
        window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
      const night = engine.endNight(game);
      if (!night.ok) return night;
      const day = engine.endDay(game);
      if (!day.ok) return day;
      // Night 2: the Courtier makes the Tinker drunk, or skips.
      while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "tinker") {
        const step = engine.currentStep(game)!;
        if (drunk && step.roleId === "courtier") {
          const done = engine.completeStep(game, step.key, { roleId: "tinker" });
          if (!done.ok) return done;
        } else window.fixtureSkip(engine, game, step.key, "browser check");
      }
      const errors = model.validateState(game);
      if (errors.length) return { ok: false, errors };
      store.replaceState(game);
      dispatchEvent(new PopStateEvent("popstate"));
      return { ok: true };
    }, drunk);
  const read = () =>
    page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      const { state } = store;
      const step = state.night.queue.find((entry) => entry.roleId === "tinker");
      return {
        night: state.night.number,
        current: engine.currentStep(state)?.roleId ?? null,
        tinkerDrunk: engine.isImpaired(state, "1"),
        tinkerAlive: state.players["1"].alive,
        done: step?.done ?? false,
        deaths: state.deaths.map((death) => death.playerId),
      };
    });
  const previewOf = (deathIds: string[]) =>
    page.evaluate(async (deathIds) => {
      const { engine, store } = await window.PG_MODULES();
      const step = store.state.night.queue.find((entry) => entry.roleId === "tinker")!;
      const preview = engine.previewCommand(store.state, {
        id: "browser-check-tinker",
        type: "completeNightStep",
        payload: { key: step.key, deathIds },
      });
      return {
        status: preview.status,
        errorCode: "errorCode" in preview ? (preview.errorCode ?? null) : null,
      };
    }, deathIds);
  const dialog = page.locator('[role="dialog"]');

  const drunk = await seed(true);
  assert.equal(drunk.ok, true, JSON.stringify(drunk));
  await settled();
  await route("/table");
  assert.deepEqual(
    await read(),
    { night: 2, current: "tinker", tinkerDrunk: true, tinkerAlive: true, done: false, deaths: [] },
    "night 2 opens on the Tinker's step, the Tinker drunk",
  );
  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-act="step-confirm"]');
  await dialog.locator('[data-tinker-decision="die"]').click();
  await settled();
  assert.deepEqual(await previewOf(["1"]), { status: "rejected", errorCode: "error.59" });
  await overflow();
  await page.screenshot({ path: join(screenshots, "tinker-drunk-dies-390.png") });
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  await page.screenshot({ path: join(screenshots, "tinker-drunk-refused-390.png") });
  assert.equal(await page.locator("[data-rejection]").count(), 1, "the death is refused");
  assert.equal(await dialog.count(), 1, "the step sheet stays open");
  assert.deepEqual(
    await read(),
    { night: 2, current: "tinker", tinkerDrunk: true, tinkerAlive: true, done: false, deaths: [] },
    "the drunk Tinker lives and the step stays open",
  );
  await dialog.locator('[data-tinker-decision="live"]').click();
  await settled();
  assert.deepEqual(await previewOf([]), { status: "allowed", errorCode: null });
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  assert.equal(await page.locator("[data-rejection]").count(), 0, "the refusal clears");
  assert.deepEqual(
    await read(),
    {
      night: 2,
      current: "chambermaid",
      tinkerDrunk: true,
      tinkerAlive: true,
      done: true,
      deaths: [],
    },
    "the Tinker who survives completes the step",
  );

  const sober = await seed(false);
  assert.equal(sober.ok, true, JSON.stringify(sober));
  await settled();
  await route("/table");
  assert.equal((await read()).tinkerDrunk, false);
  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-act="step-confirm"]');
  await dialog.locator('[data-tinker-decision="die"]').click();
  await settled();
  assert.deepEqual(await previewOf(["1"]), { status: "allowed", errorCode: null });
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  assert.equal(await page.locator("[data-rejection]").count(), 0);
  assert.deepEqual(
    await read(),
    {
      night: 2,
      current: "chambermaid",
      tinkerDrunk: false,
      tinkerAlive: false,
      done: true,
      deaths: ["1"],
    },
    "a sober Tinker dies on the step",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "tinker-sober-dies-390.png") });
}

// Professor r1775 and Shabaloth r1790 are the Bad Moon Rising abilities that
// bring a player back. On night 2 the Po kills the Gossip and the Assassin the
// Chambermaid: the Professor's step offers the resurrection and brings the
// Gossip back; the Tinker's step offers none, and the engine refuses one sent
// there.
async function nightResurrectionNeedsTheAbility() {
  await page.setViewportSize({ width: 390, height: 844 });
  const result = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment: Record<string, string> = {
      1: "tinker",
      2: "professor",
      3: "chambermaid",
      4: "gossip",
      5: "sailor",
      6: "exorcist",
      7: "assassin",
      8: "po",
    };
    const game = model.createGame(8);
    game.scriptId = "bmr";
    game.script = {
      ...game.script,
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [...rules.BMR_ALL],
    };
    Object.keys(assignment).forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.setup.count = 8;
    game.setup.roles = Object.values(assignment);
    game.setup.bluffs = ["innkeeper", "grandmother", "minstrel"];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) return start;
    while (engine.currentStep(game))
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    const night = engine.endNight(game);
    if (!night.ok) return night;
    const day = engine.endDay(game);
    if (!day.ok) return day;
    // Night 2: the Po kills the Gossip, the Assassin the Chambermaid.
    const kills: Record<string, string> = { po: "4", assassin: "3" };
    let sent = 0;
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "professor") {
      const step = engine.currentStep(game)!;
      const victim = kills[String(step.roleId)];
      if (victim) {
        const done = engine.applyCommand(game, {
          id: "browser-check-kill-" + ++sent,
          type: "completeNightStep",
          payload: { key: step.key, targetIds: [victim], deathIds: [victim] },
        });
        if (done.status !== "allowed") return { ok: false, done };
      } else window.fixtureSkip(engine, game, step.key, "browser check");
    }
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  await settled();
  await route("/table");
  const read = () =>
    page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      const { state } = store;
      return {
        night: state.night.number,
        current: engine.currentStep(state)?.roleId ?? null,
        alive: state.order.filter((id) => state.players[id].alive),
      };
    });
  const previewOnTinker = (resurrectId: string) =>
    page.evaluate(async (resurrectId) => {
      const { engine, store } = await window.PG_MODULES();
      const step = store.state.night.queue.find((entry) => entry.roleId === "tinker")!;
      const preview = engine.previewCommand(store.state, {
        id: "browser-check-resurrect",
        type: "completeNightStep",
        payload: { key: step.key, resurrectId },
      });
      return {
        status: preview.status,
        errorCode: "errorCode" in preview ? (preview.errorCode ?? null) : null,
      };
    }, resurrectId);
  const dialog = page.locator('[role="dialog"]');

  assert.deepEqual(
    await read(),
    { night: 2, current: "professor", alive: ["1", "2", "5", "6", "7", "8"] },
    "night 2 reaches the Professor with the Gossip and the Chambermaid dead",
  );
  await page.locator('[data-target][data-id="4"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-act="step-confirm"]');
  const professorPick = dialog.locator("select[data-bmr-resurrect]");
  assert.equal(await professorPick.count(), 1, "the Professor's step offers the resurrection");
  await professorPick.selectOption("4");
  await settled();
  await overflow();
  await page.screenshot({ path: join(screenshots, "resurrection-professor-390.png") });
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  assert.equal(await page.locator("[data-rejection]").count(), 0, "the Professor is not refused");
  assert.deepEqual(
    await read(),
    { night: 2, current: "tinker", alive: ["1", "2", "4", "5", "6", "7", "8"] },
    "the Professor brings the Gossip back and the night moves to the Tinker",
  );

  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('[data-act="step-confirm"]');
  assert.equal(
    await dialog.locator("select[data-bmr-resurrect]").count(),
    0,
    "the Tinker's step offers no resurrection while the Chambermaid is dead",
  );
  assert.deepEqual(await previewOnTinker("3"), { status: "rejected", errorCode: "error.51" });
  await overflow();
  await page.screenshot({ path: join(screenshots, "resurrection-tinker-390.png") });
  await dialog.locator('[data-tinker-decision="live"]').click();
  await settled();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  assert.equal(await page.locator("[data-rejection]").count(), 0);
  const after = await read();
  assert.deepEqual(after.alive, ["1", "2", "4", "5", "6", "7", "8"], "the Chambermaid stays dead");
  assert.notEqual(after.current, "tinker", "the Tinker's step is done");
}

// A revealed role card carries no countdown and no cancel control: it stays
// until the name is saved, and only Escape or a hidden page dismisses it.
async function playerCardHasNoCountdown() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(7, "deal");
  await page.clock.install();
  await route("/player");
  await page.locator('[data-seat="0"]').click();
  await page.waitForSelector(".player-card");
  await page.clock.fastForward(120000);
  assert.equal(
    await page.locator(".player-card").count(),
    1,
    "the revealed card stays open without a countdown",
  );
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".player-card").count(), 0, "Escape closes the card");
  await page.locator('[data-seat="0"]').click();
  await page.waitForSelector(".player-card");
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const [first, second, ...rest] = store.state.order;
    const result = store.dispatch({
      type: "setOrder",
      payload: { order: [second, first, ...rest] },
    });
    if (result.status !== "allowed") throw new Error(result.reason);
  });
  await page.waitForSelector(".player-card", { state: "detached" });
  assert.equal(
    await page.locator("[data-seat]").count(),
    7,
    "a reordered handoff requires a fresh reveal",
  );
  await page.clock.resume();
}

// Storefront r384: `/` is the welcome page. At 390 px the language switch
// works, the yellow action opens the setup route, a saved game continues into
// the table, and the page never scrolls sideways.
async function storefrontWelcomeAt390() {
  // `route` keys off the path without its leading slash, so the root route
  // (whose key is "home") gets its own navigation here.
  const home = async () => {
    await page.evaluate(() => {
      history.pushState(null, "", "/pocket/");
      dispatchEvent(new PopStateEvent("popstate"));
    });
    await page.waitForFunction(() => document.body.dataset.route === "home");
    await settled();
  };
  // Page responses include service-worker cache hits and are independent of the fixture clock.
  const scriptPathsDuring = async (navigate: () => Promise<void>) => {
    const paths: string[] = [];
    const record = (response: PageResponse) => {
      const path = new URL(response.url()).pathname;
      if (path.endsWith(".js")) paths.push(path);
    };
    page.on("response", record);
    try {
      await navigate();
      return paths;
    } finally {
      page.off("response", record);
    }
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await home();
  await page.waitForSelector("main h1");
  assert.equal(await page.evaluate(() => document.body.dataset.route), "home");
  await chooseLanguage("en");
  const homeResources = await scriptPathsDuring(async () => {
    await page.reload();
    await page.waitForSelector('body[data-route="home"] [data-act="home-start"]');
  });
  assert.deepEqual(
    homeResources.filter((path) => /\/assets\/data\/[^/]+\.js$/.test(path)),
    ["/pocket/assets/data/en_GB.js"],
    "a cold English startup only requests the selected role catalog",
  );
  assert.equal(await page.evaluate(() => document.documentElement.lang), "en");
  assert.equal(
    ((await page.locator("main h1").textContent()) ?? "").trim(),
    "The town sleeps. You run it.",
    "the storefront headline follows the language switch",
  );
  await overflow();
  await page.screenshot({ path: join(screenshots, "storefront-welcome-en-390.png") });

  await page.setViewportSize({ width: 1440, height: 900 });
  await overflow();
  const sheets = page.locator("main article a");
  assert.equal(await sheets.count(), 3, "all three scenarios link directly to their sheet");
  for (let index = 0; index < 3; index++) {
    const box = await sheets.nth(index).boundingBox();
    assert.ok(
      box && box.height >= 44 && box.y + box.height <= 900,
      "each desktop scenario is visible and tappable",
    );
  }
  await page.screenshot({ path: join(screenshots, "storefront-welcome-en-1440.png") });
  await page.setViewportSize({ width: 390, height: 844 });

  const preferred = await page.evaluate(() => localStorage.getItem("pg.sheetScenario"));
  await page.evaluate(() => localStorage.setItem("pg.sheetScenario", "all"));
  try {
    for (const [index, edition] of ["tb", "bmr", "snv"].entries()) {
      await page.locator("main article a").nth(index).click();
      await page.waitForSelector(`[data-scenario="${edition}"][aria-pressed="true"]`);
      assert.ok(new URL(page.url()).pathname.endsWith("/sheet/en/" + edition));
      await home();
    }
    await sheetRoute("/sheet");
    await page.waitForSelector('[data-scenario="all"][aria-pressed="true"]');
  } finally {
    await page.evaluate((saved) => {
      if (saved === null) localStorage.removeItem("pg.sheetScenario");
      else localStorage.setItem("pg.sheetScenario", saved);
    }, preferred);
  }
  await home();

  // The primary action is the setup entry, not the table.
  const bagResources = await scriptPathsDuring(async () => {
    await page.locator('main [data-act="home-start"]').first().click();
    await page.waitForSelector('body[data-route="bag"] .setup');
  });
  assert.ok(
    bagResources.some(
      (path) => /\/assets\/bag-[^/]+\.js$/.test(path) && !homeResources.includes(path),
    ),
    "opening the bag requests its deferred screen code",
  );
  assert.match(await page.evaluate(() => location.pathname), /\/bag$/);
  await overflow();

  // A live saved game offers its continuation, which opens the table.
  await seed(7);
  await home();
  await page.waitForSelector("main h1");
  const resume = page.locator('main [data-act="home-secondary"]');
  assert.equal(await resume.count(), 1, "a live game offers the continuation");
  assert.match((await resume.textContent()) ?? "", /continue/i);
  assert.equal(
    await page.locator("main [data-act]").first().getAttribute("data-act"),
    "home-secondary",
    "the saved session is the first action",
  );
  await resume.click();
  await page.waitForSelector('body[data-route="table"] .host');
  await overflow();
  await page.screenshot({ path: join(screenshots, "storefront-continue-390.png") });
}

// Imp r3116: a night self-kill leaves the heir unanswered in the save. A
// reload keeps the question, offers no end-night, keeps roles out of the
// public views and still wakes the named heir once.
async function heirChoiceSurvivesReload() {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedImpHeirNight2("fortuneteller");
  await settled();
  await route("/table");
  const confirmWith = async (targetId: string) => {
    await page.locator(`[data-target][data-id="${targetId}"]`).click();
    await completeStep();
    await settled();
  };
  await confirmWith("9");
  await confirmWith("10");
  await page.waitForSelector("[data-dock-heir] [data-heir]");

  await page.reload();
  await page.waitForSelector(".host");
  await page.waitForSelector("[data-dock-heir] [data-heir]");
  const pending = await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    const clone = structuredClone(store.state);
    const ended = engine.endNight(clone);
    return {
      phase: store.state.phase,
      night: store.state.night.number,
      winner: store.state.winner,
      pending: Boolean(engine.demonChangePending(store.state)),
      heirs: [...document.querySelectorAll("[data-dock-heir] [data-heir]")].map((node) =>
        node.getAttribute("data-id"),
      ),
      endNight: document.querySelectorAll('[data-table-dock] [data-act="end-night"]').length,
      confirm: document.querySelectorAll('[data-act="step-confirm"]').length,
      endNightRefused: !ended.ok,
      endNightPhase: clone.phase,
    };
  });
  assert.deepEqual(pending, {
    phase: "night",
    night: 2,
    winner: null,
    pending: true,
    heirs: ["8", "9"],
    endNight: 0,
    confirm: 0,
    endNightRefused: true,
    endNightPhase: "night",
  });

  // The public seat view and the player handoff carry no role, note or effect.
  const secrets = await page.evaluate(async () => {
    const { model, store } = await window.PG_MODULES();
    const view = model.publicGameView(store.state);
    const ids = new Set(
      store.state.order.map((id) => store.state.players[id].roleId).filter(Boolean),
    );
    return {
      keys: Object.keys(view).sort(),
      text: JSON.stringify(view),
      roleNames: (window.PG?.roles ?? [])
        .filter((role) => ids.has(role.id))
        .map((role) => role.name),
    };
  });
  assert.deepEqual(secrets.keys, ["day", "deaths", "living", "night", "phase", "total", "winner"]);
  for (const field of ["roleId", "shownRoleId", "effects", "notes", "demonchange"]) {
    assert.equal(secrets.text.includes(field), false, `the public view leaks ${field}`);
  }
  assert.ok(secrets.roleNames.length >= 3, "the fixture hides the evil team's roles");
  for (const where of ["/seat", "/player"]) {
    await route(where);
    await settled();
    const body = await page.evaluate(() => document.body.innerText);
    for (const name of secrets.roleNames) {
      assert.equal(body.includes(name), false, `${where} shows the role ${name}`);
    }
    assert.equal(await page.locator("[data-madness-review]").count(), 0);
  }
  await overflow();
  await page.screenshot({ path: join(screenshots, "heir-reload-public-390.png") });

  // The named heir is woken once, and the wake is the visible story step.
  await route("/table");
  await page.waitForSelector("[data-dock-heir] [data-heir]");
  await page.locator('[data-dock-heir] [data-heir][data-id="8"]').click();
  await settled();
  const wake = await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    return {
      system: engine.currentStep(store.state)?.system ?? null,
      wakes: store.state.night.queue.filter((step) => step.system === "demonchange").length,
      heir: store.state.players["8"].roleId,
    };
  });
  assert.deepEqual(wake, { system: "demonchange", wakes: 1, heir: "imp" });
  assert.match(
    await page.locator("[data-dock-step]").innerText(),
    /Смена Демона|Demon changed|Demon dəyişdi/,
    "the dock names the new Demon's wake",
  );
  await page.locator('[data-act="complete"]').click();
  const stepNote = page.locator("[data-step-note]").first();
  await stepNote.waitFor({ state: "attached" });
  assert.match(
    ((await stepNote.textContent()) ?? "").trim(),
    /Чёрт|Imp|İmp|Demon|Devil/,
    "the wake tells the Storyteller to show the new Demon",
  );
  assert.equal(await page.locator('[data-act="step-confirm"]').count(), 1);
  await overflow();
  await page.screenshot({ path: join(screenshots, "heir-reload-wake-390.png") });
  await page.keyboard.press("Escape");
}

// Vortox r3017: a living Vortox makes a Townsfolk answer false. The host
// prompt is labelled false information, the true answer is not offered, and
// the recorded answer stays out of the public views.
async function vortoxFalseInformationLabel() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seeded = await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment: Record<string, string> = {
      1: "clockmaker",
      2: "cerenovus",
      3: "vortox",
      4: "mutant",
      5: "savant",
      6: "dreamer",
      7: "oracle",
      8: "artist",
    };
    const game = model.createGame(Object.keys(assignment).length);
    game.script = {
      id: "snv",
      name: "Sects & Violets",
      edition: "snv",
      source: "official",
      roles: rules.SNV_ALL.slice(),
    };
    game.scriptId = "snv";
    game.setup.roles = Object.values(assignment);
    game.setup.bluffs = ["sage", "mathematician", "seamstress"];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    while (engine.currentStep(game) && engine.currentStep(game)!.roleId !== "clockmaker")
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  await route("/table");
  await page.locator('[data-act="complete"]').click();
  await page.waitForSelector('select[data-given-kind="number"]');
  const label = (
    (await page.locator('label:has(select[data-given-kind="number"]) > .label').textContent()) ?? ""
  ).trim();
  assert.match(label, /^(Ложная информация|False information|Yanlış məlumat)$/);
  assert.doesNotMatch(label, /Регистрация|Registration|Qeydəalma/);
  assert.equal(
    await page.locator("[data-madness-review]").count(),
    0,
    "the false answer is not a madness review",
  );

  const options = await page
    .locator('select[data-given-kind="number"] option')
    .evaluateAll((nodes) => nodes.map((node) => (node as HTMLOptionElement).value));
  const info = await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    const step = engine.currentStep(store.state)!;
    const result = engine.infoForStep(store.state, step);
    return { value: result.value, options: result.options, falsified: result.falsifiedSuffix };
  });
  assert.equal(info.falsified, true, "a living Vortox makes the answer mandatory false");
  assert.equal(info.options!.includes(info.value), false, "the true answer is not offered");
  const chosen = options.find((value) => value !== "" && value !== String(info.value));
  assert.ok(chosen, "the host has a false answer to give");
  await page.locator('select[data-given-kind="number"]').selectOption(chosen!);
  await page.locator('[data-act="step-confirm"]').click();
  await page.waitForFunction(async () => {
    const { store } = await window.PG_MODULES();
    return Boolean(store.state.night.queue.find((step) => step.roleId === "clockmaker")?.done);
  });

  const recorded = await page.evaluate(async () => {
    const { model, store } = await window.PG_MODULES();
    const step = store.state.night.queue.find((entry) => entry.roleId === "clockmaker");
    const view = model.publicGameView(store.state);
    return {
      value: (step?.given as { value?: unknown } | null | undefined)?.value ?? null,
      keys: Object.keys(view).sort(),
      text: JSON.stringify(view),
    };
  });
  assert.equal(recorded.value, Number(chosen));
  assert.deepEqual(recorded.keys, ["day", "deaths", "living", "night", "phase", "total", "winner"]);
  for (const field of ["given", "journal", "clockmaker", "vortox"]) {
    assert.equal(recorded.text.includes(field), false, `the public view leaks ${field}`);
  }

  for (const where of ["/seat", "/player"]) {
    await route(where);
    await settled();
    const body = await page.evaluate(() => document.body.innerText);
    assert.doesNotMatch(body, /Ложная информация|False information|Yanlış məlumat/);
    assert.doesNotMatch(body, /Часовщик|Clockmaker|Вортокс|Vortox/);
    assert.equal(await page.locator("[data-given]").count(), 0);
  }
  await overflow();
  await page.screenshot({ path: join(screenshots, "vortox-false-label-390.png") });
}

// Vortox r3316: "Anytime a Townsfolk player gets information from their
// ability, they get false information. Even if they are drunk or poisoned, it
// must be false." The Artist panel says so before the Storyteller answers,
// while a living, unimpaired Vortox is in play, and stays silent otherwise.
async function artistVortoxWarning() {
  await page.setViewportSize({ width: 390, height: 844 });
  const seed = async (
    variant: "healthy" | "dead-vortox" | "impaired-vortox" | "impaired-artist" | "artist-alone",
  ) => {
    const result = await page.evaluate(async (variant) => {
      const { model, engine, store, rules } = await window.PG_MODULES();
      const assignment: Record<string, string> = {
        1: "artist",
        2: "clockmaker",
        3: "cerenovus",
        4: "vortox",
        5: "mutant",
        6: "savant",
        7: "dreamer",
        8: "oracle",
      };
      const game = model.createGame(Object.keys(assignment).length);
      game.script = {
        id: "snv",
        name: "Sects & Violets",
        edition: "snv",
        source: "official",
        roles: rules.SNV_ALL.slice(),
      };
      game.scriptId = "snv";
      game.setup.roles = Object.values(assignment);
      game.setup.bluffs = ["sage", "mathematician", "seamstress"];
      const dealt = engine.dealGame(game, { assignment });
      if (!dealt.ok) return dealt;
      game.order.forEach((id) => {
        game.players[id].name = "Player " + id;
        game.players[id].claimed = true;
      });
      game.phase = "seat";
      const started = engine.startNight(game);
      if (!started.ok) return started;
      while (engine.currentStep(game)) {
        window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
      }
      const night = engine.endNight(game);
      if (!night.ok) return night;
      if (variant === "dead-vortox") game.players["4"].alive = false;
      if (variant === "impaired-vortox")
        game.effects.push({
          id: "warning-check-vortox-drunk",
          kind: "drunk",
          sourceId: "5",
          targetId: "4",
          start: { phase: "day", number: 1 },
          expires: null,
          active: true,
        });
      if (variant === "impaired-artist" || variant === "artist-alone")
        game.effects.push({
          id: "warning-check-artist-drunk",
          kind: "drunk",
          sourceId: "5",
          targetId: "1",
          start: { phase: "day", number: 1 },
          expires: null,
          active: true,
        });
      if (variant === "artist-alone") game.players["4"].roleId = "mutant";
      return store.replaceState(game);
    }, variant);
    assert.equal(result.ok, true, variant + ": " + JSON.stringify(result));
    await settled();
    await route("/table");
    await page.keyboard.press("Escape");
    await settled();
    await page.locator('[data-act="day-help"]').click();
    await page.locator("[data-artist-panel]").waitFor();
  };

  await seed("healthy");
  const warn = page.locator("[data-artist-vortox]");
  assert.equal(await warn.count(), 1, "a living, unimpaired Vortox warns the Storyteller");
  assert.match(
    (await warn.textContent()) ?? "",
    /ложн|false|yalan/i,
    "the warning names the answer as false information",
  );
  const order = await page.evaluate(() => {
    const panel = document.querySelector("[data-artist-panel]");
    if (!panel) return null;
    const warning = panel.querySelector("[data-artist-vortox]");
    const answer = panel.querySelector("[data-artist-answer]");
    return Boolean(
      warning &&
      answer &&
      warning.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });
  assert.equal(order, true, "the warning comes before the answer choice");
  const answers = await page
    .locator("[data-artist-answer] option")
    .evaluateAll((nodes) => nodes.map((node) => (node as HTMLOptionElement).value));
  assert.deepEqual(
    answers,
    ["yes", "no", "unknown"],
    "no automatic truth check narrows the answer options",
  );
  const height = await page.locator("[data-artist-panel]").boundingBox();
  assert.ok(height && height.width <= 390, "the panel fits at 390px");
  await overflow();
  await page.screenshot({ path: join(screenshots, "artist-vortox-warning-390.png") });

  await seed("dead-vortox");
  assert.equal(
    await page.locator("[data-artist-vortox]").count(),
    0,
    "a dead Vortox forces nothing",
  );

  await seed("impaired-vortox");
  assert.equal(
    await page.locator("[data-artist-vortox]").count(),
    0,
    "an impaired Vortox forces nothing",
  );

  await seed("impaired-artist");
  assert.equal(
    await page.locator("[data-artist-vortox]").count(),
    1,
    "a drunk or poisoned Townsfolk still gets false information under a Vortox",
  );

  await seed("artist-alone");
  assert.equal(
    await page.locator("[data-artist-vortox]").count(),
    0,
    "an impaired Artist with no Vortox in play is not told to lie",
  );
  // The harness runs every case in one page, so this case must hand the table
  // back with no sheet open or the next case clicks through an overlay.
  await page.keyboard.press("Escape");
  await settled();
  assert.equal(
    await page.locator("[data-shell-overlay]").count(),
    0,
    "the case leaves no sheet open for the next case",
  );
}

// Cerenovus: the madness role, the source and every note/effect stay out of
// the public seat view and the player handoff; the Storyteller keeps the
// review at the table.
async function cerenovusMadnessStaysPrivate() {
  await page.setViewportSize({ width: 390, height: 844 });
  const note = "CERENOVUS SECRET NOTE: seat 2 is mad about the Clockmaker.";
  const seeded = await page.evaluate(async (note) => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment: Record<string, string> = {
      1: "clockmaker",
      2: "savant",
      3: "dreamer",
      4: "oracle",
      5: "artist",
      6: "cerenovus",
      7: "nodashii",
      8: "mutant",
    };
    const game = model.createGame(Object.keys(assignment).length);
    game.script = {
      id: "snv",
      name: "Sects & Violets",
      edition: "snv",
      source: "official",
      roles: rules.SNV_ALL.slice(),
    };
    game.scriptId = "snv";
    game.setup.roles = Object.values(assignment);
    game.setup.bluffs = ["sage", "mathematician", "seamstress"];
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.notes = note;
    game.phase = "seat";
    const started = engine.startNight(game);
    if (!started.ok) return started;
    while (engine.currentStep(game)) {
      const step = engine.currentStep(game)!;
      if (step.roleId === "cerenovus") {
        const completed = engine.completeStep(game, step.key, {
          targetIds: ["2"],
          roleId: "clockmaker",
        });
        if (!completed.ok) return completed;
      } else {
        window.fixtureSkip(engine, game, step.key, "browser check");
      }
    }
    const ended = engine.endNight(game);
    if (!ended.ok) return ended;
    const errors = model.validateState(game);
    if (errors.length) return { ok: false, errors };
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return {
      ok: true,
      effect: game.effects.some((effect) => effect.madness === "cerenovus"),
    };
  }, note);
  assert.deepEqual(seeded, { ok: true, effect: true }, JSON.stringify(seeded));

  const secrets = await page.evaluate(async () => {
    const { model, store } = await window.PG_MODULES();
    const view = model.publicGameView(store.state);
    const ids = new Set(
      store.state.order.map((id) => store.state.players[id].roleId).filter(Boolean),
    );
    return {
      keys: Object.keys(view).sort(),
      text: JSON.stringify(view),
      roleNames: (window.PG?.roles ?? [])
        .filter((role) => ids.has(role.id))
        .map((role) => role.name),
    };
  });
  assert.deepEqual(secrets.keys, ["day", "deaths", "living", "night", "phase", "total", "winner"]);
  for (const field of [
    "roleId",
    "shownRoleId",
    "effects",
    "notes",
    "madness",
    "cerenovus",
    "clockmaker",
  ]) {
    assert.equal(secrets.text.includes(field), false, `the public view leaks ${field}`);
  }
  assert.ok(secrets.roleNames.length >= 7, "the fixture hides every role");
  for (const where of ["/seat", "/player"]) {
    await route(where);
    await settled();
    const body = await page.evaluate(() => document.body.innerText);
    for (const name of secrets.roleNames) {
      assert.equal(body.includes(name), false, `${where} shows the role ${name}`);
    }
    assert.equal(body.includes(note), false, `${where} shows the host note`);
    assert.equal(body.includes("cerenovus"), false, `${where} shows the madness source`);
    assert.equal(await page.locator("[data-madness-review]").count(), 0);
  }
  await overflow();
  await page.screenshot({ path: join(screenshots, "cerenovus-privacy-390.png") });

  await route("/table");
  await openDayHelp();
  const review = page.locator('[data-madness-player="2"]');
  await review.waitFor();
  assert.equal(await review.getAttribute("data-madness-status"), "pending");
  assert.match(await review.innerText(), /Player 2/);
  assert.match(await review.innerText(), /Clockmaker|Часовщик/);
  assert.match(await page.locator("[data-madness-review]").innerText(), /Madness review|ПРОВЕРКА/i);
  await overflow();
  await page.screenshot({ path: join(screenshots, "cerenovus-review-390.png") });
  await page.keyboard.press("Escape");
}

async function bagEditRaces() {
  const shared = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await shared.addInitScript(() => {
      window.PG_MODULES = () => import(String("/pocket/test-entry.js"));
    });
    const editor = await shared.newPage();
    await editor.goto(url + "bag");
    await editor.waitForSelector(".bag-status.is-ok");
    await editor.locator('[data-tab="manual"]').click();
    const undo = editor.locator('[data-act="undo"]');
    const readSave = (tab: Page) => tab.evaluate(() => localStorage.getItem("pg.game.v4"));
    const before = JSON.parse((await readSave(editor))!);
    await editor.locator('[data-act="clear"]').click();
    await editor.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "pg.game.v4") {
          Storage.prototype.setItem = original;
          throw new DOMException("Test write failure", "QuotaExceededError");
        }
        original.call(this, key, value);
      };
    });
    await undo.click();
    assert.equal(await undo.isEnabled(), true, "a failed Undo can be retried");
    await undo.click();
    await editor.waitForSelector(".bag-status.is-ok");
    assert.deepEqual(JSON.parse((await readSave(editor))!).setup.roles, before.setup.roles);
    assert.equal(await undo.isDisabled(), true);

    await editor.locator('[data-shuffle-bluffs="demon"]').click();
    await editor.locator('[data-shuffle-bluffs="demon"]').click();
    await undo.click();
    assert.equal(await undo.isEnabled(), true, "a second local Undo still applies");
    const sibling = await shared.newPage();
    await sibling.goto(url + "bag");
    await sibling.waitForSelector(".bag-status.is-ok");
    await sibling.locator('[data-shuffle-bluffs="demon"]').click();
    await editor.waitForSelector('[data-act="undo"]:disabled');
    assert.equal(await undo.isDisabled(), true, "a sibling setup edit invalidates local Undo");
    await editor.locator('[data-shuffle-bluffs="demon"]').click();
    assert.equal(await undo.isEnabled(), true);
    // Let the other window adopt that last edit before it deals the bag.
    const revision = JSON.parse((await readSave(editor))!).revision as number;
    await sibling.waitForFunction(
      async (revision) => (await window.PG_MODULES()).store.state.revision === revision,
      revision,
    );
    await sibling.locator('[data-act="deal"]').click();
    await sibling.waitForSelector(".player-numbers");
    await editor.waitForSelector(".setup-banner");
    assert.equal(await undo.isDisabled(), true, "local history cannot erase another window's deal");
    const dealt = JSON.parse((await readSave(editor))!);
    assert.equal(dealt.phase, "deal");
    assert.ok(Object.values(dealt.players).every((p) => (p as { roleId: string }).roleId));

    const picked: string = dealt.setup.roles[0];
    const roleButton = editor.locator(`.bag-role[data-role="${picked}"]`);
    // Refuse the host's actual selection. An intermediate roster reset would
    // still reach disk and lose the deal before this failure.
    await editor.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "pg.game.v4" && JSON.parse(value).setup.roles.length > 0) {
          Storage.prototype.setItem = write;
          throw new DOMException("Test write failure", "QuotaExceededError");
        }
        write.call(this, key, value);
      };
    });
    editor.once("dialog", (dialog) => void dialog.accept());
    await roleButton.click();
    assert.deepEqual(
      JSON.parse((await readSave(editor))!),
      dealt,
      "a failed edit preserves the deal",
    );
    editor.once("dialog", (dialog) => void dialog.accept());
    await roleButton.click();
    const edited = JSON.parse((await readSave(editor))!);
    assert.equal(edited.phase, "setup");
    assert.equal(edited.revision, dealt.revision + 1, "the edit performs one save");
    assert.deepEqual(
      edited.setup.roles,
      dealt.setup.roles.filter((id: string) => id !== picked),
    );

    // Hold the response even if the browser cancels the request. This checks
    // the ownership of the result, independently of transport cancellation.
    await editor.evaluate(() => {
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (resource, options) => {
        if (String(resource) !== "https://example.test/late-script")
          return nativeFetch(resource, options);
        document.body.dataset.pendingScript = "yes";
        return new Promise<Response>((resolve) => {
          window.addEventListener(
            "finish-script",
            () =>
              resolve(
                Response.json([
                  { id: "_meta", name: "Old request" },
                  "chef",
                  "empath",
                  "monk",
                  "poisoner",
                  "imp",
                ]),
              ),
            { once: true },
          );
        });
      };
    });
    await editor.locator('[data-act="script"]').click();
    await editor.locator('[data-script-section="url"] summary').click();
    await editor.locator("[data-script-url]").fill("https://example.test/late-script");
    await editor.locator('[data-act="script-url"]').click();
    await editor.waitForSelector("body[data-pending-script]");
    const official = editor.locator('input[name="script-pick"][value="bmr"]');
    await official.check();
    await editor.evaluate(() => window.dispatchEvent(new Event("finish-script")));
    await settled(editor);
    assert.equal(
      await official.isChecked(),
      true,
      "late responses cannot change the chosen script",
    );
    assert.equal(await editor.locator(".script-preview").count(), 0);

    await editor.locator('[data-act="script-url"]').click();
    await editor.locator('[data-act="close-script"]').first().click();
    await editor.locator('[data-act="script"]').click();
    await editor.evaluate(() => window.dispatchEvent(new Event("finish-script")));
    await settled(editor);
    assert.equal(await editor.locator('input[value="tb"]').isChecked(), true);
    assert.equal(
      await editor.locator(".script-preview").count(),
      0,
      "a closed picker discards its late read",
    );
  } finally {
    await shared.close();
  }
}

async function firstBagRace() {
  const shared = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await shared.addInitScript(() => {
      window.PG_MODULES = () => import(String("/pocket/test-entry.js"));
    });
    const first = await shared.newPage();
    const second = await shared.newPage();
    await Promise.all([first.goto(url), second.goto(url)]);
    await Promise.all([
      first.waitForSelector("#screen > *"),
      second.waitForSelector("#screen > *"),
    ]);
    // Hold the storage notification until after both tabs have tried to seed.
    // The second tab must then discover the first bag during its own save.
    await second.evaluate(() => {
      window.addEventListener("storage", (event) => event.stopImmediatePropagation(), true);
    });
    const openBag = async (tab: Page) => {
      await tab.evaluate(() => {
        history.pushState(null, "", "/pocket/bag");
        dispatchEvent(new PopStateEvent("popstate"));
      });
      await tab.waitForSelector("#bag-composition");
      await settled(tab);
    };
    await openBag(first);
    const winner = await first.evaluate(() => localStorage.getItem("pg.game.v4"));
    assert.ok(winner && JSON.parse(winner).setup.roles.length, "the first tab seeds an empty bag");
    await openBag(second);
    assert.equal(await second.evaluate(() => localStorage.getItem("pg.game.v4")), winner);
    assert.deepEqual(
      await second.evaluate(async () => (await window.PG_MODULES()).store.state.setup.roles),
      JSON.parse(winner).setup.roles,
      "the second tab displays the winning roles",
    );
    assert.equal(await second.locator(".setup-banner.is-error").count(), 0);
  } finally {
    await shared.close();
  }
}

async function legacyLoadAndIdentity() {
  await page.goto(url);
  await route("/table");
  assert.equal(
    await page.locator("#update-banner").isVisible(),
    false,
    "first install must not show an update prompt",
  );

  // Identity: the shell, the manifest and every header name Grimoria.
  assert.equal(await page.title(), "Grimoria", "document title");
  const identityManifestUrl = new URL("manifest.webmanifest", url).href;
  const identityManifest = await page.evaluate(async (href) => {
    const response = await fetch(href);
    return { ok: response.ok, body: (await response.json()) as ManifestBody };
  }, identityManifestUrl);
  assert.equal(identityManifest.ok, true, "manifest loads");
  assert.equal(identityManifest.body.name, "Grimoria", "manifest name");
  assert.equal(identityManifest.body.short_name, "Grimoria", "manifest short name");
  // Chrome installs the app only with a raster icon at each required size.
  for (const size of [192, 512]) {
    const icon = (identityManifest.body.icons ?? []).find((entry) =>
      String(entry.sizes ?? "")
        .split(/\s+/)
        .includes(`${size}x${size}`),
    );
    assert.ok(icon, `manifest declares a ${size}x${size} icon`);
    assert.equal(icon.type, "image/png", `${size}x${size} icon is a PNG`);
    const iconResponse = await page.evaluate(async (href) => {
      const response = await fetch(href);
      return { status: response.status, type: response.headers.get("content-type") ?? "" };
    }, new URL(icon.src, identityManifestUrl).href);
    assert.equal(iconResponse.status, 200, `${size}x${size} icon resolves`);
    assert.match(iconResponse.type, /^image\/png/, `${size}x${size} icon is served as PNG`);
  }
  assert.equal(
    (await page.locator(".setup-brand").innerText()).includes("PG"),
    false,
    "table header has no PG mark",
  );
  assert.equal(
    await page
      .locator(".setup-brand img.brand-mark")
      .evaluate(
        (img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0,
      ),
    true,
    "table header mark loads",
  );
  {
    const identity = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const tab = await identity.newPage();
    for (const [path, header, image] of [
      ["bag", ".setup-brand", ".setup-brand img.brand-mark"],
      ["sheet/ru", ".setup-brand", ".setup-brand img.brand-mark"],
      ["help", ".setup-brand", ".setup-brand img.brand-mark"],
    ]) {
      await tab.goto(url + path);
      await tab.waitForSelector(header);
      assert.equal(
        (await tab.locator(header).innerText()).includes("PG"),
        false,
        `${path} has no PG mark`,
      );
      assert.equal(
        await tab.locator(header).getAttribute("aria-label"),
        "Grimoria",
        `${path} brand name`,
      );
      assert.equal(
        await tab
          .locator(image)
          .evaluate(
            (img) =>
              (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0,
          ),
        true,
        `${path} brand image loads`,
      );
    }
    await identity.close();
  }
}

async function legacyFallbackMatrix() {
  await runCase("first-bag-race");
  await runCase("bag-edit-races");

  // Pages-like fallback matrix: a real 404 for a nested route, exactly one
  // redirect, the route restored; the same cases at the root base.
  const matrix = async (target: string, cases: { final?: string; path: string }[]) => {
    for (const testCase of cases) {
      const cold = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const tab = await cold.newPage();
      const fallbacks = [];
      tab.on("response", (response) => {
        if (response.status() === 404 && response.request().resourceType() === "document")
          fallbacks.push(response.url());
      });
      await tab.goto(target + testCase.path);
      await tab.waitForSelector("#screen > *", { timeout: 15000 });
      assert.equal(
        fallbacks.length,
        1,
        `${testCase.path} produced ${fallbacks.length} fallback responses`,
      );
      assert.equal(tab.url().startsWith(target), true, `${testCase.path} stayed inside the base`);
      if (testCase.final) assert.equal(tab.url(), target + testCase.final, testCase.path);
      await cold.close();
    }
  };
  await matrix(url, [
    { path: "table" },
    { path: "table/", final: "table" },
    { path: "table?x=1", final: "table?x=1" },
    { path: "sheet/ru" },
    { path: "sheet/en" },
    { path: "sheet/az" },
    { path: "unknown-route" },
  ]);

  // A path outside the project base is not stored and never bounces elsewhere.
  {
    const cold = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const tab = await cold.newPage();
    await tab.goto(new URL("/outside", url).href);
    await tab.waitForSelector("#screen > *", { timeout: 15000 });
    assert.equal(tab.url(), url, "an outside path lands on the base welcome page");
    assert.equal(
      await tab.evaluate(() => document.body.dataset.route),
      "home",
      "the base renders the welcome page, not the table",
    );
    await cold.close();
  }

  const rootServer = createDistServer({ root: distRoot, prefix: "/" });
  await new Promise<void>((done) =>
    rootServer.listen(0, "127.0.0.1", () => {
      done();
    }),
  );
  const rootUrl = `http://127.0.0.1:${(rootServer.address() as AddressInfo).port}/`;
  try {
    await matrix(rootUrl, [
      { path: "table" },
      { path: "table/", final: "table" },
      { path: "table?x=1", final: "table?x=1" },
      { path: "sheet/ru" },
      { path: "unknown-route" },
    ]);
  } finally {
    await new Promise((done) => rootServer.close(done));
  }
}

async function legacyDemoIsolation() {
  await chooseLanguage("en");
  await seed(7);

  // The demo keeps its own game and never reads or writes the saved one.
  const savedBeforeDemo = await page.evaluate(() => localStorage.getItem("pg.game.v4"));
  await route("/demo");
  await page.waitForSelector("#screen > *");
  await settled();
  assert.equal(
    await page.evaluate(() => localStorage.getItem("pg.game.v4")),
    savedBeforeDemo,
    "the demo must not touch the saved game",
  );
  await route("/table");
}

async function legacyTableSurface() {
  await overflow();
  assert.equal(await page.locator("[data-table-stage]").isVisible(), true);
  assert.equal(await page.locator(".host-seats").count(), 0, "the ring replaces the seat rail");
  const ringBox = await page.locator("[data-game-table]").last().boundingBox();
  const dockBox = await page.locator("[data-table-dock]").boundingBox();
  assert.ok(
    ringBox && dockBox && ringBox.y < dockBox.y,
    "the table renders above the dock on a phone",
  );
  await page.screenshot({ path: join(screenshots, "phone-night.png"), fullPage: true });

  // ---- Velvet table window (issue #164) -----------------------------------
  // One host table: a scrollable stage, a fixed dock, fifteen visible names,
  // text state badges, the threshold, the dawn report and the player card.
  const cornerRadius = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((node) => Number.parseFloat(getComputedStyle(node).borderTopLeftRadius));
  const tableWindow = async (
    width: number,
    height: number,
    { scrolls = false }: { scrolls?: boolean } = {},
  ) => {
    await page.setViewportSize({ width, height });
    await route("/table");
    await page.waitForSelector("[data-table-dock]");
    const names = await page
      .locator("[data-seat-name]")
      .evaluateAll((nodes) => nodes.map((node) => node.textContent.trim()));
    assert.equal(names.length, 15, `${width}px: fifteen seats render a name`);
    assert.equal(
      names.filter((name) => name.length > 0).length,
      15,
      `${width}px: every seat name has text`,
    );
    assert.equal(
      await page.locator("[data-seat-name]:visible").count(),
      15,
      `${width}px: all fifteen names are visible on the table`,
    );
    const dock = await page.locator("[data-table-dock]").boundingBox();
    assert.ok(dock, `${width}px: the action dock renders`);
    assert.ok(
      Math.abs(dock.y + dock.height - height) <= 2,
      `${width}px: the dock stays at the viewport bottom (${dock?.y}+${dock?.height})`,
    );
    const stage = await page.locator("[data-table-stage]").evaluate((element) => ({
      overflowY: getComputedStyle(element).overflowY,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      top: element.getBoundingClientRect().top,
      bottom: element.getBoundingClientRect().bottom,
    }));
    assert.equal(stage.overflowY, "auto", `${width}px: the table stage owns the scroll`);
    assert.ok(
      stage.top >= 0 && stage.bottom <= dock.y + 1,
      `${width}px: the stage sits between the bar and the dock`,
    );
    if (scrolls) {
      assert.ok(
        stage.scrollHeight > stage.clientHeight,
        `${width}px: a short viewport scrolls the table inside the stage`,
      );
    } else {
      const underDock = await page
        .locator("[data-seat-name]")
        .evaluateAll(
          (nodes, dockTop) =>
            nodes.filter((node) => node.getBoundingClientRect().bottom > dockTop + 1).length,
          dock.y,
        );
      assert.equal(underDock, 0, `${width}px: no seat name sits under the dock`);
    }
    await overflow();
    const seats = await page.locator("[data-seat-open]").evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      }),
    );
    assert.equal(seats.length, 15, `${width}px: every seat is a control`);
    assert.deepEqual(
      seats.filter((seat) => seat.width < 44 || seat.height < 44),
      [],
      `${width}px: every seat keeps a 44x44 target`,
    );
    assert.deepEqual(
      seats.filter((seat, index) =>
        seats.some(
          (other, otherIndex) =>
            otherIndex > index &&
            Math.abs(seat.x - other.x) < (seat.width + other.width) / 2 &&
            Math.abs(seat.y - other.y) < (seat.height + other.height) / 2,
        ),
      ),
      [],
      `${width}px: no two seat medallions overlap`,
    );
    const tableBox = await page.locator("[data-game-table]").boundingBox();
    assert.ok(tableBox, `${width}px: the table box renders`);
    const lowest = seats.reduce((low, seat) => (seat.y > low.y ? seat : low));
    assert.ok(
      Math.abs(lowest.x + lowest.width / 2 - (tableBox.x + tableBox.width / 2)) > 8,
      `${width}px: no seat owns the bottom centre`,
    );
    assert.equal(await page.locator("[data-table-rail]").count(), 1, `${width}px: one rail`);
    const felt = await page.locator("[data-table-felt]").evaluateAll((nodes) =>
      nodes.map((node) => {
        const style = getComputedStyle(node);
        return { image: style.backgroundImage, shadow: style.boxShadow };
      }),
    );
    assert.equal(felt.length, 1, `${width}px: the table renders one felt surface`);
    assert.match(felt[0]!.image, /radial-gradient/, `${width}px: the felt is one soft gradient`);
    const railShadow = await page
      .locator("[data-table-rail]")
      .evaluate((node) => getComputedStyle(node).boxShadow);
    assert.notEqual(railShadow, "none", `${width}px: the rail carries the surface shadow`);
    assert.ok(
      (await cornerRadius('[data-act="roster"]')) <= 4,
      `${width}px: the dock icon control is squared, not a pill`,
    );
    assert.match(
      await page.locator("[data-dock-phase]").innerText(),
      /Night 1|Ночь 1|Gecə 1/i,
      `${width}px: the dock shows the phase and the night`,
    );
    assert.ok(
      (await page.locator("[data-dock-step]").innerText()).trim().length > 0,
      `${width}px: the dock names the current step or the next action`,
    );
  };

  await seed(15);
  for (const [width, height, scrolls] of [
    [1440, 900, false],
    [390, 844, false],
    [360, 640, true],
  ] as [number, number, boolean][]) {
    await tableWindow(width, height, { scrolls });
  }

  // Desktop: the table fits the viewport above the dock, without scrolling.
  await page.setViewportSize({ width: 1440, height: 900 });
  await route("/table");
  {
    const table = await page.locator("[data-game-table]").last().boundingBox();
    const dockBox = await page.locator("[data-table-dock]").boundingBox();
    assert.ok(table && dockBox, "the table and the dock render");
    assert.ok(table.y >= 0, "the table starts inside the viewport");
    assert.ok(table.y + table.height <= dockBox.y + 1, "the table fits above the dock");
  }

  // State badges are text, and the acting seat keeps its outline.
  await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    store.run((game) => {
      let step = engine.currentStep(game);
      while (step && !step.actorId) {
        window.fixtureSkip(engine, game, step.key, "browser check");
        step = engine.currentStep(game);
      }
      return { ok: true };
    });
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await route("/table");
  assert.equal(
    await page.locator('[data-seat-badge="acting"]').count(),
    1,
    "the acting seat shows one acting text badge",
  );
  assert.match(
    await page.locator('[data-seat-badge="acting"]').innerText(),
    /Acting|Действует|Fəaliyyətdə/i,
    "the acting badge is text, not colour alone",
  );
  const actorOutline = await page.locator('[data-seat-badge="acting"]').evaluate((badge) => {
    const seat = badge.closest("[data-seat-open]");
    return seat && seat.firstElementChild ? getComputedStyle(seat.firstElementChild).boxShadow : "";
  });
  assert.ok(actorOutline && actorOutline !== "none", "the acting seat also keeps an outline");
  assert.ok(
    (await cornerRadius("[data-seat-badge]")) <= 4,
    "state badges use the table radius, not a pill",
  );
  assert.equal(
    await page.evaluate(() => {
      const badge = document.querySelector('[data-seat-badge="acting"]');
      const seat = badge?.closest("[data-seat-open]");
      return seat ? getComputedStyle(seat).animationName : "";
    }),
    "none",
    "the acting highlight is static, never a looping animation",
  );

  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    store.run((game) => {
      game.players["3"].alive = false;
      game.players["3"].voteToken = true;
      game.players["4"].alive = false;
      game.players["4"].voteToken = false;
      game.effects.push({
        id: "browser-poison",
        kind: "poison",
        sourceId: "12",
        targetId: "5",
        start: { phase: "night", number: 1 },
        expires: { phase: "night", number: 2 },
        active: true,
      });
      game.effects.push({
        id: "browser-protection",
        kind: "protected",
        sourceId: "8",
        targetId: "6",
        start: { phase: "night", number: 1 },
        expires: { phase: "night", number: 2 },
        active: true,
      });
      return { ok: true };
    });
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await route("/table");
  assert.equal(await page.locator('[data-seat-badge="dead"]').count(), 2, "dead seats say so");
  assert.equal(
    await page.locator('[data-seat-badge="ghost-vote"]').count(),
    1,
    "a dead seat with an unspent ghost vote says so",
  );
  assert.equal(
    await page.locator('[data-seat-badge="no-ghost-vote"]').count(),
    1,
    "a dead seat with a spent ghost vote says so",
  );
  assert.equal(
    await page.locator('[data-seat-badge="poison"]').count(),
    1,
    "a poisoned seat says so",
  );
  assert.equal(
    await page.locator('[data-seat-badge="protection"]').count(),
    1,
    "a protected seat says so",
  );

  // Night information card: full screen, focus in, Escape out, no command.
  const seedPoisonedFortuneTeller = async () => {
    const result = await page.evaluate(async () => {
      const { model, engine, store } = await window.PG_MODULES();
      const assignment = {
        1: "fortuneteller",
        2: "chef",
        3: "empath",
        4: "poisoner",
        5: "imp",
      };
      const game = model.createGame(5);
      Object.entries(assignment).forEach(([id]) => {
        game.players[id].name = "Player " + id;
        game.players[id].claimed = true;
      });
      game.setup.count = 5;
      game.setup.roles = [...new Set(Object.values(assignment))];
      game.setup.bluffs = [];
      const dealt = engine.dealGame(game, { assignment });
      if (!dealt.ok) return dealt;
      engine.autoSecrets(game);
      game.phase = "seat";
      const start = engine.startNight(game);
      if (!start.ok) return start;
      const poisoner = game.night.queue.find((step) => step.roleId === "poisoner");
      engine.completeStep(game, poisoner!.key, { targetIds: ["1"] });
      while (engine.currentStep(game)!.roleId !== "fortuneteller") {
        window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
      }
      const current = engine.currentStep(game);
      if (!current || current.roleId !== "fortuneteller")
        return {
          ok: false,
          errors: [{ code: "step", message: String(current && current.roleId) }],
        };
      const errors = model.validateState(game);
      if (errors.length) return { ok: false, errors };
      store.replaceState(game);
      dispatchEvent(new PopStateEvent("popstate"));
      return { ok: true };
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    await settled();
  };

  await seedPoisonedFortuneTeller();
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/table");
  await page.locator('[data-target][data-id="1"]').click();
  await page.locator('[data-target][data-id="2"]').click();
  await page.locator('[data-act="complete"]').click();
  assert.equal(
    await page.locator('[data-act="show-info"]').count(),
    0,
    "a poisoned actor is never offered the true information card",
  );
  await page.locator("[data-info-template]").fill("1 · Yes · Player 2");
  await page.locator('[data-act="show-template"]').click();
  {
    const card = page.locator("[data-player-card]");
    await card.waitFor();
    assert.equal(await page.locator(".host").isVisible(), false, "the console is hidden");
    assert.equal(await page.locator("[data-table-dock]").isVisible(), false, "the dock is hidden");
    assert.equal(
      await page.locator("[data-table-stage]").isVisible(),
      false,
      "the table is hidden",
    );
    assert.equal(await page.locator("[data-notes]").count(), 0, "host notes are not in the card");
    assert.match(
      await page.locator("[data-player-card-text]").innerText(),
      /1 · Yes · Player 2/,
      "the template text is the only information shown",
    );
    assert.equal(
      await page.evaluate(
        () =>
          document.querySelector("[data-player-card]")?.contains(document.activeElement) ?? false,
      ),
      true,
      "focus moves into the card",
    );
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.closest("#screen") !== null, {
      timeout: 2000,
    });
    assert.equal(await page.locator(".host").isVisible(), true, "closing returns to the console");
  }
  await page.keyboard.press("Escape");

  // The role card from the player list: a Drunk shows the believed role.
  await seed(12);
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/table");
  await page.locator('[data-act="roster"]').click();
  await page.waitForSelector("[data-roster]");
  assert.equal(
    await page.locator("[data-roster-player]").count(),
    12,
    "the player list carries every seat",
  );
  assert.equal(
    await page.locator('[data-roster-player="8"] [data-seat-number]').innerText(),
    "8",
    "the player list keeps the seat number",
  );
  await page.locator('[data-roster-player="8"] [data-act="role-card"]').click();
  await page.locator('[data-act="player-card"]').click();
  {
    const believed = await page.evaluate(
      () => window.PG?.roles?.find((role) => role.id === "washerwoman")?.name ?? "Washerwoman",
    );
    const drunk = await page.evaluate(
      () => window.PG?.roles?.find((role) => role.id === "drunk")?.name ?? "Drunk",
    );
    const card = page.locator("[data-player-card]");
    await card.waitFor();
    assert.match(
      await page.locator("[data-player-card-role]").innerText(),
      new RegExp(believed),
      "the Drunk's card shows the believed role",
    );
    assert.equal(
      (await card.innerText()).includes(drunk),
      false,
      "the Drunk's card never names the Drunk role",
    );
    assert.equal(await page.locator("[data-table-dock]").isVisible(), false, "the dock is hidden");
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "detached" });
  }

  // The day hub: threshold, nomination, votes and the execution result.
  await seed(15);
  await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    store.run((game) => {
      while (engine.currentStep(game)) {
        window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
      }
      engine.endNight(game);
      return { ok: true };
    });
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await route("/table");
  assert.match(
    await page.locator("[data-hub-threshold]").innerText(),
    /8/,
    "the hub shows the threshold for fifteen living players",
  );
  assert.match(
    await page.locator("[data-dawn]").innerText(),
    /nobody died|никто не погиб|heç kim ölmədi/i,
    "a night without deaths reports that nobody died",
  );
  await page.locator('[data-act="dawn-dismiss"]').click();
  assert.equal(await page.locator("[data-dawn]").count(), 0, "the dawn report is dismissible");
  assert.match(
    await page.locator("[data-nomination-none]").innerText(),
    /Номинации нет|No nomination is open|Namizədlik yoxdur/,
  );
  assert.equal(
    await page.locator('[data-act="open-nomination"]').count(),
    0,
    "the console does not open nominations",
  );
  assert.equal(
    await page.locator('[data-act="open-votes"]').count(),
    0,
    "the console does not record votes",
  );
  const dayHelpCount = await page.locator('[data-act="day-help"]').count();
  assert.ok(
    dayHelpCount === 0 || dayHelpCount === 1,
    "the dock offers at most one day-help entry, and none when the sheet is empty",
  );
  assert.equal(await page.locator('[data-act="end-day"]').count(), 1);
  for (const act of ["execute", "end-day", ...(dayHelpCount ? ["day-help"] : [])]) {
    assert.ok(
      (await cornerRadius(`[data-act="${act}"]`)) <= 4,
      `the ${act} action uses the table radius, not a pill`,
    );
  }
  assert.equal(
    await page.locator('[data-act="execute"]').isDisabled(),
    true,
    "execute waits for a selected player",
  );
  await page.locator('[data-seat-open="2"]').click();
  await page.waitForSelector("[data-player-sheet]");
  await page.locator('[data-act="player-execute"]').click();
  assert.equal(
    await page.locator('[data-act="execute"]').isEnabled(),
    true,
    "the host records the execution without entering votes",
  );
  await executeNow();
  await page.waitForSelector("[data-executed]");
  assert.match(
    await page.locator("[data-executed]").innerText(),
    /Player 2/,
    "the centre shows the executed player",
  );
  assert.match(
    await page.locator("[data-executed]").innerText(),
    /Librarian|Библиотекарь|Kitabxanaçı/,
    "the centre shows the executed role",
  );
  await page.locator('[data-act="end-day"]').click();
  await finishNight();
  assert.match(
    await page.locator("[data-dawn]").innerText(),
    /nobody died|никто не погиб|heç kim ölmədi/i,
    "the next day opens a fresh dawn report",
  );

  // A night with a death names the dead player and role and counts survivors.
  await seed(15);
  await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    store.run((game) => {
      while (engine.currentStep(game)) {
        window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
      }
      engine.kill(game, "5", "demon");
      engine.endNight(game);
      return { ok: true };
    });
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await route("/table");
  assert.equal(await page.locator("[data-dawn-death]").count(), 1, "one death is reported");
  assert.match(
    await page.locator("[data-dawn-death]").innerText(),
    /Player 5/,
    "the dawn report names the dead player",
  );
  assert.match(
    await page.locator("[data-dawn-death]").innerText(),
    /Empath|Эмпат/,
    "the dawn report names the dead role",
  );
  assert.match(
    await page.locator("[data-dawn-survivors]").innerText(),
    /14/,
    "the dawn report counts the survivors",
  );
  await page.locator('[data-act="dawn-dismiss"]').click();
  assert.equal(
    await page.locator("[data-hub-phase]").isVisible(),
    true,
    "dismissing returns to the nomination view",
  );

  // The hub hero: a saved nomination puts the tally at the centre.
  await seed(15);
  await page.evaluate(async () => {
    const { engine, store } = await window.PG_MODULES();
    store.run((game) => {
      while (engine.currentStep(game)) {
        window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
      }
      engine.endNight(game);
      game.day.nominations.push({
        id: "browser-nomination",
        nominatorId: "1",
        nomineeId: "2",
        at: new Date(0).toISOString(),
        votes: ["1", "2", "3", "4", "5"],
        count: 5,
        threshold: 8,
        recorded: true,
      });
      game.day.activeNominationId = "browser-nomination";
      return { ok: true };
    });
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/table");
  {
    const tally = page.locator("[data-nomination-tally]");
    assert.match(await tally.innerText(), /5\s*\/\s*8/, "the hub shows the tally as 5 / 8");
    assert.equal(
      await page.locator('[data-nomination-dot="filled"]').count(),
      5,
      "five threshold dots are filled",
    );
    assert.equal(
      await page.locator("[data-nomination-dot]").count(),
      8,
      "the threshold dot row matches the threshold",
    );
    const heroSize = await tally.evaluate((node) =>
      Number.parseFloat(getComputedStyle(node).fontSize),
    );
    const labelSize = await page
      .locator("[data-hub-threshold]")
      .evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize));
    assert.ok(heroSize > labelSize * 1.5, "the tally is the hub's largest numeral");
  }

  // The setup board: the roster and the step rail replace the old single card.
  await seed(8, "deal");
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    store.run((game) => {
      for (const id of ["1", "2", "3"]) game.players[id].claimed = true;
    });
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await route("/table");
  {
    const board = page.locator("[data-setup-board]");
    assert.equal(await board.count(), 1, "the setup phase renders the setup board");
    const seats = await page
      .locator("[data-board-seat]")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-board-seat")));
    assert.deepEqual(
      seats,
      ["1", "2", "3", "4", "5", "6", "7", "8"],
      "the board lists every seat in the saved order",
    );
    assert.equal(
      await page.locator('[data-board-claim="claimed"]').count(),
      3,
      "three claimed seats render as claimed",
    );
    assert.equal(
      await page.locator('[data-board-claim="unclaimed"]').count(),
      5,
      "five seats still read as unclaimed",
    );
    assert.match(
      await page.locator("[data-board-count]").innerText(),
      /3\s*\/\s*8/,
      "the board counts three claimed names out of eight",
    );
    assert.equal(await page.locator("[data-board-step]").count(), 4, "the rail names four steps");
    assert.equal(
      await page.locator('[data-board-step][aria-current="step"]').count(),
      1,
      "exactly one step is current",
    );
    assert.equal(
      await page.locator('[data-board-step][data-state="done"]').count(),
      1,
      "the roles step is done",
    );
    assert.equal(
      await page.locator('[data-board-step][data-state="pending"]').count(),
      2,
      "the seats and secrets steps are pending",
    );
    assert.equal(
      await page.locator("[data-board-primary]").getAttribute("href"),
      "/pocket/player",
      "the names step passes the device to the player route",
    );
    assert.equal(await board.locator("img").count(), 0, "the board shows no role artwork");
    assert.equal(await board.locator("[data-role]").count(), 0, "the board shows no role hook");
    const boardText = await board.innerText();
    for (const id of ["chef", "empath", "fortuneteller", "undertaker", "virgin", "poisoner", "imp"])
      assert.doesNotMatch(boardText, new RegExp("\\b" + id + "\\b", "i"), `no ${id} role text`);

    await page.setViewportSize({ width: 390, height: 844 });
    await overflow();
    const heights = await page
      .locator("[data-board-primary], [data-board-link]")
      .evaluateAll((nodes) =>
        nodes.map((node) => ({ text: node.textContent?.trim(), height: node.clientHeight })),
      );
    assert.deepEqual(
      heights.filter((entry) => entry.height < 44),
      [],
      "every board control is at least 44 px tall: " + JSON.stringify(heights),
    );
  }

  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    store.run((game) => {
      for (const id of game.order) game.players[id].claimed = true;
    });
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await route("/table");
  assert.equal(
    await page.locator("[data-board-primary]").getAttribute("href"),
    "/pocket/seat",
    "claiming every name moves the primary to the seat route",
  );
  assert.equal(
    await page.locator('[data-board-step][data-state="current"]').getAttribute("data-board-step"),
    "seats",
    "the seats step is current once every name is claimed",
  );

  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    store.run((game) => {
      game.phase = "seat";
    });
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await route("/table");
  {
    const start = page.locator('[data-board-primary][data-act="start-night"]');
    assert.equal(await start.count(), 1, "the secrets step's primary starts the first night");
    assert.equal(await start.isDisabled(), false, "a clean secrets list enables the first night");
    assert.equal(
      await page.locator('[data-board-link][href="/pocket/secrets"]').count(),
      1,
      "the secrets route stays reachable beside the primary",
    );
  }

  await seed(7);
  await route("/table");
}

async function legacyScriptSwitching() {
  await runCase("step-role-ability");

  // The dock action must never open a sheet that cannot confirm. A targeting
  // step with no target names the missing input and stays disabled until the
  // host picks a seat; the sheet appears only then.
  {
    await page.evaluate(async () => {
      const { engine, store } = await window.PG_MODULES();
      let step = engine.currentStep(store.state);
      while (step && step.targetMode === "none") {
        const applied = store.dispatch({ type: "skipStep", payload: { key: step.key } });
        if (applied.status !== "allowed") {
          const next = structuredClone(store.state);
          const entry = next.night.queue.find((candidate) => candidate.key === step!.key);
          if (entry) {
            entry.done = true;
            entry.skipped = true;
            store.replaceState(next);
          }
        }
        step = engine.currentStep(store.state);
      }
    });
    await page.waitForSelector("[data-target]");
    const action = page.locator('[data-act="complete"]');
    assert.equal(await action.isDisabled(), true, "a blocked step disables the dock action");
    assert.match(
      await action.innerText(),
      /выберите цель|choose a target/i,
      "the action names the missing target",
    );
    assert.equal(
      await page.locator('[data-act="step-confirm"]').count(),
      0,
      "a blocked step opens no sheet",
    );
    await page.locator("[data-target]").first().locator("[data-seat-name]").click();
    assert.equal(
      await page.locator("[data-target]").first().getAttribute("aria-pressed"),
      "true",
      "the seat name is part of the target control",
    );
    assert.equal(await action.isEnabled(), true, "a chosen target enables the dock action");
    await page.reload();
    await page.waitForSelector("[data-game-table]");
  }

  // The wake order lives in the menu instead of an orphaned panel.
  {
    await openTableMenu();
    assert.equal(
      await page.locator('[data-menu] [data-panel="queue"]').count(),
      1,
      "the menu shows the wake order",
    );
    assert.match(
      await page.locator('[data-menu] [data-panel="queue"]').innerText(),
      /далее|Next:/i,
      "the queue names the next wakes",
    );
    await page.locator('[data-menu] [data-act="show-order"]').click();
    assert.ok(
      (await page.locator('[data-menu] [data-panel="queue"] li').count()) > 0,
      "the full night order expands",
    );
    await page.keyboard.press("Escape");
  }

  // Seat numbers stay readable on the phone-first surface.
  {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForSelector("[data-seat-number]");
    const numbers = await page.locator("[data-seat-number]").evaluateAll((nodes) =>
      nodes.map((node) => ({
        text: node.textContent?.trim() ?? "",
        shown: getComputedStyle(node).display !== "none",
        size: parseFloat(getComputedStyle(node).fontSize),
      })),
    );
    assert.equal(numbers.length, 7, "every seat carries its number at 390 px");
    assert.ok(
      numbers.every((entry) => entry.shown && entry.text && entry.size >= 12),
      `seat numbers are visible at 12 px: ${JSON.stringify(numbers)}`,
    );
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  // The Minion introduction marks the Minion seats only while it is current.
  await runCase("minion-intro");

  await seed(7);
  await route("/table");

  // ---- end of the Velvet table window assertions --------------------------

  // Regression: switching scripts without a reload must replace the bag's
  // role pool. The old mount-time role list kept showing roles from the
  // previous script.
  await page.evaluate(async () => {
    const store = (await window.PG_MODULES()).store;
    store.reset(7);
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await route("/bag");
  await page.waitForSelector(".setup");
  await page.locator('[data-tab="manual"]').click();
  assert.equal(
    await page.locator(".bag-role").count(),
    22,
    "Trouble Brewing exposes its full roster",
  );
  // `chef` is `requires-storyteller-choice` since TB-CHEF-02 (the pinned
  // per-pair registration), so a fully verified fixture cannot include it.
  const customRoles = [
    "washerwoman",
    "mayor",
    "undertaker",
    "monk",
    "slayer",
    "soldier",
    "ravenkeeper",
    "fortuneteller",
    "butler",
    "poisoner",
    "imp",
  ];
  const customJson = JSON.stringify([
    { id: "_meta", name: "Browser Script" },
    ...customRoles.map((id) => ({ id })),
  ]);
  const supportCounts = (scope: string) =>
    page
      .locator(`${scope} [data-support-level]`)
      .evaluateAll((nodes) =>
        Object.fromEntries(
          nodes.map((node) => [node.dataset.supportLevel, Number(node.dataset.supportCount)]),
        ),
      );
  await page.locator('[data-act="script"]').click();
  await page.waitForSelector(".script-modal");
  await page.locator("details[data-script-section='clipboard'] summary").click();
  await page.locator("[data-script-text]").fill(customJson);
  await page.locator('[data-act="script-text"]').click();
  await page.waitForSelector(".script-preview");
  assert.equal(
    await page.locator('.script-preview [data-script-support="verified"]').count(),
    1,
    "a fully verified custom script shows the verified level before apply",
  );
  assert.deepEqual(
    await supportCounts(".script-preview"),
    { verified: customRoles.length, "requires-storyteller-choice": 0, unsupported: 0 },
    "the import preview shows the count in each support level",
  );
  await page.locator('[data-act="apply-script"]').click();
  await page.waitForSelector(".script-modal", { state: "detached" });
  assert.match(await page.locator(".setup-brand small").innerText(), /browser script/i);
  assert.equal(
    await page.locator(".bag-role").count(),
    72,
    "custom mode exposes the full 72-role catalog",
  );
  const shownRoles = await page
    .locator(".bag-role")
    .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.role));
  assert.ok(
    customRoles.every((id) => shownRoles.includes(id)),
    "the imported pool is part of the manual picker",
  );
  const selectedRoles = await page
    .locator(".bag-role.is-on")
    .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.role));
  assert.ok(
    selectedRoles.every((id) => customRoles.includes(id ?? "")),
    "the auto-filled bag uses only the new script's roles",
  );

  // Manual edits preserve the custom script ID. The original file must still
  // restore its contents when it is applied a second time.
  await page.locator('[data-act="edit-pool"]').click();
  await page.locator('.bag-role[data-role="slayer"]').click();
  await page.locator('[data-act="edit-pool"]').click();
  assert.equal(
    await page.evaluate(async () =>
      (await window.PG_MODULES()).store.state.script.roles.includes("slayer"),
    ),
    false,
  );
  await page.locator('[data-act="script"]').click();
  await page.locator("[data-script-file]").setInputFiles({
    name: "browser-script.json",
    mimeType: "application/json",
    buffer: Buffer.from(customJson),
  });
  await page.waitForSelector(
    `.script-preview [data-support-level="verified"][data-support-count="${customRoles.length}"]`,
  );
  await page.locator('[data-act="apply-script"]').click();
  await page.waitForSelector(".script-modal", { state: "detached" });
  assert.deepEqual(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.script.roles),
    customRoles,
  );

  // Switching back to the official script restores the full roster.
  await page.locator('[data-act="script"]').click();
  await page.waitForSelector(".script-modal");
  await page.locator('input[name="script-pick"][value="tb"]').check();
  await page.locator('[data-act="apply-script"]').click();
  await page.waitForSelector(".script-modal", { state: "detached" });
  assert.equal(
    await page.locator(".bag-role").count(),
    22,
    "Trouble Brewing roles return after the switch",
  );
  assert.equal(await page.locator('.bag-role[data-role="mayor"]').count(), 1);
  assert.equal(
    await page.locator('[data-script-support="requires-storyteller-choice"]').count(),
    1,
    "the Trouble Brewing script reports its Storyteller-choice role",
  );
  assert.deepEqual(
    await supportCounts("[data-script-support]"),
    { verified: 20, "requires-storyteller-choice": 2, unsupported: 0 },
    "the setup screen shows the Trouble Brewing counts",
  );

  // Bad Moon Rising is a real picker choice with its own 25-role pool and
  // script name; switching to it must replace the Trouble Brewing roster.
  await page.locator('[data-act="script"]').click();
  await page.waitForSelector(".script-modal");
  await page.locator('input[name="script-pick"][value="bmr"]').check();
  await page.locator('[data-act="apply-script"]').click();
  await page.waitForSelector(".script-modal", { state: "detached" });
  assert.match(await page.locator(".setup-brand small").innerText(), /bad moon rising/i);
  assert.equal(
    await page.locator(".bag-role").count(),
    25,
    "Bad Moon Rising exposes its full roster",
  );
  assert.equal(await page.locator('.bag-role[data-role="chambermaid"]').count(), 1);
  assert.equal(
    await page.locator('[data-script-support="unsupported"]').count(),
    0,
    "Bad Moon Rising has no unsupported character",
  );
  assert.deepEqual(
    await supportCounts("[data-script-support]"),
    { verified: 21, "requires-storyteller-choice": 4, unsupported: 0 },
    "Bad Moon Rising shows four Storyteller-choice roles and none unsupported",
  );
  assert.equal(
    await page.locator('.bag-role[data-role="mayor"]').count(),
    0,
    "Trouble Brewing roles are not in the Bad Moon Rising pool",
  );
  const bmrRoles = await page
    .locator(".bag-role")
    .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.role));
  assert.ok(
    bmrRoles.every((id) =>
      [
        "chambermaid",
        "courtier",
        "exorcist",
        "fool",
        "gambler",
        "gossip",
        "grandmother",
        "innkeeper",
        "minstrel",
        "pacifist",
        "professor",
        "sailor",
        "tealady",
        "goon",
        "lunatic",
        "moonchild",
        "tinker",
        "assassin",
        "devilsadvocate",
        "godfather",
        "mastermind",
        "po",
        "pukka",
        "shabaloth",
        "zombuul",
      ].includes(id ?? ""),
    ),
    "the Bad Moon Rising pool contains only Bad Moon Rising roles",
  );
  assert.equal(
    await page.locator(".bag-note.bmr-warning").count(),
    1,
    "the Bad Moon Rising host-mode warning is visible",
  );

  // Sects and Violets is the third selectable scenario with its own pool.
  await page.locator('[data-act="script"]').click();
  await page.waitForSelector(".script-modal");
  await page.locator('input[name="script-pick"][value="snv"]').check();
  await page.locator('[data-act="apply-script"]').click();
  await page.waitForSelector(".script-modal", { state: "detached" });
  assert.match(await page.locator(".setup-brand small").innerText(), /sects and violets/i);
  assert.equal(
    await page.locator(".bag-role").count(),
    25,
    "Sects and Violets exposes its full roster",
  );
  assert.equal(await page.locator('.bag-role[data-role="clockmaker"]').count(), 1);
  assert.equal(
    await page.locator('.bag-role[data-role="chambermaid"]').count(),
    0,
    "Bad Moon Rising roles are not in the Sects and Violets pool",
  );
  assert.equal(
    await page.locator(".bag-note.snv-warning").count(),
    1,
    "the Sects and Violets host-mode warning is visible",
  );

  await page.locator('[data-act="script"]').click();
  await page.waitForSelector(".script-modal");
  await page.locator('input[name="script-pick"][value="tb"]').check();
  await page.locator('[data-act="apply-script"]').click();
  await page.waitForSelector(".script-modal", { state: "detached" });
}

async function legacyBag() {
  // Issue #17: three suggested bags, preview/apply, manual editing, undo and
  // the mixed-edition block.
  await route("/bag");
  await page.waitForSelector(".setup");
  await page.locator('[data-tab="recommended"]').click();
  assert.equal(
    await page.locator(".bag-preset-card").count(),
    3,
    "three suggested bags at seven players",
  );
  await page.locator(".bag-preset-card [data-preview]").first().click();
  await page.waitForSelector(".bag-preview");
  assert.ok((await page.locator(".bag-preview .bag-token").count()) > 0);
  await page.locator('[data-act="close-preview"]').first().click();
  await page.locator(".bag-preset-card [data-apply]").first().click();
  await page.waitForSelector(".bag-status.is-ok");
  assert.equal(
    await page.locator('[data-act="deal"]').isDisabled(),
    false,
    "a valid preset enables the deal",
  );
  await page.locator('[data-tab="manual"]').click();
  assert.equal(
    await page.locator(".bag-selected .bag-token").count(),
    7,
    "the applied bag is editable in the manual picker",
  );

  await page.locator('[data-count="1"]').click();
  assert.equal(
    await page.locator(".bag-selected .bag-token").count(),
    7,
    "growing the count keeps the chosen roles",
  );
  await page.locator('[data-count="-1"]').click();

  assert.equal(await page.locator("[data-search]").count(), 0, "the manual picker has no search");
  assert.equal(await page.locator("[data-edition]").count(), 0, "no edition filter");
  assert.equal(await page.locator("[data-team-filter]").count(), 0, "no team filter");
  assert.equal(await page.locator("[data-team-group]").count(), 4, "roles are grouped by team");
  assert.equal(await page.locator(".bag-role").count(), 22, "all script roles remain visible");
  await page.locator('.bag-role[data-role="mayor"]').click();
  assert.equal(
    await page.locator(".bag-selected .bag-token").count(),
    8,
    "manual selection adds a token",
  );
  await page.locator('[data-act="undo"]').click();
  assert.equal(
    await page.locator(".bag-selected .bag-token").count(),
    7,
    "undo restores the previous bag",
  );

  // Library: save the current bag, clear it, load it back.
  await page.locator('[data-act="library"]').click();
  await page.waitForSelector("[data-library-name]");
  await page.locator("[data-library-name]").fill("Browser bag");
  await page.locator('[data-act="save-bag"]').click();
  await page.waitForFunction(
    () => document.querySelector<HTMLInputElement>("[data-library-name]")?.value === "",
  );
  await page.waitForSelector("[data-load-bag]");
  await page.locator('[data-act="close-library"]').last().click();
  await page.locator('[data-tab="manual"]').click();
  await page.locator('[data-act="clear"]').click();
  assert.equal(await page.locator(".bag-selected .bag-token").count(), 0, "clear empties the bag");
  assert.equal(
    await page.locator('[data-act="deal"]').isDisabled(),
    true,
    "an empty bag cannot be dealt",
  );
  await page.locator('[data-act="library"]').click();
  await page.locator("[data-load-bag]").first().click();
  await page.waitForFunction(
    () => document.querySelectorAll(".bag-selected .bag-token").length === 7,
  );

  // A custom draft survives a reload, and a mixed pool becomes playable in
  // explicit manual-only mode.
  await page.locator('[data-scenario="custom"]').click();
  await page.waitForSelector(".bag-pool-hint");
  await page.reload();
  await page.waitForSelector(".setup");
  assert.equal(
    await page.locator(".setup-banner.is-error").count(),
    0,
    "a short custom draft is not treated as corrupt",
  );
  assert.match(await page.locator(".setup-brand small").innerText(), /custom|свой сценарий/i);
  await page.locator('[data-act="edit-pool"]').click();
  await page.waitForSelector(".bag-pool-hint");
  for (const id of ["chef", "empath", "monk", "poisoner", "imp", "chambermaid"]) {
    await page.locator(`.bag-role[data-role="${id}"]`).click();
  }
  assert.equal(
    await page.locator('[data-mixed-mode="automatic"]').count(),
    1,
    "a certified mixed pool enters automatic mode",
  );
  assert.equal(await page.locator(".setup-banner.is-warning").count(), 0);
  assert.equal(await page.locator("[data-manual-only]").isChecked(), false);

  // Undo restores the pool, not only the bag selection.
  await page.locator('.bag-role[data-role="mayor"]').click();
  await page.locator('[data-act="undo"]').click();
  assert.equal(
    await page.evaluate(async () => {
      const { state } = (await window.PG_MODULES()).store;
      return state.script.roles.includes("mayor");
    }),
    false,
    "undo restores the custom pool",
  );

  await page.locator('[data-act="edit-pool"]').click();
  await page.locator('[data-count="-1"]').click();
  await page.locator('[data-count="-1"]').click();
  for (const id of ["chef", "empath", "chambermaid", "poisoner", "imp"]) {
    await page.locator(`.bag-role[data-role="${id}"]`).click();
  }
  await page.waitForSelector(".bag-status.is-ok");
  assert.equal(
    await page.locator('[data-act="deal"]').isDisabled(),
    false,
    "a legal mixed bag can be dealt in manual-only mode",
  );

  // The bag picker localizes in all three languages and never overflows.
  for (const [lang, manual] of [
    ["az", "Əl ilə"],
    ["ru", "Вручную"],
    ["en", "Manual"],
  ]) {
    await page.evaluate((code) => localStorage.setItem("pg.lang", code), lang);
    await page.reload();
    await page.waitForSelector(".setup");
    await page.locator('[data-tab="manual"]').click();
    const folded = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    assert.equal(
      folded((await page.locator('[data-tab="manual"]').innerText()).trim()),
      folded(manual),
      `the manual tab is localized in ${lang}`,
    );
    assert.ok((await page.locator(".bag-role b").count()) > 20, `role names render in ${lang}`);
    await overflow();
  }
  assert.equal(
    await page.locator(".bag-selected .bag-token").count(),
    5,
    "the mixed bag survives reload",
  );
  assert.equal(
    await page.locator('[data-act="deal"]').isDisabled(),
    false,
    "the saved mixed bag is ready to deal",
  );
  assert.equal(
    await page.locator("[data-manual-only]").isChecked(),
    false,
    "automatic mixed mode survives reload",
  );
  await page.locator('[data-act="deal"]').click();
  await page.waitForFunction(() => document.body.dataset.route === "player");
  assert.equal(
    (await page.locator(".player-view").count()) > 0,
    true,
    "the saved mixed bag starts the deal",
  );
  await settled();
}

async function legacyManualPlay() {
  // Mixed-edition manual gameplay: deal, empty automatic night, day and a
  // host-declared winner.
  const mixedSeeded = await page.evaluate(async () => {
    const model = (await window.PG_MODULES()).model;
    const engine = (await window.PG_MODULES()).engine;
    const store = (await window.PG_MODULES()).store;
    const game = model.createGame(5);
    game.script = {
      id: "custom-mixed",
      name: "Mixed manual",
      edition: "custom",
      source: "manual",
      roles: ["fortuneteller", "chambermaid", "monk", "poisoner", "imp"],
      manualOnly: true,
    };
    game.scriptId = game.script.id;
    game.setup.count = 5;
    game.setup.roles = ["fortuneteller", "chambermaid", "monk", "poisoner", "imp"];
    game.setup.bluffs = [];
    const assignment = { 1: "fortuneteller", 2: "chambermaid", 3: "monk", 4: "poisoner", 5: "imp" };
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.phase = "seat";
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(mixedSeeded.ok, true, JSON.stringify(mixedSeeded));
  await route("/table");
  assert.equal(await page.locator(".manual-warning").count(), 1, "manual warning on the deal card");
  await page.locator('[data-act="start-night"]').click();
  await page.waitForSelector('[data-table-dock][data-phase="night"]');
  assert.equal(
    await page.locator(".manual-warning").count(),
    1,
    "manual warning on the night card",
  );
  await page.locator('[data-act="end-night"]').click();
  await page.waitForSelector('[data-table-dock][data-phase="day"]');
  // The table menu owns the day timer and the notes; both go through the store.
  await openTableMenu();
  await page.locator('[data-act="timer-start"]').click();
  await page.waitForFunction(
    () => (document.querySelector('[data-panel="day-result"] b')?.textContent || "—") !== "—",
    undefined,
    { timeout: 3000 },
  );
  const countdown = await page.locator('[data-panel="day-result"] [data-countdown]').innerText();
  await page.waitForFunction(
    (initial) =>
      document.querySelector('[data-panel="day-result"] [data-countdown]')?.textContent !== initial,
    countdown,
    { timeout: 3000 },
  );
  await page.locator('[data-act="timer-stop"]').click();
  assert.equal(await page.locator('[data-panel="day-result"] [data-countdown]').innerText(), "—");
  await page.locator("[data-notes]").fill("Browser verification");
  await page.waitForFunction(async () => {
    const { store } = await window.PG_MODULES();
    return store.state.notes === "Browser verification";
  });
  await runCase("notes-4000");
  await page.locator('[data-act="close"]:visible').first().click();
  await openDayHelp();
  assert.equal(
    await page.locator("[data-winner-team]").count(),
    1,
    "the host can declare a winner",
  );
  await page.locator("[data-winner-team]").selectOption("evil");
  await page.locator('[data-act="declare-winner"]').click();
  await page.waitForSelector('[data-table-dock][data-phase="over"]');
  assert.match(await page.locator('[data-step="over"] h1').innerText(), /Evil|Зло/);
  await page.keyboard.press("Escape");

  // Editing a dealt custom pool requires confirmation; cancelling must leave
  // the saved game byte-for-byte intact.
  const customDealt = await page.evaluate(async () => {
    const model = (await window.PG_MODULES()).model;
    const engine = (await window.PG_MODULES()).engine;
    const store = (await window.PG_MODULES()).store;
    const { ALL_ROLES } = (await window.PG_MODULES()).rules;
    const game = model.createGame(7);
    game.script = {
      id: "custom-tb",
      name: "Custom TB",
      edition: "custom",
      source: "manual",
      roles: ALL_ROLES.slice(),
    };
    game.scriptId = game.script.id;
    game.setup.count = 7;
    game.setup.roles = [
      "chef",
      "empath",
      "fortuneteller",
      "undertaker",
      "washerwoman",
      "poisoner",
      "imp",
    ];
    game.setup.bluffs = ["librarian", "investigator", "monk"];
    const assignment = {
      1: "chef",
      2: "empath",
      3: "fortuneteller",
      4: "undertaker",
      5: "washerwoman",
      6: "poisoner",
      7: "imp",
    };
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) return dealt;
    game.order.forEach((id) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    game.phase = "deal";
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
    return { ok: true };
  });
  assert.equal(customDealt.ok, true, JSON.stringify(customDealt));
  await route("/bag");
  await page.waitForSelector(".setup");
  await page.locator('[data-tab="manual"]').click();
  await page.locator('[data-act="edit-pool"]').click();
  const savedBefore = await page.evaluate(async () => {
    const { KEY } = (await window.PG_MODULES()).store;
    return localStorage.getItem(KEY);
  });
  let cancelled = false;
  page.once("dialog", (dialog) => {
    cancelled = true;
    dialog.dismiss();
  });
  await page.locator('.bag-role[data-role="mayor"]').click();
  await settled();
  const savedAfter = await page.evaluate(async () => {
    const { KEY } = (await window.PG_MODULES()).store;
    return localStorage.getItem(KEY);
  });
  assert.equal(cancelled, true, "editing a dealt pool asks for confirmation");
  assert.equal(savedAfter, savedBefore, "cancelling leaves the saved game byte-for-byte intact");

  await seed(7);
  await route("/table");
}

async function legacyRoleSteps() {
  // Regression (issue #1): the Poisoner's step must never ask for a Mayor
  // redirection. Selecting the Mayor as a poison target shows no redirect
  // control and leaves "Complete step" enabled.
  await seedMayorNight2();
  await route("/table");
  assert.equal(await stepRole(), "poisoner", "Mayor scenario should start on the Poisoner");
  // Issue #45: an unanswered mandatory target blocks the step and explains why.
  // Issue #311: the action cannot open a sheet that cannot confirm, so the
  // dock itself states the blockage and keeps one quiet line instead of a
  // duplicate rejection preview.
  assert.equal(
    await page.locator('[data-act="complete"]').isDisabled(),
    true,
    "the Poisoner step is blocked until a target is chosen",
  );
  assert.equal(
    await page.locator('[data-act="step-confirm"]').count(),
    0,
    "a blocked step opens no sheet",
  );
  assert.equal(
    await page.locator('[data-blocker-reason="targets"]').count(),
    1,
    "the dock names the missing target",
  );
  assert.equal(
    await page.locator("[data-preview]").count(),
    0,
    "an incomplete target selection shows no duplicate preview",
  );
  assert.equal(
    await page.locator("[data-dock-quiet]").count(),
    0,
    "the blocker line replaces the quiet line",
  );
  await page.locator('[data-target][data-id="1"]').click();
  await settled();
  assert.equal(
    await page.locator('[data-blocker-reason="targets"]').count(),
    0,
    "choosing a target clears the blocking reason",
  );
  assert.match(
    await page.locator('[data-consequence="target"]').innerText(),
    /Player 1/,
    "the preview names the chosen target",
  );
  assert.equal(
    await page.locator('[data-consequence="applied"]').count(),
    1,
    "the Poisoner's poison is an applied state, not a death",
  );
  assert.equal(
    await page.locator('[data-consequence="scheduled"]').count(),
    0,
    "an expiry-only poison is not a scheduled death",
  );
  // Correcting a wrong draft clears it locally; the trigger is not applied.
  await page.locator('[data-act="reset-step"]').click();
  await settled();
  assert.equal(
    await page.locator('[data-blocker-reason="targets"]').count(),
    1,
    "clearing the step input restores the blocking reason",
  );
  assert.equal(
    await page.locator('[data-consequence="target"]').count(),
    0,
    "the cleared draft no longer previews a target",
  );
  // Desktop smoke inside the table scenario, not the PWA update flow.
  await page.setViewportSize({ width: 1440, height: 900 });
  await overflow();
  assert.equal(
    await page.locator('[data-act="complete"]').isDisabled(),
    true,
    "the desktop step stays blocked without a target",
  );
  assert.equal(
    await page.locator('[data-act="step-confirm"]').count(),
    0,
    "the desktop blocked step opens no sheet",
  );
  await page.screenshot({
    path: join(screenshots, "storyteller-step-preview-desktop.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-target][data-id="1"]').click();
  await settled();
  await page.screenshot({
    path: join(screenshots, "storyteller-step-preview-phone.png"),
    fullPage: true,
  });
  await page.locator('[data-act="complete"]').click();
  assert.equal(
    await page.locator("select[data-redirect]").count(),
    0,
    "the Poisoner's step must not offer a Mayor redirection",
  );
  assert.equal(
    await page.locator('[data-act="step-confirm"]').isEnabled(),
    true,
    "the step confirm stays enabled when the Mayor is only poisoned",
  );
  await page.screenshot({
    path: join(screenshots, "mayor-poison-poisoner-step.png"),
    fullPage: true,
  });
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  // The poisoned Mayor loses the ability, so the Imp's step also asks nothing.
  assert.equal(await stepRole(), "imp");
  await page.locator('[data-target][data-id="1"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  assert.equal(
    await page.locator("select[data-redirect]").count(),
    0,
    "a poisoned Mayor attacked by the Imp must not offer a redirection",
  );
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  const mayorDead = await page.evaluate(
    async () => (await window.PG_MODULES()).store.state.players["1"].alive,
  );
  assert.equal(mayorDead, false, "the poisoned Mayor dies to the Demon");

  // A stored redirection belongs to one victim: changing the Demon's target
  // must clear it instead of silently reusing the old replacement.
  await seedMayorNight2();
  await route("/table");
  await page.locator('[data-target][data-id="2"]').click();
  await settled();
  await completeStep();
  await settled();
  assert.equal(await stepRole(), "imp");
  await page.locator('[data-target][data-id="1"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  assert.equal(
    await page.locator("select[data-redirect]").count(),
    1,
    "a healthy Mayor still offers a redirection",
  );
  await page.locator("select[data-redirect]").selectOption("2");
  await settled();
  await page.keyboard.press("Escape");
  await page.locator('[data-target][data-id="3"]').click();
  await settled();
  await page.locator('[data-target][data-id="1"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  assert.equal(
    await page.locator("select[data-redirect]").inputValue(),
    "",
    "retargeting the Imp must reset the stored Mayor redirection to unanswered",
  );
  assert.equal(
    await page.locator('[data-act="step-confirm"]').isDisabled(),
    true,
    "the reset redirection blocks the step until the host answers again",
  );
  await page.keyboard.press("Escape");

  // A dead or protected player can be named as the Mayor's replacement, but
  // the attack then kills nobody and the Mayor survives.
  await seedMayorRedirectTargets();
  await route("/table");
  assert.equal(await stepRole(), "imp");
  await page.locator('[data-target][data-id="1"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  const redirectSelect = page.locator("select[data-redirect]");
  assert.equal(await redirectSelect.count(), 1, "a healthy Mayor offers a redirection");
  const redirectOptions = await redirectSelect.locator("option").evaluateAll((nodes) =>
    nodes.map((node) => ({
      value: (node as HTMLOptionElement).value,
      text: node.textContent?.trim() ?? "",
    })),
  );
  assert.ok(
    redirectOptions.some(
      (option) => option.value === "2" && /already dead|уже мёртв|artıq ölü/.test(option.text),
    ),
    "a dead player is offered as a replacement and labelled as no death: " +
      JSON.stringify(redirectOptions),
  );
  assert.ok(
    redirectOptions.some(
      (option) => option.value === "3" && /protected|под защитой|qorunur/.test(option.text),
    ),
    "a Monk-protected player is offered and labelled as no death",
  );
  await redirectSelect.selectOption("2");
  await settled();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  let mayorState: { mayorAlive: boolean; nightDeaths: number; protectedAlive?: boolean } =
    await page.evaluate(async () => {
      const { state } = (await window.PG_MODULES()).store;
      return {
        mayorAlive: state.players["1"].alive,
        nightDeaths: state.deaths.filter((death) => death.phase === "night" && death.number === 2)
          .length,
      };
    });
  assert.equal(mayorState.mayorAlive, true, "the Mayor survives a redirect to a dead player");
  assert.equal(mayorState.nightDeaths, 0, "a dead replacement produces no extra death");

  await seedMayorRedirectTargets();
  await route("/table");
  await page.locator('[data-target][data-id="1"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  await page.locator("select[data-redirect]").selectOption("3");
  await settled();
  await page.locator('[data-act="step-confirm"]').click();
  await settled();
  mayorState = await page.evaluate(async () => {
    const { state } = (await window.PG_MODULES()).store;
    return {
      mayorAlive: state.players["1"].alive,
      protectedAlive: state.players["3"].alive,
      nightDeaths: state.deaths.filter((death) => death.phase === "night" && death.number === 2)
        .length,
    };
  });
  assert.equal(mayorState.mayorAlive, true, "the Mayor survives a redirect to a protected player");
  assert.equal(mayorState.protectedAlive, true, "the Monk-protected replacement survives");
  assert.equal(mayorState.nightDeaths, 0, "a protected replacement produces no extra death");

  // The Sailor's drunk picker reads the same draft as the target list.
  await page.evaluate(async () => {
    const { model, engine, store, rules } = await window.PG_MODULES();
    const assignment = {
      1: "sailor",
      2: "innkeeper",
      3: "courtier",
      4: "tinker",
      5: "assassin",
      6: "shabaloth",
    };
    const game = model.createGame(6);
    game.scriptId = "bmr";
    // The script catalog is not exposed to the harness; the edition flag is
    // what routes the night into the Bad Moon Rising queue.
    game.script = {
      ...game.script,
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [...rules.BMR_ALL],
    };
    game.setup.count = 6;
    game.setup.roles = Object.values(assignment);
    game.setup.bluffs = [];
    Object.entries(assignment).forEach(([id]) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
    });
    const dealt = engine.dealGame(game, { assignment });
    if (!dealt.ok) throw new Error(JSON.stringify(dealt));
    engine.autoSecrets(game);
    game.phase = "seat";
    const start = engine.startNight(game);
    if (!start.ok) throw new Error(JSON.stringify(start));
    while (engine.currentStep(game)!.roleId !== "sailor") {
      window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
    }
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await route("/table");
  assert.equal(await stepRole(), "sailor");
  await page.locator('[data-target][data-id="2"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  assert.equal(
    await page.locator("select[data-bmr-drunk]").count(),
    1,
    "the Sailor can name the drunk target",
  );
  assert.ok(
    (await page.locator("select[data-bmr-drunk] option").allTextContents()).some((text) =>
      /Player 2/.test(text),
    ),
    "the selected target is offered as the drunk pick",
  );
  await page.keyboard.press("Escape");

  const seedBmrStep = async (roles: string[], target: string) => {
    const seeded = await page.evaluate(
      async ({ roles, target }) => {
        const { model, engine, store, rules } = await window.PG_MODULES();
        const game = model.createGame(roles.length);
        game.scriptId = "bmr";
        game.script = {
          ...game.script,
          id: "bmr",
          name: "Bad Moon Rising",
          edition: "bmr",
          roles: [...rules.BMR_ALL],
        };
        game.setup.count = roles.length;
        game.setup.roles = [...roles];
        game.setup.bluffs = [];
        game.order.forEach((id) => {
          game.players[id].name = "Player " + id;
          game.players[id].claimed = true;
        });
        const assignment = Object.fromEntries(game.order.map((id, index) => [id, roles[index]]));
        const dealt = engine.dealGame(game, { assignment });
        if (!dealt.ok) return dealt;
        engine.autoSecrets(game);
        game.phase = "seat";
        let start = engine.startNight(game);
        if (!start.ok) return start;
        for (let night = 1; night <= 2; night += 1) {
          if (game.night.queue.some((step) => step.roleId === target)) break;
          while (engine.currentStep(game)) {
            window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
          }
          if (!engine.endNight(game).ok || !engine.endDay(game).ok) break;
          start = engine.startNight(game);
          if (!start.ok) return start;
        }
        while (engine.currentStep(game)!.roleId !== target) {
          window.fixtureSkip(engine, game, engine.currentStep(game)!.key, "browser check");
        }
        store.replaceState(game);
        dispatchEvent(new PopStateEvent("popstate"));
        return { ok: true };
      },
      { roles, target },
    );
    assert.equal(seeded.ok, true, JSON.stringify(seeded));
    await settled();
  };

  await seedBmrStep(["sailor", "innkeeper", "gambler", "goon", "assassin", "shabaloth"], "gambler");
  await route("/table");
  await page.locator('[data-target][data-id="2"]').click();
  await page.locator('[data-act="complete"]').click();
  assert.equal(
    await page.locator('[data-bmr-decision="role"]').count(),
    1,
    "the Gambler guess has its own section",
  );
  assert.equal(
    await page.locator('[data-bmr-decision="marking"]').count(),
    0,
    "the engine resolves the Gambler's death, so the host records no death",
  );
  assert.equal(
    await page.locator('[data-bmr-decision="role"] [data-bmr-role]').count(),
    1,
    "the guess is inside the role decision",
  );
  await page.keyboard.press("Escape");

  await seedBmrStep(["sailor", "gambler", "courtier", "tinker", "assassin", "shabaloth"], "tinker");
  await route("/table");
  await page.locator('[data-act="complete"]').click();
  assert.equal(
    await page.locator('[data-bmr-decision="tinker"]').count(),
    1,
    "the Tinker has an explicit decision",
  );
  assert.equal(await page.locator('[data-tinker-decision="die"]').count(), 1);
  assert.equal(await page.locator('[data-tinker-decision="live"]').count(), 1);
  assert.equal(await page.locator("[data-bmr-death]").count(), 0);
  assert.equal(
    await page.locator('[role="dialog"] .bmr-warning').count(),
    0,
    "the step sheet does not repeat the tracking warning",
  );
  await page.keyboard.press("Escape");

  await page.evaluate(async () => {
    const { model, store, rules } = await window.PG_MODULES();
    const roles = ["sailor", "gambler", "tinker", "courtier", "assassin", "shabaloth"];
    const game = model.createGame(6);
    game.scriptId = "bmr";
    game.script = {
      ...game.script,
      id: "bmr",
      name: "Bad Moon Rising",
      edition: "bmr",
      roles: [...rules.BMR_ALL],
    };
    game.setup.count = 6;
    game.setup.roles = [...roles];
    game.setup.bluffs = [];
    game.order.forEach((id, index) => {
      game.players[id].name = "Player " + id;
      game.players[id].claimed = true;
      game.players[id].roleId = roles[index];
    });
    game.phase = "setup";
    store.replaceState(game);
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await route("/table");
  assert.equal(
    await page.locator(".bmr-warning").count(),
    1,
    "the deal screen shows the tracking warning once",
  );

  // The Fortune Teller may pick themself as one of the two targets.
  await seedFortuneTellerNight();
  await route("/table");
  assert.equal(await stepRole(), "fortuneteller");
  const selfButton = page.locator('[data-target][data-id="1"]');
  assert.equal(await selfButton.isDisabled(), false, "the Fortune Teller can select themself");
  await selfButton.click();
  await page.locator('[data-target][data-id="2"]').click();
  await settled();
  assert.equal(
    await page.locator('[data-act="complete"]').isEnabled(),
    true,
    "self plus another player is a complete Fortune Teller choice",
  );
  await completeStep();
  await settled();
  const fortuneGiven = await page.evaluate(async () => {
    const { state } = (await window.PG_MODULES()).store;
    const step = state.night.queue.find((candidate) => candidate.roleId === "fortuneteller");
    return { targets: step!.targetIds, given: step!.given && step!.given.value };
  });
  assert.deepEqual(fortuneGiven.targets, ["1", "2"], "self-selection is recorded as a target");
  assert.equal(fortuneGiven.given, false, "no Demon and no red herring in the pair");

  // The Lunatic sees the same Demon as the real Demon on the deal card and the
  // same card layout in the night; the real Demon's player never reaches it.
  await seedLunaticNight();
  const poName = await page.evaluate(
    () => (window.PG?.roles ?? []).find((role) => role.id === "po")?.name || "",
  );
  assert.ok(poName, "the role catalog exposes the Po name");
  await route("/player");
  await page.locator('[data-seat="0"]').click();
  assert.equal(
    (await page.locator(".player-role-name").textContent()) ?? "",
    poName,
    "the Lunatic's deal card shows the same Demon as the real Demon",
  );
  await route("/table");
  // The host points at any player as the Minion tip: pick the Townsfolk at
  // seat 3, not the real Minion at seat 7.
  await page.locator('[data-target][data-id="3"]').click();
  await settled();
  await page.locator('[data-act="complete"]').click();
  await page.locator('[data-act="show-info"]').click();
  await page.waitForSelector("[data-lunatic-card]");
  assert.equal(
    (await page.locator("[data-lunatic-mask]").textContent()) ?? "",
    "Player 1 · " + poName,
    "the Lunatic card shows their own seat as the Demon they believe they are",
  );
  const minionRows = await page
    .locator("[data-lunatic-card] [data-info-minions] li")
    .evaluateAll((nodes) =>
      nodes.map((node) => [
        node.querySelector("span")?.textContent?.trim(),
        node.querySelector("b")?.textContent?.trim(),
      ]),
    );
  assert.deepEqual(
    minionRows,
    [["3", "Player 3"]],
    "the Lunatic card lists the Storyteller's picks, not the real Minions",
  );
  const lunaticCard = await page.locator("[data-lunatic-card]").innerText();
  assert.ok(!lunaticCard.includes("Player 7"), "the real Minion does not reach the Lunatic card");
  assert.ok(
    !lunaticCard.includes("Player 8"),
    "the real Demon's player does not reach the Lunatic card",
  );
  assert.equal(
    await page.locator("[data-lunatic-card] [data-info-bluffs] > *").count(),
    3,
    "the Lunatic card lists the three bluffs",
  );
  const privateBluffs = await page.evaluate(async () => {
    const { state } = (await window.PG_MODULES()).store;
    const nameOf = (id: string) => window.PG?.roles?.find((role) => role.id === id)?.name ?? id;
    return {
      lunatic: state.setup.lunaticBluffs!.map(nameOf),
      demon: state.setup.bluffs.map(nameOf),
    };
  });
  const shownBluffs = await page
    .locator("[data-lunatic-card] [data-info-bluffs] > *")
    .allTextContents();
  assert.deepEqual(
    shownBluffs.map((name) => name.trim()),
    privateBluffs.lunatic,
    "the Lunatic card shows its independently selected in-play bluffs",
  );
  for (const name of privateBluffs.demon)
    assert.ok(
      !shownBluffs.includes(name),
      "the real Demon's distinct bluff list stays out of the Lunatic card",
    );
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // The /secrets picker must offer the Fortune Teller as their own red herring.
  await seedFortuneTellerNight();
  await route("/secrets");
  const herringOptions = await page.locator("select[data-herring] option").evaluateAll((nodes) =>
    nodes.map((node) => ({
      value: (node as HTMLOptionElement).value,
      text: node.textContent?.trim() ?? "",
    })),
  );
  assert.ok(
    herringOptions.some((option) => option.value === "1" && /Fortune Teller/.test(option.text)),
    "the Fortune Teller can be their own red herring: " + JSON.stringify(herringOptions),
  );
  await page.locator("select[data-herring]").selectOption("1");
  assert.equal(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.setup.herringId),
    "1",
    "choosing the red herring writes the command",
  );

  // Issue #45: the Imp's blocked attack on a healthy Soldier previews a
  // prevented death, not a death.
  await seedSoldierNight();
  await route("/table");
  assert.equal(await stepRole(), "imp");
  await page.locator('[data-target][data-id="1"]').click();
  await settled();
  assert.ok(
    (await page.locator('[data-consequence="prevented"]').innerText()).trim().length > 0,
    "the blocked Soldier attack is a prevented death",
  );
  assert.equal(
    await page.locator('[data-consequence="death"]').count(),
    0,
    "a prevented death is never shown as a death",
  );

  // Issue #104: a dead seat is not selectable on the Snake Charmer step, while
  // a living seat remains selectable; the engine keeps rejecting a dead target.
  await seedSnakeCharmerNight();
  await route("/table");
  assert.equal(await stepRole(), "snakecharmer");
  assert.equal(
    await page.locator('[data-target][data-id="1"]').isDisabled(),
    true,
    "the dead seat is disabled on the Snake Charmer step",
  );
  assert.equal(
    await page.locator('[data-target][data-id="2"]').isDisabled(),
    false,
    "a living seat stays selectable on the Snake Charmer step",
  );

  // Restore the seven-player game the rest of the script expects.
  await seed(7);
  await route("/table");
}

async function legacyConsoleDialogs() {
  // Issue #45: a rejected import renders its reason in the console banner.
  await openTableMenu();
  await page.locator('[data-act="import"]:visible').click();
  await page.waitForSelector("[data-import-text]");
  await page.locator("[data-import-text]").fill("not a game");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator('[data-act="apply-import"]').click();
  await page.waitForSelector("[data-rejection]");
  assert.ok(
    (await page.locator("[data-rejection]").innerText()).trim().length > 0,
    "the rejected import shows a reason",
  );
  await page.locator('[data-act="close"]').first().click();
  await page.locator('[data-act="dismiss-rejection"]').click();
  assert.equal(await page.locator("[data-rejection]").count(), 0, "the reason is dismissible");

  // Regression: a stale table Escape listener must never act on another route.
  await route("/player");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".player-view").count(), 1);
  assert.equal(await page.locator(".host").count(), 0);
  assert.equal(
    await page.evaluate(() => location.pathname),
    "/pocket/player",
    "Escape on the handoff stays on the handoff",
  );
  // Issue #150: the console opens directly after a private route. No hide
  // control, no cover and no reveal step exist any more.
  await route("/table");
  assert.equal(await page.locator(".host").count(), 1, "the console opens directly");
  assert.equal(await page.locator('[data-act="hide"]').count(), 0, "no hide control");
  assert.equal(await page.locator('[data-act="reveal"]').count(), 0, "no reveal control");
  assert.equal(await page.locator('[aria-modal="true"]').count(), 0, "no overlay on mount");
  // Exercise extracted correction and export dialogs with real DOM interaction.
  await page.locator('[data-seat-open="1"]').click();
  await page.locator('[data-correct="kind"]').selectOption("role");
  await page.locator('[data-correct="role-value"]').selectOption("chef");
  await page.locator('[data-correct="reason"]').fill("Browser verification");
  await page.locator('[data-act="apply-correction"]').click();
  assert.equal(await page.locator('[aria-modal="true"]').count(), 0);
  await openTableMenu();
  await page.locator('[data-act="export"]:visible').first().click();
  assert.match(await page.locator("textarea[readonly]").inputValue(), /pocket-grimoire/);
  await page.evaluate(() => {
    const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    try {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
      document.querySelector<HTMLButtonElement>('[data-act="copy"]')!.click();
    } finally {
      if (previous) Object.defineProperty(navigator, "clipboard", previous);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });
  await page.waitForFunction(() => {
    const field = document.querySelector<HTMLTextAreaElement>("textarea[readonly]");
    return (
      field &&
      field.value.length > 0 &&
      field === document.activeElement &&
      field.selectionStart === 0 &&
      field.selectionEnd === field.value.length
    );
  });
  const exportDownload = page.waitForEvent("download");
  await page.locator('[data-act="download"]').click();
  assert.match(
    (await exportDownload).suggestedFilename(),
    /^grimoria-tb\.json$/,
    "game export file name",
  );
  await page.locator('[data-act="close"]').click();
  await finishNight();
  await page.locator('[data-act="day-help"]').click();
  assert.equal(await page.locator("[data-virgin-form]").count(), 1);
  assert.equal(
    await page.locator('[data-act="end-day"]').isEnabled(),
    true,
    "the day transition button stays enabled",
  );
  assert.equal(
    await page.locator("[data-dock-quiet]").count(),
    1,
    "the day dock states the quiet state in one line",
  );
  await page.locator("[data-virgin-form] select").selectOption("1");
  await page.locator("[data-virgin-form] button").click();
  assert.equal(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.day.execution?.cause),
    "virgin",
  );
  await page.reload();
  await page.waitForSelector(".host");
  assert.equal(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.players["1"].name),
    "Alice",
  );

  // A bluff token opens the role card, and notes follow the store when another
  // game replaces this one.
  await openTableMenu();
  await page.locator(".host-bluffs [data-role-card]").first().click();
  assert.equal(
    await page.locator('[aria-modal="true"]').count(),
    1,
    "a bluff token opens the role card",
  );
  await page.locator('[data-act="close"]').click();
  await openTableMenu();
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const next = structuredClone(store.state);
    next.notes = "External note";
    store.replaceState(next);
  });
  await page.waitForFunction(
    () =>
      (document.querySelector("[data-notes]") as HTMLTextAreaElement | null)?.value ===
      "External note",
    undefined,
    { timeout: 3000 },
  );
  await page.locator('[data-act="close"]:visible').first().click();

  // The review owns no rule of its own; a Mutant madness needs no character
  // source, so the existing game stays untouched.
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const next = structuredClone(store.state);
    next.effects.push({
      id: "browser-madness-review",
      kind: "madness",
      madness: "mutant",
      roleId: "clockmaker",
      sourceId: "6",
      targetId: "2",
      start: { phase: "night", number: 1 },
      expires: { phase: "night", number: 2 },
      active: true,
    });
    store.replaceState(next);
  });
  await openDayHelp();
  await page.waitForSelector('[data-madness-review] [data-madness-status="pending"]');
  assert.match(
    (await page.locator("[data-preview-reason]").textContent()) ?? "",
    /Review every active madness effect/,
    "the engine preview blocks a day with an unreviewed madness effect",
  );
  await page.locator('[data-madness-reason="2"]').fill("Player stayed convincingly mad.");
  await page.locator('[data-madness-action="none"]').click();
  await page.waitForSelector('[data-madness-review] [data-madness-status="reviewed"]');
  assert.equal(
    await page.evaluate(async () => {
      const { store } = await window.PG_MODULES();
      return store.state.effects.find((effect) => effect.id === "browser-madness-review")
        ?.decidedPenalty;
    }),
    "none",
    "the Storyteller's review is stored on the madness effect",
  );
  await page.keyboard.press("Escape");
  await page.locator('[data-act="end-day"]').click();
  await finishNight();
  await page.locator('[data-seat-open="7"]').click();
  await page.waitForSelector("[data-player-sheet]");
  await page.locator('[data-act="player-execute"]').click();
  await executeNow();
  assert.equal(await page.locator(".host-review").count(), 0);
  await page.locator('[data-act="review"]').click();
  assert.equal(await page.locator(".host-review").count(), 1);
}

async function legacyPrivacyAndSeat() {
  // Privacy projection and interrupted role timer cannot overwrite another route.
  await seed(7, "deal");
  await route("/player");
  assert.equal(await page.locator(".player-card").count(), 0);
  // A publish outside the screen refreshes the picker without navigation.
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const next = structuredClone(store.state);
    next.players["2"].claimed = true;
    store.replaceState(next);
  });
  await page.waitForFunction(() => document.querySelector('[data-seat="1"]') === null, undefined, {
    timeout: 3000,
  });
  await page.locator('[data-seat="0"]').click();
  assert.equal(
    await page.locator(".player-card").count(),
    1,
    "the number tap reveals the role card",
  );
  assert.equal(await page.locator(".player-role-name").count(), 1);
  await page.locator("#player-name").fill("Alice");
  await page.locator(".player-save").click();
  assert.equal(
    await page.locator(".player-card").count(),
    0,
    "the role card hides after saving the name",
  );
  assert.equal(
    await page.locator(".player-numbers").count(),
    1,
    "the number picker returns after saving the name",
  );
  await page.locator('[data-act="back"]').click();
  await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() => Boolean(document.activeElement?.closest('[aria-modal="true"]'))),
    true,
  );
  await page.locator('[data-act="back-cancel"]').click();
  await route("/help");
  await route("/player");
  await route("/bag");
  assert.equal(
    await page.locator("#return-host").count(),
    0,
    "a setup route opens without a hand-back cover",
  );
  await page.waitForSelector(".setup");

  // The seat ring follows the store for names, but a publish never replaces an
  // order the host is editing.
  await seed(7, "deal");
  await route("/seat");
  await page.waitForSelector('.seat-item[data-index="0"]');
  const seatNames = () =>
    page
      .locator(".seat-item .seat-name")
      .evaluateAll((nodes) => nodes.map((node) => node.textContent));
  const [, secondName, thirdName, ...remainingNames] = await seatNames();
  await page.locator('.seat-item[data-index="1"]').click();
  await page.locator('.seat-item[data-index="2"]').click();
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const result = store.dispatch({ type: "claimSeat", payload: { playerId: "1", name: "Zed" } });
    if (result.status !== "allowed") throw new Error(result.reason);
  });
  await page.waitForFunction(
    () => document.querySelector('.seat-item[data-index="0"] .seat-name')?.textContent === "Zed",
    undefined,
    { timeout: 3000 },
  );
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const result = store.dispatch({
      type: "setOrder",
      payload: { order: store.state.order.slice().reverse() },
    });
    if (result.status !== "allowed") throw new Error(result.reason);
  });
  await page.waitForSelector('[data-act="use"]:disabled');
  assert.equal(
    (await page.locator('.seat-item[data-index="0"] .seat-name').textContent()) ?? "",
    "Zed",
    "a publish keeps the seat draft",
  );
  assert.deepEqual(await seatNames(), ["Zed", thirdName, secondName, ...remainingNames]);

  // Regression: dragging a seat onto another must swap them, and enter undo.
  await seed(7, "deal");
  await route("/seat");
  await page.waitForSelector('.seat-item[data-index="0"]');
  const beforeDrag = await seatNames();
  const beforeIds = await page.evaluate(async () =>
    (await window.PG_MODULES()).store.state.order.slice(),
  );
  assert.equal(
    await page.locator("aside .seat-actions").count(),
    0,
    "the left rail keeps no action block",
  );
  const seatRingBox = await page.locator("#seat-ring").boundingBox();
  const seatBarBox = await page.locator(".seat-actions").boundingBox();
  assert.ok(
    seatRingBox && seatBarBox && seatBarBox.y > seatRingBox.y,
    "the actions render under the ring",
  );
  assert.equal(
    await page.locator('.seat-actions a[href$="/player"]').count(),
    1,
    "one player control remains",
  );
  assert.equal(
    await page.locator('.seat-actions a[href$="/secrets"]').count(),
    0,
    "the seat screen keeps no secrets shortcut",
  );
  await page.locator("#seat-ring").scrollIntoViewIfNeeded();
  assert.equal(
    await page.locator("#seat-ring [data-table-rail]").count(),
    1,
    "the seat ring renders the table rail",
  );
  assert.equal(
    await page.locator("#seat-ring [data-table-felt]").count(),
    1,
    "the seat ring renders the table felt",
  );
  const seatFelt = await page.locator("#seat-ring [data-table-felt]").evaluate((node) => {
    const style = getComputedStyle(node);
    return { backgroundImage: style.backgroundImage, boxShadow: style.boxShadow };
  });
  assert.match(seatFelt.backgroundImage, /radial-gradient/, "the seat felt is one radial surface");
  const seatRailShadow = await page
    .locator("#seat-ring [data-table-rail]")
    .evaluate((node) => getComputedStyle(node).boxShadow);
  assert.ok(seatRailShadow !== "none", "the seat ring rail carries the surface shadow");
  const medallions = await page.locator("[data-seat-medallion]").evaluateAll((nodes) =>
    nodes.map((node) => {
      const style = getComputedStyle(node);
      const box = node.getBoundingClientRect();
      const value = style.borderTopLeftRadius;
      const round = value.endsWith("%")
        ? parseFloat(value) >= 50
        : parseFloat(value) >= box.height / 2 - 0.5;
      return { clip: style.clipPath, round, width: box.width, height: box.height };
    }),
  );
  assert.equal(medallions.length, beforeDrag.length, "every seat renders a medallion");
  assert.deepEqual(
    medallions.filter((medallion) => !medallion.round),
    [],
    "every medallion is round",
  );
  assert.deepEqual(
    medallions.filter((medallion) => medallion.clip !== "none"),
    [],
    "no medallion keeps the amber hexagon clip",
  );
  assert.equal(
    await page.locator("[data-seat-count]").innerText(),
    String(beforeDrag.length),
    "the centre count equals the rendered seats",
  );
  assert.equal(
    await page.locator("[data-seat-dead]").getAttribute("data-seat-dead"),
    "0",
    "the centre reports the dead count",
  );
  const dragFrom = await page.locator('.seat-item[data-index="0"]').boundingBox();
  const dragTo = await page.locator('.seat-item[data-index="2"]').boundingBox();
  assert.ok(dragFrom && dragTo, "the ring renders the dragged seat and the target");
  await page.mouse.move(dragFrom.x + dragFrom.width / 2, dragFrom.y + dragFrom.height / 2);
  await page.mouse.down();
  await page.mouse.move(dragTo.x + dragTo.width / 2, dragTo.y + dragTo.height / 2, { steps: 12 });
  await page.mouse.up();
  await settled();
  assert.deepEqual(
    await seatNames(),
    [beforeDrag[2], beforeDrag[1], beforeDrag[0], ...beforeDrag.slice(3)],
    "a drag swaps the picked seat with the drop target",
  );
  assert.equal(
    await page.locator(".seat-item.is-selected").count(),
    0,
    "a drag leaves no seat selected",
  );
  assert.equal(
    (await page.locator(".seat-status").textContent())?.trim(),
    `${beforeDrag[0]} now sits at seat 3.`,
    "the drag announces the arriving player",
  );
  assert.equal(
    await page.locator('[data-act="undo"]').isDisabled(),
    false,
    "a drag enters the undo history",
  );
  await page.locator('[data-act="undo"]').click();
  assert.deepEqual(await seatNames(), beforeDrag, "undo restores the dragged order");

  // Click pairing swaps the same way and announces the arriving player.
  await page.locator('.seat-item[data-index="0"]').click();
  await page.locator('.seat-item[data-index="2"]').click();
  assert.deepEqual(
    await seatNames(),
    [beforeDrag[2], beforeDrag[1], beforeDrag[0], ...beforeDrag.slice(3)],
    "clicking two seats swaps them",
  );
  assert.equal(
    (await page.locator(".seat-status").textContent())?.trim(),
    `${beforeDrag[0]} now sits at seat 3.`,
    "the click swap announces the arriving player",
  );

  const clickedOrder = [beforeDrag[2], beforeDrag[1], beforeDrag[0], ...beforeDrag.slice(3)];

  // The history is a stack: two swaps, two undos return to the click swap.
  await page.locator('.seat-item[data-index="0"]').click();
  await page.locator('.seat-item[data-index="1"]').click();
  await page.locator('.seat-item[data-index="2"]').click();
  await page.locator('.seat-item[data-index="3"]').click();
  await page.locator('[data-act="undo"]').click();
  await page.locator('[data-act="undo"]').click();
  assert.deepEqual(await seatNames(), clickedOrder, "two undos restore two swaps");

  // Shuffle reorders the draft (retry once for the identity permutation) and
  // undo restores it.
  await page.locator('[data-act="shuffle"]').click();
  let shuffledOrder = await seatNames();
  if (JSON.stringify(shuffledOrder) === JSON.stringify(clickedOrder)) {
    await page.locator('[data-act="undo"]').click();
    await page.locator('[data-act="shuffle"]').click();
    shuffledOrder = await seatNames();
  }
  assert.notDeepEqual(shuffledOrder, clickedOrder, "shuffle reorders the draft");
  assert.equal((await page.locator(".seat-status").textContent())?.trim(), "Seats shuffled.");
  assert.equal(
    await page.locator('[data-act="undo"]').isDisabled(),
    false,
    "shuffle enters the history",
  );
  await page.locator('[data-act="undo"]').click();
  assert.deepEqual(await seatNames(), clickedOrder, "undo restores the shuffled order");

  // A language switch must not remount the screen and lose the draft.
  const seatLang = await page.evaluate(() => document.documentElement.lang);
  const otherLang = seatLang === "en" ? "ru" : "en";
  await chooseLanguage(otherLang);
  await page.waitForFunction((lang) => document.documentElement.lang === lang, otherLang);
  assert.equal(
    (await page.locator(".seat-title > span").first().textContent())?.trim(),
    otherLang === "ru" ? "Порядок мест" : "Seat order",
    "the language switch translates the screen",
  );
  await page.waitForFunction(
    (expected) =>
      JSON.stringify(
        [...document.querySelectorAll(".seat-item .seat-name")].map((node) => node.textContent),
      ) === JSON.stringify(expected),
    clickedOrder,
  );
  assert.equal(
    await page.locator('[data-act="undo"]').isDisabled(),
    false,
    "the draft and its history survive a language switch",
  );

  // The use action is the only commit; from deal it moves the game to seat and
  // continues to secrets. The saved order must equal the order on the ring.
  const displayedNames = await seatNames();
  const displayedIds = await page.evaluate(async (names) => {
    const { store } = await window.PG_MODULES();
    const byName = new Map(
      Object.entries(store.state.players).map(([id, player]) => [player.name, id]),
    );
    return names.map((name) => byName.get(name));
  }, displayedNames);
  await page.locator('[data-act="use"]').click();
  await page.waitForFunction(() => document.body.dataset.route === "secrets");
  const savedOrder = await page.evaluate(async () =>
    (await window.PG_MODULES()).store.state.order.slice(),
  );
  assert.deepEqual(
    savedOrder,
    [beforeIds[2], beforeIds[1], beforeIds[0], ...beforeIds.slice(3)],
    "the use action commits the draft",
  );
  assert.deepEqual(savedOrder, displayedIds, "the saved order equals the displayed order");
  const savedSeats = await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    return store.state.order.map((id) => store.state.players[id]?.seat);
  });
  assert.deepEqual(
    savedSeats,
    displayedIds.map((_, index) => index + 1),
    "each player seat matches its position",
  );
  await route("/seat");
  await page.waitForSelector('.seat-item[data-index="0"]');
  assert.deepEqual(await seatNames(), displayedNames, "the ring shows the committed order");

  // The action dock wraps at a phone width without shrinking its controls.
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/seat");
  await page.waitForSelector('.seat-item[data-index="0"]');
  await overflow();
  const actionHeights = await page
    .locator(".seat-actions .btn")
    .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  assert.equal(actionHeights.length, 4, "four actions render in the dock");
  assert.deepEqual(
    actionHeights.filter((height) => height < 44),
    [],
    "every action is at least 44 pixels high",
  );
  await route("/table");
  await seed(15, "deal");
  await route("/seat");
  await page.waitForSelector('.seat-item[data-index="0"]');
  assert.equal(await page.locator(".seat-item").count(), 15, "the ring renders fifteen seats");
  assert.equal(
    await page.locator(".seat-name:visible").count(),
    15,
    "all fifteen names stay visible on the seat ring",
  );
  await overflow();
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function legacyRoutesAndSheet() {
  // Full night/day transition at tablet size using a 12-player game.
  await page.setViewportSize({ width: 1024, height: 900 });
  await route("/table");
  await seed(12);
  await finishNight();
  await overflow();
  await page.locator('[data-act="end-day"]').click();
  await page.screenshot({ path: join(screenshots, "tablet-night.png"), fullPage: true });
  for (const lang of ["ru", "en", "az"]) {
    await chooseLanguage(lang);
    await overflow();
  }
  await page.setViewportSize({ width: 360, height: 800 });
  await overflow();
  await page.screenshot({ path: join(screenshots, "phone-az.png"), fullPage: true });

  // All production routes and locale sheets remain usable at narrow and wide sizes.
  for (const width of [360, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of [
      "/bag",
      "/seat",
      "/secrets",
      "/help",
      "/sheet/en",
      "/sheet/ru",
      "/sheet/az",
      "/demo",
      "/table",
    ]) {
      await page.evaluate((path) => {
        history.pushState(null, "", path);
        dispatchEvent(new PopStateEvent("popstate"));
      }, "/pocket" + path);
      const marker = {
        "/bag": ".setup",
        "/seat": ".seat-ring, [data-seat-locked]",
        "/secrets": ".secrets-head",
      }[path];
      if (marker) await page.waitForSelector(marker);
      await settled();
      await overflow();
    }
  }

  // App bar menu (issue #141): one burger below 1440 px so the grouped list
  // never wraps, the inline row at desktop, and the same panel on the
  // string-composed screens.
  await page.setViewportSize({ width: 390, height: 844 });
  await route("/table");
  await page.waitForSelector(".host");
  const menuToggle = page.locator("[data-app-bar-toggle]");
  const menuPanel = page.locator("[data-app-bar-menu]");
  assert.equal(await menuToggle.isVisible(), true, "the burger renders at 390 px");
  assert.equal(await menuPanel.isVisible(), false, "the menu starts closed");
  assert.equal(await menuToggle.getAttribute("aria-expanded"), "false");
  await menuToggle.click();
  assert.equal(await menuToggle.getAttribute("aria-expanded"), "true");
  assert.equal(await menuPanel.isVisible(), true);
  assert.equal(
    await menuPanel.locator(".lang-switch").isVisible(),
    true,
    "the language switch lives in the panel",
  );
  const menuHrefs = await menuPanel
    .locator("a")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href") || ""));
  assert.ok(
    menuHrefs.includes(new URL(url).pathname),
    `the panel links the home page: ${JSON.stringify(menuHrefs)}`,
  );
  for (const name of ["table", "bag", "seat", "secrets", "player", "sheet", "help"]) {
    assert.ok(
      menuHrefs.some((href) => href.endsWith("/" + name)),
      `the panel links /${name}: ${JSON.stringify(menuHrefs)}`,
    );
  }
  const gameBeforeMenu = await page.evaluate(() => localStorage.getItem("pg.game.v4"));
  await page.keyboard.press("Escape");
  assert.equal(await menuToggle.getAttribute("aria-expanded"), "false", "Escape closes the menu");
  assert.equal(await menuPanel.isVisible(), false);
  assert.equal(
    await page.evaluate(() => document.activeElement?.hasAttribute("data-app-bar-toggle")),
    true,
    "Escape returns focus to the toggle",
  );
  assert.equal(
    await page.evaluate(() => localStorage.getItem("pg.game.v4")),
    gameBeforeMenu,
    "the menu never writes the game",
  );
  await menuToggle.click();
  await page.evaluate(() =>
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
  );
  assert.equal(await menuPanel.isVisible(), false, "an outside press closes the menu");
  await menuToggle.click();
  await menuPanel.locator('a[href$="/bag"]').click();
  await page.waitForSelector(".setup");
  assert.equal(
    await page.locator("[data-app-bar-toggle]").getAttribute("aria-expanded"),
    "false",
    "the next screen starts closed",
  );
  assert.equal(await page.locator("[data-app-bar-menu]").isVisible(), false);

  await page.setViewportSize({ width: 360, height: 640 });
  await route("/table");
  await page.waitForSelector(".host");
  await page.locator("[data-app-bar-toggle]").click();
  await overflow();
  const menuRows = await page
    .locator("[data-app-bar-menu] a")
    .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  assert.ok(
    menuRows.every((height) => height >= 44),
    "every menu row is 44 px: " + JSON.stringify(menuRows),
  );

  await page.setViewportSize({ width: 1024, height: 768 });
  await route("/table");
  await page.waitForSelector(".host");
  // The panel keeps its open state across a rotation, so close it first: the
  // height below measures the bar with its menu shut.
  await page.keyboard.press("Escape");
  await settled();
  assert.equal(
    await page.locator("[data-app-bar-toggle]").isVisible(),
    true,
    "1024 px keeps the list in the burger instead of wrapping it",
  );
  assert.equal(await page.locator("[data-app-bar-menu]").isVisible(), false);
  const barHeight = await page
    .locator("[data-app-bar-toggle]")
    .evaluate((node) => node.closest("header")?.clientHeight ?? 0);
  assert.ok(barHeight <= 64, "the bar stays one row at 1024 px: " + barHeight);

  await page.setViewportSize({ width: 1440, height: 900 });
  await route("/table");
  await page.waitForSelector(".host");
  assert.equal(
    await page.locator("[data-app-bar-toggle]").isVisible(),
    false,
    "no burger at desktop",
  );
  assert.equal(
    await page.locator("[data-app-bar-menu]").isVisible(),
    true,
    "the inline navigation stays visible",
  );
  assert.equal(await page.locator("[data-app-bar-menu] .lang-switch").isVisible(), true);
  assert.ok((await page.locator("[data-app-bar-menu] a").count()) >= 8);

  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/help", "/demo"]) {
    await route(path);
    await page.waitForSelector("#screen > *");
    assert.equal(
      await page.locator("[data-app-bar-toggle]").isVisible(),
      true,
      `${path} renders the burger`,
    );
    await page.locator("[data-app-bar-toggle]").click();
    assert.equal(
      await page.locator("[data-app-bar-menu]").isVisible(),
      true,
      `${path} opens the panel`,
    );
    assert.equal(
      await page.locator("[data-app-bar-menu] .lang-switch").isVisible(),
      true,
      `${path} keeps the language control in the panel`,
    );
    await page.keyboard.press("Escape");
    if (path === "/demo") {
      await page.locator('[data-act="next"]').click();
      await page.locator("[data-app-bar-toggle]").click();
      assert.equal(
        await page.locator("[data-app-bar-menu]").isVisible(),
        true,
        "the demo re-render keeps the menu usable",
      );
      await page.keyboard.press("Escape");
    }
  }
  await route("/help");
  await page.waitForSelector("#screen > *");
  await page.locator("[data-app-bar-toggle]").click();
  await page.locator("[data-app-bar-menu] .lang-switch").selectOption("en");
  await page.waitForFunction(() => document.documentElement.lang === "en");
  assert.equal(
    new URL(page.url()).pathname.endsWith("/help"),
    true,
    "the panel language change keeps the route",
  );
  await page.keyboard.press("Escape");

  // Role sheet scenario selector (issue #14): edition filtering, a separate
  // Travellers toggle, language/reload persistence and game-state isolation.
  await page.setViewportSize({ width: 390, height: 844 });
  const sheetGame = await page.evaluate(async () => {
    const { KEY } = (await window.PG_MODULES()).store;
    return localStorage.getItem(KEY);
  });
  const sheetTeamCounts = () =>
    page
      .locator(".sheet-team")
      .evaluateAll((nodes) =>
        Object.fromEntries(
          nodes.map((node) => [
            node.dataset.team,
            Number(node.querySelector(".sheet-team-count")?.textContent ?? ""),
          ]),
        ),
      );
  await sheetRoute("/sheet/en");
  await page.waitForSelector(".sheet-page");
  assert.equal(
    await page.locator('[data-scenario="tb"]').getAttribute("aria-pressed"),
    "true",
    "the sheet defaults to the active Trouble Brewing game",
  );
  assert.equal(await page.locator(".sheet-role").count(), 22, "Trouble Brewing shows its 22 roles");
  assert.deepEqual(await sheetTeamCounts(), { townsfolk: 13, outsider: 4, minion: 4, demon: 1 });
  assert.equal(
    await page.locator(".sheet-team[data-team='traveller']").count(),
    0,
    "Travellers stay out of the scenario count",
  );
  assert.match(
    (await page.locator("[data-sheet-summary]").textContent()) ?? "",
    /Trouble Brewing · 22 roles/,
  );
  const composition = () =>
    page
      .locator("[data-sheet-composition] tbody tr")
      .evaluateAll((rows) =>
        Object.fromEntries(
          rows.map((row) => [
            row.dataset.team,
            [...row.querySelectorAll("td")].map((cell) => Number(cell.textContent)),
          ]),
        ),
      );
  assert.deepEqual(
    await composition(),
    {
      townsfolk: [3, 3, 5, 5, 5, 7, 7, 7, 9, 9, 9],
      outsider: [0, 1, 0, 1, 2, 0, 1, 2, 0, 1, 2],
      minion: [1, 1, 1, 1, 1, 2, 2, 2, 3, 3, 3],
      demon: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    },
    "the sheet shows the official 5 to 15 player composition",
  );
  await overflow();

  await page.locator('[data-scenario="bmr"]').click();
  await page.waitForFunction(() => document.querySelectorAll(".sheet-role").length === 25);
  assert.deepEqual(await sheetTeamCounts(), { townsfolk: 13, outsider: 4, minion: 4, demon: 4 });
  assert.equal(
    await page.locator('[data-role-id="mayor"]').count(),
    0,
    "Trouble Brewing roles leave the Bad Moon Rising sheet",
  );
  assert.equal(await page.locator('[data-role-id="chambermaid"]').count(), 1);
  assert.match(
    (await page.locator("[data-sheet-summary]").textContent()) ?? "",
    /Bad Moon Rising · 25 roles/,
  );
  await overflow();

  await page.locator('[data-scenario="snv"]').click();
  await page.waitForFunction(() => document.querySelectorAll(".sheet-role").length === 25);
  assert.deepEqual(await sheetTeamCounts(), { townsfolk: 13, outsider: 4, minion: 4, demon: 4 });
  assert.equal(await page.locator('[data-role-id="clockmaker"]').count(), 1);
  assert.equal(await page.locator('[data-role-id="chambermaid"]').count(), 0);
  assert.match(
    (await page.locator("[data-sheet-summary]").textContent()) ?? "",
    /Sects and Violets · 25 roles/,
  );

  await page.locator('[data-scenario="all"]').click();
  await page.waitForFunction(() => document.querySelectorAll(".sheet-role").length === 72);
  assert.deepEqual(await sheetTeamCounts(), { townsfolk: 39, outsider: 12, minion: 12, demon: 9 });
  assert.equal(await page.locator('[data-role-id="mayor"]').count(), 1);
  assert.equal(await page.locator("[data-travellers]").getAttribute("aria-pressed"), "false");

  // Native buttons keep the filter keyboard-operable.
  await page.locator('[data-scenario="tb"]').focus();
  await page.keyboard.press("Space");
  await page.waitForFunction(() => document.querySelectorAll(".sheet-role").length === 22);
  assert.equal(await page.locator('[data-scenario="tb"]').getAttribute("aria-pressed"), "true");

  // Travellers are a separate, explicitly labelled section, not a fifth team.
  await page.locator("[data-travellers]").click();
  await page.waitForSelector(".sheet-travellers");
  assert.equal(
    await page.locator(".sheet-sections > .sheet-team").count(),
    4,
    "Travellers are not mixed into the scenario teams",
  );
  assert.equal(
    (await page.locator(".sheet-travellers .sheet-team-count").textContent()) ?? "",
    "5",
  );
  assert.equal(await page.locator(".sheet-travellers .sheet-role").count(), 5);
  assert.match(
    (await page.locator(".sheet-travellers-note").textContent()) ?? "",
    /Outside the selected scenario/,
  );
  assert.equal(await page.locator("[data-travellers]").getAttribute("aria-pressed"), "true");
  await overflow();

  // The app bar menu is the only navigation surface: the sheet header carries
  // no route link and no language control of its own (issue #151).
  assert.equal(
    await page.locator(".sheet-head a").count(),
    0,
    "the sheet header repeats no navigation",
  );
  await page.locator("[data-app-bar-toggle]").click();
  await page.locator("[data-app-bar-menu]").waitFor({ state: "visible" });
  assert.equal(
    await page.locator('[data-app-bar-menu] a[href$="/table"]').count(),
    1,
    "the panel carries the table link",
  );
  assert.equal(
    await page.locator('[data-app-bar-menu] a[href$="/help"]').count(),
    1,
    "the panel carries the Help link",
  );
  assert.equal(
    await page.locator("[data-app-bar-menu] .lang-switch").isVisible(),
    true,
    "the panel carries the language control",
  );
  await page.keyboard.press("Escape");

  // Language switching and reload keep both preferences.
  await page.locator('[data-scenario="bmr"]').click();
  await page.waitForFunction(
    () => document.querySelectorAll(".sheet-sections > .sheet-team").length === 4,
  );
  for (const [lang, allLabel, travellersLabel] of [
    ["ru", "Все сценарии", "Странники"],
    ["az", "Bütün ssenarilər", "Səyahətçilər"],
  ]) {
    await chooseLanguage(lang);
    await page.waitForFunction(
      (code) =>
        document.documentElement.lang === code && location.pathname.endsWith("/sheet/" + code),
      lang,
    );
    assert.equal(
      await page.locator('[data-scenario="bmr"]').getAttribute("aria-pressed"),
      "true",
      `the scenario survives ${lang}`,
    );
    assert.equal(
      await page.locator("[data-travellers]").getAttribute("aria-pressed"),
      "true",
      `the Travellers toggle survives ${lang}`,
    );
    assert.match(
      (await page.locator('[data-scenario="all"]').textContent()) ?? "",
      new RegExp(allLabel),
    );
    assert.match(
      (await page.locator("[data-travellers]").textContent()) ?? "",
      new RegExp(travellersLabel),
    );
    assert.equal(await page.locator(".sheet-role").count(), 30, "25 BMR + 5 Travellers");
    await overflow();
  }
  await page.reload();
  await page.waitForSelector(".sheet-page");
  await page.waitForFunction(() => document.body.dataset.route === "sheet");
  assert.equal(
    await page.locator('[data-scenario="bmr"]').getAttribute("aria-pressed"),
    "true",
    "the scenario survives a reload",
  );
  assert.equal(
    await page.locator("[data-travellers]").getAttribute("aria-pressed"),
    "true",
    "the Travellers toggle survives a reload",
  );
  assert.equal(await page.locator(".sheet-role").count(), 30);
  await overflow();

  // The filter is a UI preference: the saved game stays byte-for-byte intact.
  assert.equal(
    await page.evaluate(async () => {
      const { KEY } = (await window.PG_MODULES()).store;
      return localStorage.getItem(KEY);
    }),
    sheetGame,
    "the sheet filter must not write the saved game",
  );
  assert.equal(await page.evaluate(() => localStorage.getItem("pg.sheetScenario")), "bmr");

  // Native sheet: role counts per language, the Travellers section, route
  // disposal in both directions and no write to the saved game.
  for (const code of ["ru", "en", "az"]) {
    // The sheet reads the scenario preference at mount; leave the route so it
    // remounts with the preference set below.
    await route("/table");
    await page.evaluate(() => {
      localStorage.setItem("pg.sheetScenario", "all");
      localStorage.setItem("pg.sheetTravellers", "false");
    });
    await sheetRoute(`/sheet/${code}`);
    await page.waitForSelector(".sheet-page");
    await page.waitForFunction((lang) => document.documentElement.lang === lang, code);
    await page.waitForFunction(() => document.querySelectorAll(".sheet-role").length === 72);
    assert.equal(
      await page.locator(".sheet-sections > .sheet-team").count(),
      4,
      `${code}: four standard teams`,
    );
    assert.equal(
      await page.locator(".sheet-travellers").count(),
      0,
      `${code}: Travellers start hidden`,
    );
    assert.equal(await page.locator("[data-travellers]").getAttribute("aria-pressed"), "false");
    await page.locator("[data-travellers]").click();
    await page.waitForSelector(".sheet-travellers");
    assert.equal(
      await page.locator(".sheet-travellers .sheet-role").count(),
      15,
      `${code}: every scenario's five Travellers`,
    );
    assert.equal(
      await page.locator(".sheet-role").count(),
      87,
      `${code}: 72 standard roles and 15 Travellers`,
    );
    assert.equal(
      await page.locator(".sheet-sections > .sheet-team").count(),
      4,
      `${code}: Travellers stay separate`,
    );
    await sheetLegibility([320, 360, 390, 768, 1280, 1440], 87);
    await page.setViewportSize({ width: 390, height: 844 });
    await settled();
    await overflow();
  }
  assert.equal(
    await page.evaluate(async () => {
      const { KEY } = (await window.PG_MODULES()).store;
      return localStorage.getItem(KEY);
    }),
    sheetGame,
    "the native sheet never writes the saved game",
  );

  // Every role row opens its own advice. The dialog leads with the main tip,
  // previews the rest, keeps the nested wiki bullets and closes on Escape.
  await sheetRoute("/sheet/en");
  await page.waitForSelector(".sheet-page");
  await page.locator('[data-scenario="tb"]').click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".sheet-role").length >= 22 &&
      document.querySelector('[data-role-tips="chef"]') !== null,
  );
  assert.equal(
    await page.locator('[data-role-tips="chef"]').innerText(),
    "TIPS",
    "the control is labelled in the current locale",
  );
  await page.locator('[data-role-tips="chef"]').click();
  await page.waitForSelector('[data-tips-dialog="chef"]');
  const chefTips = await page.evaluate(() => {
    const dialog = document.querySelector<HTMLElement>('[data-tips-dialog="chef"]');
    if (!dialog) return null;
    return {
      main: dialog.firstElementChild?.textContent ?? "",
      preview: dialog.querySelectorAll(":scope > div > ul > li").length,
      bluff: dialog.querySelector("h3")?.textContent ?? "",
      more: Array.from(dialog.querySelectorAll("button")).map((b) => b.textContent),
      source: dialog.lastElementChild?.textContent ?? "",
    };
  });
  assert.ok(chefTips && chefTips.main.length > 20, "the dialog leads with the main tip");
  assert.equal(chefTips.preview, 3, "three tips show before the control expands them");
  assert.match(chefTips.bluff, /Bluffing/, "the bluff section is named");
  assert.match(chefTips.more.join(" "), /Show all/, "the expand control names the remainder");
  assert.match(chefTips.source, /wiki/i, "the dialog marks the text as wiki advice");
  await page.locator('[data-tips-dialog="chef"] button:has-text("Show all")').first().click();
  assert.equal(
    await page.locator('[data-tips-dialog="chef"] > div > ul > li').count(),
    8,
    "expanding shows every remaining Chef tip",
  );
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-tips-dialog="chef"]', { state: "detached" });

  await page.locator('[data-scenario="snv"]').click();
  await page.waitForSelector('[data-role-id="philosopher"]');
  await page.locator('[data-role-tips="philosopher"]').scrollIntoViewIfNeeded();
  await page.locator('[data-role-tips="philosopher"]').click();
  await page.waitForSelector('[data-tips-dialog="philosopher"]');
  assert.ok(
    (await page.locator('[data-tips-dialog="philosopher"] li li').count()) > 5,
    "the nested wiki bullets survive into the dialog",
  );
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-tips-dialog="philosopher"]', { state: "detached" });

  await sheetRoute("/sheet/ru");
  await page.waitForSelector(".sheet-page");
  await page.locator('[data-scenario="tb"]').click();
  await page.waitForSelector('[data-role-id="chef"]');
  await page.locator('[data-role-tips="chef"]').click();
  await page.waitForSelector('[data-tips-dialog="chef"]');
  assert.match(
    (await page.locator('[data-tips-dialog="chef"] p').first().textContent()) ?? "",
    /[А-Яа-я]/,
    "the Russian sheet shows the Russian advice",
  );
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-tips-dialog="chef"]', { state: "detached" });

  await sheetRoute("/sheet/en");
  await page.waitForSelector(".sheet-page");
  await route("/table");
  await page.waitForSelector(".host");
  assert.equal(await page.locator(".sheet-page").count(), 0, "leaving the sheet unmounts it");
  await sheetRoute("/sheet/en");
  await page.waitForSelector(".sheet-page");
  assert.equal(await page.locator(".host").count(), 0, "the sheet disposes the previous screen");

  // One stylesheet ships from the origin, and the document surface still
  // carries the pre-migration typography. The per-element comparison against
  // the recorded baseline lives in scripts/style-parity.ts.
  await route("/table");
  await page.waitForSelector(".host");
  assert.equal(
    await page.evaluate(() => document.querySelectorAll("link[rel='stylesheet']").length),
    1,
    "the document loads one stylesheet",
  );
  const surface = await page.evaluate(() => {
    const body = getComputedStyle(document.body);
    return {
      fontSize: body.fontSize,
      lineHeight: body.lineHeight,
      fontFamily: body.fontFamily,
      margin: body.margin,
    };
  });
  assert.equal(surface.fontSize, "14px", "the body font size is unchanged");
  assert.equal(surface.lineHeight, "20.3px", "the body line height is unchanged");
  assert.match(surface.fontFamily, /Golos Text/, "the body uses the store prose face");
  assert.equal(surface.margin, "0px", "the base layer keeps the margin reset");

  // Shared dialog contract: focus in, Escape, overlay and close control,
  // focus restore, accessible name, aria-modal and a 390 px viewport.
  await page.evaluate(async () => {
    const container = document.createElement("div");
    container.id = "dialog-probe";
    container.style.cssText = "position:fixed;left:4px;top:4px;z-index:900";
    document.body.append(container);
    window.__dialogProbe = (await window.PG_MODULES()).probe.mountDialogProbe(container);
  });
  const dialog = page.locator("[role='dialog']");
  await page.locator("#probe-open").click();
  await dialog.waitFor();
  assert.equal(
    await dialog.getAttribute("aria-modal"),
    "true",
    "the dialog is modal for assistive technology",
  );
  assert.equal(
    await page.evaluate(() => {
      const element = document.querySelector("[role='dialog']");
      const labelledBy = element?.getAttribute("aria-labelledby");
      return labelledBy ? (document.getElementById(labelledBy)?.textContent ?? null) : null;
    }),
    "Probe dialog",
    "the dialog has an accessible name",
  );
  assert.equal(
    await page.evaluate(
      () => document.querySelector("[role='dialog']")?.contains(document.activeElement) ?? false,
    ),
    true,
    "focus moves inside the dialog",
  );
  const dialogBox = await dialog.boundingBox();
  assert.ok(
    dialogBox && dialogBox.x >= 0 && dialogBox.x + dialogBox.width <= 390,
    "the dialog fits a 390 px viewport: " + JSON.stringify(dialogBox),
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.id === "probe-open", undefined, {
    timeout: 2000,
  });
  await page.locator("#probe-open").click();
  await dialog.waitFor();
  await page.locator("[data-shell-overlay]").click({ position: { x: 380, y: 4 } });
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.id === "probe-open", undefined, {
    timeout: 2000,
  });
  await page.locator("#probe-open").click();
  await dialog.waitFor();
  await page.getByRole("button", { name: "Close probe" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.id === "probe-open", undefined, {
    timeout: 2000,
  });
  await page.evaluate(() => {
    window.__dialogProbe?.();
    document.getElementById("dialog-probe")?.remove();
    delete window.__dialogProbe;
  });

  const saved = await page.evaluate(async () => {
    const { KEY } = (await window.PG_MODULES()).store;
    return localStorage.getItem(KEY);
  });
  await route("/demo");
  for (let i = 0; i < 20 && (await page.locator('[data-act="next"]:not(:disabled)').count()); i++) {
    await page.locator('[data-act="next"]').click();
  }
  assert.equal(
    await page.evaluate(async () => {
      const { KEY } = (await window.PG_MODULES()).store;
      return localStorage.getItem(KEY);
    }),
    saved,
    "demo must not change the saved game",
  );
  await route("/table");
}

async function legacyOfflineAndUpdate() {
  // Project-subpath offline bootstrap, including dynamically imported engine modules.
  await page.waitForFunction(
    async () => !!(await navigator.serviceWorker.getRegistration())?.active,
    { timeout: 30000 },
  );
  await page.reload();
  await page.waitForSelector(".host");
  await context.setOffline(true);
  await page.reload();
  await page.waitForSelector(".host");
  await chooseLanguage("en");
  assert.equal(await page.locator("[data-table-stage]").count(), 1);
  await finishNight();
  await page.locator('[data-seat-open="12"]').click();
  await page.waitForSelector("[data-player-sheet]");
  await page.locator('[data-act="player-execute"]').click();
  await executeNow();
  assert.equal(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.players["11"].roleId),
    "imp",
  );
  await page.locator('[data-act="end-day"]').click();
  await finishNight();
  await page.locator('[data-seat-open="11"]').click();
  await page.waitForSelector("[data-player-sheet]");
  await page.locator('[data-act="player-execute"]').click();
  await executeNow();
  assert.equal(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.winner?.team),
    "good",
  );
  await context.setOffline(false);

  // Fast update (issue #156): the app checks for a deploy as soon as it opens,
  // applies what that check installs without a prompt, and never lets a failed
  // save hold the update back. A deploy found while the page stays open keeps
  // the prompt.
  const swSource = await readFile(join(dist, "sw.js"), "utf8");
  const baseCache = /const CACHE = "([^"]+)";/.exec(swSource)![1];
  const versionSource = (cache: string) => swSource.replace(baseCache, cache);
  const nextCache = "pg-static-browsercheck-v2";
  const thirdCache = "pg-static-browsercheck-v3";
  const fourthCache = "pg-static-browsercheck-v4";
  const fifthCache = "pg-static-browsercheck-v5";
  // An automatic reload can destroy the document mid-read, so both readers retry
  // until the page settles.
  const readPage = async <T>(target: Page, read: () => Promise<T> | T): Promise<T> => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try {
        return await target.evaluate(read);
      } catch {
        // Deliberate: retry after a reload that destroyed the reading document.
        await target.waitForTimeout(200);
      }
    }
    throw new Error("the page kept navigating");
  };
  const workerVersion = (target: Page = page): Promise<string | null> =>
    readPage(
      target,
      () =>
        new Promise<string | null>((done) => {
          const controller = navigator.serviceWorker.controller;
          if (!controller) {
            done(null);
            return;
          }
          const channel = new MessageChannel();
          channel.port1.onmessage = (event) => done(event.data && event.data.version);
          controller.postMessage({ type: "GET_VERSION" }, [channel.port2]);
          setTimeout(() => done(null), 2000);
        }),
    );
  const loadCount = (target = page) =>
    readPage(target, () => Number(sessionStorage.getItem("pg-test-loads") || "0"));
  // Publish a worker without asking the page to look for it: only the opening
  // check can find this one.
  const publish = (cache: string, installDelay = 0) => {
    releaseOverride = versionSource(cache);
    if (installDelay > 0) {
      releaseOverride += `\nself.addEventListener("install", (event) => {
  const { promise, resolve } = Promise.withResolvers();
  setTimeout(resolve, ${installDelay});
  event.waitUntil(promise);
});\n`;
    }
  };
  // The banner can turn visible while the service worker swaps documents.
  // A DOM predicate survives that swap; a CSS selector wait can resolve and
  // still time out on the stale document. The actionable prompt is ready only.
  const waitForBanner = (target: Page = page) =>
    target.waitForFunction(() => {
      const banner = document.getElementById("update-banner");
      return Boolean(banner && !banner.hidden && banner.dataset.state === "available");
    });
  const waitForDownloading = (target: Page = page) =>
    target.waitForFunction(() => {
      const banner = document.getElementById("update-banner");
      return Boolean(banner && !banner.hidden && banner.dataset.state === "downloading");
    });
  const deploy = async (cache: string) => {
    publish(cache);
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg!.update();
    });
    await page.waitForFunction(
      async () => !!(await navigator.serviceWorker.getRegistration())?.waiting,
      { timeout: 20000 },
    );
    await waitForBanner();
  };
  const waitForLoads = (target: Page, expected: number) =>
    target.waitForFunction(
      (count) => Number(sessionStorage.getItem("pg-test-loads") || "0") >= count,
      expected,
      { timeout: 30000 },
    );
  // Waits until the page runs `cache` and stops reloading. The controller can
  // report the new version on the document that activated it, before the reload
  // that follows lands, so the load count must hold still as well.
  const settle = async (target: Page, cache: string) => {
    let stable = 0;
    let previous = -1;
    let lastVersion: string | null = null;
    let lastLoads: number | null = null;
    // A cold CI runner can spend half a minute on the worker swap and the
    // reload that follows it, so the window is generous; the contract (the
    // page runs `cache` and stops reloading) is unchanged.
    let reloadedAfterFailure = false;
    for (let attempt = 0; attempt < 450; attempt += 1) {
      if (!reloadedAfterFailure && attempt > 30) {
        const banner = await target
          .evaluate(() => document.getElementById("update-banner")?.dataset.state ?? null)
          .catch(() => null);
        if (banner === "activateFailed") {
          // The banner tells the user to reload and try again; do exactly that
          // once before reporting a stuck activation.
          reloadedAfterFailure = true;
          await target.reload().catch(() => {});
          previous = -1;
          stable = 0;
          continue;
        }
      }
      let version: string | null = null;
      let loads: number | null = null;
      try {
        version = await workerVersion(target);
        loads = await loadCount(target);
      } catch {
        /* a navigation is in flight */
      }
      if (version !== null) lastVersion = version;
      if (loads !== null) lastLoads = loads;
      if (version === cache && loads !== null && loads === previous) {
        stable += 1;
        if (stable >= 2) return loads;
      } else {
        stable = 0;
      }
      if (loads !== null) previous = loads;
      // Deliberate: poll until the load count holds still.
      await target.waitForTimeout(200);
    }
    let diagnosis = "state unavailable";
    try {
      diagnosis = JSON.stringify(
        await target.evaluate(async () => ({
          waiting: !!(await navigator.serviceWorker.getRegistration())?.waiting,
          controller: navigator.serviceWorker.controller?.state ?? null,
          caches: await caches.keys(),
          banner: document.getElementById("update-banner")?.dataset.state ?? null,
          bannerHidden: document.getElementById("update-banner")?.hidden ?? null,
          message: document.getElementById("update-message")?.textContent ?? null,
          visibility: document.visibilityState,
        })),
      );
    } catch {
      /* the page was still navigating */
    }
    throw new Error(
      `the page never settled on ${cache}; last worker ${lastVersion}, loads ${lastLoads}, ${diagnosis}`,
    );
  };

  await page.setViewportSize({ width: 390, height: 844 });
  await route("/table");
  await seed(7);
  await chooseLanguage("en");
  assert.equal(
    await page.locator("#update-banner").isVisible(),
    false,
    "no prompt without a waiting worker",
  );
  assert.equal(await workerVersion(), baseCache);

  // Offline clients keep running the cached app; returning online checks again.
  await context.setOffline(true);
  await page.waitForFunction(() => navigator.onLine === false);
  publish(nextCache, 1200);
  // Deliberate: an offline client must not install a worker within this window.
  await page.waitForTimeout(300);
  assert.equal(
    await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting),
    false,
    "an offline client cannot install a new worker",
  );
  await context.setOffline(false);
  await page.waitForFunction(() => navigator.onLine === true);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await waitForDownloading();
  assert.match(
    (await page.locator("#update-message").textContent()) ?? "",
    /downloading an update/i,
  );
  assert.equal(await page.locator("#update-now").isVisible(), false);
  assert.equal(await page.locator("#update-later").isVisible(), false);
  await page.waitForFunction(
    async () => !!(await navigator.serviceWorker.getRegistration())?.waiting,
    { timeout: 15000 },
  );
  await waitForBanner();
  assert.match((await page.locator("#update-message").textContent()) ?? "", /update is ready/i);
  assert.equal(
    await workerVersion(),
    baseCache,
    "an installed update does not replace the running code",
  );
  const scopedCache = (version: string) => version + ":" + url;
  const cachesDuringInstall = await page.evaluate(() => caches.keys());
  assert.ok(
    cachesDuringInstall.includes(scopedCache(baseCache)),
    "the old cache remains active before confirmation",
  );
  assert.ok(
    cachesDuringInstall.includes(scopedCache(nextCache)),
    "the new version is precached independently",
  );
  await page.screenshot({ path: join(screenshots, "update-available-phone.png"), fullPage: true });

  // Later keeps the running code and the waiting worker.
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  await page.locator("#update-later").click();
  assert.equal(await page.locator("#update-banner").isVisible(), false);
  // Deliberate: Later must not reload the running document at any point in this window.
  await page.waitForTimeout(400);
  assert.equal(
    await page.evaluate(() => performance.timeOrigin),
    timeOrigin,
    "Later must not reload",
  );
  assert.equal(await workerVersion(), baseCache);
  assert.equal(
    await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting),
    true,
  );

  // Keep the old worker in use while reloading the host tab. Without a
  // second controlled window the browser itself may activate at navigation.
  const keeper = await context.newPage();
  await keeper.goto(url);
  await keeper.waitForSelector("#screen > *");
  const loadsBeforeOpen = await loadCount();
  await page.reload();
  await waitForBanner();
  assert.equal(await workerVersion(), baseCache, "an active opening waits for confirmation");
  await page.locator("#update-now").click();
  await settle(page, nextCache);
  await page.waitForSelector(".host");
  assert.equal(await loadCount(), loadsBeforeOpen + 2, "one navigation and one confirmed reload");
  await keeper.close();
  const cachesAfterUpdate = await page.evaluate(() => caches.keys());
  assert.ok(cachesAfterUpdate.includes(scopedCache(nextCache)));
  assert.ok(
    !cachesAfterUpdate.includes(scopedCache(baseCache)),
    "activation prunes the previous cache",
  );
  assert.equal(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.players["1"].name),
    "Alice",
    "the active game survives the confirmed update",
  );

  // The opening check finds a deploy the page never asked about, without the
  // 30-minute throttle the old check waited for.
  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    const result = store.dispatch({ type: "newGame", payload: { count: 8 } });
    if (result.status !== "allowed") throw new Error("Could not prepare an inactive window");
  });
  const loadsBeforeCheck = await loadCount();
  publish(thirdCache);
  await page.reload();
  const checkLoadCount = await settle(page, thirdCache);
  await page.waitForSelector(".host");
  const checkLoads = checkLoadCount - loadsBeforeCheck;
  assert.ok(
    checkLoads >= 1 && checkLoads <= 2,
    `the opening check installs without a prompt; loads ${checkLoads}`,
  );
  assert.equal(await page.locator("#update-banner").isVisible(), false);

  // A deploy found while the page stays open waits for the host.
  await seed(7);
  await deploy(fourthCache);
  const loadsBeforeApply = await loadCount();
  // Deliberate: a deploy found while the page stays open must not reload by itself.
  await page.waitForTimeout(500);
  assert.equal(await loadCount(), loadsBeforeApply, "a later deploy does not reload by itself");
  assert.equal(
    await workerVersion(),
    thirdCache,
    "a later deploy does not replace the running code",
  );

  // A page still running the previous page code asks the waiting worker for its
  // save preflight before it sends SKIP_WAITING. The worker answers, so one
  // rollout covers clients that predate the fast-update change.
  assert.deepEqual(
    await page.evaluate(
      () =>
        new Promise((done) => {
          navigator.serviceWorker.getRegistration().then((reg) => {
            const worker = reg && reg.waiting;
            if (!worker) {
              done("no waiting worker");
              return;
            }
            const channel = new MessageChannel();
            const timer = setTimeout(() => done("no reply"), 5000);
            channel.port1.onmessage = (event) => {
              clearTimeout(timer);
              done(event.data);
            };
            worker.postMessage({ type: "PREPARE_UPDATE" }, [channel.port2]);
          });
        }),
    ),
    { ok: true, failed: 0, unconfirmed: 0 },
    "a page on the previous page code still gets a preflight reply",
  );

  // A failed save keeps the active session open and offers a retry.
  await page.evaluate(async () => {
    const { KEY } = (await window.PG_MODULES()).store;
    window.__pgSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === KEY) throw new Error("Quota exceeded");
      return window.__pgSetItem!.call(this, key, value);
    };
  });
  await page.locator('[data-act="menu"]').focus();
  await page.keyboard.press("Enter");
  await page.locator("[data-notes]").fill("Unsaved update note");
  await page.keyboard.press("Escape");
  await page.waitForSelector("[data-notes]", { state: "detached" });
  await page.locator("#update-now").click();
  await page.waitForSelector('#update-banner[data-state="saveFailed"]');
  assert.equal(await loadCount(), loadsBeforeApply);
  assert.equal(await workerVersion(), thirdCache);
  assert.notEqual(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.notes),
    "Unsaved update note",
    "a rejected note is still a draft",
  );
  await page.locator('[data-act="menu"]').focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("[data-notes]").inputValue(), "Unsaved update note");
  await page.keyboard.press("Escape");
  await page.waitForSelector("[data-notes]", { state: "detached" });
  await page.evaluate(() => {
    if (!window.__pgSetItem) return;
    Storage.prototype.setItem = window.__pgSetItem;
    delete window.__pgSetItem;
  });
  await page.locator("#update-now").click();
  await waitForLoads(page, loadsBeforeApply + 1);
  await page.waitForSelector(".host");
  assert.equal(await workerVersion(), fourthCache);
  assert.equal(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.notes),
    "Unsaved update note",
    "retry persists the note before reload",
  );

  // An active sibling tab keeps its session until its host chooses Update.
  const otherTab = await context.newPage();
  await otherTab.goto(url);
  await otherTab.evaluate(() => {
    history.pushState(null, "", "/pocket/sheet");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await otherTab.waitForSelector(".sheet-page");
  await deploy(fifthCache);
  // The app checks on visibility/online; a background tab does not get a
  // guaranteed updatefound event. Drive the same check the app exposes.
  await otherTab.evaluate(() => window.dispatchEvent(new Event("online")));
  await waitForBanner(otherTab);
  const hostLoads = await loadCount();
  const otherLoads = await loadCount(otherTab);
  // Activation reloads this window, so a Playwright retry can race the hidden
  // banner; the handler itself is the behavior under test.
  await page.evaluate(() => {
    const button = document.getElementById("update-now");
    if (button instanceof HTMLButtonElement) button.click();
  });
  await waitForLoads(page, hostLoads + 1);
  await page.waitForSelector(".host");
  assert.equal(await settle(otherTab, fifthCache), otherLoads, "the active sibling stays open");
  await waitForBanner(otherTab);
  await otherTab.locator("#update-now").click();
  await waitForLoads(otherTab, otherLoads + 1);
  await otherTab.waitForSelector(".sheet-page");
  // Deliberate: both windows get this window to prove each reloads exactly once.
  await page.waitForTimeout(1200);
  assert.equal(await loadCount(), hostLoads + 1, "the applying window reloads exactly once");
  assert.equal(await loadCount(otherTab), otherLoads + 1, "the other window reloads exactly once");
  assert.equal(await workerVersion(), fifthCache, "the new worker controls the reloaded app");
  assert.equal(await workerVersion(otherTab), fifthCache, "every window runs the new worker");
  await otherTab.close();

  // The pre-#11 client scenario needed the unbundled source tree. The worker
  // protocol it exercised (activation, cache pruning) is covered by
  // src/infrastructure/offline/offline-worker.test.ts, and the game survival of
  // an update is asserted above.
  releaseOverride = null;
}

async function legacyPhoneAcceptance() {
  // Issue #46 — phone acceptance. A blank profile, no config file and no saved
  // bag registry: every screen from setup to the finale is reached by tapping
  // visible controls at 360x640 and 640x360, and each screen keeps its document
  // width and every link/button inside the viewport, unclipped and at least
  // 44x44.
  const auditPhone = async (tab: Page, screen: string, route: string) => {
    await tab.waitForFunction((expected) => document.body.dataset.route === expected, route);
    const detail = await tab.evaluate(() => {
      const viewport = innerWidth;
      const visible = (el: HTMLElement) => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          rect.width > 0 &&
          rect.height > 0
        );
      };
      const describe = (el: HTMLElement) =>
        `${el.tagName.toLowerCase()} ${el.dataset.act || el.dataset.panel || ""} ${(el.textContent || "").trim().slice(0, 24)}`;
      const controls = [
        ...document.querySelectorAll<HTMLElement>(
          '#screen a[href], #screen button, #screen [role="button"]',
        ),
      ].filter(visible);
      const outside = [];
      const undersized = [];
      const clipped = [];
      for (const control of controls) {
        const rect = control.getBoundingClientRect();
        if (rect.left < -0.5 || rect.right > viewport + 0.5)
          outside.push(`${describe(control)} [${Math.round(rect.left)},${Math.round(rect.right)}]`);
        if (Math.round(rect.width) < 44 || Math.round(rect.height) < 44)
          undersized.push(
            `${describe(control)} ${Math.round(rect.width)}x${Math.round(rect.height)}`,
          );
        for (
          let parent = control.parentElement;
          parent && parent !== document.body;
          parent = parent.parentElement
        ) {
          const style = getComputedStyle(parent);
          if (style.overflowX !== "hidden" && style.overflowX !== "clip") continue;
          const box = parent.getBoundingClientRect();
          if (rect.left < box.left - 0.5 || rect.right > box.right + 0.5)
            clipped.push(
              `${describe(control)} clipped by .${String(parent.className).slice(0, 40)}`,
            );
          break;
        }
      }
      return {
        route: document.body.dataset.route,
        viewport,
        scrollWidth: document.documentElement.scrollWidth,
        outside,
        undersized,
        clipped,
      };
    });
    assert.equal(detail.route, route, `${screen}: route`);
    assert.equal(
      detail.scrollWidth <= detail.viewport,
      true,
      `${screen}: horizontal overflow ${JSON.stringify(detail)}`,
    );
    assert.deepEqual(detail.outside, [], `${screen}: controls outside the viewport`);
    assert.deepEqual(detail.undersized, [], `${screen}: controls below 44px`);
    assert.deepEqual(
      detail.clipped,
      [],
      `${screen}: controls clipped by an overflow-hidden ancestor`,
    );
  };

  const fillPhoneSecrets = async (tab: Page) => {
    // The screen opens one obligation at a time, so the helper visits each
    // index item. The pair must include the player who really holds the role
    // named by the block heading; the Drunk-mask editor reuses the same slot,
    // so it must be filled through the heading too.
    const openObligation = async (id: string) => {
      const button = tab.locator(`[data-obligation="${id}"]`);
      if (!(await button.count())) return;
      await button.click();
      await settled(tab);
    };
    const obligationIds = await tab
      .locator("[data-obligation]")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-obligation") || ""));
    for (const id of obligationIds) {
      if (!id) continue;
      await openObligation(id);
      const block = tab.locator(".secrets-info").first();
      if (!(await block.count())) continue;
      const roleSelect = block.locator("select[data-info-role]");
      if (!(await roleSelect.count())) continue;
      const heading = (
        await block
          .locator("h2")
          .innerText()
          .catch(() => "")
      ).trim();
      if (heading.includes(":")) continue;
      const pairA = block.locator('select[data-player^="pair-a"]');
      const pairB = block.locator('select[data-player^="pair-b"]');
      let roleValue = await roleSelect.inputValue();
      if (!roleValue) {
        const firstRole = await roleSelect
          .locator("option")
          .evaluateAll(
            (nodes) =>
              (
                nodes.find((node) => (node as HTMLOptionElement).value) as
                  | HTMLOptionElement
                  | undefined
              )?.value ?? "",
          );
        if (!firstRole) continue;
        await roleSelect.selectOption(firstRole);
        await settled(tab);
        roleValue = firstRole;
      }
      const currentA = await pairA.inputValue();
      const currentB = await pairB.inputValue().catch(() => "");
      if (currentA && currentB) continue;
      const roleText = await roleSelect
        .locator("option:checked")
        .innerText()
        .catch(() => "");
      const options = await pairA.locator("option").evaluateAll((nodes) =>
        nodes.map((node) => ({
          value: (node as HTMLOptionElement).value,
          text: node.textContent?.trim() ?? "",
        })),
      );
      const trueRole = options.find((option) => option.value && option.text.includes(roleText));
      const first = trueRole?.value ?? options.find((option) => option.value)?.value ?? "";
      const second = options.find((option) => option.value && option.value !== first)?.value ?? "";
      if (first) await pairA.selectOption(first);
      await settled(tab);
      if (second) await pairB.selectOption(second);
      await settled(tab);
    }
    await openObligation("herring");
    const herring = tab.locator("select[data-herring]");
    if (await herring.count()) {
      const good = await herring
        .locator("option")
        .evaluateAll((nodes) =>
          nodes.map((node) => (node as HTMLOptionElement).value).filter(Boolean),
        );
      if (good.length) await herring.selectOption(good[0]);
    }
  };

  const finishPhoneNight = async (tab: Page) => {
    for (let guard = 0; guard < 40; guard += 1) {
      if (await tab.locator('[data-act="end-night"]').count()) return;
      const targets = tab.locator("[data-target]:not(:disabled)");
      if (await targets.count()) {
        const mode = await tab.evaluate(async () => {
          const { state } = (await window.PG_MODULES()).store;
          const { currentStep } = (await window.PG_MODULES()).engine;
          return currentStep(state)?.targetMode ?? "one";
        });
        const need = mode === "two" ? 2 : mode === "none" ? 0 : 1;
        const pressed = await tab.locator('[data-target][aria-pressed="true"]').count();
        // Select only the missing targets: a second click on a chosen seat
        // would clear it for a one-target step.
        const free = tab.locator('[data-target]:not(:disabled)[aria-pressed="false"]');
        // The sticky app bar can cover a seat scrolled to the stage top, and a
        // forced mouse click still lands on the bar. Dispatch to the control.
        for (let index = pressed; index < need; index += 1) {
          if (await free.count()) {
            await free.first().evaluate((node) => (node as HTMLElement).click());
          }
        }
        await settled(tab);
      }
      const given = tab.locator("select[data-given]:visible");
      if (await given.count()) {
        const value = await given
          .locator("option")
          .evaluateAll(
            (nodes) =>
              (
                nodes.find((node) => (node as HTMLOptionElement).value) as
                  | HTMLOptionElement
                  | undefined
              )?.value,
          );
        if (value) await given.selectOption(value);
      }
      const complete = tab.locator('[data-act="complete"]:visible');
      if ((await complete.count()) && (await complete.first().isEnabled())) {
        await complete.first().click();
        await tab
          .locator("[data-step-sheet]:visible")
          .waitFor({ timeout: 2000 })
          .catch(() => {});
        await settled(tab);
        const sheetGiven = tab.locator("select[data-given]:visible");
        if (await sheetGiven.count()) {
          const value = await sheetGiven
            .locator("option")
            .evaluateAll(
              (nodes) =>
                (
                  nodes.find((node) => (node as HTMLOptionElement).value) as
                    | HTMLOptionElement
                    | undefined
                )?.value,
            );
          if (value) await sheetGiven.selectOption(value);
        }
        const confirm = tab.locator('[data-act="step-confirm"]:visible');
        if (await confirm.count()) {
          if (await confirm.first().isEnabled()) await confirm.first().click();
          else {
            const blocked = await tab.evaluate(async () => {
              const { state } = (await window.PG_MODULES()).store;
              const { currentStep } = (await window.PG_MODULES()).engine;
              const step = currentStep(state);
              return {
                role: step && (step.roleId || step.system),
                mode: step && step.targetMode,
                blockers: [...document.querySelectorAll("[data-blocker-reason]")].map(
                  (node) => (node as HTMLElement).dataset.blockerReason,
                ),
                given: Boolean(document.querySelector("select[data-given]")),
                pressed: document.querySelectorAll('[data-target][aria-pressed="true"]').length,
                targets: document.querySelectorAll("[data-target]").length,
                phase: state.phase,
                seats: document.querySelectorAll("[data-seat-open]").length,
              };
            });
            throw new Error("phone confirm blocked: " + JSON.stringify(blocked));
          }
        }
      } else {
        await advanceFixtureStep(tab);
      }
      await settled(tab);
    }
    throw new Error("the phone night did not end");
  };

  const walkPhone = async ({ width, height }: { height: number; width: number }) => {
    const label = `phone ${width}x${height}`;
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: true,
      isMobile: true,
    });
    // Same test-mode probe as the default context: the walk reads the current
    // step's target mode and the Imp's id, and every transition is still a tap.
    await context.addInitScript(() => {
      // The page resolves this specifier at runtime; the harness never bundles it.
      window.PG_MODULES = () => import(String("/pocket/test-entry.js"));
    });
    const tab = await context.newPage();
    tab.on("pageerror", (error) => errors.push(error.message));
    try {
      const visited: string[] = [];
      const record = async (screen: string, route: string) => {
        await auditPhone(tab, `${label} ${screen}`, route);
        visited.push(screen);
      };

      await tab.goto(url + "table");
      await tab.waitForSelector("[data-setup-board]");
      // No configuration or saved-bag registry: a new profile may hold only
      // the language preference before the first interaction.
      assert.deepEqual(
        await tab.evaluate(() => Object.keys(localStorage).sort()),
        ["pg.lang"],
        `${label}: a clean profile holds no config or registry`,
      );
      await record("setup", "table");

      await tab.locator('#screen a[href$="/bag"]:visible').first().click();
      await tab.waitForSelector(".setup");
      await record("bag", "bag");
      await tab.locator(".bag-preset-card [data-apply]").first().click();
      await tab.waitForFunction(
        () => !(document.querySelector('[data-act="deal"]') as HTMLButtonElement | null)?.disabled,
      );
      await tab.locator('[data-act="deal"]').click();
      await tab.waitForSelector(".player-view");
      await record("player", "player");

      for (let guard = 0; guard < 20; guard += 1) {
        const seat = tab.locator("[data-seat]").first();
        if (!(await seat.count())) break;
        await seat.click();
        await tab.waitForSelector(".player-card");
        await tab.locator("#player-name").fill(`Player ${guard + 1}`);
        await tab.locator(".player-save").click();
        await tab.waitForFunction(() => document.querySelector(".player-card") === null);
      }
      assert.equal(await tab.locator("[data-seat]").count(), 0, `${label}: every seat is claimed`);
      await tab.locator('[data-act="to-seat"]').click();
      await tab.waitForSelector(".seat-ring");
      await record("seat", "seat");

      await tab.locator('[data-act="use"]').click();
      await tab.waitForSelector(".secrets");
      await record("secrets", "secrets");
      await fillPhoneSecrets(tab);
      await tab.waitForSelector('[data-act="start"]:not([disabled])');
      await tab.locator('[data-act="start"]').click();
      await tab.waitForSelector('[data-table-dock][data-phase="night"]');
      await record("night", "table");

      await finishPhoneNight(tab);
      await tab.locator('[data-act="end-night"]').click();
      await tab.waitForSelector('[data-table-dock][data-phase="day"]');
      await record("day", "table");

      // The host knows the Imp and executes it, which ends the game in a good
      // victory; the choice is still made through the day card's select.
      const demonId = await tab.evaluate(async () => {
        const { store } = await window.PG_MODULES();
        return (
          Object.values(store.state.players).find((player) => player.roleId === "imp")?.id ?? null
        );
      });
      assert.ok(demonId, `${label}: the dealt bag contains the Imp`);
      assert.equal(
        await tab.locator(`[data-seat-open="${demonId}"]`).count(),
        1,
        `${label}: the Imp is an execution target ${JSON.stringify(
          await tab.evaluate(async () => {
            const { state } = (await window.PG_MODULES()).store;
            const table = document.querySelector("[data-game-table]");
            const box = table?.getBoundingClientRect();
            return {
              phase: state.phase,
              players: Object.keys(state.players).length,
              order: state.order.length,
              seats: document.querySelectorAll("[data-seat-open]").length,
              table: box ? [Math.round(box.width), Math.round(box.height)] : null,
            };
          }),
        )}`,
      );
      await tab.locator(`[data-seat-open="${demonId}"]`).click();
      await tab.waitForSelector("[data-player-sheet]");
      // The sheet opens with a focus move; tapping before it settles can land
      // on the moving surface.
      await settled(tab);
      await tab.locator('[data-act="player-execute"]').click();
      await settled(tab);
      await executeNow(tab);
      await tab.waitForSelector('[data-table-dock][data-phase="over"]');
      await record("result", "table");

      await tab.locator('[data-act="review"]').click();
      await tab.waitForSelector(".host-review");
      await record("review", "table");

      assert.deepEqual(
        visited,
        ["setup", "bag", "player", "seat", "secrets", "night", "day", "result", "review"],
        `${label}: every screen was reached by tapping`,
      );
      assert.equal(
        await tab.evaluate(() => localStorage.getItem("pg.library.v1")),
        null,
        `${label}: no saved bag registry is required`,
      );
      // A played game writes two records of its own: the save and the console's
      // night-step recovery aid. Neither is a configuration the host supplied.
      const OWN_KEYS = ["pg.game.v4", "pg.lang", "pg.stepDraft", "pg.guided"];
      const keys = await tab.evaluate(() => Object.keys(localStorage).sort());
      assert.deepEqual(
        keys.filter((key) => !OWN_KEYS.includes(key)),
        [],
        `${label}: no config key is required`,
      );
      console.log(`${label} acceptance reached: ${visited.join(" -> ")}`);
    } finally {
      await context.close();
    }
  };

  await walkPhone({ width: 360, height: 640 });
  await walkPhone({ width: 640, height: 360 });

  // The Velvet console gaps: the count stepper, the day-help split, the dawn
  // readout, the scheduled and registered badges, the badge source, the
  // victory copy and the minion card dismissal.
  if (
    await page
      .locator("#update-later")
      .isVisible()
      .catch(() => false)
  ) {
    await page.locator("#update-later").click();
  }
  await seed(7, "deal");
  await route("/bag");
  const countBefore = await page.evaluate(
    async () => (await window.PG_MODULES()).store.state.setup.count,
  );
  const acceptCount = (dialog: PageDialog) => dialog.accept();
  page.on("dialog", acceptCount);
  await page.locator('[data-count="1"]').click();
  await page.locator('[data-count="1"]').click();
  page.off("dialog", acceptCount);
  await page.waitForFunction(
    async (expected) => (await window.PG_MODULES()).store.state.setup.count === expected,
    countBefore + 2,
    { timeout: 3000 },
  );

  await seed(7);
  await route("/table");
  await finishNight();
  assert.equal(
    await page.locator("[data-nomination-none]").count(),
    0,
    "the dawn report opens before the nomination readout",
  );
  await page.locator('[data-act="dawn-dismiss"]').click();
  assert.match(
    await page.locator("[data-nomination-none]").innerText(),
    /Номинации нет|No nomination is open|Namizədlik yoxdur/,
  );
  await page.locator('[data-act="day-help"]').click();
  assert.equal(
    await page.locator('[role="dialog"] [data-exec-target]').count(),
    0,
    "day help keeps the generic execution in the dock",
  );
  assert.equal(await page.locator('[role="dialog"] [data-virgin-form]').count(), 1);
  await page.keyboard.press("Escape");

  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    store.run((state) => {
      state.players["2"].registeredDead = true;
      state.effects.push(
        {
          id: "browser-scheduled",
          kind: "pukka-death",
          sourceId: "3",
          targetId: "4",
          start: { phase: "night", number: 1 },
          expires: null,
          active: true,
        },
        {
          id: "browser-drunk",
          kind: "drunk",
          sourceId: "2",
          targetId: "5",
          start: { phase: "night", number: 1 },
          expires: null,
          active: true,
        },
      );
    });
  });
  await settled();
  assert.equal(
    await page.locator('[data-seat-open="2"] [data-seat-badge="registered-dead"]').count(),
    1,
    "the ring marks a registered death",
  );
  assert.equal(
    await page.locator('[data-seat-open="4"] [data-seat-badge="scheduled"]').count(),
    1,
    "the ring marks a scheduled death",
  );
  assert.equal(
    await page.locator('[data-seat-open="5"] [data-seat-badge="drunk"]').count(),
    1,
    "the ring marks the drunk seat",
  );
  assert.match(
    (await page.locator('[data-seat-open="5"] [data-seat-badge="drunk"]').textContent()) ?? "",
    /Эмпат|Empath|Empat/,
    "the drunk badge names its source",
  );

  await page.evaluate(async () => {
    const { store } = await window.PG_MODULES();
    store.run((state) => {
      state.phase = "over";
      state.day.execution = { playerId: "7", cause: "execution", at: new Date().toISOString() };
      state.players["7"].roleId = "imp";
      state.winner = { team: "good", reason: "demon-dead", title: "Победа добра" };
    });
  });
  await settled();
  assert.match(
    await page.locator('[data-step="over"] [data-win-reason="demon-dead"]').innerText(),
    /Демон казнён|Demon was executed|Demon edam edildi/,
    "an executed Demon reads as executed",
  );

  page.once("dialog", (dialog) => dialog.accept());
  await page.locator('[data-act="new-game"]').click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator('[data-act="new-game"]').click();
  await page.waitForURL(/\/bag/);
  await route("/table");
  assert.equal(await page.locator('[data-step="over"]').count(), 0, "the finished table is gone");
  assert.equal(
    await page.evaluate(async () => (await window.PG_MODULES()).store.state.order.length),
    8,
    "the new game starts from the default bag",
  );

  await seed(7, "deal");
  await route("/table");
  const dealLabels = await page.locator(".host-card a.btn").allTextContents();
  assert.equal(
    new Set(dealLabels).size,
    dealLabels.length,
    "the deal screen does not repeat one return action",
  );

  await seed(7);
  await route("/table");
  await page.locator('[data-act="complete"]').click();
  const cardButton = page.locator('[data-act="show-info"]');
  if (await cardButton.count()) {
    await cardButton.click();
    await page.locator('[data-act="hide-card"]').click();
    await page.waitForSelector('[data-act="step-confirm"]');
    await page.keyboard.press("Escape");
  }

  await seed(7);
  await route("/table");
  assert.equal(
    await page.locator('[data-table-dock] [data-act="undo"]').count(),
    1,
    "the dock owns one undo control",
  );
  assert.match(
    await page.locator('[data-act="reset-step"]').innerText(),
    /Очистить выбор|Clear selection|Seçimi təmizlə/i,
    "the draft reset is not labelled as undo",
  );
  while (!(await page.locator('[data-table-dock] [data-act="skip"]').count())) {
    await advanceFixtureStep();
  }
  const stepBeforeUndo = await stepRole();
  await page.locator('[data-act="skip"]').click();
  await settled();
  assert.notEqual(await stepRole(), stepBeforeUndo, "skip advances the night");
  await page.locator('[data-table-dock] [data-act="undo"]').click();
  await settled();
  assert.equal(await stepRole(), stepBeforeUndo, "the dock undo restores the step");
  await openTableMenu();
  assert.equal(
    await page.locator('[data-menu] [data-act="undo"]').count(),
    0,
    "the table menu does not repeat undo",
  );
  await page.locator('[data-act="close"]:visible').first().click();

  // States r1039: a corpse can be executed without another death. Both the
  // mobile and desktop dock must offer the same command as the engine.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await seed(7);
    await route("/table");
    await finishNight();
    await page.locator('[data-act="dawn-dismiss"]').click();
    await page.evaluate(async () => {
      const { store } = await window.PG_MODULES();
      const result = store.dispatch({
        id: "browser-corpse-" + crypto.randomUUID(),
        type: "manualCorrection",
        payload: {
          change: { kind: "alive", playerId: "2", value: false, reason: "Execution regression" },
        },
      });
      if (result.status !== "allowed") throw new Error(JSON.stringify(result));
    });
    await page.locator('[data-seat-open="2"]').click();
    await page.waitForSelector("[data-player-sheet]");
    await page.locator('[data-act="player-execute"]').click();
    const executeCorpse = page.locator('[data-table-dock] [data-act="execute"]');
    assert.equal(await executeCorpse.isEnabled(), true, width + "px: corpse execution enabled");
    await executeNow();
    const execution = await page.evaluate(async () => {
      const { state } = (await window.PG_MODULES()).store;
      return {
        playerId: state.day.execution?.playerId,
        deathId: state.day.execution?.deathId,
        alive: state.players["2"].alive,
        ended: state.day.ended,
      };
    });
    assert.deepEqual(execution, { playerId: "2", deathId: null, alive: false, ended: true });
    await overflow();
    await page.screenshot({ path: join(screenshots, `corpse-execution-${width}.png`) });
  }

  // A dead Evil Twin whose ability the Vigormortis retains still owes the
  // Storyteller's partner choice. The dock must offer an actionable gate at the
  // table (390 px), not an inert button or a menu-only correction.
  {
    const width = 390;
    await page.setViewportSize({ width, height: 900 });
    await seedRetainedTwinNight();
    await route("/table");
    await page.locator('[data-act="end-night"]').click();
    await page.waitForSelector('[data-act="choose-twin-partner"]');
    assert.match(
      (await page.locator("[data-table-dock]").innerText()) ?? "",
      /Выберите партнёра Злого Близнеца|Choose the Evil Twin|Pis Əkizin tərəfdaşını/,
      width + "px: the gate explains the missing partner",
    );
    await page.locator('[data-act="choose-twin-partner"]').click();
    const twinSelect = page.locator('[role="dialog"] [data-correct="twin-value"]');
    await twinSelect.waitFor();
    const options = await twinSelect
      .locator("option")
      .evaluateAll((list) => list.map((option) => (option as HTMLOptionElement).value));
    assert.ok(
      options.includes("5"),
      width + "px: the dead opposite-alignment player is a legal partner",
    );
    await twinSelect.selectOption("5");
    await page
      .locator('[data-correct="reason"]')
      .fill("Browser regression: the retained Twin's partner");
    await page.locator('[data-act="apply-correction"]').click();
    await page.waitForFunction(
      async () => {
        const { state } = (await window.PG_MODULES()).store;
        return state.setup.evilTwinGoodPlayerId === "5" && state.setup.evilTwinPlayerId === "6";
      },
      null,
      { timeout: 3000 },
    );
    for (const [recipient, partner, role] of [
      ["5", "6", "eviltwin"],
      ["6", "5", "artist"],
    ] as const) {
      await page.locator('[data-act="complete"]').click();
      await page.locator('[data-act="show-step-reveal"]').click();
      const card = page.locator("[data-player-card]");
      await card.waitFor();
      assert.match(
        await card.locator("[data-reveal-recipient]").innerText(),
        new RegExp("Player " + recipient),
      );
      assert.match(
        await card.locator('[data-reveal-part="player"]').innerText(),
        new RegExp("Player " + partner),
      );
      assert.equal(
        await card.locator('[data-reveal-part="role"] [data-role-token="' + role + '"]').count(),
        1,
      );
      await page.locator('[data-act="hide-card"]').click();
      await card.waitFor({ state: "detached" });
      await page.locator('[data-act="complete"]').click();
      await page.locator('[data-act="step-confirm"]').click();
    }
    await page.locator('[data-act="end-night"]').click();
    await page.waitForFunction(
      async () => (await window.PG_MODULES()).store.state.phase === "day",
      null,
      { timeout: 3000 },
    );
    assert.equal(
      await page.locator('[data-table-dock][data-phase="day"]').count(),
      1,
      width + "px: the night ends after both private introductions",
    );
    await overflow();
    await page.screenshot({ path: join(screenshots, `retained-twin-${width}.png`) });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
