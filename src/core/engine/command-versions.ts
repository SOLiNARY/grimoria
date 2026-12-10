/** New commands use the current version; recorded commands keep their behavior. */
export const LEGACY_RULESET_VERSION = "tb-bmr-snv-2026-11-10";
/**
 * The last version that answered a zero prepared for any role as the
 * Librarian's. From the next one the zero is the answer of the role that
 * declares it (Librarian r1721).
 */
export const ANY_ROLE_ZERO_RULESET_VERSION = "tb-bmr-snv-2026-11-16";
/**
 * The last version that woke a new Demon a second time on the night after a
 * night succession, and queued the wake of a heir the host named only when a
 * later step of that night ended. From the next one the new Demon is woken
 * once, the night of the change (Imp r3116, Scarlet Woman r3117).
 */
export const REPEATED_DEMON_WAKE_RULESET_VERSION = "tb-bmr-snv-2026-11-17";
/**
 * The last version whose Tinker step took any death the host marked, also
 * while the Tinker was drunk or poisoned. From the next one only the Tinker
 * dies there, and only while the ability works (Tinker r1782, States r1039).
 */
export const OPEN_TINKER_STEP_RULESET_VERSION = "tb-bmr-snv-2026-11-17.1";
/**
 * The last version whose Bad Moon Rising night steps took any resurrection
 * the host marked. From the next one only a step whose ability resurrects
 * brings a player back (Professor r1775, Shabaloth r1790).
 */
export const ANY_STEP_RESURRECTS_RULESET_VERSION = "tb-bmr-snv-2026-11-17.2";
/**
 * The last version whose Pit-Hag step offered arbitrary deaths before a Demon
 * was created. From the next one the step gains that control only when the
 * chosen character is a Demon (Pit-Hag r2998).
 */
export const OPEN_PITHAG_STEP_RULESET_VERSION = "tb-bmr-snv-2026-11-17.3";
/**
 * The first version whose Dreamer and Sage steps require a checked pair
 * (Dreamer r2904, Sage r3009). A command recorded before it keeps the old
 * free-text note answer, so its journal still replays.
 */
export const INFO_PAIR_RULESET_VERSION = "tb-bmr-snv-2026-11-18";
/**
 * The first version that refuses a skip of a living actor's mandatory night
 * step. A command recorded before it keeps the old skip, so its journal still
 * replays (Imp r3116, Po r3104).
 */
export const MANDATORY_STEP_SKIP_RULESET_VERSION = "tb-bmr-snv-2026-11-19";
/**
 * The first version that keeps the seat order fixed after setup. A command
 * recorded before it may reorder the seats mid-game, so its journal still
 * replays and undoes as written (SYS-LIFECYCLE-02, issue #328).
 */
export const SEAT_ORDER_SETUP_RULESET_VERSION = "tb-bmr-snv-2026-11-20";
/**
 * The first version whose one-of-two answer must name both players and, while
 * the ability works, the prepared character and pair. A command recorded
 * before it keeps the role-only check, so its journal still replays
 * (Washerwoman r2630; Librarian r1721; Investigator r2983).
 */
export const FULL_ONE_OF_TWO_RULESET_VERSION = "tb-bmr-snv-2026-11-20.1";
/**
 * The first version whose Tinker step exists on the first night (Tinker r1782:
 * "You might die at any time"). A journal recorded before it keeps the old
 * first-night queue, so its later step keys still replay.
 */
export const FIRST_NIGHT_TINKER_RULESET_VERSION = "tb-bmr-snv-2026-11-21";
/**
 * The first version whose Evil Twin note records the typed introduction: the
 * two players and the character each other learns. A command recorded before
 * it keeps the text-only note, so its journal and undo finish as written.
 */
export const EVIL_TWIN_SHOWN_RULESET_VERSION = "tb-bmr-snv-2026-11-21.1";
/**
 * The first version that records the Demon attribution on a typed attack
 * death. Older journals kept the attacker but no `demon` flag, so replay must
 * not add one; from this version the Sage and Banshee see a real Demon attack.
 */
export const DEMON_ATTACK_SOURCE_RULESET_VERSION = "tb-bmr-snv-2026-11-23";
/**
 * The first version that records every night choice on the log line and the
 * Courtier's character note. Older journals have neither, so replay must not
 * add them and break equality.
 */
export const STEP_CHOICE_LOG_RULESET_VERSION = "tb-bmr-snv-2026-11-24";
/**
 * The first version that queues a private reveal step for every rule-driven
 * character or alignment change (issues #594, #595). Older journals added no
 * such step, so replay must not insert one and break equality.
 */
export const REVEAL_STEPS_RULESET_VERSION = "tb-bmr-snv-2026-12-05";
/**
 * The first version that repeats only the chosen target on a Sects & Violets
 * Demon outcome and refuses an empty night for a working Demon (Fang Gu
 * r2974). Older journals keep the deaths they recorded.
 */
export const SV_DEMON_DEATH_RULESET_VERSION = "tb-bmr-snv-2026-12-05.1";
/**
 * The first version whose Tea Lady protects only with two distinct good
 * registered-alive neighbours, one on each side of her seat. A journal
 * recorded before it protected the lone surviving neighbour, so its recorded
 * prevention must still replay (Tea Lady r3245, issue #629).
 */
export const TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION = "tb-bmr-snv-2026-12-06.2";

/**
 * The first version that counts an optional night step the actor woke for and
 * declined as a wake (Chambermaid r3310: the Assassin woke and did not use the
 * ability, so the answer is 1). A journal recorded before it keeps the old
 * count, so its recorded Chambermaid note still replays.
 */
export const CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION = "tb-bmr-snv-2026-12-06.1";
/**
 * The first version that resolves an attack's deaths in the order the host
 * chose the players, so a Tea Lady picked before her neighbour dies first and
 * stops protecting her (Shabaloth r3265, Po r3266). A journal recorded before
 * it keeps the deaths in the order its outcome marked them.
 */
export const ATTACK_ORDER_RULESET_VERSION = "tb-bmr-snv-2026-12-06.4";
/**
 * The first version that refuses a Moonchild choice of a player who registers
 * dead, also while that player is still physically alive (Moonchild r3281:
 * "publicly choose 1 alive player", issue #629). A journal recorded before it
 * keeps the old physically-alive check, so its recorded choice replays.
 */
export const MOONCHILD_REGISTERED_DEAD_RULESET_VERSION = "tb-bmr-snv-2026-12-06.5";
/**
 * The first version whose Gambler step cannot complete on a target alone: the
 * printed ability names a character as well as a player, so the host must
 * record the guess (Gambler r3073: "choose a player & guess their character").
 * A journal recorded before it keeps the target-only completion that recorded
 * no guess, so its step still replays as written.
 */
export const GAMBLER_GUESS_RULESET_VERSION = "tb-bmr-snv-2026-12-06.6";
/**
 * The first version whose Innkeeper note tells what actually happened when the
 * Innkeeper made themself drunk: no protection, as the printed ability says
 * (Innkeeper r3305). A step recorded before it keeps the note it recorded, and
 * its journal still replays as written.
 */
export const INNKEEPER_NOTE_RULESET_VERSION = "tb-bmr-snv-2026-12-06.7";
/**
 * The first version that wakes a resurrected "you start knowing" player at
 * once, right after the reviving step, instead of at the role's printed slot
 * (Professor r3298, Shabaloth r3265, issue #629). A journal recorded before it
 * keeps the printed slot, so its queued step replays where it was saved.
 */
export const RESURRECTED_KNOWING_RULESET_VERSION = "tb-bmr-snv-2026-12-06.8";
/**
 * The first version whose first-night Lunatic step, when the Lunatic was shown
 * a Demon that acts on the first night, is that Demon's pretend attack rather
 * than only the Minion tips (Lunatic r3112, Pukka r3249, issue #629). A journal
 * recorded before it keeps the Minion-tip target bounds, so its recorded
 * completion still replays as written.
 */
export const LUNATIC_FIRST_PRETEND_RULESET_VERSION = "tb-bmr-snv-2026-12-06.9";
/**
 * The first version that refuses to complete a Bad Moon Rising killing step
 * while a chosen, living, unprotected target still has no recorded death
 * (Shabaloth r3265, Po r3266, Zombuul r3263, Gossip r3302, Godfather r3279).
 * Older journals keep the empty outcome they recorded.
 */
export const BMR_KILLING_OUTCOME_RULESET_VERSION = "tb-bmr-snv-2026-12-06.10";
/**
 * The first version that queues a private reveal for the Exorcist block, the
 * Cerenovus madness, the Godfather's first-night Outsiders, the Evil Twin pair
 * and the Lunatic's pick (issues #596, #597, #598, #599). Older journals added
 * no such step, so replay must not insert one and break equality.
 */
export const TOKEN_REVEALS_RULESET_VERSION = "tb-bmr-snv-2026-12-06";
/**
 * The .11 identity means the #630 command contracts below. The local #629
 * merge briefly used the same number for the merged #629 rules; that meaning is
 * not supported. An .11 journal whose #629 behavior differs fails
 * `journalIntegrity`, which refuses it instead of guessing and leaves the file
 * untouched. The full build is .12.
 */
export const SV_COMMAND_CONTRACTS_RULESET_VERSION = "tb-bmr-snv-2026-12-06.11";

/**
 * The full build of #626, #629 and #630: every rule in the merged branch is
 * on at once, and each earlier identity keeps the behavior it recorded.
 */
export const FULL_RULESET_VERSION = "tb-bmr-snv-2026-12-06.12";
/** Per-recipient Mathematician counts; .12 journals keep their original behavior. */
export const MATHEMATICIAN_HOLDERS_RULESET_VERSION = "tb-bmr-snv-2026-12-06.13";
export const DAY_SWEETHEART_RULESET_VERSION = "tb-bmr-snv-2026-12-06.14";
export const MIDGAME_TWIN_REVEALS_RULESET_VERSION = "tb-bmr-snv-2026-12-06.15";
export const RULE_FOLLOWUPS_RULESET_VERSION = "tb-bmr-snv-2026-12-06.16";
/** The Goon's private alignment reveal is new; older journals have no card. */
export const GOON_ALIGNMENT_RULESET_VERSION = "tb-bmr-snv-2026-12-06.17";
/** The Moonchild's choice closes at the end of its announcement day. */
export const MOONCHILD_ANNOUNCEMENT_RULESET_VERSION = "tb-bmr-snv-2026-12-06.18";
/** The Godfather relearns the whole in-play list after resurrection. */
export const GODFATHER_RETURN_CARD_RULESET_VERSION = "tb-bmr-snv-2026-12-06.19";
export const LIBRARIAN_WAKE_ZERO_RULESET_VERSION = "tb-bmr-snv-2026-12-06.20";
export const LATE_TWIN_WIN_RULESET_VERSION = "tb-bmr-snv-2026-12-06.21";
export const SEAMSTRESS_REGISTRATION_RULESET_VERSION = "tb-bmr-snv-2026-12-06.22";
/**
 * The first version whose Virgin nomination refuses a nominator who registers
 * dead, also while that player is still physically alive (Zombuul r3263: a
 * first-dead Zombuul "cannot nominate"; Virgin r3211 keeps the ability when
 * the nomination does not count). A journal recorded before it may hold the
 * recorded nomination, so it keeps the physically-alive check and replays.
 */
export const REGISTERED_DEAD_NOMINATOR_RULESET_VERSION = "tb-bmr-snv-2026-12-06.23";
/** Earlier S&V Demon outcomes did not offer the Mayor a redirection. */
export const SV_MAYOR_REDIRECT_RULESET_VERSION = "tb-bmr-snv-2026-12-10";
/** Preserve a legacy Savant visit when its holder shares the ability (Savant r3356). */
export const SAVANT_VISIT_HISTORY_RULESET_VERSION = "tb-bmr-snv-2026-12-10.1";
/** Each Juggler wakes after their own first day of guesses (Juggler r3347). */
export const JUGGLER_HOLDER_DAY_RULESET_VERSION = "tb-bmr-snv-2026-12-11";
/** Earlier executions looked only for a native Minstrel (Minstrel r3295, Philosopher r3351). */
export const BORROWED_MINSTREL_RULESET_VERSION = "tb-bmr-snv-2026-12-11.1";
/** New commands combine both branches. Older journals retain their branch's feature set. */
export const MIXED_AND_DAY_ACTION_RULESET_VERSION = "tb-bmr-snv-2026-12-11.2";
export const RULESET_VERSION = MIXED_AND_DAY_ACTION_RULESET_VERSION;

export function triggersBorrowedMinstrel(version: string | undefined): boolean {
  return (
    version == null ||
    version === BORROWED_MINSTREL_RULESET_VERSION ||
    version === MIXED_AND_DAY_ACTION_RULESET_VERSION
  );
}

export function resolvesSvMayorRedirect(version: string | undefined): boolean {
  return triggersBorrowedMinstrel(version) || version === SV_MAYOR_REDIRECT_RULESET_VERSION;
}

export function perHolderJugglerDays(version: string | undefined): boolean {
  return (
    version == null ||
    version === JUGGLER_HOLDER_DAY_RULESET_VERSION ||
    version === MIXED_AND_DAY_ACTION_RULESET_VERSION
  );
}

export function keepsLatestSavantVisit(version: string | undefined): boolean {
  return perHolderJugglerDays(version) || version === SAVANT_VISIT_HISTORY_RULESET_VERSION;
}

/** Both branches inherited the registered-dead nominator check from .23. */
export function refusesRegisteredDeadNominator(version: string | undefined): boolean {
  return (
    version === REGISTERED_DEAD_NOMINATOR_RULESET_VERSION ||
    resolvesSvMayorRedirect(version) ||
    keepsLatestSavantVisit(version)
  );
}

export function comparesSeamstressRegistrations(version: string | undefined): boolean {
  return (
    refusesRegisteredDeadNominator(version) || version === SEAMSTRESS_REGISTRATION_RULESET_VERSION
  );
}

/** Older journals awarded the no-Demon win immediately, before pairing. */
export function defersUnpairedTwinWin(version: string | undefined): boolean {
  return comparesSeamstressRegistrations(version) || version === LATE_TWIN_WIN_RULESET_VERSION;
}

export function revalidatesLibrarianZero(version: string | undefined): boolean {
  return defersUnpairedTwinWin(version) || version === LIBRARIAN_WAKE_ZERO_RULESET_VERSION;
}

export function showsReturnedGodfatherCard(version: string | undefined): boolean {
  return revalidatesLibrarianZero(version) || version === GODFATHER_RETURN_CARD_RULESET_VERSION;
}

export function requiresMoonchildAnnouncementDay(version: string | undefined): boolean {
  return showsReturnedGodfatherCard(version) || version === MOONCHILD_ANNOUNCEMENT_RULESET_VERSION;
}

export function queuesGoonAlignmentReveal(version: string | undefined): boolean {
  return requiresMoonchildAnnouncementDay(version) || version === GOON_ALIGNMENT_RULESET_VERSION;
}

function usesIntegratedRules(version: string | undefined): boolean {
  return (
    version === FULL_RULESET_VERSION ||
    version === MATHEMATICIAN_HOLDERS_RULESET_VERSION ||
    version === DAY_SWEETHEART_RULESET_VERSION ||
    version === MIDGAME_TWIN_REVEALS_RULESET_VERSION ||
    version === RULE_FOLLOWUPS_RULESET_VERSION ||
    version === GOON_ALIGNMENT_RULESET_VERSION ||
    version === MOONCHILD_ANNOUNCEMENT_RULESET_VERSION ||
    version === GODFATHER_RETURN_CARD_RULESET_VERSION ||
    version === LIBRARIAN_WAKE_ZERO_RULESET_VERSION ||
    version === LATE_TWIN_WIN_RULESET_VERSION ||
    (version != null && comparesSeamstressRegistrations(version))
  );
}

export function excludesOnlyOwnMathematicianMark(version: string | undefined): boolean {
  return (
    version == null ||
    version === MATHEMATICIAN_HOLDERS_RULESET_VERSION ||
    version === RULE_FOLLOWUPS_RULESET_VERSION ||
    version === GOON_ALIGNMENT_RULESET_VERSION ||
    version === MOONCHILD_ANNOUNCEMENT_RULESET_VERSION ||
    version === GODFATHER_RETURN_CARD_RULESET_VERSION ||
    version === LIBRARIAN_WAKE_ZERO_RULESET_VERSION ||
    version === LATE_TWIN_WIN_RULESET_VERSION ||
    comparesSeamstressRegistrations(version)
  );
}

export function resolvesDaySweetheart(version: string | undefined): boolean {
  return (
    version == null ||
    version === DAY_SWEETHEART_RULESET_VERSION ||
    version === RULE_FOLLOWUPS_RULESET_VERSION ||
    version === GOON_ALIGNMENT_RULESET_VERSION ||
    version === MOONCHILD_ANNOUNCEMENT_RULESET_VERSION ||
    version === GODFATHER_RETURN_CARD_RULESET_VERSION ||
    version === LIBRARIAN_WAKE_ZERO_RULESET_VERSION ||
    version === LATE_TWIN_WIN_RULESET_VERSION ||
    comparesSeamstressRegistrations(version)
  );
}
export function queuesMidgameTwinReveals(version: string | undefined): boolean {
  return (
    version == null ||
    version === MIDGAME_TWIN_REVEALS_RULESET_VERSION ||
    version === RULE_FOLLOWUPS_RULESET_VERSION ||
    version === GOON_ALIGNMENT_RULESET_VERSION ||
    version === MOONCHILD_ANNOUNCEMENT_RULESET_VERSION ||
    version === GODFATHER_RETURN_CARD_RULESET_VERSION ||
    version === LIBRARIAN_WAKE_ZERO_RULESET_VERSION ||
    version === LATE_TWIN_WIN_RULESET_VERSION ||
    comparesSeamstressRegistrations(version)
  );
}
export const SUPPORTED_RULESET_VERSIONS = new Set([
  LEGACY_RULESET_VERSION,
  ANY_ROLE_ZERO_RULESET_VERSION,
  REPEATED_DEMON_WAKE_RULESET_VERSION,
  OPEN_TINKER_STEP_RULESET_VERSION,
  ANY_STEP_RESURRECTS_RULESET_VERSION,
  OPEN_PITHAG_STEP_RULESET_VERSION,
  // The released 0.4.1 version: its journals keep the free-text Dreamer and
  // Sage answers, so it must stay importable and replayable.
  "tb-bmr-snv-2026-11-17.4",
  INFO_PAIR_RULESET_VERSION,
  MANDATORY_STEP_SKIP_RULESET_VERSION,
  SEAT_ORDER_SETUP_RULESET_VERSION,
  FULL_ONE_OF_TWO_RULESET_VERSION,
  FIRST_NIGHT_TINKER_RULESET_VERSION,
  EVIL_TWIN_SHOWN_RULESET_VERSION,
  DEMON_ATTACK_SOURCE_RULESET_VERSION,
  STEP_CHOICE_LOG_RULESET_VERSION,
  REVEAL_STEPS_RULESET_VERSION,
  SV_DEMON_DEATH_RULESET_VERSION,
  CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION,
  TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION,
  ATTACK_ORDER_RULESET_VERSION,
  MOONCHILD_REGISTERED_DEAD_RULESET_VERSION,
  GAMBLER_GUESS_RULESET_VERSION,
  INNKEEPER_NOTE_RULESET_VERSION,
  RESURRECTED_KNOWING_RULESET_VERSION,
  LUNATIC_FIRST_PRETEND_RULESET_VERSION,
  BMR_KILLING_OUTCOME_RULESET_VERSION,
  SV_COMMAND_CONTRACTS_RULESET_VERSION,
  TOKEN_REVEALS_RULESET_VERSION,
  FULL_RULESET_VERSION,
  MATHEMATICIAN_HOLDERS_RULESET_VERSION,
  DAY_SWEETHEART_RULESET_VERSION,
  MIDGAME_TWIN_REVEALS_RULESET_VERSION,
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
  MIXED_AND_DAY_ACTION_RULESET_VERSION,
]);

/** Whether a command recorded under this version answers a zero held for any role. */
export function answersZeroForAnyRole(version: string | undefined): boolean {
  return version === LEGACY_RULESET_VERSION || version === ANY_ROLE_ZERO_RULESET_VERSION;
}

/**
 * Whether a command recorded under this version requires the checked Dreamer
 * and Sage pair. A direct call without a version uses current behavior; every
 * recorded version before `INFO_PAIR_RULESET_VERSION` keeps the free-text note.
 */
export function requiresInfoPair(version: string | undefined): boolean {
  return (
    version == null ||
    version === INFO_PAIR_RULESET_VERSION ||
    version === MANDATORY_STEP_SKIP_RULESET_VERSION ||
    version === SEAT_ORDER_SETUP_RULESET_VERSION ||
    version === FULL_ONE_OF_TWO_RULESET_VERSION ||
    version === FIRST_NIGHT_TINKER_RULESET_VERSION ||
    version === EVIL_TWIN_SHOWN_RULESET_VERSION ||
    version === DEMON_ATTACK_SOURCE_RULESET_VERSION ||
    version === STEP_CHOICE_LOG_RULESET_VERSION ||
    version === REVEAL_STEPS_RULESET_VERSION ||
    version === SV_DEMON_DEATH_RULESET_VERSION ||
    version === TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION ||
    version === CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION ||
    version === ATTACK_ORDER_RULESET_VERSION ||
    version === MOONCHILD_REGISTERED_DEAD_RULESET_VERSION ||
    version === GAMBLER_GUESS_RULESET_VERSION ||
    version === INNKEEPER_NOTE_RULESET_VERSION ||
    version === RESURRECTED_KNOWING_RULESET_VERSION ||
    version === LUNATIC_FIRST_PRETEND_RULESET_VERSION ||
    version === BMR_KILLING_OUTCOME_RULESET_VERSION ||
    usesIntegratedRules(version) ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    version === TOKEN_REVEALS_RULESET_VERSION
  );
}

/**
 * Whether a death recorded under this version names the attacker. Older
 * journals have no such field, so replay must not add one and break equality.
 */
export function recordsAttackSource(version: string | undefined): boolean {
  return (
    version == null ||
    version === INFO_PAIR_RULESET_VERSION ||
    version === MANDATORY_STEP_SKIP_RULESET_VERSION ||
    version === SEAT_ORDER_SETUP_RULESET_VERSION ||
    version === FULL_ONE_OF_TWO_RULESET_VERSION ||
    version === FIRST_NIGHT_TINKER_RULESET_VERSION ||
    version === EVIL_TWIN_SHOWN_RULESET_VERSION ||
    version === DEMON_ATTACK_SOURCE_RULESET_VERSION ||
    version === STEP_CHOICE_LOG_RULESET_VERSION ||
    version === REVEAL_STEPS_RULESET_VERSION ||
    version === SV_DEMON_DEATH_RULESET_VERSION ||
    version === TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION ||
    version === CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION ||
    version === ATTACK_ORDER_RULESET_VERSION ||
    version === MOONCHILD_REGISTERED_DEAD_RULESET_VERSION ||
    version === GAMBLER_GUESS_RULESET_VERSION ||
    version === INNKEEPER_NOTE_RULESET_VERSION ||
    version === RESURRECTED_KNOWING_RULESET_VERSION ||
    version === LUNATIC_FIRST_PRETEND_RULESET_VERSION ||
    version === BMR_KILLING_OUTCOME_RULESET_VERSION ||
    usesIntegratedRules(version) ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    version === TOKEN_REVEALS_RULESET_VERSION
  );
}

/**
 * Whether a death recorded under this version records the Demon attribution
 * on a typed attack. Older journals have the attacker without `demon`, so
 * replay must not add it and break equality.
 */
export function recordsDemonAttackSource(version: string | undefined): boolean {
  return (
    version == null ||
    version === DEMON_ATTACK_SOURCE_RULESET_VERSION ||
    version === STEP_CHOICE_LOG_RULESET_VERSION ||
    version === REVEAL_STEPS_RULESET_VERSION ||
    version === SV_DEMON_DEATH_RULESET_VERSION ||
    version === TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION ||
    version === CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION ||
    version === ATTACK_ORDER_RULESET_VERSION ||
    version === MOONCHILD_REGISTERED_DEAD_RULESET_VERSION ||
    version === GAMBLER_GUESS_RULESET_VERSION ||
    version === INNKEEPER_NOTE_RULESET_VERSION ||
    version === RESURRECTED_KNOWING_RULESET_VERSION ||
    version === LUNATIC_FIRST_PRETEND_RULESET_VERSION ||
    version === BMR_KILLING_OUTCOME_RULESET_VERSION ||
    usesIntegratedRules(version) ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    version === TOKEN_REVEALS_RULESET_VERSION
  );
}

/**
 * Whether a command recorded under this version writes the actor, the targets
 * and the Courtier's character to the log. Older journals stay as recorded.
 */
export function recordsStepChoice(version: string | undefined): boolean {
  return (
    version == null ||
    version === STEP_CHOICE_LOG_RULESET_VERSION ||
    version === REVEAL_STEPS_RULESET_VERSION ||
    version === SV_DEMON_DEATH_RULESET_VERSION ||
    version === TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION ||
    version === CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION ||
    version === ATTACK_ORDER_RULESET_VERSION ||
    version === MOONCHILD_REGISTERED_DEAD_RULESET_VERSION ||
    version === GAMBLER_GUESS_RULESET_VERSION ||
    version === INNKEEPER_NOTE_RULESET_VERSION ||
    version === RESURRECTED_KNOWING_RULESET_VERSION ||
    version === LUNATIC_FIRST_PRETEND_RULESET_VERSION ||
    version === BMR_KILLING_OUTCOME_RULESET_VERSION ||
    usesIntegratedRules(version) ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    version === TOKEN_REVEALS_RULESET_VERSION
  );
}

/**
 * Whether a command recorded under this version validates the Sects & Violets
 * Demon outcome: only the chosen target, no more deaths than the step allows,
 * and no empty night for a sober, healthy Demon. A direct call without a
 * version uses the new rule; older journals keep what they recorded.
 */
export function validatesSvDemonDeath(version: string | undefined): boolean {
  return (
    version == null ||
    version === SV_DEMON_DEATH_RULESET_VERSION ||
    version === TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION ||
    version === CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION ||
    version === ATTACK_ORDER_RULESET_VERSION ||
    version === MOONCHILD_REGISTERED_DEAD_RULESET_VERSION ||
    version === GAMBLER_GUESS_RULESET_VERSION ||
    version === INNKEEPER_NOTE_RULESET_VERSION ||
    version === RESURRECTED_KNOWING_RULESET_VERSION ||
    version === LUNATIC_FIRST_PRETEND_RULESET_VERSION ||
    version === BMR_KILLING_OUTCOME_RULESET_VERSION ||
    usesIntegratedRules(version) ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    version === TOKEN_REVEALS_RULESET_VERSION
  );
}

/**
 * Whether a command recorded under this version wakes a new Demon the way it
 * did before the fix: again on the night after a night change, and, after a
 * named heir, only when a later step of the night ends.
 */
export function repeatsDemonWake(version: string | undefined): boolean {
  return (
    version === LEGACY_RULESET_VERSION ||
    version === ANY_ROLE_ZERO_RULESET_VERSION ||
    version === REPEATED_DEMON_WAKE_RULESET_VERSION
  );
}

/**
 * Whether a command recorded under this version lets the host mark any death
 * on the Tinker's step, also while the Tinker is drunk or poisoned.
 */
export function marksAnyDeathOnTinkerStep(version: string | undefined): boolean {
  return (
    version === LEGACY_RULESET_VERSION ||
    version === ANY_ROLE_ZERO_RULESET_VERSION ||
    version === REPEATED_DEMON_WAKE_RULESET_VERSION ||
    version === OPEN_TINKER_STEP_RULESET_VERSION
  );
}

/**
 * Whether a command recorded under this version lets the host mark deaths on
 * a Pit-Hag step before the chosen character creates a Demon.
 */
export function marksPithagDeathsOnAnyStep(version: string | undefined): boolean {
  return (
    version === LEGACY_RULESET_VERSION ||
    version === ANY_ROLE_ZERO_RULESET_VERSION ||
    version === REPEATED_DEMON_WAKE_RULESET_VERSION ||
    version === OPEN_TINKER_STEP_RULESET_VERSION ||
    version === ANY_STEP_RESURRECTS_RULESET_VERSION ||
    version === OPEN_PITHAG_STEP_RULESET_VERSION
  );
}

/**
 * Whether a command recorded under this version lets the host bring a player
 * back on a Bad Moon Rising night step whose ability does not resurrect.
 */
export function resurrectsOnAnyStep(version: string | undefined): boolean {
  return (
    version === LEGACY_RULESET_VERSION ||
    version === ANY_ROLE_ZERO_RULESET_VERSION ||
    version === REPEATED_DEMON_WAKE_RULESET_VERSION ||
    version === OPEN_TINKER_STEP_RULESET_VERSION ||
    version === ANY_STEP_RESURRECTS_RULESET_VERSION
  );
}

/**
 * Whether a command recorded under this version refuses a skip of a living
 * actor's mandatory step. A direct call without a version uses the new rule;
 * every recorded version before it keeps the old skip so its journal replays.
 */
export function rejectsMandatorySkip(version: string | undefined): boolean {
  return (
    version == null ||
    version === MANDATORY_STEP_SKIP_RULESET_VERSION ||
    version === SEAT_ORDER_SETUP_RULESET_VERSION ||
    version === FULL_ONE_OF_TWO_RULESET_VERSION ||
    version === FIRST_NIGHT_TINKER_RULESET_VERSION ||
    version === EVIL_TWIN_SHOWN_RULESET_VERSION ||
    version === DEMON_ATTACK_SOURCE_RULESET_VERSION ||
    version === STEP_CHOICE_LOG_RULESET_VERSION ||
    version === REVEAL_STEPS_RULESET_VERSION ||
    version === SV_DEMON_DEATH_RULESET_VERSION ||
    version === TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION ||
    version === CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION ||
    version === ATTACK_ORDER_RULESET_VERSION ||
    version === MOONCHILD_REGISTERED_DEAD_RULESET_VERSION ||
    version === GAMBLER_GUESS_RULESET_VERSION ||
    version === INNKEEPER_NOTE_RULESET_VERSION ||
    version === RESURRECTED_KNOWING_RULESET_VERSION ||
    version === LUNATIC_FIRST_PRETEND_RULESET_VERSION ||
    version === BMR_KILLING_OUTCOME_RULESET_VERSION ||
    usesIntegratedRules(version) ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    version === TOKEN_REVEALS_RULESET_VERSION
  );
}

/**
 * Whether a command recorded under this version keeps the seat order fixed
 * after setup. A direct call without a version uses the new rule; every
 * recorded version before it keeps the mid-game reorder so its journal replays.
 */
export function restrictsSeatOrder(version: string | undefined): boolean {
  return (
    version == null ||
    version === SEAT_ORDER_SETUP_RULESET_VERSION ||
    version === FULL_ONE_OF_TWO_RULESET_VERSION ||
    version === FIRST_NIGHT_TINKER_RULESET_VERSION ||
    version === EVIL_TWIN_SHOWN_RULESET_VERSION ||
    version === DEMON_ATTACK_SOURCE_RULESET_VERSION ||
    version === STEP_CHOICE_LOG_RULESET_VERSION ||
    version === REVEAL_STEPS_RULESET_VERSION ||
    version === SV_DEMON_DEATH_RULESET_VERSION ||
    version === TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION ||
    version === CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION ||
    version === ATTACK_ORDER_RULESET_VERSION ||
    version === MOONCHILD_REGISTERED_DEAD_RULESET_VERSION ||
    version === GAMBLER_GUESS_RULESET_VERSION ||
    version === INNKEEPER_NOTE_RULESET_VERSION ||
    version === RESURRECTED_KNOWING_RULESET_VERSION ||
    version === LUNATIC_FIRST_PRETEND_RULESET_VERSION ||
    version === BMR_KILLING_OUTCOME_RULESET_VERSION ||
    usesIntegratedRules(version) ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    version === TOKEN_REVEALS_RULESET_VERSION
  );
}

/**
 * Whether the first-night queue includes the Tinker's death step. A direct
 * call without a version uses current behavior; every recorded version before
 * `FIRST_NIGHT_TINKER_RULESET_VERSION` keeps its old queue so its journal
 * replays as written.
 */
export function buildsFirstNightTinker(version: string | undefined): boolean {
  return (
    version == null ||
    version === FIRST_NIGHT_TINKER_RULESET_VERSION ||
    version === EVIL_TWIN_SHOWN_RULESET_VERSION ||
    version === DEMON_ATTACK_SOURCE_RULESET_VERSION ||
    version === STEP_CHOICE_LOG_RULESET_VERSION ||
    version === REVEAL_STEPS_RULESET_VERSION ||
    version === SV_DEMON_DEATH_RULESET_VERSION ||
    version === TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION ||
    version === CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION ||
    version === ATTACK_ORDER_RULESET_VERSION ||
    version === MOONCHILD_REGISTERED_DEAD_RULESET_VERSION ||
    version === GAMBLER_GUESS_RULESET_VERSION ||
    version === INNKEEPER_NOTE_RULESET_VERSION ||
    version === RESURRECTED_KNOWING_RULESET_VERSION ||
    version === LUNATIC_FIRST_PRETEND_RULESET_VERSION ||
    version === BMR_KILLING_OUTCOME_RULESET_VERSION ||
    usesIntegratedRules(version) ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    version === TOKEN_REVEALS_RULESET_VERSION
  );
}

/** Whether a command recorded under this version must name both players of a
 * one-of-two answer and, while the ability works, the prepared character and
 * pair. A direct call without a version uses the new rule; every recorded
 * version before `FULL_ONE_OF_TWO_RULESET_VERSION` keeps the role-only check.
 */
export function validatesOneOfTwoAnswer(version: string | undefined): boolean {
  return (
    version == null ||
    version === FULL_ONE_OF_TWO_RULESET_VERSION ||
    version === FIRST_NIGHT_TINKER_RULESET_VERSION ||
    version === EVIL_TWIN_SHOWN_RULESET_VERSION ||
    version === DEMON_ATTACK_SOURCE_RULESET_VERSION ||
    version === STEP_CHOICE_LOG_RULESET_VERSION ||
    version === REVEAL_STEPS_RULESET_VERSION ||
    version === SV_DEMON_DEATH_RULESET_VERSION ||
    version === TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION ||
    version === CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION ||
    version === ATTACK_ORDER_RULESET_VERSION ||
    version === MOONCHILD_REGISTERED_DEAD_RULESET_VERSION ||
    version === GAMBLER_GUESS_RULESET_VERSION ||
    version === INNKEEPER_NOTE_RULESET_VERSION ||
    version === RESURRECTED_KNOWING_RULESET_VERSION ||
    version === LUNATIC_FIRST_PRETEND_RULESET_VERSION ||
    version === BMR_KILLING_OUTCOME_RULESET_VERSION ||
    usesIntegratedRules(version) ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    version === TOKEN_REVEALS_RULESET_VERSION
  );
}

/**
 * Whether a command recorded under this version records the typed Evil Twin
 * introduction. A direct call without a version uses current behavior; every
 * recorded version before `EVIL_TWIN_SHOWN_RULESET_VERSION` keeps the
 * text-only note so its journal replays as written.
 */
export function recordsEvilTwinShown(version: string | undefined): boolean {
  return (
    version == null ||
    version === EVIL_TWIN_SHOWN_RULESET_VERSION ||
    version === DEMON_ATTACK_SOURCE_RULESET_VERSION ||
    version === STEP_CHOICE_LOG_RULESET_VERSION ||
    version === REVEAL_STEPS_RULESET_VERSION ||
    version === SV_DEMON_DEATH_RULESET_VERSION ||
    version === TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION ||
    version === CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION ||
    version === ATTACK_ORDER_RULESET_VERSION ||
    version === MOONCHILD_REGISTERED_DEAD_RULESET_VERSION ||
    version === GAMBLER_GUESS_RULESET_VERSION ||
    version === INNKEEPER_NOTE_RULESET_VERSION ||
    version === RESURRECTED_KNOWING_RULESET_VERSION ||
    version === LUNATIC_FIRST_PRETEND_RULESET_VERSION ||
    version === BMR_KILLING_OUTCOME_RULESET_VERSION ||
    usesIntegratedRules(version) ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    version === TOKEN_REVEALS_RULESET_VERSION
  );
}

/** Whether a command recorded under this version queues the change reveals. */
export function queuesChangeReveals(version: string | undefined): boolean {
  return (
    version === REVEAL_STEPS_RULESET_VERSION ||
    version === SV_DEMON_DEATH_RULESET_VERSION ||
    version === TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION ||
    version === CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION ||
    version === ATTACK_ORDER_RULESET_VERSION ||
    version === MOONCHILD_REGISTERED_DEAD_RULESET_VERSION ||
    version === GAMBLER_GUESS_RULESET_VERSION ||
    version === INNKEEPER_NOTE_RULESET_VERSION ||
    version === RESURRECTED_KNOWING_RULESET_VERSION ||
    version === LUNATIC_FIRST_PRETEND_RULESET_VERSION ||
    version === BMR_KILLING_OUTCOME_RULESET_VERSION ||
    usesIntegratedRules(version) ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    version === TOKEN_REVEALS_RULESET_VERSION
  );
}

/**
 * Whether a Tea Lady protection requires two distinct good registered-alive
 * neighbours, one on each side of her seat. A direct call without a version
 * uses the new rule; every recorded version before
 * `TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION` protected a lone surviving
 * neighbour, so its recorded prevention still replays.
 */
export function requiresTwoGoodNeighbours(version: string | undefined): boolean {
  return (
    version == null ||
    version === TEALADY_GOOD_NEIGHBOURS_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * Whether a command recorded under this version counts an optional step the
 * actor woke for and declined as a wake. A direct call without a version uses
 * the new rule; every recorded version before
 * `CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION` keeps the old count so its
 * journal's note replays as written (Chambermaid r3310).
 */
export function countsDeclinedWake(version: string | undefined): boolean {
  return (
    version == null ||
    version === CHAMBERMAID_DECLINED_WAKE_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * Whether a command recorded under this version resolves an attack's deaths in
 * the order the host chose the targets. A direct call without a version uses
 * the new rule; every recorded version before `ATTACK_ORDER_RULESET_VERSION`
 * keeps the old order so its journal replays.
 */
export function resolvesDeathsInChosenOrder(version: string | undefined): boolean {
  return (
    version == null || version === ATTACK_ORDER_RULESET_VERSION || usesIntegratedRules(version)
  );
}

/**
 * Whether a command recorded under this version refuses a Moonchild choice of
 * a player who registers dead. A direct call without a version uses the new
 * rule; every recorded version before `MOONCHILD_REGISTERED_DEAD_RULESET_VERSION`
 * keeps the physically-alive check so its journal replays as written.
 */
export function rejectsRegisteredDeadChoice(version: string | undefined): boolean {
  return (
    version == null ||
    version === MOONCHILD_REGISTERED_DEAD_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * Whether a command recorded under this version requires the Gambler's
 * character guess. A direct call without a version uses the new rule; every
 * recorded version before `GAMBLER_GUESS_RULESET_VERSION` keeps the target-only
 * completion so its journal replays as written (Gambler r3073, issue #629).
 */
export function requiresGamblerGuess(version: string | undefined): boolean {
  return (
    version == null || version === GAMBLER_GUESS_RULESET_VERSION || usesIntegratedRules(version)
  );
}

/**
 * Whether an Innkeeper step recorded under this version writes the note that
 * tells what actually happened. A direct call without a version uses the new
 * note; every recorded version before `INNKEEPER_NOTE_RULESET_VERSION` keeps
 * the note it recorded, so its journal replays byte-identically (Innkeeper
 * r3305, issue #629).
 */
export function writesTrueInnkeeperNote(version: string | undefined): boolean {
  return (
    version == null || version === INNKEEPER_NOTE_RULESET_VERSION || usesIntegratedRules(version)
  );
}

/**
 * Whether a command recorded under this version wakes a resurrected "you start
 * knowing" player at once, right after the reviving step. A direct call without
 * a version uses the new rule; every recorded version before
 * `RESURRECTED_KNOWING_RULESET_VERSION` keeps the printed slot so its journal
 * replays as written.
 */
export function wakesResurrectedKnowing(version: string | undefined): boolean {
  return (
    version == null ||
    version === RESURRECTED_KNOWING_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * Whether a first-night Lunatic step is the shown Demon's pretend attack.
 * A direct call without a version uses the new rule; every recorded version
 * before `LUNATIC_FIRST_PRETEND_RULESET_VERSION` keeps the Minion-tip step so
 * its journal replays as written (Lunatic r3112, Pukka r3249, issue #629).
 */
export function lunaticFirstNightPretend(version: string | undefined): boolean {
  return (
    version == null ||
    version === LUNATIC_FIRST_PRETEND_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * Whether a command recorded under this version refuses a Bad Moon Rising
 * killing step whose chosen, living, unprotected target has no recorded death.
 * A direct call without a version uses the new rule; older journals keep the
 * deaths they recorded.
 */
export function requiresBmrKillingOutcome(version: string | undefined): boolean {
  return (
    version == null ||
    version === BMR_KILLING_OUTCOME_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * Whether a command recorded under this version enforces the four audited
 * Sects & Violets command contracts. A direct call without a version uses the
 * new rule; every recorded version before `SV_COMMAND_CONTRACTS_RULESET_VERSION`
 * keeps the outcome it was recorded with.
 */
export function enforcesSvCommandContracts(version: string | undefined): boolean {
  return (
    version == null ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * Whether the Sweetheart's death choice is mandatory while the ability works,
 * so the night cannot close without the drunk (Sweetheart r3338). A command
 * recorded before it keeps the old skip so its journal replays.
 */
export function requiresSweetheartDeathChoice(version: string | undefined): boolean {
  return (
    version == null ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * Whether the Klutz records the public choice only after the death is
 * announced, never during the night that hid it (Klutz r3335). A command
 * recorded before it keeps its night choice so its journal replays.
 */
export function refusesKlutzChoiceAtNight(version: string | undefined): boolean {
  return (
    version == null ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * Whether a Barber pair that holds a dead Demon is refused (Barber r3341: the
 * Demon may choose 2 players, but never another Demon; a dead Demon has no
 * ability and cannot be the chooser). A command recorded before it keeps the
 * old acceptance so its journal replays.
 */
export function refusesDeadDemonInBarberPair(version: string | undefined): boolean {
  return (
    version == null ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * Whether a persistent curse or madness needs its source to still hold the
 * character. A source that changed character no longer owns the effect it
 * placed (States r1039, Glossary r3403). A command recorded before this
 * version keeps the old read so its journal replays as written.
 */
export function requiresSourceCharacter(version: string | undefined): boolean {
  return (
    version == null ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * Whether a Demon the Pit-Hag creates takes its own optional step instead of
 * being suppressed (Pit-Hag r3326: the host may wake the new Demon, see its
 * choice, and decide that no one dies). A command recorded before it keeps the
 * old suppression so its journal replays.
 */
export function queuesCreatedDemonWake(version: string | undefined): boolean {
  return (
    version == null ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * The first version whose Snake Charmer, Oracle and Klutz checks read the
 * registered death instead of physical life (Zombuul r3263: "counts as a dead
 * player in almost every way"). A command recorded before it keeps the old
 * reading, so its journal replays unchanged.
 */
export const SV_REGISTERED_LIFE_RULESET_VERSION = "tb-bmr-snv-2026-12-06.11";

/** Whether a command recorded under this version reads the registered death. */
export function readsRegisteredLife(version: string | undefined): boolean {
  return (
    version == null ||
    version === SV_REGISTERED_LIFE_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * The first version whose completed Mathematician wake removes the ABNORMAL
 * reminders only while the holder's ability works (Mathematician r3365,
 * States r1039). A command recorded before it keeps the old unconditional
 * clear, so its journal replays unchanged.
 */
export const WORKING_MATHEMATICIAN_LEDGER_RULESET_VERSION = "tb-bmr-snv-2026-12-06.11";

/** Whether only a working holder's completed wake removes the reminders. */
export function requiresWorkingLedgerClear(version: string | undefined): boolean {
  return (
    version == null ||
    version === WORKING_MATHEMATICIAN_LEDGER_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * Whether a command recorded under this version queues the separate token
 * reveals: the Exorcist block, the Cerenovus madness, the Godfather Outsiders,
 * the Evil Twin pair and the Lunatic pick. A direct call without a version uses
 * the new rule; older journals keep their queue so they replay as written.
 */
export function queuesTokenReveals(version: string | undefined): boolean {
  return (
    version == null ||
    version === TOKEN_REVEALS_RULESET_VERSION ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}

/**
 * Whether a command recorded under this version freezes a reveal's parts on
 * the step. The change-reveal identities that predate it queued their steps
 * without the field, so replay must not add one and break journal equality. A
 * direct call without a version uses the current rule.
 */
export function freezesRevealParts(version: string | undefined): boolean {
  return (
    version == null ||
    version === TOKEN_REVEALS_RULESET_VERSION ||
    version === SV_COMMAND_CONTRACTS_RULESET_VERSION ||
    usesIntegratedRules(version)
  );
}
