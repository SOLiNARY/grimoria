# Changelog

All notable changes to Grimoria are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Compare released changelog sections with their local Git tags in the PR checks (#725).

### Fixed

- Apply Minstrel drunkenness when a healthy Philosopher holds the ability and a Minion dies by execution in a mixed game (#574).
- Let the Storyteller redirect a Sects & Violets Demon's lethal attack on the Mayor in a mixed script, including to a protected or already dead player (#574).
- Let the Storyteller record guesses separately for the Juggler and a Philosopher with the Juggler ability, including zero guesses for either player. A Philosopher who borrows Juggler later receives their result on the night after their own first guessing day (#211).
- Let the Storyteller record separate private visits for the Savant and a Philosopher with the Savant ability, in either order (#211).
- Prove each `verified` rule in the acceptance check by the TAP entry for its cited test name instead of the cited file's exit status, so an uncited red regression case in `scripts/verification/findings.test.ts` no longer blocks the `SYS-EFFECTS-03` citation; a cited test that fails or did not run still fails (#719).

## [0.19.0] - 2026-12-09

### Changed

- Correct the release-state atomic coverage figures to the committed traceability data, and replace the placeholder `SYS-EFFECTS-04` owner-decision revision with the documented `app contract` marker for an application-owned rule (#704).
- Resolve the verify gate test files from per-file `// verify-gate` markers instead of enumerating them in `package.json` and the CI workflow, so a new test no longer edits a shared line; a `scripts` test file with neither marker fails the gate, and `npm run verify` and CI run the same resolved set (#713).
- Run the findings gate from `npm run verify`, so a red finding fails the local PR gate instead of surfacing only in CI; the base ref defaults to the `origin/dev` merge base, then `origin/main`, and an unresolvable base fails the step (#709).
- Compare each shared rule's pinned revision in `docs/rules-shared.md` with `rules/shared.json` in the acceptance check, and repin the six rules that drifted, plus a real requirement and pin for `SYS-EFFECTS-03` (#704).

### Added

- Offer the acting Demon a private Barber invitation from the table: while the dead Barber's swap is pending, one host action shows the pinned placard and Barber token, lets the Demon decline as a first-class answer or point at two players itself included, never offers a second Demon, and leaves the change cards after a real swap as they are (#662).
- Add a private Trouble Brewing Town Square notebook with dated claims, cross-player clues, daytime abilities and nightly poison comparisons that explain the strongest candidates and show ties (#702).

### Fixed

- Run the two gate test files that no command, workflow or gate executed, and fail the toolchain check when a `scripts/*.test.ts` file has no runner (#692).
- Make the verification gate check that a UI contract's cited `source` files exist, and re-point the public-privacy contract at the projection that implements it, so a contract can no longer cite a deleted screen and still pass (#697).
- Refuse a nominator who registers dead on the Virgin's first nomination after the day's execution, so a secretly alive Zombuul can no longer trigger or spend the ability through a stale page or a forged command; an older journal keeps the nomination it recorded (#706).
- State the mixed-script behavior honestly: a certified pool of supported characters composes one official night order and runs automatically, the manual-only warning now names the uncertified fallback instead of claiming mixed editions have no engine, and a mixed pool applies the shared Demon-dead and two-alive win checks (#574).

### Removed

- Drop the unused `src/ui/components` barrel and the four components nothing imported (#687, #688).

## [0.18.0] - 2026-12-07

### Changed

- Rebuild the welcome page against the approved poster reference: a full-bleed hero with the script emblem behind the display headline, the primary action in the hero column, a status board (living, dead, threshold and night progress, or the bag team counts and setup progress), the three script plates, the first-night order, a short how-it-works block and a footer closed by the wordmark. Tokens, the steel-blue primary and the `ru`, `en` and `az` key sets stay unchanged (#681).
- Raise the home readout labels to the 11px legibility floor (#681).

### Fixed

- Regenerate the role ownership ledger after the late Klutz choice added a seventh `sv.ts` reference, so `npm run verify` passes on `dev` again (#672).
- Raise `/changelog` text to the legibility floor and cap the entry measure: section headings, issue links and the current-version badge at 11px, the source note at 12px, entries held to 64 characters and balanced so no word hangs alone, and the label above the title removed so the heading opens the page (#673).
- Show every madness token a seat carries in the Spy grimoire, so a Cerenovus retarget no longer hides tonight's claim behind an older one (#675).
- Keep the Demon bluff assertion honest: the overlay prints localized names, and the check now asserts those names (#675).

## [0.17.0] - 2026-12-07

### Changed

- Rebuild `/changelog` as a dated release page: the release index wraps instead of clipping, the date sits in a sticky column, and each entry's issue number is a link to its issue.
- Show the Spy the full grimoire: the poison and protection with their source role, a Drunk’s shown role, madness, a pending or registered death, the red herring and the prepared one-of-two pairs (#675).

### Fixed

- Let the Storyteller note a previously declared Klutz choice on a later day without changing the game outcome (#663).
- Let the Storyteller apply the Recluse or Spy’s registered alignment to the Seamstress’s comparison in a supported mixed script (#663).
- If the Pit-Hag turns the last Demon into the Evil Twin, wait for the Storyteller’s choice of partner before awarding a good win (#663).

## [0.16.2] - 2026-12-07

### Fixed

- Let a Godfather brought back by the Shabaloth see a private card with the in-play Outsiders, including dead Outsiders. Keep the revenge wake and older journals unchanged (#597).
- Ask the Storyteller to correct the Librarian’s prepared zero if the only Outsider loses their alternate registration, and hide unavailable night registration choices (#217).

## [0.16.1] - 2026-12-06

### Fixed

- Show the Drunk’s believed character on the storyteller table, with the actual role marked by a separate host-only badge (#659).

## [0.16.0] - 2026-12-06

### Changed

- Move every host action (the madness review, the abnormal ability mark, the Tinker's daytime death and the manual winner) into the day-help sheet; the table menu links to the sheet and the dock counts its entries (#589).

### Added

- Queue a private character-change card when a rule changes a player's character or alignment — a Snake Charmer swap, a Barber swap, a Pit-Hag creation, a Fang Gu jump or a Demon change — so the player sees their new role and, for a change of Demon or alignment, the side they now serve (#594, #595).
- Read every character's tips on the role sheet: a tips control on each row opens the main advice first, then the rest, the wiki's nested bullets and the bluff section, translated into Russian (#654).
- Open a role's rule from the table without losing the current selection (#640).
- Open the demon's three bluff tokens as a private card from the table menu, in either phase and after the first night (#591).
- Show the Exorcist's block to the blocked Demon, the Cerenovus madness to its target, the in-play Outsider tokens to the Godfather, the Twin pair to each twin and the Lunatic's pick to the real Demon, each as the existing private reveal card opened from the step that caused it (#596, #597, #598, #599).
- Freeze a reveal's parts when its source resolves, so a later correction cannot rewrite a card the Storyteller already opened; a card survives journal replay, undo, redo, export and a reloaded save (#596).
- Keep every rule-driven reveal in a certified mixed script, and place it against the official night order instead of dropping the system step (#596).

### Fixed

- Offer the Moonchild’s public choice after a death announcement (including after an execution), and close it when the next night starts; older recorded choices still replay (#629).
- Show the Goon a private alignment-only card after the chooser finishes, only when the Goon changes sides (#629).
- A Mathematician counts another holder's marked failure, including a drunk original when read by a healthy Philosopher; each recipient excludes their own mark (#630).
- Resolve a working Sweetheart's daytime death before the night starts, so a Demon the Storyteller chooses is already drunk on its turn (#630).
- Queue both private introductions after a new Evil Twin pairing at night when its normal wake has already passed; keep the pair out of public views (#599).
- Refuse a draft `tb-bmr-snv-2026-12-06.11` journal that no longer replays, with a message that the number briefly meant two different rulesets, that the file is unchanged and that new games use `tb-bmr-snv-2026-12-06.18`; a `.11` journal that still replays keeps opening, and `.12-06` from #626 keeps its token reveals (#629).
- Keep the Russian reference translations when the generator syncs a changed source pin, so a re-pin updates the revision without replacing translated rule prose with English (#627).
- End a Witch's curse and a Cerenovus's madness when their source no longer holds the character, while a drunk source still only suspends it and a Vigormortis-retained Minion keeps it; older journals read the old predicate so they replay as written (#630).
- Remove the ABNORMAL reminders only after a working Mathematician's wake: a drunk or poisoned holder's completed, skipped or pruned step no longer wipes the ledger the healthy Philosopher copy still reads, and an older journal keeps the unconditional clear (#630).
- Read the Zombuul's registered death in the Snake Charmer's target, the Oracle's count and the Klutz's public choice, so the secretly-alive Zombuul cannot be chosen as an alive player and does count as a dead evil one; an older journal keeps the physical-life reading (#630).
- Hold the Sects & Violets command to the pinned rule: a working Demon cannot close its night with an empty outcome for a living, unprotected target, a Savant visits the Storyteller once per day, a Juggler guesses only on the holder's first day, and the Cerenovus needs a player and a good character (#630).
- Make the healthy Sweetheart's death choice mandatory, and record the Klutz's public choice only after the death is announced; older journals keep the skip and the night choice (#630).
- Refuse the Klutz's public choice from the night step as well, so the host cannot set the winner before the death is announced: the step stays skippable and an older journal keeps its night completion (#630).
- Hold the Barber and the Pit-Hag to their pinned rules: a Barber pair that holds a dead Demon is refused with no character moved, and a Demon the Pit-Hag creates takes its own optional wake, so the host may skip it or decide that no one dies; older journals keep the old pair acceptance and the old suppression (#630).
- The Tea Lady protects only when both of her registered-alive neighbours exist and are good, so a lone good neighbour or a registered-dead Zombuul no longer grants protection (#629).
- Count an optional night role that woke and declined its ability as having woken, so the Chambermaid learns 1 after an Assassin shakes their head no (#629).
- Resolve a Shabaloth's or Po's deaths in the order the host chose the players, so a Tea Lady chosen before her neighbour no longer protects the neighbour after her own death (#629).
- Let the Moonchild choose only a player who registers as alive, so a Zombuul after its first death cannot be picked (#629).
- Require the Gambler's guessed character, so a target without a guess is rejected and changes nothing (#629).
- Describe the Innkeeper's real outcome when they make themself drunk: the step note no longer claims a protection that does not exist (#629).
- Wake a player resurrected by the Professor or regurgitated by the Shabaloth as soon as the reviving step ends when their ability is "you start knowing", and let a returned Godfather learn the Outsiders in play again (#629).
- Give a Godfather regurgitated on a night when an Outsider died that day both the Outsider list and the revenge kill, on distinct step keys (#629).
- A Bad Moon Rising night step whose ability kills (Shabaloth, Po, Zombuul, Gossip, Godfather) is refused while a chosen, living, unprotected target has no recorded death, so a lawful night death can no longer be lost (#629).
- The console prefills a killing step's lawful deaths, so choosing a target and pressing Open step completes the step while a protected target's empty outcome stays clearable (#629).
- Let the Professor choose a registered-dead Zombuul: the dead-only check now reads registration like every other ability, so the choice is legal, the once-per-game is spent and nobody is raised or revealed (#629).
- Correct the Barber hint in RU, EN and AZ: the Demon may choose two players, itself included, and may not choose another Demon; warn the Storyteller on the Artist panel that a living, unimpaired Vortox makes the honest answer illegal (#630).
- Keep a registered-dead player out of the day nomination picker, with a browser case that proves the Zombuul seat never charges and a living seat does (#573).
- Undo and redo the journal that arrived with a save when replaying it rebuilds the loaded state, explain a disabled history button, and show a rejected undo or redo in the console banner (#593).

## [0.15.0] - 2026-12-04

### Changed

- Show the waking role's ability in the dock hint, keep a role-specific check prompt when the role defines one, and cover the hint at the phone layout (#583).
- Highlight the Minion seats at the table during the night-one Minion introduction step (#582).
- Declare the four outsider-count setup modifiers on their character records and derive composition from the declarations instead of named ids (#570).
- Guard every character-keyed lookup map against prototype names, and carry the implemented / known-unsupported / unknown status through script import and command validation (#570).
- Drop edition-presence gates where the owning role or capability already decides the night, death and win rules (#570).
- Distinguish an implemented character from a known official character this build does not implement and from an unknown id, from the pinned official roster (#570).
- Select the night path from the script's characters instead of its edition label, so a definition alone drives setup, night order and available actions (#570).
- Give every character record its support level, and derive the level lists and `ROLE_SUPPORT` from the records (#570).
- Drop the duplicated edition from the role modules; the night sequence and the engine's BMR bookkeeping read the registry edition (#570).
- Derive the six edition night sequences from the official night order and the registry edition, so a new character needs no night-list edit (#570).
- Derive the supported role ids, edition pools and team lookup from one character registry, so a character's identity, team and edition live in one record (#570).
- Retire OpenSpec: GitHub issues and pull requests are the evidence trail, and the risk and evidence check runs in CI (#551).
- Restore the TypeScript engine as the only production rules engine and discontinue the Rust/WASM migration (#535). The released 0.14.0 engine is the recovery baseline; the migration stays in git history on `archive/rust-wasm-migration`.

### Fixed

- Keep the journal base in sync with an imported Evil Twin repair, so released v0.14.0 saves import and replay without losing history (#578).
- Reject an imported journal that does not reproduce its state, and try every pre-v4 storage key in priority order so a corrupt v3 save falls through to a valid v2 save and both originals stay recoverable (#572).
- Keep prototype-named command ids, such as `__proto__`, as own ledger data instead of writing through the object prototype (#535).

### Removed

- Remove the Rust crates, WASM asset loader, session handle, dual-engine selection, Rust build commands and Rust CI jobs (#535).

## [0.14.0] - 2026-11-28

### Changed

- Make the JSON registry the only rule metadata: remove 72 per-role `rule.md` dossiers and the legacy exporter, and check matrix labels against the registry (#519).
- Remove `TEAM.md` and `docs/workflow.md`; the unique delivery rules return to `AGENTS.md`, and durable architecture decisions move to `docs/adr/0005-runtime-boundaries.md` (#519).
- Add a read-only documentation inventory for comparing committed revisions, align OpenSpec worktree guidance with the branch policy, and remove stale live-status counts from the verification guide (#519).
- Prioritise the saved session on the home screen, link whole scenario rows to their character sheets, show setup stages on host screens and filter the Storyteller reference by scenario, translated name or character ID. The seating surface follows the oval and night progress shows the exact completed count (#517).

### Fixed

- Restore the archive gate after a squash integration: record the reviewed origin of the 39 archives merged in #526 and check the immutable anchor without assuming the target tree already equals it (#519).

## [0.13.0] - 2026-11-27

### Changed

- Show the rolled roles on the Setup screen's Random tab, grouped by type, and let the host swap any one of them for another legal role of the same type or reroll it; bluffs and masks the swap puts in play are redrawn (#17).
- Make picked roles in the setup role grid wear their team colour, and show team names in the chosen language (#17).

## [0.12.7] - 2026-11-27

### Fixed

- Exercise an actual unsaved seat swap in the browser regression. Wait for the seat and secrets screens to render before full-game scenarios check player privacy, translations and reminders.
- Exercise the phone layout and responsive language menu after they render, and verify the storefront’s initial and deferred downloads on a cold visit.

## [0.12.6] - 2026-11-27

### Fixed

- Keep the running game available when another window writes a damaged save. Clean windows can adopt a repair, and repeated recovery preserves distinct originals without filling storage with duplicate backups.
- Fall back to the network when offline caches cannot be read, and keep installations on the same origin from deleting each other's offline data during updates.
- Respect the host's choice to defer an update when overlapping checks report the same worker.
- Keep the current language when a replacement catalog fails to load and offer a retry. Translate seat controls and announcements in all three languages and preserve player names literally in localized messages.

## [0.12.5] - 2026-11-27

### Fixed

- Cover private table handoffs when their original context changes and prevent pending corrections from modifying a replacement game.
- Allow a valid backup to restore a damaged setup library while preserving its original bytes. Discard file imports the host has closed or superseded.
- Keep character searches when returning to the reference index and show a retry when reference data is unavailable. Restore reading pages at their original location when returning through browser history.
- Route unrecognized sheet and reference paths through the standard fallback.

## [0.12.4] - 2026-11-27

### Fixed

- Preserve the only copy of a damaged save when recovery storage is full, and refresh Undo and Redo controls as soon as an operation commits.
- Keep an old bag Undo from clearing a newer deal and allow retrying a failed Undo. Editing one role in a dealt bag now preserves the remaining selection in a single save.
- Ignore script imports that finish after the host changes selection or closes the picker.
- Save pending host notes when the browser hides or leaves the page. If copying a backup is blocked, select its JSON for manual copying.
- Restore direct Pages links when session storage is blocked, and show an already downloaded update while the opening network check is still running.

## [0.12.3] - 2026-11-27

### Fixed

- Close a private role card when its seat assignment changes, and protect seating and library changes made in another window.
- Install matching offline HTML and JavaScript after deployment. Open the app on the supported Safari baseline and honor the last language selected, including after a slow catalog download.
- Recover pending notes in game backups, keep read-only screens available when browser storage is blocked, and synchronize the first save across open windows.
- Reapply the contents of imported custom scripts, make library import keyboard-accessible, and restore release links on the changelog.

### Changed

- Omit unused role art from the offline download and avoid repeating command execution when saving an edit.

## [0.12.2] - 2026-11-27

### Fixed

- Recover from a broken legacy save or a failed migration write without blocking subsequent saves.
- Keep active games open during updates until the host confirms and saving succeeds. A failed save can be retried in the same window (#156).
- Open the selected edition from each welcome-page card and let reference pages retry after a temporary loading failure.

### Changed

- Load role catalogs and screens on demand and reduce the offline download by omitting unused role images and fonts.
- Update the countdown display independently so idle tables and open night-step previews avoid timer-driven renders.

## [0.12.1] - 2026-11-27

### Fixed

- Keep saved bags and pools when the library reaches 200 entries of either kind. The setup screen explains the limit and lets the host edit or remove an existing entry (#17).
- Give scheduled and manual verification runs a comparison commit and exclude ignored worktrees from the first-party source check (#332).

## [0.12.0] - 2026-11-26

### Changed

- Redesign the welcome page as a 1-bit dithered pixel composition: a centred pixel headline on a dot-dither field, the first-night order as a framed window, and square print-plate script cards (#503).

### Fixed

- Let the setup bluff picker accept a character when three Demon bluffs are already chosen: the pick replaces the oldest bluff instead of being disabled, and the eligible pool stays the same (#487).

## [0.11.0] - 2026-11-25

### Added

- Show the complete game chronicle in the game-over review, grouped by night, day and result, with night/day/death filters (#489, #493).
- Record the actor and the chosen players on every completed night step, including attacks and suppressed abilities; the Courtier records its chosen character and the players it made drunk (#491).

### Changed

- Keep redo across record-only commands (notes, opening the review, secret normalisation), so the host can step backward and forward through the whole game (#489).

## [0.10.0] - 2026-11-23

### Added

- Compose certified mixed-edition scripts from the existing TB, BMR and S&V role declarations: one official night order, per-pool compatibility verdicts, and an explicit manual-only fallback for uncertified pools (#475, #476).
- Verify all seven official jinx pairs as behavior with pinned sources and asserting tests, including the Mathematician, Sage, Mastermind and Fang Gu interactions (#475, #477).
- Add `TEAM.md` with the five delivery roles and `DECISIONS.md` with the append-only process decision log (#478).

### Changed

- Document the remaining 13 capability adapters and independently verify the Al vs Al roster and sources; the Al vs Al implementation scope is issue #481 (#211, #481).

### Fixed

- Close the verified-jinx residual contracts: the Lunatic/Demon completion order, the Drunk shown a player-pair role, a Demon dying during its own step, and the Sage Recluse registration replay. A pre-change journal keeps its death record and gains no Sage step (#475).
- Apply the shared protection and win rules in mixed scripts: the Monk, Soldier and BMR protections, the Innkeeper and Devil's Advocate, the Vortox and Mastermind wins, and the Fang Gu jump check (#220).

## [0.9.0] - 2026-11-21

### Added

- Replace the welcome page with the steel catalogue: the three official scripts and their team mix, the full first-night order, the live game continuation, and a staggered composition bar.
- Add `/changelog` with the full version history and a version index, and show the running version in the app bar plus the home, help and reference footers.
- Show a downloading state in the update notification while a new service worker installs, and hide the update actions until it is ready.

### Changed

- Recolour the app to steel surfaces with one blue action, cream role stock, a neutral focus ring and a calmer app bar; refresh the favicon, manifest and browser theme colour.

## [0.8.0] - 2026-11-21

### Added

- Expose Redo beside Undo in the Storyteller table; restoring a decision within the active session preserves the existing journal/replay contract (#469).
- Add a production-browser regression that prevents the BMR and S&V BETA badges from returning (#470).

### Changed

- Certify Bad Moon Rising and Sects & Violets independently (25 characters each) and remove their BETA labels; retain explicitly documented Storyteller choices and unsupported manual boundaries (#469, #470).
- Place scenario selection and the composition summary immediately after player count in the mobile bag while preserving desktop layout (#467, #468).

### Fixed

- Correct the Evil Twin two-alive evil victory with both twins alive and no living Demon; suppress Barber swaps when no living Demon exists; and reuse No Dashii poison records instead of duplicating effect IDs (#469).
- Give the Mastermind's no-execution extra day its own truthful RU/EN/AZ win reason; provide deterministic good-character bluffs for the Lunatic at 5–6 players (#469).
- Strengthen behavioral assertions for Po's three kills, Shabaloth's two kills and a Philosopher-borrowed Barber swap (#469).

## [0.7.0] - 2026-11-21

### Fixed

- Make an executed evil-aligned Saint win for good, as Saint r3119 requires, while a good Saint still loses for good (#200)
- Let the Pit-Hag create the Philosopher's chosen absent character, make the new holder drunk, and reconcile the drunk after a Fang Gu jump or a manual role correction (#200)
- Reveal the Goon's new alignment on the player handoff: `shownAlignment` is populated only for the Goon, the role card shows good or evil after the turn, and the Lunatic and every other masked role stay hidden (#200)
- Close the Trouble Brewing, Bad Moon Rising and Sects & Violets mechanical gaps with named regression tests, including the evil-Saint, Philosopher, Goon, Courtier, Gambler, Mastermind, No Dashii, Sweetheart and Witch branches (#200)

### Added

- Add an engine-derived Storyteller reference at `/reference` and `/reference/:roleId`: all 72 supported characters, the engine's rule decisions, the host's decisions, verified scenarios, official interactions and a complete Russian translation (#396)
- Type the Dreamer pair and the Evil Twin introduction as information capabilities; the stored records preserve the legacy journal, replay, undo/redo and privacy gates (#211)
- Add an independent source-derived cross-role oracle with 13 scenarios covering Mayor, Spy/Recluse registration, Pukka order, Zombuul, Mastermind, Pit-Hag, Barber, Snake Charmer and Vortox (#220)
- Record every uncovered official rule in TB/BMR/S&V/shared exception registers, generate the per-script readiness matrix and map the covered rules to their asserting tests (#221, #332)

### Changed

- Accept `release-x.y.z` branches in the Git conventions check, so the release branch no longer needs a `chore/` name (#464)

## [0.6.0] - 2026-11-20

### Fixed

- Make the console step action honest and block it while the step has unresolved blockers, and require confirmation before an execution (#311)
- Clear stale step and day drafts when the target, step or day changes, so a previous answer or execution target cannot leak into the next one (#322)
- Let a character created mid-game start knowing at that point: a Pit-Hag-created Clockmaker or a Barber swap onto a start-knowing character wakes immediately, a dead created character does not, and a living Vortox falsifies the answer (#314)
- Refuse the same seat twice in every multi-target night step: Innkeeper, Shabaloth, Po, Barber, Fortune Teller and Chambermaid (#316)
- Use a borrowed day ability for the Philosopher: the Slayer shoots, the Tinker dies and the Virgin triggers, while a Drunk's shown ability stays inert (#320)
- Give the Klutz death choice a day control, reachable after the execution ended the day (#319)
- Derive the Pacifist survival control from the engine rule and clear it when the target or the day changes (#317)
- Offer shown-role and effect corrections, with the reason in the journal (#325)
- Show a seat that is drunk and poisoned as both, and delete the duplicate public projections and the unreachable hidden card mode (#331)
- Make the `/secrets` tick and role options agree with the engine's secrets errors (#324)
- Commit the host notes after a pause, on blur and on unmount, instead of once per character (#330)
- Match the dead-execution requirement to States r1039: a dead target is executed and the day's execution is spent (#327)
- Treat a Pukka self-target as a host-adjudicated default and record a different reading through the correction dialog (#200)
- Let the Storyteller choose which living Demon makes the Barber swap, while still rejecting a swap between two Demons (#219)
- Judge the Moonchild's impairment at the night resolution, so a choice made while poisoned still kills when the Moonchild is sober and healthy at night, and a Pukka's night poison stops a sober choice (#218)
- Reveal a daytime Scarlet Woman succession before the new Demon's Imp step, so the new Demon acts that night; a night self-kill still wakes the heir after its spent action (#217)
- End a dead source's persistent drunk effect when its ability created it before the death; keep the Sweetheart's on-death drunk and the Goon's permanent drunk (#218)
- Let an impaired Librarian give the zero as false information, and ask for setup when a prepared pair relies on an impaired Spy or Recluse registration (#217)
- Suspend the Cerenovus's madness while its source is drunk or poisoned, end it when the source dies, and resume it when the source is healthy; a Vigormortis-retained Cerenovus keeps it (#219)
- Record a Vortox's mandatory false answer as false information in the Storyteller journal instead of a Spy or Recluse registration ambiguity (#220)

### Added

- Verify every supported role's ability in the ru, en and az catalogs and the audited mechanical terms, and correct the Russian Juggler and Tinker wording (#326, #332)
- Close the verification register: every UI contract has gate-covered evidence, the queue panel and the Klutz control are tested, and the findings gate is green (#332)
- Add the storefront welcome page at `/`: one yellow action, the first night as a shelf of real role tapes with one struck victim, the three scripts as staff picks, the offline and no-account facts, and a membership card; the page never changes the saved game (#384)
- Add a visible close control to the night step sheet and the heir sheet, so the sheet no longer depends on Escape or the backdrop (#384)

### Changed

- Run CI and the documented verification commands on Node.js 26 LTS (#349)
- Replace the Arcane Instrument system with the store system: tube black, bone print, one rental-yellow action, rent red, signal blue, cream labels, hazard strips, self-hosted Oswald, Golos Text and PT Mono, and one shelf entrance (#384)
- Move the app bar's inline navigation breakpoint from 1440 to 1200 CSS pixels and add the Home tab (#384)

### Removed

- Remove the `/public` screen and its navigation link; `/public` now falls back to `/table`, and the `publicGameView` projection and its privacy tests stay (#384)

## [0.5.0] - 2026-11-20

### Fixed

- Fix the seat circle once the game starts: `setOrder` is rejected during a day or night and `/seat` renders a locked state, so a mid-game reorder cannot silently change Empath, Chef, Tea Lady, No Dashii and Clockmaker neighbours and distances; journals recorded before the new ruleset still replay and undo their recorded order (#328)
- Keep the poisoned Washerwoman's role, two players and wording in one draft, so the card previews and the command records the same answer and the journal names the character instead of the player ids (#217)
- Restore the two-neighbour count in the Russian Empath ability, so the card states the pinned rule (#326)
- Refuse a skip of a living actor's mandatory night step, so the Imp's attack, the Exorcist's choice and the Pukka's poison cannot disappear; keep the optional, system and dead-actor skips, hide the console's Skip control where the engine refuses it, and record the Po's "no one" through its normal confirmation so the next night takes three targets (#318)
- Record the apparent Slayer shot of a Drunk shown the Slayer without killing the target (#315)
- Offer only registered-living players in the Virgin nomination picker, so a registered-dead Zombuul cannot be nominated through the UI either (#313)

### Added

- Mark Bad Moon Rising and Sects and Violets as beta beside the script name in the setup picker, because their printed abilities need more Storyteller adjudication than Trouble Brewing (#341)
- Make the verification gate reject evidence that cannot prove itself: skipped or commented-out tests, comment-only UI dispatch sites, a verified rule with no explicit official mapping, a removed test identity, and a duplicate rule identifier (#332)
- Add an independent audit of the gate, its own scanner and coverage-pin tests, explicit evidence rules for atomic and skipped citations, a verification-downgrade guard, and nine mutation probes with a green baseline (#332)
- Add permanent semantic verification gates: a committed Official Rule to Engine Test to UI Contract to UI Test trace, architecture and action-scope checks, selector/model tests, a test-identity manifest, a red known-findings suite and a separate verification workflow (#332)
- Count a registered-dead Zombuul as dead in the day path: it cannot nominate and its first vote spends the vote token (#313)

- Record the Dreamer's and the Sage's shown pair as checked, secret Storyteller choices: the engine offers only the pinned legal pairs, a Vortox forbids the true answer, and the pair survives save, reload, replay and undo without reaching the public view (#216)
- Keep 0.4.1 journals with free-text Dreamer and Sage answers replayable under the new ruleset, and record the attacking Demon on a death so the Sage's pair names the killer, not the current Demon holder (#216)
- Write a secret Pacifist-survival choice line, and render the host-choice journal titles and role pairs in Russian, English and Azerbaijani (#216)

## [0.4.1] - 2026-11-18

### Added

- Add an independent 22-role Trouble Brewing rules audit with 59 rule-derived regression tests and an evidence report (#217)

### Changed

- Pin the Dreamer and Sage host answers as information-only: a legal answer changes no seat, effect, death or winner, stays out of the public view, and survives export and import (#216)
- Correct the rules matrix: Pacifist survival and Tinker death have asserted state models (the execution `survives` flag and a real ability death), so the stale "no state model" claim is gone and the transition table names their tests (#221)
- Document that the export is the host's complete private backup and not a shareable redacted file: it keeps the host and player notes and the journal payloads, and the compact applied-command identities sanitize nothing; a regression test proves the round trip and the public projection (#222)

### Fixed

- Offer the Pit-Hag's arbitrary deaths only after the chosen character creates a Demon, and reject a marked death on a step whose ability allows none; a command recorded under an earlier ruleset keeps the deaths it marked (Pit-Hag r2998, #219)

## [0.4.0] - 2026-11-18

### Changed

- Replace the table setup card with a roster board on the setup stage: a four-step rail derived from the saved state, one chip per seat with its number and claimed or unclaimed name, one primary action per step, and the manual-script warning, the secrets error list and the first-night caution kept with the board (#291)

### Fixed

- Make a replacement persistence failure atomic: `reset`, `replaceState` and `importGame` no longer publish a state they could not save, and every accepted record-only command stays idempotent after journal coalescing, undo, redo and reload (#213)

## [0.3.0] - 2026-11-18

### Changed

- Give the seat screen the table composition — the app bar, a scrollable stage, the measured stadium rail and a fixed action dock — with round medallions that carry the player initial, the seat number from 620 px and the table label-side rule, and share the measured surface between `/table` and `/seat` through `useTableLayout` and `TableFelt` (#282)
- Re-compose `/secrets` as a setup checksheet: an obligations index with one open obligation and a pinned footer, each one-of-two answer read as the spoken sentence, and the Drunk mask and Librarian zero kept, with the strings in `ru`, `en` and `az` (#284)
- Rebuild the setup screen around a commit dock that carries the team counts, the bluff count, the legality list and the deal button; the three suggested bags share one team-row grid, the forced secrets move under the bench, and the bag in play carries a tag, with commands, projections, validators, routes and browser-check selectors unchanged (#289)

### Fixed

- Group the seven app bar destinations into three labelled groups on one row from 1440 px and inside the compact burger panel below it, mark the current destination with a 2 px accent rule instead of a boxed chip, and attach the panel to its trigger (#287)

## [0.2.0] - 2026-11-18

### Added

- Add one lifecycle policy that declares every command's allowed phase and one guard helper for the documented transition owners; a wrong-phase command is rejected atomically, so a stale tab can no longer rebuild the day, re-deal a running game or leave the documented path (#215)
- Reject `manualOnly: true` on a single-edition custom script at import and migrate a legacy saved flag to the automatic engine on load, since manual mode is reserved for a pool that mixes editions (#215)
- Prove the coordinator order for protection, death, execution, transformation and win with a source-backed cross-role acceptance suite, and add an executable ownership check that only the coordinator modules call the shared death, execution, transformation, effect and win writers (#212)

### Changed

- Make the table one measured stadium: two straight sides and two semicircular caps carry the rail, the felt surface and every seat centre; seats sit at equal arc distance for five to fifteen players, labels stay inside the box, and the table reads vertical on a phone and horizontal on a desktop (#266)
- Apply the obsidian and antique gold palette to the shared token layer so every route reads it, restyle the seats as identity blocks and the dock as a fixed action dock, and apply the shared component standard to the setup and secrets screens (#266)
- Move the night steps of the Sailor, Innkeeper, Devil's Advocate, Exorcist, Tinker, Po and Shabaloth from the engine into their role capabilities, with behavior pinned by tests before each move; the night-step contract gains the `endsOnUse` and `givenBy` arm fields, the `drunk`, `safe` and `survives-execution` timed effects, and the `record-choice`, `record-choices`, `record-no-one` and `block-demon` intents (#200)
- Move the night steps of the four Sects & Violets Demons (Fang Gu, No Dashii, Vigormortis and Vortox) from legacy fields to their role capabilities, with behavior pinned by tests before the move; the Sects & Violets step completion now hands a role that owns a resolver to the shared capability coordinator, as the Bad Moon Rising one does (#200)
- Move the Cerenovus's night step to its role capability, with behavior pinned by tests before the move; the night-step contract gains the `madness` intent, which writes the madness token with the id saved games already hold (#200)
- Declare the night steps of the Sects & Violets Clockmaker, Dreamer, Evil Twin, Flowergirl, Mathematician, Oracle and Town Crier on their role capabilities, with behavior pinned by tests before the move; their answers stay in the engine until the information slice (#200)
- Move the Snake Charmer's swap to its transformation capability and declare the Snake Charmer's and the Pit-Hag's night steps on their capabilities, with behavior pinned by tests before the move; the transformation contract gains the `swap` decision (#200)

### Fixed

- Wake a new Demon once, the night it takes the role: a named heir is woken right after the host's choice, and the next night no longer repeats the YOU ARE wake; saved games keep the wakes they recorded (#200)
- Let a Pukka poisoned by its own poison choose a sober Goon: the Pukka is drunk until dusk and the Goon turns evil, where the choice was refused as an effect cycle (#200)
- Ask the host for the Mayor's fate: choosing the Mayor as the Demon's target from a seat leaves the redirect unanswered and the step blocked, where the tap answered "the Mayor dies" (#200)
- Ask for the Demon's heir first: after an Imp self-kill with several Minions alive, the dock and the centre of the table name the heir question and offer the Minions, and no control of the next step is shown until the host names one (#200)
- Label a registration as one: the count of a healthy Chef beside a Spy is labelled a registration, not false information (#200)
- Let only a working Tinker die on the Tinker's night step: the step refuses the death of a drunk or poisoned Tinker, as the day already did, and the death of any other player; saved games keep the deaths they recorded (#200)
- Bring a player back only on the Professor's or the Shabaloth's night step: the outcome of any other Bad Moon Rising night step, a Lunatic shown the Shabaloth included, refuses a resurrection; saved games keep the resurrections they recorded (#200)

## [0.1.1] - 2026-11-17

### Changed

- Move the night steps of the Poisoner, Monk, Butler, Imp, Spy, Gambler and Pukka, and the information answers of the Empath, Fortune Teller, Chef, Undertaker, Ravenkeeper, Washerwoman, Librarian and Investigator, from the engine into their role capabilities, with behavior pinned by tests before each move (#200)
- Let a role module answer its own step: the information decision now returns `answer`, `prepared` or `grimoire` beside the legal alternatives, and the ownership ledger counts five roles on typed capabilities alone, up from one, with fifteen more holding a capability and an engine reference (#200)
- Show a stored "zero are in play" as an answer in the secrets screen only for the Librarian; the Washerwoman and Investigator editors keep the fields the host prepares one with (#200)
- Record the new ownership in ADR 0002, `docs/role-ownership.md`, the per-role `rule.md` dossiers and the eleven OpenSpec changes behind the migration (#200)

### Fixed

- Answer a prepared "zero are in play" only for the Librarian; a zero held for another role no longer answers its step, and commands recorded under earlier ruleset versions replay unchanged (#200)

## [0.1.0] - 2026-11-16

### Added

- Add the release identity: a canonical `VERSION`, the mirrored `package.json` version, `CHANGELOG.md`, and `node scripts/check-version.ts` in `npm run verify` and CI; the build reports the version on the help screen
- Add the host table for Trouble Brewing, Bad Moon Rising and Sects & Violets: seating, first night, other nights, dawn, day, nominations, execution and win resolution through one command journal with undo
- Add the role sheet, player handoff, public view and Storyteller help over the pinned `ru`, `en` and `az` catalogues
- Add the command journal and deterministic replay behind undo/redo and save recovery
- Add save versioning with schema v4 migration, import/export with the secrets warning, and the teaching demo on its own in-memory game
- Add the offline app: a precached service worker, an update prompt that saves every open window before activation, and a 404 fallback for project subpaths
- Add the OpenSpec workflow, the pinned official rule snapshots and the per-role rule documents behind every verified mechanism
- Add the obsidian palette, the stadium table console and the shared setup and secrets component standard

### Changed

- Adopt GitFlow: `dev` integrates work, `hotfix/*` merges into `main` and back, every merge into `main` changes the version, and commit and PR titles end with the issue reference `(#N)`

### Security

- Add the public and player projections that omit secret roles, bluffs and notes from shared views

[Unreleased]: https://github.com/hose1021/grimoria/compare/v0.15.0...HEAD
[0.15.0]: https://github.com/hose1021/grimoria/releases/tag/v0.15.0
[0.14.0]: https://github.com/hose1021/grimoria/releases/tag/v0.14.0
[0.13.0]: https://github.com/hose1021/grimoria/releases/tag/v0.13.0
[0.12.0]: https://github.com/hose1021/grimoria/releases/tag/v0.12.0
[0.6.0]: https://github.com/hose1021/grimoria/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/hose1021/grimoria/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/hose1021/grimoria/releases/tag/v0.4.1
[0.4.0]: https://github.com/hose1021/grimoria/releases/tag/v0.4.0
[0.3.0]: https://github.com/hose1021/grimoria/releases/tag/v0.3.0
[0.2.0]: https://github.com/hose1021/grimoria/releases/tag/v0.2.0
[0.1.1]: https://github.com/hose1021/grimoria/releases/tag/v0.1.1
[0.1.0]: https://github.com/hose1021/grimoria/releases/tag/v0.1.0
