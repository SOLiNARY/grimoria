## ADDED Requirements

### Requirement: The role catalog and setup are edition-neutral

The kernel SHALL resolve role identity, team, setup capability and night
position from the global character registry. Starting, dealing and importing a
game SHALL accept any script whose role ids resolve to registry records, accept
known official characters without a record with an `unsupported` verdict, and
reject an unknown id at the parser or command.

**Source**: Bad Moon Rising r2871, Sects & Violets r3127, Setup r1361
**Tests**: registry tests, differential setup fixtures

#### Scenario: Bad Moon Rising deal

- **WHEN** a Bad Moon Rising game is created
- **THEN** the composition follows the pinned setup rule and every assigned role
  resolves through the global registry

#### Scenario: Mixed custom pool

- **WHEN** a script definition names registered roles from more than one edition
- **THEN** setup, night, effects and win resolve from the registry without an
  edition branch

### Requirement: The step engine is shape-driven

A role SHALL declare its step shapes, legal options and rejection reasons. The
kernel SHALL validate, record, reject and complete the step without branching on
the role id. The Trouble Brewing tests and bytes SHALL stay unchanged.

**Source**: Rules Explanation r1310, Glossary r3168
**Tests**: `crates/grimoria-domain/tests/`, existing TB suites unchanged

#### Scenario: Invalid target

- **WHEN** a step names a seat its role does not allow
- **THEN** the response carries the role's rejection reason and the state does
  not change

### Requirement: Effects express the BMR and S&V state

The effect model SHALL support `survives-execution`, `pukka-death`, `madness`,
`witch`, retention, permanent poison/drunk and on-death semantics. Lifecycle and
invariants SHALL accept these records and SHALL NOT treat them as unsupported.

**Source**: States r1039, Glossary r3168
**Tests**: `crates/grimoria-domain/src/effects.rs`

#### Scenario: Permanent drunk

- **WHEN** the Sweetheart dies
- **THEN** a permanent drunk effect starts at the death instant and survives
  later phases

### Requirement: The death pipeline is shared

The death pipeline SHALL apply first-death replacement, protection order and
bypass, multiple kills, resurrection, attack source and death-time impairment
for every edition. The Assassin SHALL bypass protection; the Sailor SHALL NOT
die from the Demon attack; the Tea Lady and Innkeeper protect before the Fool.

**Source**: Bad Moon Rising r2871, Setup r1361
**Tests**: `crates/grimoria-domain/src/tb/death.rs`, BMR/S&V death fixtures

#### Scenario: Assassin bypass

- **WHEN** the Assassin kills a protected player
- **THEN** the death is recorded as an Assassin attack and the protection does
  not save the player

### Requirement: Zombuul registers dead while alive

A living Zombuul with a death already recorded SHALL register dead for the Tea
Lady, Chambermaid and Scarlet Woman, SHALL NOT nominate, SHALL lose its vote
token when it next votes, and SHALL wake only when nobody died that day.

**Source**: Zombuul r3022: "They cannot nominate, they may vote with the Voudon,
they're not an alive neighbor for the Tea Lady"; "The next time they vote, they
lose their vote token"; "The Zombuul only wakes at night to attack if nobody died
that day."
**Tests**: `crates/grimoria-domain/src/bmr/night.rs`, Zombuul fixtures

#### Scenario: Registered dead

- **WHEN** the Zombuul is alive and a death occurred earlier
- **THEN** registration answers treat it as dead, its vote is spent after its
  first vote, and it does not wake on a day with a death

### Requirement: Pukka poison is delayed and suspended

The Pukka SHALL poison a target and schedule its death for the next night. The
Exorcist SHALL suspend the pending death and the wake; protection SHALL clear
the poison and the pending death.

**Source**: Pukka r3074
**Tests**: `crates/grimoria-domain/src/bmr/night.rs`

#### Scenario: Protected target

- **WHEN** the Pukka's poisoned target is protected before the death resolves
- **THEN** the poison and the pending death are cleared

### Requirement: Character transformation is deterministic

Pit-Hag, Barber, Snake Charmer, Philosopher and Fang Gu SHALL edit the player
record, apply the character's alignment rule, keep or mark abilities according
to the pinned text and requeue the current night by official position. The
result SHALL replay identically.

**Source**: Sects & Violets r3127
**Tests**: `crates/grimoria-domain/src/snv/transformation.rs`

#### Scenario: Snake Charmer swap

- **WHEN** the Snake Charmer chooses the Demon
- **THEN** the characters and alignments swap, the new Demon is permanently
  poisoned, and the current night is requeued by position

### Requirement: Madness keeps the Storyteller decision

Madness SHALL be an effect with source, target, condition and expiry. The engine
SHALL offer the legal review outcomes and SHALL NOT choose whether to break
madness or apply the penalty.

**Source**: Cerenovus r3048, Mutant r1755
**Tests**: `crates/grimoria-domain/src/snv/night.rs`

#### Scenario: End of day with a review

- **WHEN** a madness review is due and the Storyteller has not recorded a
  decision
- **THEN** the day does not end and the response lists the legal outcomes

### Requirement: Vortox falsifies information

Under a living unimpaired Vortox, every Townsfolk information answer SHALL be a
host answer with legal options that exclude the true value, and a day with no
execution SHALL give evil the win.

**Source**: Vortox r3017
**Tests**: `crates/grimoria-domain/src/snv/information.rs`

#### Scenario: Vortox answer

- **WHEN** a Townsfolk ability resolves with a living Vortox
- **THEN** the response offers only false answers and names the Vortox reason

### Requirement: The character registry is the single source

A `CharacterDefinition` SHALL hold the stable id, team, edition (including
`carousel`), ability key, night positions, setup capability, capability list,
pinned oldid and support level. Role ids, teams, support, night order and
invariants SHALL derive from the registry; the parallel catalogs SHALL be
removed. A pure-data character SHALL need only its record; a non-trivial
ability attaches a handler from its module.

**Source**: Issue #481, ADR 0008
**Tests**: registry tests, test-only character gate

#### Scenario: Stable ids

- **WHEN** a saved game or journal names a role id
- **THEN** the registry resolves it after unrelated characters are added

#### Scenario: Test-only character

- **WHEN** a test-only character is added through one record and one
  localization record
- **THEN** no other production file changes and the character runs

### Requirement: Scripts are data and settable

A script SHALL be a definition (id, name, role ids, source, author, manual-only
flag, certified ruleset revision). A command SHALL accept and journal
`patch.script`/`scriptId`, and replay SHALL restore it. The canonical parser
SHALL dedupe, preserve order, accept `custom` mixed pools of registered roles
and report known official characters without a record as unsupported while rejecting unknown ids. Adding a supported script SHALL
NOT require an engine, adapter or UI change.

**Source**: Issue #481, ADR 0008
**Tests**: script import fixtures, definition-only acceptance test

#### Scenario: New script, no code

- **WHEN** a new script of supported characters is set on a fresh game
- **THEN** setup, night, effects and win run through the existing engine

### Requirement: Capabilities use the shared taxonomy

Capability kinds SHALL be the existing `night-step`, `death-step`,
`death-trigger`, `day-action`, `win`, `transformation`, `information`,
`adjudication` and `execution`, extended only by recorded shared arms (`setup`,
`nomination`, `vote`, typed `effect` decision arms). The kernel SHALL dispatch
by kind and SHALL NOT branch on the edition. A new kind requires an ADR.

**Source**: Issue #481, ADR 0008
**Tests**: capability metadata tests, capability ADRs

#### Scenario: New shared arm

- **WHEN** a character needs a mechanic the kinds do not express
- **THEN** a new shared arm and ADR are added before the character lands

### Requirement: Jinxes are complete and versioned

Official jinxes SHALL live in one table pinned to the committed date of
`docs/official/jinxes.json`. Every official pair whose roles appear in a script
SHALL be looked up in the snapshot. A pair without registered behavior SHALL
return an explicit `unsupported` interaction with a reason and no test; it SHALL
NOT throw. A completeness test SHALL cover the snapshot and fail on drift.

**Source**: `docs/official/jinxes.json`, ADR 0008
**Tests**: `src/core/model/interactions.ts`, Rust registry parity test

#### Scenario: Unclassified pair

- **WHEN** a script contains an official pair with no registered behavior
- **THEN** the compatibility verdict is unsupported and the reason names the
  pair

### Requirement: Compatibility has three outcomes

The verdict SHALL be `verified` (automatic), `requires-storyteller-choice`
(automatic with host decisions) or `unsupported` (not automatic). `manualOnly`
SHALL be a script flag only. Automatic play SHALL be refused for any unsupported
role or interaction.

**Source**: Issue #481, ADR 0008
**Tests**: compatibility tests

#### Scenario: Host decision is not manual-only

- **WHEN** a verified script needs a Storyteller choice
- **THEN** the verdict is `requires-storyteller-choice` and the engine offers
  the legal options

### Requirement: History is frozen and versioned

The saved game SHALL persist the resolved script definition, a registry
revision/hash and the per-role oldids. Replay SHALL use the frozen definition,
not live tables. The journal's per-command `rulesetVersion` SHALL govern command
semantics and take precedence over `script.rulesetRevision`; both SHALL be
validated. New shared semantics SHALL get new ruleset versions. Additive
optional fields SHALL leave the bytes of a game without them unchanged.

**Source**: Issue #481, ADR 0008
**Tests**: replay fixtures, old-bytes test

#### Scenario: Old game after a table change

- **WHEN** a saved game is replayed after a later registry update
- **THEN** replay uses the recorded definition and produces the same result

### Requirement: Al vs Al is a design gate

The ten carousel characters SHALL have a capability mapping matrix recorded
before the 50-role migration. A synthetic fixture SHALL import the 24-character
script, return the expected compatibility verdict, and become automatic only
after the follow-up mechanics land. The carousel pins SHALL stay proposals until
the owner approves them.

**Source**: Issue #481, `docs/audits/al-vs-al-readiness.md`, ADR 0008
**Tests**: Al vs Al fixture, mapping-matrix test

#### Scenario: Matrix gate

- **WHEN** the migration starts
- **THEN** every carousel character maps to a shared capability arm or an
  explicit manual-only outcome

### Requirement: Definition-only and character gates

A definition-only test SHALL import a new mixed script, deal and run
automatically on a fresh state without a shared file edit. A test-only character
gate SHALL add one character through its record/module and localization and
assert no other production file changed. The definition-only gate SHALL pass
after K0/K1 and the role tables and before the 50-role migration. The UI/WASM
proof SHALL render and run the new script without React or adapter edits.

**Source**: Issue #481, ADR 0008
**Tests**: definition-only test, test-only character gate, UI/WASM proof

#### Scenario: No shared edit

- **WHEN** a new script of supported characters is added
- **THEN** no Rust engine, WASM adapter or React file changes

### Requirement: Both editions register all 25 characters

Each edition SHALL register its 25 characters with the pinned oldid, team,
setup effect and night position, and each role SHALL have a test asserting its
timing, exceptions and Storyteller choices. The Alchemist SHALL NOT be included.

**Source**: Bad Moon Rising r2871, Sects & Violets r3127
**Tests**: `crates/grimoria-domain/src/bmr/roles.rs`,
`crates/grimoria-domain/src/snv/roles.rs`, per-role tests

#### Scenario: Role catalog completeness

- **WHEN** the registry is validated
- **THEN** it contains exactly the 25 pinned characters per edition and no
  Traveller
