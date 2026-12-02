//! TypeScript oracle parity for the projections and the v4 save envelope.

use std::fs;

use grimoria_domain::State;
use grimoria_domain::projection::{
    handoff_session, project_seats, public_projection, revealed_seat,
};
use grimoria_domain::save::{
    export_save, export_save_text, import_save, journal_integrity, validate_state,
};
use grimoria_wire::{Value, Wtf16};

const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../fixtures/conformance/projection-cases.json"
);

fn fixture() -> Value {
    Value::parse(&fs::read_to_string(FIXTURE).expect("fixture is committed")).expect("valid JSON")
}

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

fn state_of(case: &Value) -> State {
    State::from_value(field(case, "state").expect("case state").clone()).expect("state object")
}

fn expected_strings(value: Option<&Value>) -> Vec<String> {
    array(value).iter().map(|item| text(Some(item))).collect()
}

#[test]
fn projections_match_the_typescript_oracle_structurally_and_byte_wise() {
    let fixture = fixture();
    for case in array(field(&fixture, "cases")) {
        let id = text(field(case, "id"));
        let state = state_of(case);

        let public = public_projection(&state);
        let expected_public = field(case, "public").expect("public expectation");
        assert_eq!(public, *expected_public, "{id}: public structure");
        assert_eq!(
            public.to_wire(),
            expected_public.to_wire(),
            "{id}: public bytes"
        );

        let seats = project_seats(&state);
        let expected_seats = field(case, "seats").expect("seat expectation");
        assert_eq!(seats, *expected_seats, "{id}: seat structure");
        assert_eq!(
            seats.to_wire(),
            expected_seats.to_wire(),
            "{id}: seat bytes"
        );

        let session = handoff_session(&state);
        assert_eq!(
            session,
            text(field(case, "handoff")),
            "{id}: handoff session"
        );

        let reveal = field(case, "reveal").expect("reveal expectation");
        let selection = field(reveal, "selection").expect("selection");
        let revealed = revealed_seat(&seats, &session, Some(selection));
        let expected_reveal = field(reveal, "result").expect("reveal result");
        assert_eq!(revealed, *expected_reveal, "{id}: revealed seat");
        assert_eq!(
            revealed.to_wire(),
            expected_reveal.to_wire(),
            "{id}: reveal bytes"
        );
    }
}

#[test]
fn the_save_envelope_matches_the_typescript_export_and_import() {
    let fixture = fixture();
    let exported_at = Wtf16::from_utf8(&text(field(&fixture, "exportedAt")));
    for case in array(field(&fixture, "cases")) {
        let id = text(field(case, "id"));
        let state = state_of(case);

        let export = export_save(&state, &exported_at);
        assert_eq!(
            export.to_wire(),
            text(field(case, "exportWire")),
            "{id}: export bytes"
        );
        assert_eq!(
            export_save_text(&state, &exported_at),
            text(field(case, "exportPretty")),
            "{id}: pretty export bytes"
        );

        let pretty = text(field(case, "exportPretty"));
        let parsed = Value::parse(&pretty).expect("the export parses");
        let expected = field(case, "import").expect("import expectation");
        let actual = import_save(&parsed, &exported_at);
        match field(expected, "state") {
            Some(expected_state) => {
                let actual = actual.unwrap_or_else(|error| panic!("{id}: {}", error.error));
                assert_eq!(actual.to_value(), *expected_state, "{id}: import result");
            }
            None => {
                let error = actual.expect_err(&format!("{id} must reject"));
                assert_eq!(error.to_value(), *expected, "{id}: import error");
            }
        }

        assert_eq!(
            expected_strings(field(case, "validate")),
            validate_state(state.value()),
            "{id}: validateState"
        );
        assert_eq!(
            field(case, "journalIntegrity").and_then(|value| match value {
                Value::Null => None,
                Value::String(text) => Some(text.to_utf8().expect("integrity text")),
                _ => None,
            }),
            journal_integrity(&state),
            "{id}: journal integrity"
        );
    }
}

#[test]
fn save_cases_match_the_typescript_import_and_errors() {
    let fixture = fixture();
    let exported_at = Wtf16::from_utf8(&text(field(&fixture, "exportedAt")));
    for case in array(field(&fixture, "saveCases")) {
        let id = text(field(case, "id"));
        let input = field(case, "input").expect("input");
        let expected = field(case, "result").expect("result");
        let at = match field(case, "at") {
            Some(Value::String(at)) => at.clone(),
            _ => exported_at.clone(),
        };
        let actual = import_save(input, &at);
        if let Some(expected_state) = field(expected, "state") {
            let actual = actual.unwrap_or_else(|error| panic!("{id}: {}", error.error));
            assert_eq!(actual.to_value(), *expected_state, "{id}: migrated state");
        } else {
            let error = actual.expect_err(&format!("{id} must reject"));
            assert_eq!(error.to_value(), *expected, "{id}: import error");
        }
    }
}

fn player_values(state: &Value) -> Vec<&Value> {
    match field(state, "players") {
        Some(Value::Object(players)) => players.iter().map(|(_, player)| player).collect(),
        _ => Vec::new(),
    }
}

#[test]
fn projections_never_carry_a_secret_the_typescript_projection_omits() {
    let fixture = fixture();
    for case in array(field(&fixture, "cases")) {
        let id = text(field(case, "id"));
        let state_value = field(case, "state").expect("state");
        let state = state_of(case);
        let public = public_projection(&state).to_wire();
        let seats = project_seats(&state).to_wire();
        let expected_public = field(case, "public").expect("public").to_wire();
        let expected_seats = field(case, "seats").expect("seats").to_wire();

        let mut secrets: Vec<String> = Vec::new();
        if let Some(notes) = field(state_value, "notes").and_then(|value| match value {
            Value::String(text) => Some(text.to_utf8().unwrap_or_default()),
            _ => None,
        }) {
            secrets.push(notes);
        }
        for player in player_values(state_value) {
            for name in ["roleId", "notes"] {
                if let Some(secret) = field(player, name).and_then(|value| match value {
                    Value::String(text) => Some(text.to_utf8().unwrap_or_default()),
                    _ => None,
                }) {
                    secrets.push(secret);
                }
            }
        }
        for secret in secrets {
            if secret.is_empty() {
                continue;
            }
            if !expected_public.contains(&secret) {
                assert!(!public.contains(&secret), "{id}: public leaks {secret}");
            }
            if !expected_seats.contains(&secret) {
                assert!(!seats.contains(&secret), "{id}: seats leak {secret}");
            }
        }
        for name in [
            "roleId",
            "shownRoleId",
            "notes",
            "effects",
            "grimoire",
            "journal",
            "bluffs",
        ] {
            if !expected_public.contains(name) {
                assert!(!public.contains(name), "{id}: public names {name}");
            }
        }
    }
}

#[test]
fn import_preserves_unknown_fields_and_lone_surrogates() {
    let fixture = fixture();
    let case = array(field(&fixture, "cases"))
        .iter()
        .find(|case| text(field(case, "id")) == "tb-night")
        .expect("tb-night fixture")
        .clone();
    let mut state = state_of(&case);
    state.set(
        "unknownTop",
        Value::Object(vec![(Wtf16::from_utf8("kept"), Value::Bool(true))]),
    );
    state.set(
        "notes",
        Value::String(Wtf16::from_code_units(vec![0xD800, 0x0041])),
    );
    let exported = export_save(&state, &Wtf16::from_utf8("2026-11-30T00:00:01.000Z"));
    assert!(
        exported
            .to_wire()
            .contains("\"unknownTop\":{\"kept\":true}")
    );
    assert!(exported.to_wire().contains("\\ud800"));
    let imported = import_save(&exported, &Wtf16::from_utf8("2026-11-30T00:00:01.000Z"))
        .expect("a valid state with unknown fields imports");
    assert_eq!(
        field(imported.value(), "unknownTop"),
        Some(&Value::Object(vec![(
            Wtf16::from_utf8("kept"),
            Value::Bool(true)
        )]))
    );
    assert_eq!(
        field(imported.value(), "notes"),
        Some(&Value::String(Wtf16::from_code_units(vec![0xD800, 0x0041])))
    );
}

#[test]
fn a_planted_secret_never_reaches_a_projection() {
    let fixture = fixture();
    let case = array(field(&fixture, "cases"))
        .iter()
        .find(|case| text(field(case, "id")) == "tb-night")
        .expect("tb-night fixture")
        .clone();
    let mut state = state_of(&case);
    state.set("notes", Value::String(Wtf16::from_utf8("LEAK-HOST-SECRET")));
    if let Some(Value::Object(players)) = state.get_mut("players")
        && let Some((_, Value::Object(fields))) = players.first_mut()
    {
        fields
            .iter_mut()
            .find(|(name, _)| name.to_utf8().as_deref() == Ok("notes"))
            .expect("a player has notes")
            .1 = Value::String(Wtf16::from_utf8("LEAK-PLAYER-SECRET"));
    }

    for output in [
        public_projection(&state).to_wire(),
        project_seats(&state).to_wire(),
        handoff_session(&state),
    ] {
        assert!(!output.contains("LEAK-HOST-SECRET"));
        assert!(!output.contains("LEAK-PLAYER-SECRET"));
        assert!(!output.contains("grimoire"));
        assert!(!output.contains("journal"));
    }
}
