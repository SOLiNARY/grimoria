//! WASM exports for the versioned wire contract.
//!
//! These functions serialize only. They expose no game operation and the
//! production application does not load them. Failures are JSON responses with
//! a stable `engine-contract-violation` code, not free-form exception text.

use wasm_bindgen::prelude::*;

use grimoria_wire::{Operation, Request, Value, WIRE_VERSION, WireError, Wtf16};

/// Version of the wire contract.
#[wasm_bindgen]
pub fn wire_version() -> u32 {
    WIRE_VERSION
}

/// Runs one versioned operation through the shared kernel boundary.
#[wasm_bindgen]
pub fn dispatch(
    version: u32,
    operation: &str,
    state_json: &str,
    command_json: &str,
    inputs_json: &str,
) -> String {
    let operation_name = operation;
    let Some(operation) = Operation::parse(operation) else {
        return WireError::ContractViolation {
            message: format!("unknown operation: {operation_name}"),
        }
        .to_failure_json();
    };
    grimoria_domain::command::dispatch(version, operation, state_json, command_json, inputs_json)
}

thread_local! {
    static HANDLES: std::cell::RefCell<grimoria_domain::command::HandleTable> =
        std::cell::RefCell::new(grimoria_domain::command::HandleTable::new());
}

/// Version of the session handle surface.
#[wasm_bindgen]
pub fn handle_version() -> u32 {
    grimoria_domain::command::HANDLE_VERSION
}

/// Opens a session handle for a full state.
#[wasm_bindgen]
pub fn handle_open(version: u32, state_json: &str) -> String {
    HANDLES.with(|table| table.borrow_mut().open(version, state_json))
}

/// Exports the current state for a handle.
#[wasm_bindgen]
pub fn handle_export(version: u32, handle: u64) -> String {
    HANDLES.with(|table| table.borrow().export(version, handle))
}

/// Closes a handle.
#[wasm_bindgen]
pub fn handle_close(version: u32, handle: u64) -> String {
    HANDLES.with(|table| table.borrow_mut().close(version, handle))
}

/// Applies a command to an open handle.
#[wasm_bindgen]
pub fn handle_apply(version: u32, handle: u64, command_json: &str, inputs_json: &str) -> String {
    HANDLES.with(|table| {
        table
            .borrow_mut()
            .apply(version, handle, command_json, inputs_json)
    })
}

/// Previews a command on an open handle.
#[wasm_bindgen]
pub fn handle_preview(version: u32, handle: u64, command_json: &str, inputs_json: &str) -> String {
    HANDLES.with(|table| {
        table
            .borrow_mut()
            .preview(version, handle, command_json, inputs_json)
    })
}

/// Validates a command on an open handle.
#[wasm_bindgen]
pub fn handle_validate(version: u32, handle: u64, command_json: &str, inputs_json: &str) -> String {
    HANDLES.with(|table| {
        table
            .borrow_mut()
            .validate(version, handle, command_json, inputs_json)
    })
}

/// Runs one TS-shaped read-model query against a full state.
///
/// `name` is the exact camelCase engine query name; see
/// `grimoria_domain::query` for the argument names each query accepts.
#[wasm_bindgen]
pub fn query_state(state_json: &str, name: &str, args_json: &str) -> String {
    grimoria_domain::query::query_json(state_json, name, args_json)
}

/// Runs one TS-shaped read-model query against an open handle.
#[wasm_bindgen]
pub fn handle_query(version: u32, handle: u64, name: &str, args_json: &str) -> String {
    let exported = HANDLES.with(|table| table.borrow().export(version, handle));
    let value = match Value::parse(&exported) {
        Ok(value) => value,
        Err(error) => return error.to_failure_json(),
    };
    let Value::Object(fields) = &value else {
        return exported;
    };
    if !matches!(
        fields
            .iter()
            .find(|(field, _)| field.to_utf8().as_deref() == Ok("ok"))
            .map(|(_, value)| value),
        Some(Value::Bool(true))
    ) {
        return exported;
    }
    let Some(state) = fields
        .iter()
        .find(|(field, _)| field.to_utf8().as_deref() == Ok("state"))
        .map(|(_, value)| value)
    else {
        return exported;
    };
    grimoria_domain::query::query_json(&state.to_wire(), name, args_json)
}

/// Runs one projection by its TypeScript name against a full state.
#[wasm_bindgen]
pub fn projection_state(state_json: &str, name: &str, args_json: &str) -> String {
    grimoria_domain::projection::projection_json(state_json, name, args_json)
}

/// Runs one state-independent setup/catalog helper by its TypeScript name.
#[wasm_bindgen]
pub fn catalog_state(name: &str, args_json: &str) -> String {
    grimoria_domain::catalog::catalog_json(name, args_json)
}

/// Runs one state-taking ability predicate by its TypeScript name.
#[wasm_bindgen]
pub fn ability_state(state_json: &str, name: &str, args_json: &str) -> String {
    grimoria_domain::catalog::ability_json(state_json, name, args_json)
}

/// Runs one projection against an open handle.
#[wasm_bindgen]
pub fn handle_projection(version: u32, handle: u64, name: &str, args_json: &str) -> String {
    match state_for_handle(version, handle) {
        Ok(state) => {
            grimoria_domain::projection::projection_json(&state.to_json(), name, args_json)
        }
        Err(failure) => failure,
    }
}

/// Returns the pretty `pg.game.v4` export text for a full state.
#[wasm_bindgen]
pub fn export_save_state(state_json: &str, exported_at: &str) -> String {
    let state = match parse_state(state_json) {
        Ok(state) => state,
        Err(failure) => return failure,
    };
    grimoria_domain::save::export_save_text(&state, &Wtf16::from_utf8(exported_at))
}

/// Returns the pretty `pg.game.v4` export text for an open handle.
#[wasm_bindgen]
pub fn handle_export_save(version: u32, handle: u64, exported_at: &str) -> String {
    match state_for_handle(version, handle) {
        Ok(state) => {
            grimoria_domain::save::export_save_text(&state, &Wtf16::from_utf8(exported_at))
        }
        Err(failure) => failure,
    }
}

/// Imports a `pg.game.v4` save and returns `{ok, state}` or the TS failure.
#[wasm_bindgen]
pub fn import_save_state(save_json: &str, at: &str) -> String {
    match grimoria_domain::save::import_save_text(save_json, &Wtf16::from_utf8(at)) {
        Ok(state) => Value::Object(vec![
            (Wtf16::from_utf8("ok"), Value::Bool(true)),
            (Wtf16::from_utf8("state"), state.to_value()),
        ])
        .to_wire(),
        Err(error) => error.to_value().to_wire(),
    }
}

/// Imports a `pg.game.v4` save into a new handle, or returns the TS failure.
#[wasm_bindgen]
pub fn handle_import_save(version: u32, save_json: &str, at: &str) -> String {
    match grimoria_domain::save::import_save_text(save_json, &Wtf16::from_utf8(at)) {
        Ok(state) => HANDLES.with(|table| table.borrow_mut().open(version, &state.to_json())),
        Err(error) => error.to_value().to_wire(),
    }
}

fn parse_state(state_json: &str) -> Result<grimoria_domain::State, String> {
    grimoria_domain::State::parse(state_json).map_err(|error| error.to_failure_json())
}

fn state_for_handle(version: u32, handle: u64) -> Result<grimoria_domain::State, String> {
    let exported = HANDLES.with(|table| table.borrow().export(version, handle));
    let value = Value::parse(&exported).map_err(|error| error.to_failure_json())?;
    let Value::Object(fields) = &value else {
        return Err(exported);
    };
    if !matches!(
        fields
            .iter()
            .find(|(field, _)| field.to_utf8().as_deref() == Ok("ok"))
            .map(|(_, value)| value),
        Some(Value::Bool(true))
    ) {
        return Err(exported);
    }
    let Some(state) = fields
        .iter()
        .find(|(field, _)| field.to_utf8().as_deref() == Ok("state"))
        .map(|(_, value)| value)
    else {
        return Err(exported);
    };
    parse_state(&state.to_wire())
}

/// Parses and re-serializes a request in wire order.
#[wasm_bindgen]
pub fn wire_bytes(input: &str) -> Result<String, String> {
    Request::from_json(input)
        .map(|request| request.to_json())
        .map_err(failure)
}

/// Parses a value and returns comparison canonical bytes.
#[wasm_bindgen]
pub fn wire_canonical_bytes(input: &str) -> Result<String, String> {
    Value::parse(input)
        .map(|value| value.to_canonical())
        .map_err(failure)
}

/// Parses a value and returns the exact v0.14.0 legacy canonical bytes.
#[wasm_bindgen]
pub fn wire_legacy_canonical_bytes(input: &str) -> Result<String, String> {
    Value::parse(input)
        .map(|value| value.to_legacy_canonical())
        .map_err(failure)
}

/// Returns the exact `prepareCommand` result for a `setNotes` envelope.
#[wasm_bindgen]
pub fn set_notes_prepare(command_json: &str, inputs_json: &str) -> String {
    dispatch(
        WIRE_VERSION,
        "prepare_command",
        "",
        command_json,
        inputs_json,
    )
}

/// Parses and re-serializes a state without executing a command.
#[wasm_bindgen]
pub fn state_roundtrip(state_json: &str) -> String {
    grimoria_domain::command::state_roundtrip(state_json)
}

/// Prepares, validates and returns a `setNotes` command result.
#[wasm_bindgen]
pub fn set_notes_validate(state_json: &str, command_json: &str, inputs_json: &str) -> String {
    dispatch(
        WIRE_VERSION,
        "validate_command",
        state_json,
        command_json,
        inputs_json,
    )
}

/// Previews a `setNotes` command without changing the state.
#[wasm_bindgen]
pub fn set_notes_preview(state_json: &str, command_json: &str, inputs_json: &str) -> String {
    dispatch(
        WIRE_VERSION,
        "preview_command",
        state_json,
        command_json,
        inputs_json,
    )
}

/// Applies a `setNotes` command and returns `{result,state}`.
#[wasm_bindgen]
pub fn set_notes_apply(state_json: &str, command_json: &str, inputs_json: &str) -> String {
    dispatch(
        WIRE_VERSION,
        "apply_command",
        state_json,
        command_json,
        inputs_json,
    )
}

/// Replays a journal made only of `setNotes` entries.
#[wasm_bindgen]
pub fn set_notes_replay(state_json: &str) -> String {
    dispatch(WIRE_VERSION, "replay", state_json, "", "")
}

/// Returns the canonical pre-command state used by the historical seed.
#[wasm_bindgen]
pub fn kernel_canonical_state(state_json: &str) -> String {
    grimoria_domain::command::kernel_canonical_state_json(state_json)
}

/// Returns the legacy hash of one JSON string.
#[wasm_bindgen]
pub fn kernel_hash(value_json: &str) -> String {
    grimoria_domain::command::kernel_hash_json(value_json)
}

/// Returns the historical execution seed.
#[wasm_bindgen]
pub fn kernel_seed(id_json: &str, fingerprint_json: &str, state_json: &str) -> String {
    grimoria_domain::command::kernel_seed_json(id_json, fingerprint_json, state_json)
}

/// Returns the Mulberry32 sequence for one seed.
#[wasm_bindgen]
pub fn kernel_prng(seed: u32, count: u32) -> String {
    grimoria_domain::command::kernel_prng_json(seed, count)
}

/// Returns ECMAScript base-36 id suffixes for one seed.
#[wasm_bindgen]
pub fn kernel_id_suffixes(seed: u32, length: u32, count: u32) -> String {
    grimoria_domain::command::kernel_id_suffixes_json(seed, length, count)
}

fn contract(message: &str) -> String {
    WireError::ContractViolation {
        message: message.to_string(),
    }
    .to_failure_json()
}

fn state_and_at(
    state_json: &str,
    at_json: &str,
) -> Result<(grimoria_domain::State, grimoria_domain::effects::DeadAt), String> {
    let state =
        grimoria_domain::State::parse(state_json).map_err(|error| error.to_failure_json())?;
    let at = if at_json.is_empty() {
        grimoria_domain::effects::state_at(&state)
    } else {
        let value = Value::parse(at_json).map_err(|error| error.to_failure_json())?;
        grimoria_domain::effects::dead_at_from_value(&value)
            .ok_or_else(|| contract("invalid effect time"))?
    };
    Ok((state, at))
}

/// Resolves the shared effect graph at one point.
#[wasm_bindgen]
pub fn effect_graph(state_json: &str, at_json: &str) -> String {
    match execution_graph(state_json, at_json) {
        Ok((_, _, graph)) => grimoria_domain::effects::effect_graph_value(&graph).to_wire(),
        Err(error) => error,
    }
}

fn bool_json(value: bool) -> String {
    Value::Bool(value).to_wire()
}

fn identity_param(text: &str) -> Option<grimoria_wire::Wtf16> {
    match grimoria_wire::Value::parse(text).ok()? {
        grimoria_wire::Value::String(value) => Some(value),
        _ => None,
    }
}

fn unsupported_state_response(errors: Vec<grimoria_wire::Wtf16>) -> String {
    Value::Object(vec![
        (
            grimoria_wire::Wtf16::from_utf8("errorCode"),
            Value::String(grimoria_wire::Wtf16::from_utf8("unsupported-state")),
        ),
        (
            grimoria_wire::Wtf16::from_utf8("reason"),
            Value::String(grimoria_wire::Wtf16::from_utf8(
                "State is outside the execution surface.",
            )),
        ),
        (
            grimoria_wire::Wtf16::from_utf8("errors"),
            Value::Array(errors.into_iter().map(Value::String).collect()),
        ),
    ])
    .to_wire()
}

fn execution_graph(
    state_json: &str,
    at_json: &str,
) -> Result<
    (
        grimoria_domain::State,
        grimoria_domain::effects::DeadAt,
        grimoria_domain::effects::GraphResult,
    ),
    String,
> {
    let (state, at) = state_and_at(state_json, at_json)?;
    if let Some(errors) = grimoria_domain::command::query_state_errors(&state) {
        return Err(unsupported_state_response(errors));
    }
    let graph = grimoria_domain::effects::effect_graph(&state, at);
    if let grimoria_domain::effects::GraphResult::Ok(_) = &graph {
        Ok((state, at, graph))
    } else {
        Err(grimoria_domain::effects::effect_graph_value(&graph).to_wire())
    }
}

fn optional_string(value: Option<grimoria_wire::Wtf16>) -> String {
    value.map_or_else(
        || Value::Null.to_wire(),
        |value| Value::String(value).to_wire(),
    )
}

/// Compares two identities inside the printable-ASCII domain.
#[wasm_bindgen]
pub fn collation_compare(left_json: &str, right_json: &str) -> String {
    let Some(left) = identity_param(left_json) else {
        return contract("invalid left identity");
    };
    let Some(right) = identity_param(right_json) else {
        return contract("invalid right identity");
    };
    let Some(order) = grimoria_domain::effects::compare_supported(&left, &right) else {
        return contract("unsupported collation identity");
    };
    Value::Number(match order {
        std::cmp::Ordering::Less => -1.0,
        std::cmp::Ordering::Equal => 0.0,
        std::cmp::Ordering::Greater => 1.0,
    })
    .to_wire()
}

/// Whether one effect is active at a point.
#[wasm_bindgen]
pub fn effect_active(state_json: &str, effect_id_json: &str, at_json: &str) -> String {
    let (state, at, graph) = match execution_graph(state_json, at_json) {
        Ok(result) => result,
        Err(error) => return error,
    };
    let Some(effect_id) = identity_param(effect_id_json) else {
        return contract("invalid effect identity");
    };
    let Some(effect) = grimoria_domain::effects::effect_by_id(&state, &effect_id) else {
        return contract("unknown effect");
    };
    bool_json(grimoria_domain::effects::effect_active(
        &state, &effect, at, &graph,
    ))
}

/// Returns active effect ids, optionally filtered by kind.
#[wasm_bindgen]
pub fn active_effects(state_json: &str, kind: &str, at_json: &str) -> String {
    let (state, at, graph) = match execution_graph(state_json, at_json) {
        Ok(result) => result,
        Err(error) => return error,
    };
    let kind = if kind.is_empty() { None } else { Some(kind) };
    let ids: Vec<Value> =
        grimoria_domain::effects::active_effects_with_graph(&state, kind, at, &graph)
            .into_iter()
            .map(|effect| Value::String(effect.id))
            .collect();
    Value::Array(ids).to_wire()
}

/// Whether a player is impaired.
#[wasm_bindgen]
pub fn is_impaired(state_json: &str, player_id_json: &str, at_json: &str) -> String {
    let (_, _, graph) = match execution_graph(state_json, at_json) {
        Ok(result) => result,
        Err(error) => return error,
    };
    let Some(player_id) = identity_param(player_id_json) else {
        return contract("invalid player identity");
    };
    bool_json(grimoria_domain::effects::is_impaired_with_graph(
        &graph, &player_id,
    ))
}

/// Whether a player is a sober Soldier.
#[wasm_bindgen]
pub fn soldier_safe(state_json: &str, player_id_json: &str, at_json: &str) -> String {
    let (state, _, graph) = match execution_graph(state_json, at_json) {
        Ok(result) => result,
        Err(error) => return error,
    };
    let Some(player_id) = identity_param(player_id_json) else {
        return contract("invalid player identity");
    };
    bool_json(grimoria_domain::effects::soldier_safe_with_graph(
        &state, &player_id, &graph,
    ))
}

/// Whether a player is a sober Mayor.
#[wasm_bindgen]
pub fn mayor_redirects(state_json: &str, player_id_json: &str, at_json: &str) -> String {
    let (state, _, graph) = match execution_graph(state_json, at_json) {
        Ok(result) => result,
        Err(error) => return error,
    };
    let Some(player_id) = identity_param(player_id_json) else {
        return contract("invalid player identity");
    };
    bool_json(grimoria_domain::effects::mayor_redirects_with_graph(
        &state, &player_id, &graph,
    ))
}

/// Returns the Butler's chosen master, if any.
#[wasm_bindgen]
pub fn butler_master(state_json: &str, player_id_json: &str, at_json: &str) -> String {
    let (state, at, graph) = match execution_graph(state_json, at_json) {
        Ok(result) => result,
        Err(error) => return error,
    };
    let Some(player_id) = identity_param(player_id_json) else {
        return contract("invalid player identity");
    };
    optional_string(grimoria_domain::effects::butler_master_with_graph(
        &state, &player_id, at, &graph,
    ))
}

/// Returns the active protection effect id for a target, if any.
#[wasm_bindgen]
pub fn protection_for(state_json: &str, target_id_json: &str, at_json: &str) -> String {
    let (state, at, graph) = match execution_graph(state_json, at_json) {
        Ok(result) => result,
        Err(error) => return error,
    };
    let Some(target_id) = identity_param(target_id_json) else {
        return contract("invalid target identity");
    };
    optional_string(
        grimoria_domain::effects::protection_for_with_graph(&state, &target_id, at, &graph)
            .map(|effect| effect.id),
    )
}

/// Returns one effect unchanged after a typed parse.
#[wasm_bindgen]
pub fn effect_roundtrip(effect_json: &str) -> String {
    let value = match Value::parse(effect_json) {
        Ok(value) => value,
        Err(error) => return error.to_failure_json(),
    };
    match grimoria_domain::effects::EffectRecord::from_value(&value) {
        Some(effect) => effect.to_value().to_wire(),
        None => contract("effect must be an object with a non-empty string id"),
    }
}

/// Orders a deterministic event cascade.
#[wasm_bindgen]
pub fn cascade_order(items_json: &str) -> String {
    let value = match Value::parse(items_json) {
        Ok(value) => value,
        Err(error) => return error.to_failure_json(),
    };
    let items = grimoria_domain::effects::cascade_items_from_value(&value);
    grimoria_domain::effects::cascade_value(&grimoria_domain::effects::order_cascade(&items))
        .to_wire()
}

/// Returns structural invariant errors.
#[wasm_bindgen]
pub fn invariants_check(state_json: &str) -> String {
    match grimoria_domain::State::parse(state_json) {
        Ok(state) => {
            let errors = grimoria_domain::invariants::check_invariants(&state);
            Value::Array(errors.into_iter().map(Value::String).collect()).to_wire()
        }
        Err(error) => error.to_failure_json(),
    }
}

/// Runs the shared post-command lifecycle checks.
#[wasm_bindgen]
pub fn lifecycle_check(state_json: &str) -> String {
    match grimoria_domain::State::parse(state_json) {
        Ok(state) => match grimoria_domain::lifecycle::post_command(&state) {
            Ok(()) => Value::Object(vec![
                (grimoria_wire::Wtf16::from_utf8("ok"), Value::Bool(true)),
                (
                    grimoria_wire::Wtf16::from_utf8("errors"),
                    Value::Array(Vec::new()),
                ),
            ])
            .to_wire(),
            Err(failure) => Value::Object(vec![
                (grimoria_wire::Wtf16::from_utf8("ok"), Value::Bool(false)),
                (
                    grimoria_wire::Wtf16::from_utf8("errorCode"),
                    Value::String(grimoria_wire::Wtf16::from_utf8(failure.error_code)),
                ),
                (
                    grimoria_wire::Wtf16::from_utf8("reason"),
                    Value::String(grimoria_wire::Wtf16::from_utf8(&failure.reason)),
                ),
                (
                    grimoria_wire::Wtf16::from_utf8("errors"),
                    Value::Array(failure.errors.into_iter().map(Value::String).collect()),
                ),
            ])
            .to_wire(),
        },
        Err(error) => error.to_failure_json(),
    }
}

/// Returns every historical-ruleset predicate for one identity.
#[wasm_bindgen]
pub fn ruleset_predicates(version: &str) -> String {
    match grimoria_domain::rulesets::RulesetVersion::parse(version) {
        Some(parsed) => grimoria_domain::rulesets::predicates_value(parsed).to_wire(),
        None => contract("unknown ruleset version"),
    }
}

/// Returns one exact ECMAScript suffix for a value in `[0, 1)`.
#[wasm_bindgen]
pub fn kernel_suffix_value(value: f64, length: u32) -> String {
    grimoria_domain::command::kernel_suffix_value_json(value, length)
}

/// Returns a reproducible one-million-scale suffix sweep digest.
#[wasm_bindgen]
pub fn kernel_suffix_sweep(length: u32, count: u32, seed: u32) -> String {
    grimoria_domain::command::kernel_suffix_sweep_json(length, count, seed)
}

fn failure(error: WireError) -> String {
    error.to_failure_json()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_wasm_exports_use_the_wire_version() {
        assert_eq!(wire_version(), 1);
        assert_eq!(
            wire_canonical_bytes(r#"{"b":1,"a":2}"#).unwrap(),
            r#"{"a":2,"b":1}"#
        );
        assert_eq!(
            wire_legacy_canonical_bytes(r#"{"10":1,"2":2,"1":3}"#).unwrap(),
            r#"{"1":3,"2":2,"10":1}"#
        );
    }

    #[test]
    fn generic_dispatch_routes_operations_and_rejects_unknown_discriminators() {
        let command = r#"{"id":"n","type":"setNotes","payload":{"notes":"x"},"at":"2026-11-28T00:00:00.000Z"}"#;
        let inputs = r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"s","id":"n"}"#;
        let prepared = dispatch(WIRE_VERSION, "prepare_command", "", command, inputs);
        assert!(prepared.contains("\"ok\":true"));
        let rejected = dispatch(2, "validate_command", "{}", command, inputs);
        assert!(rejected.contains("unsupported wireVersion 2"));
        let unknown = dispatch(WIRE_VERSION, "no_such_operation", "{}", command, inputs);
        assert!(unknown.contains("unknown operation: no_such_operation"));
    }

    #[test]
    fn a_handle_query_matches_the_stateless_query() {
        let state = include_str!("../../../src/core/engine/fixtures/legacy-setup-zero-game.json");
        let opened = handle_open(handle_version(), state);
        let Value::Object(fields) = Value::parse(&opened).expect("open parses") else {
            panic!("open must be an object");
        };
        let handle = fields
            .iter()
            .find(|(key, _)| key.to_utf8().as_deref() == Ok("handle"))
            .and_then(|(_, value)| match value {
                Value::Number(handle) => Some(*handle as u64),
                _ => None,
            })
            .expect("handle exists");
        let via_handle = handle_query(handle_version(), handle, "stepProgress", "{}");
        let stateless = query_state(state, "stepProgress", "{}");
        assert_eq!(via_handle, stateless);
        let unknown = query_state(state, "noSuchQuery", "{}");
        assert!(unknown.contains("unknown query: noSuchQuery"));
        let missing = handle_query(handle_version(), handle + 100, "stepProgress", "{}");
        assert!(missing.contains("handle-unknown"));
        handle_close(handle_version(), handle);
    }

    #[test]
    fn a_failure_is_structured_json() {
        let error = wire_canonical_bytes(r#"{"a":1,"a":2}"#).unwrap_err();
        let Value::Object(fields) = Value::parse(&error).unwrap() else {
            panic!("failure must be an object");
        };
        let field = |name: &str| {
            fields
                .iter()
                .find(|(key, _)| key.to_utf8().as_deref() == Ok(name))
                .map(|(_, value)| value)
                .expect("field exists")
        };
        assert_eq!(
            field("code"),
            &Value::String(grimoria_wire::Wtf16::from_utf8("engine-contract-violation"))
        );
        assert_eq!(
            field("kind"),
            &Value::String(grimoria_wire::Wtf16::from_utf8("duplicate-key"))
        );
    }
}
