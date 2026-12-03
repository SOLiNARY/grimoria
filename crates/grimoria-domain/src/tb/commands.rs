//! Trouble Brewing command specs over the shared kernel.

use grimoria_wire::Value;

use crate::command::{
    CommandOutcome, CommandSpec, PrepareFailure, prepared_payload_error, reject_with_code,
};
use crate::kernel::ExecutionContext;
use crate::state::{State, entries, field, text};

use super::model::{self, object};
use super::setup;

fn validate_start_game(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    for (name, value) in fields {
        match name.to_utf8().as_deref() {
            Ok("options") => {
                if !matches!(value, Value::Object(_)) {
                    return Err(prepared_payload_error("options", "startGame", "object"));
                }
            }
            Ok(_) => {
                return Err(prepared_payload_error(
                    &name.to_utf8().unwrap_or_default(),
                    "startGame",
                    "known fields",
                ));
            }
            Err(_) => return Err(prepared_payload_error("?", "startGame", "UTF-8 field")),
        }
    }
    Ok(())
}

fn apply_start_game(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let options = field(fields, "options");
    let assignment = options
        .and_then(|options| model::get(options, "assignment"))
        .filter(|value| matches!(value, Value::Object(_)));
    let secrets = !matches!(
        options.and_then(|options| model::get(options, "secrets")),
        Some(Value::Bool(false))
    );
    match setup::start_game(state, assignment, secrets, context) {
        Ok(()) => CommandOutcome::Allowed {
            result: object(vec![
                ("ok", Value::Bool(true)),
                ("queue", Value::Array(super::night::night_queue(state))),
            ]),
            follow_up: Value::Null,
        },
        Err(reason) => CommandOutcome::Rejected {
            reason,
            error_code: None,
            errors: Value::Null,
        },
    }
}

fn validate_claim_seat(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "playerId") {
        Some(Value::String(_)) => {}
        _ => return Err(prepared_payload_error("playerId", "claimSeat", "string")),
    }
    if let Some(name) = field(fields, "name")
        && !matches!(name, Value::String(_))
    {
        return Err(prepared_payload_error("name", "claimSeat", "string"));
    }
    for (name, _) in fields {
        if !matches!(name.to_utf8().as_deref(), Ok("playerId") | Ok("name")) {
            return Err(prepared_payload_error(
                &name.to_utf8().unwrap_or_default(),
                "claimSeat",
                "known fields",
            ));
        }
    }
    Ok(())
}

fn apply_claim_seat(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let id = text(field(fields, "playerId")).unwrap_or_default();
    let name = text(field(fields, "name"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    if model::player(state, &id).is_none() {
        return reject_with_code("error.1", "Игрок не найден.");
    }
    match setup::claim_seat(state, &id, &name) {
        Ok(()) => {
            if let Some(player) = model::player(state, &id) {
                let seat = model::number(player, "seat").unwrap_or(0.0) as u32;
                let detail = model::string(player, "name")
                    .and_then(|value| value.to_utf8().ok())
                    .unwrap_or_default();
                setup::add_setup_log(
                    state,
                    context,
                    "deal",
                    &format!("Место {seat} занято"),
                    &detail,
                    Some(&id),
                    true,
                );
            }
            CommandOutcome::Allowed {
                result: object(vec![("ok", Value::Bool(true))]),
                follow_up: Value::Null,
            }
        }
        Err(code) => {
            let reason = match code {
                "error.48" => "Роль ещё не раздана.",
                "error.49" => "Этот номер уже занят.",
                _ => "Игрок не найден.",
            };
            reject_with_code(code, reason)
        }
    }
}

fn validate_auto_secrets(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    for (name, value) in fields {
        match name.to_utf8().as_deref() {
            Ok("options") => {
                if !matches!(value, Value::Object(_)) {
                    return Err(prepared_payload_error("options", "autoSecrets", "object"));
                }
            }
            Ok(_) => {
                return Err(prepared_payload_error(
                    &name.to_utf8().unwrap_or_default(),
                    "autoSecrets",
                    "known fields",
                ));
            }
            Err(_) => return Err(prepared_payload_error("?", "autoSecrets", "UTF-8 field")),
        }
    }
    Ok(())
}

fn apply_auto_secrets(
    state: &mut State,
    payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    let only_missing = matches!(
        field(entries(payload).unwrap_or(&[]), "options")
            .and_then(|options| model::get(options, "onlyMissing")),
        Some(Value::Bool(true))
    );
    setup::auto_secrets(state, only_missing);
    let errors = setup::secrets_problems(state);
    if errors.is_empty() {
        CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true))]),
            follow_up: Value::Null,
        }
    } else {
        CommandOutcome::Rejected {
            reason: errors[0].message.clone(),
            error_code: None,
            errors: Value::Array(errors.iter().map(|problem| problem.to_value()).collect()),
        }
    }
}

pub static START_GAME: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::StartGame,
    name: "startGame",
    undoable: true,
    reset_history: false,
    validate: validate_start_game,
    apply: apply_start_game,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static CLAIM_SEAT: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::ClaimSeat,
    name: "claimSeat",
    undoable: true,
    reset_history: false,
    validate: validate_claim_seat,
    apply: apply_claim_seat,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static AUTO_SECRETS: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::AutoSecrets,
    name: "autoSecrets",
    undoable: true,
    reset_history: false,
    validate: validate_auto_secrets,
    apply: apply_auto_secrets,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

fn empty_payload(command: &str) -> impl Fn(&Value) -> Result<(), PrepareFailure> + '_ {
    move |payload: &Value| {
        if entries(payload).is_some_and(|fields| !fields.is_empty()) {
            return Err(prepared_payload_error("?", command, "no fields"));
        }
        Ok(())
    }
}

fn validate_start_night(payload: &Value) -> Result<(), PrepareFailure> {
    empty_payload("startNight")(payload)
}

fn validate_end_night(payload: &Value) -> Result<(), PrepareFailure> {
    empty_payload("endNight")(payload)
}

fn validate_complete_step(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "key") {
        Some(Value::String(_)) => {}
        _ => return Err(prepared_payload_error("key", "completeStep", "string")),
    }
    for (name, value) in fields {
        match name.to_utf8().as_deref() {
            Ok("key") => {}
            Ok("options") => {
                if !matches!(value, Value::Object(_)) {
                    return Err(prepared_payload_error("options", "completeStep", "object"));
                }
            }
            Ok(_) => {
                return Err(prepared_payload_error(
                    &name.to_utf8().unwrap_or_default(),
                    "completeStep",
                    "known fields",
                ));
            }
            Err(_) => return Err(prepared_payload_error("?", "completeStep", "UTF-8 field")),
        }
    }
    Ok(())
}

fn apply_start_night(
    state: &mut State,
    _payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    match super::night::start_night(state, context) {
        Ok(()) => CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true))]),
            follow_up: Value::Null,
        },
        Err(reason) => CommandOutcome::Rejected {
            reason,
            error_code: None,
            errors: Value::Null,
        },
    }
}

fn apply_end_night(
    state: &mut State,
    _payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    match super::night::end_night(state, context) {
        Ok(()) => CommandOutcome::Allowed {
            result: object(vec![
                ("ok", Value::Bool(true)),
                (
                    "day",
                    model::get(state.value(), "day")
                        .cloned()
                        .unwrap_or(Value::Null),
                ),
            ]),
            follow_up: Value::Null,
        },
        Err(super::night::StepProblem::Rejected { error_code, reason }) => {
            CommandOutcome::Rejected {
                reason,
                error_code: if error_code.is_empty() {
                    None
                } else {
                    Some(error_code)
                },
                errors: Value::Null,
            }
        }
        Err(super::night::StepProblem::Choice {
            choice,
            reason,
            error_code,
        }) => {
            let code = error_code;
            CommandOutcome::RequiresStorytellerChoice {
                choice,
                error_code: code,
                reason,
            }
        }
    }
}

fn apply_complete_step(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let key = text(field(fields, "key"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let options = field(fields, "options")
        .cloned()
        .unwrap_or_else(|| Value::Object(Vec::new()));
    match super::night::complete_step(state, context, &key, &options) {
        Ok(step) => CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true)), ("step", step)]),
            follow_up: Value::Null,
        },
        Err(super::night::StepProblem::Rejected { error_code, reason }) => {
            CommandOutcome::Rejected {
                reason,
                error_code: Some(error_code),
                errors: Value::Null,
            }
        }
        Err(super::night::StepProblem::Choice {
            choice,
            reason,
            error_code,
        }) => CommandOutcome::RequiresStorytellerChoice {
            choice,
            error_code,
            reason,
        },
    }
}

fn validate_skip_step(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "key") {
        Some(Value::String(_)) => {}
        _ => return Err(prepared_payload_error("key", "skipStep", "string")),
    }
    for (name, value) in fields {
        match name.to_utf8().as_deref() {
            Ok("key") => {}
            Ok("reason") => {
                if !matches!(value, Value::String(_)) {
                    return Err(prepared_payload_error("reason", "skipStep", "string"));
                }
            }
            Ok(_) => {
                return Err(prepared_payload_error(
                    &name.to_utf8().unwrap_or_default(),
                    "skipStep",
                    "known fields",
                ));
            }
            Err(_) => return Err(prepared_payload_error("?", "skipStep", "UTF-8 field")),
        }
    }
    Ok(())
}

fn apply_skip_step(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let key = text(field(fields, "key"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let reason = text(field(fields, "reason")).unwrap_or_default();
    match super::night::skip_step(
        state,
        context,
        &key,
        &reason,
        !crate::rulesets::rejects_mandatory_skip(context.ruleset),
    ) {
        Ok(step) => CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true)), ("step", step)]),
            follow_up: Value::Null,
        },
        Err(super::night::StepProblem::Rejected { error_code, reason }) => {
            CommandOutcome::Rejected {
                reason,
                error_code: Some(error_code),
                errors: Value::Null,
            }
        }
        Err(super::night::StepProblem::Choice { reason, .. }) => CommandOutcome::Rejected {
            reason,
            error_code: None,
            errors: Value::Null,
        },
    }
}

fn validate_choose_demon_heir(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    for name in ["stepKey", "heirId"] {
        match field(fields, name) {
            Some(Value::String(_)) => {}
            _ => return Err(prepared_payload_error(name, "chooseDemonHeir", "string")),
        }
    }
    for (name, _) in fields {
        if !matches!(name.to_utf8().as_deref(), Ok("stepKey") | Ok("heirId")) {
            return Err(prepared_payload_error(
                &name.to_utf8().unwrap_or_default(),
                "chooseDemonHeir",
                "known fields",
            ));
        }
    }
    Ok(())
}

fn apply_choose_demon_heir(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let step_key = text(field(fields, "stepKey"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let heir_id = text(field(fields, "heirId")).unwrap_or_default();
    let heir = model::player(state, &heir_id).cloned();
    let Some(heir) = heir else {
        return reject_with_code("error.33", "Наследник не найден.");
    };
    if !model::boolean(&heir, "alive").unwrap_or(false)
        || model::role_of(&heir)
            .as_deref()
            .and_then(super::roles::team_of)
            != Some(super::roles::Team::Minion)
    {
        return reject_with_code(
            "error.33",
            "Наследником может стать только живой Приспешник.",
        );
    }
    let pending = super::night::night_queue(state).into_iter().any(|step| {
        model::string_eq(&step, "key", &step_key)
            && model::get(&step, "pending")
                .is_some_and(|pending| model::string_eq(pending, "kind", "demon-inheritance"))
    });
    if !pending {
        return reject_with_code("error.32", "Здесь нет выбора наследника.");
    }
    super::death::become_demon(state, &heir_id, "imp", "imp", context);
    let seat = model::player(state, &heir_id)
        .and_then(|player| model::get(player, "seat"))
        .and_then(|value| match value {
            Value::Number(value) => Some(*value as u32),
            _ => None,
        })
        .unwrap_or_default();
    let choice = object(vec![
        (
            "id",
            model::text_value(&format!(
                "log-{}-{}",
                model::log_count(state) + 1,
                context.next_id_suffix(5)
            )),
        ),
        ("at", Value::String(context.at.clone())),
        (
            "phase",
            model::text_value(&format!("Ночь {}", model::night_number(state).max(1))),
        ),
        ("kind", model::text_value("choice")),
        (
            "title",
            model::text_value(
                "Демон погиб: ведущий выбирает живого Приспешника, который становится новым Демоном.",
            ),
        ),
        ("detail", model::text_value(&format!("Игрок {seat}"))),
        ("playerId", Value::String(heir_id.clone())),
        ("secret", Value::Bool(true)),
        ("case", model::text_value("demon-heir")),
    ]);
    model::add_log(state, choice);
    model::with_state_object(state, |root| {
        if let Some(queue) = model::get(root, "night").and_then(|night| model::get(night, "queue"))
        {
            let _ = queue;
        }
        if let Some(night) = model::field_mut(root, "night")
            && let Some(queue) = model::array_mut(night, "queue")
            && let Some(step) = queue
                .iter_mut()
                .find(|step| model::string_eq(step, "key", &step_key))
        {
            model::set(step, "pending", Value::Null);
        }
    });
    let night = model::night_number(state).max(1);
    let key = format!("n{night}-3.5-demonchange-all");
    let already = super::night::night_queue(state)
        .iter()
        .any(|step| model::string_eq(step, "key", &key));
    if !already {
        let step = object(vec![
            ("key", model::text_value(&key)),
            ("kind", model::text_value("system")),
            ("system", model::text_value("demonchange")),
            ("roleId", Value::Null),
            ("actorId", Value::Null),
            ("actorIds", Value::Array(Vec::new())),
            ("order", Value::Number(3.5)),
            ("targetMode", model::text_value("none")),
            ("infoKind", model::text_value("note")),
            ("targetIds", Value::Array(Vec::new())),
            ("given", Value::Null),
            ("result", Value::Null),
            (
                "note",
                model::text_value(
                    "Демон сменился. Разбудите нового Демона и покажите жетон Чёрта. Новый Демон не действует этой ночью повторно.",
                ),
            ),
            ("pending", Value::Null),
            ("done", Value::Bool(false)),
            ("skipped", Value::Bool(false)),
            ("completedAt", Value::Null),
            ("noteKey", model::text_value("note.demonChanged")),
        ]);
        model::with_state_object(state, |root| {
            if let Some(queue) = model::field_mut(root, "night")
                .and_then(|night| model::field_mut(night, "queue"))
                .and_then(|value| match value {
                    Value::Array(items) => Some(items),
                    _ => None,
                })
            {
                let at = queue
                    .iter()
                    .position(|existing| {
                        model::get(existing, "order")
                            .and_then(|value| match value {
                                Value::Number(value) => Some(*value),
                                _ => None,
                            })
                            .is_some_and(|value| value > 3.5)
                    })
                    .unwrap_or(queue.len());
                queue.insert(at, step);
            }
        });
    }
    super::death::check_win(state, false, context);
    let heir = model::player(state, &heir_id)
        .cloned()
        .unwrap_or(Value::Null);
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true)), ("heir", heir)]),
        follow_up: Value::Null,
    }
}

pub static START_NIGHT: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::StartNight,
    name: "startNight",
    undoable: true,
    reset_history: false,
    validate: validate_start_night,
    apply: apply_start_night,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static COMPLETE_STEP: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::CompleteStep,
    name: "completeStep",
    undoable: true,
    reset_history: false,
    validate: validate_complete_step,
    apply: apply_complete_step,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static SKIP_STEP: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::SkipStep,
    name: "skipStep",
    undoable: true,
    reset_history: false,
    validate: validate_skip_step,
    apply: apply_skip_step,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static END_NIGHT: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::EndNight,
    name: "endNight",
    undoable: true,
    reset_history: false,
    validate: validate_end_night,
    apply: apply_end_night,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static CHOOSE_DEMON_HEIR: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::ChooseDemonHeir,
    name: "chooseDemonHeir",
    undoable: true,
    reset_history: false,
    validate: validate_choose_demon_heir,
    apply: apply_choose_demon_heir,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

fn required_string_field(
    command: &'static str,
    fields: &'static [&'static str],
    extra: &'static [&'static str],
) -> impl Fn(&Value) -> Result<(), PrepareFailure> {
    move |payload: &Value| {
        let value_fields = entries(payload).expect("payload is an object");
        for name in fields {
            match field(value_fields, name) {
                Some(Value::String(_)) => {}
                _ => return Err(prepared_payload_error(name, command, "string")),
            }
        }
        for (name, value) in value_fields {
            let Ok(name_text) = name.to_utf8() else {
                return Err(prepared_payload_error("?", command, "UTF-8 field"));
            };
            let known = fields.contains(&name_text.as_str()) || extra.contains(&name_text.as_str());
            if !known {
                return Err(prepared_payload_error(&name_text, command, "known fields"));
            }
            if name_text == "options" && !matches!(value, Value::Object(_)) {
                return Err(prepared_payload_error("options", command, "object"));
            }
        }
        Ok(())
    }
}

fn validate_open_nominations(payload: &Value) -> Result<(), PrepareFailure> {
    empty_payload("openNominations")(payload)
}

fn apply_open_nominations(
    state: &mut State,
    _payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    match super::day::open_nominations(state) {
        Ok(()) => {
            super::setup::add_setup_log(
                state,
                context,
                "phase",
                "Номинации открыты",
                "Номинировать может только живой игрок, один раз за день.",
                None,
                false,
            );
            CommandOutcome::Allowed {
                result: object(vec![("ok", Value::Bool(true))]),
                follow_up: Value::Null,
            }
        }
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

fn validate_nominate(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("nominate", &["nominatorId", "nomineeId"], &["options"])(payload)
}

fn apply_nominate(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let nominator = text(field(fields, "nominatorId")).unwrap_or_default();
    let nominee = text(field(fields, "nomineeId")).unwrap_or_default();
    let options = field(fields, "options");
    let mut registrations = Vec::new();
    if options.is_some_and(|options| {
        matches!(
            model::get(options, "spyRegistersTownsfolk"),
            Some(Value::Bool(true))
        )
    }) {
        registrations.push((nominator.clone(), "good".to_string()));
    }
    match super::day::nominate(state, context, &nominator, &nominee, &registrations) {
        Ok(result) => {
            let outcome = if result.virgin_triggered {
                object(vec![
                    ("ok", Value::Bool(true)),
                    ("virgin", Value::Bool(true)),
                    ("execution", result.execution.unwrap_or(Value::Null)),
                ])
            } else {
                object(vec![
                    ("ok", Value::Bool(true)),
                    ("nomination", result.nomination.unwrap_or(Value::Null)),
                    ("curse", Value::Bool(false)),
                    ("deathId", Value::Null),
                    (
                        "winner",
                        model::get(state.value(), "winner")
                            .filter(|winner| !matches!(winner, Value::Null))
                            .cloned()
                            .unwrap_or(Value::Null),
                    ),
                ])
            };
            CommandOutcome::Allowed {
                result: outcome,
                follow_up: Value::Null,
            }
        }
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

fn validate_record_votes(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "nominationId") {
        Some(Value::String(_)) => {}
        _ => {
            return Err(prepared_payload_error(
                "nominationId",
                "recordVotes",
                "string",
            ));
        }
    }
    match field(fields, "voterIds") {
        Some(Value::Array(_)) => {}
        _ => {
            return Err(prepared_payload_error(
                "voterIds",
                "recordVotes",
                "string array",
            ));
        }
    }
    for (name, _) in fields {
        if !matches!(
            name.to_utf8().as_deref(),
            Ok("nominationId") | Ok("voterIds")
        ) {
            return Err(prepared_payload_error(
                &name.to_utf8().unwrap_or_default(),
                "recordVotes",
                "known fields",
            ));
        }
    }
    Ok(())
}

fn apply_record_votes(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let id = text(field(fields, "nominationId"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let voters: Vec<grimoria_wire::Wtf16> = match field(fields, "voterIds") {
        Some(Value::Array(values)) => values
            .iter()
            .filter_map(|value| match value {
                Value::String(value) => Some(value.clone()),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    };
    match super::day::record_votes(state, context, &id, &voters, &Vec::new()) {
        Ok(nomination) => CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true)), ("nomination", nomination)]),
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

fn validate_execute(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("execute", &["nominationId"], &["options"])(payload)
}

fn apply_execute(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let id = text(field(fields, "nominationId"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let survives = field(fields, "options")
        .and_then(|options| model::get(options, "survives"))
        .is_some_and(|value| matches!(value, Value::Bool(true)));
    match super::day::execute(state, context, &id, survives) {
        Ok(outcome) => CommandOutcome::Allowed {
            result: {
                let mut result = object(vec![("ok", Value::Bool(true))]);
                if let Some(values) = crate::state::entries(&outcome) {
                    for (name, value) in values {
                        model::set(
                            &mut result,
                            &name.to_utf8().unwrap_or_default(),
                            value.clone(),
                        );
                    }
                }
                result
            },
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

fn validate_execute_by_decision(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("executeByDecision", &["playerId"], &["options"])(payload)
}

fn apply_execute_by_decision(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let player = text(field(fields, "playerId")).unwrap_or_default();
    let survives = field(fields, "options")
        .and_then(|options| model::get(options, "survives"))
        .is_some_and(|value| matches!(value, Value::Bool(true)));
    match super::day::execute_by_decision(state, context, &player, survives) {
        Ok(outcome) => CommandOutcome::Allowed {
            result: {
                let mut result = object(vec![("ok", Value::Bool(true))]);
                if let Some(values) = crate::state::entries(&outcome) {
                    for (name, value) in values {
                        model::set(
                            &mut result,
                            &name.to_utf8().unwrap_or_default(),
                            value.clone(),
                        );
                    }
                }
                result
            },
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

fn validate_end_day(payload: &Value) -> Result<(), PrepareFailure> {
    empty_payload("endDay")(payload)
}

fn apply_end_day(
    state: &mut State,
    _payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    match super::day::end_day(state, context) {
        Ok(_) => CommandOutcome::Allowed {
            result: if let Some(winner) = model::get(state.value(), "winner")
                .filter(|winner| !matches!(winner, Value::Null))
                .cloned()
            {
                object(vec![("ok", Value::Bool(true)), ("winner", winner)])
            } else {
                object(vec![
                    ("ok", Value::Bool(true)),
                    (
                        "night",
                        model::get(state.value(), "night")
                            .cloned()
                            .unwrap_or(Value::Null),
                    ),
                ])
            },
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

fn validate_use_slayer(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("useSlayer", &["slayerId", "targetId"], &["options"])(payload)
}

fn apply_use_slayer(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let slayer = text(field(fields, "slayerId")).unwrap_or_default();
    let target = text(field(fields, "targetId")).unwrap_or_default();
    let mut registrations = Vec::new();
    if field(fields, "options").is_some_and(|options| {
        matches!(
            model::get(options, "recluseRegistersDemon"),
            Some(Value::Bool(true))
        )
    }) {
        registrations.push((target.clone(), "demon".to_string()));
    }
    match super::day::use_slayer(state, context, &slayer, &target, &registrations) {
        Ok(result) => CommandOutcome::Allowed {
            result,
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

pub static OPEN_NOMINATIONS: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::OpenNominations,
    name: "openNominations",
    undoable: true,
    reset_history: false,
    validate: validate_open_nominations,
    apply: apply_open_nominations,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static NOMINATE: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::Nominate,
    name: "nominate",
    undoable: true,
    reset_history: false,
    validate: validate_nominate,
    apply: apply_nominate,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static RECORD_VOTES: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::RecordVotes,
    name: "recordVotes",
    undoable: true,
    reset_history: false,
    validate: validate_record_votes,
    apply: apply_record_votes,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static EXECUTE: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::Execute,
    name: "execute",
    undoable: true,
    reset_history: false,
    validate: validate_execute,
    apply: apply_execute,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static EXECUTE_BY_DECISION: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::ExecuteByDecision,
    name: "executeByDecision",
    undoable: true,
    reset_history: false,
    validate: validate_execute_by_decision,
    apply: apply_execute_by_decision,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static END_DAY: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::EndDay,
    name: "endDay",
    undoable: true,
    reset_history: false,
    validate: validate_end_day,
    apply: apply_end_day,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static USE_SLAYER: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::UseSlayer,
    name: "useSlayer",
    undoable: true,
    reset_history: false,
    validate: validate_use_slayer,
    apply: apply_use_slayer,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

fn apply_deal_game(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let assignment = field(entries(payload).unwrap_or(&[]), "options")
        .and_then(|options| model::get(options, "assignment"))
        .filter(|value| matches!(value, Value::Object(_)));
    match super::setup::deal_game(state, assignment, context) {
        Ok(()) => CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true))]),
            follow_up: Value::Null,
        },
        Err(reason) => CommandOutcome::Rejected {
            reason,
            error_code: None,
            errors: Value::Null,
        },
    }
}

fn validate_deal_game(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("dealGame", &[], &["options"])(payload)
}

fn validate_set_order(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "order") {
        Some(Value::Array(_)) => {}
        _ => return Err(prepared_payload_error("order", "setOrder", "string array")),
    }
    for (name, _) in fields {
        if name.to_utf8().as_deref() != Ok("order") {
            return Err(prepared_payload_error(
                &name.to_utf8().unwrap_or_default(),
                "setOrder",
                "order",
            ));
        }
    }
    Ok(())
}

fn apply_set_order(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    if model::get(state.value(), "winner").is_some_and(|winner| !matches!(winner, Value::Null)) {
        return reject_with_code("error.6", "Игра уже окончена.");
    }
    if crate::rulesets::restricts_seat_order(context.ruleset) {
        let phase = model::phase(state);
        if !matches!(phase.as_str(), "setup" | "deal" | "seat") {
            return reject_with_code("error.47", "Игра уже началась.");
        }
    }
    let requested: Vec<grimoria_wire::Wtf16> = match field(entries(payload).unwrap_or(&[]), "order")
    {
        Some(Value::Array(values)) => values
            .iter()
            .filter_map(|value| match value {
                Value::String(value) => Some(value.clone()),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    };
    let current = model::order(state);
    let mut sorted_requested = requested.clone();
    let mut sorted_current = current.clone();
    sorted_requested.sort();
    sorted_current.sort();
    if sorted_requested != sorted_current {
        return reject_with_code("error.20", "Порядок мест должен быть перестановкой.");
    }
    model::with_state_object(state, |root| {
        model::set(
            root,
            "order",
            Value::Array(requested.iter().cloned().map(Value::String).collect()),
        );
    });
    for (index, id) in requested.iter().enumerate() {
        model::with_player(state, id, |player| {
            model::set(player, "seat", Value::Number((index + 1) as f64));
        });
    }
    if model::phase(state) == "deal" {
        model::set_text(state, "phase", "seat");
    }
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true))]),
        follow_up: Value::Null,
    }
}

fn validate_set_herring(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "playerId") {
        Some(Value::String(_)) | Some(Value::Null) | None => {}
        _ => {
            return Err(prepared_payload_error(
                "playerId",
                "setHerring",
                "nullable string",
            ));
        }
    }
    for (name, _) in fields {
        if name.to_utf8().as_deref() != Ok("playerId") {
            return Err(prepared_payload_error(
                &name.to_utf8().unwrap_or_default(),
                "setHerring",
                "playerId",
            ));
        }
    }
    Ok(())
}

fn apply_set_herring(
    state: &mut State,
    payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    let target = match field(entries(payload).unwrap_or(&[]), "playerId") {
        Some(Value::String(value)) => Some(value.clone()),
        _ => None,
    };
    if let Some(target) = &target
        && (model::player(state, target).is_none()
            || !matches!(
                model::team_of_player(state, target),
                Some(super::roles::Team::Townsfolk | super::roles::Team::Outsider)
            ))
    {
        return reject_with_code("error.21", "Красной селёдкой может быть добрый игрок.");
    }
    model::with_state_object(state, |root| {
        if let Some(setup) = model::field_mut(root, "setup") {
            model::set(
                setup,
                "herringId",
                target.clone().map_or(Value::Null, Value::String),
            );
        }
        model::set(root, "herringId", target.map_or(Value::Null, Value::String));
    });
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true))]),
        follow_up: Value::Null,
    }
}

fn validate_set_setup_info(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "roleId") {
        Some(Value::String(_)) => {}
        _ => return Err(prepared_payload_error("roleId", "setSetupInfo", "string")),
    }
    match field(fields, "info") {
        Some(Value::Object(_)) => {}
        _ => return Err(prepared_payload_error("info", "setSetupInfo", "object")),
    }
    for (name, _) in fields {
        if !matches!(name.to_utf8().as_deref(), Ok("roleId") | Ok("info")) {
            return Err(prepared_payload_error(
                &name.to_utf8().unwrap_or_default(),
                "setSetupInfo",
                "known fields",
            ));
        }
    }
    Ok(())
}

fn apply_set_setup_info(
    state: &mut State,
    payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let role = text(field(fields, "roleId"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    if !["washerwoman", "librarian", "investigator"].contains(&role.as_str()) {
        return reject_with_code("error.22", "У этой роли нет настраиваемой информации.");
    }
    let info = field(fields, "info").cloned().unwrap_or(Value::Null);
    if !matches!(info, Value::Object(_)) {
        return reject_with_code("error.22", "Некорректная информация.");
    }
    if model::boolean(&info, "zero") == Some(true) {
        model::with_state_object(state, |root| {
            if let Some(setup) = model::field_mut(root, "setup") {
                if !matches!(model::get(setup, "info"), Some(Value::Object(_))) {
                    model::set(setup, "info", Value::Object(Vec::new()));
                }
                if let Some(info_map) = model::field_mut(setup, "info") {
                    model::set(
                        info_map,
                        &role,
                        model::object(vec![
                            ("zero", Value::Bool(true)),
                            ("pair", Value::Array(Vec::new())),
                        ]),
                    );
                }
            }
        });
        return CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true))]),
            follow_up: Value::Null,
        };
    }
    // A partial edit keeps the stored role and pair, matching the TypeScript
    // merge: the screen sends a role alone, then a pair alone.
    let current = model::get(state.value(), "setup")
        .and_then(|setup| model::get(setup, "info"))
        .and_then(|info| model::get(info, &role))
        .cloned()
        .unwrap_or(Value::Null);
    let pair = match model::get(&info, "pair") {
        Some(Value::Array(items))
            if items.len() == 2 && items.iter().all(|item| matches!(item, Value::String(_))) =>
        {
            Value::Array(items.clone())
        }
        _ => model::get(&current, "pair").cloned().unwrap_or(Value::Null),
    };
    let chosen = match model::get(&info, "roleId") {
        Some(Value::String(value)) => value.to_utf8().ok(),
        _ => model::string(&current, "roleId").and_then(|value| value.to_utf8().ok()),
    };
    let mut next = model::object(vec![
        (
            "roleId",
            chosen.map_or(Value::String(grimoria_wire::Wtf16::from_utf8("")), |role| {
                Value::String(grimoria_wire::Wtf16::from_utf8(&role))
            }),
        ),
        ("pair", pair),
    ]);
    for name in ["matchIndex", "forDrunk"] {
        let value = model::get(&info, name)
            .or_else(|| model::get(&current, name))
            .cloned();
        if let Some(value) = value {
            model::set(&mut next, name, value);
        }
    }
    model::with_state_object(state, |root| {
        if let Some(setup) = model::field_mut(root, "setup") {
            if !matches!(model::get(setup, "info"), Some(Value::Object(_))) {
                model::set(setup, "info", Value::Object(Vec::new()));
            }
            if let Some(info_map) = model::field_mut(setup, "info") {
                model::set(info_map, &role, next.clone());
            }
        }
    });
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true))]),
        follow_up: Value::Null,
    }
}

fn validate_set_setup_info_zero(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "roleId") {
        Some(Value::String(_)) => {}
        _ => {
            return Err(prepared_payload_error(
                "roleId",
                "setSetupInfoZero",
                "string",
            ));
        }
    }
    for (name, _) in fields {
        if name.to_utf8().as_deref() != Ok("roleId") {
            return Err(prepared_payload_error(
                &name.to_utf8().unwrap_or_default(),
                "setSetupInfoZero",
                "roleId",
            ));
        }
    }
    Ok(())
}

fn apply_set_setup_info_zero(
    state: &mut State,
    payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    let role = text(field(entries(payload).unwrap_or(&[]), "roleId"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    model::with_state_object(state, |root| {
        if let Some(setup) = model::field_mut(root, "setup") {
            if !matches!(model::get(setup, "info"), Some(Value::Object(_))) {
                model::set(setup, "info", Value::Object(Vec::new()));
            }
            if let Some(info_map) = model::field_mut(setup, "info") {
                model::set(
                    info_map,
                    &role,
                    object(vec![
                        ("zero", Value::Bool(true)),
                        ("pair", Value::Array(Vec::new())),
                    ]),
                );
            }
        }
    });
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true))]),
        follow_up: Value::Null,
    }
}

fn validate_normalize_secrets(payload: &Value) -> Result<(), PrepareFailure> {
    empty_payload("normalizeSecrets")(payload)
}

fn apply_normalize_secrets(
    state: &mut State,
    _payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    super::setup::auto_secrets(state, true);
    let problems = super::setup::secrets_problems(state);
    if problems.is_empty() {
        CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true))]),
            follow_up: Value::Null,
        }
    } else {
        CommandOutcome::Rejected {
            reason: problems[0].message.clone(),
            error_code: None,
            errors: Value::Array(problems.iter().map(|problem| problem.to_value()).collect()),
        }
    }
}

fn validate_set_vote_count(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "playerId") {
        Some(Value::String(_)) => {}
        _ => return Err(prepared_payload_error("playerId", "setVoteCount", "string")),
    }
    match field(fields, "count") {
        Some(Value::Number(_)) => {}
        _ => return Err(prepared_payload_error("count", "setVoteCount", "number")),
    }
    Ok(())
}

fn apply_set_vote_count(
    state: &mut State,
    payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let player = text(field(fields, "playerId")).unwrap_or_default();
    let count = model::number(
        &object(vec![(
            "count",
            field(fields, "count")
                .cloned()
                .unwrap_or(Value::Number(0.0)),
        )]),
        "count",
    )
    .unwrap_or(0.0);
    if model::player(state, &player).is_none() {
        return reject_with_code("error.1", "Игрок не найден.");
    }
    model::with_state_object(state, |root| {
        if let Some(day) = model::field_mut(root, "day") {
            if !matches!(model::get(day, "voteCounts"), Some(Value::Object(_))) {
                model::set(day, "voteCounts", Value::Object(Vec::new()));
            }
            if let Some(counts) = model::field_mut(day, "voteCounts") {
                model::set(
                    counts,
                    &player.to_utf8().unwrap_or_default(),
                    Value::Number(count),
                );
            }
        }
    });
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true))]),
        follow_up: Value::Null,
    }
}

fn validate_set_dead_vote(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "playerId") {
        Some(Value::String(_)) => {}
        _ => {
            return Err(prepared_payload_error(
                "playerId",
                "setDeadVoteUsed",
                "string",
            ));
        }
    }
    match field(fields, "used") {
        Some(Value::Bool(_)) => {}
        _ => return Err(prepared_payload_error("used", "setDeadVoteUsed", "boolean")),
    }
    Ok(())
}

fn apply_set_dead_vote(
    state: &mut State,
    payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let player = text(field(fields, "playerId")).unwrap_or_default();
    let used = matches!(field(fields, "used"), Some(Value::Bool(true)));
    if model::player(state, &player).is_none() {
        return reject_with_code("error.1", "Игрок не найден.");
    }
    // TypeScript records an empty vote ledger before spending the token, so a
    // replay produces the same day object.
    model::with_state_object(state, |root| {
        if let Some(day) = model::field_mut(root, "day")
            && !matches!(model::get(day, "voteCounts"), Some(Value::Object(_)))
        {
            model::set(day, "voteCounts", Value::Object(Vec::new()));
        }
    });
    model::with_player(state, &player, |player| {
        model::set(player, "voteToken", Value::Bool(!used));
    });
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true))]),
        follow_up: Value::Null,
    }
}

fn validate_cancel_nomination(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("cancelNomination", &["nominationId"], &[])(payload)
}

fn apply_cancel_nomination(
    state: &mut State,
    payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    let id = text(field(entries(payload).unwrap_or(&[]), "nominationId")).unwrap_or_default();
    let mut list = super::day::nominations(state);
    let before = list.len();
    list.retain(|nomination| model::string(nomination, "id").as_ref() != Some(&id));
    if list.len() == before {
        return reject_with_code("error.14", "Номинация не найдена.");
    }
    model::with_state_object(state, |root| {
        if let Some(day) = model::field_mut(root, "day") {
            model::set(day, "nominations", Value::Array(list));
            model::set(day, "activeNominationId", Value::Null);
        }
    });
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true))]),
        follow_up: Value::Null,
    }
}

fn validate_reset_votes(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("resetVotes", &["nominationId", "reason"], &[])(payload)
}

fn apply_reset_votes(
    state: &mut State,
    payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    let id = text(field(entries(payload).unwrap_or(&[]), "nominationId")).unwrap_or_default();
    let mut list = super::day::nominations(state);
    let Some(nomination) = list
        .iter_mut()
        .find(|nomination| model::string(nomination, "id").as_ref() == Some(&id))
    else {
        return reject_with_code("error.14", "Номинация не найдена.");
    };
    model::set(nomination, "votes", Value::Array(Vec::new()));
    model::set(nomination, "count", Value::Number(0.0));
    model::set(nomination, "recorded", Value::Bool(false));
    model::set(nomination, "result", model::text_value("pending"));
    model::with_state_object(state, |root| {
        if let Some(day) = model::field_mut(root, "day") {
            model::set(day, "nominations", Value::Array(list));
            model::set(day, "activeNominationId", Value::Null);
        }
    });
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true))]),
        follow_up: Value::Null,
    }
}

pub static DEAL_GAME: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::DealGame,
    name: "dealGame",
    undoable: true,
    reset_history: false,
    validate: validate_deal_game,
    apply: apply_deal_game,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static SET_ORDER: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::SetOrder,
    name: "setOrder",
    undoable: true,
    reset_history: false,
    validate: validate_set_order,
    apply: apply_set_order,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static SET_HERRING: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::SetHerring,
    name: "setHerring",
    undoable: true,
    reset_history: false,
    validate: validate_set_herring,
    apply: apply_set_herring,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static SET_SETUP_INFO: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::SetSetupInfo,
    name: "setSetupInfo",
    undoable: true,
    reset_history: false,
    validate: validate_set_setup_info,
    apply: apply_set_setup_info,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static SET_SETUP_INFO_ZERO: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::SetSetupInfoZero,
    name: "setSetupInfoZero",
    undoable: true,
    reset_history: false,
    validate: validate_set_setup_info_zero,
    apply: apply_set_setup_info_zero,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static NORMALIZE_SECRETS: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::NormalizeSecrets,
    name: "normalizeSecrets",
    undoable: true,
    reset_history: false,
    validate: validate_normalize_secrets,
    apply: apply_normalize_secrets,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static SET_VOTE_COUNT: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::SetVoteCount,
    name: "setVoteCount",
    undoable: true,
    reset_history: false,
    validate: validate_set_vote_count,
    apply: apply_set_vote_count,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static SET_DEAD_VOTE_USED: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::SetDeadVoteUsed,
    name: "setDeadVoteUsed",
    undoable: true,
    reset_history: false,
    validate: validate_set_dead_vote,
    apply: apply_set_dead_vote,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static CANCEL_NOMINATION: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::CancelNomination,
    name: "cancelNomination",
    undoable: true,
    reset_history: false,
    validate: validate_cancel_nomination,
    apply: apply_cancel_nomination,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static RESET_VOTES: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::ResetVotes,
    name: "resetVotes",
    undoable: true,
    reset_history: false,
    validate: validate_reset_votes,
    apply: apply_reset_votes,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

fn validate_complete_night_step(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "key") {
        Some(Value::String(_)) => {}
        _ => return Err(prepared_payload_error("key", "completeNightStep", "string")),
    }
    for (name, value) in fields {
        match name.to_utf8().as_deref() {
            Ok("key") => {}
            Ok("targetIds") => {
                if !matches!(value, Value::Array(_)) {
                    return Err(prepared_payload_error(
                        "targetIds",
                        "completeNightStep",
                        "string array",
                    ));
                }
            }
            Ok("redirectId") | Ok("roleId") | Ok("drunkId") | Ok("resurrectId")
            | Ok("poisonId") => {
                if !matches!(value, Value::String(_) | Value::Null) {
                    return Err(prepared_payload_error(
                        &name.to_utf8().unwrap_or_default(),
                        "completeNightStep",
                        "nullable string",
                    ));
                }
            }
            Ok("registrations") | Ok("given") | Ok("options") => {
                if !matches!(value, Value::Object(_) | Value::Null) {
                    return Err(prepared_payload_error(
                        &name.to_utf8().unwrap_or_default(),
                        "completeNightStep",
                        "object",
                    ));
                }
            }
            Ok("deathIds") => {
                if !matches!(value, Value::Array(_)) {
                    return Err(prepared_payload_error(
                        "deathIds",
                        "completeNightStep",
                        "string array",
                    ));
                }
            }
            Ok(_) => {
                return Err(prepared_payload_error(
                    &name.to_utf8().unwrap_or_default(),
                    "completeNightStep",
                    "known fields",
                ));
            }
            Err(_) => {
                return Err(prepared_payload_error(
                    "?",
                    "completeNightStep",
                    "UTF-8 field",
                ));
            }
        }
    }
    Ok(())
}

fn apply_complete_night_step(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let key = text(field(fields, "key"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    // Forward every accepted answer. The Vigormortis poison choice and the
    // Pit-Hag deaths are read by the step; dropping them makes the required
    // choice unanswerable.
    let mut options = Vec::new();
    for (name, value) in fields {
        let Ok(name) = name.to_utf8() else {
            continue;
        };
        if name == "key" {
            continue;
        }
        options.push((name, value.clone()));
    }
    let options = Value::Object(
        options
            .into_iter()
            .map(|(name, value)| (model::key(&name), value))
            .collect(),
    );
    match super::night::complete_step(state, context, &key, &options) {
        Ok(step) => {
            // TS completeNightStep records the BMR/S&V outcome from the same
            // payload after the step itself resolves.
            let death_ids = model::array(&options, "deathIds").to_vec();
            let resurrect = model::get(&options, "resurrectId")
                .cloned()
                .filter(|value| !matches!(value, Value::Null));
            if (!death_ids.is_empty() || resurrect.is_some())
                && (model::boolean(&step, "sv").unwrap_or(false)
                    || model::boolean(&step, "bmr").unwrap_or(false))
            {
                let outcome_options = model::object(vec![
                    ("deathIds", Value::Array(death_ids)),
                    (
                        "poisonId",
                        model::get(&options, "poisonId")
                            .cloned()
                            .unwrap_or(Value::Null),
                    ),
                    ("resurrectId", resurrect.clone().unwrap_or(Value::Null)),
                ]);
                let applied = if model::boolean(&step, "sv").unwrap_or(false) {
                    super::outcomes::record_sv_outcome(state, context, &key, &outcome_options)
                } else {
                    super::outcomes::record_bmr_outcome(state, context, &key, &outcome_options)
                };
                if let Err(problem) = applied {
                    return CommandOutcome::Rejected {
                        reason: problem.reason,
                        error_code: Some(problem.error_code),
                        errors: Value::Null,
                    };
                }
            }
            let attack = model::get(&step, "result").cloned();
            let mut fields = vec![("ok", Value::Bool(true)), ("step", step)];
            if let Some(result) = attack
                && !matches!(result, Value::Null)
            {
                fields.push(("result", result));
            }
            CommandOutcome::Allowed {
                result: object(fields),
                follow_up: Value::Null,
            }
        }
        Err(super::night::StepProblem::Rejected { error_code, reason }) => {
            CommandOutcome::Rejected {
                reason,
                error_code: Some(error_code),
                errors: Value::Null,
            }
        }
        Err(super::night::StepProblem::Choice {
            choice,
            reason,
            error_code,
        }) => CommandOutcome::RequiresStorytellerChoice {
            choice,
            error_code,
            reason,
        },
    }
}

fn validate_record_virgin(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field(
        "recordVirginNomination",
        &["nominatorId", "virginId"],
        &["options"],
    )(payload)
}

fn apply_record_virgin(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let nominator = text(field(fields, "nominatorId")).unwrap_or_default();
    let virgin = text(field(fields, "virginId")).unwrap_or_default();
    let mut registrations = Vec::new();
    if field(fields, "options").is_some_and(|options| {
        matches!(
            model::get(options, "spyRegistersTownsfolk"),
            Some(Value::Bool(true))
        )
    }) {
        registrations.push((nominator.clone(), "good".to_string()));
    }
    match super::day::trigger_virgin(state, context, &nominator, &virgin, &registrations) {
        Ok(death) => CommandOutcome::Allowed {
            result: object(vec![
                ("ok", Value::Bool(true)),
                ("virgin", Value::Bool(true)),
                ("death", death),
            ]),
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

fn validate_new_game(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    for (name, value) in fields {
        match name.to_utf8().as_deref() {
            Ok("count") => {
                if !matches!(value, Value::Number(_)) {
                    return Err(prepared_payload_error("count", "newGame", "number"));
                }
            }
            Ok(_) => {
                return Err(prepared_payload_error(
                    &name.to_utf8().unwrap_or_default(),
                    "newGame",
                    "count",
                ));
            }
            Err(_) => return Err(prepared_payload_error("?", "newGame", "UTF-8 field")),
        }
    }
    Ok(())
}

fn apply_new_game(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let count = model::get(payload, "count")
        .and_then(|value| match value {
            Value::Number(value) => Some(*value as u32),
            _ => None,
        })
        .unwrap_or(8);
    *state = super::setup::create_game(count, &context.at);
    if crate::rulesets::freezes_script_definition(context.ruleset)
        && let Some(script) = state
            .get("script")
            .and_then(|value| crate::script::parse_script(value).ok())
    {
        crate::script::set_frozen_definition(state, &script, context.ruleset.as_str());
    }
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true))]),
        follow_up: Value::Null,
    }
}

fn validate_import_game(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "text") {
        Some(Value::String(_)) => {}
        _ => return Err(prepared_payload_error("text", "importGame", "string")),
    }
    for (name, _) in fields {
        if name.to_utf8().as_deref() != Ok("text") {
            return Err(prepared_payload_error(
                &name.to_utf8().unwrap_or_default(),
                "importGame",
                "text",
            ));
        }
    }
    Ok(())
}

fn apply_import_game(
    state: &mut State,
    payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    let Some(text) =
        text(field(entries(payload).unwrap_or(&[]), "text")).and_then(|value| value.to_utf8().ok())
    else {
        return reject_with_code("error.import", "Файл сохранения не прочитан.");
    };
    let Ok(value) = Value::parse(&text) else {
        return reject_with_code("error.import", "Файл сохранения повреждён.");
    };
    if !model::string_eq(&value, "format", "pocket-grimoire")
        || model::integer(&value, "version") != Some(4)
    {
        return reject_with_code("error.import", "Формат сохранения не поддерживается.");
    }
    let Some(game) = model::get(&value, "game").filter(|game| matches!(game, Value::Object(_)))
    else {
        return reject_with_code("error.import", "В сохранении нет игры.");
    };
    let imported =
        crate::state::State::from_value(game.clone()).expect("a validated game is an object");
    if let Err(error) = crate::script::validate_frozen(&imported) {
        return reject_with_code(error.code, &error.message);
    }
    *state = imported;
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true))]),
        follow_up: Value::Null,
    }
}

fn validate_bag_update(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "patch") {
        Some(Value::Object(_)) => {}
        _ => return Err(prepared_payload_error("patch", "bagUpdate", "object")),
    }
    for (name, _) in fields {
        if name.to_utf8().as_deref() != Ok("patch") {
            return Err(prepared_payload_error(
                &name.to_utf8().unwrap_or_default(),
                "bagUpdate",
                "patch",
            ));
        }
    }
    Ok(())
}

fn apply_bag_update(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let patch = field(entries(payload).unwrap_or(&[]), "patch")
        .cloned()
        .unwrap_or(Value::Null);
    if let Some(shift) = model::get(&patch, "godfatherOutsider").and_then(|value| match value {
        Value::Number(number) => Some(*number),
        _ => None,
    }) {
        let shift = if shift < 0.0 { -1.0 } else { 1.0 };
        model::with_state_object(state, |root| {
            if let Some(setup) = model::field_mut(root, "setup") {
                model::set(setup, "godfatherOutsider", Value::Number(shift));
            }
        });
    }
    let parsed_script = match model::get(&patch, "script") {
        Some(script_value) => match crate::script::parse_script(script_value) {
            Ok(script) => Some(script),
            Err(error) => {
                return CommandOutcome::Rejected {
                    reason: error.message,
                    error_code: Some(error.code),
                    errors: Value::Null,
                };
            }
        },
        None => None,
    };
    let script_roles = match &parsed_script {
        Some(script) => script.roles.clone(),
        None => model::script_roles(state),
    };
    for (name, code) in [
        ("roles", "error.outside-script"),
        ("bluffs", "error.bluffs-outside-script"),
    ] {
        if let Some(Value::Array(items)) = model::get(&patch, name) {
            for item in items {
                let Value::String(role) = item else {
                    continue;
                };
                let Ok(role) = role.to_utf8() else {
                    continue;
                };
                if !script_roles.iter().any(|known| known == &role) {
                    return CommandOutcome::Rejected {
                        reason: format!("Role not in script: {role}"),
                        error_code: Some(code),
                        errors: Value::Null,
                    };
                }
            }
        }
    }
    let count = model::get(&patch, "count")
        .and_then(|value| match value {
            Value::Number(value) => Some(*value as u32),
            _ => None,
        })
        .unwrap_or_else(|| model::setup_count(state));
    let reset = matches!(model::get(&patch, "resetRoster"), Some(Value::Bool(true)))
        || model::get(&patch, "count").is_some();
    if reset {
        super::setup::set_roster(state, count);
    }
    if let Some(script) = parsed_script {
        model::with_state_object(state, |root| {
            model::set(root, "script", script.to_value());
            model::set(root, "scriptId", model::text_value(&script.id));
        });
        if crate::rulesets::freezes_script_definition(context.ruleset) {
            crate::script::set_frozen_definition(state, &script, context.ruleset.as_str());
        }
    }
    if let Some(roles) =
        model::get(&patch, "roles").filter(|value| matches!(value, Value::Array(_)))
    {
        model::with_state_object(state, |root| {
            if let Some(setup) = model::field_mut(root, "setup") {
                model::set(setup, "roles", roles.clone());
            }
        });
    }
    if let Some(bluffs) =
        model::get(&patch, "bluffs").filter(|value| matches!(value, Value::Array(_)))
    {
        model::with_state_object(state, |root| {
            if let Some(setup) = model::field_mut(root, "setup") {
                model::set(setup, "bluffs", bluffs.clone());
            }
        });
    }
    for name in ["drunkShownId", "evilTwinGoodId"] {
        if let Some(value) = model::get(&patch, name) {
            model::with_state_object(state, |root| {
                if let Some(setup) = model::field_mut(root, "setup") {
                    model::set(setup, name, value.clone());
                }
            });
        }
    }
    // The Lunatic mask: an explicit shown role wins, and a shown id the host
    // clears falls back to following the Demon (TypeScript bagUpdate).
    if let Some(value) = model::get(&patch, "lunaticShownId") {
        let explicit_undefined = model::get(&patch, "lunaticShownExplicit").is_none();
        model::with_state_object(state, |root| {
            if let Some(setup) = model::field_mut(root, "setup") {
                model::set(setup, "lunaticShownId", value.clone());
                if explicit_undefined && model::get(setup, "lunaticShownExplicit").is_some() {
                    model::set(
                        setup,
                        "lunaticShownExplicit",
                        Value::Bool(!matches!(value, Value::Null)),
                    );
                }
            }
        });
    }
    if let Some(value) = model::get(&patch, "lunaticShownExplicit") {
        model::with_state_object(state, |root| {
            if let Some(setup) = model::field_mut(root, "setup") {
                model::set(setup, "lunaticShownExplicit", value.clone());
            }
        });
    }
    if let Some(Value::Array(items)) = model::get(&patch, "lunaticBluffs") {
        let bluffs: Vec<Value> = items.clone();
        model::with_state_object(state, |root| {
            if let Some(setup) = model::field_mut(root, "setup")
                && model::get(setup, "lunaticBluffs").is_some()
            {
                model::set(setup, "lunaticBluffs", Value::Array(bluffs.clone()));
            }
        });
    }
    super::setup::normalize_bag(state);
    // The shuffle draws from the same seeded stream as the TypeScript oracle:
    // candidates, then a Fisher-Yates draw per index. It runs after the bag is
    // normalized so both engines filter the same pool (TypeScript bagUpdate).
    if let Some(Value::String(recipient)) = model::get(&patch, "shuffleBluffs") {
        let recipient = recipient.to_utf8().unwrap_or_default();
        if recipient != "demon" && recipient != "lunatic" {
            return CommandOutcome::Rejected {
                reason: "Unknown bluff recipient.".to_string(),
                error_code: Some("error.bluffs-recipient"),
                errors: Value::Null,
            };
        }
        let roles = model::setup_roles(state);
        let count = model::setup_count(state);
        if recipient == "demon" && crate::catalog::required_bluffs(count) == 0 {
            return CommandOutcome::Rejected {
                reason: "The Demon receives bluffs only with seven or more players.".to_string(),
                error_code: Some("error.bluffs-small-game"),
                errors: Value::Null,
            };
        }
        if recipient == "lunatic" && !roles.iter().any(|id| id == "lunatic") {
            return CommandOutcome::Rejected {
                reason: "The bag has no Lunatic.".to_string(),
                error_code: Some("error.lunatic-missing"),
                errors: Value::Null,
            };
        }
        let script_roles = model::script_roles(state);
        let drunk_shown = model::get(state.value(), "setup")
            .and_then(|setup| model::string(setup, "drunkShownId"))
            .and_then(|value| value.to_utf8().ok());
        let candidates = crate::catalog::bluff_candidates(
            &script_roles,
            &roles,
            drunk_shown.as_deref(),
            &recipient,
        );
        let Some(selected) = crate::catalog::draw_pool(&candidates, 3, || context.next_random())
        else {
            return CommandOutcome::Rejected {
                reason: "The script has too few good roles for three bluffs.".to_string(),
                error_code: Some("error.bluffs-pool"),
                errors: Value::Null,
            };
        };
        let field_name = if recipient == "lunatic" {
            "lunaticBluffs"
        } else {
            "bluffs"
        };
        let value = Value::Array(
            selected
                .into_iter()
                .map(|id| model::text_value(id.as_str()))
                .collect(),
        );
        model::with_state_object(state, |root| {
            if let Some(setup) = model::field_mut(root, "setup") {
                model::set(setup, field_name, value);
            } else if field_name == "bluffs" {
                model::set(root, "bluffs", value);
            }
        });
    }
    if matches!(model::get(&patch, "phase"), Some(Value::String(_))) && reset {
        model::set_text(state, "phase", "setup");
    }
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true))]),
        follow_up: Value::Null,
    }
}

pub static COMPLETE_NIGHT_STEP: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::CompleteNightStep,
    name: "completeNightStep",
    undoable: true,
    reset_history: false,
    validate: validate_complete_night_step,
    apply: apply_complete_night_step,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static RECORD_VIRGIN_NOMINATION: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::RecordVirginNomination,
    name: "recordVirginNomination",
    undoable: true,
    reset_history: false,
    validate: validate_record_virgin,
    apply: apply_record_virgin,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static NEW_GAME: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::NewGame,
    name: "newGame",
    undoable: false,
    reset_history: true,
    validate: validate_new_game,
    apply: apply_new_game,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static IMPORT_GAME: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::ImportGame,
    name: "importGame",
    undoable: false,
    reset_history: true,
    validate: validate_import_game,
    apply: apply_import_game,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static BAG_UPDATE: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::BagUpdate,
    name: "bagUpdate",
    undoable: true,
    reset_history: false,
    validate: validate_bag_update,
    apply: apply_bag_update,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

fn validate_gossip_statement(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).unwrap_or(&[]);
    match field(fields, "truth") {
        Some(Value::Bool(_)) => Ok(()),
        _ => Err(prepared_payload_error(
            "truth",
            "gossipStatement",
            "boolean",
        )),
    }
}

fn apply_gossip_statement(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let truth = matches!(field(fields, "truth"), Some(Value::Bool(true)));
    match super::day::gossip_statement(state, context, truth) {
        Ok(result) => CommandOutcome::Allowed {
            result,
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

pub static GOSSIP_STATEMENT: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::GossipStatement,
    name: "gossipStatement",
    undoable: true,
    reset_history: false,
    validate: validate_gossip_statement,
    apply: apply_gossip_statement,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

fn validate_artist_question(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("artistQuestion", &["playerId", "question", "answer"], &[])(payload)
}

fn apply_artist_question(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let player = text(field(fields, "playerId")).unwrap_or_default();
    let question = text(field(fields, "question"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let answer = text(field(fields, "answer"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    match super::artist::day_answer_for(state, context, &player, &question, &answer) {
        Ok(result) => CommandOutcome::Allowed {
            result,
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

pub static ARTIST_QUESTION: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::ArtistQuestion,
    name: "artistQuestion",
    undoable: true,
    reset_history: false,
    validate: validate_artist_question,
    apply: apply_artist_question,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

fn validate_savant_visit(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("savantVisit", &["playerId", "truth"], &["statements"])(payload)
}

fn apply_savant_visit(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let player = text(field(fields, "playerId")).unwrap_or_default();
    let truth_text = text(field(fields, "truth"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let truth = match truth_text.as_str() {
        "first" => super::savant::Truth::First,
        "second" => super::savant::Truth::Second,
        "both" => super::savant::Truth::Both,
        "neither" => super::savant::Truth::Neither,
        _ => {
            return CommandOutcome::Rejected {
                reason: "Ответ ведущего: first, second, both или neither.".to_string(),
                error_code: Some("error.61"),
                errors: Value::Null,
            };
        }
    };
    let statements: Vec<String> = match field(fields, "statements") {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| text(Some(item)))
            .filter_map(|value| value.to_utf8().ok())
            .collect(),
        _ => Vec::new(),
    };
    if statements.len() != 2 {
        return CommandOutcome::Rejected {
            reason: "Нужны два утверждения.".to_string(),
            error_code: Some("error.61"),
            errors: Value::Null,
        };
    }
    match super::savant::visit(
        state,
        context,
        &player,
        [statements[0].as_str(), statements[1].as_str()],
        truth,
    ) {
        Ok(result) => CommandOutcome::Allowed {
            result,
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

pub static SAVANT_VISIT: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::SavantVisit,
    name: "savantVisit",
    undoable: true,
    reset_history: false,
    validate: validate_savant_visit,
    apply: apply_savant_visit,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

fn validate_juggler_guess(payload: &Value) -> Result<(), PrepareFailure> {
    let Some(fields) = entries(payload) else {
        return Err(prepared_payload_error("payload", "jugglerGuess", "object"));
    };
    if let Some(guesses) = field(fields, "guesses") {
        let Value::Array(items) = guesses else {
            return Err(prepared_payload_error("guesses", "jugglerGuess", "array"));
        };
        for item in items {
            let Some(entry) = entries(item) else {
                return Err(prepared_payload_error("guesses", "jugglerGuess", "objects"));
            };
            if text(field(entry, "playerId")).is_none() || text(field(entry, "roleId")).is_none() {
                return Err(prepared_payload_error(
                    "guesses",
                    "jugglerGuess",
                    "playerId and roleId",
                ));
            }
        }
    } else if text(field(fields, "playerId")).is_none() || text(field(fields, "roleId")).is_none() {
        return Err(prepared_payload_error("playerId", "jugglerGuess", "string"));
    }
    Ok(())
}

fn apply_juggler_guess(
    state: &mut State,
    payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let mut guesses = Vec::new();
    if let Some(Value::Array(items)) = field(fields, "guesses") {
        for item in items {
            let item_fields = entries(item).unwrap_or(&[]);
            let player = text(field(item_fields, "playerId")).unwrap_or_default();
            let role = text(field(item_fields, "roleId")).unwrap_or_default();
            guesses.push(super::juggler::Guess {
                player_id: player,
                role_id: role.to_utf8().unwrap_or_default(),
            });
        }
    } else if let (Some(player), Some(role)) = (field(fields, "playerId"), field(fields, "roleId"))
    {
        guesses.push(super::juggler::Guess {
            player_id: text(Some(player)).unwrap_or_default(),
            role_id: text(Some(role))
                .and_then(|value| value.to_utf8().ok())
                .unwrap_or_default(),
        });
    }
    match super::juggler::record(state, &guesses) {
        Ok(result) => CommandOutcome::Allowed {
            result,
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

pub static JUGGLER_GUESS: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::JugglerGuess,
    name: "jugglerGuess",
    undoable: true,
    reset_history: false,
    validate: validate_juggler_guess,
    apply: apply_juggler_guess,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

fn validate_moonchild_choice(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("moonchildChoice", &["targetId"], &[])(payload)
}

fn apply_moonchild_choice(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let target = text(field(fields, "targetId")).unwrap_or_default();
    match super::moonchild::choose(state, context, &target) {
        Ok(result) => CommandOutcome::Allowed {
            result,
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason().to_string(),
            error_code: Some(problem.error_code()),
            errors: Value::Null,
        },
    }
}

pub static MOONCHILD_CHOICE: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::MoonchildChoice,
    name: "moonchildChoice",
    undoable: true,
    reset_history: false,
    validate: validate_moonchild_choice,
    apply: apply_moonchild_choice,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

fn validate_record_abnormal(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("recordAbnormal", &["playerId", "reason"], &[])(payload)
}

fn apply_record_abnormal(
    state: &mut State,
    payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let player = text(field(fields, "playerId")).unwrap_or_default();
    let reason = text(field(fields, "reason"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    match super::mathematician::record(state, &player, &reason) {
        Ok(result) => CommandOutcome::Allowed {
            result,
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

pub static RECORD_ABNORMAL: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::RecordAbnormal,
    name: "recordAbnormal",
    undoable: true,
    reset_history: false,
    validate: validate_record_abnormal,
    apply: apply_record_abnormal,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

fn validate_record_klutz_choice(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("recordKlutzChoice", &["targetId"], &[])(payload)
}

fn apply_record_klutz_choice(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let target = text(field(fields, "targetId")).unwrap_or_default();
    match super::klutz::choose(state, context, &target) {
        Ok(result) => CommandOutcome::Allowed {
            result,
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason().to_string(),
            error_code: Some(problem.error_code()),
            errors: Value::Null,
        },
    }
}

pub static RECORD_KLUTZ_CHOICE: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::RecordKlutzChoice,
    name: "recordKlutzChoice",
    undoable: true,
    reset_history: false,
    validate: validate_record_klutz_choice,
    apply: apply_record_klutz_choice,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

fn validate_recover_claim(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "playerId") {
        Some(Value::String(_)) => {}
        _ => return Err(prepared_payload_error("playerId", "recoverClaim", "string")),
    }
    for (name, value) in fields {
        match name.to_utf8().as_deref() {
            Ok("playerId") => {}
            Ok("reason") => {
                if !matches!(value, Value::String(_)) {
                    return Err(prepared_payload_error("reason", "recoverClaim", "string"));
                }
            }
            Ok(_) => {
                return Err(prepared_payload_error(
                    &name.to_utf8().unwrap_or_default(),
                    "recoverClaim",
                    "known fields",
                ));
            }
            Err(_) => return Err(prepared_payload_error("?", "recoverClaim", "UTF-8 field")),
        }
    }
    Ok(())
}

fn apply_recover_claim(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    if model::get(state.value(), "winner").is_some_and(|winner| !matches!(winner, Value::Null)) {
        return reject_with_code("error.6", "Игра уже окончена.");
    }
    if !matches!(
        model::phase(state).as_str(),
        "setup" | "deal" | "seat" | "night" | "day"
    ) {
        return reject_with_code("error.6", "Игра уже окончена.");
    }
    let fields = entries(payload).unwrap_or(&[]);
    let player = text(field(fields, "playerId")).unwrap_or_default();
    let reason = text(field(fields, "reason"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    match super::day::recover_claim(state, context, &player, &reason) {
        Ok(()) => CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true))]),
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

fn validate_madness_penalty(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    for name in ["playerId", "penalty", "reason"] {
        match field(fields, name) {
            Some(Value::String(_)) => {}
            _ => return Err(prepared_payload_error(name, "madnessPenalty", "string")),
        }
    }
    for (name, value) in fields {
        match name.to_utf8().as_deref() {
            Ok("playerId" | "penalty" | "reason") => {}
            Ok("effectId") => {
                if !matches!(value, Value::String(_)) {
                    return Err(prepared_payload_error(
                        "effectId",
                        "madnessPenalty",
                        "string",
                    ));
                }
            }
            Ok(_) => {
                return Err(prepared_payload_error(
                    &name.to_utf8().unwrap_or_default(),
                    "madnessPenalty",
                    "known fields",
                ));
            }
            Err(_) => return Err(prepared_payload_error("?", "madnessPenalty", "UTF-8 field")),
        }
    }
    Ok(())
}

fn apply_madness_penalty(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let player = text(field(fields, "playerId")).unwrap_or_default();
    let penalty = text(field(fields, "penalty"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let reason = text(field(fields, "reason"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let effect = text(field(fields, "effectId"));
    match super::day::apply_madness_penalty(
        state,
        context,
        &player,
        &penalty,
        &reason,
        effect.as_ref(),
    ) {
        super::day::MadnessOutcome::Allowed(result) => CommandOutcome::Allowed {
            result,
            follow_up: Value::Null,
        },
        super::day::MadnessOutcome::Choice {
            choice,
            error_code,
            reason,
        } => CommandOutcome::RequiresStorytellerChoice {
            choice,
            error_code,
            reason,
        },
        super::day::MadnessOutcome::Rejected(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

fn validate_tinker_death(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("tinkerDeath", &["playerId"], &[])(payload)
}

fn apply_tinker_death(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    if model::get(state.value(), "winner").is_some_and(|winner| !matches!(winner, Value::Null)) {
        return reject_with_code("error.6", "Игра уже окончена.");
    }
    if !matches!(model::phase(state).as_str(), "day" | "night") {
        return reject_with_code("error.7", "Сейчас не день.");
    }
    let player = text(field(entries(payload).unwrap_or(&[]), "playerId")).unwrap_or_default();
    match super::tinker::kill(state, context, &player) {
        Ok(super::tinker::Outcome::Died(death)) => CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true)), ("death", death)]),
            follow_up: Value::Null,
        },
        Ok(super::tinker::Outcome::Protected) => CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true)), ("death", Value::Null)]),
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

fn validate_manual_correction(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "change") {
        Some(Value::Object(_)) => {}
        _ => {
            return Err(prepared_payload_error(
                "change",
                "manualCorrection",
                "object",
            ));
        }
    }
    for (name, _) in fields {
        if name.to_utf8().as_deref() != Ok("change") {
            return Err(prepared_payload_error(
                &name.to_utf8().unwrap_or_default(),
                "manualCorrection",
                "change",
            ));
        }
    }
    Ok(())
}

fn apply_manual_correction(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let change = field(entries(payload).unwrap_or(&[]), "change")
        .cloned()
        .unwrap_or(Value::Null);
    match super::corrections::manual_correction(state, context, &change) {
        Ok(()) => CommandOutcome::Allowed {
            result: object(vec![("ok", Value::Bool(true))]),
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

fn validate_outcome_command(
    command: &'static str,
) -> impl Fn(&Value) -> Result<(), PrepareFailure> {
    move |payload: &Value| {
        let fields = entries(payload).expect("payload is an object");
        match field(fields, "stepKey") {
            Some(Value::String(_)) => {}
            _ => return Err(prepared_payload_error("stepKey", command, "string")),
        }
        for (name, value) in fields {
            match name.to_utf8().as_deref() {
                Ok("stepKey") => {}
                Ok("options") => {
                    if !matches!(value, Value::Object(_)) {
                        return Err(prepared_payload_error("options", command, "object"));
                    }
                }
                Ok(_) => {
                    return Err(prepared_payload_error(
                        &name.to_utf8().unwrap_or_default(),
                        command,
                        "known fields",
                    ));
                }
                Err(_) => return Err(prepared_payload_error("?", command, "UTF-8 field")),
            }
        }
        Ok(())
    }
}

fn validate_record_bmr_outcome(payload: &Value) -> Result<(), PrepareFailure> {
    validate_outcome_command("recordBmrOutcome")(payload)
}

fn apply_record_bmr_outcome(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let key = text(field(fields, "stepKey"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let options = field(fields, "options")
        .cloned()
        .unwrap_or_else(|| Value::Object(Vec::new()));
    match super::outcomes::record_bmr_outcome(state, context, &key, &options) {
        Ok(result) => CommandOutcome::Allowed {
            result,
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

fn validate_record_sv_outcome(payload: &Value) -> Result<(), PrepareFailure> {
    validate_outcome_command("recordSvOutcome")(payload)
}

fn apply_record_sv_outcome(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let key = text(field(fields, "stepKey"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let options = field(fields, "options")
        .cloned()
        .unwrap_or_else(|| Value::Object(Vec::new()));
    match super::outcomes::record_sv_outcome(state, context, &key, &options) {
        Ok(result) => CommandOutcome::Allowed {
            result,
            follow_up: Value::Null,
        },
        Err(problem) => CommandOutcome::Rejected {
            reason: problem.reason,
            error_code: Some(problem.error_code),
            errors: Value::Null,
        },
    }
}

fn validate_resurrect_player(payload: &Value) -> Result<(), PrepareFailure> {
    required_string_field("resurrectPlayer", &["playerId"], &[])(payload)
}

fn apply_resurrect_player(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    if model::get(state.value(), "winner").is_some_and(|winner| !matches!(winner, Value::Null)) {
        return reject_with_code("error.6", "Игра уже окончена.");
    }
    if model::phase(state) != "night" {
        return reject_with_code("error.78", "Сейчас не ночь.");
    }
    let player = text(field(entries(payload).unwrap_or(&[]), "playerId")).unwrap_or_default();
    match super::outcomes::resurrect_player(state, context, &player) {
        Some(player) => CommandOutcome::Allowed {
            result: object(vec![
                ("ok", Value::Bool(true)),
                (
                    "playerId",
                    model::string(&player, "id").map_or(Value::Null, Value::String),
                ),
            ]),
            follow_up: Value::Null,
        },
        None => CommandOutcome::Rejected {
            reason: "Игрок не может вернуться.".to_string(),
            error_code: None,
            errors: Value::Null,
        },
    }
}

fn validate_set_winner(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    match field(fields, "team") {
        Some(Value::String(team))
            if matches!(team.to_utf8().as_deref(), Ok("good") | Ok("evil")) => {}
        _ => return Err(prepared_payload_error("team", "setWinner", "alignment")),
    }
    match field(fields, "reason") {
        Some(Value::String(_)) => {}
        _ => return Err(prepared_payload_error("reason", "setWinner", "string")),
    }
    for (name, _) in fields {
        if !matches!(name.to_utf8().as_deref(), Ok("team") | Ok("reason")) {
            return Err(prepared_payload_error(
                &name.to_utf8().unwrap_or_default(),
                "setWinner",
                "known fields",
            ));
        }
    }
    Ok(())
}

fn apply_set_winner(
    state: &mut State,
    payload: &Value,
    context: &mut ExecutionContext,
) -> CommandOutcome {
    let fields = entries(payload).unwrap_or(&[]);
    let team = text(field(fields, "team"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let reason = text(field(fields, "reason"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let winner = super::death::set_winner(state, &team, &reason, context);
    CommandOutcome::Allowed {
        result: winner,
        follow_up: Value::Null,
    }
}

fn validate_set_review_open(payload: &Value) -> Result<(), PrepareFailure> {
    let fields = entries(payload).expect("payload is an object");
    for (name, value) in fields {
        match name.to_utf8().as_deref() {
            Ok("open") => {
                if !matches!(value, Value::Bool(_)) {
                    return Err(prepared_payload_error("open", "setReviewOpen", "boolean"));
                }
            }
            Ok(_) => {
                return Err(prepared_payload_error(
                    &name.to_utf8().unwrap_or_default(),
                    "setReviewOpen",
                    "known fields",
                ));
            }
            Err(_) => return Err(prepared_payload_error("?", "setReviewOpen", "UTF-8 field")),
        }
    }
    Ok(())
}

fn apply_set_review_open(
    state: &mut State,
    payload: &Value,
    _context: &mut ExecutionContext,
) -> CommandOutcome {
    let open = matches!(
        field(entries(payload).unwrap_or(&[]), "open"),
        Some(Value::Bool(true))
    );
    model::set_bool(state, "reviewOpen", open);
    CommandOutcome::Allowed {
        result: object(vec![("ok", Value::Bool(true))]),
        follow_up: Value::Null,
    }
}

pub static RECOVER_CLAIM: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::RecoverClaim,
    name: "recoverClaim",
    undoable: true,
    reset_history: false,
    validate: validate_recover_claim,
    apply: apply_recover_claim,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static MADNESS_PENALTY: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::MadnessPenalty,
    name: "madnessPenalty",
    undoable: true,
    reset_history: false,
    validate: validate_madness_penalty,
    apply: apply_madness_penalty,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static TINKER_DEATH: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::TinkerDeath,
    name: "tinkerDeath",
    undoable: true,
    reset_history: false,
    validate: validate_tinker_death,
    apply: apply_tinker_death,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static MANUAL_CORRECTION: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::ManualCorrection,
    name: "manualCorrection",
    undoable: true,
    reset_history: false,
    validate: validate_manual_correction,
    apply: apply_manual_correction,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static RECORD_BMR_OUTCOME: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::RecordBmrOutcome,
    name: "recordBmrOutcome",
    undoable: true,
    reset_history: false,
    validate: validate_record_bmr_outcome,
    apply: apply_record_bmr_outcome,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static RECORD_SV_OUTCOME: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::RecordSvOutcome,
    name: "recordSvOutcome",
    undoable: true,
    reset_history: false,
    validate: validate_record_sv_outcome,
    apply: apply_record_sv_outcome,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static RESURRECT_PLAYER: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::ResurrectPlayer,
    name: "resurrectPlayer",
    undoable: true,
    reset_history: false,
    validate: validate_resurrect_player,
    apply: apply_resurrect_player,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static SET_WINNER: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::SetWinner,
    name: "setWinner",
    undoable: true,
    reset_history: false,
    validate: validate_set_winner,
    apply: apply_set_winner,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

pub static SET_REVIEW_OPEN: CommandSpec = CommandSpec {
    kind: crate::command::CommandKind::SetReviewOpen,
    name: "setReviewOpen",
    undoable: false,
    reset_history: false,
    validate: validate_set_review_open,
    apply: apply_set_review_open,
    events: crate::tb::events::derive,
    lifecycle: crate::lifecycle::post_command_hook,
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::{Inputs, apply};
    use crate::tb::model::{key, text_value};
    use crate::tb::setup::tests_support::{game, with_bluffs};

    fn inputs() -> Inputs {
        Inputs::parse(r#"{"timestamp":"2026-11-30T00:00:00.000Z","seed":"s","id":"cmd-1"}"#)
            .unwrap()
    }

    #[test]
    fn a_bluff_shuffle_draws_the_typescript_oracle_roles() {
        // The same base state and command id as the TypeScript oracle run; the
        // expected roles come from applyCommand on that engine.
        let mut state = State::parse(r#"{"v":4,"scriptId":"tb","script":{"id":"tb","name":"Trouble Brewing","edition":"tb","source":"official","roles":["washerwoman","librarian","investigator","chef","empath","fortuneteller","undertaker","monk","ravenkeeper","virgin","slayer","soldier","mayor","butler","drunk","recluse","saint","poisoner","spy","scarletwoman","baron","imp"]},"createdAt":"2026-12-03T18:10:50.486Z","updatedAt":"2026-12-03T18:10:50.487Z","phase":"setup","setup":{"count":8,"roles":["undertaker","soldier","chef","drunk","recluse","saint","baron","imp"],"bluffs":["monk","ravenkeeper","butler"],"drunkShownId":"empath","lunaticShownId":null,"lunaticShownExplicit":false,"lunaticBluffs":[],"godfatherOutsider":1,"grandmotherId":null,"evilTwinGoodId":null,"evilTwinGoodPlayerId":null,"evilTwinPlayerId":null,"herringId":null,"info":{"washerwoman":null,"librarian":null,"investigator":null},"ready":false},"order":["1","2","3","4","5","6","7","8"],"players":{"1":{"id":"1","seat":1,"name":"","roleId":null,"shownRoleId":null,"team":null,"alive":true,"claimed":false,"reminders":[],"used":{},"voteToken":true,"butlerMasterId":null,"changedFrom":null,"deadAt":null,"notes":""},"2":{"id":"2","seat":2,"name":"","roleId":null,"shownRoleId":null,"team":null,"alive":true,"claimed":false,"reminders":[],"used":{},"voteToken":true,"butlerMasterId":null,"changedFrom":null,"deadAt":null,"notes":""},"3":{"id":"3","seat":3,"name":"","roleId":null,"shownRoleId":null,"team":null,"alive":true,"claimed":false,"reminders":[],"used":{},"voteToken":true,"butlerMasterId":null,"changedFrom":null,"deadAt":null,"notes":""},"4":{"id":"4","seat":4,"name":"","roleId":null,"shownRoleId":null,"team":null,"alive":true,"claimed":false,"reminders":[],"used":{},"voteToken":true,"butlerMasterId":null,"changedFrom":null,"deadAt":null,"notes":""},"5":{"id":"5","seat":5,"name":"","roleId":null,"shownRoleId":null,"team":null,"alive":true,"claimed":false,"reminders":[],"used":{},"voteToken":true,"butlerMasterId":null,"changedFrom":null,"deadAt":null,"notes":""},"6":{"id":"6","seat":6,"name":"","roleId":null,"shownRoleId":null,"team":null,"alive":true,"claimed":false,"reminders":[],"used":{},"voteToken":true,"butlerMasterId":null,"changedFrom":null,"deadAt":null,"notes":""},"7":{"id":"7","seat":7,"name":"","roleId":null,"shownRoleId":null,"team":null,"alive":true,"claimed":false,"reminders":[],"used":{},"voteToken":true,"butlerMasterId":null,"changedFrom":null,"deadAt":null,"notes":""},"8":{"id":"8","seat":8,"name":"","roleId":null,"shownRoleId":null,"team":null,"alive":true,"claimed":false,"reminders":[],"used":{},"voteToken":true,"butlerMasterId":null,"changedFrom":null,"deadAt":null,"notes":""}},"bluffs":[],"herringId":null,"gossip":null,"juggler":null,"jugglers":{},"artist":null,"savant":null,"abnormal":[],"lastDay":null,"mastermind":null,"fangguJumped":false,"night":{"number":0,"queue":[],"currentIndex":0,"demonChanged":false},"day":{"number":0,"morning":[],"nominations":[],"activeNominationId":null,"execution":null,"ended":false,"open":false},"deaths":[],"executions":[],"effects":[],"corrections":[],"log":[],"notes":"","winner":null,"reviewOpen":false,"publicRevealed":false,"storageError":null,"migratedFrom":null}"#).unwrap();
        let result = apply(
            &mut state,
            &Value::parse(
                r#"{"id":"b2","type":"bagUpdate","payload":{"patch":{"shuffleBluffs":"demon"}}}"#,
            )
            .unwrap(),
            &Inputs::parse(r#"{"timestamp":"2026-12-03T18:06:41.197Z","seed":"s","id":"b2"}"#)
                .unwrap(),
        );
        assert_eq!(
            text(field(entries(&result).unwrap(), "status"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("allowed")
        );
        let bluffs: Vec<String> = model::get(state.value(), "setup")
            .map(|setup| model::array(setup, "bluffs"))
            .unwrap_or_default()
            .iter()
            .filter_map(|value| {
                crate::state::text(Some(value)).and_then(|text| text.to_utf8().ok())
            })
            .collect();
        assert_eq!(bluffs, vec!["fortuneteller", "ravenkeeper", "slayer"]);
    }

    #[test]
    fn a_bluff_shuffle_rejects_a_small_game() {
        let mut state = game(5, &["chef", "empath", "monk", "poisoner", "imp"]);
        let before = state.to_json();
        let result = apply(
            &mut state,
            &Value::parse(r#"{"id":"cmd-1","type":"bagUpdate","payload":{"patch":{"shuffleBluffs":"demon"}}}"#)
                .unwrap(),
            &inputs(),
        );
        assert_eq!(state.to_json(), before);
        assert_eq!(
            text(field(entries(&result).unwrap(), "errorCode"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("error.bluffs-small-game")
        );
    }

    #[test]
    fn start_game_deals_and_builds_the_first_night() {
        let mut state = game(
            8,
            &[
                "washerwoman",
                "librarian",
                "investigator",
                "chef",
                "empath",
                "butler",
                "poisoner",
                "imp",
            ],
        );
        with_bluffs(&mut state);
        let result = apply(
            &mut state,
            &Value::parse(r#"{"id":"cmd-1","type":"startGame","payload":{}}"#).unwrap(),
            &inputs(),
        );
        assert_eq!(
            text(field(entries(&result).unwrap(), "status"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("allowed")
        );
        assert_eq!(model::phase(&state), "night");
        assert!(!super::super::night::night_queue(&state).is_empty());
    }

    #[test]
    fn an_unknown_command_field_is_rejected_before_mutation() {
        let mut state = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let before = state.to_json();
        let result = apply(
            &mut state,
            &Value::parse(r#"{"id":"cmd-1","type":"startGame","payload":{"unexpected":true}}"#)
                .unwrap(),
            &inputs(),
        );
        assert_eq!(state.to_json(), before);
        assert_eq!(
            text(field(entries(&result).unwrap(), "errorCode"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("command-payload-unknown-field")
        );
    }

    #[test]
    fn a_second_claim_of_one_seat_is_rejected() {
        let mut state = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        model::with_player(&mut state, &key("1"), |player| {
            model::set(player, "roleId", text_value("soldier"));
        });
        let first = Value::parse(
            r#"{"id":"a","type":"claimSeat","payload":{"playerId":"1","name":"Аня"}}"#,
        )
        .unwrap();
        let second = Value::parse(
            r#"{"id":"b","type":"claimSeat","payload":{"playerId":"1","name":"Боря"}}"#,
        )
        .unwrap();
        apply(&mut state, &first, &inputs());
        let rejected = apply(&mut state, &second, &inputs());
        assert_eq!(
            text(field(entries(&rejected).unwrap(), "errorCode"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("error.49")
        );
    }

    #[test]
    fn historical_claim_seat_without_a_name_keeps_the_existing_name() {
        let mut state = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        model::with_player(&mut state, &key("1"), |player| {
            model::set(player, "roleId", text_value("soldier"));
            model::set(player, "name", text_value("Старое имя"));
        });
        let result = apply(
            &mut state,
            &Value::parse(r#"{"id":"a","type":"claimSeat","payload":{"playerId":"1"}}"#).unwrap(),
            &inputs(),
        );
        assert_eq!(
            text(field(entries(&result).unwrap(), "status"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("allowed")
        );
        let player = model::player(&state, &key("1")).unwrap();
        assert_eq!(
            model::string(player, "name")
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("Старое имя")
        );
    }

    #[test]
    fn a_day_runs_from_nominations_to_execution_and_back_to_night() {
        let mut state = game(5, &["soldier", "mayor", "virgin", "scarletwoman", "imp"]);
        with_bluffs(&mut state);
        let start =
            Value::parse(r#"{"id":"start","type":"startGame","payload":{"options":{}}}"#).unwrap();
        apply(&mut state, &start, &inputs());
        let end_night = Value::parse(r#"{"id":"night","type":"endNight","payload":{}}"#).unwrap();
        apply(&mut state, &end_night, &inputs());
        assert_eq!(model::phase(&state), "day");
        let open = Value::parse(r#"{"id":"open","type":"openNominations","payload":{}}"#).unwrap();
        apply(&mut state, &open, &inputs());
        let nominator = model::order(&state)[0].clone();
        let nominee = model::actors(&state, "imp")[0].clone();
        let nominate = Value::parse(&format!(
            r#"{{"id":"nom","type":"nominate","payload":{{"nominatorId":"{}","nomineeId":"{}"}}}}"#,
            nominator.to_utf8().unwrap_or_default(),
            nominee.to_utf8().unwrap_or_default()
        ))
        .unwrap();
        apply(&mut state, &nominate, &inputs());
        let list = super::super::day::nominations(&state);
        assert_eq!(list.len(), 1);
        let nomination_id = model::string(&list[0], "id").unwrap();
        let voters = model::living_ids(&state);
        let voters_json = voters
            .iter()
            .map(|id| format!("\"{}\"", id.to_utf8().unwrap_or_default()))
            .collect::<Vec<_>>()
            .join(",");
        let votes = Value::parse(&format!(
            r#"{{"id":"votes","type":"recordVotes","payload":{{"nominationId":"{}","voterIds":[{}]}}}}"#,
            nomination_id.to_utf8().unwrap_or_default(),
            voters_json
        ))
        .unwrap();
        apply(&mut state, &votes, &inputs());
        let execute = Value::parse(&format!(
            r#"{{"id":"exec","type":"execute","payload":{{"nominationId":"{}"}}}}"#,
            nomination_id.to_utf8().unwrap_or_default()
        ))
        .unwrap();
        let result = apply(&mut state, &execute, &inputs());
        assert_eq!(
            text(field(entries(&result).unwrap(), "status"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("allowed")
        );
        assert!(!model::is_alive(&state, &nominee));
        let end_day = Value::parse(r#"{"id":"day","type":"endDay","payload":{}}"#).unwrap();
        apply(&mut state, &end_day, &inputs());
        assert_eq!(model::phase(&state), "night");
    }

    #[test]
    fn the_day_journal_replays_to_the_same_state() {
        let mut state = game(5, &["soldier", "mayor", "virgin", "scarletwoman", "imp"]);
        with_bluffs(&mut state);
        for (id, command) in [
            (
                "start",
                r#"{"id":"start","type":"startGame","payload":{"options":{}}}"#,
            ),
            ("night", r#"{"id":"night","type":"endNight","payload":{}}"#),
            (
                "open",
                r#"{"id":"open","type":"openNominations","payload":{}}"#,
            ),
        ] {
            let value = Value::parse(command).unwrap();
            let result = apply(&mut state, &value, &inputs());
            assert_eq!(
                text(field(entries(&result).unwrap(), "status"))
                    .and_then(|value| value.to_utf8().ok())
                    .as_deref(),
                Some("allowed"),
                "{id}"
            );
        }
        let expected = state.to_json();
        let replayed = crate::command::replay(&mut state);
        assert_eq!(model::boolean(&replayed, "ok"), Some(true));
        assert_eq!(state.to_json(), expected);
    }

    #[test]
    fn set_order_rewrites_the_seats() {
        let mut state = game(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let command = Value::parse(
            r#"{"id":"order","type":"setOrder","payload":{"order":["5","4","3","2","1"]}}"#,
        )
        .unwrap();
        let result = apply(&mut state, &command, &inputs());
        assert_eq!(
            text(field(entries(&result).unwrap(), "status"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("allowed")
        );
        assert_eq!(
            model::order(&state)
                .iter()
                .map(|id| id.to_utf8().unwrap_or_default())
                .collect::<Vec<_>>(),
            vec!["5", "4", "3", "2", "1"]
        );
        assert_eq!(
            model::player(&state, &key("1")).and_then(|player| model::integer(player, "seat")),
            Some(5)
        );
    }

    #[test]
    fn set_herring_accepts_a_good_player_and_rejects_an_evil_one() {
        let mut state = game(
            7,
            &[
                "washerwoman",
                "soldier",
                "virgin",
                "slayer",
                "mayor",
                "poisoner",
                "imp",
            ],
        );
        with_bluffs(&mut state);
        let start =
            Value::parse(r#"{"id":"start","type":"startGame","payload":{"options":{}}}"#).unwrap();
        apply(&mut state, &start, &inputs());
        let good_seat = model::actors(&state, "soldier")[0]
            .to_utf8()
            .unwrap_or_default();
        let good = Value::parse(&format!(
            r#"{{"id":"herring","type":"setHerring","payload":{{"playerId":"{good_seat}"}}}}"#
        ))
        .unwrap();
        let result = apply(&mut state, &good, &inputs());
        assert_eq!(
            text(field(entries(&result).unwrap(), "status"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("allowed")
        );
        let evil_seat = model::actors(&state, "imp")[0]
            .to_utf8()
            .unwrap_or_default();
        let evil = Value::parse(&format!(
            r#"{{"id":"herring2","type":"setHerring","payload":{{"playerId":"{evil_seat}"}}}}"#
        ))
        .unwrap();
        let rejected = apply(&mut state, &evil, &inputs());
        assert_eq!(
            text(field(entries(&rejected).unwrap(), "errorCode"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("error.21")
        );
    }
}

#[cfg(test)]
mod ported_command_tests {
    use super::*;
    use crate::command::{Inputs, apply};
    use crate::tb::model::{self as m, key};
    use crate::tb::setup::tests_support::game;

    fn inputs() -> Inputs {
        Inputs::parse(r#"{"timestamp":"2026-12-02T00:00:00.000Z","seed":"s","id":"cmd-test"}"#)
            .unwrap()
    }

    fn run(state: &mut State, command: &str) -> Value {
        apply(state, &Value::parse(command).unwrap(), &inputs())
    }

    fn status(result: &Value) -> String {
        text(field(entries(result).unwrap_or(&[]), "status"))
            .and_then(|value| value.to_utf8().ok())
            .unwrap_or_default()
    }

    fn error_code(result: &Value) -> String {
        text(field(entries(result).unwrap_or(&[]), "errorCode"))
            .and_then(|value| value.to_utf8().ok())
            .unwrap_or_default()
    }

    #[test]
    fn set_winner_ends_the_game_and_closes_review() {
        let mut state = game(5, &["chef", "empath", "monk", "soldier", "imp"]);
        m::set_bool(&mut state, "reviewOpen", true);
        m::set_text(&mut state, "phase", "day");
        let result = run(
            &mut state,
            r#"{"id":"win-1","type":"setWinner","payload":{"team":"evil","reason":"two-alive"}}"#,
        );
        assert_eq!(status(&result), "allowed");
        assert_eq!(m::phase(&state), "over");
        assert!(!m::boolean(state.value(), "reviewOpen").unwrap_or(true));
        let winner = m::get(&result, "result")
            .and_then(|result| m::string(result, "team"))
            .and_then(|team| team.to_utf8().ok());
        assert_eq!(winner.as_deref(), Some("evil"));
        assert_eq!(
            key("evil"),
            m::string(m::get(state.value(), "winner").unwrap(), "team").unwrap()
        );
    }

    #[test]
    fn set_winner_rejects_an_unknown_team() {
        let mut state = game(5, &["chef", "empath", "monk", "soldier", "imp"]);
        let result = run(
            &mut state,
            r#"{"id":"win-2","type":"setWinner","payload":{"team":"neutral","reason":"x"}}"#,
        );
        assert_eq!(status(&result), "rejected");
        assert_eq!(error_code(&result), "command-payload-type");
    }

    #[test]
    fn set_review_open_toggles_the_public_review() {
        let mut state = game(5, &["chef", "empath", "monk", "soldier", "imp"]);
        let opened = run(
            &mut state,
            r#"{"id":"review-1","type":"setReviewOpen","payload":{"open":true}}"#,
        );
        assert_eq!(status(&opened), "allowed");
        assert!(m::boolean(state.value(), "reviewOpen").unwrap_or(false));
        let closed = run(
            &mut state,
            r#"{"id":"review-2","type":"setReviewOpen","payload":{}}"#,
        );
        assert_eq!(status(&closed), "allowed");
        assert!(!m::boolean(state.value(), "reviewOpen").unwrap_or(true));
    }

    #[test]
    fn set_review_open_rejects_a_non_boolean_open() {
        let mut state = game(5, &["chef", "empath", "monk", "soldier", "imp"]);
        let result = run(
            &mut state,
            r#"{"id":"review-3","type":"setReviewOpen","payload":{"open":"yes"}}"#,
        );
        assert_eq!(status(&result), "rejected");
        assert_eq!(error_code(&result), "command-payload-type");
    }
}
