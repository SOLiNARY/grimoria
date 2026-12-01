//! Trouble Brewing night queue construction.
//!
//! The queue is the official nightsheet filtered to the seats in play. Step
//! completion and ability resolution are added by the character migration; the
//! queue itself is the host's ordered wake list.

use grimoria_wire::{Value, Wtf16};

use crate::kernel::ExecutionContext;
use crate::state::State;

use super::model::{self, object, set, text_value};
use super::roles::{self, Team};
use super::setup::add_setup_log;

fn make_system_step(night: u32, index: usize, system: &str) -> Value {
    let info_kind = match system {
        "minioninfo" => "minion-info",
        "demoninfo" => "demon-info",
        "demonchange" => "note",
        _ => "none",
    };
    object(vec![
        ("key", text_value(&format!("n{night}-{index}-{system}-all"))),
        ("kind", text_value("system")),
        ("system", text_value(system)),
        ("roleId", Value::Null),
        ("actorId", Value::Null),
        ("actorIds", Value::Array(Vec::new())),
        ("order", Value::Number(index as f64)),
        ("targetMode", text_value("none")),
        ("infoKind", text_value(info_kind)),
        ("targetIds", Value::Array(Vec::new())),
        ("given", Value::Null),
        ("result", Value::Null),
        ("note", Value::Null),
        ("pending", Value::Null),
        ("done", Value::Bool(false)),
        ("skipped", Value::Bool(false)),
        ("completedAt", Value::Null),
    ])
}

fn make_role_step(
    state: &State,
    night: u32,
    index: usize,
    role_id: &str,
    actor: &Wtf16,
    info_kind: &str,
    target_mode: &str,
) -> Value {
    let actor_name = model::name_value(state, actor);
    object(vec![
        (
            "key",
            text_value(&format!(
                "n{night}-{index}-{role_id}-{}",
                actor.to_utf8().unwrap_or_default()
            )),
        ),
        ("kind", text_value("role")),
        ("roleId", text_value(role_id)),
        ("actorId", Value::String(actor.clone())),
        ("actorName", Value::String(actor_name)),
        ("actorAlive", Value::Bool(model::is_alive(state, actor))),
        ("order", Value::Number(index as f64)),
        ("targetMode", text_value(target_mode)),
        ("infoKind", text_value(info_kind)),
        ("targetIds", Value::Array(Vec::new())),
        ("redirectId", Value::Null),
        ("registrations", Value::Object(Vec::new())),
        ("given", Value::Null),
        ("result", Value::Null),
        ("note", Value::Null),
        ("pending", Value::Null),
        ("done", Value::Bool(false)),
        ("skipped", Value::Bool(false)),
        ("completedAt", Value::Null),
    ])
}

fn role_step_spec(role_id: &str) -> (&'static str, &'static str) {
    match role_id {
        "washerwoman" | "librarian" | "investigator" => ("one-of-two", "none"),
        "chef" | "empath" => ("number", "none"),
        "fortuneteller" => ("yes-no", "two"),
        "undertaker" => ("character", "none"),
        "ravenkeeper" => ("character", "one-any"),
        "monk" => ("none", "one-other"),
        "butler" => ("none", "one-other"),
        "poisoner" => ("none", "one-any"),
        "imp" => ("none", "one-any"),
        "spy" => ("grimoire", "none"),
        "scarletwoman" => ("none", "none"),
        _ => ("none", "none"),
    }
}

fn living_with_role(state: &State, role_id: &str) -> Option<Wtf16> {
    model::first_actor(state, role_id)
}

/// Builds the queue for the current night number.
pub fn build_queue(state: &State) -> Vec<Value> {
    let night = model::night_number(state).max(1);
    let first = night == 1;
    let sequence: &[&str] = if first {
        &roles::FIRST_NIGHT
    } else {
        &roles::OTHER_NIGHT
    };
    let size = model::order(state).len();
    let living = model::living_ids(state);
    let mut steps = Vec::new();
    for (index, role_id) in sequence.iter().enumerate() {
        // The Scarlet Woman is passive; her succession resolves when the Demon
        // dies, not as a nightly wake. The TypeScript queue omits this entry.
        if *role_id == "scarletwoman" {
            continue;
        }
        if *role_id == "minioninfo" {
            if !first || size < 7 {
                continue;
            }
            let minions: Vec<Wtf16> = living
                .iter()
                .filter(|id| {
                    model::player_role(state, id)
                        .as_deref()
                        .and_then(roles::team_of)
                        == Some(Team::Minion)
                })
                .cloned()
                .collect();
            let demon = living.iter().find(|id| {
                model::player_role(state, id)
                    .as_deref()
                    .and_then(roles::team_of)
                    == Some(Team::Demon)
            });
            if minions.is_empty() || demon.is_none() {
                continue;
            }
            let mut step = make_system_step(night, index, "minioninfo");
            set(
                &mut step,
                "actorIds",
                Value::Array(minions.into_iter().map(Value::String).collect()),
            );
            set(
                &mut step,
                "demonId",
                demon.map_or(Value::Null, |id| Value::String(id.clone())),
            );
            steps.push(step);
            continue;
        }
        if *role_id == "demoninfo" {
            if !first || size < 7 {
                continue;
            }
            let demon = living.iter().find(|id| {
                model::player_role(state, id)
                    .as_deref()
                    .and_then(roles::team_of)
                    == Some(Team::Demon)
            });
            let Some(demon) = demon else {
                continue;
            };
            let mut step = make_system_step(night, index, "demoninfo");
            set(
                &mut step,
                "actorIds",
                Value::Array(vec![Value::String(demon.clone())]),
            );
            set(&mut step, "demonId", Value::String(demon.clone()));
            set(
                &mut step,
                "bluffs",
                model::get(state.value(), "bluffs")
                    .cloned()
                    .unwrap_or(Value::Array(Vec::new())),
            );
            steps.push(step);
            continue;
        }
        if *role_id == "undertaker" && model::execution_death(state, night - 1).is_none() {
            continue;
        }
        if *role_id == "ravenkeeper" {
            let died_tonight = model::ordered(state)
                .into_iter()
                .find(|(_, player)| {
                    model::effective_role(player).as_deref() == Some("ravenkeeper")
                        && !model::boolean(player, "alive").unwrap_or(false)
                        && model::get(player, "deadAt").is_some_and(|dead_at| {
                            model::string_eq(dead_at, "phase", "night")
                                && model::integer(dead_at, "number") == Some(night)
                        })
                })
                .map(|(id, _)| id);
            if let Some(actor) = died_tonight {
                let mut step =
                    make_role_step(state, night, index, role_id, &actor, "character", "one-any");
                set(&mut step, "actorAlive", Value::Bool(false));
                set(&mut step, "deadTonight", Value::Bool(true));
                steps.push(step);
            }
            continue;
        }
        let Some(actor) = living_with_role(state, role_id) else {
            continue;
        };
        let (info_kind, target_mode) = role_step_spec(role_id);
        let mut step = make_role_step(state, night, index, role_id, &actor, info_kind, target_mode);
        if *role_id == "undertaker" {
            let latest = model::array(state.value(), "executions").last().cloned();
            let death = latest.as_ref().and_then(|execution| {
                let id = model::string(execution, "deathId")?;
                model::array(state.value(), "deaths")
                    .iter()
                    .find(|death| model::string(death, "id").as_ref() == Some(&id))
            });
            if let Some(death) = death {
                set(
                    &mut step,
                    "executedId",
                    Value::String(model::string(death, "playerId").unwrap_or_default()),
                );
                set(
                    &mut step,
                    "executedRoleId",
                    model::string(death, "roleId").map_or(Value::Null, Value::String),
                );
            }
        }
        steps.push(step);
    }
    steps
}

pub fn insert_demon_change_night(state: &mut State, context: &mut ExecutionContext) {
    let night = model::night_number(state).max(1);
    let key = format!("n{night}-3.5-demonchange-all");
    if night_queue(state)
        .iter()
        .any(|step| model::string_eq(step, "key", &key))
    {
        return;
    }
    let step = object(vec![
        ("key", text_value(&key)),
        ("kind", text_value("system")),
        ("system", text_value("demonchange")),
        ("roleId", Value::Null),
        ("actorId", Value::Null),
        ("actorIds", Value::Array(Vec::new())),
        ("order", Value::Number(3.5)),
        ("targetMode", text_value("none")),
        ("infoKind", text_value("note")),
        ("targetIds", Value::Array(Vec::new())),
        ("given", Value::Null),
        ("result", Value::Null),
        (
            "note",
            text_value(
                "Демон сменился. Разбудите нового Демона и покажите жетон Чёрта. Новый Демон не действует этой ночью повторно.",
            ),
        ),
        ("pending", Value::Null),
        ("done", Value::Bool(false)),
        ("skipped", Value::Bool(false)),
        ("completedAt", Value::Null),
        ("noteKey", text_value("note.demonChanged")),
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
    let _ = context;
}

pub fn insert_death_step(state: &mut State, role_id: &str, actor: &Wtf16) {
    if night_queue(state).iter().any(|step| {
        model::string_eq(step, "roleId", role_id)
            && model::string(step, "actorId").as_ref() == Some(actor)
    }) {
        return;
    }
    let Some(index) = roles::OTHER_NIGHT.iter().position(|role| *role == role_id) else {
        return;
    };
    let night = model::night_number(state).max(1);
    let (info_kind, target_mode) = role_step_spec(role_id);
    let mut step = make_role_step(state, night, index, role_id, actor, info_kind, target_mode);
    set(&mut step, "deadTonight", Value::Bool(true));
    let order = index as f64;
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
                        .is_some_and(|value| value > order)
                })
                .unwrap_or(queue.len());
            queue.insert(at, step);
        }
    });
}

/// Begins the current night and stores its queue.
pub fn start_night(state: &mut State, context: &mut ExecutionContext) -> Result<(), String> {
    if model::phase(state) == "night" && !night_queue(state).is_empty() {
        return Ok(());
    }
    if model::setup_roles(state).is_empty() {
        return Err("Сначала раздайте роли.".to_string());
    }
    if model::ordered(state)
        .iter()
        .any(|(_, player)| model::role_of(player).is_none())
    {
        return Err("Раздайте роли всем игрокам.".to_string());
    }
    model::set_text(state, "phase", "night");
    let night = model::night_number(state).max(1);
    model::with_state_object(state, |root| {
        let night_value = super::model::field_mut(root, "night").expect("night exists");
        set(night_value, "number", Value::Number(f64::from(night)));
        set(night_value, "demonChanged", Value::Bool(false));
        set(night_value, "currentIndex", Value::Number(0.0));
    });
    let queue = build_queue(state);
    model::with_state_object(state, |root| {
        let night_value = super::model::field_mut(root, "night").expect("night exists");
        set(night_value, "queue", Value::Array(queue));
    });
    super::model::with_state_object(state, |root| {
        if let Some(day) = super::model::field_mut(root, "day") {
            set(day, "number", Value::Number(f64::from(night)));
        }
        if let Some(setup) = super::model::field_mut(root, "setup") {
            set(setup, "ready", Value::Bool(true));
        }
    });
    add_setup_log(
        state,
        context,
        "phase",
        &format!("Ночь {night}"),
        "Разбудите роли по порядку. Не называйте роли вслух.",
        None,
        false,
    );
    Ok(())
}

pub fn night_queue(state: &State) -> Vec<Value> {
    model::get(state.value(), "night")
        .map(|night| model::array(night, "queue").to_vec())
        .unwrap_or_default()
}

pub fn current_step(state: &State) -> Option<Value> {
    night_queue(state).into_iter().find(|step| {
        !model::boolean(step, "done").unwrap_or(false)
            && !model::boolean(step, "skipped").unwrap_or(false)
    })
}

/// One completion failure: a rejection or a required Storyteller choice.
#[derive(Clone, Debug)]
pub enum StepProblem {
    Rejected {
        error_code: &'static str,
        reason: String,
    },
    Choice {
        choice: Value,
        reason: String,
        error_code: Option<&'static str>,
    },
}

impl StepProblem {
    fn rejected(error_code: &'static str, reason: impl Into<String>) -> Self {
        Self::Rejected {
            error_code,
            reason: reason.into(),
        }
    }
}

fn step_index(state: &State, key: &str) -> Option<usize> {
    night_queue(state)
        .iter()
        .position(|step| model::string_eq(step, "key", key))
}

#[allow(clippy::too_many_arguments)]
fn add_effect(
    state: &mut State,
    context: &mut ExecutionContext,
    kind: &str,
    source: &Wtf16,
    target: &Wtf16,
    expires_phase: &str,
    expires_number: u32,
    replace: bool,
) {
    let number = model::night_number(state).max(1);
    if replace {
        model::with_state_object(state, |root| {
            if let Some(effects) = model::array_mut(root, "effects") {
                for effect in effects.iter_mut() {
                    if model::string_eq(effect, "kind", kind)
                        && model::string(effect, "sourceId").as_ref() == Some(source)
                    {
                        model::set(effect, "active", Value::Bool(false));
                    }
                }
            }
        });
    }
    let count = model::array(state.value(), "effects").len();
    let effect = object(vec![
        (
            "id",
            text_value(&format!("eff-{}-{}", count + 1, context.next_id_suffix(4))),
        ),
        ("kind", text_value(kind)),
        ("sourceId", Value::String(source.clone())),
        ("targetId", Value::String(target.clone())),
        (
            "start",
            object(vec![
                ("phase", text_value("night")),
                ("number", Value::Number(f64::from(number))),
            ]),
        ),
        (
            "expires",
            object(vec![
                ("phase", text_value(expires_phase)),
                ("number", Value::Number(f64::from(expires_number))),
            ]),
        ),
        ("active", Value::Bool(true)),
    ]);
    model::with_state_object(state, |root| model::push(root, "effects", effect));
}

fn parse_id(value: Option<&Value>) -> Option<Wtf16> {
    match value {
        Some(Value::String(value)) => Some(value.clone()),
        _ => None,
    }
}

fn parse_ids(value: Option<&Value>) -> Vec<Wtf16> {
    match value {
        Some(Value::Array(values)) => values
            .iter()
            .filter_map(|value| match value {
                Value::String(value) => Some(value.clone()),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn parse_registrations(value: Option<&Value>) -> super::registration::Registrations {
    crate::state::entries(value.unwrap_or(&Value::Null))
        .map(|fields| {
            fields
                .iter()
                .filter_map(|(id, value)| match value {
                    Value::String(value) => value.to_utf8().ok().map(|value| (id.clone(), value)),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Completes one step from the host's options.
pub fn complete_step(
    state: &mut State,
    context: &mut ExecutionContext,
    key: &str,
    options: &Value,
) -> Result<Value, StepProblem> {
    let index = step_index(state, key)
        .ok_or_else(|| StepProblem::rejected("error.36", "Шаг не найден."))?;
    let step = night_queue(state)[index].clone();
    if model::boolean(&step, "done").unwrap_or(false) {
        return Err(StepProblem::rejected("error.46", "Шаг уже выполнен."));
    }
    let role = model::string(&step, "roleId").and_then(|value| value.to_utf8().ok());
    let actor = model::string(&step, "actorId");
    let targets = parse_ids(model::get(options, "targetIds"));
    let given = model::get(options, "given").cloned();
    let registrations = parse_registrations(model::get(options, "registrations"));
    let redirect = parse_id(model::get(options, "redirectId"));

    if model::string_eq(&step, "kind", "system") {
        let system = model::string(&step, "system")
            .and_then(|value| value.to_utf8().ok())
            .unwrap_or_default();
        let given = if system == "minioninfo" {
            object(vec![
                ("kind", text_value("minion-info")),
                (
                    "demonId",
                    model::get(&step, "demonId").cloned().unwrap_or(Value::Null),
                ),
                (
                    "actorIds",
                    model::get(&step, "actorIds")
                        .cloned()
                        .unwrap_or(Value::Array(Vec::new())),
                ),
            ])
        } else if system == "demoninfo" {
            object(vec![
                ("kind", text_value("demon-info")),
                (
                    "bluffs",
                    model::get(&step, "bluffs")
                        .cloned()
                        .unwrap_or(Value::Array(Vec::new())),
                ),
                ("lunaticId", Value::Null),
                (
                    "actorIds",
                    model::get(&step, "actorIds")
                        .cloned()
                        .unwrap_or(Value::Array(Vec::new())),
                ),
            ])
        } else {
            object(vec![
                ("kind", text_value("note")),
                (
                    "text",
                    model::get(&step, "note")
                        .filter(|note| !matches!(note, Value::Null))
                        .cloned()
                        .unwrap_or_else(|| text_value("Шаг выполнен.")),
                ),
            ])
        };
        let completed = mark_step(state, context, key, &targets, Some(given), None, false)
            .ok_or_else(|| StepProblem::rejected("error.36", "Шаг не найден."))?;
        let (title, detail) = if system == "minioninfo" {
            (
                "Знакомство Приспешников",
                "Информация показана.".to_string(),
            )
        } else if system == "demonchange" {
            (
                "Смена Демона",
                model::string(&step, "note")
                    .and_then(|note| note.to_utf8().ok())
                    .unwrap_or_default(),
            )
        } else {
            ("Знакомство Демона", "Информация показана.".to_string())
        };
        add_setup_log(state, context, "night", title, &detail, None, true);
        return Ok(completed);
    }

    let mode = model::string(&step, "targetMode")
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    match mode.as_str() {
        "one-any" | "one-other" => {
            if targets.len() != 1 {
                return Err(StepProblem::rejected("error.39", "Выберите одну цель."));
            }
            if mode == "one-other" && Some(&targets[0]) == actor.as_ref() {
                return Err(StepProblem::rejected("error.40", "Нельзя выбрать себя."));
            }
        }
        "two" => {
            if targets.len() != 2 || targets[0] == targets[1] {
                return Err(StepProblem::rejected(
                    "error.41",
                    "Выберите двух разных игроков.",
                ));
            }
        }
        _ => {
            if !targets.is_empty() {
                return Err(StepProblem::rejected("error.39", "Шаг не берёт цель."));
            }
        }
    }
    for target in &targets {
        if model::player(state, target).is_none() {
            return Err(StepProblem::rejected("error.31", "Цель не найдена."));
        }
    }

    let info = super::information::info_for_step(state, &step, &targets, &registrations);
    let strict_pair = crate::rulesets::validates_one_of_two_answer(context.ruleset);
    if strict_pair
        && given.as_ref().is_some_and(|given| {
            model::string(given, "kind")
                .and_then(|value| value.to_utf8().ok())
                .as_deref()
                == Some("one-of-two")
                && !matches!(model::get(given, "zero"), Some(Value::Bool(true)))
                && !matches!(model::get(given, "pair"), Some(Value::Array(pair)) if pair.len() == 2)
        })
    {
        return Err(StepProblem::Choice {
            choice: object(vec![
                ("kind", text_value("info")),
                ("options", Value::Array(info.options())),
                ("context", info.to_value()),
            ]),
            reason: "Выберите один из предложенных вариантов.".to_string(),
            error_code: Some("error.66"),
        });
    }
    if info.needs_choice() {
        let accepted = given.as_ref().and_then(|given| {
            super::information::accept_given(&info, Some(given), strict_pair).ok()
        });
        if accepted.is_none() {
            let reason = if given.is_some() {
                "Выберите один из предложенных вариантов."
            } else {
                "Требуется решение ведущего."
            };
            return Err(StepProblem::Choice {
                choice: object(vec![
                    ("kind", text_value("info")),
                    ("options", Value::Array(info.options())),
                    ("context", info.to_value()),
                ]),
                reason: reason.to_string(),
                error_code: given.as_ref().map(|_| "error.66"),
            });
        }
    }

    let pending = None;
    let result = info.to_value();
    if let (Some(role), Some(actor)) = (role.as_deref(), actor.as_ref()) {
        match role {
            "poisoner" => {
                if !crate::effects::is_impaired(state, actor, crate::effects::state_at(state))
                    && let Some(target) = targets.first()
                {
                    add_effect(
                        state,
                        context,
                        "poison",
                        actor,
                        target,
                        "night",
                        model::night_number(state).max(1) + 1,
                        true,
                    );
                }
            }
            "monk" => {
                if !crate::effects::is_impaired(state, actor, crate::effects::state_at(state))
                    && let Some(target) = targets.first()
                {
                    add_effect(
                        state,
                        context,
                        "protected",
                        actor,
                        target,
                        "day",
                        model::night_number(state).max(1),
                        true,
                    );
                }
            }
            "butler" => {
                if let Some(target) = targets.first() {
                    model::with_player(state, actor, |player| {
                        model::set(player, "butlerMasterId", Value::String(target.clone()));
                    });
                    if !crate::effects::is_impaired(state, actor, crate::effects::state_at(state)) {
                        add_effect(
                            state,
                            context,
                            "butler",
                            actor,
                            target,
                            "night",
                            model::night_number(state).max(1) + 1,
                            false,
                        );
                    }
                }
            }
            "imp" => {
                if let Some(target) = targets.first() {
                    let attack = match super::death::resolve_attack(
                        state,
                        context,
                        actor,
                        target,
                        redirect.as_ref(),
                    ) {
                        super::death::Attack::NoDeath(reason) => {
                            let attack = object(vec![
                                ("noDeath", Value::Bool(true)),
                                ("reason", text_value(&reason)),
                            ]);
                            (attack, reason, "prevented", None, None)
                        }
                        super::death::Attack::NeedsRedirect(options) => {
                            let reason = "Выберите, умирает Мэр, кто-то вместо него или никто.";
                            return Err(StepProblem::Choice {
                                choice: object(vec![
                                    ("kind", text_value("redirect")),
                                    ("options", Value::Array(options.clone())),
                                    (
                                        "context",
                                        object(vec![
                                            ("ok", Value::Bool(false)),
                                            ("needsRedirect", Value::Bool(true)),
                                            ("options", Value::Array(options)),
                                            ("errorCode", text_value("error.43")),
                                            ("error", text_value(reason)),
                                        ]),
                                    ),
                                ]),
                                reason: reason.to_string(),
                                error_code: Some("error.43"),
                            });
                        }
                        super::death::Attack::Death {
                            player_id,
                            death,
                            inheritance,
                            redirected,
                            was_demon,
                            living_before: _,
                        } => {
                            let (pending, inheritance_value) = match inheritance {
                                super::death::Inheritance::None => (
                                    None,
                                    if redirected {
                                        object(vec![("inherited", Value::Bool(false))])
                                    } else {
                                        Value::Null
                                    },
                                ),
                                super::death::Inheritance::Inherited { heir, via } => (
                                    None,
                                    object(vec![
                                        ("inherited", Value::Bool(true)),
                                        ("playerId", Value::String(heir)),
                                        ("via", text_value(via)),
                                    ]),
                                ),
                                super::death::Inheritance::Pending(options) => {
                                    let pending = object(vec![
                                        ("kind", text_value("demon-inheritance")),
                                        ("options", Value::Array(options.clone())),
                                    ]);
                                    (
                                        Some(pending.clone()),
                                        object(vec![
                                            ("inherited", Value::Bool(false)),
                                            ("pendingInheritance", pending),
                                        ]),
                                    )
                                }
                            };
                            let name = model::name_of(state, &player_id);
                            let attack = object(vec![
                                ("noDeath", Value::Bool(false)),
                                ("deathId", Value::String(player_id)),
                                ("redirected", Value::Bool(redirected)),
                                ("wasDemon", Value::Bool(was_demon)),
                                ("inheritance", inheritance_value),
                                ("pendingInheritance", pending.clone().unwrap_or(Value::Null)),
                            ]);
                            (
                                attack,
                                format!("Погиб: {name}."),
                                "death",
                                Some(death),
                                pending,
                            )
                        }
                    };
                    let (attack, note, consequence, _death, pending) = attack;
                    let completed = mark_step(state, context, key, &[], None, pending, false)
                        .ok_or_else(|| StepProblem::rejected("error.36", "Шаг не найден."))?;
                    let mut fields = vec![("result", attack.clone()), ("note", text_value(&note))];
                    if consequence == "death" {
                        fields.push(("noteKey", text_value("note.impKilled")));
                        fields.push((
                            "noteVars",
                            object(vec![(
                                "name",
                                Value::String(
                                    targets
                                        .first()
                                        .map(|id| model::name_value(state, id))
                                        .unwrap_or_default(),
                                ),
                            )]),
                        ));
                    }
                    update_step_fields(state, key, fields);
                    if let Some(redirect_id) = redirect.as_ref() {
                        let detail = if consequence == "prevented" {
                            note.clone()
                        } else if redirect_id.to_utf8().as_deref() == Ok("none") {
                            "Никто не погибает.".to_string()
                        } else {
                            format!("Погибает: {}", model::name_of(state, redirect_id))
                        };
                        let choice = object(vec![
                            (
                                "id",
                                text_value(&format!(
                                    "log-{}-{}",
                                    model::log_count(state) + 1,
                                    context.next_id_suffix(5)
                                )),
                            ),
                            ("at", Value::String(context.at.clone())),
                            (
                                "phase",
                                text_value(&format!("Ночь {}", model::night_number(state).max(1))),
                            ),
                            ("kind", text_value("choice")),
                            (
                                "title",
                                text_value(
                                    "Смертельная атака на Мэра: ведущий выбирает, кто умирает вместо него, или что не умирает никто.",
                                ),
                            ),
                            ("detail", text_value(&detail)),
                            ("playerId", Value::String(actor.clone())),
                            ("secret", Value::Bool(true)),
                            ("case", text_value("mayor-redirect")),
                        ]);
                        model::add_log(state, choice);
                    }
                    let mut log_fields = vec![
                        (
                            "id",
                            text_value(&format!(
                                "log-{}-{}",
                                model::log_count(state) + 1,
                                context.next_id_suffix(5)
                            )),
                        ),
                        ("at", Value::String(context.at.clone())),
                        (
                            "phase",
                            text_value(&format!("Ночь {}", model::night_number(state).max(1))),
                        ),
                        ("kind", text_value("night")),
                        ("title", text_value("Имп атакует")),
                        ("detail", text_value(&note)),
                        ("playerId", Value::Null),
                        ("secret", Value::Bool(true)),
                    ];
                    if consequence == "prevented" {
                        log_fields.push(("consequence", text_value("prevented")));
                    }
                    let log = object(log_fields);
                    model::add_log(state, log);
                    prune_dead_steps(state, context);
                    super::death::check_win(state, false, context);
                    let index = step_index(state, key)
                        .ok_or_else(|| StepProblem::rejected("error.36", "Шаг не найден."))?;
                    let _ = completed;
                    return Ok(night_queue(state)[index].clone());
                }
            }
            _ => {}
        }
    }

    let accepted = given
        .as_ref()
        .and_then(|value| {
            super::information::accept_given(
                &info,
                Some(value),
                crate::rulesets::validates_one_of_two_answer(context.ruleset),
            )
            .ok()
        })
        .or_else(|| {
            if info.needs_choice() || matches!(info, super::information::Info::None) {
                None
            } else {
                Some(result.clone())
            }
        });
    let completed = mark_step(
        state,
        context,
        key,
        &targets,
        accepted.clone(),
        pending,
        true,
    );
    let mut completed =
        completed.ok_or_else(|| StepProblem::rejected("error.36", "Шаг не найден."))?;
    if let Some(role) = model::string(&completed, "roleId").and_then(|value| value.to_utf8().ok()) {
        let impaired = actor.as_ref().is_some_and(|id| {
            crate::effects::is_impaired(state, id, crate::effects::state_at(state))
        });
        let target_name = targets
            .first()
            .map(|id| model::name_of(state, id))
            .unwrap_or_default();
        let target_value = targets
            .first()
            .map(|id| model::name_value(state, id))
            .unwrap_or_default();
        let (note_key, note_text, note_vars) = match role.as_str() {
            "poisoner" => (
                Some("note.poisoned"),
                format!("Отравлен: {target_name}."),
                object(vec![("name", Value::String(target_value.clone()))]),
            ),
            "monk" if !impaired => (
                Some("note.protected"),
                format!("Защищён этой ночью: {target_name}."),
                object(vec![("name", Value::String(target_value.clone()))]),
            ),
            "butler" if !targets.is_empty() => (
                Some("note.butlerMaster"),
                format!("Завтра голосует только вместе с: {target_name}."),
                object(vec![("name", Value::String(target_value.clone()))]),
            ),
            "imp" => (
                Some("note.impKilled"),
                format!("Погиб: {target_name}."),
                object(vec![("name", Value::String(target_value.clone()))]),
            ),
            _ => (
                Some("note.finished"),
                model::string(&completed, "note")
                    .and_then(|value| value.to_utf8().ok())
                    .unwrap_or_else(|| "Шаг выполнен.".to_string()),
                Value::Null,
            ),
        };
        let mut fields = vec![("note", text_value(&note_text))];
        if note_key == Some("note.finished") {
            fields.push(("impaired", Value::Bool(impaired)));
            fields.push(("noteKey", note_key.map_or(Value::Null, text_value)));
            fields.push(("noteVars", note_vars.clone()));
        } else {
            fields.push(("noteKey", note_key.map_or(Value::Null, text_value)));
            fields.push(("noteVars", note_vars.clone()));
            fields.push(("impaired", Value::Bool(impaired)));
        }
        update_step_fields(state, key, fields);
        night_log(
            state,
            context,
            roles::label_ru(&role),
            &note_text,
            &role,
            note_key,
            note_vars,
        );
    }
    if info.needs_choice() {
        let answer = accepted.as_ref().unwrap_or(&result);
        choice_log(
            state,
            context,
            actor.as_ref(),
            &super::information::describe_value(state, answer),
            matches!(
                info,
                super::information::Info::Number { impaired: true, .. }
                    | super::information::Info::YesNo { impaired: true, .. }
                    | super::information::Info::Prepared { impaired: true, .. }
                    | super::information::Info::Character { impaired: true, .. }
            ),
        );
    }
    prune_dead_steps(state, context);
    if let Some(index) = step_index(state, key) {
        completed = night_queue(state)[index].clone();
    }
    super::death::check_win(state, false, context);
    Ok(completed)
}

pub(crate) fn update_step_fields(state: &mut State, key: &str, fields: Vec<(&str, Value)>) {
    model::with_state_object(state, |root| {
        if let Some(night) = model::field_mut(root, "night")
            && let Some(queue) = model::array_mut(night, "queue")
            && let Some(step) = queue
                .iter_mut()
                .find(|step| model::string_eq(step, "key", key))
        {
            for (name, value) in fields {
                model::set(step, name, value);
            }
        }
    });
}

fn night_log(
    state: &mut State,
    context: &mut ExecutionContext,
    title: &str,
    detail: &str,
    role_id: &str,
    note_key: Option<&str>,
    note_vars: Value,
) {
    let phase = format!("Ночь {}", model::night_number(state).max(1));
    let count = model::log_count(state);
    let mut fields = vec![
        (
            "id",
            text_value(&format!("log-{}-{}", count + 1, context.next_id_suffix(5))),
        ),
        ("at", Value::String(context.at.clone())),
        ("phase", text_value(&phase)),
        ("kind", text_value("night")),
        ("title", text_value(title)),
        ("detail", text_value(detail)),
        ("playerId", Value::Null),
        ("secret", Value::Bool(true)),
        ("roleId", text_value(role_id)),
        ("phaseCode", text_value("night")),
        (
            "phaseNumber",
            Value::Number(f64::from(model::night_number(state).max(1))),
        ),
    ];
    if let Some(note_key) = note_key {
        fields.push(("noteKey", text_value(note_key)));
        fields.push(("noteVars", note_vars));
    }
    model::add_log(state, object(fields));
}

fn choice_log(
    state: &mut State,
    context: &mut ExecutionContext,
    actor: Option<&Wtf16>,
    detail: &str,
    false_information: bool,
) {
    let phase = format!("Ночь {}", model::night_number(state).max(1));
    let count = model::log_count(state);
    let mut fields = vec![
        (
            "id",
            text_value(&format!("log-{}-{}", count + 1, context.next_id_suffix(5))),
        ),
        ("at", Value::String(context.at.clone())),
        ("phase", text_value(&phase)),
        ("kind", text_value("choice")),
        (
            "title",
            text_value(if false_information {
                "Способность даёт ложную информацию (Вортокс, отравление или опьянение): ведущий выбирает, что именно услышит игрок."
            } else {
                "Ответ зависит от того, как регистрируются Шпион или Отшельник: ведущий выбирает один из законных вариантов."
            }),
        ),
        ("detail", text_value(detail)),
        (
            "playerId",
            actor.map_or(Value::Null, |id| Value::String(id.clone())),
        ),
        ("secret", Value::Bool(true)),
        (
            "case",
            text_value(if false_information {
                "false-information"
            } else {
                "registration-ambiguity"
            }),
        ),
    ];
    if actor.is_none() {
        fields.retain(|(name, _)| *name != "playerId");
    }
    model::add_log(state, object(fields));
}

fn mark_step(
    state: &mut State,
    context: &mut ExecutionContext,
    key: &str,
    targets: &[Wtf16],
    given: Option<Value>,
    pending: Option<Value>,
    default_note: bool,
) -> Option<Value> {
    let mut completed = None;
    model::with_state_object(state, |root| {
        let Some(night) = model::field_mut(root, "night") else {
            return;
        };
        let Some(queue) = model::array_mut(night, "queue") else {
            return;
        };
        let Some(step) = queue
            .iter_mut()
            .find(|step| model::string_eq(step, "key", key))
        else {
            return;
        };
        model::set(
            step,
            "targetIds",
            Value::Array(targets.iter().cloned().map(Value::String).collect()),
        );
        model::set(step, "given", given.clone().unwrap_or(Value::Null));
        model::set(step, "pending", pending.clone().unwrap_or(Value::Null));
        model::set(step, "done", Value::Bool(true));
        model::set(step, "completedAt", Value::String(context.at.clone()));
        if default_note && matches!(model::get(step, "note"), None | Some(Value::Null)) {
            model::set(step, "note", text_value("Шаг выполнен."));
        }
        completed = Some(step.clone());
    });
    completed
}

pub fn prune_dead_steps(state: &mut State, context: &mut ExecutionContext) {
    let death_triggered = [
        "ravenkeeper",
        "grandmother",
        "moonchild",
        "barber",
        "sweetheart",
        "sage",
        "klutz",
    ];
    let candidates: Vec<(String, Option<String>, Wtf16)> = night_queue(state)
        .into_iter()
        .filter(|step| !model::boolean(step, "done").unwrap_or(false))
        .filter(|step| !model::boolean(step, "skipped").unwrap_or(false))
        .filter_map(|step| {
            let actor = model::string(&step, "actorId")?;
            let role = model::string(&step, "roleId").and_then(|value| value.to_utf8().ok());
            if role
                .as_deref()
                .is_some_and(|role| death_triggered.contains(&role))
            {
                return None;
            }
            if model::is_alive(state, &actor) {
                return None;
            }
            let key = model::string(&step, "key")?.to_utf8().ok()?;
            Some((key, role, actor))
        })
        .collect();
    for (key, role, actor) in candidates {
        let name = model::name_of(state, &actor);
        update_step_fields(
            state,
            &key,
            vec![
                ("done", Value::Bool(true)),
                ("skipped", Value::Bool(true)),
                ("note", text_value("Игрок погиб до своего шага.")),
                ("noteKey", text_value("note.actorDied")),
                ("noteVars", Value::Null),
            ],
        );
        let label = role
            .as_deref()
            .map(super::roles::label_ru)
            .unwrap_or("система");
        let log = object(vec![
            (
                "id",
                text_value(&format!(
                    "log-{}-{}",
                    model::log_count(state) + 1,
                    context.next_id_suffix(5)
                )),
            ),
            ("at", Value::String(context.at.clone())),
            (
                "phase",
                text_value(&format!("Ночь {}", model::night_number(state).max(1))),
            ),
            ("kind", text_value("night")),
            ("title", text_value(&format!("Шаг пропущен: {label}"))),
            (
                "detail",
                text_value(&format!("{name} погиб до пробуждения.")),
            ),
            ("playerId", Value::Null),
            ("secret", Value::Bool(true)),
        ]);
        model::add_log(state, log);
    }
}

pub fn skip_step(
    state: &mut State,
    context: &mut ExecutionContext,
    key: &str,
    reason: &Wtf16,
    allow_living: bool,
) -> Result<Value, StepProblem> {
    let index = step_index(state, key)
        .ok_or_else(|| StepProblem::rejected("error.36", "Шаг не найден."))?;
    let step = night_queue(state)[index].clone();
    if model::boolean(&step, "done").unwrap_or(false) {
        return Err(StepProblem::rejected("error.46", "Шаг уже выполнен."));
    }
    if !allow_living
        && let Some(actor) = model::string(&step, "actorId")
        && model::is_alive(state, &actor)
    {
        return Err(StepProblem::rejected(
            "error.80",
            "Обязательный шаг живого игрока нельзя пропустить.",
        ));
    }
    let reason = reason
        .to_utf8()
        .map(|text| Wtf16::from_utf8(text.trim()))
        .unwrap_or_else(|_| reason.clone());
    let has_reason = !reason.as_code_units().is_empty();
    let mut skipped = None;
    model::with_state_object(state, |root| {
        if let Some(queue) = model::get(root, "night").and_then(|night| model::get(night, "queue"))
        {
            let _ = queue;
        }
        if let Some(night) = model::field_mut(root, "night")
            && let Some(queue) = model::array_mut(night, "queue")
            && let Some(step) = queue
                .iter_mut()
                .find(|step| model::string_eq(step, "key", key))
        {
            model::set(step, "skipped", Value::Bool(true));
            model::set(step, "done", Value::Bool(true));
            model::set(
                step,
                "note",
                text_value(&format!(
                    "Пропущено{}",
                    if has_reason {
                        format!(": {}", reason.to_utf8().unwrap_or_default())
                    } else {
                        String::new()
                    }
                )),
            );
            model::set(
                step,
                "noteKey",
                text_value(if has_reason {
                    "note.skipped"
                } else {
                    "note.skippedNone"
                }),
            );
            model::set(
                step,
                "noteVars",
                if has_reason {
                    object(vec![("reason", Value::String(reason.clone()))])
                } else {
                    Value::Null
                },
            );
            skipped = Some(step.clone());
        }
    });
    let Some(step) = skipped else {
        return Err(StepProblem::rejected("error.36", "Шаг не найден."));
    };
    let label = model::string(&step, "roleId")
        .or_else(|| model::string(&step, "system"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    if model::string_eq(&step, "roleId", "mathematician") {
        state.set("abnormal", Value::Array(Vec::new()));
    }
    let detail = if has_reason {
        format!("{label}: {}", reason.to_utf8().unwrap_or_default())
    } else {
        label
    };
    let log = object(vec![
        (
            "id",
            text_value(&format!(
                "log-{}-{}",
                model::log_count(state) + 1,
                context.next_id_suffix(5)
            )),
        ),
        ("at", Value::String(context.at.clone())),
        (
            "phase",
            text_value(&format!("Ночь {}", model::night_number(state).max(1))),
        ),
        ("kind", text_value("night")),
        ("title", text_value("Шаг пропущен")),
        ("detail", text_value(&detail)),
        ("playerId", Value::Null),
        ("secret", Value::Bool(true)),
    ]);
    model::add_log(state, log);
    prune_dead_steps(state, context);
    super::death::check_win(state, false, context);
    Ok(step)
}

pub fn end_night(state: &mut State, context: &mut ExecutionContext) -> Result<(), StepProblem> {
    let pending = night_queue(state).into_iter().any(|step| {
        model::get(&step, "pending").is_some_and(|pending| {
            !matches!(pending, Value::Null)
                && model::string_eq(pending, "kind", "demon-inheritance")
        })
    });
    if pending {
        return Err(StepProblem::rejected(
            "error.45",
            "Сначала выберите наследника Демона.",
        ));
    }
    let unfinished = night_queue(state)
        .into_iter()
        .filter(|step| {
            !model::boolean(step, "done").unwrap_or(false)
                && !model::boolean(step, "skipped").unwrap_or(false)
        })
        .count();
    if unfinished > 0 {
        return Err(StepProblem::Rejected {
            error_code: "",
            reason: format!("Остались ночные шаги: {unfinished}."),
        });
    }
    let night = model::night_number(state).max(1);
    let morning: Vec<Value> = model::array(state.value(), "deaths")
        .iter()
        .filter(|death| {
            model::string_eq(death, "phase", "night")
                && model::integer(death, "number") == Some(night)
        })
        .map(|death| {
            object(vec![(
                "playerId",
                model::get(death, "playerId")
                    .cloned()
                    .unwrap_or(Value::Null),
            )])
        })
        .collect();
    model::set_text(state, "phase", "day");
    model::with_state_object(state, |root| {
        if let Some(day) = model::field_mut(root, "day") {
            model::set(day, "number", Value::Number(f64::from(night)));
            model::set(day, "morning", Value::Array(morning.clone()));
            model::set(day, "nominations", Value::Array(Vec::new()));
            model::set(day, "activeNominationId", Value::Null);
            model::set(day, "execution", Value::Null);
            model::set(day, "ended", Value::Bool(false));
            model::set(day, "open", Value::Bool(false));
        }
    });
    let detail = if morning.is_empty() {
        "Ночью никто не погиб.".to_string()
    } else {
        let names: Vec<String> = morning
            .iter()
            .filter_map(|death| model::get(death, "playerId"))
            .filter_map(|id| match id {
                Value::String(id) => Some(model::name_of(state, id)),
                _ => None,
            })
            .collect();
        format!("Погибли: {}.", names.join(", "))
    };
    add_setup_log(
        state,
        context,
        "phase",
        &format!("Утро {night}"),
        &detail,
        None,
        false,
    );
    super::death::check_win(state, false, context);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tb::setup::tests_support::{finish_night_queue, game, inputs, with_bluffs};
    use crate::tb::setup::{deal_game, setup_problems};

    fn dealt(count: u32, bag: &[&str]) -> State {
        let mut state = game(count, bag);
        with_bluffs(&mut state);
        let _ = setup_problems(&state);
        let mut context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        deal_game(&mut state, None, &mut context).unwrap();
        state
    }

    #[test]
    fn the_first_night_has_the_official_order() {
        let state = dealt(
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
        let queue = build_queue(&state);
        let roles: Vec<String> = queue
            .iter()
            .filter_map(|step| model::string(step, "roleId"))
            .filter_map(|value| value.to_utf8().ok())
            .collect();
        assert_eq!(
            roles,
            vec![
                "poisoner",
                "washerwoman",
                "librarian",
                "investigator",
                "chef",
                "empath",
                "butler"
            ]
        );
        let systems: Vec<String> = queue
            .iter()
            .filter_map(|step| model::string(step, "system"))
            .filter_map(|value| value.to_utf8().ok())
            .collect();
        assert_eq!(systems, vec!["minioninfo", "demoninfo"]);
        let _ = inputs();
    }

    #[test]
    fn a_five_player_game_has_no_minion_or_demon_info() {
        let state = dealt(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let queue = build_queue(&state);
        assert!(queue.iter().all(|step| {
            model::string(step, "system")
                .and_then(|value| value.to_utf8().ok())
                .is_none()
        }));
    }

    fn started(count: u32, bag: &[&str]) -> (State, ExecutionContext) {
        let mut state = game(count, bag);
        with_bluffs(&mut state);
        let mut context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        crate::tb::setup::start_game(&mut state, None, true, &mut context).unwrap();
        (state, context)
    }

    fn key_of(state: &State, role_id: &str) -> String {
        night_queue(state)
            .iter()
            .find(|step| model::string_eq(step, "roleId", role_id))
            .and_then(|step| model::string(step, "key"))
            .and_then(|value| value.to_utf8().ok())
            .unwrap()
    }

    #[test]
    fn a_role_step_keeps_a_surrogate_name() {
        let mut state = dealt(
            7,
            &[
                "washerwoman",
                "chef",
                "empath",
                "soldier",
                "mayor",
                "spy",
                "imp",
            ],
        );
        let actor = model::actors(&state, "chef").first().cloned().unwrap();
        let name = Wtf16::from_code_units(vec![0xD800]);
        model::with_player(&mut state, &actor, |player| {
            model::set(player, "name", Value::String(name.clone()));
        });
        let step = build_queue(&state)
            .into_iter()
            .find(|step| model::string(step, "actorId").as_ref() == Some(&actor))
            .unwrap();
        assert_eq!(
            model::get(&step, "actorName").cloned(),
            Some(Value::String(name))
        );
    }

    #[test]
    fn the_poisoner_leaves_a_timed_poison() {
        let (mut state, mut context) = started(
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
        let target = model::order(&state)[0].clone();
        let options = object(vec![(
            "targetIds",
            Value::Array(vec![Value::String(target)]),
        )]);
        let key = key_of(&state, "poisoner");
        complete_step(&mut state, &mut context, &key, &options).unwrap();
        let effects = model::array(state.value(), "effects");
        assert_eq!(effects.len(), 1);
        assert!(model::string_eq(&effects[0], "kind", "poison"));
    }

    #[test]
    fn a_prepared_washerwoman_answer_is_recorded_without_a_host_choice() {
        let (mut state, mut context) = started(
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
        let key = key_of(&state, "washerwoman");
        let step =
            complete_step(&mut state, &mut context, &key, &Value::Object(Vec::new())).unwrap();
        assert!(model::boolean(&step, "done").unwrap());
        assert!(!matches!(
            model::get(&step, "given"),
            None | Some(Value::Null)
        ));
    }

    #[test]
    fn ending_the_night_moves_to_the_day_and_announces_night_deaths() {
        let (mut state, mut context) =
            started(5, &["soldier", "mayor", "virgin", "scarletwoman", "imp"]);
        let victim = model::order(&state)[0].clone();
        crate::tb::death::kill(&mut state, &mut context, &victim, "demon", "night", 1).unwrap();
        end_night(&mut state, &mut context).unwrap();
        assert_eq!(model::phase(&state), "day");
        let day = model::get(state.value(), "day").unwrap();
        assert_eq!(model::array(day, "morning").len(), 1);
    }

    #[test]
    fn the_monk_protects_a_player_from_the_imp() {
        let (mut state, mut context) = started(
            8,
            &[
                "washerwoman",
                "soldier",
                "virgin",
                "slayer",
                "monk",
                "butler",
                "poisoner",
                "imp",
            ],
        );
        finish_night_queue(&mut state);
        crate::tb::night::end_night(&mut state, &mut context).unwrap();
        crate::tb::day::end_day(&mut state, &mut context).unwrap();
        let soldier = model::actors(&state, "soldier")[0].clone();
        let options = object(vec![(
            "targetIds",
            Value::Array(vec![Value::String(soldier.clone())]),
        )]);
        let key = key_of(&state, "monk");
        complete_step(&mut state, &mut context, &key, &options).unwrap();
        let imp = model::actors(&state, "imp")[0].clone();
        match crate::tb::death::resolve_attack(&mut state, &mut context, &imp, &soldier, None) {
            crate::tb::death::Attack::NoDeath(_) => {}
            other => panic!("unexpected {other:?}"),
        }
        assert!(model::is_alive(&state, &soldier));
    }
}
