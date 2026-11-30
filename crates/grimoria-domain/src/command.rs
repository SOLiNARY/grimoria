//! Deterministic `setNotes` vertical slice.
//!
//! The slice prepares one command envelope, validates it, previews or applies
//! it, and replays journals made of the same command. Other command types fail
//! explicitly. Unknown state fields are preserved by [`State`].

use grimoria_wire::{Operation, Value, WIRE_VERSION, WireError, Wtf16};

use crate::kernel::ExecutionContext;
use crate::state::{State, entries, field, text};

/// Current TypeScript ruleset version.
pub const RULESET_VERSION: &str = crate::rulesets::STEP_CHOICE_LOG;

/// Every historical ruleset the TypeScript engine accepts.
pub const SUPPORTED_RULESET_VERSIONS: [&str; 15] = crate::rulesets::ALL;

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
    let entries = entries(command)
        .ok_or_else(|| PrepareFailure::new("command-unknown", "Команда отсутствует."))?;
    let id = match field(entries, "id") {
        Some(Value::String(value)) if !is_blank(value) => value.clone(),
        Some(Value::String(_)) | Some(_) => {
            return Err(PrepareFailure::new(
                "command-missing-id",
                "У команды нет id.",
            ));
        }
        None => {
            if is_blank(&inputs.id) {
                return Err(PrepareFailure::new(
                    "command-missing-id",
                    "У команды нет id.",
                ));
            }
            inputs.id.clone()
        }
    };
    let raw_type = text(field(entries, "type"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let spec = match command_spec(&raw_type) {
        Some(spec) => spec,
        None => {
            return Err(PrepareFailure::new(
                "command-unknown",
                format!("Неизвестная команда: {raw_type}"),
            ));
        }
    };
    let payload = match field(entries, "payload") {
        None => Value::Object(Vec::new()),
        Some(Value::Object(_)) => field(entries, "payload").unwrap().clone(),
        Some(_) => {
            return Err(PrepareFailure::new(
                "command-payload",
                "Некорректные данные команды.",
            ));
        }
    };
    let ruleset_version = match field(entries, "rulesetVersion") {
        None => Wtf16::from_utf8(RULESET_VERSION),
        Some(Value::String(value)) if supported_version(value) => value.clone(),
        Some(Value::String(value)) => {
            return Err(PrepareFailure::new(
                "ruleset-version-unsupported",
                format!(
                    "Версия правил не поддерживается: {}",
                    value.to_utf8().unwrap_or_default()
                ),
            ));
        }
        Some(_) => {
            return Err(PrepareFailure::new(
                "ruleset-version-unsupported",
                "Версия правил не поддерживается: ",
            ));
        }
    };
    let at = match field(entries, "at") {
        Some(Value::String(value)) => value.clone(),
        Some(_) => {
            return Err(PrepareFailure::new(
                "command-at",
                "Некорректная отметка времени команды.",
            ));
        }
        None => normalize_timestamp(&inputs.timestamp).ok_or_else(|| {
            PrepareFailure::new("command-at", "Некорректная отметка времени команды.")
        })?,
    };
    let at_iso = normalize_timestamp(&at).ok_or_else(|| {
        PrepareFailure::new("command-at", "Некорректная отметка времени команды.")
    })?;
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

/// Validates the domain fields of an already normalized envelope.
pub fn validate_payload(prepared: &PreparedCommand) -> Result<(), PrepareFailure> {
    (prepared.spec.validate)(&prepared.payload)
}

/// Prepares and validates one command envelope.
pub fn prepare(command: &Value, inputs: &Inputs) -> Result<PreparedCommand, PrepareFailure> {
    let entries = entries(command)
        .ok_or_else(|| PrepareFailure::new("command-unknown", "Command is missing."))?;
    let raw_type = text(field(entries, "type"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let spec = match command_spec(&raw_type) {
        Some(spec) => spec,
        None => {
            return Err(PrepareFailure::new(
                "command-unknown",
                format!("Unknown command: {raw_type}"),
            ));
        }
    };
    let payload = match field(entries, "payload") {
        None => Value::Object(Vec::new()),
        Some(Value::Object(_)) => field(entries, "payload").unwrap().clone(),
        Some(_) => {
            return Err(PrepareFailure::new(
                "command-payload",
                "Command payload is not an object.",
            ));
        }
    };
    (spec.validate)(&payload)?;
    let id = match field(entries, "id") {
        Some(Value::String(value)) if !is_blank(value) => value.clone(),
        Some(Value::String(_)) | Some(_) => {
            return Err(PrepareFailure::new(
                "command-missing-id",
                "The command id is empty.",
            ));
        }
        None => {
            if is_blank(&inputs.id) {
                return Err(PrepareFailure::new(
                    "command-missing-id",
                    "The id source returned an empty id.",
                ));
            }
            inputs.id.clone()
        }
    };
    let at = match field(entries, "at") {
        Some(Value::String(value)) => value.clone(),
        Some(_) => {
            return Err(PrepareFailure::new(
                "command-at",
                "The command timestamp is invalid.",
            ));
        }
        None => normalize_timestamp(&inputs.timestamp).ok_or_else(|| {
            PrepareFailure::new("command-at", "The clock returned an invalid date.")
        })?,
    };
    let at_iso = normalize_timestamp(&at)
        .ok_or_else(|| PrepareFailure::new("command-at", "The command timestamp is invalid."))?;
    let ruleset_version = match field(entries, "rulesetVersion") {
        None => Wtf16::from_utf8(RULESET_VERSION),
        Some(Value::String(value)) if supported_version(value) => value.clone(),
        Some(Value::String(value)) => {
            return Err(PrepareFailure::new(
                "ruleset-version-unsupported",
                format!(
                    "Unsupported ruleset version: {}",
                    value.to_utf8().unwrap_or_default()
                ),
            ));
        }
        Some(_) => {
            return Err(PrepareFailure::new(
                "ruleset-version-unsupported",
                "Unsupported ruleset version: ",
            ));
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
    PrepareFailure::new(
        "command-payload",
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
    match run_draft(state, prepared) {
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
    preview_prepared(state, &prepared)
}

fn preview_prepared(state: &State, prepared: &PreparedCommand) -> Value {
    if let Some(errors) = unsupported_state(state) {
        return unsupported(prepared, errors);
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
    match run_draft(state, prepared) {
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
            ("result", stored.result),
            ("followUp", stored.follow_up),
            ("undoable", Value::Bool(stored.undoable)),
        ]);
    }
    if let Err(failure) = validate_payload(&prepared) {
        return command_rejection(command, &failure);
    }
    apply_prepared(state, &prepared)
}

fn apply_prepared(state: &mut State, prepared: &PreparedCommand) -> Value {
    if let Some(errors) = unsupported_state(state) {
        return unsupported(prepared, errors);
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
            ("result", stored.result),
            ("followUp", stored.follow_up),
            ("undoable", Value::Bool(stored.undoable)),
        ]);
    }
    let before = state.clone();
    let draft = match run_draft(state, prepared) {
        Ok(draft) => draft,
        Err(outcome) => return outcome_response(prepared, outcome),
    };
    let base = if !matches!(journal_base(state), Some(value) if !matches!(value, Value::Null)) {
        let mut base = before.clone();
        let applied = match before.get("applied") {
            Some(Value::Object(_)) => before.get("applied").unwrap().clone(),
            _ => object(Vec::new()),
        };
        base.set("applied", applied);
        base.remove("journal");
        Some(base)
    } else {
        None
    };
    let follow_up = draft.follow_up.clone();
    *state = draft.state;
    record_applied(state, prepared, &follow_up);
    record_journal(state, prepared, base);
    object(vec![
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
    ])
}

/// Replays a journal made only of `setNotes` entries.
pub fn replay(state: &mut State) -> Value {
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
    let mut current = base.clone();
    if matches!(current.get("applied"), None | Some(Value::Null)) {
        current.set("applied", Value::Object(Vec::new()));
    }
    current.set("journal", Value::Object(Vec::new()));
    let base_for_journal = base.to_value();
    current.set(
        "journal",
        object(vec![
            ("base", base_for_journal),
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
        let result = apply(&mut current, &command, &inputs);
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
    place_journal(&mut current);
    *state = current;
    object(vec![
        ("ok", Value::Bool(true)),
        ("state", state.to_value()),
        ("events", Value::Array(events)),
    ])
}

struct Draft {
    state: State,
    result: Value,
    follow_up: Value,
    events: Vec<Value>,
    changes: Value,
}

fn run_draft(state: &State, prepared: &PreparedCommand) -> Result<Draft, CommandOutcome> {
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
    if let Err(failure) = (prepared.spec.lifecycle)(state, &draft) {
        return Err(CommandOutcome::Rejected {
            reason: failure.reason,
            error_code: Some(failure.error_code),
            errors: Value::Array(failure.errors.into_iter().map(Value::String).collect()),
        });
    }
    let events = (prepared.spec.events)(state, &draft, prepared);
    let changes = summarize(state, &draft, &events);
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
    type_name: Wtf16,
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
                let fields = entries(value)?;
                return Some(Stored {
                    type_name: text(field(fields, "type")).unwrap_or_default(),
                    fingerprint: text(field(fields, "fingerprint")),
                    identity: text(field(fields, "identity")),
                    at: text(field(fields, "at")).unwrap_or_default(),
                    result: field(fields, "result").cloned().unwrap_or(Value::Null),
                    follow_up: field(fields, "followUp").cloned().unwrap_or(Value::Null),
                    undoable: !matches!(field(fields, "undoable"), Some(Value::Bool(false))),
                });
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
            return Some(Stored {
                type_name: text(field(fields, "type")).unwrap_or_default(),
                fingerprint: text(field(fields, "fingerprint")),
                identity: None,
                at: text(field(fields, "at")).unwrap_or_default(),
                result: Value::Null,
                follow_up: Value::Null,
                undoable: !matches!(field(fields, "undoable"), Some(Value::Bool(false))),
            });
        }
    }
    None
}

fn matches_stored(stored: &Stored, prepared: &PreparedCommand) -> bool {
    if let Some(identity) = &stored.identity {
        return identity == &prepared.identity;
    }
    if let Some(fingerprint) = &stored.fingerprint {
        return fingerprint == &prepared.fingerprint;
    }
    stored.type_name == Wtf16::from_utf8(prepared.type_name)
}

fn journal_base(state: &State) -> Option<&Value> {
    field(entries(state.get("journal")?)?, "base")
}

fn record_applied(state: &mut State, prepared: &PreparedCommand, follow_up: &Value) {
    let mut applied = match state.get("applied").cloned() {
        Some(Value::Object(entries)) => entries,
        _ => Vec::new(),
    };
    let entry = object(vec![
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
    ]);
    if let Some((_, slot)) = applied.iter_mut().find(|(name, _)| name == &prepared.id) {
        *slot = entry;
    } else {
        applied.push((prepared.id.clone(), entry));
    }
    state.set("applied", Value::Object(applied));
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
    let mut journal_entries = match state.get("journal").cloned() {
        Some(Value::Object(entries)) => entries,
        _ => Vec::new(),
    };
    let missing_base = match field(&journal_entries, "base") {
        None | Some(Value::Null) => true,
        Some(_) => false,
    };
    if let (true, Some(base)) = (missing_base, base) {
        if let Some((_, slot)) = journal_entries
            .iter_mut()
            .find(|(name, _)| name.to_utf8().as_deref() == Ok("base"))
        {
            *slot = base.to_value();
        } else {
            journal_entries.push((field_key("base"), base.to_value()));
        }
    }
    let mut list = match field(&journal_entries, "entries").cloned() {
        Some(Value::Array(list)) => list,
        _ => Vec::new(),
    };
    let entry = object(vec![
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
    ]);
    let coalesce = list.last().is_some_and(|last| {
        let fields = entries(last).unwrap_or(&[]);
        text(field(fields, "type")) == Some(Wtf16::from_utf8(prepared.type_name))
            && matches!(field(fields, "undoable"), Some(Value::Bool(false)))
            && !prepared.spec.undoable
    });
    if coalesce {
        *list.last_mut().unwrap() = entry;
    } else {
        list.push(entry);
    }
    if let Some(slot) = journal_entries
        .iter_mut()
        .find(|(name, _)| name.to_utf8().as_deref() == Ok("entries"))
    {
        slot.1 = Value::Array(list);
    } else {
        journal_entries.push((field_key("entries"), Value::Array(list)));
    }
    state.set("journal", Value::Object(journal_entries));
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

fn unsupported_state(state: &State) -> Option<Vec<Wtf16>> {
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
                if let Some(identity) = field(fields, "identity")
                    && !valid_identity(identity)
                {
                    return Some(vec![Wtf16::from_utf8(&format!(
                        "state.applied.{}.identity: entry identity is invalid",
                        safe_identifier(id)
                    ))]);
                }
                if let Some(at) = field(fields, "at")
                    && !matches!(at, Value::String(_))
                {
                    return Some(vec![Wtf16::from_utf8(&format!(
                        "state.applied.{}.at: entry timestamp is invalid",
                        safe_identifier(id)
                    ))]);
                }
                if let Some(version) = field(fields, "rulesetVersion")
                    && !matches!(version, Value::String(_))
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
    match state.get("effects") {
        None => {}
        Some(Value::Array(effects)) => {
            if let Some(id) = crate::effects::deferred_state_effect(state) {
                let mut errors = vec![Wtf16::from_utf8(
                    "state.effects: deferred character semantics are unsupported",
                )];
                errors.push(id);
                return Some(errors);
            }
            let unsupported = effects.iter().any(|effect| {
                let fields = entries(effect).unwrap_or(&[]);
                text(field(fields, "kind"))
                    .and_then(|kind| kind.to_utf8().ok())
                    .as_deref()
                    == Some("pukka-death")
            });
            if unsupported {
                return Some(vec![Wtf16::from_utf8(
                    "state.effects: Pukka effects are unsupported until the character migration",
                )]);
            }
        }
        Some(_) => {
            return Some(vec![Wtf16::from_utf8(
                "state.effects: unsupported for Phase 2",
            )]);
        }
    }
    let errors = crate::invariants::check_invariants(state);
    (!errors.is_empty()).then_some(errors)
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
    if version != WIRE_VERSION {
        return contract(&format!(
            "unsupported wireVersion {version}; expected {WIRE_VERSION}"
        ))
        .to_failure_json();
    }
    if operation == Operation::PrepareCommand {
        return prepare_response(command_json, inputs_json);
    }
    if operation == Operation::Replay {
        let mut state = match State::parse(state_json) {
            Ok(state) => state,
            Err(error) => return error.to_failure_json(),
        };
        return replay(&mut state).to_wire();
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
    match operation {
        Operation::ApplyCommand => {
            object(vec![("result", result), ("state", state.to_value())]).to_wire()
        }
        _ => result.to_wire(),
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
    let mut random = crate::kernel::SeededRandom::new(seed);
    let values = (0..count)
        .map(|_| Value::Number(random.next_value()))
        .collect();
    Value::Array(values).to_wire()
}

/// Returns the ECMAScript base-36 suffixes for one seed.
pub fn kernel_id_suffixes_json(seed: u32, length: u32, count: u32) -> String {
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
    Value::String(Wtf16::from_utf8(&crate::kernel::id_suffix_from(
        value,
        length as usize,
    )))
    .to_wire()
}

/// Hashes one million-scale reproducible suffix sweep.
pub fn kernel_suffix_sweep_json(length: u32, count: u32, seed: u32) -> String {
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

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = r#"{"v":4,"phase":"day","notes":"old","applied":{},"journal":{"base":null,"entries":[]},"unknown":{"10":1,"2":2}}"#;
    const INPUTS: &str =
        r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed-1","id":"fallback"}"#;

    fn state() -> State {
        State::parse(BASE).unwrap()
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
                r#"{"base":{"v":4,"notes":"old"},"entries":[{"id":"old","type":"setNotes","payload":{"notes":"old"},"at":"2026-11-01T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","fingerprint":"old","undoable":false}]}"#,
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
        let json = r#"{"v":4,"phase":"night","night":{"number":2},"players":{"1":{"id":"1","roleId":"imp","alive":true},"2":{"id":"2","roleId":"poisoner","alive":true}},"order":["1","2"],"script":{"roles":["imp","poisoner"]},"day":{"number":1,"nominations":[],"morning":[],"activeNominationId":null,"execution":null,"ended":false,"open":false},"deaths":[],"executions":[],"effects":[{"id":"a","kind":"poison","sourceId":"1","targetId":"2","start":{"phase":"night","number":1},"active":true},{"id":"b","kind":"poison","sourceId":"2","targetId":"1","start":{"phase":"night","number":1},"active":true}],"journal":{"base":null,"entries":[]},"applied":{}}"#;
        let mut state = State::parse(json).unwrap();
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
}
