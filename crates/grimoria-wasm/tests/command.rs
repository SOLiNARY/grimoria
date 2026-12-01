#![cfg(target_arch = "wasm32")]

use grimoria_wire::Value;
use wasm_bindgen_test::*;

const BASE: &str =
    r#"{"v":4,"phase":"day","notes":"old","applied":{},"journal":{"base":null,"entries":[]}}"#;
const INPUTS: &str = r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed-1","id":"fallback"}"#;
const DEFERRED: &str = r#"{"v":4,"phase":"day","notes":"old","applied":{},"journal":{"base":null,"entries":[]},"effects":[{"id":"vig","kind":"drunk","vigormortis":true,"start":{"phase":"night","number":1},"active":true}]}"#;
const CYCLIC: &str = r#"{"v":4,"phase":"night","night":{"number":2},"players":{"1":{"id":"1","roleId":"imp","alive":true},"2":{"id":"2","roleId":"poisoner","alive":true}},"order":["1","2"],"script":{"roles":["imp","poisoner"]},"day":{"number":1,"nominations":[],"morning":[],"activeNominationId":null,"execution":null,"ended":false,"open":false},"deaths":[],"executions":[],"effects":[{"id":"a","kind":"poison","sourceId":"1","targetId":"2","start":{"phase":"night","number":1},"active":true},{"id":"b","kind":"poison","sourceId":"2","targetId":"1","start":{"phase":"night","number":1},"active":true}],"journal":{"base":null,"entries":[]},"applied":{}}"#;
const DEAD_SOURCE: &str = r#"{"v":4,"phase":"night","night":{"number":2},"day":{"number":1,"nominations":[],"morning":[],"activeNominationId":null,"execution":null,"ended":false,"open":false},"deaths":[],"executions":[],"players":{"1":{"id":"1","roleId":"monk","alive":false,"team":"good"},"2":{"id":"2","roleId":"imp","alive":true,"team":"evil"},"3":{"id":"3","roleId":"chef","alive":true,"team":"good"},"4":{"id":"4","roleId":"soldier","alive":true,"team":"good"}},"order":["1","2","3","4"],"script":{"roles":["poisoner","imp","chef","soldier"]},"effects":[{"id":"guard","kind":"protected","sourceId":"1","targetId":"3","start":{"phase":"night","number":1},"active":true}]}"#;
const MISSING_EFFECT_ID: &str = r#"{"v":4,"effects":[{"kind":"poison"}]}"#;
const NON_STRING_EFFECT_ID: &str = r#"{"v":4,"effects":[{"id":7,"kind":"poison"}]}"#;
const EMPTY_EFFECT_ID: &str = r#"{"v":4,"effects":[{"id":"","kind":"poison"}]}"#;
const DUPLICATE_EFFECT_IDS: &str =
    r#"{"v":4,"effects":[{"id":"a","kind":"poison"},{"id":"a","kind":"poison"}]}"#;
const NON_OBJECT_EFFECT: &str = r#"{"v":4,"effects":["bad"]}"#;

fn field<'a>(value: &'a Value, name: &str) -> Option<&'a Value> {
    let Value::Object(entries) = value else {
        return None;
    };
    entries
        .iter()
        .find(|(key, _)| key.to_utf8().as_deref() == Ok(name))
        .map(|(_, value)| value)
}

fn error_code(value: &Value) -> Option<String> {
    match field(value, "errorCode") {
        Some(Value::String(code)) => code.to_utf8().ok(),
        _ => None,
    }
}

fn string_field(value: &Value, name: &str) -> Option<String> {
    match field(value, name) {
        Some(Value::String(text)) => text.to_utf8().ok(),
        _ => None,
    }
}

fn bool_field(value: &Value, name: &str) -> Option<bool> {
    match field(value, name) {
        Some(Value::Bool(value)) => Some(*value),
        _ => None,
    }
}

#[wasm_bindgen_test]
fn execution_queries_reject_unsupported_state() {
    let graph = Value::parse(&grimoria_wasm::effect_graph(DEFERRED, "")).unwrap();
    assert_eq!(error_code(&graph).as_deref(), Some("unsupported-state"));

    let impaired = Value::parse(&grimoria_wasm::is_impaired(DEFERRED, "\"1\"", "")).unwrap();
    assert_eq!(error_code(&impaired).as_deref(), Some("unsupported-state"));
}

#[wasm_bindgen_test]
fn queries_accept_a_structurally_valid_snapshot_without_catalog_invariants() {
    let active = Value::parse(&grimoria_wasm::effect_active(DEAD_SOURCE, "\"guard\"", "")).unwrap();
    assert_eq!(error_code(&active), None);
}

#[wasm_bindgen_test]
fn diagnostics_still_inspect_unsupported_state() {
    let diagnostic = Value::parse(&grimoria_wasm::lifecycle_check(DEFERRED)).unwrap();
    assert_ne!(
        error_code(&diagnostic).as_deref(),
        Some("unsupported-state")
    );
    let invariants = Value::parse(&grimoria_wasm::invariants_check(DEFERRED)).unwrap();
    assert_ne!(
        error_code(&invariants).as_deref(),
        Some("unsupported-state")
    );
}

#[wasm_bindgen_test]
fn cyclic_execution_queries_fail_closed() {
    for output in [
        grimoria_wasm::effect_graph(CYCLIC, ""),
        grimoria_wasm::effect_active(CYCLIC, "\"a\"", ""),
        grimoria_wasm::active_effects(CYCLIC, "", ""),
        grimoria_wasm::is_impaired(CYCLIC, "\"1\"", ""),
        grimoria_wasm::soldier_safe(CYCLIC, "\"1\"", ""),
        grimoria_wasm::mayor_redirects(CYCLIC, "\"2\"", ""),
        grimoria_wasm::butler_master(CYCLIC, "\"1\"", ""),
        grimoria_wasm::protection_for(CYCLIC, "\"1\"", ""),
    ] {
        let value = Value::parse(&output).unwrap();
        assert_eq!(
            error_code(&value).as_deref(),
            Some("CYCLIC_EFFECT_DEPENDENCY")
        );
    }
}

#[wasm_bindgen_test]
fn malformed_effect_identities_reject_every_execution_query() {
    for state in [
        MISSING_EFFECT_ID,
        NON_STRING_EFFECT_ID,
        EMPTY_EFFECT_ID,
        DUPLICATE_EFFECT_IDS,
        NON_OBJECT_EFFECT,
    ] {
        for output in [
            grimoria_wasm::effect_graph(state, ""),
            grimoria_wasm::effect_active(state, "\"a\"", ""),
            grimoria_wasm::active_effects(state, "", ""),
            grimoria_wasm::is_impaired(state, "\"1\"", ""),
            grimoria_wasm::soldier_safe(state, "\"1\"", ""),
            grimoria_wasm::mayor_redirects(state, "\"1\"", ""),
            grimoria_wasm::butler_master(state, "\"1\"", ""),
            grimoria_wasm::protection_for(state, "\"1\"", ""),
        ] {
            let value = Value::parse(&output).unwrap();
            assert_eq!(
                error_code(&value).as_deref(),
                Some("unsupported-state"),
                "{state}"
            );
        }
    }
    let roundtrip = grimoria_wasm::effect_roundtrip(r#"{"kind":"poison"}"#);
    assert!(roundtrip.contains("engine-contract-violation"));
}

#[wasm_bindgen_test]
fn cyclic_stored_commands_fail_closed_before_idempotency_and_conflict() {
    let command = r#"{"id":"cycle","type":"setNotes","payload":{"notes":"new"}}"#;
    for applied in [
        r#""applied":{"cycle":{"type":"setNotes","identity":"ffffffffffffffffffffffffffffffff"}}"#,
        r#""applied":{"cycle":{"type":"startGame","identity":"ffffffffffffffffffffffffffffffff"}}"#,
    ] {
        let state = CYCLIC.replace(r#""applied":{}"#, applied);
        for operation in ["validate_command", "preview_command", "apply_command"] {
            let output = Value::parse(&grimoria_wasm::dispatch(
                1, operation, &state, command, INPUTS,
            ))
            .unwrap();
            let result = if operation == "apply_command" {
                field(&output, "result").expect("result exists")
            } else {
                &output
            };
            assert_eq!(
                error_code(result).as_deref(),
                Some("CYCLIC_EFFECT_DEPENDENCY"),
                "{operation} {applied}"
            );
            if operation == "apply_command" {
                assert_eq!(
                    field(&output, "state").unwrap().to_wire(),
                    Value::parse(&state).unwrap().to_wire()
                );
            }
        }
    }
}

#[wasm_bindgen_test]
fn diagnostics_still_inspect_cyclic_state() {
    let diagnostic = Value::parse(&grimoria_wasm::lifecycle_check(CYCLIC)).unwrap();
    assert_eq!(
        error_code(&diagnostic).as_deref(),
        Some("CYCLIC_EFFECT_DEPENDENCY")
    );
    let invariants = Value::parse(&grimoria_wasm::invariants_check(CYCLIC)).unwrap();
    assert_ne!(
        error_code(&invariants).as_deref(),
        Some("unsupported-state")
    );
}

#[wasm_bindgen_test]
fn prototype_named_command_ids_are_own_ledger_data() {
    let mut state = BASE.to_string();
    for (index, id) in ["__proto__", "constructor", "toString", "valueOf"]
        .into_iter()
        .enumerate()
    {
        let command =
            format!(r#"{{"id":"{id}","type":"setNotes","payload":{{"notes":"{index}"}}}}"#);
        let first = Value::parse(&grimoria_wasm::dispatch(
            1,
            "apply_command",
            &state,
            &command,
            INPUTS,
        ))
        .unwrap();
        let result = field(&first, "result").unwrap();
        assert_eq!(
            string_field(result, "status").as_deref(),
            Some("allowed"),
            "{id}"
        );
        let next = field(&first, "state").unwrap();
        assert!(next.to_wire().contains(&format!("\"{id}\"")));
        let second = Value::parse(&grimoria_wasm::dispatch(
            1,
            "apply_command",
            &next.to_wire(),
            &command,
            INPUTS,
        ))
        .unwrap();
        assert_eq!(
            bool_field(field(&second, "result").unwrap(), "idempotent"),
            Some(true),
            "{id}"
        );
        state = next.to_wire();
    }
}

#[wasm_bindgen_test]
fn malformed_journal_rejects_apply_and_replay() {
    let malformed =
        r#"{"v":4,"phase":"day","notes":"old","applied":{},"journal":{"base":42,"entries":[]}}"#;
    let command = r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"new"}}"#;
    let applied = Value::parse(&grimoria_wasm::dispatch(
        1,
        "apply_command",
        malformed,
        command,
        INPUTS,
    ))
    .unwrap();
    let result = field(&applied, "result").expect("result exists");
    assert_eq!(
        string_field(result, "errorCode").as_deref(),
        Some("unsupported-state")
    );
    assert_eq!(
        field(&applied, "state").unwrap().to_wire(),
        Value::parse(malformed).unwrap().to_wire()
    );
    let replayed =
        Value::parse(&grimoria_wasm::dispatch(1, "replay", malformed, "", INPUTS)).unwrap();
    assert_eq!(
        string_field(&replayed, "errorCode").as_deref(),
        Some("journal-invalid")
    );
}

#[wasm_bindgen_test]
fn kernel_exports_reject_extreme_parameters() {
    for output in [
        grimoria_wasm::kernel_prng(1, u32::MAX),
        grimoria_wasm::kernel_id_suffixes(1, u32::MAX, 1),
        grimoria_wasm::kernel_suffix_value(0.5, u32::MAX),
        grimoria_wasm::kernel_suffix_sweep(u32::MAX, u32::MAX, 1),
    ] {
        let value = Value::parse(&output).unwrap();
        assert_eq!(string_field(&value, "kind").as_deref(), Some("limit"));
        assert!(string_field(&value, "limitKind").is_some());
    }
}

#[wasm_bindgen_test]
fn rejected_apply_leaves_the_wire_state_unchanged() {
    let command = r#"{"id":"notes-1","type":"setNotes","payload":{"notes":1}}"#;
    let output = Value::parse(&grimoria_wasm::dispatch(
        1,
        "apply_command",
        BASE,
        command,
        INPUTS,
    ))
    .unwrap();
    let result = field(&output, "result").expect("result exists");
    assert_eq!(error_code(result).as_deref(), Some("command-payload-type"));
    let state = field(&output, "state").expect("state exists");
    assert_eq!(state.to_wire(), Value::parse(BASE).unwrap().to_wire());
}
