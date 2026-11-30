# Design

## Inventory

The roster is the 22 non-Traveller Trouble Brewing characters. Travellers are a
later script concern; a Traveller in the bag is rejected here.

| # | Character | Team | First | Other | Canonical rules | Oracle |
| -: | --- | --- | -: | -: | --- | --- |
| 1 | Washerwoman | Townsfolk | 51 | — | TB-WASHERWOMAN-01 | `src/core/roles/washerwoman/role.ts` |
| 2 | Librarian | Townsfolk | 52 | — | TB-LIBRARIAN-01 | `src/core/roles/librarian/role.ts` |
| 3 | Investigator | Townsfolk | 53 | — | TB-INVESTIGATOR-01 | `src/core/roles/investigator/role.ts` |
| 4 | Chef | Townsfolk | 54 | — | TB-CHEF-01, TB-CHEF-02 | `src/core/roles/chef/role.ts` |
| 5 | Empath | Townsfolk | 55 | 75 | TB-EMPATH-01..03 | `src/core/roles/empath/role.ts` |
| 6 | Fortune Teller | Townsfolk | 56 | 76 | TB-FORTUNETELLER-01 | `src/core/roles/fortuneteller/role.ts` |
| 7 | Undertaker | Townsfolk | — | 77 | TB-UNDERTAKER-01 | `src/core/roles/undertaker/role.ts` |
| 8 | Monk | Townsfolk | — | 23 | TB-MONK-01 | `src/core/roles/monk/role.ts` |
| 9 | Ravenkeeper | Townsfolk | — | 74 | TB-RAVENKEEPER-01 | `src/core/roles/ravenkeeper/role.ts` |
| 10 | Virgin | Townsfolk | — | — | TB-VIRGIN-01 | `src/core/engine/day.ts` |
| 11 | Slayer | Townsfolk | — | — | TB-SLAYER-01 | `src/core/roles/slayer/role.ts` |
| 12 | Soldier | Townsfolk | — | — | TB-SOLDIER-01 | `src/core/engine/death.ts` |
| 13 | Mayor | Townsfolk | — | — | TB-MAYOR-01 | `src/core/engine/death.ts`, `day.ts` |
| 14 | Butler | Outsider | 57 | 90 | TB-BUTLER-01 | `src/core/roles/butler/role.ts` |
| 15 | Drunk | Outsider | — | — | TB-DRUNK-01 | `src/core/engine/setup.ts`, `night.ts` |
| 16 | Recluse | Outsider | — | — | TB-RECLUSE-01, TB-RECLUSE-02 | `src/core/roles/recluse/role.ts` |
| 17 | Saint | Outsider | — | — | TB-SAINT-01, TB-SAINT-02 | `src/core/roles/saint/role.ts` |
| 18 | Poisoner | Minion | 32 | 16 | TB-POISONER-01 | `src/core/roles/poisoner/role.ts` |
| 19 | Spy | Minion | 71 | 91 | TB-SPY-01 | `src/core/roles/spy/role.ts` |
| 20 | Scarlet Woman | Minion | — | 32 | TB-SCARLETWOMAN-01, TB-SCARLETWOMAN-02 | `src/core/roles/scarletwoman/role.ts` |
| 21 | Baron | Minion | — | — | TB-BARON-01 | `src/core/engine/setup.ts` |
| 22 | Imp | Demon | — | 39 | TB-IMP-01 | `src/core/roles/imp/role.ts` |

The canonical rule ids and their asserting TypeScript tests are read from
`rules/roles/<id>.json` and `rules/shared.json`; the pinned revision per id is in
`docs/rules-matrix.md`. The shared rules that govern this phase are
SYS-SETUP-01..05, SYS-NIGHT-01..03, SYS-EFFECTS-01..07, SYS-VOTES-01..04,
SYS-WINS-01..02, SYS-LIFECYCLE-01..02 and SYS-STATE-01..06.

## Character-level migration matrix

`Queue` means the character contributes a wake step; `Choice` means the step
carries a Storyteller answer; `Effect` means a timed or permanent effect record;
`Rule` means a win, death or execution decision.

| Character | Setup | Queue | Choice | Effect | Rule | Commands | Rust target |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Washerwoman | prepared pair | first | one-of-two | — | — | autoSecrets, setSetupInfo, startGame, completeStep | `tb/night.rs` |
| Librarian | prepared pair/zero | first | one-of-two/zero | — | — | autoSecrets, setSetupInfo, startGame, completeStep | `tb/night.rs` |
| Investigator | prepared pair | first | one-of-two | — | — | autoSecrets, setSetupInfo, startGame, completeStep | `tb/night.rs` |
| Chef | — | first | number | — | — | startGame, completeStep | `tb/night.rs` |
| Empath | — | each night | number | — | — | completeStep | `tb/night.rs` |
| Fortune Teller | herring | each night | yes/no | — | — | setHerring, autoSecrets, completeStep | `tb/night.rs` |
| Undertaker | — | conditional | character | — | — | completeStep (execution today) | `tb/night.rs` |
| Monk | — | other nights | — | protected | — | completeStep | `tb/night.rs`, `tb/effects.rs` |
| Ravenkeeper | — | death wake | character | — | — | completeStep (died tonight) | `tb/night.rs`, `tb/death.rs` |
| Virgin | — | — | — | spent token | execution | nominate, recordVirginNomination, execute | `tb/day.rs` |
| Slayer | — | — | — | spent token | kill | useSlayer | `tb/day.rs`, `tb/death.rs` |
| Soldier | — | — | — | — | attack prevention | completeStep (Imp) | `tb/death.rs` |
| Mayor | — | — | redirect choice | — | win, redirect | execute, completeStep, endDay | `tb/death.rs`, `tb/day.rs`, `tb/win.rs` |
| Butler | — | each night | master | butler restriction | — | completeStep, recordVotes | `tb/night.rs`, `tb/day.rs` |
| Drunk | shown mask | shown role | false info | — | — | bagUpdate, dealGame, completeStep | `tb/setup.rs`, `tb/night.rs` |
| Recluse | — | — | registration | — | registration | nominate, execute, completeStep | `tb/registration.rs` |
| Saint | — | — | — | — | win on execution | execute | `tb/win.rs` |
| Poisoner | — | each night | — | poison | — | completeStep | `tb/night.rs`, `tb/effects.rs` |
| Spy | — | each night | grimoire | — | registration | completeStep, nominate, execute | `tb/night.rs`, `tb/registration.rs` |
| Scarlet Woman | — | passive slot | — | — | succession | completeStep (Imp death), chooseDemonHeir | `tb/death.rs` |
| Baron | +2 Outsiders | — | — | — | composition | bagUpdate, startGame | `tb/setup.rs` |
| Imp | — | other nights | — | attack | self-kill succession | completeStep, chooseDemonHeir | `tb/night.rs`, `tb/death.rs` |

## Command-level migration matrix

The TypeScript surface has 47 discriminants. The Trouble Brewing subset and its
Rust owner:

| Command | Trouble Brewing use | Rust owner |
| --- | --- | --- |
| `startGame` | bag, deal, seats, secrets, first night | `tb/commands.rs`, `tb/setup.rs` |
| `claimSeat` | seat names | `tb/commands.rs`, `tb/setup.rs` |
| `autoSecrets` | herring and prepared pairs | `tb/commands.rs`, `tb/setup.rs` |
| `bagUpdate` | bag edits and roster reset | `tb/commands.rs`, `tb/setup.rs` |
| `dealGame` | explicit or random distribution | `tb/commands.rs`, `tb/setup.rs` |
| `setOrder` | seat order | `tb/commands.rs`, `tb/setup.rs` |
| `setHerring` | Fortune Teller red herring | `tb/commands.rs`, `tb/setup.rs` |
| `setSetupInfo`, `setSetupInfoZero` | prepared first-night answers | `tb/commands.rs`, `tb/setup.rs` |
| `normalizeSecrets` | repair a dealt bag | `tb/commands.rs`, `tb/setup.rs` |
| `startNight` | queue construction | `tb/commands.rs`, `tb/night.rs` |
| `completeStep`, `completeNightStep` | wake resolution | `tb/commands.rs`, `tb/night.rs` |
| `skipStep` | optional or dead wake | `tb/commands.rs`, `tb/night.rs` |
| `endNight` | close the night | `tb/commands.rs`, `tb/night.rs` |
| `chooseDemonHeir` | Imp self-kill with several Minions | `tb/commands.rs`, `tb/death.rs` |
| `openNominations` | start the day vote | `tb/commands.rs`, `tb/day.rs` |
| `nominate` | nomination and Virgin check | `tb/commands.rs`, `tb/day.rs` |
| `recordVirginNomination` | Virgin trigger record | `tb/commands.rs`, `tb/day.rs` |
| `recordVotes` | complete voter ledger | `tb/commands.rs`, `tb/day.rs` |
| `setVoteCount`, `setDeadVoteUsed` | external totals and dead tokens | `tb/commands.rs`, `tb/day.rs` |
| `cancelNomination`, `resetVotes` | undo one nomination | `tb/commands.rs`, `tb/day.rs` |
| `execute`, `executeByDecision` | execution and survival | `tb/commands.rs`, `tb/day.rs` |
| `endDay` | day close and win check | `tb/commands.rs`, `tb/day.rs`, `tb/win.rs` |
| `useSlayer` | day shot | `tb/commands.rs`, `tb/day.rs` |
| `setNotes` | shared notes | existing `command.rs` |
| `newGame`, `importGame` | game lifecycle | `tb/commands.rs` |

Commands that exist only for Bad Moon Rising or Sects & Violets
(`gossipStatement`, `jugglerGuess`, `artistQuestion`, `savantVisit`,
`recordAbnormal`, `moonchildChoice`, `recordKlutzChoice`, `tinkerDeath`,
`recordBmrOutcome`, `recordSvOutcome`, `resurrectPlayer`, `madnessPenalty`,
`recoverClaim`, `setReviewOpen`, `setWinner`, `manualCorrection`) stay
explicitly rejected until their characters migrate.

## Oracle mapping

- Authoritative compatibility oracle: tag `v0.14.0`, `de6a17a`.
- Live parity oracle: the TypeScript engine on `dev`.
- Independent semantic source: pinned Wiki revisions in `docs/rules-matrix.md`.
- Rules registry: `rules/shared.json`, `rules/roles/<id>.json`.
- Event and journal shapes: `src/core/engine/commands.ts`,
  `src/core/engine/command-journal.ts`.
- Setup and composition: `src/core/engine/setup.ts`,
  `src/core/engine/setup-commands.ts`, `src/core/model/rules.ts`.
- Night queue and answers: `src/core/engine/night.ts`,
  `src/core/engine/information.ts`, `src/core/engine/host-choice.ts`.
- Day and execution: `src/core/engine/day.ts`.
- Death, attacks and succession: `src/core/engine/death.ts`,
  `src/core/engine/ability.ts`.
- Registration, impairment and protection: `src/core/model/effect-graph.ts`,
  `src/core/engine/effects.ts`.

## Representation and boundaries

Rust keeps the lossless `pg.game.v4` object and reads and writes the fields it
owns. Unknown fields, key order and UTF-16 units survive. Role, player, source
and target identities are `Wtf16`; no identity is decoded as UTF-8 unless the
protocol requires text. The documented printable-ASCII collation boundary stays
unchanged: effect and cascade identities outside it fail closed with
`UNSUPPORTED_EFFECT_IDENTITY`.

An unsupported character, effect kind or command must be rejected before
mutation. A new gameplay handler must never turn an unsupported effect graph
into a successful native predicate result: the shared lifecycle and predicate
paths keep failing closed.

The Storyteller owns every choice the printed rules leave open: false
information, Spy and Recluse registration, the Mayor's redirect, the Imp's heir,
the Virgin trigger and survival decisions. Rust offers the legal options and
records the answer; it never picks one.

## Rule-to-assertion coverage

| Rule family | Executable assertions | Remaining gap |
| --- | --- | --- |
| SYS-SETUP-01..05, TB-BARON-01, TB-DRUNK-01 | Rust setup tests; seeded deals at 5–15 players; Baron and Drunk differential scenarios | None in the covered counts |
| SYS-NIGHT-01..03 | First/other-night queue tests; differential first night and all scenario nights | None |
| TB-WASHERWOMAN-01, TB-LIBRARIAN-01, TB-INVESTIGATOR-01 | Prepared-pair tests; first-night differential answers | Pinned Wiki wording is asserted through the test names, not parsed |
| TB-CHEF-01..02, TB-EMPATH-01..03 | Number answers, registration ambiguity and impaired answers in Rust tests and differential scenarios | None |
| TB-FORTUNETELLER-01 | Fortune Teller differential scenario and role test | None |
| TB-UNDERTAKER-01, TB-RAVENKEEPER-01 | Undertaker/Ravenkeeper wake tests and differential scenarios | None |
| TB-SPY-01, TB-RECLUSE-01..02 | Registration tests, Spy/Virgin differential scenario, alignment predicate test | None |
| TB-VIRGIN-01, TB-SLAYER-01, TB-SOLDIER-01, TB-MAYOR-01, TB-SAINT-01..02 | Rust day/death tests; complete-game and partial differential scenarios | None |
| TB-SCARLETWOMAN-01..02, TB-IMP-01 | Inheritance, self-kill and attack-source tests; succession differential scenarios | None |
| SYS-VOTES-01..04, SYS-WINS-01..02 | Vote ledger, dead-token, execution and terminal-assertion tests | Store undo/redo runtime is not exercised |
| SYS-STATE-01..06, pg.game.v4 | Wire and replay tests; unchanged state comparisons | Historical journals are replayed, not migrated |

Explicit gaps: the compilation of WASM parity runs in CI, not on the development host; the real TypeScript store undo/redo runtime is exercised by its own store tests, not by this differential harness; Travellers, mixed scripts and other editions stay out of scope.

## Acceptance criteria

- AC-1: all 22 Trouble Brewing characters are registered and no other edition
  character is accepted by a Trouble Brewing handler.
- AC-2: every canonical rule id in the inventory maps to a Rust test or an
  explicit documented gap; `rules:check` and `rules:matrix` stay green.
- AC-3: TypeScript, Rust and compiled WASM agree on command results, events,
  journal entries, applied ledger, state bytes and rejection codes for the
  migrated commands.
- AC-4: seeded complete games run with only legal Storyteller choices and reach
  every Trouble Brewing win condition.
- AC-5: cross-character cases cover Poisoner/Monk/Soldier/Mayor/Imp,
  Spy/Recluse registration, Drunk shown roles, Scarlet Woman inheritance,
  Virgin/Slayer/Ravenkeeper/Undertaker and Butler voting.
- AC-6: a historical journal replays to the same state, and undo/redo keeps the
  ledger and journal order.
- AC-7: unsupported characters, effects and commands are rejected before
  mutation with the legacy error code.
- AC-8: targeted Rust mutation probes kill each migrated mechanic.
- AC-9: every detected divergence has a minimized fixture.
- AC-10: all 15 historical ruleset versions remain selectable and their
  predicates unchanged.
- AC-11: `pg.game.v4` bytes, key order, ASCII collation and WTF-16 identities
  remain compatible.
- AC-12: no production WASM loading, TypeScript gameplay change, save migration
  or cutover.
