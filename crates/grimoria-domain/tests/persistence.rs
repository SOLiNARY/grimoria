use grimoria_domain::command::{
    MAX_FINAL_STATE_BYTES, MAX_REQUEST_BYTES, apply, dispatch, kernel_id_suffixes_json,
    kernel_prng_json, kernel_suffix_sweep_json, kernel_suffix_value_json, prepare, replay,
};
use grimoria_domain::rulesets::ALL;
use grimoria_domain::state::{State, entries, field};
use grimoria_wire::{Limits, Operation, Value};

const INPUTS: &str = r#"{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed-1","id":"fallback"}"#;
const NOTES: &str = r#"{"id":"notes-1","type":"setNotes","payload":{"notes":"new"}}"#;

fn state() -> State {
    State::parse(
        r#"{"v":4,"phase":"day","notes":"old","applied":{},"journal":{"base":null,"entries":[]}}"#,
    )
    .unwrap()
}

fn text(value: &str) -> Value {
    Value::String(grimoria_wire::Wtf16::from_utf8(value))
}

fn state_with_journal(journal: &str) -> State {
    State::parse(&format!(
        r#"{{"v":4,"phase":"day","notes":"old","applied":{{}},"journal":{journal}}}"#
    ))
    .unwrap()
}

fn error_code(value: &Value) -> Option<String> {
    let Value::Object(fields) = value else {
        return None;
    };
    fields
        .iter()
        .find(|(key, _)| key.to_utf8().as_deref() == Ok("errorCode"))
        .and_then(|(_, value)| match value {
            Value::String(text) => text.to_utf8().ok(),
            _ => None,
        })
}

fn status(value: &Value) -> Option<String> {
    let Value::Object(fields) = value else {
        return None;
    };
    fields
        .iter()
        .find(|(key, _)| key.to_utf8().as_deref() == Ok("status"))
        .and_then(|(_, value)| match value {
            Value::String(text) => text.to_utf8().ok(),
            _ => None,
        })
}

fn apply_command(value: &mut State, command: &str) -> Value {
    apply(
        value,
        &Value::parse(command).unwrap(),
        &grimoria_domain::command::Inputs::parse(INPUTS).unwrap(),
    )
}

fn replay_state(value: &mut State) -> Value {
    replay(value)
}

#[test]
fn every_supported_committed_legacy_fixture_replays() {
    for (name, raw) in [
        (
            "legacy-demon-wake-game.json",
            include_str!("../../../src/core/engine/fixtures/legacy-demon-wake-game.json"),
        ),
        (
            "legacy-seat-order-game.json",
            include_str!("../../../src/core/engine/fixtures/legacy-seat-order-game.json"),
        ),
        (
            "legacy-setup-zero-game.json",
            include_str!("../../../src/core/engine/fixtures/legacy-setup-zero-game.json"),
        ),
    ] {
        let original = state_from_fixture(raw);
        let expected = normalized_canonical(&original);
        let journal = original.get("journal").cloned();
        let mut state = original.clone();
        let result = replay_state(&mut state);
        assert_eq!(
            status_field(&result, "ok"),
            Some(true),
            "{name}: {}",
            result.to_wire()
        );
        assert_eq!(
            normalized_canonical(&state),
            expected,
            "{name} canonical state"
        );
        if original.get("jugglers").is_none() {
            assert!(
                state.get("jugglers").is_none(),
                "{name} must keep the absent juggler ledger absent"
            );
        }
        assert_eq!(state.get("journal"), journal.as_ref(), "{name} journal");
        // Re-execution may refresh followUp/result metadata; the identity
        // envelope and the set of applied ids must survive exactly.
        assert_eq!(
            applied_signature(&state),
            applied_signature(&original),
            "{name} ledger"
        );
        let journal_entries = match state.get("journal").and_then(entries) {
            Some(entries) => match field(entries, "entries") {
                Some(Value::Array(entries)) => entries.clone(),
                _ => Vec::new(),
            },
            None => Vec::new(),
        };
        if let Some(last) = journal_entries.last() {
            let fields = entries(last).unwrap_or(&[]);
            let command = Value::Object(vec![
                (
                    grimoria_wire::Wtf16::from_utf8("id"),
                    field(fields, "id").cloned().unwrap_or(Value::Null),
                ),
                (
                    grimoria_wire::Wtf16::from_utf8("type"),
                    field(fields, "type").cloned().unwrap_or(Value::Null),
                ),
                (
                    grimoria_wire::Wtf16::from_utf8("payload"),
                    field(fields, "payload").cloned().unwrap_or(Value::Null),
                ),
                (
                    grimoria_wire::Wtf16::from_utf8("at"),
                    field(fields, "at").cloned().unwrap_or(Value::Null),
                ),
                (
                    grimoria_wire::Wtf16::from_utf8("rulesetVersion"),
                    field(fields, "rulesetVersion")
                        .cloned()
                        .unwrap_or(Value::Null),
                ),
            ])
            .to_wire();
            let mut retried = state.clone();
            let retried_result = apply_command(&mut retried, &command);
            assert_eq!(
                status_field(&retried_result, "idempotent"),
                Some(true),
                "{name} retry: {}",
                retried_result.to_wire()
            );
            let mut changed = state.clone();
            let changed_command =
                command.replace(r#""payload":{}"#, r#""payload":{"changed":true}"#);
            if changed_command != command {
                let conflict = apply_command(&mut changed, &changed_command);
                assert_eq!(
                    error_code(&conflict).as_deref(),
                    Some("command-id-conflict"),
                    "{name} changed payload: {}",
                    conflict.to_wire()
                );
            }
        }
    }
}

fn state_from_fixture(raw: &str) -> State {
    let parsed = Value::parse(raw).unwrap();
    let game = match &parsed {
        Value::Object(fields) => fields
            .iter()
            .find(|(key, _)| key.to_utf8().as_deref() == Ok("game"))
            .map(|(_, value)| value.clone())
            .unwrap_or(parsed.clone()),
        _ => parsed.clone(),
    };
    State::from_value(game).unwrap()
}

fn applied_signature(state: &State) -> String {
    let mut out = String::new();
    for (id, record) in entries(state.get("applied").unwrap_or(&Value::Null)).unwrap_or(&[]) {
        let entries = entries(record).unwrap_or(&[]);
        let get = |name: &str| field(entries, name).map(Value::to_wire).unwrap_or_default();
        out.push_str(&format!(
            "{}|{}|{}|{}|{}\n",
            id.to_utf8().unwrap_or_default(),
            get("type"),
            get("at"),
            get("rulesetVersion"),
            get("undoable")
        ));
    }
    out
}

fn normalized_canonical(state: &State) -> String {
    let mut value = state.to_value();
    if let Value::Object(fields) = &mut value {
        fields.retain(|(name, value)| {
            !(name.to_utf8().as_deref() == Ok("jugglers")
                && matches!(value, Value::Object(entries) if entries.is_empty()))
        });
    }
    State::from_value(value)
        .map(|state| grimoria_domain::kernel::canonical_state_json(&state))
        .unwrap_or_default()
}

fn status_field(value: &Value, key: &str) -> Option<bool> {
    let Value::Object(fields) = value else {
        return None;
    };
    fields
        .iter()
        .find(|(name, _)| name.to_utf8().as_deref() == Ok(key))
        .and_then(|(_, value)| match value {
            Value::Bool(value) => Some(*value),
            _ => None,
        })
}

#[test]
fn all_fifteen_ruleset_versions_prepare_and_replay() {
    for (index, version) in ALL.iter().enumerate() {
        let mut state = state();
        let command = format!(
            r#"{{"id":"version-{index}","type":"setNotes","payload":{{"notes":"{version}"}},"rulesetVersion":"{version}"}}"#
        );
        let result = apply_command(&mut state, &command);
        assert_eq!(
            status(&result).as_deref(),
            Some("allowed"),
            "{version}: {}",
            result.to_wire()
        );
        let replay_result = replay_state(&mut state);
        assert_eq!(
            status_field(&replay_result, "ok"),
            Some(true),
            "{version}: {}",
            replay_result.to_wire()
        );
    }
}

#[test]
fn malformed_journal_records_reject_atomically() {
    let cases = [
        "42",
        r#"{}"#,
        r#"{"base":42,"entries":[]}"#,
        r#"{"base":null,"entries":"no"}"#,
        r#"{"base":null,"entries":[42]}"#,
        r#"{"base":null,"entries":[{"id":"x"}]}"#,
        r#"{"base":null,"entries":[{"id":"x","type":"setNotes","payload":null,"at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","fingerprint":"{}"}]}"#,
        r#"{"base":null,"entries":[{"id":"x","type":"setNotes","payload":{},"at":"","rulesetVersion":"tb-bmr-snv-2026-11-24","fingerprint":"{\"payload\":{},\"rulesetVersion\":\"tb-bmr-snv-2026-11-24\",\"type\":\"setNotes\"}"}]}"#,
        r#"{"base":null,"entries":[{"id":"x","type":"setNotes","payload":{},"at":"2026-11-28T00:00:00.000Z","fingerprint":"{\"payload\":{},\"rulesetVersion\":\"tb-bmr-snv-2026-11-24\",\"type\":\"setNotes\"}"}]}"#,
        r#"{"base":null,"entries":[{"id":"x","type":"setNotes","payload":{},"at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24"}]}"#,
        r#"{"base":null,"entries":[{"id":"x","type":"setNotes","payload":{},"at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","fingerprint":7}]}"#,
        r#"{"base":null,"entries":[{"id":"x","type":"setNotes","payload":{},"at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","fingerprint":"{\"payload\":{},\"rulesetVersion\":\"tb-bmr-snv-2026-11-24\",\"type\":\"setNotes\"}","identity":"00000000000000000000000000000000"}]}"#,
        r#"{"base":null,"entries":[{"id":"x","type":"setNotes","payload":{},"at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2020-01-01","fingerprint":"{}"}]}"#,
    ];
    for journal in cases {
        let mut value = state_with_journal(journal);
        let before = value.to_json();
        let result = apply_command(&mut value, NOTES);
        assert_eq!(
            status(&result).as_deref(),
            Some("rejected"),
            "{journal}: {}",
            result.to_wire()
        );
        assert_eq!(value.to_json(), before, "{journal}");
        let mut replay_value = value.clone();
        let replay_result = replay_state(&mut replay_value);
        assert_eq!(
            status_field(&replay_result, "ok"),
            Some(false),
            "{journal}: {}",
            replay_result.to_wire()
        );
    }
}

#[test]
fn a_malformed_journal_entry_rejects_the_whole_journal_and_the_later_command() {
    let journal = concat!(
        r#"{"base":{"v":4,"phase":"day","notes":"old","applied":{}},"entries":[42,"#,
        r#"{"id":"later","type":"setNotes","payload":{"notes":"later"},"at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","fingerprint":"{\"payload\":{\"notes\":\"later\"},\"rulesetVersion\":\"tb-bmr-snv-2026-11-24\",\"type\":\"setNotes\"}"}"#,
        "]}",
    );
    let mut value = state_with_journal(journal);
    let before = value.to_json();
    let result = replay_state(&mut value);
    assert_eq!(
        status_field(&result, "ok"),
        Some(false),
        "{}",
        result.to_wire()
    );
    assert_eq!(
        value.to_json(),
        before,
        "the rejected journal leaves the state unchanged"
    );
    let applied = value.get("applied").and_then(entries).unwrap_or(&[]);
    assert_eq!(applied.len(), 0, "the later command must not be applied");
}

#[test]
fn ledger_keys_are_required_and_consistent() {
    let command = Value::parse(NOTES).unwrap();
    let inputs = grimoria_domain::command::Inputs::parse(INPUTS).unwrap();
    let prepared = prepare(&command, &inputs).unwrap();
    let fingerprint = Value::String(prepared.fingerprint.clone()).to_wire();
    let base = format!(
        r#"{{"v":4,"phase":"day","notes":"old","applied":{{"notes-1":{{"type":"setNotes","at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","fingerprint":{fingerprint},"undoable":false}}}},"journal":{{"base":null,"entries":[]}}}}"#
    );
    let mut valid = State::parse(&base).unwrap();
    let idempotent = apply_command(&mut valid, NOTES);
    assert_eq!(
        status_field(&idempotent, "idempotent"),
        Some(true),
        "{}",
        idempotent.to_wire()
    );

    let no_key = r#"{"v":4,"phase":"day","notes":"old","applied":{"c1":{"type":"setNotes","at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","undoable":false}},"journal":{"base":null,"entries":[]}}"#;
    let bad_identity = r#"{"v":4,"phase":"day","notes":"old","applied":{"c1":{"type":"setNotes","at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","identity":"short"}},"journal":{"base":null,"entries":[]}}"#;
    let mismatch = format!(
        r#"{{"v":4,"phase":"day","notes":"old","applied":{{"c1":{{"type":"setNotes","at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","fingerprint":{fingerprint},"identity":"00000000000000000000000000000000"}}}},"journal":{{"base":null,"entries":[]}}}}"#
    );
    for json in [no_key, bad_identity, mismatch.as_str()] {
        let mut value = State::parse(json).unwrap();
        let before = value.to_json();
        let result = apply_command(&mut value, NOTES);
        assert_eq!(
            status(&result).as_deref(),
            Some("rejected"),
            "{}",
            result.to_wire()
        );
        assert_eq!(value.to_json(), before);
        assert_ne!(status_field(&result, "idempotent"), Some(true));
    }
}

#[test]
fn prototype_named_command_ids_are_own_data() {
    for (index, id) in ["__proto__", "constructor", "toString", "valueOf"]
        .into_iter()
        .enumerate()
    {
        let mut value = state();
        let command =
            format!(r#"{{"id":"{id}","type":"setNotes","payload":{{"notes":"{index}"}}}}"#);
        let first = apply_command(&mut value, &command);
        assert_eq!(
            status(&first).as_deref(),
            Some("allowed"),
            "{id}: {}",
            first.to_wire()
        );
        let second = apply_command(&mut value, &command);
        assert_eq!(
            status_field(&second, "idempotent"),
            Some(true),
            "{id}: {}",
            second.to_wire()
        );
        assert!(value.to_json().contains(&format!("\"{id}\"")));
    }
}

#[test]
fn kernel_exports_reject_extreme_parameters() {
    for output in [
        kernel_prng_json(1, u32::MAX),
        kernel_id_suffixes_json(1, u32::MAX, 1),
        kernel_id_suffixes_json(1, 1, u32::MAX),
        kernel_suffix_value_json(0.5, u32::MAX),
        kernel_suffix_sweep_json(u32::MAX, u32::MAX, 1),
    ] {
        let value = Value::parse(&output).unwrap();
        assert_eq!(status_field_field(&value, "kind").as_deref(), Some("limit"));
        assert!(status_field_field(&value, "limitKind").is_some());
    }
}

fn status_field_field(value: &Value, key: &str) -> Option<String> {
    let Value::Object(fields) = value else {
        return None;
    };
    fields
        .iter()
        .find(|(name, _)| name.to_utf8().as_deref() == Ok(key))
        .and_then(|(_, value)| match value {
            Value::String(text) => text.to_utf8().ok(),
            _ => None,
        })
}

#[test]
fn aggregate_request_limit_rejects_before_parsing() {
    let oversized = "x".repeat(MAX_REQUEST_BYTES + 1);
    let output = dispatch(1, Operation::ValidateCommand, &oversized, "{}", "{}");
    let value = Value::parse(&output).unwrap();
    assert_eq!(status_field_field(&value, "kind").as_deref(), Some("limit"));
    assert_eq!(
        status_field_field(&value, "limitKind").as_deref(),
        Some("request-bytes")
    );
}

#[test]
fn final_state_limit_rejects_after_ledger_and_journal_append() {
    let mut value = state();
    let before = value.to_json();
    let command = format!(
        r#"{{"id":"large","type":"setNotes","payload":{{"notes":"{}"}}}}"#,
        "y".repeat(MAX_FINAL_STATE_BYTES / 3 + 1024)
    );
    let result = apply_command(&mut value, &command);
    assert_eq!(status(&result).as_deref(), Some("rejected"));
    assert_eq!(
        error_code(&result).as_deref(),
        Some("limit"),
        "{}",
        result.to_wire()
    );
    assert_eq!(value.to_json(), before);
}

#[test]
fn successful_response_parses_under_the_same_limits() {
    let mut value = state();
    let state_json = value.to_json();
    let result = apply_command(&mut value, NOTES);
    assert_eq!(status(&result).as_deref(), Some("allowed"));
    let output = serde_json_like(&result);
    assert!(Value::parse_with_limits(&output, &Limits::default()).is_ok());
    assert!(Value::parse_with_limits(&value.to_json(), &Limits::default()).is_ok());
    let dispatched = dispatch(1, Operation::ApplyCommand, &state_json, NOTES, INPUTS);
    assert!(Value::parse_with_limits(&dispatched, &Limits::default()).is_ok());
}

fn serde_json_like(value: &Value) -> String {
    value.to_wire()
}

#[test]
fn applied_ledger_boundary_rejects_without_pruning() {
    let mut value = state();
    let mut applied = Vec::new();
    for index in 0..10_000 {
        applied.push((
            grimoria_wire::Wtf16::from_utf8(&format!("old-{index}")),
            grimoria_domain::command::object(vec![
                ("type", text("setNotes")),
                ("at", text("2026-11-28T00:00:00.000Z")),
                ("rulesetVersion", text("tb-bmr-snv-2026-11-24")),
                ("identity", text("00000000000000000000000000000000")),
            ]),
        ));
    }
    value.set("applied", Value::Object(applied));
    let before = value.to_json();
    let result = apply_command(&mut value, NOTES);
    assert_eq!(status(&result).as_deref(), Some("rejected"));
    assert_eq!(error_code(&result).as_deref(), Some("limit"));
    assert_eq!(value.to_json(), before);
    assert!(value.to_json().contains("old-9999"));
}

#[test]
fn unsupported_graph_identity_cannot_reuse_a_stored_command() {
    let command = Value::parse(NOTES).unwrap();
    let inputs = grimoria_domain::command::Inputs::parse(INPUTS).unwrap();
    let prepared = prepare(&command, &inputs).unwrap();
    let state_json = format!(
        r#"{{"v":4,"phase":"night","players":{{"1":{{"id":"1","roleId":"poisoner","alive":true}},"2":{{"id":"2","roleId":"imp","alive":true}}}},"order":["1","2"],"effects":[{{"id":"à","kind":"poison","sourceId":"1","targetId":"2","start":{{"phase":"night","number":1}},"active":true}},{{"id":"á","kind":"poison","sourceId":"2","targetId":"1","start":{{"phase":"night","number":1}},"active":true}}],"applied":{{"notes-1":{{"type":"setNotes","at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","identity":"{}"}}}},"journal":{{"base":null,"entries":[]}}}}"#,
        prepared.identity.to_utf8().unwrap()
    );
    let mut value = State::parse(&state_json).unwrap();
    let before = value.to_json();
    let result = apply_command(&mut value, NOTES);
    assert_eq!(status(&result).as_deref(), Some("rejected"));
    assert_eq!(
        error_code(&result).as_deref(),
        Some("unsupported-state"),
        "{}",
        result.to_wire()
    );
    assert_ne!(status_field(&result, "idempotent"), Some(true));
    assert_eq!(value.to_json(), before);
}

#[test]
fn diagnostics_do_not_expose_notes_roles_or_names() {
    let value = State::parse(
        r#"{"v":4,"phase":"day","notes":"SECRET_NOTE","players":{"1":{"id":"1","roleId":"imp","name":"SECRET_NAME","alive":true}},"order":["1"],"effects":[]}"#,
    )
    .unwrap();
    let mut messages = Vec::new();
    for error in grimoria_domain::invariants::check_invariants(&value) {
        messages.push(error.to_utf8().unwrap_or_default());
    }
    if let Err(failure) = grimoria_domain::lifecycle::post_command(&value) {
        messages.push(failure.reason);
        messages.extend(
            failure
                .errors
                .into_iter()
                .map(|error| error.to_utf8().unwrap_or_default()),
        );
    }
    let joined = messages.join("\n");
    assert!(!joined.contains("SECRET_NOTE"));
    assert!(!joined.contains("SECRET_NAME"));
    assert!(!joined.contains("imp"));
}

#[test]
fn tampered_journal_envelopes_reject_before_execution() {
    let command =
        Value::parse(r#"{"id":"c1","type":"setNotes","payload":{"notes":"old"}}"#).unwrap();
    let inputs = grimoria_domain::command::Inputs::parse(INPUTS).unwrap();
    let prepared = prepare(&command, &inputs).unwrap();
    let fingerprint = Value::String(prepared.fingerprint.clone()).to_wire();
    let entry = |kind: &str, payload: &str, version: &str| {
        format!(
            r#"{{"id":"c1","type":"{kind}","payload":{payload},"at":"2026-11-28T00:00:00.000Z","rulesetVersion":"{version}","fingerprint":{fingerprint}}}"#
        )
    };
    let cases = [
        entry(
            "setNotes",
            r#"{"notes":"changed"}"#,
            "tb-bmr-snv-2026-11-24",
        ),
        entry("startGame", "{}", "tb-bmr-snv-2026-11-24"),
        entry("setNotes", "{}", "tb-bmr-snv-2026-11-16"),
        format!(
            "{},{}",
            entry("setNotes", "{}", "tb-bmr-snv-2026-11-24"),
            entry("setNotes", "{}", "tb-bmr-snv-2026-11-24")
        ),
    ];
    for entries in cases {
        let json = format!(
            r#"{{"v":4,"phase":"day","notes":"old","applied":{{}},"journal":{{"base":null,"entries":[{entries}]}}}}"#
        );
        let mut state = State::parse(&json).unwrap();
        let before = state.to_json();
        let result = apply_command(
            &mut state,
            r#"{"id":"c1","type":"setNotes","payload":{"notes":"old"}}"#,
        );
        assert_eq!(status(&result).as_deref(), Some("rejected"), "{entries}");
        assert_ne!(error_code(&result).as_deref(), Some("command-id-conflict"));
        assert_eq!(state.to_json(), before);
    }
}

#[test]
fn journal_only_identity_is_supported_and_binds_idempotency() {
    let command =
        Value::parse(r#"{"id":"c1","type":"setNotes","payload":{"notes":"old"}}"#).unwrap();
    let inputs = grimoria_domain::command::Inputs::parse(INPUTS).unwrap();
    let prepared = prepare(&command, &inputs).unwrap();
    let identity = Value::String(prepared.identity.clone()).to_wire();
    let journal = format!(
        r#"{{"base":null,"entries":[{{"id":"c1","type":"setNotes","payload":{{"notes":"old"}},"at":"2026-11-28T00:00:00.000Z","rulesetVersion":"tb-bmr-snv-2026-11-24","identity":{identity}}}]}}"#
    );
    let mut state = State::parse(&format!(
        r#"{{"v":4,"phase":"day","notes":"old","applied":{{}},"journal":{journal}}}"#
    ))
    .unwrap();
    let idempotent = apply_command(
        &mut state,
        r#"{"id":"c1","type":"setNotes","payload":{"notes":"old"}}"#,
    );
    assert_eq!(
        status_field(&idempotent, "idempotent"),
        Some(true),
        "{}",
        idempotent.to_wire()
    );
    let conflict = apply_command(
        &mut state,
        r#"{"id":"c1","type":"setNotes","payload":{"notes":"changed"}}"#,
    );
    assert_eq!(
        error_code(&conflict).as_deref(),
        Some("command-id-conflict")
    );
}
