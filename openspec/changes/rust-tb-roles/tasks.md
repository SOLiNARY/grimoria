# Tasks

## 1. Inventory and contracts

- [x] 1.1 Inventory all 22 Trouble Brewing characters, abilities and canonical rule ids.
- [x] 1.2 Build the character-level migration matrix with commands and Rust targets.
- [x] 1.3 Build the command-level migration matrix for the 47-discriminant surface.
- [x] 1.4 Map every mechanic to the `v0.14.0` oracle, the live TypeScript oracle and the pinned Wiki.
- [x] 1.5 Define the R3 acceptance criteria in `design.md`.

## 2. Roster and setup

- [x] 2.1 Add the 22-role catalog, team data, setup effects and official night positions.
- [x] 2.2 Add composition validation for 5–15 players, including the Baron shift.
- [x] 2.3 Add bag, duplicate, script, Drunk mask and bluff validation.
- [x] 2.4 Add Storyteller secrets, random and explicit distribution, seat claims and first-night start.
- [x] 2.5 Add `startGame`, `claimSeat` and `autoSecrets` specs over the shared kernel.
- [x] 2.6 Add `dealGame`, `setOrder`, `setHerring`, `setSetupInfo`, `setSetupInfoZero` and `normalizeSecrets` specs.
- [x] 2.7 Add `bagUpdate`, `newGame` and `importGame` specs.

## 3. Night

- [x] 3.1 Build the first-night and other-night queues from the official nightsheet.
- [x] 3.2 Filter conditional system steps and absent or dead actors.
- [x] 3.3 Add `startNight`, `completeStep`, `skipStep` and `endNight` specs.
- [x] 3.4 Add information answers for the Washerwoman, Librarian, Investigator, Chef, Empath, Fortune Teller, Undertaker, Ravenkeeper and Spy.
- [x] 3.5 Add Poisoner, Monk and Butler effects over the shared effect engine.
- [x] 3.6 Add Imp attacks, Soldier prevention and the Mayor redirect choice.
- [x] 3.7 Add the Ravenkeeper death wake and the Undertaker execution-today wake.

## 4. Registration and impairment

- [x] 4.1 Add Spy and Recluse registration options without an automatic answer.
- [x] 4.2 Add Drunk mask behaviour and false information.
- [x] 4.3 Reuse the shared impairment and protection predicates; keep unsupported graphs fail-closed.

## 5. Day and win

- [x] 5.1 Add nominations, vote ledgers, dead votes and the execution threshold.
- [x] 5.2 Add the Virgin trigger, Slayer shot and execution survival.
- [x] 5.3 Add Saint, Mayor and the Trouble Brewing win order.
- [x] 5.4 Add Imp self-kill, Scarlet Woman inheritance and `chooseDemonHeir`.
- [x] 5.5 Add external vote totals, dead-vote tokens, cancellation and vote reset.
- [x] 5.6 Add `recordVirginNomination` and `completeNightStep`.

## 6. Verification

- [x] 6.1 Native tests for the roster, composition, distribution and night queue.
- [x] 6.2 TypeScript/Rust/WASM command differential parity: validate, preview, apply, idempotent retry, changed-payload conflict, replay and undo/redo at every boundary (result, events, changes, ledger, journal and full state).
- [x] 6.3 Six complete seeded games assert `phase=over`, the winning team and reason; 25 partial interaction scenarios and 11 seeded setup sizes stay separate from the complete-game count.
- [x] 6.4 Cross-character interaction tests for Monk/Imp, Scarlet Woman, Spy/Virgin and Fortune Teller registration.
- [x] 6.5 Journal-splice compatibility: replay succeeds, rebuilds the live state and events, and removing/reinserting the last undoable entry reproduces the same state. The real store undo/redo runtime is not executed here; that remains a documented gap.
- [x] 6.6 Targeted Rust mutation probes; the gate kills 25/25 mutants, covering the Trouble Brewing attack, inheritance, registration, vote, event and identity mechanics.
- [x] 6.7 Every detected divergence is pinned by a named differential scenario; no divergence remains in the covered surface.
- [x] 6.8 `npm run verify`, strict OpenSpec, native and wasm32 gates.

## Evidence

- RED: the five-player distribution test failed with `Состав мешка не совпадает:
  нужно 3/0/1/1, выбрано 2/1/1/1`; the first-night queue test failed because
  `startGame` stopped at the seat phase.
- GREEN: `cargo test -p grimoria-domain` reaches 82 passed, including the
  corrected 3/0/1/1 bag, the official queue order, night effects, day voting
  and execution, the setup ledger commands, journal replay and cross-character
  interactions.
- `cargo test --workspace`: 117 passed; `node scripts/rust-kernel-mutation.ts`
  kills 25/25 mutants; `cargo fmt --all --check` clean;
  `cargo clippy --workspace --all-targets -- -D warnings` clean.
- `node scripts/tb-differential.ts --cli target/debug/grimoria-cli[.exe]`:
  7799 comparisons over 835 command envelopes and 13 mechanics, no divergence.
  Six complete games assert phase, team and reason; 25 partial interaction
  scenarios and 15 historical rulesets replay and undo. The scenarios cover
  setup and the first night, a two-day win, Saint, Virgin, Slayer, the Mayor
  no-execution win and redirect, Monk protection, Ravenkeeper and Undertaker
  wakes, Scarlet Woman and Imp self-kill succession, Spy/Recluse registration,
  the Drunk mask, Fortune Teller answers, Soldier survival, dead-vote spending,
  Butler restrictions, Baron composition, impaired answers and journal replay at
  each boundary. CI also runs the injected-divergence and negative-control modes
  against the compiled WASM.
