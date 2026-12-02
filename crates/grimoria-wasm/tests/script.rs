#![cfg(target_arch = "wasm32")]

use grimoria_wire::Value;
use wasm_bindgen_test::*;

const LEGACY: &str = include_str!("../../../src/core/engine/fixtures/legacy-setup-zero-game.json");

const SCRIPT_ROLES: [&str; 10] = [
    "chef",
    "empath",
    "soldier",
    "monk",
    "virgin",
    "poisoner",
    "imp",
    "washerwoman",
    "librarian",
    "investigator",
];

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

fn strings(value: &Value) -> Vec<String> {
    match value {
        Value::Array(items) => items.iter().filter_map(|item| text(Some(item))).collect(),
        _ => Vec::new(),
    }
}

#[wasm_bindgen_test]
fn a_script_definition_round_trips_through_the_handle() {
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

    let command = r#"{"id":"script-h1","type":"bagUpdate","payload":{"patch":{"script":{"id":"wasm-script","name":"Wasm Script","edition":"custom","source":"file","roles":["chef","empath","soldier","monk","virgin","poisoner","imp","washerwoman","librarian","investigator"]},"count":7,"resetRoster":true,"roles":["chef","empath","soldier","monk","virgin","poisoner","imp"],"bluffs":["washerwoman","librarian","investigator"]}}}"#;
    let inputs = r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"script-h1"}"#;

    let applied = Value::parse(&grimoria_wasm::handle_apply(
        version, handle, command, inputs,
    ))
    .expect("apply parses");
    let result = field(&applied, "result").expect("result");
    assert_eq!(text(field(result, "status")).as_deref(), Some("allowed"));

    let rejected = r#"{"id":"script-h2","type":"bagUpdate","payload":{"patch":{"script":{"id":"wasm-script-bad","name":"Wasm Script Bad","edition":"custom","source":"file","roles":["chef","empath","soldier","monk","virgin","poisoner","imp","notarole"]},"count":7,"resetRoster":true,"roles":["chef","empath","soldier","monk","virgin","poisoner","imp","notarole"],"bluffs":[]}}}"#;
    let rejected_inputs =
        r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"script-h2"}"#;

    let applied = Value::parse(&grimoria_wasm::handle_apply(
        version,
        handle,
        rejected,
        rejected_inputs,
    ))
    .expect("rejected apply parses");
    let result = field(&applied, "result").expect("rejected result");
    assert_eq!(text(field(result, "status")).as_deref(), Some("rejected"));
    assert_eq!(
        text(field(result, "errorCode")).as_deref(),
        Some("error.unknown")
    );

    let exported =
        Value::parse(&grimoria_wasm::handle_export(version, handle)).expect("export parses");
    let state = field(&exported, "state").expect("state");
    let script = field(state, "script").expect("script");
    assert_eq!(
        text(field(script, "id")).as_deref(),
        Some("wasm-script"),
        "the allowed script survives the rejected command"
    );
    let roles = strings(field(script, "roles").expect("script roles"));
    assert_eq!(roles.len(), SCRIPT_ROLES.len());
    for role in SCRIPT_ROLES {
        assert!(
            roles.iter().any(|known| known.as_str() == role),
            "missing {role}"
        );
    }
}
