//! TypeScript oracle parity for every setup and catalog helper.

use std::fs;

use grimoria_wire::Value;

const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../fixtures/conformance/catalog-cases.json"
);

fn field<'a>(value: &'a Value, name: &str) -> Option<&'a Value> {
    match value {
        Value::Object(entries) => entries
            .iter()
            .find(|(key, _)| key.to_utf8().as_deref() == Ok(name))
            .map(|(_, value)| value),
        _ => None,
    }
}

fn text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.to_utf8().expect("fixture text is UTF-8"),
        _ => panic!("expected a string"),
    }
}

fn array(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Array(items)) => items,
        _ => panic!("expected an array"),
    }
}

#[test]
fn catalog_matches_the_typescript_oracle_structurally_and_byte_wise() {
    let fixture = Value::parse(&fs::read_to_string(FIXTURE).expect("catalog fixture is committed"))
        .expect("valid JSON");

    let mut checked = 0;
    for test_case in array(field(&fixture, "cases")) {
        let id = text(field(test_case, "id"));
        let name = text(field(test_case, "name"));
        let args = field(test_case, "args").expect("case args").to_wire();
        let expected = field(test_case, "expected").expect("case expected");

        let response = match field(test_case, "state") {
            Some(state) => Value::parse(&grimoria_domain::catalog::ability_json(
                &state.to_wire(),
                &name,
                &args,
            )),
            None => Value::parse(&grimoria_domain::catalog::catalog_json(&name, &args)),
        }
        .unwrap_or_else(|error| panic!("{id}: invalid response: {error}"));
        assert_eq!(
            field(&response, "ok"),
            Some(&Value::Bool(true)),
            "{id}: {name} failed: {}",
            response.to_wire()
        );
        let result = field(&response, "result").expect("result field");

        assert_eq!(result, expected, "{id}: {name} structure");
        assert_eq!(result.to_wire(), expected.to_wire(), "{id}: {name} bytes");
        checked += 1;
    }
    assert_eq!(
        checked,
        array(field(&fixture, "cases")).len(),
        "every fixture case was checked"
    );
}
