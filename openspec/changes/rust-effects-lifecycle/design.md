# Design

## Oracle inventory

- Effect temporality, source/target validity, poison/drunk dependency resolution,
  cycle rejection, permanent and on-death suspension:
  `src/core/model/effect-graph.ts` (`effectGraph`, `resolveAt`, `topological`,
  `creationInvalid`; rules r1039, r2977, r3015, r3168).
- Effect predicates and protection:
  `src/core/engine/effects.ts` (`effectActive`, `isImpaired`, `protectionFor`,
  `soldierSafe`, `mayorRedirects`, `butlerMaster`; rules r2594, r2636, r3160,
  r1768).
- Cascade order and event priority: `src/core/model/effect-graph.ts`
  (`orderCascade`, `EVENT_PRIORITY`, `CYCLIC_CASCADE`).
- Lifecycle phases: `src/core/engine/lifecycle.ts` (`COMMAND_PHASES`,
  `lifecycleGuard`; SYS-LIFECYCLE-02).
- Invariants: `src/core/engine/command-state.ts` (`checkInvariants`).
- Historical versions and predicates: `src/core/engine/command-versions.ts`
  (15 runtime versions, `answersZeroForAnyRole`, `recordsAttackSource`,
  `recordsDemonAttackSource`, `recordsStepChoice`, `repeatsDemonWake`,
  `marksAnyDeathOnTinkerStep`, `marksPithagDeathsOnAnyStep`,
  `resurrectsOnAnyStep`, `rejectsMandatorySkip`, `restrictsSeatOrder`,
  `buildsFirstNightTinker`, `validatesOneOfTwoAnswer`,
  `recordsEvilTwinShown`).
- Context cycle helpers: `src/core/engine/context.ts` (`currentAt`, `cycleOf`).

## Representation

`EffectRecord` parses `id`, `kind`, `sourceId`, `targetId`, `start`, `expires`,
`active`, `permanent`, `onDeath`, `vigormortis`, `bmr`, `day` and keeps the
original `Value` unchanged. Serialization returns that original value, so unknown
fields and legacy save bytes survive.

`DeadAt` uses the TypeScript cycle: night `2n-1`, day `2n`. A missing start is
always started; a missing expiry never expires.

## Resolution

`EffectGraph` mirrors `effectGraph`: filter impairing effects, reject effects
whose source was already impaired when created, probe the current start and
expiry times in oracle insertion order for cycles, then topologically resolve
poison/drunk effects. A missing start counts as negative infinity when finding
earlier effects. Permanent effects ignore source impairment; `vigormortis`
effects still depend on their source; on-death drunkenness survives a dead
source. A cycle returns the sorted effect ids and no partial state.

Ordering uses a pinned ASCII collation over printable U+0020..U+007E. The
primary table is Node's en-US order for space, punctuation, digits and letters;
uppercase folds to lowercase at the primary level and compares after lowercase
at the tertiary level. `Ab` sorts before `ac` and `a!` before `a.`. Cycle
identities use UTF-16 `sort()` order; the collation never reads the ambient
locale. Accented Latin, combining marks, Greek, supplementary characters and
every other character outside printable ASCII are unsupported. A cascade with
more than one such identity fails closed with `UNSUPPORTED_EFFECT_IDENTITY`;
the shared lifecycle rejects it before mutation.

Effect, player, source, target and cascade identities are native `Wtf16`
values. Escaped identity strings are not used, so a lone surrogate and the
literal text `\uD800` remain distinct, and supplementary pairs round-trip.
Invariant and lifecycle error arrays also carry `Wtf16` values.

`effect_active` mirrors the general predicate for role-change, poison, drunk and
persistent effects. Protection helpers use `active_effects` and `is_impaired`.
Predicate APIs take `Wtf16` identities, so a lone surrogate is never decoded as
text; WASM accepts JSON-encoded identities at the boundary. An unsupported
effect graph returns `UNSUPPORTED_EFFECT_IDENTITY` from every predicate.
Cyclic graphs keep their legacy successful predicate values. Role-specific
Vigormortis retention stays a later character migration: a state containing it
is rejected by validation, preview and apply before mutation, and replay
rejects a journal based on it. Pukka remains explicitly rejected.

## Cascade and lifecycle

`order_cascade` implements the shared priorities (`death` 10, `on-death` 20,
`delayed` 30, `conditional-wake` 40, `impairment` 50, `win` 60), stable key
ordering and typed cycle errors. The shared post-command lifecycle hook runs on
every `run_draft` apply over the isolated draft. Effect cycles preserve
`CYCLIC_EFFECT_DEPENDENCY` with the legacy reason; invariant failures use
`invariant-violation` with the actual errors. Any failure rejects the whole
command with no committed state, journal or ledger. Implemented poison, drunk
and protection effects pass; Pukka and character-specific mechanics stay
explicitly rejected.

## Historical rulesets

`RulesetVersion` is construction-safe and holds all 15 runtime identities. The
same registry drives preparation validation and `ExecutionContext`. Predicates
reproduce `command-versions.ts` for zero answers, attack source, Demon
attribution, step choice logging, repeated Demon wakes, Tinker/Pit-Hag/
resurrection openness, mandatory skip, seat order, first-night Tinker,
one-of-two answers and Evil Twin shown data.

## Invariants

One implementation mirrors `checkInvariants`, including the supported role
catalog for `shownRoleId`, empty-script rejection, aggregated setup references
and exact TypeScript error ordering.

## Boundaries

No character ability, scenario, production WASM loading, save-format change,
TypeScript gameplay change or cutover. The TypeScript engine remains the sole
production engine. Unsupported effect kinds remain readable and lossless but are
outside the tested graph surface until their semantics are implemented.
