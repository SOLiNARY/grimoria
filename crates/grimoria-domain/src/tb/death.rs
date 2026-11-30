//! Trouble Brewing death, Demon succession and win resolution.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{is_impaired, mayor_redirects, protection_for, soldier_safe, state_at};
use crate::kernel::ExecutionContext;
use crate::state::State;

use super::model::{self, object, set, text_value};

#[derive(Clone, Debug)]
pub enum Attack {
    NoDeath(String),
    NeedsRedirect(Vec<Value>),
    Death {
        player_id: Wtf16,
        death: Value,
        inheritance: Inheritance,
        redirected: bool,
        was_demon: bool,
        living_before: usize,
    },
}

#[derive(Clone, Debug)]
pub enum Inheritance {
    None,
    Inherited { heir: Wtf16, via: &'static str },
    Pending(Vec<Value>),
}

pub fn kill(
    state: &mut State,
    context: &mut ExecutionContext,
    player_id: &Wtf16,
    cause: &str,
    phase: &str,
    number: u32,
) -> Option<Value> {
    let player = model::player(state, player_id)?.clone();
    if !model::boolean(&player, "alive").unwrap_or(false) {
        return None;
    }
    let living_before = model::living_ids(state).len();
    let impaired = is_impaired(state, player_id, state_at(state));
    let role_id = model::role_of(&player);
    let death = object(vec![
        (
            "id",
            text_value(&format!(
                "death-{}-{}",
                model::array(state.value(), "deaths").len() + 1,
                context.next_id_suffix(4)
            )),
        ),
        ("playerId", Value::String(player_id.clone())),
        (
            "roleId",
            role_id
                .clone()
                .map_or(Value::Null, |role| text_value(&role)),
        ),
        ("cause", text_value(cause)),
        ("phase", text_value(phase)),
        ("number", Value::Number(f64::from(number))),
        ("at", Value::String(context.at.clone())),
        ("impaired", Value::Bool(impaired)),
        ("livingBefore", Value::Number(living_before as f64)),
    ]);
    model::with_player(state, player_id, |player| {
        set(player, "alive", Value::Bool(false));
        set(
            player,
            "deadAt",
            object(vec![
                ("phase", text_value(phase)),
                ("number", Value::Number(f64::from(number))),
                ("cause", text_value(cause)),
            ]),
        );
        set(player, "voteToken", Value::Bool(true));
    });
    model::with_state_object(state, |root| model::push(root, "deaths", death.clone()));
    if phase == "night" && role_id.as_deref() == Some("ravenkeeper") {
        super::night::insert_death_step(state, "ravenkeeper", player_id);
    }
    let role_label = role_id
        .as_deref()
        .map(super::roles::label_ru)
        .unwrap_or("—");
    super::setup::add_setup_log(
        state,
        context,
        "death",
        &format!("{} погибает", model::name_of(state, player_id)),
        &format!("Причина: {cause}. Роль: {role_label}."),
        Some(player_id),
        true,
    );
    model::with_state_object(state, |root| {
        if let Some(Value::Array(log)) = model::field_mut(root, "log")
            && let Some(latest) = log.last_mut()
        {
            model::set(latest, "consequence", text_value("death"));
        }
    });
    Some(death)
}

fn minions(state: &State) -> Vec<Wtf16> {
    model::living_ids(state)
        .into_iter()
        .filter(|id| {
            model::player_role(state, id)
                .as_deref()
                .and_then(super::roles::team_of)
                == Some(super::roles::Team::Minion)
        })
        .collect()
}

pub fn become_demon(
    state: &mut State,
    heir: &Wtf16,
    role: &str,
    via: &str,
    context: &mut ExecutionContext,
) {
    let previous = model::player_role(state, heir);
    let name = model::name_of(state, heir);
    model::with_player(state, heir, |player| {
        set(
            player,
            "changedFrom",
            previous.map_or(Value::Null, |role| text_value(&role)),
        );
        set(player, "roleId", text_value(role));
        set(player, "shownRoleId", text_value(role));
        set(player, "team", text_value("evil"));
        let has_demon = model::array(player, "reminders")
            .iter()
            .any(|value| matches!(value, Value::String(text) if text.to_utf8().as_deref() == Ok("Демон")));
        if !has_demon {
            model::push(player, "reminders", text_value("Демон"));
        }
    });
    let pending: Vec<String> = super::night::night_queue(state)
        .into_iter()
        .filter(|step| !model::boolean(step, "done").unwrap_or(false))
        .filter(|step| !model::boolean(step, "skipped").unwrap_or(false))
        .filter(|step| model::string(step, "actorId").as_ref() == Some(heir))
        .filter(|step| {
            model::string(step, "roleId")
                .and_then(|value| value.to_utf8().ok())
                .is_some_and(|current| current != role)
        })
        .filter_map(|step| model::string(&step, "key").and_then(|value| value.to_utf8().ok()))
        .collect();
    for key in pending {
        super::night::update_step_fields(
            state,
            &key,
            vec![
                ("done", Value::Bool(true)),
                ("skipped", Value::Bool(true)),
                (
                    "note",
                    text_value("Роль изменилась до шага: теперь это Демон."),
                ),
                ("noteKey", text_value("note.roleChangedDemon")),
            ],
        );
    }
    model::with_state_object(state, |root| {
        if let Some(effects) = model::field_mut(root, "effects").and_then(|value| match value {
            Value::Array(items) => Some(items),
            _ => None,
        }) {
            for effect in effects.iter_mut() {
                if model::string(effect, "sourceId").as_ref() == Some(heir) {
                    model::set(effect, "active", Value::Bool(false));
                }
            }
        }
        if let Some(night) = model::field_mut(root, "night") {
            set(night, "demonChanged", Value::Bool(true));
        }
    });
    let detail = if via == "scarletwoman" {
        "Алая женщина становится Демоном. Порог живых соблюдён."
    } else {
        "Приспешник получает роль Демона после самоубийства Чёрта."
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
            text_value(&match model::phase(state).as_str() {
                "night" => format!("Ночь {}", model::night_number(state).max(1)),
                _ => format!("День {}", model::day_number(state).max(1)),
            }),
        ),
        ("kind", text_value("role-change")),
        ("title", text_value(&format!("Новый Демон: {name}"))),
        ("detail", text_value(detail)),
        ("playerId", Value::String(heir.clone())),
        ("secret", Value::Bool(true)),
    ]);
    model::add_log(state, log);
}
pub fn resolve_demon_death(
    state: &mut State,
    context: &mut ExecutionContext,
    victim: &Wtf16,
    cause: &str,
    living_before: usize,
) -> Inheritance {
    let scarlet = model::living_ids(state).into_iter().find(|id| {
        model::player_role(state, id).as_deref() == Some("scarletwoman")
            && !is_impaired(state, id, state_at(state))
    });
    if let Some(scarlet) = scarlet
        && living_before >= 5
    {
        become_demon(state, &scarlet, "imp", "scarletwoman", context);
        if model::phase(state) == "night" {
            super::night::insert_demon_change_night(state, context);
        }
        return Inheritance::Inherited {
            heir: scarlet,
            via: "scarletwoman",
        };
    }
    if cause == "imp-self-kill" {
        let alive = minions(state);
        match alive.len() {
            0 => {}
            1 => {
                become_demon(state, &alive[0], "imp", "imp", context);
                if model::phase(state) == "night" {
                    super::night::insert_demon_change_night(state, context);
                }
                return Inheritance::Inherited {
                    heir: alive[0].clone(),
                    via: "imp",
                };
            }
            _ => {
                return Inheritance::Pending(
                    alive
                        .iter()
                        .map(|id| {
                            object(vec![
                                ("id", Value::String(id.clone())),
                                ("name", text_value(&model::name_of(state, id))),
                                (
                                    "roleId",
                                    model::player_role(state, id)
                                        .map_or(Value::Null, |role| text_value(&role)),
                                ),
                            ])
                        })
                        .collect(),
                );
            }
        }
    }
    let _ = victim;
    Inheritance::None
}

/// Resolves one Demon attack, including the Mayor redirect choice.
pub fn resolve_attack(
    state: &mut State,
    context: &mut ExecutionContext,
    attacker: &Wtf16,
    target: &Wtf16,
    redirect: Option<&Wtf16>,
) -> Attack {
    if is_impaired(state, attacker, state_at(state)) {
        return Attack::NoDeath("Демон отравлен или пьян: смерти нет.".to_string());
    }
    if !model::is_alive(state, target) {
        return Attack::NoDeath("Игрок уже мёртв: повторной смерти нет.".to_string());
    }
    if protection_for(state, target, state_at(state)).is_some() {
        return Attack::NoDeath("Цель защищена Монахом.".to_string());
    }
    if soldier_safe(state, target, state_at(state)) {
        return Attack::NoDeath("Солдат не может умереть от Демона.".to_string());
    }
    if mayor_redirects(state, target, state_at(state)) && redirect.is_none() {
        return Attack::NeedsRedirect(
            model::ordered(state)
                .into_iter()
                .filter(|(id, _)| id != target)
                .map(|(id, player)| {
                    object(vec![
                        ("id", Value::String(id)),
                        (
                            "name",
                            Value::String(model::string(&player, "name").unwrap_or_default()),
                        ),
                        (
                            "alive",
                            Value::Bool(model::boolean(&player, "alive").unwrap_or(false)),
                        ),
                    ])
                })
                .collect(),
        );
    }
    let mut victim = target.clone();
    let mut redirected = false;
    let mut self_kill = victim == *attacker;
    if mayor_redirects(state, target, state_at(state))
        && let Some(redirect) = redirect
    {
        if redirect.to_utf8().as_deref() == Ok("none") {
            return Attack::NoDeath("Мэр погибает.".to_string());
        }
        let Some(player) = model::player(state, redirect) else {
            return Attack::NoDeath("Перенаправление отменено.".to_string());
        };
        if !model::boolean(player, "alive").unwrap_or(false) {
            return Attack::NoDeath(
                "Перенаправленная цель уже мертва: дополнительной смерти нет.".to_string(),
            );
        }
        if protection_for(state, redirect, state_at(state)).is_some()
            || soldier_safe(state, redirect, state_at(state))
        {
            return Attack::NoDeath("Перенаправленная смерть предотвращена защитой.".to_string());
        }
        victim = redirect.clone();
        redirected = true;
        self_kill = false;
    }
    let player = model::player(state, &victim).cloned();
    let was_demon = player
        .as_ref()
        .and_then(model::role_of)
        .as_deref()
        .and_then(super::roles::team_of)
        == Some(super::roles::Team::Demon);
    let living_before = model::living_ids(state).len();
    let cause = if self_kill { "imp-self-kill" } else { "demon" };
    let Some(mut death) = kill(
        state,
        context,
        &victim,
        cause,
        "night",
        model::night_number(state).max(1),
    ) else {
        return Attack::NoDeath("Смерти нет.".to_string());
    };
    if crate::rulesets::records_attack_source(context.ruleset) {
        model::set(&mut death, "attackerId", Value::String(attacker.clone()));
        if crate::rulesets::records_demon_attack_source(context.ruleset) {
            model::set(&mut death, "demon", Value::Bool(true));
        }
        model::with_state_object(state, |root| {
            if let Some(Value::Array(deaths)) = model::field_mut(root, "deaths")
                && let Some(latest) = deaths.last_mut()
            {
                model::set(latest, "attackerId", Value::String(attacker.clone()));
                if crate::rulesets::records_demon_attack_source(context.ruleset) {
                    model::set(latest, "demon", Value::Bool(true));
                }
            }
        });
    }
    let inheritance = if was_demon {
        resolve_demon_death(state, context, &victim, cause, living_before)
    } else {
        Inheritance::None
    };
    Attack::Death {
        player_id: victim,
        death,
        inheritance,
        redirected,
        was_demon,
        living_before,
    }
}

/// Stores a pending heir choice on the step that caused the self-kill.
pub fn store_pending_inheritance(step: &mut Value, options: Vec<Value>) {
    set(
        step,
        "pending",
        object(vec![
            ("kind", text_value("demon-inheritance")),
            ("options", Value::Array(options)),
        ]),
    );
}

pub fn check_win_guard(state: &State) -> bool {
    super::night::night_queue(state).iter().any(|step| {
        model::get(step, "pending").is_some_and(|pending| {
            !matches!(pending, Value::Null)
                && model::string_eq(pending, "kind", "demon-inheritance")
        })
    })
}

pub fn check_win(
    state: &mut State,
    end_of_day: bool,
    context: &mut ExecutionContext,
) -> Option<Value> {
    if model::get(state.value(), "winner").is_some_and(|winner| !matches!(winner, Value::Null)) {
        return model::get(state.value(), "winner").cloned();
    }
    if check_win_guard(state) {
        return None;
    }
    let phase = model::phase(state);
    let at = state_at(state);
    let living = model::living_ids(state);
    if let Some(death) = array_last(state, "deaths")
        && model::string_eq(&death, "cause", "execution")
        && model::string_eq(&death, "roleId", "saint")
        && !model::boolean(&death, "impaired").unwrap_or(false)
    {
        let evil = model::player_role(
            state,
            &model::string(&death, "playerId").unwrap_or_default(),
        )
        .as_deref()
        .and_then(super::roles::team_of)
        .is_some_and(|team| {
            team == super::roles::Team::Minion || team == super::roles::Team::Demon
        });
        return Some(set_winner(
            state,
            if evil { "good" } else { "evil" },
            "saint",
            context,
        ));
    }
    if end_of_day && phase == "day" && !has_execution_today(state) && living.len() == 3 {
        let mayor = living.iter().any(|id| mayor_redirects(state, id, at));
        if mayor {
            return Some(set_winner(state, "good", "mayor", context));
        }
    }
    let demon_alive = living.iter().any(|id| {
        model::player_role(state, id)
            .as_deref()
            .and_then(super::roles::team_of)
            == Some(super::roles::Team::Demon)
    });
    if !demon_alive {
        return Some(set_winner(state, "good", "demon-dead", context));
    }
    if living.len() <= 2 {
        return Some(set_winner(state, "evil", "two-alive", context));
    }
    None
}

fn has_execution_today(state: &State) -> bool {
    model::get(state.value(), "day")
        .and_then(|day| model::get(day, "execution"))
        .is_some_and(|execution| !matches!(execution, Value::Null))
}

fn array_last(state: &State, field: &str) -> Option<Value> {
    model::array(state.value(), field).last().cloned()
}

pub fn set_winner(
    state: &mut State,
    team: &str,
    reason: &str,
    context: &mut ExecutionContext,
) -> Value {
    let title = if team == "good" {
        "Победа добра"
    } else {
        "Победа зла"
    };
    let detail = match reason {
        "demon-dead" => "Демон мёртв, и никто не унаследовал его роль.",
        "saint" => "Святой казнён, и его способность действовала.",
        "mayor" => "Мэр жив, в городе ровно три игрока и казни не было.",
        "two-alive" => "В живых осталось двое.",
        _ => "",
    };
    let winner = object(vec![
        ("team", text_value(team)),
        ("reason", text_value(reason)),
        ("title", text_value(title)),
        ("detail", text_value(detail)),
        ("at", Value::String(context.at.clone())),
    ]);
    state.set("winner", winner.clone());
    model::set_text(state, "phase", "over");
    model::set_bool(state, "reviewOpen", false);
    super::setup::add_setup_log(state, context, "winner", title, detail, None, false);
    winner
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tb::setup::deal_game;
    use crate::tb::setup::tests_support::{game, with_bluffs};

    fn dealt(count: u32, bag: &[&str]) -> State {
        let mut state = game(count, bag);
        with_bluffs(&mut state);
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

    fn find_role(state: &State, role_id: &str) -> Wtf16 {
        model::actors(state, role_id).first().cloned().unwrap()
    }

    fn context(state: &State) -> ExecutionContext {
        ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            state,
        )
    }

    #[test]
    fn an_imp_attack_kills_an_unprotected_player() {
        let mut state = dealt(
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
        let imp = find_role(&state, "imp");
        let target = model::order(&state)
            .into_iter()
            .find(|id| id != &imp)
            .unwrap();
        let mut context = context(&state);
        model::with_state_object(&mut state, |root| {
            if let Some(night) = model::field_mut(root, "night") {
                model::set(night, "number", Value::Number(2.0));
            }
        });
        model::set_text(&mut state, "phase", "night");
        match resolve_attack(&mut state, &mut context, &imp, &target, None) {
            Attack::Death { player_id, .. } => assert_eq!(player_id, target),
            other => panic!("unexpected {other:?}"),
        }
        assert!(!model::is_alive(&state, &target));
    }

    #[test]
    fn the_soldier_survives_a_demon_attack() {
        let mut state = dealt(
            8,
            &[
                "washerwoman",
                "librarian",
                "investigator",
                "chef",
                "soldier",
                "butler",
                "poisoner",
                "imp",
            ],
        );
        let imp = find_role(&state, "imp");
        let soldier = find_role(&state, "soldier");
        let mut context = context(&state);
        match resolve_attack(&mut state, &mut context, &imp, &soldier, None) {
            Attack::NoDeath(_) => {}
            other => panic!("unexpected {other:?}"),
        }
        assert!(model::is_alive(&state, &soldier));
    }

    #[test]
    fn a_dead_demon_ends_the_game() {
        let mut state = dealt(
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
        let imp = find_role(&state, "imp");
        model::with_player(&mut state, &imp, |player| {
            model::set(player, "alive", Value::Bool(false));
        });
        let mut context = context(&state);
        let winner = check_win(&mut state, false, &mut context).unwrap();
        assert_eq!(
            model::string(&winner, "team")
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("good")
        );
    }

    #[test]
    fn a_demon_attack_records_its_source() {
        let mut state = dealt(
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
        let imp = find_role(&state, "imp");
        let target = model::order(&state)
            .into_iter()
            .find(|id| id != &imp)
            .unwrap();
        let mut context = context(&state);
        model::with_state_object(&mut state, |root| {
            if let Some(night) = model::field_mut(root, "night") {
                model::set(night, "number", Value::Number(2.0));
            }
        });
        model::set_text(&mut state, "phase", "night");
        match resolve_attack(&mut state, &mut context, &imp, &target, None) {
            Attack::Death { .. } => {}
            other => panic!("unexpected {other:?}"),
        }
        let death = model::array(state.value(), "deaths")
            .last()
            .cloned()
            .unwrap();
        assert_eq!(model::string(&death, "attackerId").as_ref(), Some(&imp));
        assert_eq!(model::boolean(&death, "demon"), Some(true));
    }

    #[test]
    fn the_scarlet_woman_inherits_when_five_players_were_alive() {
        let mut state = dealt(
            8,
            &[
                "washerwoman",
                "soldier",
                "virgin",
                "slayer",
                "mayor",
                "butler",
                "scarletwoman",
                "imp",
            ],
        );
        let imp = find_role(&state, "imp");
        let scarlet = find_role(&state, "scarletwoman");
        let living_before = model::living_ids(&state).len();
        let mut context = context(&state);
        model::with_player(&mut state, &imp, |player| {
            model::set(player, "alive", Value::Bool(false));
        });
        let inheritance =
            resolve_demon_death(&mut state, &mut context, &imp, "demon", living_before);
        match inheritance {
            Inheritance::Inherited { heir, via } => {
                assert_eq!(heir, scarlet);
                assert_eq!(via, "scarletwoman");
            }
            other => panic!("unexpected {other:?}"),
        }
        assert_eq!(model::player_role(&state, &scarlet).as_deref(), Some("imp"));
    }
}
