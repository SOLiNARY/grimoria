# Tasks

Issue: #535

## 0. Script architecture (ADR 0008)

- [x] 0.1 Registry as the single source: `CharacterDefinition` with stable id, team, edition (including `carousel`), ability key, night positions, setup capability, capabilities, oldid and support; derive role ids, teams, support, night order and invariants; remove the parallel catalogs.
- [x] 0.2 Script definitions: canonical parser, `bagUpdate`/`setScript` accepting `patch.script`/`scriptId`, journal and replay, `custom` mixed pools. Role lookup has three states: unknown id rejects, known official but unregistered accepts with an unsupported verdict, registered computes the verdict.
- [ ] 0.3 Capability taxonomy: adopt the TypeScript `RoleCapability` union; add the Phase 6 arms (`setup`, `nomination`, `vote`, typed `effect`). The Al vs Al matrix arms (day win, death-trigger information, alignment madness, per-target answers, hidden identity) are follow-up ADRs outside Epic #535. One ADR per new arm.
- [x] 0.4 Jinx registry: snapshot-driven lookup of every applicable official pair; explicit `unsupported` instead of a throw; completeness test over `docs/official/jinxes.json`.
- [x] 0.5 Compatibility: three outcomes (`verified`, `requires-storyteller-choice`, `unsupported`); `manualOnly` is a script flag only.
- [x] 0.6 Definition-only gate: import a new mixed script into a fresh state, deal and run automatically, no shared file edit. Hard gate after 1.1-1.2 with a synthetic mixed registry of supported characters, before 1.3 metadata and the 2/3 behavior migration.
- [ ] 0.7 Test-only character gate: one record/module plus one localization record; assert no other production file changed.
- [x] 0.8 History: persist the resolved definition, registry revision/hash and per-role oldids; `rulesetVersion` precedence; new ruleset versions for every gate that changes observable semantics (K2-K6); version-gate the deferred-effect removal; old-bytes and replay-after-table-change tests; night-order tie-break and script-id rules.
- [x] 0.9 Setup capabilities: modifiers applied in script role order, clamped to legal composition, contradictions rejected; host choice for `+0/+1`.
- [x] 0.10 Al vs Al: record the ten-character capability matrix; add a synthetic 24-role fixture expecting the three-state verdict (registered, known-unregistered unsupported, unknown rejected); keep carousel pins as proposals until owner approval.
- [x] 0.11 UI/WASM proof (moved to Phase 8): the new script renders and runs through the production WASM adapter without React or adapter edits; registry-driven localization keys. Mandatory before production cutover and release acceptance; not satisfied by the wasm-bindgen tests. See owner decision 2026-12-02.
  - Evidence: `PG_ENGINE_PARITY=1 node scripts/browser-check.ts mixed-script` with WASM as the production default configures, deals, renders, starts and plays a data-only mixed script through the real adapter, and asserts the engine asset loaded. The proof found a mixed queue-order defect; the fix is `normalize_mixed_steps` in `crates/grimoria-domain/src/tb/night.rs`, proven by `a_mixed_script_orders_the_queue_by_the_shared_nightsheet` and the same browser check.

## 1. Kernel gates

- [x] 1.1 K0: add the edition-neutral registry and setup over the character table; keep the TB table as data.
- [x] 1.2 K0: accept any script in start, deal and import; unknown ids reject, known official but unregistered roles accept as unsupported, registered roles compute the verdict.
- [x] 1.3 K0: registry metadata records for the 25 BMR and 25 S&V characters. Behavior, setup and night handlers land in 2.1 and 3.1.
- [ ] 1.4 K1: extract the generic step engine from `tb/night.rs` into `kernel/steps.rs`; TB tests unchanged. The queue now derives from the script and registry for non-TB scripts; TB bytes stay on the legacy path (`a_mixed_game_builds_a_registry_ordered_night_queue`).
- Death pipeline: the Fool survives its first Demon attack and its first execution (spent once); its support is now verified (`the_fool_survives_once_then_dies`, `the_fool_survives_an_execution_once`).
- Sailor: a sober Sailor survives any attack and execution (`the_sailor_cannot_die`); each night the host chooses the Sailor or the target to be drunk until dusk, and the step requires that choice (`the_sailor_step_makes_the_chosen_player_drunk`). Support verified.
- Innkeeper: two chosen players cannot die tonight and one of them is drunk until dusk; support verified (`the_innkeeper_protects_two_and_makes_one_drunk`).
- Tea Lady: both good living neighbours cannot die by attack or execution; support verified (`the_tealady_protects_good_neighbours`).
- Minstrel: a Minion execution makes every other player drunk until dusk tomorrow; support verified (`a_minion_execution_makes_everyone_else_drunk`).
- Assassin: once per game, kills a living target and bypasses Monk, Innkeeper, Tea Lady, Sailor, Soldier and Fool protection; support verified (`the_assassin_bypasses_protection_once`).
- Devil Advocate: each night grants one living player a survives-execution effect for the next day; support verified (`the_devil_advocate_protects_the_chosen_execution`).
- Pacifist: a Storyteller decision spares a real-good execution only while a sober living Pacifist exists; support verified (`the_pacifist_spares_a_good_execution`).
- [ ] 1.5 K2: add `survives-execution`, `pukka-death`, `madness`, `witch`, retention and permanent impairment effects.
- [ ] 1.6 K2: add the registered-dead player field and edition-neutral registration.
- [ ] 1.7 K2: remove the `deferred_effect_semantics` placeholders behind a version gate; lifecycle and invariants keep accepting the new records.
- [ ] 1.8 K3: edition-neutral death pipeline with protection order, bypass, multi-kill, resurrection and attack source.
- [ ] 1.9 K4: shape-driven information engine with the Vortox/impaired host gate.
- [ ] 1.10 K5: day and win pipeline: execution survival, Mastermind, Pacifist, Minstrel, Witch, madness review, Vortox, Evil Twin, Klutz.
- [ ] 1.11 K6: transformation module: replace/swap, alignment, borrowed ability, permanent poison, Demon count, current-night requeue.
- [ ] 1.12 K7: edition commands, events, conformance fixtures and differential scripts.
- [ ] 1.13 K7: mutation probes for the new death, effect, transformation and win paths.

## 2. Bad Moon Rising

- [x] 2.1 Behavior, setup and night handlers for the 25 characters over the registry records (r2871).
- [x] 2.2 Setup: Godfather ±1 Outsider, Lunatic mask and bluffs.
- [x] 2.3 Night: Chambermaid, Courtier, Exorcist, Gambler, Innkeeper, Professor, Sailor, Tea Lady, Assassin, Devil's Advocate, Zombuul done; Godfather, Po, Pukka, Shabaloth remaining.
- [x] 2.4 Death: Fool, Grandmother, Moonchild, Tinker, Zombuul registered-dead (the second death is real and gives good the win), Shabaloth resurrection.
- [x] 2.5 Day: Gossip, Minstrel, Pacifist, Mastermind, Goon.
- [x] 2.6 Information: Chambermaid wake counts, Grandmother character, Godfather Outsider list, Lunatic choice report.
- [ ] 2.7 Tests: per-role official-source tests and the BMR differential corpus.

## 3. Sects & Violets

- [x] 3.1 Behavior, setup and night handlers for the 25 characters over the registry records (r3127).
- [x] 3.2 Setup: Fang Gu +1 Outsider, Vigormortis -1 Outsider, Evil Twin pair.
- [x] 3.3 Night: Artist, Dreamer, Flowergirl, Juggler, Oracle, Seamstress, Town Crier, Sage, Snake Charmer, Witch, Cerenovus, Pit-Hag, Fang Gu, No Dashii, Vigormortis, Vortox.
- [x] 3.4 Death: Sweetheart, Klutz, Sage, Evil Twin win, Barber swap.
- [x] 3.5 Day: Savant, Mutant madness, Cerenovus madness, Witch nomination, Vortox no-execution win.
- [x] 3.6 Information: Clockmaker, Dreamer, Flowergirl, Juggler, Mathematician, Oracle, Sage, Seamstress, Town Crier.
- [x] 3.7 Transformation: Pit-Hag, Barber, Snake Charmer, Philosopher, Fang Gu.
- [ ] 3.8 Tests: per-role official-source tests and the S&V differential corpus.

## 4. Verification

- [ ] 4.1 Fixtures for setup, night, death, transformation, win and replay.
- [ ] 4.2 Differential games (seeded) with structural, canonical and wire parity.
- [ ] 4.3 Handle replay, undo and journal compatibility for both editions.
- [ ] 4.4 Register rows for every shared gate and role group.

## Evidence

- RED: in a temporary worktree at dev `75f5563` (removed after the run), a
  temporary `script_gate` test failed with `left: Some("tb")` against
  `right: Some("gate-mixed")`; `bagUpdate` ignored `patch.script` and left the
  default script.
- GREEN: on this branch, `cargo test -p grimoria-domain --lib` passes 138
  tests, including `a_script_definition_sets_and_runs_without_code_changes`:
  a script definition with bag and bluffs is set through `bagUpdate`, the game
  deals and `setNotes` runs, with no code change.
- Registry: 22 TB records plus the 181-entry official snapshot; three-state
  lookup and jinx snapshot tests pass.
- Roster reset without a script: `a_roster_reset_without_a_script_keeps_the_current_script`
  proves `set_roster` preserves `script` and `scriptId`.
- Mutation gate: 33/33 killed, including the script-patch, Fool, Tea Lady and Assassin-bypass probes.
- Registry: 72 records (22 TB, 25 BMR, 25 S&V) with snapshot teams, setup flags and matrix oldids; `invariants` accepts any registered role instead of the 72-id literal. Non-TB records are `unsupported` until their handlers land.
- Setup: bag counts, membership and team alignment resolve through the registry; a mixed TB+BMR bag validates (`a_mixed_bag_validates_through_the_registry`).
- Registry gate: `a_test_character_is_added_through_the_registry_alone`
  builds a table-parameterized registry with one test record and a mixed TB/BMR
  script, and gets a verified automatic verdict; a known-unregistered official
  role stays unsupported.

## Evidence — 2026-12-02

- Frozen definition: `a_new_game_under_the_frozen_ruleset_persists_the_definition`, `an_unrelated_command_does_not_populate_a_historical_state`, `a_script_change_under_the_frozen_ruleset_persists_the_definition`, `a_script_change_under_an_older_ruleset_does_not_populate_the_definition`, `an_import_with_a_malformed_definition_is_rejected`, `frozen_positions_govern_the_night_order` (Rust); `a game with a frozen definition validates`, `import and export preserve the frozen definition bytes`, `a malformed definition rejects instead of falling back`, `only the frozen-definition version persists the definition` (TypeScript, fixture `frozen-definition-game.json`).
- Setup: `the_godfather_minus_without_a_base_outsider_is_named`, `the_setup_modifiers_compose_in_any_script_order`.
- Philosopher: in-play choices make the holder drunk for as long as the source lives and is unimpaired (`an_in_play_character_makes_its_holder_drunk_without_gaining`, `the_holder_becomes_sober_when_the_philosopher_dies`), and the optional choice may be skipped (`the_philosopher_may_decline_and_keep_the_ability`).
- Vigormortis: the Storyteller chooses one of the two Townsfolk neighbours (`the_storyteller_chooses_between_the_two_townsfolk_neighbours`), and a dead Minion that stops being a Minion stops poisoning (`a_dead_minion_that_stops_being_a_minion_stops_poisoning`).
- Pit-Hag: a created first-night ability wakes at the point of creation (`a_created_first_night_role_wakes_at_once`).
- Cerenovus: an impaired step warns (`a_drunk_or_poisoned_cerenovus_makes_nobody_mad`).
- Supporting characters: `the_pinned_pair_survives_a_character_swap` (Evil Twin), `the_fool_survives_the_first_attack_and_blocks_the_jump` (Fang Gu).
- Registry counts: TB 22 (20 verified, 2 requires-storyteller-choice), BMR 25 verified, S&V 25 verified.
- `cargo test --workspace`: 462 domain library tests plus 16 suites, no failures; `cargo clippy --workspace --all-targets -- -D warnings` clean; `cargo fmt --all` applied.
- `npm run verify`: 1687 tests pass; the contract records 16 accepted ruleset versions and 72 roles.
- UI/WASM definition-only proof moved to Phase 8: it depends on the production WASM adapter (owner decision 2026-12-02).
