use grimoria_domain::State;
use grimoria_domain::command::{Inputs, apply};
use grimoria_domain::rulesets;
use grimoria_domain::script::{
    frozen_definition, night_position, parse_script, resolve_script_with, validate_frozen,
};
use grimoria_domain::tb::setup::create_game;
use grimoria_wire::{Value, Wtf16};

const AT: &str = "2026-12-02T00:00:00.000Z";

fn inputs(id: &str) -> Inputs {
    Inputs::parse(&format!(
        r#"{{"timestamp":"{AT}","seed":"seed","id":"{id}"}}"#
    ))
    .unwrap()
}

fn status(value: &Value) -> Option<String> {
    let Value::Object(entries) = value else {
        return None;
    };
    entries
        .iter()
        .find(|(key, _)| key.to_utf8().as_deref() == Ok("status"))
        .and_then(|(_, value)| match value {
            Value::String(text) => text.to_utf8().ok(),
            _ => None,
        })
}

fn new_game(version: &str) -> State {
    let mut state = create_game(7, &Wtf16::from_utf8(AT));
    let command = Value::parse(&format!(
        r#"{{"id":"new-1","type":"newGame","payload":{{"count":7}},"rulesetVersion":"{version}"}}"#
    ))
    .unwrap();
    let outcome = apply(&mut state, &command, &inputs("new-1"));
    assert_eq!(status(&outcome), Some("allowed".to_string()), "{outcome:?}");
    state
}

/// Edits the frozen definition and recomputes its content hash.
fn freeze(state: &mut State, edit: impl FnOnce(&mut Value)) {
    let definition = frozen_definition(state)
        .expect("the definition exists")
        .expect("the definition is valid");
    let mut value = definition.to_value();
    edit(&mut value);
    if let Value::Object(entries) = &mut value {
        entries.retain(|(key, _)| key.to_utf8().as_deref() != Ok("revision"));
        let revision = grimoria_domain::script::revision_of(&Value::Object(entries.clone()));
        entries.insert(
            5,
            (Wtf16::from_utf8("revision"), text(&revision.to_string())),
        );
    }
    state.set("scriptDefinition", value);
}

#[test]
fn a_new_game_under_the_frozen_ruleset_persists_the_definition() {
    let state = new_game(rulesets::FROZEN_DEFINITION);
    let definition = frozen_definition(&state)
        .expect("the field is present")
        .expect("the definition is valid");
    let script = parse_script(state.get("script").unwrap()).unwrap();

    assert_eq!(definition.ruleset_revision, rulesets::FROZEN_DEFINITION);
    assert_eq!(definition.id, script.id);
    assert_eq!(
        definition
            .roles
            .iter()
            .map(|role| role.id.clone())
            .collect::<Vec<_>>(),
        script.roles
    );
    assert_eq!(
        definition.to_value(),
        resolve_script_with(&script, rulesets::FROZEN_DEFINITION).to_value()
    );
    assert!(validate_frozen(&state).is_ok());
}

#[test]
fn an_unrelated_command_does_not_populate_a_historical_state() {
    let mut state = create_game(7, &Wtf16::from_utf8(AT));
    let command = Value::parse(
        r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"hello"},"rulesetVersion":"tb-bmr-snv-2026-12-02"}"#,
    )
    .unwrap();
    let outcome = apply(&mut state, &command, &inputs("notes-1"));
    assert_eq!(status(&outcome), Some("allowed".to_string()), "{outcome:?}");
    assert!(state.get("scriptDefinition").is_none());
}

#[test]
fn a_script_change_under_the_frozen_ruleset_persists_the_definition() {
    let mut state = new_game(rulesets::FROZEN_DEFINITION);
    let command = Value::parse(
        r#"{"id":"bag-1","type":"bagUpdate","rulesetVersion":"tb-bmr-snv-2026-12-02","payload":{"patch":{"script":{"id":"mixed-freeze","name":"Mixed","edition":"custom","source":"file","roles":["chef","empath","soldier","monk","virgin","poisoner","imp","washerwoman","librarian","investigator"]},"count":7,"resetRoster":true,"roles":["chef","empath","soldier","monk","virgin","poisoner","imp"],"bluffs":["washerwoman","librarian","investigator"]}}}"#,
    )
    .unwrap();
    let outcome = apply(&mut state, &command, &inputs("bag-1"));
    assert_eq!(status(&outcome), Some("allowed".to_string()), "{outcome:?}");

    let definition = frozen_definition(&state)
        .expect("the field is present")
        .expect("the definition is valid");
    assert_eq!(definition.id, "mixed-freeze");
    assert!(definition.roles.iter().any(|role| role.id == "virgin"));
    assert!(validate_frozen(&state).is_ok());
}

#[test]
fn a_script_change_under_an_older_ruleset_does_not_populate_the_definition() {
    let mut state = new_game(rulesets::STEP_CHOICE_LOG);
    let command = Value::parse(
        r#"{"id":"bag-2","type":"bagUpdate","rulesetVersion":"tb-bmr-snv-2026-11-24","payload":{"patch":{"script":{"id":"mixed-old","name":"Mixed","edition":"custom","source":"file","roles":["chef","empath","soldier","monk","virgin","poisoner","imp","washerwoman","librarian","investigator"]},"count":7,"resetRoster":true,"roles":["chef","empath","soldier","monk","virgin","poisoner","imp"],"bluffs":["washerwoman","librarian","investigator"]}}}"#,
    )
    .unwrap();
    let outcome = apply(&mut state, &command, &inputs("bag-2"));
    assert_eq!(status(&outcome), Some("allowed".to_string()), "{outcome:?}");
    assert!(state.get("scriptDefinition").is_none());
}

#[test]
fn an_import_with_a_malformed_definition_is_rejected() {
    let state = new_game(rulesets::FROZEN_DEFINITION);
    let mut game = state.value().clone();
    if let Value::Object(entries) = &mut game
        && let Some((_, Value::Object(definition))) = entries
            .iter_mut()
            .find(|(key, _)| key.to_utf8().as_deref() == Ok("scriptDefinition"))
    {
        definition.retain(|(key, _)| key.to_utf8().as_deref() != Ok("revision"));
        definition.push((Wtf16::from_utf8("revision"), text("0")));
    }
    let save = Value::Object(vec![
        (Wtf16::from_utf8("format"), text("pocket-grimoire")),
        (Wtf16::from_utf8("version"), Value::Number(4.0)),
        (Wtf16::from_utf8("game"), game),
    ]);
    let mut target = create_game(7, &Wtf16::from_utf8(AT));
    let command = Value::Object(vec![
        (Wtf16::from_utf8("id"), text("import-1")),
        (Wtf16::from_utf8("type"), text("importGame")),
        (
            Wtf16::from_utf8("payload"),
            Value::Object(vec![(
                Wtf16::from_utf8("text"),
                Value::String(Wtf16::from_utf8(&save.to_wire())),
            )]),
        ),
    ]);
    let outcome = apply(&mut target, &command, &inputs("import-1"));
    assert_eq!(
        status(&outcome),
        Some("rejected".to_string()),
        "{outcome:?}"
    );
}

#[test]
fn frozen_positions_govern_the_night_order() {
    let mut state = new_game(rulesets::FROZEN_DEFINITION);
    freeze(&mut state, |value| {
        let Value::Object(entries) = value else {
            return;
        };
        let Some((_, Value::Array(roles))) = entries
            .iter_mut()
            .find(|(key, _)| key.to_utf8().as_deref() == Ok("roles"))
        else {
            return;
        };
        for role in roles {
            let Value::Object(fields) = role else {
                continue;
            };
            let is_washerwoman = fields.iter().any(|(key, value)| {
                key.to_utf8().as_deref() == Ok("id") && text_matches(value, "washerwoman")
            });
            if is_washerwoman {
                for (key, value) in fields {
                    if key.to_utf8().as_deref() == Ok("firstNight") {
                        *value = Value::Number(0.0);
                    }
                }
            }
        }
    });

    assert_eq!(night_position(&state, "washerwoman", true), Some(0));
    assert_eq!(
        grimoria_domain::registry::night_position("washerwoman", true),
        Some(51)
    );
    assert!(validate_frozen(&state).is_ok());
}

fn text(value: &str) -> Value {
    Value::String(Wtf16::from_utf8(value))
}

fn text_matches(value: &Value, expected: &str) -> bool {
    matches!(value, Value::String(text) if text.to_utf8().as_deref() == Ok(expected))
}
