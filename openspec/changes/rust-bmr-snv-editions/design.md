# Design

Issue: #535

Pinned sources: Bad Moon Rising roster r2871, Sects & Violets roster r3127,
Setup r1361, Rules Explanation r1310, Glossary r3168, States r1039. Per-character
oldids are recorded in `docs/rules-sources.md` and the role catalog tests. The
TypeScript engine is the compatibility oracle, not proof of official rules.

## Kernel gates

| Gate | Change | Why it gates |
| --- | --- | --- |
| K0 edition registry | Edition-neutral role catalog, teams, composition, first/other night order and setup; `bmr`/`snv` accepted by start/deal/import | Nothing can be dealt or woken before this |
| K1 step engine | Move the generic step completion, target modes, rejection, notes and logs out of `tb/night.rs` into `kernel/steps.rs`; keep thin TB/BMR/S&V adapters | Stops every new role landing in `tb/` |
| K2 effect model | Add `survives-execution`, `pukka-death`, `madness`, `witch`, retention, permanent poison/drunk, on-death semantics; remove the `deferred_effect_semantics` placeholders; edition-neutral registration | BMR protection/Zombuul/Goon; S&V Sweetheart/Witch/Mutant/Cerenovus/Vigormortis |
| K3 death pipeline | First-death replacement, protection order/bypass, multi-kill, resurrection, attack source, death-time impairment, triggers | All BMR death roles; S&V Fang Gu/Barber/Klutz/Sage |
| K4 information | Shape-driven answers and legal options; Vortox/impaired host gate; per-edition information modules | All information roles |
| K5 day and win | Execution survival, Minstrel, Pacifist, Witch, madness review; win order Mastermind, Vortox, Evil Twin, Klutz, existing Saint/Mayor | Day and win roles |
| K6 transformation | Replace/swap, alignment rules, borrowed ability, permanent poison, Demon count, current-night requeue | Pit-Hag, Barber, Snake Charmer, Philosopher, Fang Gu |
| K7 surface | Command, event, fixture and differential surface | Host parity, replay, undo, mutation probes |

Build order: K0, K1, K2 first. Then BMR follows K3 and K5; S&V information
follows K4 and transformation follows K6. Groups 2 and 3 of the role plan run in
parallel after their gates; Fang Gu and Evil Twin need both K3 and K6.

## Script architecture

ADR 0008 fixes the extensibility model. The character registry is the single
source: a `CharacterDefinition` record holds the stable id, team, edition
(including `carousel`), ability key, night positions, setup capability,
capability list, pinned oldid and support. Role ids, teams, support, night order
and invariants derive from it; a pure-data character needs only its record.

Scripts are definitions (id, name, role ids, source, author, manual-only flag,
certified ruleset revision). A command accepts and journals
`patch.script`/`scriptId`; the canonical parser dedupes, preserves order, accepts
`custom` mixed pools of registered roles and reports unregistered roles as
unsupported. No edition switch remains.

Capabilities use the existing TypeScript taxonomy plus recorded shared arms
(`setup`, `nomination`, `vote`, typed `effect`). A new kind needs an ADR.
Compatibility has three outcomes: verified (automatic), requires-storyteller-
choice (automatic with host decisions) and unsupported (not automatic);
`manualOnly` is a script flag only.

Official jinxes are looked up from `docs/official/jinxes.json` for every pair
whose roles appear in the script. A pair without registered behavior is an
explicit unsupported interaction, never a throw. A completeness test covers the
snapshot.

History is frozen: the save persists the resolved definition, a registry
revision/hash and the per-role oldids. The journal's per-command
`rulesetVersion` governs semantics and takes precedence over the script's
certified revision. New shared semantics get new ruleset versions; the
deferred-effect removal is version-gated. Additive optional fields leave old
canonical bytes unchanged. Night-order ties break by declared position, then
script order.

Proof gates, in order: 0.1-0.5 land; 1.1-1.2 add the registry and script path;
0.6 (definition-only) passes with a synthetic mixed registry of supported
characters; 1.3 adds the 50 registry metadata records; 2.1/3.1 add the behavior,
setup and night handlers; 0.7 (test-only character) and 0.8-0.11 (history,
setup composition, Al vs Al matrix, UI/WASM proof) follow. Role lookup is
three-state: an unknown id rejects; a known official character without a record
accepts as unsupported; a registered character computes the verdict.

Acceptance: a new script of supported characters needs only its definition; a
new character needs its record/module, metadata, localization, pinned evidence
and tests. The Al vs Al script is the stress test; its ten carousel characters
stay out of Epic #535 and map to recorded shared arms or manual-only outcomes.

## Module layout

```
crates/grimoria-domain/src/
  kernel/steps.rs        generic step engine and target modes
  kernel/roles.rs        registry-derived role identity, team and registration
  kernel/setup.rs        composition and seat order over the registry
  bmr/{mod,roles,setup,night,information,day}.rs
  snv/{mod,roles,setup,night,information,transformation,day}.rs
```

`tb/` keeps its role table and handlers and calls the kernel. No second pipeline
or state model is introduced; every command goes through `store.dispatch`.

## Decisions

1. **Registered-dead is a state field, not an effect.** Zombuul needs an alive
   game count with dead registration for Tea Lady, Chambermaid and Scarlet
   Woman. A `registeredDead` flag on the player composes with the existing
   registration choices and keeps death checks explicit.
2. **Pukka death is delayed by a `pukka-death` effect with a source.** The
   Exorcist suspension removes pending death; the next night resolves it unless
   protection clears it. No impromptu state outside effects.
3. **Madness is an effect with source, target, character or Outsider condition
   and expiry.** `endDay` is blocked until each review has a reasoned decision;
   the penalty applies at execution and recovery. The Storyteller decides; the
   engine never auto-fills the decision.
4. **Transformation edits the player record and requeues the current night by
   official position.** Alignment stays unless the character's rule changes it
   (Snake Charmer, Fang Gu). Borrowed abilities keep the original role record and
   mark the owner drunk.
5. **Vortox falsifies information through the host-answer gate.** True values
   are not offered; the response carries the legal options plus the reason.
6. **The step engine is shape-driven, not role-branched.** A role supplies the
   step shapes and legal options; the kernel validates, records and rejects.

## Testing

- Per-role tests assert the official source's timing, exceptions and
  Storyteller choices.
- Differential tests run seeded games through the TypeScript oracle and the Rust
  engine and compare structural, canonical and wire bytes.
- Replay, undo and journal tests reuse the Phase 5 handle fixtures; the 18-entry
  legacy journal stays readable.
- Mutation probes cover the new death, effect, transformation and win paths.
- The register gains one row per shared gate and per role group.

## Risks

- The TB extraction (K1) is the largest structural change; it must keep every
  TB test unchanged and its bytes stable.
- Mixed-edition registration and Zombuul compose with the TB Spy/Recluse
  choices; the kernel must not assume TB role ids.
- Transformation can reorder the current night; requeueing must be
  deterministic and replayable.
