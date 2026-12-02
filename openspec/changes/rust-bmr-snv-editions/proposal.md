# Proposal

Issue: #535

## Why

Phase 5 delivered the version-1 wire contract, the shared command kernel, the
effect/lifecycle mechanisms and the session handle. Trouble Brewing runs in Rust.
Bad Moon Rising (25 characters) and Sects & Violets (25 characters) still run
only in TypeScript, so the production engine cannot replace the TypeScript rules
engine yet.

The two editions reuse the shared mechanics but add a general step engine,
multi-target attacks, resurrection, registered-dead state, delayed poison,
character transformation, madness, edition-specific win conditions and an
edition-neutral role/registration catalog. The kernel is TB-hardcoded today.

## What Changes

- Extract the edition-neutral role catalog, composition, setup, night order and
  step engine from the Trouble Brewing modules into kernel modules with thin
  edition adapters.
- Add the effect model for `survives-execution`, `pukka-death`, `madness`,
  `witch`, retention, permanent poison/drunk and on-death semantics; remove the
  deferred character-semantics placeholders.
- Make the death pipeline edition-neutral: first-death replacement, protection
  order and bypass, multi-kill, resurrection, attack source, registered-dead and
  death triggers.
- Migrate the Bad Moon Rising setup surface and all 25 characters with their
  pinned sources: Chambermaid, Courtier, Exorcist, Fool, Gambler, Gossip,
  Grandmother, Innkeeper, Minstrel, Pacifist, Professor, Sailor, Tea Lady, Goon,
  Lunatic, Moonchild, Tinker, Assassin, Devil's Advocate, Godfather, Mastermind,
  Po, Pukka, Shabaloth, Zombuul.
- Migrate the Sects & Violets setup surface and all 25 characters with their
  pinned sources: Artist, Clockmaker, Dreamer, Flowergirl, Juggler,
  Mathematician, Oracle, Philosopher, Sage, Savant, Seamstress, Snake Charmer,
  Town Crier, Barber, Klutz, Mutant, Sweetheart, Cerenovus, Evil Twin, Pit-Hag,
  Witch, Fang Gu, No Dashii, Vigormortis, Vortox.
- Implement the host-facing commands the editions need: `gossipStatement`,
  `tinkerDeath`, `moonchildChoice`, `recordBmrOutcome`, `recordSvOutcome`,
  `resurrectPlayer`, `jugglerGuess`, `artistQuestion`, `savantVisit`,
  `recordAbnormal`, `recordKlutzChoice`, `madnessPenalty`, `recoverClaim`,
  `setReviewOpen`, `setWinner` and `manualCorrection`.
- Add conformance fixtures, differential scripts, replay/undo coverage and
  mutation probes for both editions.

The Alchemist is a Traveller, outside the supported set and not part of the 25
Sects & Violets roles.

## Out of Scope

Production WASM adapter and cutover (Phases 8-9), TypeScript gameplay changes,
house rules, `pg.game.v4` shape changes and new editions. Official-rule
correctness is tracked separately from TypeScript implementation parity.

## Rollback

Revert this change. The TypeScript engine remains the production engine and no
saved state changes shape.
