//! Deterministic `setNotes` vertical slice.
//!
//! The slice prepares one command envelope, validates it, previews or applies
//! it, and replays journals made of the same command. Other command types fail
//! explicitly. Unknown state fields are preserved by [`State`].

use std::collections::{BTreeMap, HashSet};

use grimoria_wire::{Limits, Operation, Value, ValueShape, WIRE_VERSION, WireError, Wtf16};

use crate::effects::{CYCLIC_EFFECT_DEPENDENCY, GraphResult, effect_graph, state_at};
use crate::kernel::ExecutionContext;
use crate::state::{State, entries, field, text};

/// Current TypeScript ruleset version.
pub const RULESET_VERSION: &str = crate::rulesets::STEP_CHOICE_LOG;

/// Aggregate input budget for one dispatch request.
pub const MAX_REQUEST_BYTES: usize = 16 * 1024 * 1024;
/// Maximum serialized draft state accepted before ledger/journal append.
pub const MAX_STATE_BYTES: usize = 6 * 1024 * 1024;
/// Maximum serialized final state including ledger and journal.
pub const MAX_FINAL_STATE_BYTES: usize = 8 * 1024 * 1024;
/// Maximum serialized response; matches the wire parser input limit.
pub const MAX_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
/// Maximum applied-ledger records; the largest committed save has 37.
pub const MAX_APPLIED_ENTRIES: usize = 10_000;
/// Test-only kernel export bounds, selected above the largest parity workload.
pub const KERNEL_MAX_COUNT: u32 = 100_000;
pub const KERNEL_MAX_LENGTH: u32 = 64;
pub const KERNEL_SWEEP_MAX_COUNT: u32 = 1_000_000;

/// Every historical ruleset the TypeScript engine accepts.
pub const SUPPORTED_RULESET_VERSIONS: [&str; 16] = crate::rulesets::ALL;

/// Host-supplied deterministic inputs. `seed` is reserved for later slices.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Inputs {
    pub timestamp: Wtf16,
    pub seed: Wtf16,
    pub id: Wtf16,
}

impl Inputs {
    /// Parses `{ "timestamp": ..., "seed": ..., "id": ... }`.
    pub fn parse(input: &str) -> Result<Self, WireError> {
        let value = Value::parse(input)?;
        let entries = entries(&value).ok_or_else(|| contract("inputs must be an object"))?;
        Ok(Self {
            timestamp: required_text(entries, "timestamp")?,
            seed: required_text(entries, "seed")?,
            id: required_text(entries, "id")?,
        })
    }
}

/// Exact `prepareCommand` failure contract.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrepareFailure {
    pub error_code: &'static str,
    pub reason: String,
}

impl PrepareFailure {
    /// Serializes the `PrepareResult` shape.
    pub fn to_value(&self) -> Value {
        object(vec![
            ("ok", Value::Bool(false)),
            ("errorCode", string(self.error_code)),
            ("reason", Value::String(Wtf16::from_utf8(&self.reason))),
        ])
    }

    fn new(error_code: &'static str, reason: impl Into<String>) -> Self {
        Self {
            error_code,
            reason: reason.into(),
        }
    }
}

/// Commands with an implemented Rust pipeline.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommandKind {
    SetNotes,
    StartGame,
    ClaimSeat,
    AutoSecrets,
    StartNight,
    CompleteStep,
    SkipStep,
    EndNight,
    ChooseDemonHeir,
    OpenNominations,
    Nominate,
    RecordVotes,
    Execute,
    ExecuteByDecision,
    EndDay,
    UseSlayer,
    GossipStatement,
    ArtistQuestion,
    SavantVisit,
    JugglerGuess,
    MoonchildChoice,
    RecordAbnormal,
    RecordKlutzChoice,
    DealGame,
    SetOrder,
    SetHerring,
    SetSetupInfo,
    SetSetupInfoZero,
    NormalizeSecrets,
    SetVoteCount,
    SetDeadVoteUsed,
    CancelNomination,
    ResetVotes,
    CompleteNightStep,
    RecordVirginNomination,
    NewGame,
    ImportGame,
    BagUpdate,
    RecoverClaim,
    MadnessPenalty,
    TinkerDeath,
    ManualCorrection,
    RecordBmrOutcome,
    RecordSvOutcome,
    ResurrectPlayer,
    SetWinner,
    SetReviewOpen,
}

/// Result of one spec execution on an isolated draft.
#[derive(Clone, Debug)]
pub enum CommandOutcome {
    Allowed {
        result: Value,
        follow_up: Value,
    },
    RequiresStorytellerChoice {
        choice: Value,
        error_code: Option<&'static str>,
        reason: String,
    },
    Rejected {
        reason: String,
        error_code: Option<&'static str>,
        errors: Value,
    },
}

/// One registered command. The pipeline owns preparation, gating, journaling
/// and replay; the spec owns only payload, mutation, events and lifecycle.
#[derive(Debug)]
pub struct CommandSpec {
    pub kind: CommandKind,
    pub name: &'static str,
    pub undoable: bool,
    pub reset_history: bool,
    pub validate: fn(&Value) -> Result<(), PrepareFailure>,
    pub apply: fn(&mut State, &Value, &mut ExecutionContext) -> CommandOutcome,
    pub events: fn(&State, &State, &PreparedCommand) -> Vec<Value>,
    pub lifecycle: fn(&State, &State) -> Result<(), crate::lifecycle::LifecycleFailure>,
}

impl CommandSpec {
    /// Notes do not change the effect graph, so the default post-command graph
    /// pass is skipped for them; the structural invariants still run.
    pub fn needs_effect_graph(&self) -> bool {
        let default_lifecycle = crate::lifecycle::post_command_hook
            as fn(&State, &State) -> Result<(), crate::lifecycle::LifecycleFailure>;
        !(matches!(self.kind, CommandKind::SetNotes)
            && std::ptr::fn_addr_eq(self.lifecycle, default_lifecycle))
    }
}

pub fn no_lifecycle(
    _before: &State,
    _after: &State,
) -> Result<(), crate::lifecycle::LifecycleFailure> {
    Ok(())
}

static SET_NOTES: CommandSpec = CommandSpec {
    kind: CommandKind::SetNotes,
    name: "setNotes",
    undoable: false,
    reset_history: false,
    validate: validate_set_notes_payload,
    apply: apply_set_notes,
    events: set_notes_events,
    lifecycle: crate::lifecycle::post_command_hook,
};

/// Returns the registered spec for a command type name.
pub fn command_spec(name: &str) -> Option<&'static CommandSpec> {
    #[cfg(test)]
    if let Some(spec) = TEST_SPEC_OVERRIDE.with(|slot| *slot.borrow())
        && name == spec.name
    {
        return Some(spec);
    }
    match name {
        "setNotes" => Some(&SET_NOTES),
        "startGame" => Some(&crate::tb::commands::START_GAME),
        "claimSeat" => Some(&crate::tb::commands::CLAIM_SEAT),
        "autoSecrets" => Some(&crate::tb::commands::AUTO_SECRETS),
        "startNight" => Some(&crate::tb::commands::START_NIGHT),
        "completeStep" => Some(&crate::tb::commands::COMPLETE_STEP),
        "skipStep" => Some(&crate::tb::commands::SKIP_STEP),
        "endNight" => Some(&crate::tb::commands::END_NIGHT),
        "chooseDemonHeir" => Some(&crate::tb::commands::CHOOSE_DEMON_HEIR),
        "openNominations" => Some(&crate::tb::commands::OPEN_NOMINATIONS),
        "nominate" => Some(&crate::tb::commands::NOMINATE),
        "recordVotes" => Some(&crate::tb::commands::RECORD_VOTES),
        "execute" => Some(&crate::tb::commands::EXECUTE),
        "executeByDecision" => Some(&crate::tb::commands::EXECUTE_BY_DECISION),
        "endDay" => Some(&crate::tb::commands::END_DAY),
        "useSlayer" => Some(&crate::tb::commands::USE_SLAYER),
        "gossipStatement" => Some(&crate::tb::commands::GOSSIP_STATEMENT),
        "artistQuestion" => Some(&crate::tb::commands::ARTIST_QUESTION),
        "savantVisit" => Some(&crate::tb::commands::SAVANT_VISIT),
        "jugglerGuess" => Some(&crate::tb::commands::JUGGLER_GUESS),
        "moonchildChoice" => Some(&crate::tb::commands::MOONCHILD_CHOICE),
        "recordAbnormal" => Some(&crate::tb::commands::RECORD_ABNORMAL),
        "recordKlutzChoice" => Some(&crate::tb::commands::RECORD_KLUTZ_CHOICE),
        "dealGame" => Some(&crate::tb::commands::DEAL_GAME),
        "setOrder" => Some(&crate::tb::commands::SET_ORDER),
        "setHerring" => Some(&crate::tb::commands::SET_HERRING),
        "setSetupInfo" => Some(&crate::tb::commands::SET_SETUP_INFO),
        "setSetupInfoZero" => Some(&crate::tb::commands::SET_SETUP_INFO_ZERO),
        "normalizeSecrets" => Some(&crate::tb::commands::NORMALIZE_SECRETS),
        "setVoteCount" => Some(&crate::tb::commands::SET_VOTE_COUNT),
        "setDeadVoteUsed" => Some(&crate::tb::commands::SET_DEAD_VOTE_USED),
        "cancelNomination" => Some(&crate::tb::commands::CANCEL_NOMINATION),
        "resetVotes" => Some(&crate::tb::commands::RESET_VOTES),
        "completeNightStep" => Some(&crate::tb::commands::COMPLETE_NIGHT_STEP),
        "recordVirginNomination" => Some(&crate::tb::commands::RECORD_VIRGIN_NOMINATION),
        "newGame" => Some(&crate::tb::commands::NEW_GAME),
        "importGame" => Some(&crate::tb::commands::IMPORT_GAME),
        "bagUpdate" => Some(&crate::tb::commands::BAG_UPDATE),
        "recoverClaim" => Some(&crate::tb::commands::RECOVER_CLAIM),
        "madnessPenalty" => Some(&crate::tb::commands::MADNESS_PENALTY),
        "tinkerDeath" => Some(&crate::tb::commands::TINKER_DEATH),
        "manualCorrection" => Some(&crate::tb::commands::MANUAL_CORRECTION),
        "recordBmrOutcome" => Some(&crate::tb::commands::RECORD_BMR_OUTCOME),
        "recordSvOutcome" => Some(&crate::tb::commands::RECORD_SV_OUTCOME),
        "resurrectPlayer" => Some(&crate::tb::commands::RESURRECT_PLAYER),
        "setWinner" => Some(&crate::tb::commands::SET_WINNER),
        "setReviewOpen" => Some(&crate::tb::commands::SET_REVIEW_OPEN),
        _ => None,
    }
}

#[cfg(test)]
thread_local! {
    static TEST_SPEC_OVERRIDE: std::cell::RefCell<Option<&'static CommandSpec>> =
        const { std::cell::RefCell::new(None) };
}

/// A prepared command with its legacy fingerprint.
#[derive(Clone, Debug)]
pub struct PreparedCommand {
    pub id: Wtf16,
    pub type_name: &'static str,
    pub payload: Value,
    pub at: Wtf16,
    pub at_iso: Wtf16,
    pub ruleset_version: Wtf16,
    pub fingerprint: Wtf16,
    pub identity: Wtf16,
    pub spec: &'static CommandSpec,
}

/// Normalizes the envelope and its identity without validating domain payload fields.
pub fn prepare_envelope(
    command: &Value,
    inputs: &Inputs,
) -> Result<PreparedCommand, PrepareFailure> {
    prepare_with_policy(command, inputs, EnvelopePolicy::IdFirst)
}

/// Validates the domain fields of an already normalized envelope.
pub fn validate_payload(prepared: &PreparedCommand) -> Result<(), PrepareFailure> {
    (prepared.spec.validate)(&prepared.payload)
}

/// Prepares and validates one command envelope.
pub fn prepare(command: &Value, inputs: &Inputs) -> Result<PreparedCommand, PrepareFailure> {
    prepare_with_policy(command, inputs, EnvelopePolicy::TypeFirst)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum EnvelopePolicy {
    /// Historical `prepare` / `prepareCommand`: type, payload shape, payload
    /// fields, id, timestamp, ruleset identity.
    TypeFirst,
    /// Historical `prepare_envelope`: id, type, payload shape, ruleset
    /// identity, timestamp. No payload domain validation.
    IdFirst,
}

fn prepare_with_policy(
    command: &Value,
    inputs: &Inputs,
    policy: EnvelopePolicy,
) -> Result<PreparedCommand, PrepareFailure> {
    let entries = entries(command).ok_or_else(|| {
        PrepareFailure::new(
            "command-unknown",
            match policy {
                EnvelopePolicy::TypeFirst => "Command is missing.",
                EnvelopePolicy::IdFirst => "Команда отсутствует.",
            },
        )
    })?;

    let id = match policy {
        EnvelopePolicy::IdFirst => Some(validate_envelope_id(entries, inputs, policy)?),
        EnvelopePolicy::TypeFirst => None,
    };
    let spec = validate_envelope_type(entries, policy)?;
    let payload = validate_envelope_payload(entries, policy)?;
    if policy == EnvelopePolicy::TypeFirst {
        (spec.validate)(&payload)?;
    }
    let id = match id {
        Some(id) => id,
        None => validate_envelope_id(entries, inputs, policy)?,
    };

    let (at, at_iso, ruleset_version) = match policy {
        EnvelopePolicy::TypeFirst => {
            let (at, at_iso) = validate_envelope_at(entries, inputs, policy)?;
            let ruleset_version = validate_envelope_version(entries, policy)?;
            (at, at_iso, ruleset_version)
        }
        EnvelopePolicy::IdFirst => {
            let ruleset_version = validate_envelope_version(entries, policy)?;
            let (at, at_iso) = validate_envelope_at(entries, inputs, policy)?;
            (at, at_iso, ruleset_version)
        }
    };

    let canonical = Value::Object(vec![
        (
            field_key("type"),
            Value::String(Wtf16::from_utf8(spec.name)),
        ),
        (field_key("payload"), payload.clone()),
        (
            field_key("rulesetVersion"),
            Value::String(ruleset_version.clone()),
        ),
    ])
    .to_legacy_canonical();
    let fingerprint = Wtf16::from_utf8(&canonical);
    let identity = Wtf16::from_utf8(&identity_of(&fingerprint));
    Ok(PreparedCommand {
        id,
        type_name: spec.name,
        payload,
        at,
        at_iso,
        ruleset_version,
        fingerprint,
        identity,
        spec,
    })
}

fn validate_envelope_id(
    entries: &[(Wtf16, Value)],
    inputs: &Inputs,
    policy: EnvelopePolicy,
) -> Result<Wtf16, PrepareFailure> {
    let missing = match policy {
        EnvelopePolicy::TypeFirst => "The command id is empty.",
        EnvelopePolicy::IdFirst => "У команды нет id.",
    };
    match field(entries, "id") {
        Some(Value::String(value)) if !is_blank(value) => Ok(value.clone()),
        Some(Value::String(_)) | Some(_) => Err(PrepareFailure::new("command-missing-id", missing)),
        None => {
            if is_blank(&inputs.id) {
                let empty = match policy {
                    EnvelopePolicy::TypeFirst => "The id source returned an empty id.",
                    EnvelopePolicy::IdFirst => "У команды нет id.",
                };
                Err(PrepareFailure::new("command-missing-id", empty))
            } else {
                Ok(inputs.id.clone())
            }
        }
    }
}

fn validate_envelope_type(
    entries: &[(Wtf16, Value)],
    policy: EnvelopePolicy,
) -> Result<&'static CommandSpec, PrepareFailure> {
    let raw_type = text(field(entries, "type"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    match command_spec(&raw_type) {
        Some(spec) => Ok(spec),
        None => Err(PrepareFailure::new(
            "command-unknown",
            match policy {
                EnvelopePolicy::TypeFirst => format!("Unknown command: {raw_type}"),
                EnvelopePolicy::IdFirst => format!("Неизвестная команда: {raw_type}"),
            },
        )),
    }
}

fn validate_envelope_payload(
    entries: &[(Wtf16, Value)],
    policy: EnvelopePolicy,
) -> Result<Value, PrepareFailure> {
    match field(entries, "payload") {
        None => Ok(Value::Object(Vec::new())),
        Some(Value::Object(_)) => Ok(field(entries, "payload").unwrap().clone()),
        Some(_) => Err(PrepareFailure::new(
            "command-payload",
            match policy {
                EnvelopePolicy::TypeFirst => "Command payload is not an object.",
                EnvelopePolicy::IdFirst => "Некорректные данные команды.",
            },
        )),
    }
}

fn validate_envelope_at(
    entries: &[(Wtf16, Value)],
    inputs: &Inputs,
    policy: EnvelopePolicy,
) -> Result<(Wtf16, Wtf16), PrepareFailure> {
    let invalid = match policy {
        EnvelopePolicy::TypeFirst => "The command timestamp is invalid.",
        EnvelopePolicy::IdFirst => "Некорректная отметка времени команды.",
    };
    let at = match field(entries, "at") {
        Some(Value::String(value)) => value.clone(),
        Some(_) => return Err(PrepareFailure::new("command-at", invalid)),
        None => normalize_timestamp(&inputs.timestamp).ok_or_else(|| {
            PrepareFailure::new(
                "command-at",
                match policy {
                    EnvelopePolicy::TypeFirst => "The clock returned an invalid date.",
                    EnvelopePolicy::IdFirst => "Некорректная отметка времени команды.",
                },
            )
        })?,
    };
    let at_iso =
        normalize_timestamp(&at).ok_or_else(|| PrepareFailure::new("command-at", invalid))?;
    Ok((at, at_iso))
}

fn validate_envelope_version(
    entries: &[(Wtf16, Value)],
    policy: EnvelopePolicy,
) -> Result<Wtf16, PrepareFailure> {
    match field(entries, "rulesetVersion") {
        None => Ok(Wtf16::from_utf8(RULESET_VERSION)),
        Some(Value::String(value)) if supported_version(value) => Ok(value.clone()),
        Some(Value::String(value)) => Err(PrepareFailure::new(
            "ruleset-version-unsupported",
            match policy {
                EnvelopePolicy::TypeFirst => format!(
                    "Unsupported ruleset version: {}",
                    value.to_utf8().unwrap_or_default()
                ),
                EnvelopePolicy::IdFirst => format!(
                    "Версия правил не поддерживается: {}",
                    value.to_utf8().unwrap_or_default()
                ),
            },
        )),
        Some(_) => Err(PrepareFailure::new(
            "ruleset-version-unsupported",
            match policy {
                EnvelopePolicy::TypeFirst => "Unsupported ruleset version: ",
                EnvelopePolicy::IdFirst => "Версия правил не поддерживается: ",
            },
        )),
    }
}

fn validate_set_notes_payload(payload: &Value) -> Result<(), PrepareFailure> {
    let entries = entries(payload).expect("payload is an object");
    for (name, value) in entries {
        if name.to_utf8().as_deref() != Ok("notes") {
            return Err(PrepareFailure::new(
                "command-payload-unknown-field",
                format!(
                    "Unknown field '{}' in setNotes.",
                    name.to_utf8().unwrap_or_default()
                ),
            ));
        }
        if !matches!(value, Value::String(_)) {
            return Err(PrepareFailure::new(
                "command-payload-type",
                "Wrong type for field 'notes' in setNotes.",
            ));
        }
    }
    Ok(())
}

/// Builds the shared payload-shape rejection for one command field.
pub fn prepared_payload_error(field: &str, command: &str, expected: &str) -> PrepareFailure {
    let code = if matches!(expected, "known fields" | "no fields") {
        "command-payload-unknown-field"
    } else {
        "command-payload-type"
    };
    PrepareFailure::new(
        code,
        format!("Unknown or wrong field '{field}' in {command}: expected {expected}."),
    )
}

/// Builds a rejection with an explicit legacy error code.
pub fn reject_with_code(code: &'static str, reason: &str) -> CommandOutcome {
    CommandOutcome::Rejected {
        reason: reason.to_string(),
        error_code: Some(code),
        errors: Value::Null,
    }
}

/// Validates a command without changing state.
pub fn validate(state: &State, command: &Value, inputs: &Inputs) -> Value {
    let prepared = match prepare_envelope(command, inputs) {
        Ok(prepared) => prepared,
        Err(failure) => return command_rejection(command, &failure),
    };
    if let Some(errors) = unsupported_state(state) {
        return unsupported(&prepared, errors);
    }
    if let Some(effect_ids) = cycle_precondition(state) {
        return cyclic(&prepared, effect_ids);
    }
    if let Some(stored) = stored_command(state, &prepared.id) {
        if !matches_stored(&stored, &prepared) {
            return conflict(&prepared);
        }
        return object(vec![
            ("status", string("allowed")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("idempotent", Value::Bool(true)),
        ]);
    }
    if let Err(failure) = validate_payload(&prepared) {
        return command_rejection(command, &failure);
    }
    validate_prepared(state, &prepared)
}

fn validate_prepared(state: &State, prepared: &PreparedCommand) -> Value {
    if let Some(errors) = unsupported_state(state) {
        return unsupported(prepared, errors);
    }
    if let Some(effect_ids) = cycle_precondition(state) {
        return cyclic(prepared, effect_ids);
    }
    if let Some(stored) = stored_command(state, &prepared.id) {
        if !matches_stored(&stored, prepared) {
            return conflict(prepared);
        }
        return object(vec![
            ("status", string("allowed")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("idempotent", Value::Bool(true)),
        ]);
    }
    match run_draft(state, prepared, &draft_fits) {
        Ok(draft) => object(vec![
            ("status", string("allowed")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("result", draft.result),
            ("followUp", draft.follow_up),
        ]),
        Err(outcome) => outcome_response(prepared, outcome),
    }
}

/// Previews a command without changing state.
pub fn preview(state: &State, command: &Value, inputs: &Inputs) -> Value {
    let prepared = match prepare_envelope(command, inputs) {
        Ok(prepared) => prepared,
        Err(failure) => return command_rejection(command, &failure),
    };
    if let Some(errors) = unsupported_state(state) {
        return unsupported(&prepared, errors);
    }
    if let Some(effect_ids) = cycle_precondition(state) {
        return cyclic(&prepared, effect_ids);
    }
    if let Some(stored) = stored_command(state, &prepared.id) {
        if !matches_stored(&stored, &prepared) {
            return conflict(&prepared);
        }
        return object(vec![
            ("status", string("allowed")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("idempotent", Value::Bool(true)),
            ("at", Value::String(stored.at)),
            ("events", Value::Array(Vec::new())),
            ("changes", Value::Null),
            ("future", future_of(state, &stored.follow_up)),
        ]);
    }
    if let Err(failure) = validate_payload(&prepared) {
        return command_rejection(command, &failure);
    }
    preview_checked(state, &prepared)
}

fn preview_checked(state: &State, prepared: &PreparedCommand) -> Value {
    match run_draft(state, prepared, &draft_fits) {
        Ok(draft) => object(vec![
            ("status", string("allowed")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("at", Value::String(prepared.at_iso.clone())),
            ("result", draft.result),
            ("followUp", draft.follow_up.clone()),
            ("events", Value::Array(draft.events)),
            ("changes", draft.changes),
            ("future", future_of(&draft.state, &draft.follow_up)),
        ]),
        Err(outcome) => outcome_response(prepared, outcome),
    }
}

#[cfg(test)]
fn preview_prepared(state: &State, prepared: &PreparedCommand) -> Value {
    if let Some(errors) = unsupported_state(state) {
        return unsupported(prepared, errors);
    }
    if let Some(effect_ids) = cycle_precondition(state) {
        return cyclic(prepared, effect_ids);
    }
    if let Some(stored) = stored_command(state, &prepared.id) {
        if !matches_stored(&stored, prepared) {
            return conflict(prepared);
        }
        return object(vec![
            ("status", string("allowed")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("idempotent", Value::Bool(true)),
            ("at", Value::String(stored.at)),
            ("events", Value::Array(Vec::new())),
            ("changes", Value::Null),
            ("future", future_of(state, &stored.follow_up)),
        ]);
    }
    match run_draft(state, prepared, &draft_fits) {
        Ok(draft) => object(vec![
            ("status", string("allowed")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("at", Value::String(prepared.at_iso.clone())),
            ("result", draft.result),
            ("followUp", draft.follow_up.clone()),
            ("events", Value::Array(draft.events)),
            ("changes", draft.changes),
            ("future", future_of(&draft.state, &draft.follow_up)),
        ]),
        Err(outcome) => outcome_response(prepared, outcome),
    }
}

/// Applies a command and mutates the state.
pub fn apply(state: &mut State, command: &Value, inputs: &Inputs) -> Value {
    let raw_type = entries(command)
        .and_then(|entries| text(field(entries, "type")))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    if raw_type == "setNotes" {
        let prepared = match prepare(command, inputs) {
            Ok(prepared) => prepared,
            Err(failure) => return command_rejection(command, &failure),
        };
        return apply_prepared(state, &prepared);
    }
    let prepared = match prepare_envelope(command, inputs) {
        Ok(prepared) => prepared,
        Err(failure) => return command_rejection(command, &failure),
    };
    if let Some(errors) = unsupported_state(state) {
        return unsupported(&prepared, errors);
    }
    if let Some(effect_ids) = cycle_precondition(state) {
        return cyclic(&prepared, effect_ids);
    }
    if let Some(stored) = stored_command(state, &prepared.id) {
        if !matches_stored(&stored, &prepared) {
            return conflict(&prepared);
        }
        return idempotent_apply(&prepared, &stored);
    }
    if let Err(failure) = validate_payload(&prepared) {
        return command_rejection(command, &failure);
    }
    commit_prepared(state, &prepared)
}

fn apply_prepared(state: &mut State, prepared: &PreparedCommand) -> Value {
    if let Some(errors) = unsupported_state(state) {
        return unsupported(prepared, errors);
    }
    if let Some(effect_ids) = cycle_precondition(state) {
        return cyclic(prepared, effect_ids);
    }
    if let Some(stored) = stored_command(state, &prepared.id) {
        if !matches_stored(&stored, prepared) {
            return conflict(prepared);
        }
        return idempotent_apply(prepared, &stored);
    }
    commit_prepared(state, prepared)
}

/// Applies a command whose id the caller proved absent from the ledger.
fn apply_prepared_replayed(
    state: &mut State,
    prepared: &PreparedCommand,
    ledger: &mut ReplayLedger,
    check_stored: bool,
) -> Value {
    if let Some(errors) = unsupported_state(state) {
        return unsupported(prepared, errors);
    }
    if let Some(effect_ids) = cycle_precondition(state) {
        return cyclic(prepared, effect_ids);
    }
    if check_stored && let Some(stored) = stored_in_ledger(ledger, &prepared.id) {
        if !matches_stored(&stored, prepared) {
            return conflict(prepared);
        }
        return idempotent_apply(prepared, &stored);
    }
    commit_replayed(state, prepared, ledger)
}

/// Replay variant of [`apply`] that keeps the ledger outside the draft.
fn apply_replayed(
    state: &mut State,
    command: &Value,
    inputs: &Inputs,
    ledger: &mut ReplayLedger,
    check_stored: bool,
) -> Value {
    let raw_type = entries(command)
        .and_then(|entries| text(field(entries, "type")))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    if raw_type == "setNotes" {
        let prepared = match prepare(command, inputs) {
            Ok(prepared) => prepared,
            Err(failure) => return command_rejection(command, &failure),
        };
        return apply_prepared_replayed(state, &prepared, ledger, check_stored);
    }
    let prepared = match prepare_envelope(command, inputs) {
        Ok(prepared) => prepared,
        Err(failure) => return command_rejection(command, &failure),
    };
    if let Some(errors) = unsupported_state(state) {
        return unsupported(&prepared, errors);
    }
    if let Some(effect_ids) = cycle_precondition(state) {
        return cyclic(&prepared, effect_ids);
    }
    if let Err(failure) = validate_payload(&prepared) {
        return command_rejection(command, &failure);
    }
    if check_stored && let Some(stored) = stored_in_ledger(ledger, &prepared.id) {
        if !matches_stored(&stored, &prepared) {
            return conflict(&prepared);
        }
        return idempotent_apply(&prepared, &stored);
    }
    commit_replayed(state, &prepared, ledger)
}

fn commit_replayed(
    state: &mut State,
    prepared: &PreparedCommand,
    ledger: &mut ReplayLedger,
) -> Value {
    if ledger.applied.len() >= MAX_APPLIED_ENTRIES {
        return applied_limit(prepared);
    }
    let fits = |draft: &State| {
        if prepared.spec.reset_history {
            draft_fits(draft)
        } else {
            ledger.draft_fits(draft)
        }
    };
    let draft = match run_draft(state, prepared, &fits) {
        Ok(draft) => draft,
        Err(outcome) => return outcome_response(prepared, outcome),
    };
    let Draft {
        state: candidate,
        result,
        follow_up,
        events,
        changes,
    } = draft;
    let response = object(vec![
        ("status", string("allowed")),
        ("id", Value::String(prepared.id.clone())),
        ("type", string(prepared.type_name)),
        ("at", Value::String(prepared.at_iso.clone())),
        ("result", result),
        ("followUp", follow_up.clone()),
        ("events", Value::Array(events)),
        ("changes", changes),
        ("undoable", Value::Bool(prepared.spec.undoable)),
        ("resetHistory", Value::Bool(prepared.spec.reset_history)),
    ]);
    let applied = applied_record(prepared, &follow_up);
    if prepared.spec.reset_history {
        let mut next = ReplayLedger::for_reset(&candidate);
        let _ = next.push_applied(prepared.id.clone(), applied);
        next.refresh_base_applied();
        if let Some(reason) = next.state_error(&candidate) {
            return limit_response(prepared, reason);
        }
        if let Some(reason) = next.response_error(&response, &candidate) {
            return limit_response(prepared, reason);
        }
        next.known = std::mem::take(&mut ledger.known);
        *ledger = next;
        *state = candidate;
        state.set("journal", ledger.journal_value());
        return response;
    }
    let base_undo = if matches!(ledger.base, Value::Null) {
        let undo = (ledger.base.clone(), ledger.base_shape, ledger.base_len);
        let mut base = ledger.assemble(state);
        base.set("applied", Value::Object(ledger.applied.clone()));
        base.remove("journal");
        ledger.set_base(base.to_value());
        Some(undo)
    } else {
        None
    };
    let applied_undo = ledger.push_applied(prepared.id.clone(), applied);
    let coalesce = ledger.should_coalesce(prepared);
    let entries_undo = ledger.push_journal(journal_record(prepared), coalesce);
    if let Some(reason) = ledger.state_error(&candidate) {
        if let Some((base, base_shape, base_len)) = &base_undo {
            ledger.base = base.clone();
            ledger.base_shape = *base_shape;
            ledger.base_len = *base_len;
        }
        ledger.undo_journal(entries_undo);
        ledger.undo_applied(applied_undo);
        return limit_response(prepared, reason);
    }
    if let Some(reason) = ledger.response_error(&response, &candidate) {
        if let Some((base, base_shape, base_len)) = &base_undo {
            ledger.base = base.clone();
            ledger.base_shape = *base_shape;
            ledger.base_len = *base_len;
        }
        ledger.undo_journal(entries_undo);
        ledger.undo_applied(applied_undo);
        return limit_response(prepared, reason);
    }
    *state = candidate;
    response
}

fn commit_prepared(state: &mut State, prepared: &PreparedCommand) -> Value {
    let applied = state
        .get("applied")
        .and_then(entries)
        .map_or(0, |applied| applied.len());
    if applied >= MAX_APPLIED_ENTRIES {
        return applied_limit(prepared);
    }
    let draft = match run_draft(state, prepared, &draft_fits) {
        Ok(draft) => draft,
        Err(outcome) => return outcome_response(prepared, outcome),
    };
    let base = if !matches!(journal_base(state), Some(value) if !matches!(value, Value::Null)) {
        let mut base = state.clone();
        let applied = match base.get("applied") {
            Some(value @ Value::Object(_)) => value.clone(),
            _ => object(Vec::new()),
        };
        base.set("applied", applied);
        base.remove("journal");
        Some(base)
    } else {
        None
    };
    let follow_up = draft.follow_up.clone();
    let mut candidate = draft.state;
    record_applied(&mut candidate, prepared, &follow_up);
    record_journal(&mut candidate, prepared, base);
    let (state_len, state_shape) = match state_budget(&candidate) {
        Ok(measured) => measured,
        Err(reason) => return limit_response(prepared, reason),
    };
    let response = object(vec![
        ("status", string("allowed")),
        ("id", Value::String(prepared.id.clone())),
        ("type", string(prepared.type_name)),
        ("at", Value::String(prepared.at_iso.clone())),
        ("result", draft.result),
        ("followUp", follow_up),
        ("events", Value::Array(draft.events)),
        ("changes", draft.changes),
        ("undoable", Value::Bool(prepared.spec.undoable)),
        ("resetHistory", Value::Bool(prepared.spec.reset_history)),
    ]);
    if let Some(reason) = response_budget(&response, state_len, state_shape) {
        return limit_response(prepared, reason);
    }
    *state = candidate;
    response
}

fn limit_response(prepared: &PreparedCommand, reason: String) -> Value {
    object(vec![
        ("status", string("rejected")),
        ("id", Value::String(prepared.id.clone())),
        ("type", string(prepared.type_name)),
        ("reason", Value::String(Wtf16::from_utf8(&reason))),
        ("errorCode", string("limit")),
        ("errors", Value::Null),
    ])
}

fn state_budget(state: &State) -> Result<(usize, ValueShape), String> {
    let json = state.to_json();
    if json.len() > MAX_FINAL_STATE_BYTES {
        return Err(format!(
            "Final state exceeds the {MAX_FINAL_STATE_BYTES}-byte limit; the command was not committed."
        ));
    }
    let shape = state
        .value()
        .check_limits(&Limits::default())
        .map_err(|error| format!("Final state violates the accepted parser limits: {error}"))?;
    Ok((json.len(), shape))
}

fn final_state_json_error(state: &State) -> Option<String> {
    state_budget(state).err()
}

/// Checks one complete response value, without composing a state envelope.
fn response_json_error(response: &Value) -> Option<String> {
    let json = response.to_wire();
    if json.len() > MAX_RESPONSE_BYTES {
        return Some(format!(
            "Response exceeds the {MAX_RESPONSE_BYTES}-byte limit; the command was not committed."
        ));
    }
    if let Err(error) = response.check_limits(&Limits::default()) {
        return Some(format!(
            "Response violates the accepted parser limits: {error}"
        ));
    }
    None
}

fn response_budget(response: &Value, state_len: usize, state_shape: ValueShape) -> Option<String> {
    let limits = Limits::default();
    let size = response.to_wire().len() + state_len + 20;
    if size > MAX_RESPONSE_BYTES {
        return Some(format!(
            "Response exceeds the {MAX_RESPONSE_BYTES}-byte limit; the command was not committed."
        ));
    }
    let response_shape = match response.check_limits(&limits) {
        Ok(shape) => shape,
        Err(error) => {
            return Some(format!(
                "Response violates the accepted parser limits: {error}"
            ));
        }
    };
    let nodes = response_shape.nodes + state_shape.nodes + 1;
    if nodes > limits.max_nodes {
        return Some(format!(
            "Response violates the accepted parser limits: {}",
            WireError::Limit {
                kind: "nodes",
                max: limits.max_nodes,
                actual: nodes
            }
        ));
    }
    let depth = response_shape.max_depth.max(state_shape.max_depth) + 1;
    if depth > limits.max_depth {
        return Some(format!(
            "Response violates the accepted parser limits: {}",
            WireError::Limit {
                kind: "depth",
                max: limits.max_depth,
                actual: depth
            }
        ));
    }
    None
}

enum AppliedUndo {
    Appended { inserted_known: bool },
    Replaced(usize, Value, bool),
}

enum EntriesUndo {
    Appended,
    ReplacedLast(Value),
}

/// Grows the applied ledger and journal beside the gameplay draft during
/// replay, so each command clones and serializes only the gameplay state.
struct ReplayLedger {
    applied: Vec<(Wtf16, Value)>,
    applied_body: usize,
    applied_nodes: usize,
    applied_depth: usize,
    applied_collection: usize,
    entries: Vec<Value>,
    entries_body: usize,
    entries_nodes: usize,
    entries_depth: usize,
    entries_collection: usize,
    base: Value,
    base_shape: ValueShape,
    base_len: usize,
    known: HashSet<Wtf16>,
    applied_ids: HashSet<Wtf16>,
    applied_index: BTreeMap<Wtf16, usize>,
    journal_index: BTreeMap<Wtf16, usize>,
}

impl ReplayLedger {
    fn new(applied: Value, base: Value) -> Self {
        let mut ledger = Self {
            applied: Vec::new(),
            applied_body: 0,
            applied_nodes: 0,
            applied_depth: 0,
            applied_collection: 0,
            entries: Vec::new(),
            entries_body: 0,
            entries_nodes: 0,
            entries_depth: 0,
            entries_collection: 0,
            base_shape: base.shape(),
            base_len: base.to_wire().len(),
            base,
            known: HashSet::new(),
            applied_ids: HashSet::new(),
            applied_index: BTreeMap::new(),
            journal_index: BTreeMap::new(),
        };
        if let Value::Object(list) = applied {
            for (id, entry) in list {
                let _ = ledger.push_applied(id, entry);
            }
        }
        ledger
    }

    fn for_reset(candidate: &State) -> Self {
        let applied = match candidate.get("applied") {
            Some(value @ Value::Object(_)) => value.clone(),
            _ => object(Vec::new()),
        };
        let mut base = candidate.clone();
        base.set("applied", applied.clone());
        base.remove("journal");
        let base = base.to_value();
        let mut ledger = Self {
            applied: Vec::new(),
            applied_body: 0,
            applied_nodes: 0,
            applied_depth: 0,
            applied_collection: 0,
            entries: Vec::new(),
            entries_body: 0,
            entries_nodes: 0,
            entries_depth: 0,
            entries_collection: 0,
            base_shape: base.shape(),
            base_len: base.to_wire().len(),
            base,
            known: HashSet::new(),
            applied_ids: HashSet::new(),
            applied_index: BTreeMap::new(),
            journal_index: BTreeMap::new(),
        };
        if let Value::Object(list) = applied {
            for (id, entry) in list {
                let _ = ledger.push_applied_record(id, entry, false);
            }
        }
        ledger
    }

    fn set_base(&mut self, base: Value) {
        self.base_shape = base.shape();
        self.base_len = base.to_wire().len();
        self.base = base;
    }

    fn refresh_base_applied(&mut self) {
        let mut entries = match self.base.clone() {
            Value::Object(entries) => entries,
            _ => return,
        };
        let applied = Value::Object(self.applied.clone());
        match entries
            .iter_mut()
            .find(|(name, _)| name.to_utf8().as_deref() == Ok("applied"))
        {
            Some((_, slot)) => *slot = applied,
            None => entries.push((field_key("applied"), applied)),
        }
        self.base = Value::Object(entries);
        self.base_shape = self.base.shape();
        self.base_len = self.base.to_wire().len();
    }

    /// Splits a full state into the lean draft and the ledger, preserving the
    /// applied ledger and journal entries. The state is consumed, so opening a
    /// handle copies neither the applied ledger nor the journal.
    pub(crate) fn for_open(mut state: State) -> (State, Self) {
        let applied = match state.get_mut("applied") {
            Some(value @ Value::Object(_)) => std::mem::replace(value, Value::Object(Vec::new())),
            _ => {
                state.set("applied", Value::Object(Vec::new()));
                Value::Object(Vec::new())
            }
        };
        let empty_journal = || {
            object(vec![
                ("base", Value::Null),
                ("entries", Value::Array(Vec::new())),
            ])
        };
        let journal = match state.get_mut("journal") {
            Some(value @ Value::Object(_)) => std::mem::replace(value, empty_journal()),
            _ => {
                state.set("journal", empty_journal());
                empty_journal()
            }
        };
        let mut entries_list = Vec::new();
        let mut base = Value::Null;
        if let Value::Object(fields) = journal {
            for (name, slot) in fields {
                match name.to_utf8().as_deref() {
                    Ok("entries") => {
                        if let Value::Array(list) = slot {
                            entries_list = list;
                        }
                    }
                    Ok("base") => base = slot,
                    _ => {}
                }
            }
        }
        let mut ledger = Self::new(applied, base);
        ledger.entries = entries_list;
        ledger.recompute_entries();
        ledger.journal_index.clear();
        for (index, entry) in ledger.entries.iter().enumerate() {
            if let Some(id) = journal_id(entry) {
                ledger.journal_index.insert(id, index);
            }
        }
        (state, ledger)
    }

    fn push_applied(&mut self, id: Wtf16, entry: Value) -> AppliedUndo {
        self.push_applied_record(id, entry, true)
    }

    fn push_applied_record(&mut self, id: Wtf16, entry: Value, remember: bool) -> AppliedUndo {
        let shape = entry.shape();
        let len = entry.to_wire().len();
        let inserted_known = remember && !self.known.contains(&id);
        if let Some(index) = self.applied.iter().position(|(name, _)| name == &id) {
            self.applied_body = self.applied_body - self.applied[index].1.to_wire().len() + len;
            let old = std::mem::replace(&mut self.applied[index].1, entry);
            self.recompute_applied();
            self.applied_ids.insert(id.clone());
            if remember {
                self.known.insert(id);
            }
            return AppliedUndo::Replaced(index, old, inserted_known);
        }
        let key_len = Value::String(id.clone()).to_wire().len();
        if !self.applied.is_empty() {
            self.applied_body += 1;
        }
        self.applied_body += key_len + 1 + len;
        self.applied_nodes += shape.nodes;
        self.applied_depth = self.applied_depth.max(shape.max_depth);
        self.applied_collection = self.applied_collection.max(shape.max_collection);
        self.applied.push((id.clone(), entry));
        self.applied_index
            .insert(id.clone(), self.applied.len() - 1);
        self.applied_ids.insert(id.clone());
        if remember {
            self.known.insert(id);
        }
        AppliedUndo::Appended { inserted_known }
    }

    fn undo_applied(&mut self, undo: AppliedUndo) {
        match undo {
            AppliedUndo::Appended { inserted_known } => {
                if let Some((id, _)) = self.applied.pop() {
                    self.applied_index.remove(&id);
                    self.applied_ids.remove(&id);
                    if inserted_known {
                        self.known.remove(&id);
                    }
                }
            }
            AppliedUndo::Replaced(index, old, inserted_known) => {
                if let Some(slot) = self.applied.get_mut(index) {
                    slot.1 = old;
                }
                if inserted_known {
                    let id = self.applied[index].0.clone();
                    self.known.remove(&id);
                }
            }
        }
        self.recompute_applied();
    }

    fn recompute_applied(&mut self) {
        self.applied_body = 0;
        self.applied_nodes = 0;
        self.applied_depth = 0;
        self.applied_collection = 0;
        for (index, (_, entry)) in self.applied.iter().enumerate() {
            let shape = entry.shape();
            let key_len = Value::String(self.applied[index].0.clone()).to_wire().len();
            if index > 0 {
                self.applied_body += 1;
            }
            self.applied_body += key_len + 1 + entry.to_wire().len();
            self.applied_nodes += shape.nodes;
            self.applied_depth = self.applied_depth.max(shape.max_depth);
            self.applied_collection = self.applied_collection.max(shape.max_collection);
        }
    }

    fn applied_len(&self) -> usize {
        2 + self.applied_body
    }

    fn applied_shape(&self) -> ValueShape {
        ValueShape {
            nodes: 1 + self.applied_nodes,
            max_depth: if self.applied.is_empty() {
                0
            } else {
                1 + self.applied_depth
            },
            max_collection: self.applied_collection.max(self.applied.len()),
        }
    }

    fn entries_len(&self) -> usize {
        2 + self.entries_body
    }

    fn entries_shape(&self) -> ValueShape {
        ValueShape {
            nodes: 1 + self.entries_nodes,
            max_depth: if self.entries.is_empty() {
                0
            } else {
                1 + self.entries_depth
            },
            max_collection: self.entries_collection.max(self.entries.len()),
        }
    }

    fn journal_len(&self) -> usize {
        20 + self.base_len + self.entries_len()
    }

    fn journal_shape(&self) -> ValueShape {
        let entries = self.entries_shape();
        ValueShape {
            nodes: 1 + self.base_shape.nodes + entries.nodes,
            max_depth: (1 + self.base_shape.max_depth).max(1 + entries.max_depth),
            max_collection: 2
                .max(self.base_shape.max_collection)
                .max(entries.max_collection),
        }
    }

    fn should_coalesce(&self, prepared: &PreparedCommand) -> bool {
        coalesces_with_last(self.entries.last(), prepared)
    }

    fn push_journal(&mut self, entry: Value, coalesce: bool) -> EntriesUndo {
        let shape = entry.shape();
        let len = entry.to_wire().len();
        if coalesce && !self.entries.is_empty() {
            let index = self.entries.len() - 1;
            let (old_len, old_shape) = {
                let last = &self.entries[index];
                (last.to_wire().len(), last.shape())
            };
            let old = std::mem::replace(&mut self.entries[index], entry);
            self.entries_body = self.entries_body - old_len + len;
            if old_shape != shape {
                self.recompute_entries();
            }
            if let Some(old_id) = journal_id(&old)
                && journal_id(&self.entries[index]).as_ref() != Some(&old_id)
            {
                self.journal_index.remove(&old_id);
            }
            if let Some(new_id) = journal_id(&self.entries[index]) {
                self.journal_index.insert(new_id, index);
            }
            return EntriesUndo::ReplacedLast(old);
        }
        if !self.entries.is_empty() {
            self.entries_body += 1;
        }
        self.entries_body += len;
        self.entries_nodes += shape.nodes;
        self.entries_depth = self.entries_depth.max(shape.max_depth);
        self.entries_collection = self.entries_collection.max(shape.max_collection);
        self.entries.push(entry);
        let index = self.entries.len() - 1;
        if let Some(id) = journal_id(&self.entries[index]) {
            self.journal_index.insert(id, index);
        }
        EntriesUndo::Appended
    }

    fn undo_journal(&mut self, undo: EntriesUndo) {
        match undo {
            EntriesUndo::Appended => {
                if let Some(entry) = self.entries.pop()
                    && let Some(id) = journal_id(&entry)
                {
                    self.journal_index.remove(&id);
                }
            }
            EntriesUndo::ReplacedLast(old) => {
                if !self.entries.is_empty() {
                    let index = self.entries.len() - 1;
                    if let Some(id) = journal_id(&self.entries[index]) {
                        self.journal_index.remove(&id);
                    }
                    self.entries[index] = old;
                    if let Some(id) = journal_id(&self.entries[index]) {
                        self.journal_index.insert(id, index);
                    }
                }
            }
        }
        self.recompute_entries();
    }

    fn recompute_entries(&mut self) {
        self.entries_body = 0;
        self.entries_nodes = 0;
        self.entries_depth = 0;
        self.entries_collection = 0;
        for (index, entry) in self.entries.iter().enumerate() {
            let shape = entry.shape();
            if index > 0 {
                self.entries_body += 1;
            }
            self.entries_body += entry.to_wire().len();
            self.entries_nodes += shape.nodes;
            self.entries_depth = self.entries_depth.max(shape.max_depth);
            self.entries_collection = self.entries_collection.max(shape.max_collection);
        }
    }

    fn journal_value(&self) -> Value {
        object(vec![
            ("base", self.base.clone()),
            ("entries", Value::Array(self.entries.clone())),
        ])
    }

    fn write_applied(&self, output: &mut String) {
        grimoria_wire::write_json_object_with(output, &self.applied, |output, _, value| {
            grimoria_wire::write_json_value(output, value);
        });
    }

    fn write_journal(&self, output: &mut String) {
        output.push_str("{\"base\":");
        grimoria_wire::write_json_value(output, &self.base);
        output.push_str(",\"entries\":[");
        for (index, entry) in self.entries.iter().enumerate() {
            if index > 0 {
                output.push(',');
            }
            grimoria_wire::write_json_value(output, entry);
        }
        output.push_str("]}");
    }

    /// Serializes the assembled state without cloning the lean value, the
    /// applied ledger or the journal.
    fn write_state(&self, lean: &State, output: &mut String) {
        let fields = entries(lean.value()).unwrap_or(&[]);
        grimoria_wire::write_json_object_with(output, fields, |output, name, value| {
            match name.to_utf8().as_deref() {
                Ok("applied") => self.write_applied(output),
                Ok("journal") => self.write_journal(output),
                _ => grimoria_wire::write_json_value(output, value),
            }
        });
    }

    fn assemble(&self, lean: &State) -> State {
        let mut full = lean.clone();
        full.set("applied", Value::Object(self.applied.clone()));
        full.set("journal", self.journal_value());
        full
    }

    fn into_state(self, lean: State) -> State {
        let journal = self.journal_value();
        let mut full = lean;
        full.set("applied", Value::Object(self.applied));
        full.set("journal", journal);
        full
    }

    fn composed_len(&self, state: &State) -> usize {
        let total = state.to_json().len();
        let applied = state
            .get("applied")
            .map_or(0, |value| value.to_wire().len());
        let journal = state
            .get("journal")
            .map_or(0, |value| value.to_wire().len());
        total - applied - journal + self.applied_len() + self.journal_len()
    }

    fn composed_len_from_lean(&self, lean_len: usize) -> usize {
        lean_len.saturating_sub(28) + self.applied_len() + self.journal_len()
    }

    fn composed_shape(&self, lean: &State) -> ValueShape {
        let top = entries(lean.value()).unwrap_or(&[]);
        let mut shape = ValueShape {
            nodes: 1,
            max_depth: 0,
            max_collection: top.len(),
        };
        for (name, value) in top {
            let child = match name.to_utf8().as_deref() {
                Ok("applied") => self.applied_shape(),
                Ok("journal") => self.journal_shape(),
                _ => value.shape(),
            };
            shape.nodes += child.nodes;
            shape.max_depth = shape.max_depth.max(1 + child.max_depth);
            shape.max_collection = shape.max_collection.max(child.max_collection);
        }
        shape
    }

    fn limit_error(shape: ValueShape, limits: &Limits) -> Option<WireError> {
        if shape.max_depth > limits.max_depth {
            return Some(WireError::Limit {
                kind: "depth",
                max: limits.max_depth,
                actual: shape.max_depth,
            });
        }
        if shape.nodes > limits.max_nodes {
            return Some(WireError::Limit {
                kind: "nodes",
                max: limits.max_nodes,
                actual: shape.nodes,
            });
        }
        if shape.max_collection > limits.max_collection_entries {
            return Some(WireError::Limit {
                kind: "collection-entries",
                max: limits.max_collection_entries,
                actual: shape.max_collection,
            });
        }
        None
    }

    fn draft_fits(&self, draft: &State) -> bool {
        self.composed_len(draft) <= MAX_STATE_BYTES
    }

    fn state_error(&self, lean: &State) -> Option<String> {
        if self.composed_len(lean) > MAX_FINAL_STATE_BYTES {
            return Some(format!(
                "Final state exceeds the {MAX_FINAL_STATE_BYTES}-byte limit; the command was not committed."
            ));
        }
        let limits = Limits::default();
        Self::limit_error(self.composed_shape(lean), &limits)
            .map(|error| format!("Final state violates the accepted parser limits: {error}"))
    }

    fn response_error(&self, response: &Value, lean: &State) -> Option<String> {
        let limits = Limits::default();
        let size = response.to_wire().len() + self.composed_len(lean) + 20;
        if size > MAX_RESPONSE_BYTES {
            return Some(format!(
                "Response exceeds the {MAX_RESPONSE_BYTES}-byte limit; the command was not committed."
            ));
        }
        let response_shape = response.shape();
        if let Some(error) = Self::limit_error(response_shape, &limits) {
            return Some(format!(
                "Response violates the accepted parser limits: {error}"
            ));
        }
        let state_shape = self.composed_shape(lean);
        if let Some(error) = Self::limit_error(state_shape, &limits) {
            return Some(format!(
                "Response violates the accepted parser limits: {error}"
            ));
        }
        let nodes = response_shape.nodes + state_shape.nodes + 1;
        if nodes > limits.max_nodes {
            return Some(format!(
                "Response violates the accepted parser limits: {}",
                WireError::Limit {
                    kind: "nodes",
                    max: limits.max_nodes,
                    actual: nodes
                }
            ));
        }
        let depth = response_shape.max_depth.max(state_shape.max_depth) + 1;
        if depth > limits.max_depth {
            return Some(format!(
                "Response violates the accepted parser limits: {}",
                WireError::Limit {
                    kind: "depth",
                    max: limits.max_depth,
                    actual: depth
                }
            ));
        }
        let collection = response_shape
            .max_collection
            .max(state_shape.max_collection)
            .max(2);
        if collection > limits.max_collection_entries {
            return Some(format!(
                "Response violates the accepted parser limits: {}",
                WireError::Limit {
                    kind: "collection-entries",
                    max: limits.max_collection_entries,
                    actual: collection
                }
            ));
        }
        None
    }
}

/// Replays a journal made only of `setNotes` entries.
pub fn replay(state: &mut State) -> Value {
    if let Some(errors) = journal_state_errors(state) {
        return journal_error(
            "journal-invalid",
            &errors
                .first()
                .and_then(|error| error.to_utf8().ok())
                .unwrap_or_else(|| "Журнал команд повреждён.".to_string()),
            None,
        );
    }
    let journal = match state.get("journal") {
        Some(Value::Object(_)) => state.get("journal").unwrap().clone(),
        _ => {
            return journal_error(
                "journal-invalid",
                "Журнал команд отсутствует: воспроизведение невозможно.",
                None,
            );
        }
    };
    let journal_entries = entries(&journal).unwrap_or(&[]);
    let base = match field(journal_entries, "base") {
        Some(Value::Null) | None => {
            return journal_error(
                "journal-invalid",
                "Журнал не содержит базового состояния: воспроизведение невозможно.",
                None,
            );
        }
        Some(value) => match State::from_value(value.clone()) {
            Ok(state) => state,
            Err(_) => {
                return journal_error(
                    "journal-invalid",
                    "Журнал не содержит базового состояния: воспроизведение невозможно.",
                    None,
                );
            }
        },
    };
    let list = match field(journal_entries, "entries") {
        Some(Value::Array(entries)) => entries.clone(),
        _ => {
            return journal_error(
                "journal-invalid",
                "Журнал команд отсутствует: воспроизведение невозможно.",
                None,
            );
        }
    };
    if unsupported_state(&base).is_some() {
        return journal_error(
            "journal-invalid",
            "Журнал содержит неподдерживаемое базовое состояние.",
            None,
        );
    }
    if let Some(effect_ids) = cycle_precondition(&base) {
        return journal_cycle_error(effect_ids);
    }
    let base_applied = match base.get("applied") {
        Some(value @ Value::Object(_)) => value.clone(),
        _ => Value::Object(Vec::new()),
    };
    let mut ledger = ReplayLedger::new(base_applied, base.to_value());
    let mut lean = base.clone();
    lean.set("applied", Value::Object(Vec::new()));
    lean.set(
        "journal",
        object(vec![
            ("base", Value::Null),
            ("entries", Value::Array(Vec::new())),
        ]),
    );
    let mut events = Vec::new();
    for entry in list {
        let entry_entries = entries(&entry).unwrap_or(&[]);
        let entry_id = text(field(entry_entries, "id")).unwrap_or_default();
        let type_name = text(field(entry_entries, "type")).unwrap_or_default();
        let type_text = type_name.to_utf8().unwrap_or_default();
        if command_spec(&type_text).is_none() {
            return journal_error(
                "journal-dependency",
                &format!(
                    "Запись журнала «{}» не воспроизводится: команда вне вертикального среза.",
                    entry_id.to_utf8().unwrap_or_default()
                ),
                Some(entry_id),
            );
        }
        let command = Value::Object(vec![
            (field_key("id"), Value::String(entry_id.clone())),
            (field_key("type"), Value::String(type_name)),
            (
                field_key("payload"),
                field(entry_entries, "payload")
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
            (
                field_key("at"),
                field(entry_entries, "at").cloned().unwrap_or(Value::Null),
            ),
            (
                field_key("rulesetVersion"),
                field(entry_entries, "rulesetVersion")
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
        ]);
        let inputs = Inputs {
            timestamp: Wtf16::from_utf8(""),
            seed: Wtf16::from_utf8(""),
            id: entry_id.clone(),
        };
        let result = if ledger.known.contains(&entry_id) && ledger.applied_ids.contains(&entry_id) {
            let mut full = ledger.assemble(&lean);
            apply(&mut full, &command, &inputs)
        } else {
            apply_replayed(&mut lean, &command, &inputs, &mut ledger, false)
        };
        if result_status(&result) != Some("allowed".to_string()) {
            let reason = text(field(entries(&result).unwrap_or(&[]), "reason"))
                .and_then(|reason| reason.to_utf8().ok())
                .unwrap_or_else(|| "команда не воспроизводится".to_string());
            return journal_error(
                "journal-dependency",
                &format!(
                    "Запись журнала «{}» не воспроизводится: {reason}",
                    entry_id.to_utf8().unwrap_or_default()
                ),
                Some(entry_id),
            );
        }
        if result_field_bool(&result, "idempotent") == Some(true) {
            return journal_error(
                "journal-dependency",
                &format!(
                    "Запись журнала «{}» уже была применена в базовом состоянии.",
                    entry_id.to_utf8().unwrap_or_default()
                ),
                Some(entry_id),
            );
        }
        if let Some(Value::Array(more)) = field(entries(&result).unwrap_or(&[]), "events") {
            events.extend(more.clone());
        }
        let _ = &inputs.seed;
    }
    let mut current = ledger.into_state(lean);
    place_journal(&mut current);
    if let Some(reason) = final_state_json_error(&current) {
        return journal_error("limit", &reason, None);
    }
    let response = object(vec![
        ("ok", Value::Bool(true)),
        ("state", current.to_value()),
        ("events", Value::Array(events)),
    ]);
    if let Some(reason) = response_json_error(&response) {
        return journal_error("limit", &reason, None);
    }
    *state = current;
    response
}

struct Draft {
    state: State,
    result: Value,
    follow_up: Value,
    events: Vec<Value>,
    changes: Value,
}

fn draft_fits(draft: &State) -> bool {
    draft.to_json().len() <= MAX_STATE_BYTES
}

fn run_draft(
    state: &State,
    prepared: &PreparedCommand,
    fits: &dyn Fn(&State) -> bool,
) -> Result<Draft, CommandOutcome> {
    let lifecycle = if prepared.spec.needs_effect_graph() {
        prepared.spec.lifecycle
    } else {
        crate::lifecycle::invariants_only
    };
    run_draft_with(state, prepared, fits, lifecycle)
}

fn run_draft_with(
    state: &State,
    prepared: &PreparedCommand,
    fits: &dyn Fn(&State) -> bool,
    lifecycle: fn(&State, &State) -> Result<(), crate::lifecycle::LifecycleFailure>,
) -> Result<Draft, CommandOutcome> {
    let mut draft = state.clone();
    let mut context = ExecutionContext::new(
        prepared.id.clone(),
        prepared.at_iso.clone(),
        prepared.ruleset_version.clone(),
        &prepared.fingerprint,
        state,
    );
    let (result, follow_up) =
        match (prepared.spec.apply)(&mut draft, &prepared.payload, &mut context) {
            CommandOutcome::Allowed { result, follow_up } => (result, follow_up),
            refused => return Err(refused),
        };
    if let Err(failure) = lifecycle(state, &draft) {
        return Err(CommandOutcome::Rejected {
            reason: failure.reason,
            error_code: Some(failure.error_code),
            errors: Value::Array(failure.errors.into_iter().map(Value::String).collect()),
        });
    }
    let events = (prepared.spec.events)(state, &draft, prepared);
    let changes = summarize(state, &draft, &events);
    if !fits(&draft) {
        return Err(CommandOutcome::Rejected {
            reason: "State size exceeds the accepted limit.".to_string(),
            error_code: Some("limit"),
            errors: Value::Null,
        });
    }
    Ok(Draft {
        state: draft,
        result,
        follow_up,
        events,
        changes,
    })
}

fn apply_set_notes(
    state: &mut State,
    payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    state.set_notes(&prepared_notes(payload));
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true))]),
        follow_up: Value::Null,
    }
}

fn prepared_notes(payload: &Value) -> Wtf16 {
    let fields = entries(payload).unwrap_or(&[]);
    text(field(fields, "notes")).unwrap_or_default()
}

struct Stored {
    fingerprint: Option<Wtf16>,
    identity: Option<Wtf16>,
    at: Wtf16,
    result: Value,
    follow_up: Value,
    undoable: bool,
}

fn stored_command(state: &State, id: &Wtf16) -> Option<Stored> {
    if let Some(applied) = state.get("applied").and_then(entries) {
        for (name, value) in applied {
            if name == id {
                return Some(stored_from_record(entries(value)?));
            }
        }
    }
    let journal = state.get("journal")?.clone();
    let journal_entries = entries(&journal)?;
    let list = match field(journal_entries, "entries") {
        Some(Value::Array(list)) => list,
        _ => return None,
    };
    for entry in list {
        let fields = entries(entry)?;
        if text(field(fields, "id")).as_ref() == Some(id) {
            return Some(stored_from_record(fields));
        }
    }
    None
}

fn stored_from_record(fields: &[(Wtf16, Value)]) -> Stored {
    Stored {
        fingerprint: text(field(fields, "fingerprint")),
        identity: text(field(fields, "identity")),
        at: text(field(fields, "at")).unwrap_or_default(),
        result: field(fields, "result").cloned().unwrap_or(Value::Null),
        follow_up: field(fields, "followUp").cloned().unwrap_or(Value::Null),
        undoable: !matches!(field(fields, "undoable"), Some(Value::Bool(false))),
    }
}

fn stored_in_ledger(ledger: &ReplayLedger, id: &Wtf16) -> Option<Stored> {
    if let Some(index) = ledger.applied_index.get(id) {
        return Some(stored_from_record(entries(&ledger.applied[*index].1)?));
    }
    let index = *ledger.journal_index.get(id)?;
    Some(stored_from_record(entries(&ledger.entries[index])?))
}

fn journal_id(entry: &Value) -> Option<Wtf16> {
    text(field(entries(entry)?, "id"))
}

fn matches_stored(stored: &Stored, prepared: &PreparedCommand) -> bool {
    if let Some(identity) = &stored.identity {
        return identity == &prepared.identity;
    }
    if let Some(fingerprint) = &stored.fingerprint {
        return fingerprint == &prepared.fingerprint;
    }
    false
}

fn journal_base(state: &State) -> Option<&Value> {
    field(entries(state.get("journal")?)?, "base")
}

fn applied_record(prepared: &PreparedCommand, follow_up: &Value) -> Value {
    object(vec![
        ("type", string(prepared.type_name)),
        ("at", Value::String(prepared.at_iso.clone())),
        (
            "rulesetVersion",
            Value::String(prepared.ruleset_version.clone()),
        ),
        ("identity", Value::String(prepared.identity.clone())),
        ("followUp", follow_up.clone()),
        ("result", Value::Null),
        ("undoable", Value::Bool(prepared.spec.undoable)),
    ])
}

fn journal_record(prepared: &PreparedCommand) -> Value {
    object(vec![
        ("id", Value::String(prepared.id.clone())),
        ("type", string(prepared.type_name)),
        ("payload", prepared.payload.clone()),
        ("at", Value::String(prepared.at_iso.clone())),
        (
            "rulesetVersion",
            Value::String(prepared.ruleset_version.clone()),
        ),
        ("fingerprint", Value::String(prepared.fingerprint.clone())),
        ("undoable", Value::Bool(prepared.spec.undoable)),
    ])
}

fn coalesces_with_last(list_last: Option<&Value>, prepared: &PreparedCommand) -> bool {
    list_last.is_some_and(|last| {
        let fields = entries(last).unwrap_or(&[]);
        text(field(fields, "type")) == Some(Wtf16::from_utf8(prepared.type_name))
            && matches!(field(fields, "undoable"), Some(Value::Bool(false)))
            && !prepared.spec.undoable
    })
}

fn record_applied(state: &mut State, prepared: &PreparedCommand, follow_up: &Value) {
    let entry = applied_record(prepared, follow_up);
    if !matches!(state.get("applied"), Some(Value::Object(_))) {
        state.set("applied", Value::Object(Vec::new()));
    }
    let Some(Value::Object(applied)) = state.get_mut("applied") else {
        unreachable!("applied is an object");
    };
    if let Some((_, slot)) = applied.iter_mut().find(|(name, _)| name == &prepared.id) {
        *slot = entry;
    } else {
        applied.push((prepared.id.clone(), entry));
    }
}

fn record_journal(state: &mut State, prepared: &PreparedCommand, base: Option<State>) {
    if prepared.spec.reset_history {
        let mut reset_base = state.clone();
        reset_base.remove("journal");
        state.set(
            "journal",
            object(vec![
                ("base", reset_base.to_value()),
                ("entries", Value::Array(Vec::new())),
            ]),
        );
        return;
    }
    if !matches!(state.get("journal"), Some(Value::Object(_))) {
        state.set("journal", Value::Object(Vec::new()));
    }
    let missing_base = state
        .get("journal")
        .and_then(entries)
        .is_none_or(|journal| matches!(field(journal, "base"), None | Some(Value::Null)));
    if let (true, Some(base)) = (missing_base, base) {
        let base = base.to_value();
        let Some(Value::Object(journal)) = state.get_mut("journal") else {
            unreachable!("journal is an object");
        };
        if let Some((_, slot)) = journal
            .iter_mut()
            .find(|(name, _)| name.to_utf8().as_deref() == Ok("base"))
        {
            *slot = base;
        } else {
            journal.push((field_key("base"), base));
        }
    }
    let Some(Value::Object(journal)) = state.get_mut("journal") else {
        unreachable!("journal is an object");
    };
    let list_slot = match journal
        .iter()
        .position(|(name, _)| name.to_utf8().as_deref() == Ok("entries"))
    {
        Some(index) => index,
        None => {
            journal.push((field_key("entries"), Value::Array(Vec::new())));
            journal.len() - 1
        }
    };
    if !matches!(journal[list_slot].1, Value::Array(_)) {
        journal[list_slot].1 = Value::Array(Vec::new());
    }
    let Value::Array(list) = &mut journal[list_slot].1 else {
        unreachable!("journal entries is an array");
    };
    let entry = journal_record(prepared);
    let coalesce = coalesces_with_last(list.last(), prepared);
    if coalesce {
        *list.last_mut().unwrap() = entry;
    } else {
        list.push(entry);
    }
}

fn set_notes_events(before: &State, after: &State, prepared: &PreparedCommand) -> Vec<Value> {
    let after_value = Value::String(after.notes());
    if before.get("notes") == Some(&after_value) {
        return Vec::new();
    }
    let mut event_id = prepared.id.clone();
    event_id.push_unit(u16::from(b':'));
    event_id.push_unit(u16::from(b'1'));
    vec![object(vec![
        ("id", Value::String(event_id)),
        ("type", string("notes.changed")),
        ("commandId", Value::String(prepared.id.clone())),
        ("commandType", string(prepared.type_name)),
        ("at", Value::String(prepared.at_iso.clone())),
        (
            "phase",
            Value::String(before.string("phase").unwrap_or_default()),
        ),
        (
            "payload",
            object(vec![("notes", Value::String(after.notes()))]),
        ),
    ])]
}

fn array_of<'a>(state: &'a State, path: &[&str]) -> &'a [Value] {
    let mut current = state.value();
    for name in path {
        let Some(fields) = entries(current) else {
            return &[];
        };
        let Some(next) = field(fields, name) else {
            return &[];
        };
        current = next;
    }
    match current {
        Value::Array(items) => items,
        _ => &[],
    }
}

fn ids_of(items: &[Value], name: &str) -> Vec<Wtf16> {
    items
        .iter()
        .filter_map(|item| entries(item).and_then(|fields| text(field(fields, name))))
        .collect()
}

fn summarize(before: &State, after: &State, events: &[Value]) -> Value {
    let before_death_ids = ids_of(array_of(before, &["deaths"]), "id");
    let deaths: Vec<Value> = array_of(after, &["deaths"])
        .iter()
        .filter(|death| {
            entries(death)
                .and_then(|fields| text(field(fields, "id")))
                .is_none_or(|id| !before_death_ids.contains(&id))
        })
        .filter_map(|death| {
            entries(death)
                .and_then(|fields| field(fields, "playerId"))
                .cloned()
        })
        .collect();

    let before_phase = before.string("phase").unwrap_or_default();
    let after_phase = after.string("phase").unwrap_or_default();
    let phase = if before_phase != after_phase {
        object(vec![
            ("from", Value::String(before_phase)),
            ("to", Value::String(after_phase)),
        ])
    } else {
        Value::Null
    };

    let winner = after
        .get("winner")
        .filter(|value| !matches!(value, Value::Null))
        .map(winner_value)
        .unwrap_or(Value::Null);

    let before_effect_ids = ids_of(array_of(before, &["effects"]), "id");
    let added: Vec<Value> = array_of(after, &["effects"])
        .iter()
        .filter(|effect| {
            entries(effect)
                .and_then(|fields| text(field(fields, "id")))
                .is_none_or(|id| !before_effect_ids.contains(&id))
        })
        .filter_map(|effect| entries(effect).and_then(|fields| text(field(fields, "id"))))
        .map(Value::String)
        .collect();
    let deactivated: Vec<Value> = array_of(after, &["effects"])
        .iter()
        .filter(|effect| {
            let Some(fields) = entries(effect) else {
                return false;
            };
            matches!(field(fields, "active"), Some(Value::Bool(false)))
                && entries(effect)
                    .and_then(|fields| text(field(fields, "id")))
                    .is_some_and(|id| {
                        array_of(before, &["effects"]).iter().any(|old| {
                            entries(old).is_some_and(|old_fields| {
                                text(field(old_fields, "id")).as_ref() == Some(&id)
                                    && !matches!(
                                        field(old_fields, "active"),
                                        Some(Value::Bool(false))
                                    )
                            })
                        })
                    })
        })
        .filter_map(|effect| entries(effect).and_then(|fields| text(field(fields, "id"))))
        .map(Value::String)
        .collect();

    let before_queue = array_of(before, &["night", "queue"]);
    let after_queue = array_of(after, &["night", "queue"]);
    let keys_of = |items: &[Value]| -> Vec<Wtf16> { ids_of(items, "key") };
    let before_keys = keys_of(before_queue);
    let step_keys = |filter: &dyn Fn(&Value) -> bool| -> Vec<Value> {
        after_queue
            .iter()
            .filter(|step| filter(step))
            .filter_map(|step| entries(step).and_then(|fields| text(field(fields, "key"))))
            .map(Value::String)
            .collect()
    };
    let added_steps = step_keys(&|step| {
        entries(step)
            .and_then(|fields| text(field(fields, "key")))
            .is_none_or(|key| !before_keys.contains(&key))
    });
    let completed = step_keys(&|step| {
        let Some(fields) = entries(step) else {
            return false;
        };
        matches!(field(fields, "done"), Some(Value::Bool(true)))
            && !matches!(field(fields, "skipped"), Some(Value::Bool(true)))
            && entries(step)
                .and_then(|fields| text(field(fields, "key")))
                .is_some_and(|key| {
                    !before_queue.iter().any(|old| {
                        entries(old).is_some_and(|old_fields| {
                            text(field(old_fields, "key")).as_ref() == Some(&key)
                                && matches!(field(old_fields, "done"), Some(Value::Bool(true)))
                        })
                    })
                })
    });
    let skipped = step_keys(&|step| {
        let Some(fields) = entries(step) else {
            return false;
        };
        matches!(field(fields, "skipped"), Some(Value::Bool(true)))
            && entries(step)
                .and_then(|fields| text(field(fields, "key")))
                .is_some_and(|key| {
                    !before_queue.iter().any(|old| {
                        entries(old).is_some_and(|old_fields| {
                            text(field(old_fields, "key")).as_ref() == Some(&key)
                                && matches!(field(old_fields, "skipped"), Some(Value::Bool(true)))
                        })
                    })
                })
    });

    object(vec![
        ("events", Value::Number(events.len() as f64)),
        ("deaths", Value::Array(deaths)),
        ("phase", phase),
        ("winner", winner),
        (
            "effects",
            object(vec![
                ("added", Value::Array(added)),
                ("deactivated", Value::Array(deactivated)),
            ]),
        ),
        (
            "queue",
            object(vec![
                ("added", Value::Array(added_steps)),
                ("completed", Value::Array(completed)),
                ("skipped", Value::Array(skipped)),
            ]),
        ),
    ])
}

fn future_of(state: &State, follow_up: &Value) -> Value {
    let queue = match state
        .get("night")
        .and_then(entries)
        .and_then(|e| field(e, "queue"))
    {
        Some(Value::Array(queue)) => queue.clone(),
        _ => Vec::new(),
    };
    let effects = match state.get("effects") {
        Some(Value::Array(effects)) => effects.clone(),
        _ => Vec::new(),
    };
    let pending = queue
        .iter()
        .filter(|step| {
            let fields = entries(step).unwrap_or(&[]);
            !matches!(field(fields, "done"), Some(Value::Bool(true)))
                && !matches!(field(fields, "skipped"), Some(Value::Bool(true)))
        })
        .map(|step| {
            let fields = entries(step).unwrap_or(&[]);
            object(vec![
                ("key", field(fields, "key").cloned().unwrap_or(Value::Null)),
                ("roleId", nullable_text(field(fields, "roleId"))),
                ("system", nullable_text(field(fields, "system"))),
                ("actorId", nullable_text(field(fields, "actorId"))),
            ])
        })
        .collect();
    let active_effects: Vec<&Value> = effects
        .iter()
        .filter(|effect| {
            let fields = entries(effect).unwrap_or(&[]);
            !matches!(field(fields, "active"), Some(Value::Bool(false)))
        })
        .collect();
    let active: Vec<Value> = active_effects
        .iter()
        .map(|effect| active_effect_value(effect))
        .collect();
    let delayed: Vec<Value> = active_effects
        .iter()
        .filter(|effect| {
            let fields = entries(effect).unwrap_or(&[]);
            matches!(field(fields, "expires"), Some(value) if !matches!(value, Value::Null))
                || matches!(field(fields, "resolve"), Some(value) if !matches!(value, Value::Null))
        })
        .map(|effect| delayed_effect_value(effect))
        .collect();
    let pending_inheritance = queue
        .iter()
        .find(|step| {
            let fields = entries(step).unwrap_or(&[]);
            field(fields, "pending")
                .and_then(entries)
                .is_some_and(|pending| {
                    text(field(pending, "kind")) == Some(Wtf16::from_utf8("demon-inheritance"))
                })
        })
        .cloned()
        .unwrap_or(Value::Null);
    object(vec![
        (
            "phase",
            Value::String(state.string("phase").unwrap_or_default()),
        ),
        (
            "winner",
            state
                .get("winner")
                .filter(|value| !matches!(value, Value::Null))
                .map(winner_value)
                .unwrap_or(Value::Null),
        ),
        ("followUp", follow_up.clone()),
        ("pendingSteps", Value::Array(pending)),
        ("activeEffects", Value::Array(active)),
        ("delayedEffects", Value::Array(delayed)),
        ("pendingInheritance", pending_inheritance),
    ])
}

fn active_effect_value(effect: &Value) -> Value {
    let fields = entries(effect).unwrap_or(&[]);
    let mut values = Vec::new();
    for name in ["id", "kind", "sourceId", "targetId"] {
        if let Some(value) = field(fields, name) {
            values.push((name, value.clone()));
        }
    }
    for name in ["expires", "resolve", "suspended"] {
        values.push((name, field(fields, name).cloned().unwrap_or(Value::Null)));
    }
    values.push((
        "resumeOnHealthy",
        Value::Bool(matches!(
            field(fields, "resumeOnHealthy"),
            Some(Value::Bool(true))
        )),
    ));
    object(values)
}

fn delayed_effect_value(effect: &Value) -> Value {
    let fields = entries(effect).unwrap_or(&[]);
    let mut values = Vec::new();
    for name in ["id", "kind", "targetId"] {
        if let Some(value) = field(fields, name) {
            values.push((name, value.clone()));
        }
    }
    for name in ["expires", "resolve", "suspended"] {
        values.push((name, field(fields, name).cloned().unwrap_or(Value::Null)));
    }
    values.push((
        "resumeOnHealthy",
        Value::Bool(matches!(
            field(fields, "resumeOnHealthy"),
            Some(Value::Bool(true))
        )),
    ));
    object(values)
}

fn winner_value(winner: &Value) -> Value {
    let fields = entries(winner).unwrap_or(&[]);
    let mut result = Vec::new();
    if let Some(team) = field(fields, "team") {
        result.push((field_key("team"), team.clone()));
    }
    if let Some(reason) = field(fields, "reason") {
        result.push((field_key("reason"), reason.clone()));
    }
    Value::Object(result)
}

fn nullable_text(value: Option<&Value>) -> Value {
    match value {
        Some(Value::String(text)) => Value::String(text.clone()),
        _ => Value::Null,
    }
}

fn supported_version(version: &Wtf16) -> bool {
    version
        .to_utf8()
        .ok()
        .is_some_and(|version| crate::rulesets::RulesetVersion::parse(&version).is_some())
}

fn valid_identity(value: &Value) -> bool {
    match value {
        Value::String(text) => text.to_utf8().is_ok_and(|text| {
            text.len() == 32 && text.bytes().all(|byte| byte.is_ascii_hexdigit())
        }),
        _ => false,
    }
}

fn safe_identifier(value: &Wtf16) -> String {
    value
        .to_utf8()
        .ok()
        .filter(|text| {
            text.len() <= 32 && text.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
        .unwrap_or_else(|| "?".to_string())
}

fn is_blank(value: &Wtf16) -> bool {
    value.to_utf8().is_ok_and(|text| text.trim().is_empty())
}

/// Host-boundary ISO parser: date-only, full date-time with `Z` or a numeric
/// offset, optional seconds and fraction, and `24:00`. Timezone-less input is
/// rejected so the result never depends on the ambient host zone.
fn normalize_timestamp(value: &Wtf16) -> Option<Wtf16> {
    let text = value.to_utf8().ok()?;
    let bytes = text.as_bytes();
    if bytes.len() < 10 {
        return None;
    }
    let year = digits(bytes, 0, 4)?;
    if bytes.get(4) != Some(&b'-') || bytes.get(7) != Some(&b'-') {
        return None;
    }
    let month = digits(bytes, 5, 2)?;
    let day = digits(bytes, 8, 2)?;
    if !(1..=12).contains(&month) || day == 0 || day > days_in_month(year, month) {
        return None;
    }
    let mut index = 10;
    let (mut hour, mut minute, mut second, mut millis) = (0i64, 0i64, 0i64, 0i64);
    let mut offset_minutes = 0i64;
    if index < bytes.len() {
        if !matches!(bytes[index], b'T' | b't' | b' ') {
            return None;
        }
        index += 1;
        hour = digits(bytes, index, 2)?;
        index += 2;
        if bytes.get(index) != Some(&b':') {
            return None;
        }
        index += 1;
        minute = digits(bytes, index, 2)?;
        index += 2;
        if bytes.get(index) == Some(&b':') {
            index += 1;
            second = digits(bytes, index, 2)?;
            index += 2;
            if bytes.get(index) == Some(&b'.') {
                index += 1;
                let start = index;
                while matches!(bytes.get(index), Some(b'0'..=b'9')) {
                    index += 1;
                }
                if index == start {
                    return None;
                }
                let fraction = &text[start..index];
                let padded = format!("{fraction:0<3}");
                millis = padded[..3].parse().ok()?;
            }
        }
        match bytes.get(index) {
            Some(b'Z' | b'z') => index += 1,
            Some(b'+' | b'-') => {
                let sign = if bytes[index] == b'+' { 1 } else { -1 };
                index += 1;
                let offset_hour = digits(bytes, index, 2)?;
                index += 2;
                if bytes.get(index) == Some(&b':') {
                    index += 1;
                }
                let offset_minute = digits(bytes, index, 2)?;
                index += 2;
                if offset_hour > 23 || offset_minute > 59 {
                    return None;
                }
                offset_minutes = sign * (offset_hour * 60 + offset_minute);
            }
            _ => return None,
        }
    }
    if index != bytes.len()
        || hour > 24
        || minute > 59
        || second > 59
        || (hour == 24 && (minute != 0 || second != 0 || millis != 0))
    {
        return None;
    }
    let days = days_from_civil(year, month, day);
    let epoch_ms = days * 86_400_000 + hour * 3_600_000 + minute * 60_000 + second * 1000 + millis
        - offset_minutes * 60_000;
    Some(Wtf16::from_utf8(&format_utc(epoch_ms)))
}

fn digits(bytes: &[u8], start: usize, length: usize) -> Option<i64> {
    let slice = bytes.get(start..start + length)?;
    if !slice.iter().all(u8::is_ascii_digit) {
        return None;
    }
    Some(
        slice
            .iter()
            .fold(0i64, |value, byte| value * 10 + i64::from(byte - b'0')),
    )
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        _ => 0,
    }
}

// Howard Hinnant's civil-date conversion, using days since 1970-01-01.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let month_index = (month + 9) % 12;
    let day_of_year = (153 * month_index + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn format_utc(epoch_ms: i64) -> String {
    let days = epoch_ms.div_euclid(86_400_000);
    let millis_of_day = epoch_ms.rem_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    let hour = millis_of_day / 3_600_000;
    let minute = (millis_of_day % 3_600_000) / 60_000;
    let second = (millis_of_day % 60_000) / 1000;
    let millis = millis_of_day % 1000;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let era = if days >= 0 { days } else { days - 146_096 } / 146_097;
    let day_of_era = days - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    if month <= 2 {
        year += 1;
    }
    (year, month, day)
}

fn identity_of(fingerprint: &Wtf16) -> String {
    let mut result = String::new();
    let text = fingerprint.to_utf8().unwrap_or_default();
    for salt in 0..4 {
        let mut hash = 2166136261u32;
        for unit in format!("{salt}|{text}").encode_utf16() {
            hash ^= u32::from(unit);
            hash = hash.wrapping_mul(16777619);
        }
        result.push_str(&format!("{hash:08x}"));
    }
    result
}

fn outcome_response(prepared: &PreparedCommand, outcome: CommandOutcome) -> Value {
    match outcome {
        CommandOutcome::Rejected {
            reason,
            error_code,
            errors,
        } => object(vec![
            ("status", string("rejected")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("reason", Value::String(Wtf16::from_utf8(&reason))),
            ("errorCode", nullable_error_code(error_code)),
            ("errors", errors),
        ]),
        CommandOutcome::RequiresStorytellerChoice {
            choice,
            error_code,
            reason,
        } => object(vec![
            ("status", string("requires-storyteller-choice")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("choice", choice),
            ("errorCode", nullable_error_code(error_code)),
            ("reason", Value::String(Wtf16::from_utf8(&reason))),
        ]),
        CommandOutcome::Allowed { .. } => object(vec![
            ("status", string("rejected")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("reason", string("The command returned an invalid outcome.")),
            ("errorCode", string("command-invariants")),
            ("errors", Value::Null),
        ]),
    }
}

fn nullable_error_code(code: Option<&'static str>) -> Value {
    match code {
        Some(code) => string(code),
        None => Value::Null,
    }
}

fn conflict(prepared: &PreparedCommand) -> Value {
    object(vec![
        ("status", string("rejected")),
        ("id", Value::String(prepared.id.clone())),
        ("type", string(prepared.type_name)),
        (
            "reason",
            string("Id команды уже использован для другого действия."),
        ),
        ("errorCode", string("command-id-conflict")),
    ])
}

fn cyclic(prepared: &PreparedCommand, effect_ids: Vec<Wtf16>) -> Value {
    object(vec![
        ("status", string("rejected")),
        ("id", Value::String(prepared.id.clone())),
        ("type", string(prepared.type_name)),
        ("reason", string(crate::lifecycle::CYCLE_REASON)),
        ("errorCode", string(CYCLIC_EFFECT_DEPENDENCY)),
        (
            "errors",
            Value::Array(effect_ids.into_iter().map(Value::String).collect()),
        ),
    ])
}

fn unsupported(prepared: &PreparedCommand, errors: Vec<Wtf16>) -> Value {
    object(vec![
        ("status", string("rejected")),
        ("id", Value::String(prepared.id.clone())),
        ("type", string(prepared.type_name)),
        (
            "reason",
            string("Phase 2 does not support this state surface."),
        ),
        ("errorCode", string("unsupported-state")),
        (
            "errors",
            Value::Array(errors.into_iter().map(Value::String).collect()),
        ),
    ])
}

fn idempotent_response(prepared: &PreparedCommand, stored: Stored) -> Value {
    object(vec![
        ("status", string("allowed")),
        ("id", Value::String(prepared.id.clone())),
        ("type", string(prepared.type_name)),
        ("idempotent", Value::Bool(true)),
        ("at", Value::String(stored.at)),
        ("events", Value::Array(Vec::new())),
        ("result", stored.result),
        ("followUp", stored.follow_up),
        ("undoable", Value::Bool(stored.undoable)),
    ])
}

fn idempotent_apply(prepared: &PreparedCommand, stored: &Stored) -> Value {
    let response = idempotent_response(
        prepared,
        Stored {
            fingerprint: stored.fingerprint.clone(),
            identity: stored.identity.clone(),
            at: stored.at.clone(),
            result: stored.result.clone(),
            follow_up: stored.follow_up.clone(),
            undoable: stored.undoable,
        },
    );
    response_json_error(&response).map_or(response, |reason| limit_response(prepared, reason))
}

fn applied_limit(prepared: &PreparedCommand) -> Value {
    object(vec![
        ("status", string("rejected")),
        ("id", Value::String(prepared.id.clone())),
        ("type", string(prepared.type_name)),
        (
            "reason",
            string("The applied ledger limit is reached; no identity was pruned."),
        ),
        ("errorCode", string("limit")),
        ("errors", Value::Null),
    ])
}

fn structural_state_errors(state: &State) -> Option<Vec<Wtf16>> {
    if let Some(notes) = state.get("notes")
        && !matches!(notes, Value::Null | Value::String(_))
    {
        return Some(vec![Wtf16::from_utf8(
            "state.notes: unsupported type for Phase 2",
        )]);
    }
    if let Some(applied) = state.get("applied") {
        if !matches!(applied, Value::Null | Value::Object(_)) {
            return Some(vec![Wtf16::from_utf8(
                "state.applied: unsupported type for Phase 2",
            )]);
        }
        if let Some(applied_entries) = entries(applied) {
            for (id, record) in applied_entries {
                let Some(fields) = entries(record) else {
                    return Some(vec![Wtf16::from_utf8(&format!(
                        "state.applied.{}: entry must be an object",
                        safe_identifier(id)
                    ))]);
                };
                match field(fields, "type") {
                    Some(Value::String(value)) if !is_blank(value) => {}
                    _ => {
                        return Some(vec![Wtf16::from_utf8(&format!(
                            "state.applied.{}.type: entry type is invalid",
                            safe_identifier(id)
                        ))]);
                    }
                }
                if let Some(error) = ledger_identity_errors(
                    fields,
                    &format!("state.applied.{}", safe_identifier(id)),
                ) {
                    return Some(vec![error]);
                }
                if let Some(at) = field(fields, "at")
                    && !matches!(at, Value::String(value) if !value.as_code_units().is_empty())
                {
                    return Some(vec![Wtf16::from_utf8(&format!(
                        "state.applied.{}.at: entry timestamp is invalid",
                        safe_identifier(id)
                    ))]);
                }
                if let Some(version) = field(fields, "rulesetVersion")
                    && !matches!(version, Value::String(value) if crate::rulesets::RulesetVersion::parse(&value.to_utf8().unwrap_or_default()).is_some())
                {
                    return Some(vec![Wtf16::from_utf8(&format!(
                        "state.applied.{}.rulesetVersion: entry version is invalid",
                        safe_identifier(id)
                    ))]);
                }
                if let Some(undoable) = field(fields, "undoable")
                    && !matches!(undoable, Value::Bool(_))
                {
                    return Some(vec![Wtf16::from_utf8(&format!(
                        "state.applied.{}.undoable: entry flag is invalid",
                        safe_identifier(id)
                    ))]);
                }
            }
        }
    }
    if let Some(players) = state.get("players") {
        let Some(players) = entries(players) else {
            return Some(vec![Wtf16::from_utf8(
                "state.players: unsupported type for Phase 2",
            )]);
        };
        for (name, player) in players {
            let Some(fields) = entries(player) else {
                return Some(vec![Wtf16::from_utf8(&format!(
                    "state.players.{}: unsupported type for Phase 2",
                    safe_identifier(name)
                ))]);
            };
            if let Some(role) = field(fields, "roleId")
                && !matches!(role, Value::Null | Value::String(_))
            {
                return Some(vec![Wtf16::from_utf8(&format!(
                    "state.players.{}.roleId: unsupported type for Phase 2",
                    safe_identifier(name)
                ))]);
            }
        }
    }
    if let Some(Value::Array(effects)) = state.get("effects") {
        let mut identities = std::collections::HashSet::new();
        for (index, effect) in effects.iter().enumerate() {
            let Some(fields) = entries(effect) else {
                return Some(vec![Wtf16::from_utf8(&format!(
                    "state.effects.{index}: effect must be an object"
                ))]);
            };
            let id = match field(fields, "id") {
                Some(Value::String(id)) if !id.as_code_units().is_empty() => id,
                _ => {
                    return Some(vec![Wtf16::from_utf8(&format!(
                        "state.effects.{index}.id: effect identity is invalid"
                    ))]);
                }
            };
            if !identities.insert(id.clone()) {
                return Some(vec![Wtf16::from_utf8(&format!(
                    "state.effects.{index}.id: duplicate effect identity"
                ))]);
            }
        }
    } else if matches!(state.get("effects"), Some(value) if !matches!(value, Value::Array(_))) {
        return Some(vec![Wtf16::from_utf8(
            "state.effects: unsupported for Phase 2",
        )]);
    }
    None
}

fn unsupported_semantics_errors(state: &State) -> Option<Vec<Wtf16>> {
    if !matches!(state.get("effects"), Some(Value::Array(_))) {
        return None;
    }
    let id = crate::effects::deferred_state_effect(state)?;
    Some(vec![
        Wtf16::from_utf8("state.effects: deferred character semantics are unsupported"),
        id,
    ])
}

fn invariant_state_errors(state: &State) -> Vec<Wtf16> {
    crate::invariants::check_invariants(state)
}

/// Structural and unsupported-semantics checks for a direct execution query.
///
/// Invariant checking stays on the command path and in diagnostic inspection.
/// Low-level graph queries must still work on a structurally valid snapshot
/// whose catalog invariants are incomplete.
pub fn query_state_errors(state: &State) -> Option<Vec<Wtf16>> {
    structural_state_errors(state).or_else(|| unsupported_semantics_errors(state))
}

/// Structural, unsupported-semantics and invariant checks for one command.
///
/// The order is historical: structural fields, unsupported effect semantics,
/// then invariants. Diagnostic inspection uses the individual stages instead.
pub fn execution_state_errors(state: &State) -> Option<Vec<Wtf16>> {
    query_state_errors(state)
        .or_else(|| {
            let errors = invariant_state_errors(state);
            (!errors.is_empty()).then_some(errors)
        })
        .or_else(|| graph_unsupported_errors(state))
        .or_else(|| journal_state_errors(state))
}

fn graph_unsupported_errors(state: &State) -> Option<Vec<Wtf16>> {
    match effect_graph(state, state_at(state)) {
        GraphResult::Unsupported { effect_id } => {
            let mut errors = vec![Wtf16::from_utf8(
                "state.effects: unsupported effect identity",
            )];
            errors.push(effect_id);
            Some(errors)
        }
        GraphResult::Ok(_) | GraphResult::Cyclic { .. } => None,
    }
}

fn ledger_identity_errors(fields: &[(Wtf16, Value)], path: &str) -> Option<Wtf16> {
    let fingerprint = match field(fields, "fingerprint") {
        Some(Value::String(value)) if !value.as_code_units().is_empty() => Some(value),
        None => None,
        Some(_) => {
            return Some(Wtf16::from_utf8(&format!(
                "{path}.fingerprint: fingerprint is invalid"
            )));
        }
    };
    let identity = match field(fields, "identity") {
        Some(Value::String(value)) if valid_identity(&Value::String(value.clone())) => Some(value),
        None => None,
        Some(_) => {
            return Some(Wtf16::from_utf8(&format!(
                "{path}.identity: entry identity is invalid"
            )));
        }
    };
    if fingerprint.is_none() && identity.is_none() {
        return Some(Wtf16::from_utf8(&format!(
            "{path}.fingerprint: missing fingerprint or identity"
        )));
    }
    if let (Some(fingerprint), Some(identity)) = (fingerprint, identity)
        && Wtf16::from_utf8(&identity_of(fingerprint)) != *identity
    {
        return Some(Wtf16::from_utf8(&format!(
            "{path}.identity: identity does not match fingerprint"
        )));
    }
    None
}

fn journal_state_errors(state: &State) -> Option<Vec<Wtf16>> {
    let journal = state.get("journal")?;
    let Some(fields) = entries(journal) else {
        return Some(vec![Wtf16::from_utf8(
            "state.journal: journal must be an object",
        )]);
    };
    if let Some(base) = field(fields, "base")
        && !matches!(base, Value::Null | Value::Object(_))
    {
        return Some(vec![Wtf16::from_utf8(
            "state.journal.base: base must be an object or null",
        )]);
    }
    let Some(Value::Array(journal_entries)) = field(fields, "entries") else {
        return Some(vec![Wtf16::from_utf8(
            "state.journal.entries: entries must be an array",
        )]);
    };
    let mut journal_ids = std::collections::HashSet::new();
    for (index, entry) in journal_entries.iter().enumerate() {
        let path = format!("state.journal.entries.{index}");
        let Some(entry_fields) = entries(entry) else {
            return Some(vec![Wtf16::from_utf8(&format!(
                "{path}: entry must be an object"
            ))]);
        };
        let id = match field(entry_fields, "id") {
            Some(Value::String(value)) if !value.as_code_units().is_empty() => value,
            _ => {
                return Some(vec![Wtf16::from_utf8(&format!(
                    "{path}.id: entry id is invalid"
                ))]);
            }
        };
        if !journal_ids.insert(id.clone()) {
            return Some(vec![Wtf16::from_utf8(&format!(
                "{path}.id: duplicate journal command id"
            ))]);
        }
        let type_name = match field(entry_fields, "type") {
            Some(Value::String(value)) if !value.as_code_units().is_empty() => value,
            _ => {
                return Some(vec![Wtf16::from_utf8(&format!(
                    "{path}.type: entry type is invalid"
                ))]);
            }
        };
        let payload = match field(entry_fields, "payload") {
            Some(value @ Value::Object(_)) => value,
            _ => {
                return Some(vec![Wtf16::from_utf8(&format!(
                    "{path}.payload: entry payload must be an object"
                ))]);
            }
        };
        let at = match field(entry_fields, "at") {
            Some(Value::String(value)) if !value.as_code_units().is_empty() => value,
            _ => {
                return Some(vec![Wtf16::from_utf8(&format!(
                    "{path}.at: entry timestamp is invalid"
                ))]);
            }
        };
        let _ = at;
        let version = match field(entry_fields, "rulesetVersion") {
            Some(Value::String(value))
                if crate::rulesets::RulesetVersion::parse(&value.to_utf8().unwrap_or_default())
                    .is_some() =>
            {
                value
            }
            _ => {
                return Some(vec![Wtf16::from_utf8(&format!(
                    "{path}.rulesetVersion: entry version is invalid"
                ))]);
            }
        };
        if let Some(error) = ledger_identity_errors(entry_fields, &path) {
            return Some(vec![error]);
        }
        if let Some(Value::String(fingerprint)) = field(entry_fields, "fingerprint") {
            let canonical = Value::Object(vec![
                (field_key("type"), Value::String(type_name.clone())),
                (field_key("payload"), payload.clone()),
                (field_key("rulesetVersion"), Value::String(version.clone())),
            ])
            .to_legacy_canonical();
            if fingerprint.to_utf8().ok().as_deref() != Some(canonical.as_str()) {
                return Some(vec![Wtf16::from_utf8(&format!(
                    "{path}.fingerprint: fingerprint does not match the command"
                ))]);
            }
            if let Some(applied) = applied_fields(state, id) {
                let stored_fingerprint = text(field(applied, "fingerprint"));
                let stored_identity = text(field(applied, "identity"));
                if let Some(stored) = stored_fingerprint
                    && &stored != fingerprint
                {
                    return Some(vec![Wtf16::from_utf8(&format!(
                        "{path}.fingerprint: applied record fingerprint differs"
                    ))]);
                }
                if let Some(stored) = stored_identity
                    && Wtf16::from_utf8(&identity_of(fingerprint)) != stored
                {
                    return Some(vec![Wtf16::from_utf8(&format!(
                        "{path}.identity: applied identity differs from the journal"
                    ))]);
                }
            }
        } else if let Some(journal_identity) = text(field(entry_fields, "identity"))
            && let Some(applied) = applied_fields(state, id)
        {
            if let Some(stored) = text(field(applied, "fingerprint"))
                && Wtf16::from_utf8(&identity_of(&stored)) != journal_identity
            {
                return Some(vec![Wtf16::from_utf8(&format!(
                    "{path}.identity: applied fingerprint differs from the journal"
                ))]);
            }
            if let Some(stored) = text(field(applied, "identity"))
                && stored != journal_identity
            {
                return Some(vec![Wtf16::from_utf8(&format!(
                    "{path}.identity: applied identity differs from the journal"
                ))]);
            }
        }
    }
    None
}

fn applied_fields<'a>(state: &'a State, id: &Wtf16) -> Option<&'a [(Wtf16, Value)]> {
    state
        .get("applied")
        .and_then(entries)?
        .iter()
        .find(|(name, _)| name == id)
        .and_then(|(_, value)| entries(value))
}

fn unsupported_state(state: &State) -> Option<Vec<Wtf16>> {
    execution_state_errors(state)
}

fn cycle_precondition(state: &State) -> Option<Vec<Wtf16>> {
    match effect_graph(state, state_at(state)) {
        GraphResult::Cyclic { effect_ids } => Some(effect_ids),
        GraphResult::Ok(_) | GraphResult::Unsupported { .. } => None,
    }
}

/// Returns the exact `prepareCommand` result as JSON.
pub fn prepare_response(command_json: &str, inputs_json: &str) -> String {
    let inputs = match Inputs::parse(inputs_json) {
        Ok(inputs) => inputs,
        Err(error) => return error.to_failure_json(),
    };
    let command = match Value::parse(command_json) {
        Ok(command) => command,
        Err(error) => return error.to_failure_json(),
    };
    match prepare(&command, &inputs) {
        Ok(prepared) => object(vec![
            ("ok", Value::Bool(true)),
            (
                "command",
                object(vec![
                    ("id", Value::String(prepared.id)),
                    ("type", string("setNotes")),
                    ("payload", prepared.payload),
                    ("at", Value::String(prepared.at)),
                    ("rulesetVersion", Value::String(prepared.ruleset_version)),
                    ("fingerprint", Value::String(prepared.fingerprint)),
                ]),
            ),
        ])
        .to_wire(),
        Err(failure) => failure.to_value().to_wire(),
    }
}

/// Parses and re-serializes a state without applying a command.
pub fn state_roundtrip(state_json: &str) -> String {
    match State::parse(state_json) {
        Ok(state) => state.to_json(),
        Err(error) => error.to_failure_json(),
    }
}

fn command_rejection(command: &Value, failure: &PrepareFailure) -> Value {
    let fields = entries(command).unwrap_or(&[]);
    let id = field(fields, "id").cloned().unwrap_or(Value::Null);
    let type_name = field(fields, "type").cloned().unwrap_or(Value::Null);
    object(vec![
        ("status", string("rejected")),
        ("id", id),
        ("type", type_name),
        ("reason", Value::String(Wtf16::from_utf8(&failure.reason))),
        ("errorCode", string(failure.error_code)),
    ])
}

fn journal_error(error_code: &str, message: &str, entry_id: Option<Wtf16>) -> Value {
    object(vec![
        ("ok", Value::Bool(false)),
        ("errorCode", string(error_code)),
        ("error", Value::String(Wtf16::from_utf8(message))),
        ("entryId", entry_id.map_or(Value::Null, Value::String)),
        ("errors", Value::Null),
    ])
}

fn journal_cycle_error(effect_ids: Vec<Wtf16>) -> Value {
    object(vec![
        ("ok", Value::Bool(false)),
        ("errorCode", string(CYCLIC_EFFECT_DEPENDENCY)),
        (
            "error",
            Value::String(Wtf16::from_utf8(crate::lifecycle::CYCLE_REASON)),
        ),
        ("entryId", Value::Null),
        (
            "errors",
            Value::Array(effect_ids.into_iter().map(Value::String).collect()),
        ),
    ])
}

fn result_status(result: &Value) -> Option<String> {
    text(field(entries(result)?, "status")).and_then(|value| value.to_utf8().ok())
}

fn result_field_bool(result: &Value, key: &str) -> Option<bool> {
    match field(entries(result)?, key) {
        Some(Value::Bool(value)) => Some(*value),
        _ => None,
    }
}

fn place_journal(state: &mut State) {
    let Some(Value::Object(entries)) = state.get("journal").cloned() else {
        return;
    };
    let mut rest = match state.value() {
        Value::Object(all) => all.clone(),
        _ => return,
    };
    rest.retain(|(name, _)| name.to_utf8().as_deref() != Ok("journal"));
    let position = rest
        .iter()
        .position(|(name, _)| name.to_utf8().as_deref() == Ok("applied"))
        .map_or(rest.len(), |index| index + 1);
    rest.insert(position, (field_key("journal"), Value::Object(entries)));
    state.set("__temporary_journal_order", Value::Null);
    state.remove("__temporary_journal_order");
    *state = State::from_value(Value::Object(rest)).expect("state remains an object");
}

pub fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Object(
        fields
            .into_iter()
            .map(|(name, value)| (field_key(name), value))
            .collect(),
    )
}

fn field_key(text: &str) -> Wtf16 {
    Wtf16::from_utf8(text)
}

fn string(text: &str) -> Value {
    Value::String(Wtf16::from_utf8(text))
}

fn contract(message: &str) -> WireError {
    WireError::ContractViolation {
        message: message.to_string(),
    }
}

fn required_text(entries: &[(Wtf16, Value)], key: &str) -> Result<Wtf16, WireError> {
    text(field(entries, key)).ok_or_else(|| contract(&format!("inputs need {key}")))
}

/// Dispatches one named operation for native and WASM adapters.
pub fn dispatch(
    version: u32,
    operation: Operation,
    state_json: &str,
    command_json: &str,
    inputs_json: &str,
) -> String {
    let request_bytes = state_json
        .len()
        .saturating_add(command_json.len())
        .saturating_add(inputs_json.len());
    if request_bytes > MAX_REQUEST_BYTES {
        return limit_failure("request-bytes", MAX_REQUEST_BYTES, request_bytes);
    }
    if version != WIRE_VERSION {
        return contract(&format!(
            "unsupported wireVersion {version}; expected {WIRE_VERSION}"
        ))
        .to_failure_json();
    }
    if operation == Operation::PrepareCommand {
        return bounded(prepare_response(command_json, inputs_json));
    }
    if operation == Operation::Replay {
        let mut state = match State::parse(state_json) {
            Ok(state) => state,
            Err(error) => return error.to_failure_json(),
        };
        return bounded(replay(&mut state).to_wire());
    }
    let inputs = match Inputs::parse(inputs_json) {
        Ok(inputs) => inputs,
        Err(error) => return error.to_failure_json(),
    };
    let command = match Value::parse(command_json) {
        Ok(command) => command,
        Err(error) => return error.to_failure_json(),
    };
    let mut state = match State::parse(state_json) {
        Ok(state) => state,
        Err(error) => return error.to_failure_json(),
    };
    let result = match operation {
        Operation::ValidateCommand => validate(&state, &command, &inputs),
        Operation::PreviewCommand => preview(&state, &command, &inputs),
        Operation::ApplyCommand => apply(&mut state, &command, &inputs),
        _ => {
            return object(vec![
                ("status", string("rejected")),
                ("reason", string("Операция вне вертикального среза.")),
                ("errorCode", string("command-unsupported")),
            ])
            .to_wire();
        }
    };
    bounded(match operation {
        Operation::ApplyCommand => {
            object(vec![("result", result), ("state", state.to_value())]).to_wire()
        }
        _ => result.to_wire(),
    })
}

fn limit_failure(kind: &'static str, max: usize, actual: usize) -> String {
    WireError::Limit { kind, max, actual }.to_failure_json()
}

fn bounded(output: String) -> String {
    if output.len() > MAX_RESPONSE_BYTES
        || Value::parse_with_limits(&output, &Limits::default()).is_err()
    {
        limit_failure("response-limits", MAX_RESPONSE_BYTES, output.len())
    } else {
        output
    }
}

/// Returns the canonical pre-command state used by the historical seed.
pub fn kernel_canonical_state_json(state_json: &str) -> String {
    match State::parse(state_json) {
        Ok(state) => crate::kernel::canonical_state_json(&state),
        Err(error) => error.to_failure_json(),
    }
}

/// Returns the legacy FNV-1a hash of one JSON string.
pub fn kernel_hash_json(value_json: &str) -> String {
    let value = match Value::parse(value_json) {
        Ok(Value::String(value)) => value,
        Ok(_) => return contract("value must be a string").to_failure_json(),
        Err(error) => return error.to_failure_json(),
    };
    format!("{}", crate::kernel::legacy_hash(&value))
}

/// Returns the historical execution seed for one id, fingerprint and state.
pub fn kernel_seed_json(id_json: &str, fingerprint_json: &str, state_json: &str) -> String {
    let id = match Value::parse(id_json) {
        Ok(Value::String(value)) => value,
        _ => return contract("id must be a string").to_failure_json(),
    };
    let fingerprint = match Value::parse(fingerprint_json) {
        Ok(Value::String(value)) => value,
        _ => return contract("fingerprint must be a string").to_failure_json(),
    };
    let state = match State::parse(state_json) {
        Ok(state) => state,
        Err(error) => return error.to_failure_json(),
    };
    format!(
        "{}",
        crate::kernel::execution_seed(&id, &fingerprint, &state)
    )
}

/// Returns the Mulberry32 sequence for one seed.
pub fn kernel_prng_json(seed: u32, count: u32) -> String {
    if count > KERNEL_MAX_COUNT {
        return kernel_limit("kernel-count", KERNEL_MAX_COUNT, count);
    }
    let mut random = crate::kernel::SeededRandom::new(seed);
    let values = (0..count)
        .map(|_| Value::Number(random.next_value()))
        .collect();
    Value::Array(values).to_wire()
}

/// Returns the ECMAScript base-36 suffixes for one seed.
pub fn kernel_id_suffixes_json(seed: u32, length: u32, count: u32) -> String {
    if count > KERNEL_MAX_COUNT {
        return kernel_limit("kernel-count", KERNEL_MAX_COUNT, count);
    }
    if length > KERNEL_MAX_LENGTH {
        return kernel_limit("kernel-length", KERNEL_MAX_LENGTH, length);
    }
    let mut random = crate::kernel::SeededRandom::new(seed);
    let values = (0..count)
        .map(|_| {
            Value::String(Wtf16::from_utf8(&crate::kernel::id_suffix_from(
                random.next_value(),
                length as usize,
            )))
        })
        .collect();
    Value::Array(values).to_wire()
}

/// Returns the exact ECMAScript suffix for one value.
pub fn kernel_suffix_value_json(value: f64, length: u32) -> String {
    if length > KERNEL_MAX_LENGTH {
        return kernel_limit("kernel-length", KERNEL_MAX_LENGTH, length);
    }
    Value::String(Wtf16::from_utf8(&crate::kernel::id_suffix_from(
        value,
        length as usize,
    )))
    .to_wire()
}

/// Hashes one million-scale reproducible suffix sweep.
pub fn kernel_suffix_sweep_json(length: u32, count: u32, seed: u32) -> String {
    if count > KERNEL_SWEEP_MAX_COUNT {
        return kernel_limit("kernel-sweep-count", KERNEL_SWEEP_MAX_COUNT, count);
    }
    if length > KERNEL_MAX_LENGTH {
        return kernel_limit("kernel-length", KERNEL_MAX_LENGTH, length);
    }
    let mut state = seed;
    let mut hash = 2_166_136_261u32;
    for _ in 0..count {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let value = f64::from(state) / 4_294_967_296.0;
        for byte in crate::kernel::id_suffix_from(value, length as usize).bytes() {
            hash ^= u32::from(byte);
            hash = hash.wrapping_mul(16_777_619);
        }
        hash ^= 0xff;
        hash = hash.wrapping_mul(16_777_619);
    }
    format!("{count}:{hash:08x}")
}

fn kernel_limit(kind: &'static str, max: u32, actual: u32) -> String {
    WireError::Limit {
        kind,
        max: max as usize,
        actual: actual as usize,
    }
    .to_failure_json()
}

/// Applies and returns only the result, for native tests.
pub fn apply_result(state: &mut State, command_json: &str, inputs_json: &str) -> String {
    dispatch(
        WIRE_VERSION,
        Operation::ApplyCommand,
        &state.to_json(),
        command_json,
        inputs_json,
    )
}

pub use grimoria_wire::HANDLE_VERSION;

/// One open session: the lean gameplay state plus its ledger.
pub struct HandleSlot {
    lean: State,
    /// Set only when the lean state plus ledger cannot reproduce the exact
    /// imported bytes (absent or non-object containers, extra journal fields).
    original: Option<State>,
    lean_len: usize,
    ledger: ReplayLedger,
    revision: u64,
    validation: Option<Validation>,
}

#[derive(Clone)]
enum Validation {
    Ok,
    Unsupported(Vec<Wtf16>),
    Cyclic(Vec<Wtf16>),
}

fn state_containers_are_exact(state: &State) -> bool {
    let applied = matches!(state.get("applied"), Some(Value::Object(_)));
    let journal = match state.get("journal") {
        Some(Value::Object(fields)) => {
            fields.len() == 2
                && fields[0].0.to_utf8().as_deref() == Ok("base")
                && fields[1].0.to_utf8().as_deref() == Ok("entries")
                && matches!(fields[1].1, Value::Array(_))
        }
        _ => false,
    };
    applied && journal
}

fn validation_for(slot: &mut HandleSlot) -> Validation {
    if let Some(cached) = &slot.validation {
        return cached.clone();
    }
    let full = match &slot.original {
        Some(original) => original.clone(),
        None => slot.ledger.assemble(&slot.lean),
    };
    let computed = if let Some(errors) = unsupported_state(&full) {
        Validation::Unsupported(errors)
    } else if let Some(effect_ids) = cycle_precondition(&full) {
        Validation::Cyclic(effect_ids)
    } else {
        Validation::Ok
    };
    slot.validation = Some(computed.clone());
    computed
}

/// Owns the open session handles for one adapter instance.
pub struct HandleTable {
    next: u64,
    slots: BTreeMap<u64, HandleSlot>,
}

impl Default for HandleTable {
    fn default() -> Self {
        Self::new()
    }
}

fn notes_len_delta(before: &State, after: &State) -> isize {
    let before = before.get("notes");
    let after = after.get("notes");
    match (before, after) {
        (Some(before), Some(after)) => {
            after.to_wire().len() as isize - before.to_wire().len() as isize
        }
        (None, Some(after)) => 9 + after.to_wire().len() as isize,
        (Some(before), None) => -9 - before.to_wire().len() as isize,
        (None, None) => 0,
    }
}

fn apply_slot(slot: &mut HandleSlot, command: &Value, inputs: &Inputs) -> Value {
    let raw_type = entries(command)
        .and_then(|entries| text(field(entries, "type")))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let prepared = if raw_type == "setNotes" {
        match prepare(command, inputs) {
            Ok(prepared) => prepared,
            Err(failure) => return command_rejection(command, &failure),
        }
    } else {
        match prepare_envelope(command, inputs) {
            Ok(prepared) => prepared,
            Err(failure) => return command_rejection(command, &failure),
        }
    };
    match validation_for(slot) {
        Validation::Unsupported(errors) => return unsupported(&prepared, errors),
        Validation::Cyclic(effect_ids) => return cyclic(&prepared, effect_ids),
        Validation::Ok => {}
    }
    if let Some(stored) = stored_in_ledger(&slot.ledger, &prepared.id) {
        if !matches_stored(&stored, &prepared) {
            return conflict(&prepared);
        }
        return idempotent_response(&prepared, stored);
    }
    if raw_type != "setNotes"
        && let Err(failure) = validate_payload(&prepared)
    {
        return command_rejection(command, &failure);
    }
    let response = commit_replayed(&mut slot.lean, &prepared, &mut slot.ledger);
    if result_status(&response) == Some("allowed".to_string()) {
        slot.revision += 1;
        slot.original = None;
        slot.lean.set("applied", Value::Object(Vec::new()));
        slot.lean.set(
            "journal",
            object(vec![
                ("base", Value::Null),
                ("entries", Value::Array(Vec::new())),
            ]),
        );
        slot.lean_len = slot.lean.to_json().len();
        // A graph-preserving command cannot change the cached unsupported,
        // cycle or invariant result: notes are not read by those checks.
        if prepared.spec.needs_effect_graph() {
            slot.validation = None;
        }
    }
    response
}

fn validate_slot(slot: &mut HandleSlot, command: &Value, inputs: &Inputs) -> Value {
    let prepared = match prepare_envelope(command, inputs) {
        Ok(prepared) => prepared,
        Err(failure) => return command_rejection(command, &failure),
    };
    match validation_for(slot) {
        Validation::Unsupported(errors) => return unsupported(&prepared, errors),
        Validation::Cyclic(effect_ids) => return cyclic(&prepared, effect_ids),
        Validation::Ok => {}
    }
    if let Some(stored) = stored_in_ledger(&slot.ledger, &prepared.id) {
        if !matches_stored(&stored, &prepared) {
            return conflict(&prepared);
        }
        return object(vec![
            ("status", string("allowed")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("idempotent", Value::Bool(true)),
        ]);
    }
    if let Err(failure) = validate_payload(&prepared) {
        return command_rejection(command, &failure);
    }
    let kind = prepared.spec.kind;
    let reset = prepared.spec.reset_history;
    let lead = &slot.lean;
    let lean_len = slot.lean_len;
    let ledger = &slot.ledger;
    let fits = |draft: &State| {
        if reset {
            return draft.to_json().len() <= MAX_STATE_BYTES;
        }
        if matches!(kind, CommandKind::SetNotes) {
            let length = (lean_len as isize + notes_len_delta(lead, draft)) as usize;
            ledger.composed_len_from_lean(length) <= MAX_STATE_BYTES
        } else {
            ledger.draft_fits(draft)
        }
    };
    let lifecycle = if prepared.spec.needs_effect_graph() {
        prepared.spec.lifecycle
    } else {
        no_lifecycle
    };
    match run_draft_with(&slot.lean, &prepared, &fits, lifecycle) {
        Ok(draft) => object(vec![
            ("status", string("allowed")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("result", draft.result),
            ("followUp", draft.follow_up),
        ]),
        Err(outcome) => outcome_response(&prepared, outcome),
    }
}

fn preview_slot(slot: &mut HandleSlot, command: &Value, inputs: &Inputs) -> Value {
    let prepared = match prepare_envelope(command, inputs) {
        Ok(prepared) => prepared,
        Err(failure) => return command_rejection(command, &failure),
    };
    match validation_for(slot) {
        Validation::Unsupported(errors) => return unsupported(&prepared, errors),
        Validation::Cyclic(effect_ids) => return cyclic(&prepared, effect_ids),
        Validation::Ok => {}
    }
    if let Some(stored) = stored_in_ledger(&slot.ledger, &prepared.id) {
        if !matches_stored(&stored, &prepared) {
            return conflict(&prepared);
        }
        return object(vec![
            ("status", string("allowed")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("idempotent", Value::Bool(true)),
            ("at", Value::String(stored.at)),
            ("events", Value::Array(Vec::new())),
            ("changes", Value::Null),
            ("future", future_of(&slot.lean, &stored.follow_up)),
        ]);
    }
    if let Err(failure) = validate_payload(&prepared) {
        return command_rejection(command, &failure);
    }
    let kind = prepared.spec.kind;
    let reset = prepared.spec.reset_history;
    let lead = &slot.lean;
    let lean_len = slot.lean_len;
    let ledger = &slot.ledger;
    let fits = |draft: &State| {
        if reset {
            return draft.to_json().len() <= MAX_STATE_BYTES;
        }
        if matches!(kind, CommandKind::SetNotes) {
            let length = (lean_len as isize + notes_len_delta(lead, draft)) as usize;
            ledger.composed_len_from_lean(length) <= MAX_STATE_BYTES
        } else {
            ledger.draft_fits(draft)
        }
    };
    let lifecycle = if prepared.spec.needs_effect_graph() {
        prepared.spec.lifecycle
    } else {
        no_lifecycle
    };
    match run_draft_with(&slot.lean, &prepared, &fits, lifecycle) {
        Ok(draft) => object(vec![
            ("status", string("allowed")),
            ("id", Value::String(prepared.id.clone())),
            ("type", string(prepared.type_name)),
            ("at", Value::String(prepared.at_iso.clone())),
            ("result", draft.result),
            ("followUp", draft.follow_up.clone()),
            ("events", Value::Array(draft.events)),
            ("changes", draft.changes),
            ("future", future_of(&draft.state, &draft.follow_up)),
        ]),
        Err(outcome) => outcome_response(&prepared, outcome),
    }
}

impl HandleTable {
    pub fn new() -> Self {
        Self {
            next: 0,
            slots: BTreeMap::new(),
        }
    }

    pub fn open(&mut self, version: u32, state_json: &str) -> String {
        if version != HANDLE_VERSION {
            return handle_failure("handle-version", "Unsupported handle version.");
        }
        let state = match State::parse(state_json) {
            Ok(state) => state,
            Err(error) => {
                let category = if matches!(error, WireError::Limit { .. }) {
                    "handle-limit"
                } else {
                    "engine-contract-violation"
                };
                return handle_failure(category, &error.to_string());
            }
        };
        self.open_state(version, state)
    }

    /// Opens a handle from a state that was already parsed and validated.
    pub fn open_state(&mut self, version: u32, state: State) -> String {
        if version != HANDLE_VERSION {
            return handle_failure("handle-version", "Unsupported handle version.");
        }
        if state.to_json().len() > MAX_FINAL_STATE_BYTES {
            return handle_failure("handle-limit", "State exceeds the accepted limit.");
        }
        let original = if state_containers_are_exact(&state) {
            None
        } else {
            Some(state.clone())
        };
        let (lean, ledger) = ReplayLedger::for_open(state);
        let lean_len = lean.to_json().len();
        self.next += 1;
        let handle = self.next;
        self.slots.insert(
            handle,
            HandleSlot {
                lean,
                original,
                lean_len,
                ledger,
                revision: 0,
                validation: None,
            },
        );
        object(vec![
            ("ok", Value::Bool(true)),
            ("handle", Value::Number(handle as f64)),
        ])
        .to_wire()
    }

    pub fn export(&self, version: u32, handle: u64) -> String {
        if version != HANDLE_VERSION {
            return handle_failure("handle-version", "Unsupported handle version.");
        }
        let Some(slot) = self.slots.get(&handle) else {
            return handle_failure("handle-unknown", "Unknown handle.");
        };
        if let Some(original) = &slot.original {
            return bounded_value(&object(vec![
                ("ok", Value::Bool(true)),
                ("state", original.to_value()),
            ]));
        }
        let mut json =
            String::with_capacity(slot.ledger.composed_len_from_lean(slot.lean_len) + 32);
        json.push_str("{\"ok\":true,\"state\":");
        slot.ledger.write_state(&slot.lean, &mut json);
        json.push('}');
        if json.len() > MAX_RESPONSE_BYTES {
            return handle_failure("handle-limit", "Response violates the accepted limits.");
        }
        json
    }

    /// Returns the assembled state without a JSON round-trip.
    pub fn state(&self, version: u32, handle: u64) -> Result<State, String> {
        if version != HANDLE_VERSION {
            return Err(handle_failure(
                "handle-version",
                "Unsupported handle version.",
            ));
        }
        let Some(slot) = self.slots.get(&handle) else {
            return Err(handle_failure("handle-unknown", "Unknown handle."));
        };
        Ok(match &slot.original {
            Some(original) => original.clone(),
            None => slot.ledger.assemble(&slot.lean),
        })
    }

    pub fn close(&mut self, version: u32, handle: u64) -> String {
        if version != HANDLE_VERSION {
            return handle_failure("handle-version", "Unsupported handle version.");
        }
        let closed = self.slots.remove(&handle).is_some();
        object(vec![
            ("ok", Value::Bool(true)),
            ("closed", Value::Bool(closed)),
        ])
        .to_wire()
    }

    pub fn validate(
        &mut self,
        version: u32,
        handle: u64,
        command_json: &str,
        inputs_json: &str,
    ) -> String {
        if version != HANDLE_VERSION {
            return handle_failure("handle-version", "Unsupported handle version.");
        }
        let Some(slot) = self.slots.get_mut(&handle) else {
            return handle_failure("handle-unknown", "Unknown handle.");
        };
        if let Some(failure) = handle_request_limit(command_json, inputs_json) {
            return failure;
        }
        let inputs = match Inputs::parse(inputs_json) {
            Ok(inputs) => inputs,
            Err(error) => return error.to_failure_json(),
        };
        let command = match Value::parse(command_json) {
            Ok(command) => command,
            Err(error) => return error.to_failure_json(),
        };
        bounded_value(&validate_slot(slot, &command, &inputs))
    }

    pub fn preview(
        &mut self,
        version: u32,
        handle: u64,
        command_json: &str,
        inputs_json: &str,
    ) -> String {
        if version != HANDLE_VERSION {
            return handle_failure("handle-version", "Unsupported handle version.");
        }
        let Some(slot) = self.slots.get_mut(&handle) else {
            return handle_failure("handle-unknown", "Unknown handle.");
        };
        if let Some(failure) = handle_request_limit(command_json, inputs_json) {
            return failure;
        }
        let inputs = match Inputs::parse(inputs_json) {
            Ok(inputs) => inputs,
            Err(error) => return error.to_failure_json(),
        };
        let command = match Value::parse(command_json) {
            Ok(command) => command,
            Err(error) => return error.to_failure_json(),
        };
        bounded_value(&preview_slot(slot, &command, &inputs))
    }

    pub fn apply(
        &mut self,
        version: u32,
        handle: u64,
        command_json: &str,
        inputs_json: &str,
    ) -> String {
        if version != HANDLE_VERSION {
            return handle_failure("handle-version", "Unsupported handle version.");
        }
        let Some(slot) = self.slots.get_mut(&handle) else {
            return handle_failure("handle-unknown", "Unknown handle.");
        };
        if let Some(failure) = handle_request_limit(command_json, inputs_json) {
            return failure;
        }
        let inputs = match Inputs::parse(inputs_json) {
            Ok(inputs) => inputs,
            Err(error) => return error.to_failure_json(),
        };
        let command = match Value::parse(command_json) {
            Ok(command) => command,
            Err(error) => return error.to_failure_json(),
        };
        let result = apply_slot(slot, &command, &inputs);
        bounded_value(&object(vec![("result", result)]))
    }
}

fn bounded_value(response: &Value) -> String {
    let json = response.to_wire();
    if json.len() > MAX_RESPONSE_BYTES || response.check_limits(&Limits::default()).is_err() {
        return handle_failure("handle-limit", "Response violates the accepted limits.");
    }
    json
}

fn handle_request_limit(command_json: &str, inputs_json: &str) -> Option<String> {
    if command_json.len().saturating_add(inputs_json.len()) > MAX_REQUEST_BYTES {
        Some(handle_failure(
            "handle-limit",
            "Request exceeds the accepted limit.",
        ))
    } else {
        None
    }
}

fn handle_failure(category: &str, message: &str) -> String {
    object(vec![
        ("ok", Value::Bool(false)),
        ("category", string(category)),
        ("error", string(message)),
    ])
    .to_wire()
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = r#"{"v":4,"phase":"day","notes":"old","applied":{},"journal":{"base":null,"entries":[]},"unknown":{"10":1,"2":2}}"#;
    const INPUTS: &str =
        r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed-1","id":"fallback"}"#;

    fn state() -> State {
        State::parse(BASE).unwrap()
    }

    fn cyclic_state() -> State {
        State::parse(
            r#"{"v":4,"phase":"night","night":{"number":2},"players":{"1":{"id":"1","roleId":"imp","alive":true},"2":{"id":"2","roleId":"poisoner","alive":true}},"order":["1","2"],"script":{"roles":["imp","poisoner"]},"day":{"number":1,"nominations":[],"morning":[],"activeNominationId":null,"execution":null,"ended":false,"open":false},"deaths":[],"executions":[],"effects":[{"id":"a","kind":"poison","sourceId":"1","targetId":"2","start":{"phase":"night","number":1},"active":true},{"id":"b","kind":"poison","sourceId":"2","targetId":"1","start":{"phase":"night","number":1},"active":true}],"journal":{"base":null,"entries":[]},"applied":{}}"#,
        )
        .unwrap()
    }

    fn test_allowed(
        state: &mut State,
        _payload: &Value,
        _context: &mut ExecutionContext,
    ) -> CommandOutcome {
        state.set_notes(&Wtf16::from_utf8("allowed"));
        CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true))]),
            follow_up: object(vec![("type", string("testFollowUp"))]),
        }
    }

    fn test_choice(
        state: &mut State,
        _payload: &Value,
        _context: &mut ExecutionContext,
    ) -> CommandOutcome {
        state.set_notes(&Wtf16::from_utf8("must-not-commit"));
        CommandOutcome::RequiresStorytellerChoice {
            choice: object(vec![("kind", string("info"))]),
            error_code: Some("error.99"),
            reason: "Choose.".to_string(),
        }
    }

    fn test_rejected(
        state: &mut State,
        _payload: &Value,
        _context: &mut ExecutionContext,
    ) -> CommandOutcome {
        state.set_notes(&Wtf16::from_utf8("must-not-commit"));
        CommandOutcome::Rejected {
            reason: "Refused.".to_string(),
            error_code: None,
            errors: Value::Null,
        }
    }

    fn test_time(
        state: &mut State,
        _payload: &Value,
        _context: &mut ExecutionContext,
    ) -> CommandOutcome {
        state.set("phase", Value::String(Wtf16::from_utf8("night")));
        state.set(
            "night",
            Value::parse(r#"{"number":3,"queue":["tonight"]}"#).unwrap(),
        );
        CommandOutcome::Allowed {
            result: object(vec![("night", Value::Number(3.0))]),
            follow_up: Value::Null,
        }
    }

    fn test_random(
        state: &mut State,
        _payload: &Value,
        context: &mut ExecutionContext,
    ) -> CommandOutcome {
        let random = context.next_random();
        let suffix = context.next_id_suffix(4);
        state.set_notes(&Wtf16::from_utf8(&format!("{random:.17}|{suffix}")));
        CommandOutcome::Allowed {
            result: object(vec![
                ("random", Value::Number(random)),
                ("suffix", string(&suffix)),
            ]),
            follow_up: Value::Null,
        }
    }

    fn test_payload(_payload: &Value) -> Result<(), PrepareFailure> {
        Ok(())
    }

    fn break_state(
        state: &mut State,
        _payload: &Value,
        _context: &mut ExecutionContext,
    ) -> CommandOutcome {
        state.set(
            "order",
            Value::Array(vec![Value::String(Wtf16::from_utf8("1"))]),
        );
        CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true))]),
            follow_up: Value::Null,
        }
    }

    fn clear_cycles(
        state: &mut State,
        _payload: &Value,
        _context: &mut ExecutionContext,
    ) -> CommandOutcome {
        state.set("effects", Value::Array(Vec::new()));
        CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true))]),
            follow_up: Value::Null,
        }
    }

    fn test_events(_before: &State, _after: &State, prepared: &PreparedCommand) -> Vec<Value> {
        vec![object(vec![
            ("id", Value::String(prepared.id.clone())),
            ("type", string("test.changed")),
        ])]
    }

    fn test_lifecycle(
        _before: &State,
        _after: &State,
    ) -> Result<(), crate::lifecycle::LifecycleFailure> {
        Ok(())
    }

    fn failing_lifecycle(
        _before: &State,
        _after: &State,
    ) -> Result<(), crate::lifecycle::LifecycleFailure> {
        Err(crate::lifecycle::LifecycleFailure {
            error_code: crate::lifecycle::INVARIANT_VIOLATION,
            reason: crate::lifecycle::INVARIANT_REASON.to_string(),
            errors: vec![Wtf16::from_utf8("broken invariant")],
        })
    }

    static TEST_SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::SetNotes,
        name: "setNotes",
        undoable: false,
        reset_history: true,
        validate: validate_set_notes_payload,
        apply: test_allowed,
        events: test_events,
        lifecycle: test_lifecycle,
    };

    static CHOICE_SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::SetNotes,
        name: "setNotes",
        undoable: false,
        reset_history: false,
        validate: validate_set_notes_payload,
        apply: test_choice,
        events: test_events,
        lifecycle: test_lifecycle,
    };

    static REJECTED_SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::SetNotes,
        name: "setNotes",
        undoable: false,
        reset_history: false,
        validate: validate_set_notes_payload,
        apply: test_rejected,
        events: test_events,
        lifecycle: test_lifecycle,
    };

    static LIFECYCLE_SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::SetNotes,
        name: "setNotes",
        undoable: false,
        reset_history: false,
        validate: validate_set_notes_payload,
        apply: test_allowed,
        events: test_events,
        lifecycle: failing_lifecycle,
    };

    static RANDOM_SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::SetNotes,
        name: "testRandom",
        undoable: false,
        reset_history: false,
        validate: test_payload,
        apply: test_random,
        events: test_events,
        lifecycle: test_lifecycle,
    };

    static TIME_SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::SetNotes,
        name: "testTime",
        undoable: false,
        reset_history: false,
        validate: test_payload,
        apply: test_time,
        events: test_events,
        lifecycle: test_lifecycle,
    };

    static INVALIDATING_SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::SetNotes,
        name: "setNotes",
        undoable: false,
        reset_history: false,
        validate: validate_set_notes_payload,
        apply: break_state,
        events: test_events,
        lifecycle: crate::lifecycle::post_command_hook,
    };

    static CLEAR_CYCLES_SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::SetNotes,
        name: "setNotes",
        undoable: false,
        reset_history: false,
        validate: validate_set_notes_payload,
        apply: clear_cycles,
        events: test_events,
        lifecycle: crate::lifecycle::post_command_hook,
    };

    fn prepared(spec: &'static CommandSpec) -> PreparedCommand {
        PreparedCommand {
            id: Wtf16::from_utf8("test-1"),
            type_name: "setNotes",
            payload: object(Vec::new()),
            at: Wtf16::from_utf8("2026-11-28T00:00:00.000Z"),
            at_iso: Wtf16::from_utf8("2026-11-28T00:00:00.000Z"),
            ruleset_version: Wtf16::from_utf8(RULESET_VERSION),
            fingerprint: Wtf16::from_utf8("fingerprint"),
            identity: Wtf16::from_utf8("0123456789abcdef0123456789abcdef"),
            spec,
        }
    }

    fn field_at<'a>(value: &'a Value, name: &str) -> Option<&'a Value> {
        field(entries(value)?, name)
    }

    #[test]
    fn malformed_matching_ledger_records_cannot_short_circuit_as_idempotent() {
        let command =
            Value::parse(r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"new"}}"#)
                .unwrap();
        let prepared = prepare(&command, &Inputs::parse(INPUTS).unwrap()).unwrap();
        let state_json = format!(
            r#"{{"v":4,"phase":"day","notes":"old","applied":{{"notes-1":{{"type":"setNotes","at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","identity":"{}","followUp":null,"result":null,"undoable":"bad"}}}},"journal":{{"base":null,"entries":[]}}}}"#,
            prepared.identity.to_utf8().unwrap()
        );
        let original = State::parse(&state_json).unwrap();
        for result in [
            validate_prepared(&original, &prepared),
            preview_prepared(&original, &prepared),
        ] {
            assert_eq!(result_status(&result).as_deref(), Some("rejected"));
            assert_eq!(
                field_at(&result, "errorCode")
                    .and_then(|value| text(Some(value)))
                    .and_then(|value| value.to_utf8().ok()),
                Some("unsupported-state".to_string())
            );
        }
        let mut state = original.clone();
        let before = state.to_json();
        let result = apply_prepared(&mut state, &prepared);
        assert_eq!(result_status(&result).as_deref(), Some("rejected"));
        assert_eq!(state.to_json(), before);
    }

    #[test]
    fn malformed_applied_entries_reject_without_mutation() {
        for record in [
            "null",
            r#""not-an-object""#,
            r#"{"type":"setNotes","identity":7}"#,
            r#"{"type":"setNotes","identity":"short"}"#,
            r#"{"identity":"0123456789abcdef0123456789abcdef"}"#,
        ] {
            let json = format!(
                r#"{{"v":4,"phase":"day","notes":"old","applied":{{"bad":{record}}},"journal":{{"base":null,"entries":[]}}}}"#
            );
            let mut state = State::parse(&json).unwrap();
            let before = state.to_json();
            let result = apply(
                &mut state,
                &Value::parse(r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"new"}}"#)
                    .unwrap(),
                &Inputs::parse(INPUTS).unwrap(),
            );
            assert_eq!(
                result_status(&result).as_deref(),
                Some("rejected"),
                "{record}"
            );
            assert_eq!(
                field_at(&result, "errorCode")
                    .and_then(|value| text(Some(value)))
                    .and_then(|value| value.to_utf8().ok()),
                Some("unsupported-state".to_string()),
                "{record}"
            );
            assert_eq!(state.to_json(), before, "{record}");
        }
    }

    #[test]
    fn reset_history_replaces_a_non_empty_journal_with_the_new_base() {
        let mut state = state();
        state.set(
            "journal",
            Value::parse(
                r#"{"base":{"v":4,"notes":"old"},"entries":[{"id":"old","type":"setNotes","payload":{"notes":"old"},"at":"2026-11-01T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","fingerprint":"{\"payload\":{\"notes\":\"old\"},\"rulesetVersion\":\"tb-bmr-snv-2026-11-24\",\"type\":\"setNotes\"}","undoable":false}]}"#,
            )
            .unwrap(),
        );
        let result = apply_prepared(&mut state, &prepared(&TEST_SPEC));
        assert_eq!(result_status(&result).as_deref(), Some("allowed"));
        let journal = entries(state.get("journal").unwrap()).unwrap();
        let list = match field(journal, "entries") {
            Some(Value::Array(list)) => list.clone(),
            _ => Vec::new(),
        };
        assert!(list.is_empty());
        let base = State::from_value(field(journal, "base").unwrap().clone()).unwrap();
        assert!(base.get("journal").is_none());
        assert_eq!(base.string("notes").unwrap().to_utf8().unwrap(), "allowed");
        assert!(base.get("applied").is_some());
    }

    #[test]
    fn a_prng_consuming_handler_is_deterministic_in_preview_apply_and_replay() {
        TEST_SPEC_OVERRIDE.with(|slot| *slot.borrow_mut() = Some(&RANDOM_SPEC));
        let command = Value::parse(
            r#"{"id":"random-1","type":"testRandom","payload":{},"at":"2026-11-28T00:00:00.000Z"}"#,
        )
        .unwrap();
        let prepared = prepare(&command, &Inputs::parse(INPUTS).unwrap()).unwrap();
        let before = state();
        let preview_one = preview_prepared(&before, &prepared);
        let preview_two = preview_prepared(&before, &prepared);
        assert_eq!(preview_one.to_wire(), preview_two.to_wire());
        let mut first = before.clone();
        let mut second = before.clone();
        let applied_one = apply_prepared(&mut first, &prepared);
        let applied_two = apply_prepared(&mut second, &prepared);
        assert_eq!(applied_one.to_wire(), applied_two.to_wire());
        assert_eq!(first.to_json(), second.to_json());
        let mut replayed = first.clone();
        let replay_result = replay(&mut replayed);
        assert_eq!(result_field_bool(&replay_result, "ok"), Some(true));
        assert_eq!(replayed.to_json(), first.to_json());
        TEST_SPEC_OVERRIDE.with(|slot| *slot.borrow_mut() = None);
    }

    #[test]
    fn a_journaled_temporal_transition_replays_the_resulting_time() {
        TEST_SPEC_OVERRIDE.with(|slot| *slot.borrow_mut() = Some(&TIME_SPEC));
        let mut base = state();
        base.set("night", Value::parse(r#"{"number":1,"queue":[]}"#).unwrap());
        let command = Value::parse(
            r#"{"id":"time-1","type":"testTime","payload":{},"at":"2026-11-28T00:00:00.000Z"}"#,
        )
        .unwrap();
        let prepared = prepare(&command, &Inputs::parse(INPUTS).unwrap()).unwrap();
        let validated = validate_prepared(&base, &prepared);
        assert_eq!(result_status(&validated).as_deref(), Some("allowed"));
        let previewed = preview_prepared(&base, &prepared);
        assert_eq!(result_status(&previewed).as_deref(), Some("allowed"));
        let mut applied = base.clone();
        let applied_result = apply_prepared(&mut applied, &prepared);
        assert_eq!(result_status(&applied_result).as_deref(), Some("allowed"));
        let night = entries(applied.get("night").unwrap()).unwrap();
        assert_eq!(
            field(night, "number"),
            Some(&Value::Number(3.0)),
            "{}",
            applied.to_json()
        );
        let journal = entries(applied.get("journal").unwrap()).unwrap();
        let list = match field(journal, "entries") {
            Some(Value::Array(list)) => list.clone(),
            _ => Vec::new(),
        };
        assert_eq!(list.len(), 1);
        let entry = entries(&list[0]).unwrap();
        assert_eq!(
            field(entry, "type"),
            Some(&Value::String(Wtf16::from_utf8("testTime")))
        );
        let mut external = applied.clone();
        external.set(
            "night",
            Value::parse(r#"{"number":9,"queue":["external"]}"#).unwrap(),
        );
        let replay_result = replay(&mut external);
        assert_eq!(result_field_bool(&replay_result, "ok"), Some(true));
        let replayed = entries(external.get("night").unwrap()).unwrap();
        assert_eq!(
            field(replayed, "number"),
            Some(&Value::Number(3.0)),
            "{}",
            external.to_json()
        );
        assert_eq!(external.to_json(), applied.to_json());
        TEST_SPEC_OVERRIDE.with(|slot| *slot.borrow_mut() = None);
    }

    #[test]
    fn deferred_effect_semantics_reject_before_mutation() {
        let json = r#"{"v":4,"phase":"day","notes":"old","applied":{},"journal":{"base":null,"entries":[]},"effects":[{"id":"vig","kind":"drunk","vigormortis":true,"start":{"phase":"night","number":1},"active":true}]}"#;
        let mut state = State::parse(json).unwrap();
        let before = state.to_json();
        let command =
            Value::parse(r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"new"}}"#)
                .unwrap();
        let prepared = prepare(&command, &Inputs::parse(INPUTS).unwrap()).unwrap();
        for result in [
            validate_prepared(&state, &prepared),
            preview_prepared(&state, &prepared),
            apply_prepared(&mut state, &prepared),
        ] {
            assert_eq!(result_status(&result).as_deref(), Some("rejected"));
            assert_eq!(
                field_at(&result, "errorCode")
                    .and_then(|value| text(Some(value)))
                    .and_then(|value| value.to_utf8().ok()),
                Some("unsupported-state".to_string())
            );
        }
        assert_eq!(state.to_json(), before);
        let replay_result = replay(&mut state);
        assert_eq!(result_field_bool(&replay_result, "ok"), Some(false));
        assert_eq!(state.to_json(), before);
    }

    #[test]
    fn follow_up_survives_validate_preview_apply_and_idempotent_reuse() {
        let mut state = state();
        let prepared = prepared(&TEST_SPEC);
        let validated = validate_prepared(&state, &prepared);
        assert_eq!(
            field_at(&validated, "followUp")
                .and_then(|value| field_at(value, "type"))
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("testFollowUp".to_string())
        );
        let previewed = preview_prepared(&state, &prepared);
        assert_eq!(
            field_at(&previewed, "followUp")
                .and_then(|value| field_at(value, "type"))
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("testFollowUp".to_string())
        );
        assert_eq!(
            field_at(&previewed, "future")
                .and_then(|value| field_at(value, "followUp"))
                .and_then(|value| field_at(value, "type"))
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("testFollowUp".to_string())
        );
        let applied = apply_prepared(&mut state, &prepared);
        assert_eq!(result_status(&applied).as_deref(), Some("allowed"));
        assert_eq!(result_field_bool(&applied, "resetHistory"), Some(true));
        assert_eq!(
            field_at(&applied, "events")
                .and_then(|events| match events {
                    Value::Array(items) => items.first(),
                    _ => None,
                })
                .and_then(|event| field_at(event, "type"))
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("test.changed".to_string())
        );
        let stored = state.get("applied").and_then(entries).unwrap();
        assert_eq!(
            field_at(field(stored, "test-1").unwrap(), "followUp")
                .and_then(|value| field_at(value, "type"))
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("testFollowUp".to_string())
        );
        let reused = apply_prepared(&mut state, &prepared);
        assert_eq!(result_field_bool(&reused, "idempotent"), Some(true));
        assert_eq!(
            field_at(&reused, "followUp")
                .and_then(|value| field_at(value, "type"))
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("testFollowUp".to_string())
        );
    }

    #[test]
    fn choice_outcomes_do_not_commit_state_journal_or_ledger() {
        let mut state = state();
        let before = state.to_json();
        let result = apply_prepared(&mut state, &prepared(&CHOICE_SPEC));
        assert_eq!(
            result_status(&result).as_deref(),
            Some("requires-storyteller-choice")
        );
        assert_eq!(
            field_at(&result, "id")
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("test-1".to_string())
        );
        assert_eq!(
            field_at(&result, "type")
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("setNotes".to_string())
        );
        assert_eq!(state.to_json(), before);
        assert_eq!(
            state.get("journal").unwrap().to_legacy_canonical(),
            r#"{"base":null,"entries":[]}"#
        );
        assert_eq!(state.get("applied").unwrap().to_legacy_canonical(), "{}");
    }

    #[test]
    fn rejected_outcomes_keep_the_legacy_shape_without_mutation() {
        let mut state = state();
        let before = state.to_json();
        let result = apply_prepared(&mut state, &prepared(&REJECTED_SPEC));
        assert_eq!(result_status(&result).as_deref(), Some("rejected"));
        assert_eq!(
            field_at(&result, "id")
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("test-1".to_string())
        );
        assert_eq!(
            field_at(&result, "reason")
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("Refused.".to_string())
        );
        assert_eq!(
            field_at(&result, "errorCode").map(|value| value.to_legacy_canonical()),
            Some("null".to_string())
        );
        assert_eq!(
            field_at(&result, "errors").map(|value| value.to_legacy_canonical()),
            Some("null".to_string())
        );
        assert_eq!(state.to_json(), before);
    }

    #[test]
    fn lifecycle_failures_use_the_invariant_contract_and_leave_state_unchanged() {
        let mut state = state();
        let before = state.to_json();
        let result = apply_prepared(&mut state, &prepared(&LIFECYCLE_SPEC));
        assert_eq!(result_status(&result).as_deref(), Some("rejected"));
        assert_eq!(
            field_at(&result, "errorCode")
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("invariant-violation".to_string())
        );
        assert_eq!(
            field_at(&result, "reason")
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("Нарушены инварианты состояния.".to_string())
        );
        assert_eq!(
            field_at(&result, "errors").map(|value| value.to_legacy_canonical()),
            Some(r#"["broken invariant"]"#.to_string())
        );
        assert_eq!(state.to_json(), before);
    }

    #[test]
    fn set_notes_applies_and_records_identity_and_journal() {
        let mut state = state();
        let result = apply(
            &mut state,
            &Value::parse(r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"new"}}"#)
                .unwrap(),
            &Inputs::parse(INPUTS).unwrap(),
        );
        assert_eq!(result_status(&result).as_deref(), Some("allowed"));
        assert_eq!(state.notes().to_utf8().unwrap(), "new");
        assert!(state.get("applied").is_some());
        assert!(state.to_json().contains("notes-1"));
    }

    #[test]
    fn preview_is_isolated_and_replay_is_deterministic() {
        let mut state = state();
        let command =
            Value::parse(r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"new"}}"#)
                .unwrap();
        let inputs = Inputs::parse(INPUTS).unwrap();
        let before = state.to_json();
        let previewed = preview(&state, &command, &inputs);
        assert_eq!(state.to_json(), before);
        assert_eq!(result_status(&previewed).as_deref(), Some("allowed"));
        apply(&mut state, &command, &inputs);
        let mut replayed = state.clone();
        let replay_result = replay(&mut replayed);
        assert_eq!(result_field_bool(&replay_result, "ok"), Some(true));
        assert_eq!(replayed.notes().to_utf8().unwrap(), "new");
    }

    #[test]
    fn unsupported_commands_fail_explicitly() {
        let mut state = state();
        let result = apply(
            &mut state,
            &Value::parse(r#"{"id":"x","type":"startNight","payload":{}}"#).unwrap(),
            &Inputs::parse(INPUTS).unwrap(),
        );
        assert_eq!(result_status(&result).as_deref(), Some("rejected"));
        assert_eq!(state.notes().to_utf8().unwrap(), "old");
    }

    #[test]
    fn dispatch_rejects_an_unsupported_wire_version() {
        let result = dispatch(
            2,
            Operation::ValidateCommand,
            BASE,
            r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"new"}}"#,
            INPUTS,
        );
        assert!(result.contains("unsupported wireVersion 2"));
        assert!(!result.contains("notes-1"));
    }

    #[test]
    fn fingerprint_matches_the_legacy_canonical_bytes() {
        let prepared = prepare(
            &Value::parse(r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"new"}}"#)
                .unwrap(),
            &Inputs::parse(INPUTS).unwrap(),
        )
        .unwrap();
        assert_eq!(
            prepared.fingerprint.to_utf8().unwrap(),
            r#"{"payload":{"notes":"new"},"rulesetVersion":"tb-bmr-snv-2026-11-24","type":"setNotes"}"#
        );
        assert_eq!(prepared.type_name, "setNotes");
        assert!(!prepared.spec.undoable);
    }

    #[test]
    fn unsupported_state_rejects_without_mutating_the_state() {
        let mut state = State::parse(
            r#"{"v":4,"phase":"day","notes":1,"applied":{},"journal":{"base":null,"entries":[]}}"#,
        )
        .unwrap();
        let before = state.to_json();
        let result = apply(
            &mut state,
            &Value::parse(r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"new"}}"#)
                .unwrap(),
            &Inputs::parse(INPUTS).unwrap(),
        );
        assert_eq!(result_status(&result).as_deref(), Some("rejected"));
        assert_eq!(state.to_json(), before);
    }

    #[test]
    fn duplicate_commands_are_idempotent_and_do_not_duplicate_journal_entries() {
        let mut state = state();
        let command =
            Value::parse(r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"new"}}"#)
                .unwrap();
        let inputs = Inputs::parse(INPUTS).unwrap();
        apply(&mut state, &command, &inputs);
        let second = apply(&mut state, &command, &inputs);
        assert_eq!(result_field_bool(&second, "idempotent"), Some(true));
        let journal = entries(state.get("journal").unwrap()).unwrap();
        let list = match field(journal, "entries") {
            Some(Value::Array(list)) => list.clone(),
            _ => Vec::new(),
        };
        assert_eq!(list.len(), 1);
        assert_eq!(
            text(field(entries(&list[0]).unwrap(), "type")),
            Some(Wtf16::from_utf8("setNotes"))
        );
    }

    #[test]
    fn journal_replay_is_deterministic_and_preserves_events() {
        let mut state = state();
        apply(
            &mut state,
            &Value::parse(r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"new"}}"#)
                .unwrap(),
            &Inputs::parse(INPUTS).unwrap(),
        );
        let mut first = state.clone();
        let mut second = state.clone();
        let first_result = replay(&mut first);
        let second_result = replay(&mut second);
        assert_eq!(first.to_json(), second.to_json());
        assert_eq!(first_result.to_wire(), second_result.to_wire());
    }

    #[test]
    fn events_come_from_the_isolated_draft() {
        let state = state();
        let previewed = preview(
            &state,
            &Value::parse(r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"new"}}"#)
                .unwrap(),
            &Inputs::parse(INPUTS).unwrap(),
        );
        let fields = entries(&previewed).unwrap();
        let events = match field(fields, "events") {
            Some(Value::Array(events)) => events.clone(),
            _ => Vec::new(),
        };
        assert_eq!(events.len(), 1);
        let event = entries(&events[0]).unwrap();
        assert_eq!(
            text(field(event, "type")),
            Some(Wtf16::from_utf8("notes.changed"))
        );
        assert_eq!(
            text(field(event, "commandType")),
            Some(Wtf16::from_utf8("setNotes"))
        );
    }

    #[test]
    fn cyclic_effect_state_rejects_without_mutation() {
        let mut state = cyclic_state();
        let before = state.to_json();
        let result = apply(
            &mut state,
            &Value::parse(r#"{"id":"cycle","type":"setNotes","payload":{"notes":"new"}}"#).unwrap(),
            &Inputs::parse(INPUTS).unwrap(),
        );
        assert_eq!(result_status(&result).as_deref(), Some("rejected"));
        assert_eq!(
            field_at(&result, "errorCode")
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("CYCLIC_EFFECT_DEPENDENCY".to_string())
        );
        assert_eq!(
            field_at(&result, "errors").map(|value| value.to_legacy_canonical()),
            Some(r#"["a","b"]"#.to_string())
        );
        assert_eq!(state.to_json(), before);
    }

    #[test]
    fn cyclic_state_rejects_stored_and_conflicting_commands_before_idempotency() {
        let command =
            Value::parse(r#"{"id":"cycle","type":"setNotes","payload":{"notes":"new"}}"#).unwrap();
        let inputs = Inputs::parse(INPUTS).unwrap();
        let prepared = prepare(&command, &inputs).unwrap();
        let records = [
            (
                "matching",
                object(vec![
                    ("type", string("setNotes")),
                    ("identity", Value::String(prepared.identity.clone())),
                ]),
            ),
            (
                "conflicting",
                object(vec![
                    ("type", string("startGame")),
                    (
                        "identity",
                        Value::String(Wtf16::from_utf8("ffffffffffffffffffffffffffffffff")),
                    ),
                ]),
            ),
        ];
        for (label, record) in records {
            let mut state = cyclic_state();
            state.set("applied", object(vec![("cycle", record)]));
            let before = state.to_json();
            for result in [
                validate(&state, &command, &inputs),
                preview(&state, &command, &inputs),
            ] {
                assert_eq!(
                    field_at(&result, "errorCode")
                        .and_then(|value| text(Some(value)))
                        .and_then(|value| value.to_utf8().ok()),
                    Some("CYCLIC_EFFECT_DEPENDENCY".to_string()),
                    "{label}"
                );
                assert_eq!(
                    field_at(&result, "errors").map(Value::to_legacy_canonical),
                    Some(r#"["a","b"]"#.to_string()),
                    "{label}"
                );
            }
            let mut applied = state.clone();
            let result = apply(&mut applied, &command, &inputs);
            assert_eq!(
                field_at(&result, "errorCode")
                    .and_then(|value| text(Some(value)))
                    .and_then(|value| value.to_utf8().ok()),
                Some("CYCLIC_EFFECT_DEPENDENCY".to_string()),
                "{label}"
            );
            assert_eq!(applied.to_json(), before, "{label}");
        }
    }

    #[test]
    fn a_command_that_would_clear_a_cycle_is_rejected_before_it_runs() {
        let mut state = cyclic_state();
        let before = state.to_json();
        let result = apply_prepared(&mut state, &prepared(&CLEAR_CYCLES_SPEC));
        assert_eq!(
            field_at(&result, "errorCode")
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("CYCLIC_EFFECT_DEPENDENCY".to_string())
        );
        assert_eq!(state.to_json(), before);
    }

    #[test]
    fn diagnostics_still_inspect_a_cyclic_state() {
        let state = cyclic_state();
        let before = state.to_json();
        let failure = crate::lifecycle::post_command(&state).unwrap_err();
        assert_eq!(failure.error_code, "CYCLIC_EFFECT_DEPENDENCY");
        assert_eq!(
            failure.errors,
            vec![Wtf16::from_utf8("a"), Wtf16::from_utf8("b")]
        );
        let _ = crate::invariants::check_invariants(&state);
        assert_eq!(state.to_json(), before);
    }

    #[test]
    fn cyclic_replay_base_rejects_without_mutation() {
        let mut base = cyclic_state();
        base.remove("journal");
        base.remove("applied");
        let mut state = cyclic_state();
        state.set(
            "journal",
            object(vec![
                ("base", base.to_value()),
                ("entries", Value::Array(Vec::new())),
            ]),
        );
        let before = state.to_json();
        let result = replay(&mut state);
        assert_eq!(
            field_at(&result, "errorCode")
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("CYCLIC_EFFECT_DEPENDENCY".to_string())
        );
        assert_eq!(state.to_json(), before);
    }

    #[test]
    fn malformed_effect_identities_reject_queries_and_execution() {
        for (effect, expected) in [
            (
                r#"{"kind":"poison"}"#,
                "state.effects.0.id: effect identity is invalid",
            ),
            (
                r#"{"id":7,"kind":"poison"}"#,
                "state.effects.0.id: effect identity is invalid",
            ),
            (
                r#"{"id":"","kind":"poison"}"#,
                "state.effects.0.id: effect identity is invalid",
            ),
            (
                r#"{"id":"a"},{"id":"a"}"#,
                "state.effects.1.id: duplicate effect identity",
            ),
            (
                r#""not-an-object""#,
                "state.effects.0: effect must be an object",
            ),
        ] {
            let state = State::parse(&format!(r#"{{"v":4,"effects":[{effect}]}}"#)).unwrap();
            let errors = query_state_errors(&state).expect(expected);
            assert_eq!(errors.len(), 1, "{expected}");
            assert_eq!(errors[0].to_utf8().unwrap(), expected);
            assert!(execution_state_errors(&state).is_some(), "{expected}");
        }
    }

    #[test]
    fn effect_identity_validation_preserves_wtf16() {
        let state = State::parse(
            r#"{"v":4,"effects":[{"id":"\ud800","kind":"poison"},{"id":"\\uD800","kind":"poison"}]}"#,
        )
        .unwrap();
        assert!(query_state_errors(&state).is_none());
    }

    #[test]
    fn the_official_pukka_effect_kind_is_accepted() {
        let state = State::parse(
            r#"{"v":4,"effects":[{"id":"pukka-1","kind":"pukka-death","sourceId":"1","characterId":"goon","start":{"phase":"night","number":1},"active":true}]}"#,
        )
        .unwrap();
        assert!(query_state_errors(&state).is_none());
    }

    #[test]
    fn the_madness_effect_kind_is_accepted() {
        let state = State::parse(
            r#"{"v":4,"effects":[{"id":"mad-1","kind":"madness","sourceId":"1","targetId":"2","characterId":"artist","day":2,"start":{"phase":"night","number":2},"active":true}]}"#,
        )
        .unwrap();
        assert!(query_state_errors(&state).is_none());
    }

    #[test]
    fn committed_legacy_journal_replays() {
        let raw = include_str!("../../../src/core/engine/fixtures/legacy-setup-zero-game.json");
        let mut state = State::parse(raw).unwrap();
        let result = replay(&mut state);
        assert_eq!(
            result_field_bool(&result, "ok"),
            Some(true),
            "{}",
            result.to_wire()
        );
    }

    #[test]
    fn invalid_drafts_are_rejected_by_the_shared_lifecycle() {
        let mut state = state();
        let before = state.to_json();
        let result = apply_prepared(&mut state, &prepared(&INVALIDATING_SPEC));
        assert_eq!(result_status(&result).as_deref(), Some("rejected"));
        assert_eq!(
            field_at(&result, "errorCode")
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("invariant-violation".to_string())
        );
        assert_eq!(state.to_json(), before);
    }

    #[test]
    fn prepare_policies_keep_their_own_order() {
        let inputs = Inputs::parse(INPUTS).unwrap();
        let command = Value::parse(r#"{"id":"  ","type":"__unknown"}"#).unwrap();
        assert_eq!(
            prepare(&command, &inputs).unwrap_err().error_code,
            "command-unknown"
        );
        assert_eq!(
            prepare_envelope(&command, &inputs).unwrap_err().error_code,
            "command-missing-id"
        );
    }

    #[test]
    fn set_notes_apply_keeps_payload_first() {
        let mut state = state();
        let before = state.to_json();
        let command = Value::parse(r#"{"type":"setNotes","payload":{"notes":1}}"#).unwrap();
        let result = apply(&mut state, &command, &Inputs::parse(INPUTS).unwrap());
        assert_eq!(
            field_at(&result, "errorCode")
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("command-payload-type".to_string())
        );
        assert_eq!(state.to_json(), before);
    }

    #[test]
    fn non_set_notes_apply_keeps_envelope_first() {
        let mut state = state();
        let before = state.to_json();
        let command =
            Value::parse(r#"{"id":"  ","type":"startGame","payload":"invalid"}"#).unwrap();
        let result = apply(&mut state, &command, &Inputs::parse(INPUTS).unwrap());
        assert_eq!(
            field_at(&result, "errorCode")
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("command-missing-id".to_string())
        );
        assert_eq!(state.to_json(), before);
    }

    #[test]
    fn validate_keeps_conflict_before_payload_validation() {
        let state = State::parse(
            r#"{"v":4,"phase":"day","notes":"old","applied":{"c1":{"type":"setNotes","at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","identity":"00000000000000000000000000000000","followUp":null,"result":null,"undoable":false}},"journal":{"base":null,"entries":[]}}"#,
        )
        .unwrap();
        let command =
            Value::parse(r#"{"id":"c1","type":"setNotes","payload":{"notes":1}}"#).unwrap();
        let result = validate(&state, &command, &Inputs::parse(INPUTS).unwrap());
        assert_eq!(
            field_at(&result, "errorCode")
                .and_then(|value| text(Some(value)))
                .and_then(|value| value.to_utf8().ok()),
            Some("command-id-conflict".to_string())
        );
    }

    #[test]
    fn diagnostic_inspection_separates_unsupported_execution_state() {
        let state = State::parse(
            r#"{"v":4,"phase":"day","notes":"old","applied":{},"journal":{"base":null,"entries":[]},"effects":[{"id":"vig","kind":"drunk","vigormortis":true,"start":{"phase":"night","number":1},"active":true}]}"#,
        )
        .unwrap();
        assert!(execution_state_errors(&state).is_some());
        let diagnostic = crate::lifecycle::post_command(&state);
        assert!(
            diagnostic
                .as_ref()
                .err()
                .is_none_or(|failure| failure.error_code != "unsupported-state")
        );
    }

    #[test]
    fn replay_preserves_each_commands_pre_state_seed() {
        TEST_SPEC_OVERRIDE.with(|slot| *slot.borrow_mut() = Some(&RANDOM_SPEC));
        let inputs = Inputs::parse(INPUTS).unwrap();
        let mut base = state();
        base.remove("journal");
        base.remove("applied");
        let entry = |id: &str| {
            Value::parse(&format!(
                r#"{{"id":"{id}","type":"testRandom","payload":{{}},"at":"2026-11-28T00:00:00.000Z","rulesetVersion":"{RULESET_VERSION}","fingerprint":"{{\"payload\":{{}},\"rulesetVersion\":\"{RULESET_VERSION}\",\"type\":\"testRandom\"}}","undoable":false}}"#
            ))
            .unwrap()
        };
        let first = entry("random-1");
        let second = entry("random-2");
        let mut journaled = base.clone();
        journaled.set(
            "journal",
            object(vec![
                ("base", base.to_value()),
                ("entries", Value::Array(vec![first.clone(), second.clone()])),
            ]),
        );
        let mut replayed = journaled.clone();
        let replay_result = replay(&mut replayed);
        assert_eq!(result_field_bool(&replay_result, "ok"), Some(true));

        let mut sequential = base.clone();
        for entry in [first, second] {
            let fields = entries(&entry).unwrap();
            let command = Value::Object(vec![
                (field_key("id"), field(fields, "id").unwrap().clone()),
                (field_key("type"), field(fields, "type").unwrap().clone()),
                (
                    field_key("payload"),
                    field(fields, "payload").unwrap().clone(),
                ),
                (field_key("at"), field(fields, "at").unwrap().clone()),
                (
                    field_key("rulesetVersion"),
                    field(fields, "rulesetVersion").unwrap().clone(),
                ),
            ]);
            let result = apply(&mut sequential, &command, &inputs);
            assert_eq!(result_status(&result).as_deref(), Some("allowed"));
        }
        assert_eq!(
            replayed.get("notes").map(Value::to_legacy_canonical),
            sequential.get("notes").map(Value::to_legacy_canonical)
        );
        TEST_SPEC_OVERRIDE.with(|slot| *slot.borrow_mut() = None);
    }

    fn replay_inputs(id: &str) -> Inputs {
        Inputs {
            timestamp: Wtf16::from_utf8("2026-11-28T00:00:00.000Z"),
            seed: Wtf16::from_utf8("seed"),
            id: Wtf16::from_utf8(id),
        }
    }

    fn ledger_entry(kind: &str) -> Value {
        object(vec![
            ("type", string(kind)),
            ("at", string("2026-11-28T00:00:00.000Z")),
            ("rulesetVersion", string(RULESET_VERSION)),
            ("identity", string("00000000000000000000000000000000")),
            ("followUp", Value::Null),
            ("result", Value::Null),
            ("undoable", Value::Bool(false)),
        ])
    }

    fn applied_ids(state: &State) -> Vec<String> {
        entries(state.get("applied").unwrap_or(&Value::Null))
            .unwrap_or(&[])
            .iter()
            .map(|(id, _)| id.to_utf8().unwrap_or_default())
            .collect()
    }

    fn journal_base_applied_ids(state: &State) -> Vec<String> {
        let base = state
            .get("journal")
            .and_then(entries)
            .and_then(|journal| field(journal, "base"))
            .and_then(|base| State::from_value(base.clone()).ok());
        match base {
            Some(base) => applied_ids(&base),
            None => Vec::new(),
        }
    }

    #[test]
    fn a_reset_history_entry_replaces_the_replayed_ledger() {
        use crate::tb::setup::tests_support::game;

        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let notes =
            Value::parse(r#"{"id":"n1","type":"setNotes","payload":{"notes":"one"}}"#).unwrap();
        let reset = Value::parse(r#"{"id":"ng","type":"newGame","payload":{"count":5}}"#).unwrap();
        let notes_entry = journal_record(&prepare(&notes, &replay_inputs("n1")).unwrap());
        let reset_entry = journal_record(&prepare(&reset, &replay_inputs("ng")).unwrap());
        let mut state = base.clone();
        state.set(
            "journal",
            object(vec![
                ("base", base.to_value()),
                ("entries", Value::Array(vec![notes_entry, reset_entry])),
            ]),
        );

        let result = replay(&mut state);
        assert_eq!(
            result_field_bool(&result, "ok"),
            Some(true),
            "{}",
            result.to_wire()
        );
        assert_eq!(applied_ids(&state), vec!["ng".to_string()]);
        assert_eq!(journal_base_applied_ids(&state), vec!["ng".to_string()]);
    }

    #[test]
    fn an_import_entry_adopts_the_imported_ledger() {
        use crate::tb::setup::tests_support::game;

        let mut imported = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        imported.set(
            "applied",
            object(vec![("zero-1", ledger_entry("setNotes"))]),
        );
        let save = object(vec![
            ("format", string("pocket-grimoire")),
            ("version", Value::Number(4.0)),
            ("game", imported.to_value()),
        ]);
        let import = object(vec![
            ("id", string("ig")),
            ("type", string("importGame")),
            (
                "payload",
                object(vec![(
                    "text",
                    Value::String(Wtf16::from_utf8(&save.to_wire())),
                )]),
            ),
        ]);
        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let notes =
            Value::parse(r#"{"id":"n1","type":"setNotes","payload":{"notes":"one"}}"#).unwrap();
        let notes_entry = journal_record(&prepare(&notes, &replay_inputs("n1")).unwrap());
        let import_entry = journal_record(&prepare(&import, &replay_inputs("ig")).unwrap());
        let mut state = base.clone();
        state.set(
            "journal",
            object(vec![
                ("base", base.to_value()),
                ("entries", Value::Array(vec![notes_entry, import_entry])),
            ]),
        );

        let result = replay(&mut state);
        assert_eq!(
            result_field_bool(&result, "ok"),
            Some(true),
            "{}",
            result.to_wire()
        );
        let mut ids = applied_ids(&state);
        ids.sort();
        assert_eq!(ids, vec!["ig".to_string(), "zero-1".to_string()]);
        let mut base_ids = journal_base_applied_ids(&state);
        base_ids.sort();
        assert_eq!(base_ids, ids);
    }

    fn import_command(id: &str, imported: &State) -> Value {
        let save = object(vec![
            ("format", string("pocket-grimoire")),
            ("version", Value::Number(4.0)),
            ("game", imported.to_value()),
        ]);
        object(vec![
            ("id", string(id)),
            ("type", string("importGame")),
            (
                "payload",
                object(vec![(
                    "text",
                    Value::String(Wtf16::from_utf8(&save.to_wire())),
                )]),
            ),
        ])
    }

    fn replay_state_with_entries(base: &State, entries: Vec<Value>) -> State {
        let mut state = base.clone();
        state.set(
            "journal",
            object(vec![
                ("base", base.to_value()),
                ("entries", Value::Array(entries)),
            ]),
        );
        let result = replay(&mut state);
        assert_eq!(
            result_field_bool(&result, "ok"),
            Some(true),
            "{}",
            result.to_wire()
        );
        state
    }

    fn applied_record_type(state: &State, id: &str) -> Option<String> {
        let (_, record) = entries(state.get("applied").unwrap_or(&Value::Null))?
            .iter()
            .find(|(name, _)| name.to_utf8().as_deref() == Ok(id))?;
        text(field(entries(record)?, "type")).and_then(|value| value.to_utf8().ok())
    }

    fn padded_ledger_entry(pad: &str) -> Value {
        let mut record = ledger_entry("imported-marker");
        if let Value::Object(fields) = &mut record
            && let Some((_, slot)) = fields
                .iter_mut()
                .find(|(name, _)| name.to_utf8().as_deref() == Ok("followUp"))
        {
            *slot = object(vec![("pad", Value::String(Wtf16::from_utf8(pad)))]);
        }
        record
    }

    #[test]
    fn a_reset_discards_a_large_ledger_without_a_size_rejection() {
        use crate::tb::setup::tests_support::game;

        let pad = "x".repeat(200);
        let applied = (0..8_500)
            .map(|index| {
                (
                    field_key(&format!("old-{index}")),
                    padded_ledger_entry(&pad),
                )
            })
            .collect::<Vec<_>>();
        let mut base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        base.set("applied", Value::Object(applied));
        let reset = Value::parse(r#"{"id":"ng","type":"newGame","payload":{"count":5}}"#).unwrap();
        let reset_entry = journal_record(&prepare(&reset, &replay_inputs("ng")).unwrap());
        let state = replay_state_with_entries(&base, vec![reset_entry]);

        assert_eq!(applied_ids(&state), vec!["ng".to_string()]);
        assert!(state.to_json().len() < 100_000);
    }

    #[test]
    fn an_imported_ledger_counts_once_in_the_final_size() {
        use crate::tb::setup::tests_support::game;

        let pad = "x".repeat(200);
        let mut imported = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let applied = (0..8_500)
            .map(|index| {
                (
                    field_key(&format!("old-{index}")),
                    padded_ledger_entry(&pad),
                )
            })
            .collect::<Vec<_>>();
        imported.set("applied", Value::Object(applied));
        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let import = import_command("ig", &imported);
        let entry = journal_record(&prepare(&import, &replay_inputs("ig")).unwrap());
        let state = replay_state_with_entries(&base, vec![entry]);

        assert_eq!(applied_ids(&state).len(), 8_501);
        assert!(state.to_json().len() < 8_388_608);
    }

    #[test]
    fn a_reset_entry_replaces_a_colliding_imported_ledger_id() {
        use crate::tb::setup::tests_support::game;

        let mut imported = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        imported.set(
            "applied",
            object(vec![("ig", ledger_entry("imported-marker"))]),
        );
        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let import = import_command("ig", &imported);
        let entry = journal_record(&prepare(&import, &replay_inputs("ig")).unwrap());
        let state = replay_state_with_entries(&base, vec![entry]);

        assert_eq!(applied_ids(&state), vec!["ig".to_string()]);
        assert_eq!(
            applied_record_type(&state, "ig").as_deref(),
            Some("importGame")
        );
        assert!(Value::parse(&state.to_json()).is_ok());
    }

    #[test]
    fn a_later_entry_replaces_an_imported_ledger_id() {
        use crate::tb::setup::tests_support::game;

        let mut imported = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        imported.set(
            "applied",
            object(vec![("zero-1", ledger_entry("imported-marker"))]),
        );
        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let import = import_command("ig", &imported);
        let import_entry = journal_record(&prepare(&import, &replay_inputs("ig")).unwrap());
        let notes =
            Value::parse(r#"{"id":"zero-1","type":"setNotes","payload":{"notes":"later"}}"#)
                .unwrap();
        let notes_entry = journal_record(&prepare(&notes, &replay_inputs("zero-1")).unwrap());
        let state = replay_state_with_entries(&base, vec![import_entry, notes_entry]);

        let mut ids = applied_ids(&state);
        ids.sort();
        assert_eq!(ids, vec!["ig".to_string(), "zero-1".to_string()]);
        assert_eq!(
            applied_record_type(&state, "zero-1").as_deref(),
            Some("setNotes")
        );
    }

    #[test]
    fn a_known_id_dropped_by_a_reset_can_be_reused() {
        use crate::tb::setup::tests_support::game;

        let reused =
            Value::parse(r#"{"id":"old-1","type":"setNotes","payload":{"notes":"two"}}"#).unwrap();
        let reused_prepared = prepare(&reused, &replay_inputs("old-1")).unwrap();
        let base_record = object(vec![
            ("type", string("setNotes")),
            ("at", string("2026-11-28T00:00:00.000Z")),
            ("rulesetVersion", string(RULESET_VERSION)),
            ("identity", Value::String(reused_prepared.identity.clone())),
            ("followUp", Value::Null),
            ("result", Value::Null),
            ("undoable", Value::Bool(false)),
        ]);
        let mut base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        base.set("applied", object(vec![("old-1", base_record)]));
        let reset = Value::parse(r#"{"id":"ng","type":"newGame","payload":{"count":5}}"#).unwrap();
        let reset_entry = journal_record(&prepare(&reset, &replay_inputs("ng")).unwrap());
        let reused_entry = journal_record(&reused_prepared);
        let state = replay_state_with_entries(&base, vec![reset_entry, reused_entry]);

        let mut ids = applied_ids(&state);
        ids.sort();
        assert_eq!(ids, vec!["ng".to_string(), "old-1".to_string()]);
        assert_eq!(
            applied_record_type(&state, "old-1").as_deref(),
            Some("setNotes")
        );
    }

    #[test]
    fn a_rejected_commit_can_restore_the_ledger() {
        let mut ledger = ReplayLedger::new(object(Vec::new()), object(Vec::new()));
        let id = Wtf16::from_utf8("entry-1");
        let record = object(vec![("type", string("setNotes"))]);
        let entry = object(vec![("id", string("entry-1"))]);
        let applied_undo = ledger.push_applied(id.clone(), record.clone());
        let entries_undo = ledger.push_journal(entry.clone(), false);
        assert_eq!(ledger.applied.len(), 1);
        assert_eq!(ledger.entries.len(), 1);

        ledger.undo_journal(entries_undo);
        ledger.undo_applied(applied_undo);
        assert_eq!(ledger.applied.len(), 0);
        assert_eq!(ledger.entries.len(), 0);
        assert_eq!(ledger.applied_len(), 2);
        assert_eq!(ledger.entries_len(), 2);
        assert!(!ledger.applied_ids.contains(&id));
        assert!(!ledger.known.contains(&id));

        let _ = ledger.push_applied(id.clone(), record.clone());
        let later = object(vec![("type", string("setNotes")), ("at", string("later"))]);
        let undo = ledger.push_applied(id.clone(), later);
        assert_eq!(ledger.applied.len(), 1);
        ledger.undo_applied(undo);
        assert_eq!(ledger.applied[0].1.to_wire(), record.to_wire());
        assert!(ledger.known.contains(&id));

        let _ = ledger.push_journal(entry.clone(), false);
        let next = object(vec![("id", string("entry-2"))]);
        let undo = ledger.push_journal(next.clone(), true);
        assert_eq!(ledger.entries.last().unwrap().to_wire(), next.to_wire());
        ledger.undo_journal(undo);
        assert_eq!(ledger.entries.last().unwrap().to_wire(), entry.to_wire());
    }

    #[test]
    fn the_split_ledger_metrics_match_the_assembled_state() {
        let mut lean = state();
        lean.set("applied", Value::Object(Vec::new()));
        lean.set(
            "journal",
            object(vec![
                ("base", Value::Null),
                ("entries", Value::Array(Vec::new())),
            ]),
        );
        let mut ledger = ReplayLedger::new(
            Value::Object(Vec::new()),
            object(vec![("v", Value::Number(4.0)), ("phase", string("day"))]),
        );
        let journal_entry = object(vec![
            ("id", string("entry-1")),
            ("type", string("setNotes")),
            ("payload", object(vec![("notes", string("note"))])),
            ("at", string("2026-11-28T00:00:00.000Z")),
            ("rulesetVersion", string("tb-bmr-snv-2026-11-24")),
            ("fingerprint", string("{}")),
            ("undoable", Value::Bool(false)),
        ]);
        let _ = ledger.push_journal(journal_entry.clone(), false);
        let _ = ledger.push_journal(journal_entry, true);
        let _ = ledger.push_applied(
            Wtf16::from_utf8("entry-1"),
            object(vec![
                ("type", string("setNotes")),
                ("undoable", Value::Bool(false)),
            ]),
        );
        let assembled = ledger.assemble(&lean);
        assert_eq!(ledger.composed_len(&lean), assembled.to_json().len());
        assert_eq!(ledger.composed_shape(&lean), assembled.value().shape());
        assert_eq!(
            ledger.applied_len(),
            Value::Object(ledger.applied.clone()).to_wire().len()
        );
        assert_eq!(ledger.journal_len(), ledger.journal_value().to_wire().len());
    }
    #[test]
    fn the_incremental_notes_length_matches_serialization() {
        use crate::tb::setup::tests_support::game;

        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let inputs =
            Inputs::parse(r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"len"}"#)
                .unwrap();
        for (before, notes) in [
            (None, "a"),
            (Some("a"), "longer"),
            (Some("ж"), "🙂"),
            (Some(""), ""),
        ] {
            let mut state = base.clone();
            match before {
                Some(text_value) => state.set("notes", string(text_value)),
                None => {
                    state.remove("notes");
                }
            }
            let (lean, _ledger) = ReplayLedger::for_open(state);
            let lean_len = lean.to_json().len();
            let command = object(vec![
                ("id", string("len")),
                ("type", string("setNotes")),
                ("payload", object(vec![("notes", string(notes))])),
            ]);
            let prepared = prepare_envelope(&command, &inputs).unwrap();
            let draft = run_draft(&lean, &prepared, &|_| true).unwrap();
            let incremental = lean_len as isize + notes_len_delta(&lean, &draft.state);
            assert_eq!(
                incremental,
                draft.state.to_json().len() as isize,
                "notes {notes:?}, before {before:?}"
            );
        }
    }

    #[test]
    fn a_notes_commit_keeps_the_validated_cache() {
        use crate::tb::setup::tests_support::game;

        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let (lean, ledger) = ReplayLedger::for_open(base);
        let mut slot = HandleSlot {
            lean,
            original: None,
            lean_len: 0,
            ledger,
            revision: 0,
            validation: None,
        };
        assert!(matches!(validation_for(&mut slot), Validation::Ok));
        assert!(slot.validation.is_some());

        let command_json = r#"{"id":"cache-1","type":"setNotes","payload":{"notes":"cache"}}"#;
        let command = Value::parse(command_json).unwrap();
        let inputs = Inputs::parse(
            r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"cache-1"}"#,
        )
        .unwrap();
        let response = apply_slot(&mut slot, &command, &inputs);
        assert_eq!(result_status(&response).as_deref(), Some("allowed"));
        assert_eq!(slot.revision, 1);
        assert!(matches!(slot.validation, Some(Validation::Ok)));

        let rejected = Value::parse(r#"{"id":"cache-2","type":"unknown","payload":{}}"#).unwrap();
        let rejected_inputs = Inputs::parse(
            r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"cache-2"}"#,
        )
        .unwrap();
        let rejected_response = apply_slot(&mut slot, &rejected, &rejected_inputs);
        assert_ne!(
            result_status(&rejected_response).as_deref(),
            Some("allowed")
        );
        assert_eq!(slot.revision, 1);
        assert!(matches!(slot.validation, Some(Validation::Ok)));
    }

    #[test]
    fn a_handle_open_rejects_malformed_state() {
        let mut table = HandleTable::new();
        let response = Value::parse(&table.open(HANDLE_VERSION, "{")).unwrap();
        assert_eq!(result_field_bool(&response, "ok"), Some(false));
    }

    #[test]
    fn a_handle_rejects_a_malformed_applied_ledger() {
        use crate::tb::setup::tests_support::game;

        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let mut malformed = base.clone();
        malformed.set("applied", object(vec![("bad", Value::Null)]));
        let command_json = r#"{"id":"h9","type":"setNotes","payload":{"notes":"x"}}"#;
        let inputs_json = r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"h9"}"#;

        let mut table = HandleTable::new();
        let opened = Value::parse(&table.open(HANDLE_VERSION, &malformed.to_json())).unwrap();
        let handle = match field(entries(&opened).unwrap(), "handle") {
            Some(Value::Number(value)) => *value as u64,
            other => panic!("missing handle: {other:?}"),
        };
        let applied =
            Value::parse(&table.apply(HANDLE_VERSION, handle, command_json, inputs_json)).unwrap();
        let result = field(entries(&applied).unwrap(), "result").unwrap();
        assert_eq!(
            text(field(entries(result).unwrap(), "status"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("rejected")
        );
        assert_eq!(
            text(field(entries(result).unwrap(), "errorCode"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("unsupported-state")
        );
    }

    #[test]
    fn a_handle_export_before_a_command_preserves_a_state_without_a_ledger() {
        use crate::tb::setup::tests_support::game;

        let mut bare = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        bare.remove("journal");
        bare.remove("applied");
        let mut table = HandleTable::new();
        let opened = Value::parse(&table.open(HANDLE_VERSION, &bare.to_json())).unwrap();
        let handle = match field(entries(&opened).unwrap(), "handle") {
            Some(Value::Number(value)) => *value as u64,
            other => panic!("missing handle: {other:?}"),
        };
        let exported = Value::parse(&table.export(HANDLE_VERSION, handle)).unwrap();
        let state = field(entries(&exported).unwrap(), "state").unwrap();
        assert_eq!(state.to_wire(), bare.to_value().to_wire());
    }

    #[test]
    fn handle_per_entry_replay_matches_the_stateless_ledger() {
        let raw = include_str!("../../../src/core/engine/fixtures/legacy-setup-zero-game.json");
        let fixture = State::parse(raw).unwrap();
        let journal = fixture.get("journal").unwrap().clone();
        let journal_fields = entries(&journal).unwrap();
        let base = field(journal_fields, "base").unwrap().clone();
        let list = match field(journal_fields, "entries") {
            Some(Value::Array(list)) => list.clone(),
            other => panic!("missing journal entries: {other:?}"),
        };

        let mut stateless = fixture.clone();
        let replayed = replay(&mut stateless);
        assert_eq!(
            result_field_bool(&replayed, "ok"),
            Some(true),
            "{}",
            replayed.to_wire()
        );

        let mut table = HandleTable::new();
        let opened = Value::parse(&table.open(HANDLE_VERSION, &base.to_wire())).unwrap();
        let handle = match field(entries(&opened).unwrap(), "handle") {
            Some(Value::Number(value)) => *value as u64,
            other => panic!("missing handle: {other:?}"),
        };
        for entry in list.iter() {
            let fields = entries(entry).unwrap();
            let id = text(field(fields, "id")).unwrap_or_default();
            let command = object(vec![
                ("id", field(fields, "id").cloned().unwrap_or(Value::Null)),
                (
                    "type",
                    field(fields, "type").cloned().unwrap_or(Value::Null),
                ),
                (
                    "payload",
                    field(fields, "payload").cloned().unwrap_or(Value::Null),
                ),
                ("at", field(fields, "at").cloned().unwrap_or(Value::Null)),
                (
                    "rulesetVersion",
                    field(fields, "rulesetVersion")
                        .cloned()
                        .unwrap_or(Value::Null),
                ),
            ]);
            let inputs = object(vec![
                (
                    "timestamp",
                    field(fields, "at").cloned().unwrap_or(Value::Null),
                ),
                ("seed", Value::String(Wtf16::from_utf8("bench"))),
                ("id", Value::String(id)),
            ]);
            let response = Value::parse(&table.apply(
                HANDLE_VERSION,
                handle,
                &command.to_wire(),
                &inputs.to_wire(),
            ))
            .unwrap();
            let result = field(entries(&response).unwrap(), "result").unwrap();
            assert_eq!(
                text(field(entries(result).unwrap(), "status"))
                    .and_then(|value| value.to_utf8().ok())
                    .as_deref(),
                Some("allowed"),
                "{}",
                response.to_wire()
            );
        }

        let exported = Value::parse(&table.export(HANDLE_VERSION, handle)).unwrap();
        let handle_state = field(entries(&exported).unwrap(), "state").unwrap();
        assert_eq!(
            handle_state.to_canonical(),
            stateless.to_value().to_canonical(),
            "handle replay state"
        );
        let applied = field(entries(handle_state).unwrap_or(&[]), "applied")
            .and_then(entries)
            .unwrap_or(&[]);
        assert_eq!(
            field(entries(handle_state).unwrap_or(&[]), "log"),
            fixture.get("log"),
            "handle replay log"
        );
        assert_eq!(applied.len(), 18, "handle replay ledger");
        for (id, record) in applied {
            let fields = entries(record).unwrap_or(&[]);
            assert_eq!(
                field(fields, "followUp"),
                Some(&Value::Null),
                "{}",
                id.to_utf8().unwrap_or_default()
            );
        }
    }

    #[test]
    fn a_handle_rejects_malformed_applied_and_journal_containers() {
        use crate::tb::setup::tests_support::game;

        let command_json = r#"{"id":"c1","type":"setNotes","payload":{"notes":"x"}}"#;
        let inputs_json = r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"c1"}"#;
        for mutate in [
            |state: &mut State| state.set("applied", Value::Array(Vec::new())),
            |state: &mut State| state.set("journal", string("x")),
            |state: &mut State| {
                state.set(
                    "journal",
                    object(vec![("base", Value::Null), ("entries", object(Vec::new()))]),
                )
            },
        ] {
            let mut malformed = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
            mutate(&mut malformed);
            let mut table = HandleTable::new();
            let opened = Value::parse(&table.open(HANDLE_VERSION, &malformed.to_json())).unwrap();
            let handle = match field(entries(&opened).unwrap(), "handle") {
                Some(Value::Number(value)) => *value as u64,
                other => panic!("missing handle: {other:?}"),
            };
            for (label, response) in [
                (
                    "apply",
                    table.apply(HANDLE_VERSION, handle, command_json, inputs_json),
                ),
                (
                    "preview",
                    table.preview(HANDLE_VERSION, handle, command_json, inputs_json),
                ),
                (
                    "validate",
                    table.validate(HANDLE_VERSION, handle, command_json, inputs_json),
                ),
            ] {
                let parsed = Value::parse(&response).unwrap();
                let result = field(entries(&parsed).unwrap(), "result").unwrap_or(&parsed);
                assert_eq!(
                    text(field(entries(result).unwrap(), "errorCode"))
                        .and_then(|value| value.to_utf8().ok())
                        .as_deref(),
                    Some("unsupported-state"),
                    "{label}"
                );
            }
        }
    }

    #[test]
    fn a_rejected_first_commit_restores_the_created_journal_base() {
        use crate::tb::setup::tests_support::game;

        let mut large = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        large.set("notes", string(&"n".repeat(4_200_000)));
        let mut table = HandleTable::new();
        let opened = Value::parse(&table.open(HANDLE_VERSION, &large.to_json())).unwrap();
        let handle = match field(entries(&opened).unwrap(), "handle") {
            Some(Value::Number(value)) => *value as u64,
            other => panic!("missing handle: {other:?}"),
        };
        let before = table.export(HANDLE_VERSION, handle);
        let command_json = format!(
            r#"{{"id":"big1","type":"setNotes","payload":{{"notes":"{}"}}}}"#,
            "x".repeat(4_200_000)
        );
        let inputs_json = r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"big1"}"#;
        let applied =
            Value::parse(&table.apply(HANDLE_VERSION, handle, &command_json, inputs_json)).unwrap();
        let result = field(entries(&applied).unwrap(), "result").unwrap();
        assert_eq!(
            text(field(entries(result).unwrap(), "status"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("rejected")
        );
        assert_eq!(
            text(field(entries(result).unwrap(), "errorCode"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("limit")
        );
        let after = table.export(HANDLE_VERSION, handle);
        assert_eq!(after, before);
    }

    #[test]
    fn a_handle_export_before_a_command_equals_the_opened_state() {
        use crate::tb::setup::tests_support::game;

        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let mut table = HandleTable::new();
        let opened = Value::parse(&table.open(HANDLE_VERSION, &base.to_json())).unwrap();
        let handle = match field(entries(&opened).unwrap(), "handle") {
            Some(Value::Number(value)) => *value as u64,
            other => panic!("missing handle: {other:?}"),
        };
        let exported = Value::parse(&table.export(HANDLE_VERSION, handle)).unwrap();
        let state = field(entries(&exported).unwrap(), "state").unwrap();
        assert_eq!(state.to_wire(), base.to_value().to_wire());
    }

    #[test]
    fn a_handle_reset_export_matches_the_stateless_path() {
        use crate::tb::setup::tests_support::game;

        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let command_json = r#"{"id":"ng","type":"newGame","payload":{"count":5}}"#;
        let inputs_json = r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"ng"}"#;
        let command = Value::parse(command_json).unwrap();
        let inputs = Inputs::parse(inputs_json).unwrap();

        let mut table = HandleTable::new();
        let opened = Value::parse(&table.open(HANDLE_VERSION, &base.to_json())).unwrap();
        let handle = match field(entries(&opened).unwrap(), "handle") {
            Some(Value::Number(value)) => *value as u64,
            other => panic!("missing handle: {other:?}"),
        };
        let applied =
            Value::parse(&table.apply(HANDLE_VERSION, handle, command_json, inputs_json)).unwrap();
        let result = field(entries(&applied).unwrap(), "result").unwrap();
        assert_eq!(
            text(field(entries(result).unwrap(), "status"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("allowed")
        );
        let exported = Value::parse(&table.export(HANDLE_VERSION, handle)).unwrap();
        let state = field(entries(&exported).unwrap(), "state").unwrap();

        let mut full = base.clone();
        let response = apply(&mut full, &command, &inputs);
        assert_eq!(
            text(field(entries(&response).unwrap(), "status"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("allowed")
        );
        assert_eq!(state.to_wire(), full.to_value().to_wire());
    }

    #[test]
    fn a_handle_enforces_the_aggregate_request_limit() {
        use crate::tb::setup::tests_support::game;

        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let mut table = HandleTable::new();
        let opened = Value::parse(&table.open(HANDLE_VERSION, &base.to_json())).unwrap();
        let handle = match field(entries(&opened).unwrap(), "handle") {
            Some(Value::Number(value)) => *value as u64,
            other => panic!("missing handle: {other:?}"),
        };
        let big = " ".repeat(crate::command::MAX_REQUEST_BYTES);
        let response = Value::parse(&table.apply(HANDLE_VERSION, handle, &big, &big)).unwrap();
        assert_eq!(result_field_bool(&response, "ok"), Some(false));
        assert_eq!(
            text(field(entries(&response).unwrap(), "category"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("handle-limit")
        );
    }

    #[test]
    fn a_handle_round_trip_matches_the_stateless_path() {
        use crate::tb::setup::tests_support::game;

        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let command_json = r#"{"id":"h1","type":"setNotes","payload":{"notes":"hello"}}"#;
        let inputs_json = r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"h1"}"#;
        let command = Value::parse(command_json).unwrap();
        let inputs = Inputs::parse(inputs_json).unwrap();

        let mut table = HandleTable::new();
        let opened = Value::parse(&table.open(HANDLE_VERSION, &base.to_json())).unwrap();
        let handle = match field(entries(&opened).unwrap(), "handle") {
            Some(Value::Number(value)) => *value as u64,
            other => panic!("missing handle: {other:?}"),
        };
        let applied =
            Value::parse(&table.apply(HANDLE_VERSION, handle, command_json, inputs_json)).unwrap();
        let result = field(entries(&applied).unwrap(), "result").unwrap();
        assert_eq!(
            text(field(entries(result).unwrap(), "status"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("allowed")
        );

        let exported = Value::parse(&table.export(HANDLE_VERSION, handle)).unwrap();
        let state = field(entries(&exported).unwrap(), "state").unwrap();

        let mut full = base.clone();
        let response = apply(&mut full, &command, &inputs);
        assert_eq!(
            text(field(entries(&response).unwrap(), "status"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("allowed")
        );
        assert_eq!(state.to_wire(), full.to_value().to_wire());

        let again =
            Value::parse(&table.apply(HANDLE_VERSION, handle, command_json, inputs_json)).unwrap();
        let again_result = field(entries(&again).unwrap(), "result").unwrap();
        assert_eq!(
            result_field_bool(again_result, "idempotent"),
            Some(true),
            "{}",
            again_result.to_wire().len()
        );
        let exported_again = Value::parse(&table.export(HANDLE_VERSION, handle)).unwrap();
        assert_eq!(exported_again.to_wire(), exported.to_wire());
    }

    #[test]
    fn a_handle_preview_and_validate_match_the_stateless_path() {
        use crate::tb::setup::tests_support::game;

        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let command_json = r#"{"id":"h2","type":"setNotes","payload":{"notes":"hello"}}"#;
        let inputs_json = r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"h2"}"#;
        let command = Value::parse(command_json).unwrap();
        let inputs = Inputs::parse(inputs_json).unwrap();

        let mut table = HandleTable::new();
        let opened = Value::parse(&table.open(HANDLE_VERSION, &base.to_json())).unwrap();
        let handle = match field(entries(&opened).unwrap(), "handle") {
            Some(Value::Number(value)) => *value as u64,
            other => panic!("missing handle: {other:?}"),
        };

        let stateless_validate = validate(&base, &command, &inputs);
        let handle_validate =
            Value::parse(&table.validate(HANDLE_VERSION, handle, command_json, inputs_json))
                .unwrap();
        assert_eq!(handle_validate.to_wire(), stateless_validate.to_wire());

        let stateless_preview = preview(&base, &command, &inputs);
        let handle_preview =
            Value::parse(&table.preview(HANDLE_VERSION, handle, command_json, inputs_json))
                .unwrap();
        assert_eq!(handle_preview.to_wire(), stateless_preview.to_wire());

        let applied =
            Value::parse(&table.apply(HANDLE_VERSION, handle, command_json, inputs_json)).unwrap();
        let applied_fields = entries(&applied).unwrap();
        assert!(field(applied_fields, "result").is_some());
        assert!(field(applied_fields, "state").is_none());
        let again_validate =
            Value::parse(&table.validate(HANDLE_VERSION, handle, command_json, inputs_json))
                .unwrap();
        assert_eq!(result_field_bool(&again_validate, "idempotent"), Some(true));
        let again_preview =
            Value::parse(&table.preview(HANDLE_VERSION, handle, command_json, inputs_json))
                .unwrap();
        assert_eq!(result_field_bool(&again_preview, "idempotent"), Some(true));
    }

    #[test]
    fn a_handle_close_is_idempotent_and_unknown_operations_fail() {
        use crate::tb::setup::tests_support::game;

        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let mut table = HandleTable::new();
        let opened = Value::parse(&table.open(HANDLE_VERSION, &base.to_json())).unwrap();
        let handle = match field(entries(&opened).unwrap(), "handle") {
            Some(Value::Number(value)) => *value as u64,
            other => panic!("missing handle: {other:?}"),
        };
        let closed = Value::parse(&table.close(HANDLE_VERSION, handle)).unwrap();
        assert_eq!(result_field_bool(&closed, "closed"), Some(true));
        let closed_again = Value::parse(&table.close(HANDLE_VERSION, handle)).unwrap();
        assert_eq!(result_field_bool(&closed_again, "closed"), Some(false));
        let missing = Value::parse(&table.export(HANDLE_VERSION, handle)).unwrap();
        assert_eq!(
            text(field(entries(&missing).unwrap(), "category"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("handle-unknown")
        );
        let wrong_version = Value::parse(&table.open(2, &base.to_json())).unwrap();
        assert_eq!(
            text(field(entries(&wrong_version).unwrap(), "category"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("handle-version")
        );
    }

    #[test]
    fn a_handle_lifecycle_releases_every_closed_handle() {
        use crate::tb::setup::tests_support::game;

        let base = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let state_json = base.to_json();
        let mut table = HandleTable::new();
        let mut last = 0;
        for cycle in 0..300 {
            let opened = Value::parse(&table.open(HANDLE_VERSION, &state_json)).unwrap();
            let handle = match field(entries(&opened).unwrap(), "handle") {
                Some(Value::Number(value)) => *value as u64,
                other => panic!("missing handle: {other:?}"),
            };
            assert_eq!(table.slots.len(), 1, "cycle {cycle} opened an extra handle");

            let command_json = format!(
                r#"{{"id":"cycle-{cycle}","type":"setNotes","payload":{{"notes":"notes-{cycle}"}}}}"#
            );
            let inputs_json = format!(
                r#"{{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"cycle-{cycle}"}}"#
            );
            let applied =
                Value::parse(&table.apply(HANDLE_VERSION, handle, &command_json, &inputs_json))
                    .unwrap();
            let result = field(entries(&applied).unwrap(), "result").unwrap();
            assert_eq!(
                result_status(result).as_deref(),
                Some("allowed"),
                "cycle {cycle}"
            );

            let exported = Value::parse(&table.export(HANDLE_VERSION, handle)).unwrap();
            assert_eq!(
                result_field_bool(&exported, "ok"),
                Some(true),
                "cycle {cycle}"
            );

            let closed = Value::parse(&table.close(HANDLE_VERSION, handle)).unwrap();
            assert_eq!(
                result_field_bool(&closed, "closed"),
                Some(true),
                "cycle {cycle}"
            );
            assert!(table.slots.is_empty(), "cycle {cycle} leaked a handle");
            last = handle;
        }
        assert!(
            table.slots.is_empty(),
            "closed handles remained in the table"
        );

        let missing = Value::parse(&table.export(HANDLE_VERSION, last)).unwrap();
        assert_eq!(result_field_bool(&missing, "ok"), Some(false));
        assert_eq!(
            text(field(entries(&missing).unwrap(), "category"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("handle-unknown")
        );

        let opened = Value::parse(&table.open(HANDLE_VERSION, &state_json)).unwrap();
        let handle = match field(entries(&opened).unwrap(), "handle") {
            Some(Value::Number(value)) => *value as u64,
            other => panic!("missing handle: {other:?}"),
        };
        let rejected = Value::parse(&table.apply(
            HANDLE_VERSION,
            handle,
            r#"{"id":"bad","type":"notACommand","payload":{}}"#,
            r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"bad"}"#,
        ))
        .unwrap();
        let result = field(entries(&rejected).unwrap(), "result").unwrap();
        assert_eq!(result_status(result).as_deref(), Some("rejected"));
        assert_eq!(
            text(field(entries(result).unwrap(), "errorCode"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("command-unknown")
        );
        assert_eq!(table.slots.len(), 1, "a rejected apply mutated the table");

        let applied = Value::parse(&table.apply(
            HANDLE_VERSION,
            handle,
            r#"{"id":"after-bad","type":"setNotes","payload":{"notes":"still-open"}}"#,
            r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"after-bad"}"#,
        ))
        .unwrap();
        let result = field(entries(&applied).unwrap(), "result").unwrap();
        assert_eq!(result_status(result).as_deref(), Some("allowed"));
        assert_eq!(table.slots.len(), 1);

        let exported = Value::parse(&table.export(HANDLE_VERSION, handle)).unwrap();
        assert_eq!(result_field_bool(&exported, "ok"), Some(true));
        let closed = Value::parse(&table.close(HANDLE_VERSION, handle)).unwrap();
        assert_eq!(result_field_bool(&closed, "closed"), Some(true));
        assert!(table.slots.is_empty());
    }
}

#[cfg(test)]
mod contract_surface_tests {
    use crate::command::command_spec;
    use crate::state::{entries, field};
    use grimoria_wire::Value;

    #[test]
    fn every_contract_command_has_a_registered_spec() {
        let boundary = Value::parse(include_str!("../../../contracts/engine-boundary.json"))
            .expect("the boundary contract parses");
        let surface = field(entries(&boundary).expect("object"), "surface").expect("surface");
        let commands = field(entries(surface).expect("object"), "commands").expect("commands");
        let Value::Array(commands) = commands else {
            panic!("surface.commands is an array");
        };
        assert_eq!(commands.len(), 47);
        for command in commands {
            let Value::String(command) = command else {
                panic!("a command name is a string");
            };
            let name = command.to_utf8().expect("a command name is valid UTF-8");
            assert!(
                command_spec(&name).is_some(),
                "the contract command {name} has no Rust spec"
            );
        }
    }
}
