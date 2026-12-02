# ADR 0008: Edition-neutral script and character architecture

- Status: Proposed (revised after independent architectural review)
- Date: 2026-12-02
- Issue: [#535](https://github.com/hose1021/grimoria/issues/535),
  [#481](https://github.com/hose1021/grimoria/issues/481)
- Extends: [ADR 0006](0006-rust-wasm-engine.md)

## Context

The TypeScript engine already models scripts as data: a `Script` names role ids,
a catalog supplies teams and capabilities, official jinxes live in a versioned
snapshot, and `scriptCompatibility` classifies a pool. The Rust engine is
Trouble Brewing only: `tb/roles.rs` holds a static table, `tb/setup.rs` validates
against the TB pool, `tb/night.rs` builds the TB queue, `tb/commands.rs` ignores
`patch.script`, and `invariants.rs` hardcodes 72 role ids. Adding an edition or a
new script currently means editing shared modules.

Epic #535 must migrate Bad Moon Rising and Sects & Violets; issue #481 adds a
24-character mixed script and ten carousel characters with official jinxes. The
engine must accept an arbitrary roster of registered characters and a new script
must not require engine, adapter or UI changes.

## Decision

1. **One registry is the single source of truth.** A `CharacterDefinition` record
   holds the stable id, team, edition (including `carousel`), ability key,
   first/other-night positions, setup capability, capability list, pinned oldid
   and support level. Records live in one registry table; non-trivial abilities
   attach handlers from the character's module. Pure-data characters need no
   module. Every derived list (role ids, teams, support, night order, invariants)
   is generated from the registry; the parallel catalogs are removed. Adding a
   character edits its module/record, its localization keys and its tests; the
   registry data entry is metadata, not engine logic.
2. **Scripts are data and settable through the command pipeline.** A script
   definition holds id, name, role ids, source, author, manual-only flag and the
   certified ruleset revision. `bagUpdate` (or a dedicated `setScript`) accepts
   `patch.script`/`scriptId`, validates it with the canonical parser, journals it
   and replays it. Role lookup has three states: an unknown id rejects the
   parse/command; a known official character without a registry record is
   accepted and yields an `unsupported` verdict; a registered character yields
   the computed verdict. A `custom` mixed pool of registered role ids is
   accepted. Official script JSON uses the same parser.
3. **Setup is capability-driven and deterministic.** Composition uses the
   standard player-count table. Each setup character contributes a modifier;
   modifiers apply in script role order, clamp to the legal composition and
   reject a contradiction. A character that offers a choice (`+0 or +1`) is a
   host decision recorded in the setup. No edition branch and no hardcoded role
   ids remain in composition.
4. **The capability taxonomy is the existing TypeScript union, extended
   explicitly.** Kinds are `night-step`, `death-step`, `death-trigger`,
   `day-action`, `win`, `transformation`, `information`, `adjudication`,
   `execution`, plus the new shared arms the editions need: `setup`,
   `nomination`, `vote`, and a typed `effect` with enumerated decision arms
   (`kill`, `poison`, `madness`, `timed-effect`, `retention`, `permanent`), never
   an open payload. The Phase 6 arms are `setup`, `nomination`/`vote` budgets and
   the typed effect extensions the BMR/S&V roles need. The Al vs Al matrix arms
   (day-action win, death-trigger information, alignment madness, per-target
   night answers, hidden identity/registration) are follow-up ADRs outside Epic
   #535. A new kind requires an ADR. The kernel dispatches by kind.
5. **Jinxes are a centralized, versioned, complete registry.** The committed
   date of `docs/official/jinxes.json` is the evidence revision. Every official
   pair whose two roles appear in a script is looked up in the snapshot, not in a
   hand-picked list. A pair without a registered behavior returns an explicit
   `unsupported` interaction (reason, source, no test) instead of throwing. A
   completeness test covers the whole snapshot; drift fails the gate.
6. **Compatibility has three outcomes, not two.** `verified` (automatic),
   `requires-storyteller-choice` (automatic with host decisions) and
   `unsupported` (not automatic). `manualOnly` is a script flag only; it is not
   the name of a capability outcome. Automatic play is refused for any
   unsupported role or interaction.
7. **History is frozen by a resolved definition and a registry revision.** The
   saved game persists the resolved script definition (role ids, resolved night
   positions, setup capabilities, support) plus a registry revision/hash and the
   per-role oldids. Replay reads the frozen definition, not the live tables. The
   journal's per-command `rulesetVersion` governs command semantics and takes
   precedence over `script.rulesetRevision`, which records certification; both
   are validated. New shared semantics get new ruleset versions; removing the
   `deferred_effect_semantics` placeholders is version-gated. Additive optional
   fields (`registeredDead`, resolved definition) are allowed; a game without
   them has unchanged canonical bytes. Night-order ties break by declared
   position, then script role order. Custom script ids use the existing
   `custom-<hash(name|roles)>` rule.
8. **Localization and UI derive from the registry.** The engine returns stable
   codes and metadata; human text stays in the locale files keyed by character
   and capability id. Roles, night order, setup options and jinx notes render
   from the registry and the definition. The definition-only acceptance test
   proves no React change is needed for a new script.

## Why not a rules interpreter

A data-driven script and registry layer is necessary; a general-purpose rules
language or dynamic executable plugins are not. Every existing character and the
ten carousel characters map to the capability kinds plus a small set of new
shared arms. An interpreter would add a second execution model, an eval surface
and a compatibility burden without evidence that the kinds are insufficient.

## Al vs Al stress test (issue #481)

The reference script (AL VS AL 2.3, 24 characters) mixes TB, BMR and S&V
characters. Fourteen are supported today. The ten carousel characters are out of
scope for Epic #535 and stay in a follow-up epic; the architecture must accept
them as records with explicit capability outcomes. The mapping is recorded as a
matrix:

| Character | Mapping | Status |
| --- | --- | --- |
| Bounty Hunter | setup (evil Townsfolk) + death-trigger information step | new shared arm |
| General | host judgment information | manual-only (host) |
| Balloonist | setup modifier (+0/+1 Outsider) | new shared arm (setup) |
| Alsaahir | day-action win | new shared arm (day win) |
| Fisherman | host advice | manual-only (host) |
| Banshee | death trigger + nomination/vote budget | new shared arm |
| Plague Doctor | Storyteller-granted Minion ability | manual-only (host) |
| Harpy | madness (alignment condition) + conditional death | extend madness arm |
| Marionette | setup placement + hidden identity/registration | new shared arm |
| Al-Hadikhia | per-target secret choice + collective outcome | new shared arm |

None requires an edition-specific engine or a second coordinator. The matrix is
a design gate: each new arm gets its own ADR and tests; the ten implementations
belong to the follow-up epic. The carousel pins are proposals until the owner
approves them and the manifest is extended; tests use a synthetic fixture
meanwhile, never an unapproved roster.

## Acceptance criterion

Adding a script composed only of supported characters and supported interactions
requires only a script definition: no Rust engine, WASM adapter or React change.
Adding a character requires its record/module, metadata, localization, pinned
evidence and tests. Allowed shared touches are the registry data entry, the
localization key files and tests; a shared engine change is allowed only for a
genuinely new mechanic with its own ADR.

Proof gates:
1. A definition-only test imports a new mixed script into a fresh state, deals
   and runs automatically, with no shared file edit. It runs after the registry
   and script path (tasks 1.1-1.2) with a synthetic mixed registry of supported
   characters, before the 50-role behavior tables (tasks 1.3 metadata and
   2.1/3.1 handlers). Task 1.3 adds registry metadata only; the behavior, setup
   and night handlers belong to tasks 2.1 and 3.1.
2. A test-only character is added through one record/module and one localization
   record; a diff check asserts no other production file changed.
3. A script containing a manual-only character yields the matching compatibility
   outcome, and the engine offers the host decision instead of inventing it.
4. The Al vs Al matrix fixture imports, returns the expected verdict, and becomes
   automatic only after the follow-up mechanics land.
5. UI/WASM proof: the new script renders and runs without React or adapter edits.

## Consequences

- `tb/` becomes an edition table over the registry; the kernel extracts generic
  step, death, day, effect and information paths.
- The registry, scripts, jinxes and compatibility verdicts become versioned,
  testable data with pinned sources.
- Phases 6-9 follow this structure; the ten Al vs Al characters are a separate
  follow-up epic after the Rust/WASM migration.
