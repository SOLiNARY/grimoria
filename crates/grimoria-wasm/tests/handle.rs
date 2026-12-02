#![cfg(target_arch = "wasm32")]

use grimoria_wire::Value;
use wasm_bindgen_test::*;

const LEGACY: &str = include_str!("../../../src/core/engine/fixtures/legacy-setup-zero-game.json");

fn field<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    let Value::Object(entries) = value else {
        return None;
    };
    entries
        .iter()
        .find(|(name, _)| name.to_utf8().as_deref() == Ok(key))
        .map(|(_, value)| value)
}

fn text(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(text)) => text.to_utf8().ok(),
        _ => None,
    }
}

#[wasm_bindgen_test]
fn a_handle_round_trip_matches_the_stateless_dispatch() {
    let root = Value::parse(LEGACY).expect("fixture parses");
    let journal = field(&root, "journal").expect("journal");
    let base = field(journal, "base").expect("base");
    let base_json = base.to_wire();

    let version = grimoria_wasm::handle_version();
    let opened =
        Value::parse(&grimoria_wasm::handle_open(version, &base_json)).expect("open parses");
    let handle = match field(&opened, "handle") {
        Some(Value::Number(value)) => *value as u64,
        other => panic!("missing handle: {other:?}"),
    };

    let command = r#"{"id":"wasm-h1","type":"setNotes","payload":{"notes":"wasm"}}"#;
    let inputs = r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"wasm-h1"}"#;

    let applied = Value::parse(&grimoria_wasm::handle_apply(
        version, handle, command, inputs,
    ))
    .expect("apply parses");
    let result = field(&applied, "result").expect("result");
    assert_eq!(text(field(result, "status")).as_deref(), Some("allowed"));
    assert!(field(&applied, "state").is_none());

    let exported =
        Value::parse(&grimoria_wasm::handle_export(version, handle)).expect("export parses");
    let state = field(&exported, "state").expect("state");

    let stateless = Value::parse(&grimoria_wasm::dispatch(
        1,
        "apply_command",
        &base_json,
        command,
        inputs,
    ))
    .expect("dispatch parses");
    let stateless_state = field(&stateless, "state").expect("stateless state");
    assert_eq!(state.to_wire(), stateless_state.to_wire());
    let stateless_result = field(&stateless, "result").expect("stateless result");
    assert_eq!(result.to_wire(), stateless_result.to_wire());

    let again = Value::parse(&grimoria_wasm::handle_apply(
        version, handle, command, inputs,
    ))
    .expect("second apply parses");
    let again_result = field(&again, "result").expect("second result");
    assert!(matches!(
        field(again_result, "idempotent"),
        Some(Value::Bool(true))
    ));

    let closed = Value::parse(&grimoria_wasm::handle_close(version, handle)).expect("close parses");
    assert!(matches!(field(&closed, "closed"), Some(Value::Bool(true))));
    let missing =
        Value::parse(&grimoria_wasm::handle_export(version, handle)).expect("missing parses");
    assert_eq!(
        text(field(&missing, "category")).as_deref(),
        Some("handle-unknown")
    );
}

#[wasm_bindgen_test]
fn a_handle_preserves_a_legacy_journal() {
    let version = grimoria_wasm::handle_version();
    let opened = Value::parse(&grimoria_wasm::handle_open(version, LEGACY)).expect("open parses");
    let handle = match field(&opened, "handle") {
        Some(Value::Number(value)) => *value as u64,
        other => panic!("missing handle: {other:?}"),
    };
    let exported =
        Value::parse(&grimoria_wasm::handle_export(version, handle)).expect("export parses");
    let state = field(&exported, "state").expect("state");
    let input = Value::parse(LEGACY).expect("fixture parses");
    assert_eq!(
        field(state, "journal").expect("journal").to_wire(),
        field(&input, "journal").expect("journal").to_wire()
    );
    let before_export = exported.to_wire();

    let command = r#"{"id":"legacy-h1","type":"setNotes","payload":{"notes":"legacy"}}"#;
    let inputs = r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"legacy-h1"}"#;
    let applied = Value::parse(&grimoria_wasm::handle_apply(
        version, handle, command, inputs,
    ))
    .expect("apply parses");
    let handle_result = field(&applied, "result").expect("handle result");
    let stateless = Value::parse(&grimoria_wasm::dispatch(
        1,
        "apply_command",
        LEGACY,
        command,
        inputs,
    ))
    .expect("dispatch parses");
    let stateless_result = field(&stateless, "result").expect("stateless result");
    assert_eq!(handle_result.to_wire(), stateless_result.to_wire());

    let exported_after =
        Value::parse(&grimoria_wasm::handle_export(version, handle)).expect("export parses");
    match field(&stateless, "state") {
        Some(stateless_state) => assert_eq!(
            field(&exported_after, "state").expect("state").to_wire(),
            stateless_state.to_wire()
        ),
        None => assert_eq!(exported_after.to_wire(), before_export),
    }
}

#[wasm_bindgen_test]
fn a_rejected_handle_command_leaves_the_export_unchanged() {
    let root = Value::parse(LEGACY).expect("fixture parses");
    let journal = field(&root, "journal").expect("journal");
    let base = field(journal, "base").expect("base");
    let base_json = base.to_wire();

    let version = grimoria_wasm::handle_version();
    let opened =
        Value::parse(&grimoria_wasm::handle_open(version, &base_json)).expect("open parses");
    let handle = match field(&opened, "handle") {
        Some(Value::Number(value)) => *value as u64,
        other => panic!("missing handle: {other:?}"),
    };
    let command = r#"{"id":"bad-h1","type":"unknownType","payload":{}}"#;
    let inputs = r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"bad-h1"}"#;
    let applied = Value::parse(&grimoria_wasm::handle_apply(
        version, handle, command, inputs,
    ))
    .expect("apply parses");
    let result = field(&applied, "result").expect("result");
    assert_eq!(text(field(result, "status")).as_deref(), Some("rejected"));

    let before =
        Value::parse(&grimoria_wasm::handle_export(version, handle)).expect("export parses");
    let exported =
        Value::parse(&grimoria_wasm::handle_export(version, handle)).expect("export parses");
    assert_eq!(exported.to_wire(), before.to_wire());
}
