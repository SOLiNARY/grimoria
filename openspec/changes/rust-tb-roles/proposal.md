# Proposal

Issue: #535

## Why

Phases 0–4 built the wire contract, the shared command kernel and the shared
effect/lifecycle mechanisms. No character ability runs in Rust yet. Trouble
Brewing is the first edition to migrate because its 22 characters exercise
every shared mechanic the later editions reuse: timed poison and protection,
registration, conditional wakes, attacks, executions, Demon succession and
alternative win conditions.

## What Changes

- Register all 22 Trouble Brewing characters with their team, setup effect and
  official night position.
- Migrate the Trouble Brewing setup surface: bag validation, composition,
  Storyteller secrets, distribution, seat claims and the first night.
- Build the first-night and other-night queues from the official nightsheet,
  filtered to living seats and conditional wakes.
- Implement information abilities and explicit Storyteller choices for the
  Washerwoman, Librarian, Investigator, Chef, Empath, Fortune Teller,
  Undertaker, Ravenkeeper and Spy.
- Implement registration for the Spy and the Recluse without inventing an
  answer: the Storyteller chooses among the legal registrations.
- Implement the Poisoner, Drunk, Monk and the shared protection and impairment
  predicates.
- Implement nominations, votes, dead votes, execution and the execution
  threshold.
- Implement the Virgin, Slayer, Ravenkeeper and Undertaker conditional
  abilities.
- Implement Imp attacks and self-kill, Demon succession and Scarlet Woman
  inheritance.
- Implement Mayor redirection and the Trouble Brewing win conditions.
- Implement the remaining Trouble Brewing command handlers over the shared
  kernel; no second pipeline or state model is introduced.
- Add per-rule native tests, seeded differential games, interaction tests,
  journal replay, mutation probes and minimized divergence fixtures.

## Out of Scope

Bad Moon Rising and Sects & Violets character migration, new characters or
house rules, production WASM loading, TypeScript gameplay changes,
`pg.game.v4` migration or production cutover. Official-rule correctness is
tracked separately from TypeScript implementation parity.

## Rollback

Revert this change. The TypeScript engine remains the only production engine and
no saved state changes shape.
