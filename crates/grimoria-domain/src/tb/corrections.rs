//! Host bookkeeping corrections. TypeScript reference: `corrections.ts`.
//!
//! A correction is the host's own fix to the table record: it never checks the
//! game phase and always appends the record it applied, so undo and replay see
//! the same history. Every branch validates before it writes; the command
//! pipeline keeps the draft atomic.

use grimoria_wire::{Value, Wtf16};

use crate::kernel::ExecutionContext;
use crate::state::{State, entries, field};

use super::model::{self, object, set, text_value};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CorrectionProblem {
    pub error_code: &'static str,
    pub reason: String,
}

impl CorrectionProblem {
    fn new(error_code: &'static str, reason: &str) -> Self {
        Self {
            error_code,
            reason: reason.to_string(),
        }
    }
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Bool(value) => *value,
        Value::Number(value) => *value != 0.0 && !value.is_nan(),
        Value::String(value) => !value.as_code_units().is_empty(),
        Value::Null => false,
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn text_of(value: Option<&Value>) -> String {
    value
        .and_then(|value| match value {
            Value::String(value) => value.to_utf8().ok(),
            _ => None,
        })
        .unwrap_or_default()
}

fn stored_player(state: &State, id: &str) -> Option<Wtf16> {
    let player = model::id_of(state, id)?;
    model::player(state, &player)?;
    Some(player)
}

fn commit(state: &mut State, record: &Value) {
    model::with_state_object(state, |root| {
        model::push(root, "corrections", record.clone());
    });
    if model::script_is_edition(state, "snv") {
        super::nodashii::reconcile(state);
    }
}

/// Applies one manual correction. `change` is the caller's object; a rejected
/// change leaves no record behind because the pipeline runs on a draft.
pub fn manual_correction(
    state: &mut State,
    context: &mut ExecutionContext,
    change: &Value,
) -> Result<(), CorrectionProblem> {
    let view = entries(change).unwrap_or(&[]);
    let reason_raw = text_of(field(view, "reason"));
    let reason = reason_raw.trim();
    if reason.is_empty() {
        return Err(CorrectionProblem::new(
            "error.0",
            "Укажите причину ручной правки.",
        ));
    }
    let mut record = object(vec![
        ("at", Value::String(context.at.clone())),
        ("reason", text_value(&reason_raw)),
    ]);
    for (name, value) in view {
        if let Ok(name) = name.to_utf8() {
            model::set(&mut record, &name, value.clone());
        }
    }
    let kind = text_of(field(view, "kind"));
    let player = field(view, "playerId")
        .and_then(|value| match value {
            Value::String(value) => value.to_utf8().ok(),
            _ => None,
        })
        .and_then(|id| stored_player(state, &id));

    match kind.as_str() {
        "alive" => {
            let Some(player_id) = player else {
                return Err(CorrectionProblem::new("error.1", "Игрок не найден."));
            };
            let alive = truthy(field(view, "value").unwrap_or(&Value::Null));
            let was_alive = model::is_alive(state, &player_id);
            if alive && !was_alive {
                model::with_player(state, &player_id, |player| {
                    set(player, "alive", Value::Bool(true));
                    set(player, "deadAt", Value::Null);
                    set(player, "voteToken", Value::Bool(true));
                });
            } else if !alive && was_alive {
                let (phase, number) = current_at(state);
                model::with_player(state, &player_id, |player| {
                    set(player, "alive", Value::Bool(false));
                    set(
                        player,
                        "deadAt",
                        object(vec![
                            ("phase", text_value(phase)),
                            ("number", Value::Number(f64::from(number))),
                            ("cause", text_value("manual")),
                        ]),
                    );
                    set(player, "voteToken", Value::Bool(true));
                });
            }
            let name = model::name_of(state, &player_id);
            super::setup::add_setup_log(
                state,
                context,
                "correction",
                if alive {
                    "Ручная правка: возвращён"
                } else {
                    "Ручная правка: отмечен мёртвым"
                },
                &format!("{name}. Причина: {reason}"),
                Some(&player_id),
                true,
            );
            commit(state, &record);
            Ok(())
        }
        "role" => {
            let Some(player_id) = player else {
                return Err(CorrectionProblem::new("error.1", "Игрок не найден."));
            };
            let role_id = text_of(field(view, "value"));
            if role_id.is_empty()
                || !model::role_is_supported(&role_id)
                || !model::script_has_role(state, &role_id)
            {
                return Err(CorrectionProblem::new("error.2", "Неизвестная роль."));
            }
            let previous = model::player_role(state, &player_id);
            let team = match crate::registry::team_of(&role_id) {
                Some(crate::registry::Team::Minion | crate::registry::Team::Demon) => "evil",
                _ => "good",
            };
            model::with_player(state, &player_id, |player| {
                set(
                    player,
                    "changedFrom",
                    previous.as_deref().map_or(Value::Null, text_value),
                );
                set(player, "roleId", text_value(&role_id));
                set(player, "shownRoleId", text_value(&role_id));
                set(player, "team", text_value(team));
            });
            super::philosopher::reconcile_drunk(state);
            let name = model::name_of(state, &player_id);
            super::setup::add_setup_log(
                state,
                context,
                "correction",
                "Ручная правка роли",
                &format!(
                    "{name}: {}. Причина: {reason}",
                    super::roles::label_ru(&role_id)
                ),
                Some(&player_id),
                true,
            );
            commit(state, &record);
            Ok(())
        }
        "twin" => {
            let Some(player_id) = player else {
                return Err(CorrectionProblem::new("error.1", "Игрок не найден."));
            };
            if !model::script_is_edition(state, "snv") {
                return Err(CorrectionProblem::new(
                    "error.74",
                    "Правка Близнецов доступна только в S&V.",
                ));
            }
            if model::player_role(state, &player_id).as_deref() != Some("eviltwin") {
                return Err(CorrectionProblem::new(
                    "error.75",
                    "У игрока нет роли Злого Близнеца.",
                ));
            }
            let partner = field(view, "value")
                .and_then(|value| match value {
                    Value::String(value) => value.to_utf8().ok(),
                    _ => None,
                })
                .and_then(|id| stored_player(state, &id));
            let Some(partner_id) = partner else {
                return Err(CorrectionProblem::new("error.31", "Партнёр не найден."));
            };
            if partner_id == player_id {
                return Err(CorrectionProblem::new("error.31", "Партнёр не найден."));
            }
            let player_team = model::alignment_of_player(state, &player_id);
            let partner_team = model::alignment_of_player(state, &partner_id);
            if player_team == partner_team {
                return Err(CorrectionProblem::new(
                    "error.76",
                    "Партнёр должен быть другого мировоззрения.",
                ));
            }
            let (good_id, evil_id) = if player_team == Some("good") {
                (player_id.clone(), partner_id.clone())
            } else {
                (partner_id.clone(), player_id.clone())
            };
            let good_role = model::player_role(state, &good_id);
            model::with_state_object(state, |root| {
                if let Some(setup) = model::field_mut(root, "setup") {
                    set(
                        setup,
                        "evilTwinGoodPlayerId",
                        Value::String(good_id.clone()),
                    );
                    set(setup, "evilTwinPlayerId", Value::String(evil_id.clone()));
                    if let Some(role) = good_role.as_ref()
                        && model::role_is_supported(role)
                        && crate::registry::team_of(role).is_some_and(|team| team.is_good())
                    {
                        set(setup, "evilTwinGoodId", text_value(role));
                    }
                }
            });
            let name = model::name_of(state, &player_id);
            let partner_name = model::name_of(state, &partner_id);
            super::setup::add_setup_log(
                state,
                context,
                "correction",
                "Ручная правка Близнецов",
                &format!("{name} и {partner_name}. Причина: {reason}"),
                Some(&player_id),
                true,
            );
            commit(state, &record);
            Ok(())
        }
        "shown" => {
            let Some(player_id) = player else {
                return Err(CorrectionProblem::new("error.1", "Игрок не найден."));
            };
            let shown = match field(view, "value") {
                Some(Value::String(value)) => {
                    let role = value.to_utf8().unwrap_or_default();
                    if !model::role_is_supported(&role) {
                        return Err(CorrectionProblem::new("error.2", "Неизвестная роль."));
                    }
                    text_value(&role)
                }
                _ => Value::Null,
            };
            model::with_player(state, &player_id, |player| {
                set(player, "shownRoleId", shown);
            });
            let name = model::name_of(state, &player_id);
            super::setup::add_setup_log(
                state,
                context,
                "correction",
                "Ручная правка показанной роли",
                &format!("{name}. Причина: {reason}"),
                Some(&player_id),
                true,
            );
            commit(state, &record);
            Ok(())
        }
        "reminder" => {
            let Some(player_id) = player else {
                return Err(CorrectionProblem::new("error.1", "Игрок не найден."));
            };
            let reminder = text_of(field(view, "value")).trim().to_string();
            if reminder.is_empty() {
                return Err(CorrectionProblem::new("error.3", "Пустое напоминание."));
            }
            let remove = matches!(field(view, "remove"), Some(Value::Bool(true)));
            let mut reminders = model::player(state, &player_id)
                .map(|player| model::strings(model::array(player, "reminders").iter().cloned()))
                .unwrap_or_default();
            if remove {
                reminders.retain(|item| item != &reminder);
            } else if !reminders.contains(&reminder) {
                reminders.push(reminder.clone());
            }
            model::with_player(state, &player_id, |player| {
                set(
                    player,
                    "reminders",
                    Value::Array(reminders.iter().map(|item| text_value(item)).collect()),
                );
            });
            let name = model::name_of(state, &player_id);
            super::setup::add_setup_log(
                state,
                context,
                "correction",
                "Ручная правка напоминаний",
                &format!("{name}: {reminder}. Причина: {reason}"),
                Some(&player_id),
                true,
            );
            commit(state, &record);
            Ok(())
        }
        "effect" => {
            let effect_id = text_of(field(view, "effectId"));
            let Some(effect) = model::array(state.value(), "effects")
                .iter()
                .find(|effect| model::string_eq(effect, "id", &effect_id))
                .cloned()
            else {
                return Err(CorrectionProblem::new("error.4", "Эффект не найден."));
            };
            let active = truthy(field(view, "value").unwrap_or(&Value::Null));
            let kind = model::string(&effect, "kind")
                .and_then(|value| value.to_utf8().ok())
                .unwrap_or_default();
            model::with_state_object(state, |root| {
                if let Some(Value::Array(effects)) = model::field_mut(root, "effects")
                    && let Some(stored) = effects
                        .iter_mut()
                        .find(|stored| model::string_eq(stored, "id", &effect_id))
                {
                    set(stored, "active", Value::Bool(active));
                }
            });
            super::setup::add_setup_log(
                state,
                context,
                "correction",
                "Ручная правка эффекта",
                &format!("{kind}. Причина: {reason}"),
                None,
                true,
            );
            commit(state, &record);
            Ok(())
        }
        "clear-winner" => {
            model::with_state_object(state, |root| {
                set(root, "winner", Value::Null);
                set(root, "reviewOpen", Value::Bool(false));
                set(root, "publicRevealed", Value::Bool(false));
            });
            let phase = if model::day_number(state) > 0 {
                "day"
            } else {
                "night"
            };
            model::set_text(state, "phase", phase);
            super::setup::add_setup_log(
                state,
                context,
                "correction",
                "Результат партии сброшен",
                &format!("Причина: {reason}"),
                None,
                true,
            );
            commit(state, &record);
            Ok(())
        }
        _ => Err(CorrectionProblem::new("error.5", "Неизвестный тип правки.")),
    }
}

/// The current play moment: the day while it is day, the night otherwise.
pub fn current_at(state: &State) -> (&'static str, u32) {
    if model::phase(state) == "day" {
        let number = model::day_number(state)
            .max(model::night_number(state))
            .max(1);
        ("day", number)
    } else {
        ("night", model::night_number(state).max(1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::{Inputs, apply};
    use crate::state::text;
    use crate::tb::model::key;
    use crate::tb::setup::tests_support::game;
    use grimoria_wire::Value;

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

    fn correction_state() -> State {
        let mut state = game(5, &["chef", "empath", "monk", "soldier", "imp"]);
        model::with_state_object(&mut state, |root| {
            set(root, "corrections", Value::Array(Vec::new()));
            set(
                root,
                "day",
                object(vec![
                    ("number", Value::Number(2.0)),
                    ("ended", Value::Bool(false)),
                    ("open", Value::Bool(true)),
                    ("nominations", Value::Array(Vec::new())),
                    ("execution", Value::Null),
                ]),
            );
            set(
                root,
                "night",
                object(vec![
                    ("number", Value::Number(2.0)),
                    ("queue", Value::Array(Vec::new())),
                ]),
            );
        });
        model::set_text(&mut state, "phase", "day");
        state
    }

    #[test]
    fn manual_correction_marks_a_player_dead_and_records_the_reason() {
        let mut state = correction_state();
        let result = run(
            &mut state,
            r#"{"id":"corr-1","type":"manualCorrection","payload":{"change":{"kind":"alive","playerId":"1","value":false,"reason":"host saw the token"}}}"#,
        );
        assert_eq!(status(&result), "allowed");
        assert!(!model::is_alive(&state, &key("1")));
        assert_eq!(model::array(state.value(), "corrections").len(), 1);
        assert_eq!(
            model::get(model::player(&state, &key("1")).unwrap(), "deadAt")
                .and_then(|dead| model::string(dead, "cause")),
            Some(key("manual"))
        );
    }

    #[test]
    fn manual_correction_rejects_an_unknown_player_without_a_record() {
        let mut state = correction_state();
        let result = run(
            &mut state,
            r#"{"id":"corr-2","type":"manualCorrection","payload":{"change":{"kind":"alive","playerId":"9","value":false,"reason":"x"}}}"#,
        );
        assert_eq!(status(&result), "rejected");
        assert_eq!(error_code(&result), "error.1");
        assert!(model::array(state.value(), "corrections").is_empty());
    }

    #[test]
    fn manual_correction_rejects_an_unknown_role() {
        let mut state = correction_state();
        let result = run(
            &mut state,
            r#"{"id":"corr-3","type":"manualCorrection","payload":{"change":{"kind":"role","playerId":"1","value":"notarole","reason":"x"}}}"#,
        );
        assert_eq!(status(&result), "rejected");
        assert_eq!(error_code(&result), "error.2");
    }

    #[test]
    fn manual_correction_clears_a_winner_and_returns_to_play() {
        let mut state = correction_state();
        model::with_state_object(&mut state, |root| {
            set(root, "winner", object(vec![("team", text_value("evil"))]));
            set(root, "reviewOpen", Value::Bool(true));
        });
        model::set_text(&mut state, "phase", "over");
        let result = run(
            &mut state,
            r#"{"id":"corr-4","type":"manualCorrection","payload":{"change":{"kind":"clear-winner","reason":"misread the finale"}}}"#,
        );
        assert_eq!(status(&result), "allowed", "{}", result.to_wire());
        assert!(matches!(state.get("winner"), Some(Value::Null)));
        assert_eq!(model::phase(&state), "day");
    }
}
