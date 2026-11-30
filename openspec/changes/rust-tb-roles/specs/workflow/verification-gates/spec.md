## ADDED Requirements

### Requirement: Rust registers only the Trouble Brewing roster

The domain SHALL register exactly the 22 non-Traveller Trouble Brewing
characters and SHALL reject a character, script role or command outside that
roster before mutation. Bad Moon Rising and Sects & Violets characters stay
unregistered.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/tb/roles.rs`

#### Scenario: Unknown edition role

- **WHEN** a bag names a Bad Moon Rising character
- **THEN** setup validation rejects the bag and no state field changes

### Requirement: Composition and distribution follow the setup sheet

The domain SHALL validate the 5–15 player composition, the Baron Outsider shift,
the Drunk shown mask and the three 7+ bluffs, and SHALL deal every bag role once
over the seat order before the first night.

**Source**: Issue #535, SYS-SETUP-01, SYS-SETUP-02, SYS-SETUP-03, TB-BARON-01
**Tests**: `crates/grimoria-domain/src/tb/setup.rs`

#### Scenario: Random distribution

- **WHEN** a legal eight-player bag is dealt
- **THEN** every role appears once and the first night queue is built

### Requirement: The night queue follows the official nightsheet

The domain SHALL build first-night and other-night queues in the official order,
SHALL include Minion and Demon information only at seven or more living players
on the first night, and SHALL omit steps whose actor is absent or dead, except
a death-triggered wake.

**Source**: Issue #535, SYS-NIGHT-01, SYS-NIGHT-02, SYS-NIGHT-03
**Tests**: `crates/grimoria-domain/src/tb/night.rs`

#### Scenario: Five players

- **WHEN** the first night starts with five players
- **THEN** the queue contains no Minion or Demon information step

### Requirement: The shared kernel is the only command pipeline

Every Trouble Brewing command SHALL be one `CommandSpec` in the shared kernel
and SHALL use the existing preparation, draft, lifecycle, ledger and journal
path. The domain SHALL NOT add a second execution pipeline, state model or
command registry.

**Source**: Issue #535, SYS-STATE-02, SYS-STATE-03, SYS-LIFECYCLE-02
**Tests**: `crates/grimoria-domain/src/tb/commands.rs`

#### Scenario: Rejected payload

- **WHEN** a command carries an unknown payload field
- **THEN** the shared preparation rejects it and the state bytes do not change

### Requirement: Storyteller discretion is never automated

A Trouble Brewing handler SHALL offer the legal Storyteller choices and SHALL
record the host answer. It SHALL NOT choose false information, a Spy or Recluse
registration, a Mayor redirect, an Imp heir, a Virgin trigger or an execution
survival by itself.

**Source**: Issue #535, SYS-EFFECTS-01, SYS-EFFECTS-02, TB-SPY-01, TB-RECLUSE-01
**Tests**: `crates/grimoria-domain/src/tb/registration.rs`

#### Scenario: Registration

- **WHEN** a Spy may register as good or evil
- **THEN** both legal registrations are offered and none is applied before the host chooses

### Requirement: Unsupported graphs fail closed

A new gameplay handler SHALL NOT treat an unsupported effect graph or an
unregistered character as a successful native predicate result. The shared
lifecycle SHALL keep rejecting `UNSUPPORTED_EFFECT_IDENTITY` and
`CYCLIC_EFFECT_DEPENDENCY` before mutation.

**Source**: Issue #535
**Tests**: `crates/grimoria-domain/src/effects.rs`, `crates/grimoria-domain/src/lifecycle.rs`

#### Scenario: Unsupported effect identity

- **WHEN** an effect identity is outside the printable-ASCII collation boundary
- **THEN** resolution fails closed and no command commits

### Requirement: Persistence and historical rulesets are unchanged

The port SHALL keep `pg.game.v4` bytes, key order, lossless WTF-16 identities and
all 15 historical ruleset versions selectable. It SHALL NOT migrate saves or
change TypeScript gameplay.

**Source**: Issue #535, SYS-STATE-05, SYS-STATE-06, SYS-LIFECYCLE-02
**Tests**: `crates/grimoria-domain/src/rulesets.rs`, `crates/grimoria-wasm/src/lib.rs`

#### Scenario: Historical version

- **WHEN** a command carries any of the 15 supported ruleset versions
- **THEN** preparation accepts it and the historical predicates keep their values
