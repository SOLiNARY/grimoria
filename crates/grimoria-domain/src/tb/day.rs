//! Trouble Brewing day: nominations, votes, execution and day end.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{is_impaired, state_at};
use crate::kernel::ExecutionContext;
use crate::state::State;

use super::death;
use super::model::{self, object, set, text_value};
use super::registration::{self, Registrations};
use super::roles::{self, Team};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DayProblem {
    pub error_code: &'static str,
    pub reason: String,
}

impl DayProblem {
    fn new(error_code: &'static str, reason: &str) -> Self {
        Self {
            error_code,
            reason: reason.to_string(),
        }
    }
}

fn day_value(state: &State) -> Option<&Value> {
    model::get(state.value(), "day")
}

pub fn nominations(state: &State) -> Vec<Value> {
    day_value(state)
        .map(|day| model::array(day, "nominations").to_vec())
        .unwrap_or_default()
}

fn nomination_at(state: &State, id: &str) -> Option<Value> {
    nominations(state)
        .into_iter()
        .find(|nomination| model::string_eq(nomination, "id", id))
}

fn update_nominations(state: &mut State, value: Vec<Value>) {
    model::with_state_object(state, |root| {
        if let Some(day) = model::field_mut(root, "day") {
            set(day, "nominations", Value::Array(value));
        }
    });
}

fn update_nomination(state: &mut State, nomination: Value) {
    let id = model::string(&nomination, "id").unwrap_or_default();
    model::with_state_object(state, |root| {
        if let Some(day) = model::field_mut(root, "day")
            && let Some(list) = model::array_mut(day, "nominations")
            && let Some(slot) = list
                .iter_mut()
                .find(|candidate| model::string(candidate, "id").as_ref() == Some(&id))
        {
            *slot = nomination;
        }
    });
}

pub fn execution_threshold(living: usize) -> u32 {
    (living as u32).div_ceil(2)
}

pub fn open_nominations(state: &mut State) -> Result<(), DayProblem> {
    if model::phase(state) != "day" {
        return Err(DayProblem::new("error.7", "Сейчас не день."));
    }
    if day_value(state).is_some_and(|day| model::boolean(day, "ended").unwrap_or(false)) {
        return Err(DayProblem::new("error.8", "День уже завершён."));
    }
    model::with_state_object(state, |root| {
        if let Some(day) = model::field_mut(root, "day") {
            set(day, "open", Value::Bool(true));
        }
    });
    Ok(())
}

fn nominator_allowed(state: &State, actor: &Wtf16) -> bool {
    let Some(player) = model::player(state, actor) else {
        return false;
    };
    if model::boolean(player, "alive").unwrap_or(false) {
        return registration::registers_alive(state, actor);
    }
    model::boolean(player, "voteToken").unwrap_or(false)
}

fn registered_team(
    state: &State,
    id: &Wtf16,
    registrations: &Registrations,
) -> Option<&'static str> {
    registration::alignment_of(state, id, registrations)
}

pub struct NominationResult {
    pub virgin_triggered: bool,
    pub virgin_death: Option<Value>,
    pub nomination: Option<Value>,
    pub execution: Option<Value>,
}

pub fn nominate(
    state: &mut State,
    context: &mut ExecutionContext,
    nominator: &Wtf16,
    nominee: &Wtf16,
    registrations: &Registrations,
) -> Result<NominationResult, DayProblem> {
    if model::phase(state) != "day" {
        return Err(DayProblem::new("error.7", "Сейчас не день."));
    }
    let Some(day) = day_value(state) else {
        return Err(DayProblem::new("error.7", "Сейчас не день."));
    };
    if model::boolean(day, "ended").unwrap_or(false) {
        return Err(DayProblem::new("error.8", "День уже завершён."));
    }
    if !model::boolean(day, "open").unwrap_or(false) {
        return Err(DayProblem::new("error.9", "Номинации не открыты."));
    }
    if model::player(state, nominator).is_none() {
        return Err(DayProblem::new("error.1", "Игрок не найден."));
    }
    if model::player(state, nominee).is_none() {
        return Err(DayProblem::new("error.1", "Игрок не найден."));
    }
    if !nominator_allowed(state, nominator) {
        return Err(DayProblem::new("error.10", "Нет голоса для номинации."));
    }
    let existing = nominations(state);
    if existing
        .iter()
        .any(|nomination| model::string(nomination, "nominatorId").as_ref() == Some(nominator))
    {
        return Err(DayProblem::new(
            "error.11",
            "Этот игрок уже номинировал сегодня.",
        ));
    }
    if existing
        .iter()
        .any(|nomination| model::string(nomination, "nomineeId").as_ref() == Some(nominee))
    {
        return Err(DayProblem::new(
            "error.12",
            "Этого игрока уже номинировали сегодня.",
        ));
    }

    // Captured before any Virgin death so the curse is still spent at the
    // three-alive boundary (Witch r2682).
    let curse = super::witch::active_curse(state, nominator);
    // TS marks the Virgin spent on any nomination while alive and unused,
    // whether or not the nominator triggers the execution.
    let virgin = model::player_role(state, nominee).as_deref() == Some("virgin")
        && model::is_alive(state, nominee)
        && !model::used_flag(state, nominee, "virgin");
    if virgin {
        model::mark_used(state, nominee, "virgin");
    }
    let triggers = virgin
        && registered_team(state, nominator, registrations) == Some("good")
        && !crate::effects::is_impaired(state, nominee, crate::effects::state_at(state));
    if triggers {
        if model::player_role(state, nominator).as_deref() == Some("spy")
            && registration::registration_for(registrations, nominator) == Some("good")
        {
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
                    text_value(&format!("День {}", model::day_number(state).max(1))),
                ),
                ("kind", text_value("choice")),
                (
                    "title",
                    text_value(
                        "Шпион или Отшельник может регистрироваться иначе: ведущий выбирает, как способность видит этого игрока.",
                    ),
                ),
                ("detail", text_value("Шпион регистрируется как Горожанин")),
                ("playerId", Value::String(nominator.clone())),
                ("secret", Value::Bool(true)),
                ("case", text_value("registration")),
            ]);
            model::add_log(state, log);
        }
        let death = death::kill(
            state,
            context,
            nominator,
            "execution",
            "day",
            model::day_number(state),
        );
        if let Some(curse) = curse.as_ref() {
            super::witch::trigger_effect(state, context, nominator, curse);
        }
        set_execution(state, context, nominator, "virgin", None, &death);
        let recorded = object(vec![
            ("playerId", Value::String(nominator.clone())),
            ("cause", text_value("virgin")),
            ("at", Value::String(context.at.clone())),
            (
                "deathId",
                death
                    .as_ref()
                    .and_then(|death| model::string(death, "id"))
                    .map_or(Value::Null, Value::String),
            ),
        ]);
        model::with_state_object(state, |root| {
            model::push(root, "executions", recorded);
        });
        death::check_win(state, false, context);
        let name = model::name_of(state, nominator);
        super::setup::add_setup_log(
            state,
            context,
            "execution",
            "Девственница срабатывает",
            &format!("{name} казнён сразу. День завершён."),
            None,
            false,
        );
        let consequence = if death.is_some() {
            "death"
        } else {
            "prevented"
        };
        model::with_state_object(state, |root| {
            if let Some(Value::Array(log)) = model::field_mut(root, "log")
                && let Some(latest) = log.last_mut()
            {
                model::set(latest, "consequence", text_value(consequence));
            }
        });
        let execution = day_value(state)
            .and_then(|day| model::get(day, "execution"))
            .cloned();
        return Ok(NominationResult {
            virgin_triggered: true,
            virgin_death: death,
            nomination: None,
            execution,
        });
    }

    let living = model::living_ids(state).len();
    let mut nomination = object(vec![
        (
            "id",
            text_value(&format!(
                "nom-{}-{}",
                model::day_number(state),
                existing.len() + 1
            )),
        ),
        ("nominatorId", Value::String(nominator.clone())),
        ("nomineeId", Value::String(nominee.clone())),
        ("at", Value::String(context.at.clone())),
        ("votes", Value::Array(Vec::new())),
        ("count", Value::Number(0.0)),
        (
            "threshold",
            Value::Number(f64::from(execution_threshold(living))),
        ),
        ("recorded", Value::Bool(false)),
        ("result", text_value("pending")),
        ("butlerWarning", Value::Array(Vec::new())),
        (
            "minionNomination",
            Value::Bool(
                model::player_role(state, nominator)
                    .as_deref()
                    .and_then(roles::team_of)
                    == Some(Team::Minion),
            ),
        ),
    ]);
    let mut list = nominations(state);
    list.push(nomination.clone());
    update_nominations(state, list);
    model::with_state_object(state, |root| {
        if let Some(day) = model::field_mut(root, "day") {
            set(
                day,
                "activeNominationId",
                model::string(&nomination, "id").map_or(Value::Null, Value::String),
            );
        }
    });
    super::setup::add_setup_log(
        state,
        context,
        "nomination",
        &format!(
            "{} номинирует {}",
            model::name_of(state, nominator),
            model::name_of(state, nominee)
        ),
        &format!(
            "Порог: {}.",
            model::integer(&nomination, "threshold").unwrap_or(0)
        ),
        Some(nominee),
        false,
    );
    // The curse kills the nominator after the nomination is recorded, so the
    // vote still runs. The threshold follows the new living count.
    if let Some(curse) = curse.as_ref()
        && super::witch::trigger_effect(state, context, nominator, curse).is_some()
    {
        let living_after = model::living_ids(state).len();
        set(
            &mut nomination,
            "threshold",
            Value::Number(f64::from(execution_threshold(living_after))),
        );
        update_nomination(state, nomination.clone());
        death::check_win(state, false, context);
        if model::get(state.value(), "winner").is_some_and(|winner| !matches!(winner, Value::Null))
        {
            model::with_state_object(state, |root| {
                if let Some(day) = model::field_mut(root, "day") {
                    set(day, "ended", Value::Bool(true));
                    set(day, "open", Value::Bool(false));
                    set(day, "activeNominationId", Value::Null);
                }
            });
        }
    }
    Ok(NominationResult {
        virgin_triggered: false,
        virgin_death: None,
        nomination: Some(nomination),
        execution: None,
    })
}

fn set_execution(
    state: &mut State,
    context: &ExecutionContext,
    player_id: &Wtf16,
    cause: &str,
    nomination_id: Option<&str>,
    death: &Option<Value>,
) {
    model::with_state_object(state, |root| {
        if let Some(day) = model::field_mut(root, "day") {
            set(day, "ended", Value::Bool(true));
            set(day, "open", Value::Bool(false));
            set(
                day,
                "execution",
                object(vec![
                    ("playerId", Value::String(player_id.clone())),
                    ("cause", text_value(cause)),
                    ("at", Value::String(context.at.clone())),
                    (
                        "nominationId",
                        nomination_id.map_or(Value::Null, text_value),
                    ),
                    (
                        "deathId",
                        death
                            .as_ref()
                            .and_then(|death| model::string(death, "id"))
                            .map_or(Value::Null, Value::String),
                    ),
                ]),
            );
        }
    });
}

/// Runs the Virgin trigger for an explicit nomination record.
pub fn trigger_virgin(
    state: &mut State,
    context: &mut ExecutionContext,
    nominator: &Wtf16,
    virgin: &Wtf16,
    registrations: &Registrations,
) -> Result<Value, DayProblem> {
    if model::phase(state) != "day" {
        return Err(DayProblem::new("error.7", "Сейчас не день."));
    }
    if model::player_role(state, virgin).as_deref() != Some("virgin") {
        return Err(DayProblem::new("error.28", "Этот игрок не Девственница."));
    }
    if model::used_flag(state, virgin, "virgin") {
        return Err(DayProblem::new("error.29", "Способность уже использована."));
    }
    if registered_team(state, nominator, registrations) != Some("good") {
        return Err(DayProblem::new(
            "error.30",
            "Номинирующий должен быть Горожанином.",
        ));
    }
    model::mark_used(state, virgin, "virgin");
    let death = death::kill(
        state,
        context,
        nominator,
        "execution",
        "day",
        model::day_number(state),
    );
    set_execution(state, context, nominator, "virgin", None, &death);
    // The TypeScript oracle appends the same record to the execution ledger.
    let recorded = object(vec![
        ("playerId", Value::String(nominator.clone())),
        ("cause", text_value("virgin")),
        ("at", Value::String(context.at.clone())),
        (
            "deathId",
            death
                .as_ref()
                .and_then(|death| model::string(death, "id"))
                .map_or(Value::Null, Value::String),
        ),
    ]);
    model::with_state_object(state, |root| model::push(root, "executions", recorded));
    death::check_win(state, false, context);
    Ok(death.unwrap_or(Value::Null))
}

pub fn record_votes(
    state: &mut State,
    context: &mut ExecutionContext,
    nomination_id: &str,
    voters: &[Wtf16],
    _registrations: &Registrations,
) -> Result<Value, DayProblem> {
    if model::phase(state) != "day" {
        return Err(DayProblem::new("error.7", "Сейчас не день."));
    }
    let mut nomination = nomination_at(state, nomination_id)
        .ok_or_else(|| DayProblem::new("error.17", "Номинация не найдена."))?;
    if model::boolean(&nomination, "recorded").unwrap_or(false) {
        return Err(DayProblem::new("error.18", "Голоса уже записаны."));
    }
    if day_value(state).is_some_and(|day| model::boolean(day, "ended").unwrap_or(false)) {
        return Err(DayProblem::new("error.8", "День уже завершён."));
    }
    let at = crate::effects::state_at(state);
    let mut valid: Vec<Wtf16> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    for voter in voters {
        let Some(player) = model::player(state, voter) else {
            continue;
        };
        let alive = model::boolean(player, "alive").unwrap_or(false);
        let registered_dead = model::boolean(player, "registeredDead").unwrap_or(false);
        if alive && !registered_dead {
            valid.push(voter.clone());
            continue;
        }
        if model::boolean(player, "voteToken").unwrap_or(false) {
            valid.push(voter.clone());
            model::with_player(state, voter, |player| {
                set(player, "voteToken", Value::Bool(false));
            });
        } else {
            warnings.push(format!(
                "{}: голос мёртвого уже использован.",
                model::name_of(state, voter)
            ));
        }
    }
    for id in model::living_ids(state) {
        if model::player_role(state, &id).as_deref() != Some("butler") || !valid.contains(&id) {
            continue;
        }
        if let Some(master) = crate::effects::butler_master(state, &id, at)
            && !valid.contains(&master)
        {
            warnings.push(
                "Дворецкий голосует без своего хозяина: голос учтён, нарушение видит только ведущий."
                    .to_string(),
            );
        }
    }
    let nominee = model::string(&nomination, "nomineeId").unwrap_or_default();
    valid.sort_by(|left, right| {
        if left == &nominee {
            return std::cmp::Ordering::Greater;
        }
        if right == &nominee {
            return std::cmp::Ordering::Less;
        }
        model::seat_of(state, left).cmp(&model::seat_of(state, right))
    });
    let count = valid.len() as u32;
    let living = model::living_ids(state).len();
    let threshold = execution_threshold(living);
    set(
        &mut nomination,
        "votes",
        Value::Array(valid.iter().cloned().map(Value::String).collect()),
    );
    set(&mut nomination, "count", Value::Number(f64::from(count)));
    set(
        &mut nomination,
        "threshold",
        Value::Number(f64::from(threshold)),
    );
    set(&mut nomination, "recorded", Value::Bool(true));
    set(
        &mut nomination,
        "result",
        text_value(if count >= threshold {
            "qualified"
        } else {
            "failed"
        }),
    );
    set(
        &mut nomination,
        "butlerWarning",
        Value::Array(warnings.iter().map(|warning| text_value(warning)).collect()),
    );
    let dead: Vec<Value> = valid
        .iter()
        .filter(|id| {
            !model::is_alive(state, id)
                || model::player(state, id)
                    .is_some_and(|player| model::boolean(player, "registeredDead").unwrap_or(false))
        })
        .cloned()
        .map(Value::String)
        .collect();
    set(&mut nomination, "deadVoters", Value::Array(dead));
    let demons: Vec<Value> = valid
        .iter()
        .filter(|id| {
            model::player_role(state, id)
                .as_deref()
                .and_then(roles::team_of)
                == Some(Team::Demon)
        })
        .cloned()
        .map(Value::String)
        .collect();
    set(&mut nomination, "demonVoters", Value::Array(demons));
    update_nomination(state, nomination.clone());
    model::with_state_object(state, |root| {
        if let Some(day) = model::field_mut(root, "day") {
            set(day, "activeNominationId", Value::Null);
        }
    });
    super::setup::add_setup_log(
        state,
        context,
        "vote",
        &format!("Голосование: {count} из {threshold}"),
        &warnings.join(" "),
        Some(&nominee),
        false,
    );
    Ok(nomination)
}

pub struct Leader {
    pub nomination: Option<Value>,
    pub tie: bool,
    pub below_threshold: bool,
}

pub fn leader(state: &State) -> Leader {
    let recorded: Vec<Value> = nominations(state)
        .into_iter()
        .filter(|nomination| model::boolean(nomination, "recorded").unwrap_or(false))
        .collect();
    if recorded.is_empty() {
        return Leader {
            nomination: None,
            tie: false,
            below_threshold: false,
        };
    }
    let max = recorded
        .iter()
        .filter_map(|nomination| model::integer(nomination, "count"))
        .max()
        .unwrap_or(0);
    let top: Vec<&Value> = recorded
        .iter()
        .filter(|nomination| model::integer(nomination, "count") == Some(max))
        .collect();
    if top.len() != 1 {
        return Leader {
            nomination: None,
            tie: true,
            below_threshold: false,
        };
    }
    let nomination = top[0].clone();
    let threshold = model::integer(&nomination, "threshold").unwrap_or(0);
    Leader {
        nomination: Some(nomination),
        tie: false,
        below_threshold: max < threshold,
    }
}

fn pacifist_allows(state: &State, nominee: &Wtf16) -> bool {
    if !model::team_of_player(state, nominee).is_some_and(crate::registry::Team::is_good) {
        return false;
    }
    let at = state_at(state);
    model::living_ids(state).into_iter().any(|id| {
        model::player_role(state, &id).as_deref() == Some("pacifist")
            && !is_impaired(state, &id, at)
    })
}

fn trigger_minstrel(state: &mut State, context: &mut ExecutionContext, dead: &Wtf16) {
    if model::player_role(state, dead)
        .as_deref()
        .and_then(crate::registry::team_of)
        != Some(Team::Minion)
    {
        return;
    }
    let at = state_at(state);
    let Some(minstrel) = model::living_ids(state).into_iter().find(|id| {
        model::player_role(state, id).as_deref() == Some("minstrel") && !is_impaired(state, id, at)
    }) else {
        return;
    };
    let day = model::day_number(state);
    let expires = object(vec![
        ("phase", text_value("night")),
        ("number", Value::Number(f64::from(day + 2))),
    ]);
    let targets: Vec<Wtf16> = model::ordered(state)
        .into_iter()
        .map(|(id, _)| id)
        .filter(|id| id != &minstrel)
        .collect();
    for target in targets {
        let effect = object(vec![
            (
                "id",
                text_value(&format!(
                    "eff-{}-{}",
                    model::array(state.value(), "effects").len() + 1,
                    context.next_id_suffix(4)
                )),
            ),
            ("kind", text_value("drunk")),
            ("sourceId", Value::String(minstrel.clone())),
            ("targetId", Value::String(target)),
            (
                "start",
                object(vec![
                    ("phase", text_value("day")),
                    ("number", Value::Number(f64::from(day))),
                ]),
            ),
            ("expires", expires.clone()),
            ("active", Value::Bool(true)),
        ]);
        model::with_state_object(state, |root| model::push(root, "effects", effect));
    }
    add_day_log(
        state,
        context,
        "ability",
        "Менестрель: все пьяны",
        "Приспешник казнён. Все остальные игроки пьяны до заката завтрашнего дня.",
        Some(&minstrel),
    );
}

fn finish_execution(
    state: &mut State,
    context: &mut ExecutionContext,
    nomination: Option<Value>,
    player_id: &Wtf16,
    survives: bool,
) -> Result<Value, DayProblem> {
    let living_before = model::living_ids(state).len();
    let death = if survives {
        None
    } else {
        death::kill(
            state,
            context,
            player_id,
            "execution",
            "day",
            model::day_number(state),
        )
    };
    let death_id = death
        .as_ref()
        .and_then(|death| model::string(death, "id"))
        .map_or(Value::Null, Value::String);
    let execution = object(vec![
        ("playerId", Value::String(player_id.clone())),
        ("cause", text_value("vote")),
        ("at", Value::String(context.at.clone())),
        (
            "nominationId",
            nomination
                .as_ref()
                .and_then(|nomination| model::string(nomination, "id"))
                .map_or(Value::Null, Value::String),
        ),
        ("deathId", death_id),
    ]);
    let mut recorded = execution.clone();
    model::remove(&mut recorded, "nominationId");
    model::with_state_object(state, |root| {
        if let Some(day) = model::field_mut(root, "day") {
            set(day, "execution", execution.clone());
            set(day, "ended", Value::Bool(true));
            set(day, "open", Value::Bool(false));
            set(day, "activeNominationId", Value::Null);
        }
        model::push(root, "executions", recorded.clone());
    });
    let real_death = death
        .as_ref()
        .is_some_and(|death| !death::is_registered_death(death));
    if real_death {
        let role = model::player_role(state, player_id);
        if role.as_deref().and_then(roles::team_of) == Some(Team::Demon) {
            death::resolve_demon_death(state, context, player_id, "execution", living_before);
        }
        trigger_minstrel(state, context, player_id);
    }
    death::check_win(state, false, context);
    // Mastermind r2993: an execution on the extra day decides the game.
    super::mastermind::resolve_after_execution(state, player_id, context);
    let death_value = death.clone().unwrap_or(Value::Null);
    let consequence = if death.is_some() {
        "death"
    } else {
        "prevented"
    };
    super::setup::add_setup_log(
        state,
        context,
        "execution",
        &format!("Казнь: {}", model::name_of(state, player_id)),
        if death.is_some() {
            "Казнён и умер."
        } else {
            "Игрок был уже мёртв: смерть не наступила."
        },
        Some(player_id),
        false,
    );
    model::with_state_object(state, |root| {
        if let Some(Value::Array(log)) = model::field_mut(root, "log")
            && let Some(latest) = log.last_mut()
        {
            model::set(latest, "consequence", text_value(consequence));
        }
    });
    Ok(object(vec![
        ("execution", execution),
        ("death", death_value),
        ("livingBefore", Value::Number(living_before as f64)),
    ]))
}

pub fn execute(
    state: &mut State,
    context: &mut ExecutionContext,
    nomination_id: &str,
    survives: bool,
) -> Result<Value, DayProblem> {
    if day_value(state).is_some_and(|day| {
        model::get(day, "execution").is_some_and(|value| !matches!(value, Value::Null))
    }) {
        return Err(DayProblem::new("error.23", "Сегодня уже была казнь."));
    }
    if day_value(state).is_some_and(|day| model::boolean(day, "ended").unwrap_or(false)) {
        return Err(DayProblem::new("error.8", "День уже завершён."));
    }
    let leader = leader(state);
    let Some(nomination) = leader.nomination else {
        return Err(DayProblem::new("error.24", "Нет номинации с голосами."));
    };
    if leader.tie {
        return Err(DayProblem::new(
            "error.25",
            "Ничья на максимуме: казни нет.",
        ));
    }
    if leader.below_threshold {
        return Err(DayProblem::new("error.26", "Голосов меньше порога."));
    }
    if model::string(&nomination, "id")
        .and_then(|value| value.to_utf8().ok())
        .as_deref()
        != Some(nomination_id)
    {
        return Err(DayProblem::new(
            "error.27",
            "Казнить можно только единоличного лидера.",
        ));
    }
    let nominee = model::string(&nomination, "nomineeId").unwrap_or_default();
    if survives && !pacifist_allows(state, &nominee) {
        return Err(DayProblem::new(
            "error.57",
            "Выжить при казни может только добрый игрок при живом и здоровом Пацифисте.",
        ));
    }
    finish_execution(state, context, Some(nomination), &nominee, survives)
}

pub fn execute_by_decision(
    state: &mut State,
    context: &mut ExecutionContext,
    player_id: &Wtf16,
    survives: bool,
) -> Result<Value, DayProblem> {
    if model::phase(state) != "day" {
        return Err(DayProblem::new("error.7", "Сейчас не день."));
    }
    if day_value(state).is_some_and(|day| model::boolean(day, "ended").unwrap_or(false)) {
        return Err(DayProblem::new("error.8", "День уже завершён."));
    }
    if day_value(state)
        .and_then(|day| model::get(day, "execution"))
        .is_some_and(|execution| !matches!(execution, Value::Null))
    {
        return Err(DayProblem::new("error.8", "Казнь уже была сегодня."));
    }
    if survives && !pacifist_allows(state, player_id) {
        return Err(DayProblem::new(
            "error.57",
            "Выжить при казни может только добрый игрок при живом и здоровом Пацифисте.",
        ));
    }
    finish_execution(state, context, None, player_id, survives)
}

fn add_day_log(
    state: &mut State,
    context: &mut ExecutionContext,
    kind: &str,
    title: &str,
    detail: &str,
    player: Option<&Wtf16>,
) {
    let phase = format!("День {}", model::day_number(state).max(1));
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
        ("phase", text_value(&phase)),
        ("kind", text_value(kind)),
        ("title", text_value(title)),
        ("detail", text_value(detail)),
        (
            "playerId",
            player.map_or(Value::Null, |id| Value::String(id.clone())),
        ),
        ("secret", Value::Bool(false)),
    ]);
    model::add_log(state, log);
}

fn inheritance_value(value: super::death::Inheritance) -> Value {
    match value {
        super::death::Inheritance::None => object(vec![("inherited", Value::Bool(false))]),
        super::death::Inheritance::Inherited { heir, via } => object(vec![
            ("inherited", Value::Bool(true)),
            ("playerId", Value::String(heir)),
            ("via", text_value(via)),
        ]),
        super::death::Inheritance::Pending(options) => object(vec![
            ("inherited", Value::Bool(false)),
            (
                "pendingInheritance",
                object(vec![
                    ("kind", text_value("demon-inheritance")),
                    ("options", Value::Array(options)),
                ]),
            ),
        ]),
    }
}

pub fn use_slayer(
    state: &mut State,
    context: &mut ExecutionContext,
    slayer: &Wtf16,
    target: &Wtf16,
    registrations: &Registrations,
) -> Result<Value, DayProblem> {
    if model::phase(state) != "day" {
        return Err(DayProblem::new("error.7", "Сейчас не день."));
    }
    let effective = model::player(state, slayer)
        .and_then(model::effective_role)
        .unwrap_or_default();
    if effective != "slayer" && model::player_role(state, slayer).as_deref() != Some("slayer") {
        return Err(DayProblem::new("error.17", "Этот игрок не Истребитель."));
    }
    if !model::is_alive(state, slayer) {
        return Err(DayProblem::new(
            "error.29",
            "Истребитель не может действовать.",
        ));
    }
    if model::used_flag(state, slayer, "slayer") {
        return Err(DayProblem::new("error.18", "Способность уже использована."));
    }
    let impaired = is_impaired(state, slayer, crate::effects::state_at(state));
    let target_name = model::name_of(state, target);
    model::mark_used(state, slayer, "slayer");
    add_day_log(
        state,
        context,
        "ability",
        &format!("Истребитель выбирает {target_name}"),
        "Публичная попытка. Способность одноразовая.",
        None,
    );
    if model::player_role(state, target).as_deref() == Some("recluse")
        && registration::registers_as_demon(state, target, registrations)
    {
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
                text_value(&format!("День {}", model::day_number(state).max(1))),
            ),
            ("kind", text_value("choice")),
            (
                "title",
                text_value(
                    "Шпион или Отшельник может регистрироваться иначе: ведущий выбирает, как способность видит этого игрока.",
                ),
            ),
            ("detail", text_value("Отшельник регистрируется как Демон")),
            ("playerId", Value::String(target.clone())),
            ("secret", Value::Bool(true)),
            ("case", text_value("registration")),
        ]);
        model::add_log(state, log);
    }
    let hit = !impaired
        && model::is_alive(state, target)
        && registration::registers_as_demon(state, target, registrations);
    if !hit {
        add_day_log(
            state,
            context,
            "ability",
            "Истребитель промахивается",
            &format!("{target_name} не Демон (или уже мёртв)."),
            None,
        );
        return Ok(object(vec![
            ("ok", Value::Bool(true)),
            ("hit", Value::Bool(false)),
        ]));
    }
    let living_before = model::living_ids(state).len();
    let death = death::kill(
        state,
        context,
        target,
        "slayer",
        "day",
        model::day_number(state),
    );
    let mut inheritance = None;
    if death
        .as_ref()
        .is_some_and(|death| !death::is_registered_death(death))
        && model::player_role(state, target)
            .as_deref()
            .and_then(super::roles::team_of)
            == Some(super::roles::Team::Demon)
    {
        inheritance = Some(death::resolve_demon_death(
            state,
            context,
            target,
            "slayer",
            living_before,
        ));
    }
    death::check_win(state, false, context);
    Ok(object(vec![
        ("ok", Value::Bool(true)),
        ("hit", Value::Bool(true)),
        ("death", death.unwrap_or(Value::Null)),
        (
            "inheritance",
            inheritance.map(inheritance_value).unwrap_or(Value::Null),
        ),
    ]))
}

/// Records today's public Gossip statement and whether it was true. The
/// statement is judged now; its consequence waits for the night.
pub fn gossip_statement(
    state: &mut State,
    context: &mut ExecutionContext,
    truth: bool,
) -> Result<Value, DayProblem> {
    if model::phase(state) != "day" {
        return Err(DayProblem::new("error.7", "Сейчас не день."));
    }
    let Some(day) = day_value(state) else {
        return Err(DayProblem::new("error.7", "Сейчас не день."));
    };
    if model::boolean(day, "ended").unwrap_or(false) {
        return Err(DayProblem::new("error.8", "День уже завершён."));
    }
    let Some(gossip) = super::gossip::living_holder(state) else {
        return Err(DayProblem::new("error.29", "Сплетницы нет в игре."));
    };
    let number = model::day_number(state);
    if super::gossip::statement_day(state) == Some(number) {
        return Err(DayProblem::new(
            "error.29",
            "Заявление уже записано на этот день.",
        ));
    }
    let record = object(vec![
        ("day", Value::Number(f64::from(number))),
        ("truth", Value::Bool(truth)),
        ("playerId", Value::String(gossip)),
    ]);
    model::with_state_object(state, |root| set(root, "gossip", record.clone()));
    let detail = if truth {
        "Заявление истинно. Ночью ведущий разрешает последствие."
    } else {
        "Заявление ложно. Ночью ведущий разрешает последствие."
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
        ("phase", text_value(&format!("День {}", number.max(1)))),
        ("kind", text_value("ability")),
        ("title", text_value("Сплетница делает заявление")),
        ("detail", text_value(detail)),
        ("playerId", Value::Null),
        ("secret", Value::Bool(true)),
    ]);
    model::add_log(state, log);
    Ok(object(vec![("ok", Value::Bool(true)), ("gossip", record)]))
}

pub fn end_day(state: &mut State, context: &mut ExecutionContext) -> Result<Value, DayProblem> {
    let due = crate::query::run(state, "madnessReviewsDue", &Value::Null)
        .ok()
        .and_then(|value| match value {
            Value::Array(items) => Some(items),
            _ => None,
        })
        .unwrap_or_default();
    if !due.is_empty() {
        return Err(DayProblem::new(
            "error.66",
            &format!("Проверьте безумие у игроков: {}.", due.len()),
        ));
    }
    super::juggler::remember_day(state);
    if model::phase(state) != "day" {
        return Err(DayProblem::new("error.7", "Сейчас не день."));
    }
    // Mastermind r2993: no execution on the extra day means good wins.
    if super::mastermind::resolve_without_execution(state, context) {
        return Ok(model::get(state.value(), "winner")
            .cloned()
            .unwrap_or(Value::Null));
    }
    let had_execution = day_value(state)
        .and_then(|day| model::get(day, "execution"))
        .is_some_and(|execution| !matches!(execution, Value::Null));
    if !day_value(state).is_some_and(|day| model::boolean(day, "ended").unwrap_or(false)) {
        model::with_state_object(state, |root| {
            if let Some(day) = model::field_mut(root, "day") {
                set(day, "ended", Value::Bool(true));
                set(day, "open", Value::Bool(false));
                set(day, "activeNominationId", Value::Null);
            }
        });
    }
    if !had_execution {
        death::check_win(state, true, context);
    }
    if model::get(state.value(), "winner").is_some_and(|winner| !matches!(winner, Value::Null)) {
        return Ok(model::get(state.value(), "winner")
            .cloned()
            .unwrap_or(Value::Null));
    }
    let day_number = model::day_number(state);
    let nominations = nominations(state);
    let execution = day_value(state)
        .and_then(|day| model::get(day, "execution"))
        .cloned()
        .unwrap_or(Value::Null);
    let demon_died_today = model::string(&execution, "deathId")
        .and_then(|death_id| {
            model::array(state.value(), "deaths")
                .iter()
                .find(|death| model::string(death, "id").as_ref() == Some(&death_id))
        })
        .is_some_and(|death| {
            model::string(death, "roleId")
                .and_then(|role| role.to_utf8().ok())
                .as_deref()
                .and_then(super::roles::team_of)
                == Some(super::roles::Team::Demon)
        });
    let next_night = (model::night_number(state).max(day_number)) + 1;
    let demon_changed = model::get(state.value(), "night")
        .and_then(|night| model::get(night, "demonChanged"))
        .is_some_and(|value| matches!(value, Value::Bool(true)));
    model::with_state_object(state, |root| {
        set(
            root,
            "lastDay",
            object(vec![
                ("number", Value::Number(f64::from(day_number))),
                ("nominations", Value::Array(nominations)),
                ("execution", execution),
            ]),
        );
        if let Some(night) = model::field_mut(root, "night") {
            set(night, "number", Value::Number(f64::from(next_night)));
            set(night, "queue", Value::Array(Vec::new()));
            set(night, "currentIndex", Value::Number(0.0));
            set(night, "demonChanged", Value::Bool(false));
        }
        if let Some(day) = model::field_mut(root, "day") {
            set(day, "number", Value::Number(f64::from(next_night)));
            set(day, "morning", Value::Array(Vec::new()));
            set(day, "nominations", Value::Array(Vec::new()));
            set(day, "activeNominationId", Value::Null);
            set(day, "execution", Value::Null);
            set(day, "ended", Value::Bool(false));
            set(day, "open", Value::Bool(false));
        }
    });
    model::set_text(state, "phase", "night");
    let mut queue = super::night::build_queue(state);
    let has_change_step = queue
        .iter()
        .any(|step| model::string_eq(step, "system", "demonchange"));
    let night_change_wake = crate::rulesets::RulesetVersion::parse(
        &context.ruleset_version.to_utf8().unwrap_or_default(),
    )
    .is_some_and(crate::rulesets::repeats_demon_wake);
    if demon_changed && !has_change_step && (demon_died_today || night_change_wake) {
        let day_wake = demon_died_today;
        let order = if day_wake { 2.5 } else { 3.5 };
        let step = object(vec![
            (
                "key",
                text_value(&format!("n{next_night}-{order}-demonchange-all")),
            ),
            ("kind", text_value("system")),
            ("system", text_value("demonchange")),
            ("roleId", Value::Null),
            ("actorId", Value::Null),
            ("actorIds", Value::Array(Vec::new())),
            ("order", Value::Number(order)),
            ("targetMode", text_value("none")),
            ("infoKind", text_value("note")),
            ("targetIds", Value::Array(Vec::new())),
            ("given", Value::Null),
            ("result", Value::Null),
            (
                "note",
                text_value(if day_wake {
                    "Демон сменился. Разбудите нового Демона, покажите жетон «Ты — Демон», затем жетон Чёрта. Новый Демон действует этой ночью."
                } else {
                    "Демон сменился. Разбудите нового Демона и покажите жетон Чёрта. Новый Демон не действует этой ночью повторно."
                }),
            ),
            ("pending", Value::Null),
            ("done", Value::Bool(false)),
            ("skipped", Value::Bool(false)),
            ("completedAt", Value::Null),
            (
                "noteKey",
                text_value(if day_wake {
                    "note.demonChangedDay"
                } else {
                    "note.demonChanged"
                }),
            ),
        ]);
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
    model::with_state_object(state, |root| {
        if let Some(night) = model::field_mut(root, "night") {
            set(night, "queue", Value::Array(queue));
        }
    });
    super::setup::add_setup_log(
        state,
        context,
        "phase",
        &format!("Ночь {next_night}"),
        "Город засыпает. Разбудите роли по порядку.",
        None,
        false,
    );
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tb::setup::tests_support::{finish_night_queue, game, with_bluffs};

    #[test]
    fn a_minion_execution_makes_everyone_else_drunk() {
        let mut state = game(5, &["minstrel", "chef", "empath", "poisoner", "imp"]);
        let assign = |state: &mut State, id: &str, role: &str, team: &str| {
            model::with_player(state, &Wtf16::from_utf8(id), |player| {
                model::set(player, "roleId", text_value(role));
                model::set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "minstrel", "good");
        assign(&mut state, "2", "chef", "good");
        assign(&mut state, "3", "empath", "good");
        assign(&mut state, "4", "poisoner", "evil");
        assign(&mut state, "5", "imp", "evil");
        model::set_text(&mut state, "phase", "day");
        model::with_state_object(&mut state, |root| {
            if let Some(day) = model::field_mut(root, "day") {
                model::set(day, "number", Value::Number(1.0));
            } else {
                model::set(root, "day", object(vec![("number", Value::Number(1.0))]));
            }
        });
        let mut context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        trigger_minstrel(&mut state, &mut context, &Wtf16::from_utf8("4"));
        let effects = model::array(state.value(), "effects");
        assert_eq!(effects.len(), 4);
        for effect in effects {
            assert_eq!(
                model::string(effect, "kind"),
                Some(Wtf16::from_utf8("drunk"))
            );
            assert_ne!(
                model::string(effect, "targetId"),
                Some(Wtf16::from_utf8("1")),
                "the Minstrel is not drunk"
            );
            let expires = model::get(effect, "expires").expect("expiry");
            assert_eq!(model::integer(expires, "number"), Some(3));
        }
    }

    #[test]
    fn the_pacifist_spares_a_good_execution() {
        let mut state = game(5, &["pacifist", "chef", "empath", "poisoner", "imp"]);
        let assign = |state: &mut State, id: &str, role: &str, team: &str| {
            model::with_player(state, &Wtf16::from_utf8(id), |player| {
                model::set(player, "roleId", text_value(role));
                model::set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "pacifist", "good");
        assign(&mut state, "2", "chef", "good");
        assign(&mut state, "3", "empath", "good");
        assign(&mut state, "4", "poisoner", "evil");
        assign(&mut state, "5", "imp", "evil");
        model::set_text(&mut state, "phase", "day");
        model::with_state_object(&mut state, |root| {
            if let Some(day) = model::field_mut(root, "day") {
                model::set(day, "number", Value::Number(1.0));
            } else {
                model::set(root, "day", object(vec![("number", Value::Number(1.0))]));
            }
        });
        let mut context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        assert!(
            execute_by_decision(&mut state, &mut context, &Wtf16::from_utf8("4"), true).is_err(),
            "the Pacifist cannot spare an evil player"
        );
        let result = execute_by_decision(&mut state, &mut context, &Wtf16::from_utf8("2"), true)
            .expect("the good execution is spared");
        assert!(matches!(
            model::get(&result, "death"),
            Some(Value::Null) | None
        ));
        assert!(model::is_alive(&state, &Wtf16::from_utf8("2")));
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
        finish_night_queue(&mut state);
        crate::tb::night::end_night(&mut state, &mut context).unwrap();
        open_nominations(&mut state).unwrap();
        (state, context)
    }

    fn seat(state: &State, role_id: &str) -> Wtf16 {
        model::actors(state, role_id).first().cloned().unwrap()
    }

    #[test]
    fn a_nomination_records_the_threshold() {
        let (mut state, mut context) = started(
            6,
            &["soldier", "mayor", "virgin", "recluse", "poisoner", "imp"],
        );
        let nominator = model::order(&state)[0].clone();
        let nominee = model::order(&state)[1].clone();
        nominate(&mut state, &mut context, &nominator, &nominee, &Vec::new()).unwrap();
        let list = nominations(&state);
        assert_eq!(list.len(), 1);
        assert_eq!(model::integer(&list[0], "threshold"), Some(3));
    }

    #[test]
    fn recording_votes_uses_the_live_and_dead_ledger() {
        let (mut state, mut context) = started(
            6,
            &["soldier", "mayor", "virgin", "recluse", "poisoner", "imp"],
        );
        let nominator = model::order(&state)[0].clone();
        let nominee = model::order(&state)[1].clone();
        nominate(&mut state, &mut context, &nominator, &nominee, &Vec::new()).unwrap();
        let id = model::string(&nominations(&state)[0], "id").unwrap();
        let voters = model::living_ids(&state);
        let nomination = record_votes(
            &mut state,
            &mut context,
            &id.to_utf8().unwrap_or_default(),
            &voters,
            &Vec::new(),
        )
        .unwrap();
        assert_eq!(
            model::integer(&nomination, "count"),
            Some(voters.len() as u32)
        );
        assert!(model::boolean(&nomination, "recorded").unwrap());
    }

    #[test]
    fn a_dead_vote_token_is_spent_only_once() {
        let (mut state, mut context) = started(
            6,
            &["soldier", "mayor", "virgin", "recluse", "poisoner", "imp"],
        );
        let nominator = model::order(&state)[0].clone();
        let nominee = model::order(&state)[1].clone();
        nominate(&mut state, &mut context, &nominator, &nominee, &Vec::new()).unwrap();
        let id = model::string(&nominations(&state)[0], "id").unwrap();
        let spent = model::order(&state)[2].clone();
        let available = model::order(&state)[3].clone();
        for (voter, token) in [(&spent, false), (&available, true)] {
            model::with_player(&mut state, voter, |player| {
                model::set(player, "alive", Value::Bool(false));
                model::set(player, "voteToken", Value::Bool(token));
            });
        }
        let nomination = record_votes(
            &mut state,
            &mut context,
            &id.to_utf8().unwrap_or_default(),
            &[spent.clone(), available.clone()],
            &Vec::new(),
        )
        .unwrap();
        assert_eq!(model::integer(&nomination, "count"), Some(1));
        assert_eq!(
            model::boolean(model::player(&state, &available).unwrap(), "voteToken"),
            Some(false)
        );
    }

    #[test]
    fn a_virgin_executes_a_townsfolk_nominator() {
        let (mut state, mut context) = started(
            6,
            &["soldier", "mayor", "virgin", "recluse", "poisoner", "imp"],
        );
        let virgin = seat(&state, "virgin");
        let nominator = model::actors(&state, "soldier")[0].clone();
        let result = nominate(&mut state, &mut context, &nominator, &virgin, &Vec::new()).unwrap();
        assert!(result.virgin_triggered);
        assert!(!model::is_alive(&state, &nominator));
    }

    #[test]
    fn a_spy_can_register_as_townsfolk_for_the_virgin() {
        let (mut state, mut context) =
            started(6, &["soldier", "mayor", "virgin", "recluse", "spy", "imp"]);
        let virgin = seat(&state, "virgin");
        let spy = seat(&state, "spy");
        let registrations = vec![(spy.clone(), "good".to_string())];
        let result = nominate(&mut state, &mut context, &spy, &virgin, &registrations).unwrap();
        assert!(result.virgin_triggered);
        assert!(!model::is_alive(&state, &spy));
    }

    fn zombuul_day() -> (State, ExecutionContext) {
        let mut state = game(5, &["zombuul", "chef", "empath", "soldier", "mayor"]);
        let assign = |state: &mut State, id: &str, role: &str, team: &str| {
            model::with_player(state, &Wtf16::from_utf8(id), |player| {
                model::set(player, "roleId", text_value(role));
                model::set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "zombuul", "evil");
        assign(&mut state, "2", "chef", "good");
        assign(&mut state, "3", "empath", "good");
        assign(&mut state, "4", "soldier", "good");
        assign(&mut state, "5", "mayor", "good");
        model::with_state_object(&mut state, |root| {
            model::set(
                root,
                "script",
                object(vec![
                    ("id", text_value("bmr")),
                    ("name", text_value("Blood on the Clocktower")),
                    ("edition", text_value("bmr")),
                    (
                        "roles",
                        Value::Array(
                            ["zombuul", "chef", "empath", "soldier", "mayor"]
                                .iter()
                                .map(|role| text_value(role))
                                .collect(),
                        ),
                    ),
                ]),
            );
            model::set(root, "night", object(vec![("number", Value::Number(2.0))]));
            model::set(
                root,
                "day",
                object(vec![
                    ("number", Value::Number(2.0)),
                    ("morning", Value::Array(Vec::new())),
                    ("nominations", Value::Array(Vec::new())),
                    ("activeNominationId", Value::Null),
                    ("execution", Value::Null),
                    ("ended", Value::Bool(false)),
                    ("open", Value::Bool(true)),
                ]),
            );
            model::set(root, "deaths", Value::Array(Vec::new()));
            model::set(root, "executions", Value::Array(Vec::new()));
            model::set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "day");
        model::with_player(&mut state, &Wtf16::from_utf8("1"), |player| {
            model::set(player, "registeredDead", Value::Bool(true));
            model::set(player, "voteToken", Value::Bool(true));
        });
        let context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        (state, context)
    }

    #[test]
    fn a_registered_dead_zombuul_cannot_nominate_but_votes_once() {
        let (mut state, mut context) = zombuul_day();
        let zombuul = Wtf16::from_utf8("1");
        let nominee = Wtf16::from_utf8("2");
        let rejected = match nominate(&mut state, &mut context, &zombuul, &nominee, &Vec::new()) {
            Ok(_) => panic!("the registered-dead Zombuul nominated"),
            Err(rejected) => rejected,
        };
        assert_eq!(rejected.error_code, "error.10");

        nominate(
            &mut state,
            &mut context,
            &Wtf16::from_utf8("3"),
            &nominee,
            &Vec::new(),
        )
        .unwrap();
        let id = model::string(&nominations(&state)[0], "id")
            .unwrap()
            .to_utf8()
            .unwrap_or_default();
        let vote = record_votes(
            &mut state,
            &mut context,
            &id,
            std::slice::from_ref(&zombuul),
            &Vec::new(),
        )
        .unwrap();
        assert_eq!(model::integer(&vote, "count"), Some(1));
        assert_eq!(
            model::boolean(model::player(&state, &zombuul).unwrap(), "voteToken"),
            Some(false)
        );

        nominate(
            &mut state,
            &mut context,
            &Wtf16::from_utf8("4"),
            &Wtf16::from_utf8("5"),
            &Vec::new(),
        )
        .unwrap();
        let second_id = model::string(&nominations(&state)[1], "id")
            .unwrap()
            .to_utf8()
            .unwrap_or_default();
        let second = record_votes(
            &mut state,
            &mut context,
            &second_id,
            std::slice::from_ref(&zombuul),
            &Vec::new(),
        )
        .unwrap();
        assert_eq!(model::integer(&second, "count"), Some(0));
    }

    #[test]
    fn the_slayer_hits_a_zombuul_and_the_first_death_is_registered() {
        let (mut state, mut context) = zombuul_day();
        let zombuul = Wtf16::from_utf8("1");
        let slayer = Wtf16::from_utf8("4");
        model::with_player(&mut state, &zombuul, |player| {
            model::set(player, "registeredDead", Value::Bool(false));
        });
        model::with_player(&mut state, &slayer, |player| {
            model::set(player, "roleId", text_value("slayer"));
            model::set(player, "team", text_value("good"));
        });
        let result = use_slayer(&mut state, &mut context, &slayer, &zombuul, &Vec::new()).unwrap();
        assert_eq!(model::boolean(&result, "hit"), Some(true));
        assert!(model::is_alive(&state, &zombuul));
        assert_eq!(
            model::boolean(model::player(&state, &zombuul).unwrap(), "registeredDead"),
            Some(true)
        );
        let deaths = model::array(state.value(), "deaths");
        assert_eq!(deaths.len(), 1);
        assert!(death::is_registered_death(&deaths[0]));
    }
}

/// Re-opens a seat's role handoff: the claim and its displayed name are cleared
/// and the reason is appended to the correction history.
pub fn recover_claim(
    state: &mut State,
    context: &mut ExecutionContext,
    player_id: &Wtf16,
    reason: &str,
) -> Result<(), DayProblem> {
    if model::player(state, player_id).is_none() || reason.trim().is_empty() {
        return Err(DayProblem::new(
            "error.16",
            "A player and reason are required.",
        ));
    }
    model::with_player(state, player_id, |player| {
        set(player, "claimed", Value::Bool(false));
        set(player, "name", text_value(""));
    });
    model::with_state_object(state, |root| {
        model::push(
            root,
            "corrections",
            object(vec![
                ("kind", text_value("claim")),
                ("playerId", Value::String(player_id.clone())),
                ("reason", text_value(reason)),
                ("at", Value::String(context.at.clone())),
            ]),
        );
    });
    super::setup::add_setup_log(
        state,
        context,
        "correction",
        "Role handoff reopened",
        reason,
        Some(player_id),
        true,
    );
    Ok(())
}

/// Why a madness penalty could not be recorded, or the choice the host must
/// answer first.
pub enum MadnessOutcome {
    Allowed(Value),
    Choice {
        choice: Value,
        error_code: Option<&'static str>,
        reason: String,
    },
    Rejected(DayProblem),
}

fn day_or_night_guard(state: &State) -> Option<DayProblem> {
    if model::get(state.value(), "winner").is_some_and(|winner| !matches!(winner, Value::Null)) {
        return Some(DayProblem::new("error.6", "Игра уже окончена."));
    }
    if !matches!(model::phase(state).as_str(), "day" | "night") {
        return Some(DayProblem::new("error.7", "Сейчас не день."));
    }
    None
}

/// Records the Storyteller's madness decision. An `execute` decision resolves
/// through the normal madness execution path; `none` records the review only.
pub fn apply_madness_penalty(
    state: &mut State,
    context: &mut ExecutionContext,
    player_id: &Wtf16,
    penalty: &str,
    reason: &str,
    effect_id: Option<&Wtf16>,
) -> MadnessOutcome {
    if let Some(problem) = day_or_night_guard(state) {
        return MadnessOutcome::Rejected(problem);
    }
    let at = crate::effects::state_at(state);
    let effect = crate::effects::active_effects(state, Some("madness"), at)
        .into_iter()
        .find(|effect| {
            effect.target_id.as_ref() == Some(player_id)
                && effect_id.is_none_or(|id| &effect.id == id)
        });
    let Some(effect) = effect else {
        return MadnessOutcome::Rejected(DayProblem::new(
            "error.62",
            "У игрока нет активного безумия.",
        ));
    };
    let start = model::get(&effect.raw, "start");
    if model::phase(state) == "night"
        && model::string_eq(&effect.raw, "madness", "cerenovus")
        && start.is_some_and(|start| {
            model::string_eq(start, "phase", "night")
                && model::integer(start, "number") == Some(model::night_number(state))
        })
    {
        return MadnessOutcome::Rejected(DayProblem::new(
            "error.73",
            "Безумие назначено этой ночью: решение принимается на следующий день или ночь.",
        ));
    }
    const PENALTIES: [&str; 2] = ["execute", "none"];
    if !PENALTIES.contains(&penalty) {
        let options = Value::Array(PENALTIES.iter().map(|value| text_value(value)).collect());
        return MadnessOutcome::Choice {
            choice: object(vec![
                ("kind", text_value("info")),
                ("options", options.clone()),
                ("context", object(vec![("options", options)])),
            ]),
            error_code: Some("error.63"),
            reason: "Выберите законный штраф за безумие: казнь или без последствий.".to_string(),
        };
    }
    let text = reason.trim();
    if text.is_empty() {
        return MadnessOutcome::Rejected(DayProblem::new(
            "error.64",
            "Укажите причину решения ведущего.",
        ));
    }
    let number = model::day_number(state);
    let decided_day = model::integer(&effect.raw, "decidedDay");
    let decided_penalty =
        model::string(&effect.raw, "decidedPenalty").and_then(|value| value.to_utf8().ok());
    let can_upgrade = decided_day == Some(number)
        && decided_penalty.as_deref() == Some("none")
        && penalty == "execute";
    if decided_day == Some(number) && !can_upgrade {
        return MadnessOutcome::Rejected(DayProblem::new(
            "error.65",
            "Решение по этому безумию уже записано сегодня.",
        ));
    }
    let mut death = Value::Null;
    if penalty == "execute" {
        match execute_by_madness(state, context, player_id) {
            Ok(result) => {
                death = model::get(&result, "death").cloned().unwrap_or(Value::Null);
            }
            Err(problem) => return MadnessOutcome::Rejected(problem),
        }
    }
    let effect_id = effect.id.clone();
    model::with_state_object(state, |root| {
        if let Some(Value::Array(effects)) = model::field_mut(root, "effects")
            && let Some(stored) = effects
                .iter_mut()
                .find(|stored| model::string(stored, "id").as_ref() == Some(&effect_id))
        {
            set(stored, "decidedDay", Value::Number(f64::from(number)));
            set(stored, "decidedPenalty", text_value(penalty));
            set(stored, "decidedReason", text_value(text));
        }
    });
    let name = match model::player(state, player_id) {
        Some(_) => model::name_of(state, player_id),
        None => player_id.to_utf8().unwrap_or_default(),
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
                "day" => format!("День {}", model::day_number(state).max(1)),
                "night" => format!("Ночь {}", model::night_number(state).max(1)),
                "over" => "Итог".to_string(),
                _ => "Подготовка".to_string(),
            }),
        ),
        ("kind", text_value("ability")),
        ("title", text_value(&format!("Безумие: {name}"))),
        (
            "detail",
            text_value(&format!(
                "{}{text}",
                if penalty == "execute" {
                    "Ведущий казнил игрока. "
                } else {
                    "Ведущий не стал казнить. "
                }
            )),
        ),
        ("playerId", Value::String(player_id.clone())),
        ("secret", Value::Bool(true)),
        ("case", text_value("madness-penalty")),
    ]);
    model::add_log(state, log);
    MadnessOutcome::Allowed(object(vec![
        ("ok", Value::Bool(true)),
        ("penalty", text_value(penalty)),
        ("reason", text_value(text)),
        ("death", death),
    ]))
}

/// The madness execution: the day's single execution by day, and an
/// out-of-day execution at night (States r1039).
pub fn execute_by_madness(
    state: &mut State,
    context: &mut ExecutionContext,
    player_id: &Wtf16,
) -> Result<Value, DayProblem> {
    let phase_text = model::phase(state);
    if model::get(state.value(), "winner").is_some_and(|winner| !matches!(winner, Value::Null)) {
        return Err(DayProblem::new("error.6", "Игра уже окончена."));
    }
    if !matches!(phase_text.as_str(), "day" | "night") {
        return Err(DayProblem::new("error.7", "Сейчас не день."));
    }
    let night = phase_text == "night";
    if !night {
        if day_value(state).is_some_and(|day| {
            model::get(day, "execution").is_some_and(|value| !matches!(value, Value::Null))
        }) {
            return Err(DayProblem::new("error.23", "Сегодня уже была казнь."));
        }
        if day_value(state).is_some_and(|day| model::boolean(day, "ended").unwrap_or(false)) {
            return Err(DayProblem::new("error.8", "День уже завершён."));
        }
    }
    if model::player(state, player_id).is_none() {
        return Err(DayProblem::new("error.1", "Игрок не найден."));
    }
    let (phase, number) = if night {
        ("night", model::night_number(state).max(1))
    } else {
        ("day", model::day_number(state).max(1))
    };
    if !night {
        model::with_state_object(state, |root| {
            if let Some(day) = model::field_mut(root, "day") {
                set(
                    day,
                    "execution",
                    object(vec![
                        ("playerId", Value::String(player_id.clone())),
                        ("cause", text_value("madness")),
                        ("at", Value::String(context.at.clone())),
                        ("nominationId", Value::Null),
                        ("deathId", Value::Null),
                    ]),
                );
                set(day, "ended", Value::Bool(true));
                set(day, "open", Value::Bool(false));
                set(day, "activeNominationId", Value::Null);
            }
        });
    }
    let living_before = model::living_ids(state).len();
    let death = super::death::kill(state, context, player_id, "execution", phase, number);
    let death_id = death
        .as_ref()
        .and_then(|death| model::string(death, "id"))
        .map_or(Value::Null, Value::String);
    model::with_state_object(state, |root| {
        model::push(
            root,
            "executions",
            object(vec![
                ("playerId", Value::String(player_id.clone())),
                ("cause", text_value("madness")),
                ("at", Value::String(context.at.clone())),
                ("deathId", death_id.clone()),
            ]),
        );
        if !night
            && let Some(day) = model::field_mut(root, "day")
            && let Some(execution) = model::field_mut(day, "execution")
        {
            set(execution, "deathId", death_id);
        }
    });
    let real_death = death
        .as_ref()
        .is_some_and(|death| !super::death::is_registered_death(death));
    if real_death {
        let role = model::player_role(state, player_id);
        if role.as_deref().and_then(roles::team_of) == Some(Team::Demon) {
            super::death::resolve_demon_death(
                state,
                context,
                player_id,
                "execution",
                living_before,
            );
        }
        trigger_minstrel(state, context, player_id);
    }
    if model::script_is_edition(state, "snv") {
        super::nodashii::reconcile(state);
    }
    super::death::check_win(state, false, context);
    if model::get(state.value(), "winner").is_none_or(|winner| matches!(winner, Value::Null))
        && model::script_is_edition(state, "bmr")
        && super::mastermind::extra_day(state)
    {
        let good = model::alignment_of_player(state, player_id) != Some("evil");
        super::death::set_winner(
            state,
            if good { "evil" } else { "good" },
            "mastermind",
            context,
        );
    }
    let seat_name = model::name_of(state, player_id);
    let seat_name = if seat_name.is_empty() {
        format!(
            "Игрок {}",
            model::integer(
                model::player(state, player_id).unwrap_or(&Value::Null),
                "seat"
            )
            .unwrap_or_default()
        )
    } else {
        seat_name
    };
    super::setup::add_setup_log(
        state,
        context,
        "execution",
        &format!("Казнь: {seat_name}"),
        if death.is_some() {
            "Казнён и умер."
        } else {
            "Казнён, но смерть не наступила."
        },
        Some(player_id),
        false,
    );
    model::with_state_object(state, |root| {
        if let Some(Value::Array(log)) = model::field_mut(root, "log")
            && let Some(latest) = log.last_mut()
        {
            set(
                latest,
                "consequence",
                text_value(if death.is_some() {
                    "death"
                } else {
                    "prevented"
                }),
            );
        }
    });
    let execution = model::get(state.value(), "day")
        .and_then(|day| model::get(day, "execution"))
        .cloned()
        .unwrap_or(Value::Null);
    Ok(object(vec![
        ("ok", Value::Bool(true)),
        ("execution", execution),
        ("death", death.unwrap_or(Value::Null)),
    ]))
}

#[cfg(test)]
mod command_tests {
    use super::*;
    use crate::command::{Inputs, apply};
    use crate::state::{entries, field, text};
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

    fn day_state() -> State {
        let mut state = game(5, &["chef", "empath", "tinker", "soldier", "imp"]);
        model::with_player(&mut state, &key("3"), |player| {
            set(player, "roleId", text_value("tinker"));
        });
        model::with_state_object(&mut state, |root| {
            set(
                root,
                "script",
                object(vec![
                    ("id", text_value("custom")),
                    ("name", text_value("Day test")),
                    ("edition", text_value("custom")),
                    (
                        "roles",
                        Value::Array(
                            ["chef", "empath", "tinker", "soldier", "imp"]
                                .iter()
                                .map(|role| text_value(role))
                                .collect(),
                        ),
                    ),
                ]),
            );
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
            set(root, "corrections", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "day");
        state
    }

    fn add_madness(state: &mut State, target: &str) {
        let at = crate::effects::state_at(state);
        let effect =
            crate::effects::add_player_effect(state, "madness", &key("1"), &key(target), at, None);
        let id = m::string(&effect, "id").unwrap_or_default();
        model::with_state_object(state, |root| {
            if let Some(Value::Array(effects)) = model::field_mut(root, "effects")
                && let Some(stored) = effects
                    .iter_mut()
                    .find(|stored| m::string(stored, "id").as_ref() == Some(&id))
            {
                set(stored, "madness", text_value("mutant"));
            }
        });
    }

    #[test]
    fn recover_claim_reopens_the_seat_and_records_the_reason() {
        let mut state = day_state();
        model::with_player(&mut state, &key("1"), |player| {
            set(player, "claimed", Value::Bool(true));
            set(player, "name", text_value("Аня"));
        });
        let result = run(
            &mut state,
            r#"{"id":"rc-1","type":"recoverClaim","payload":{"playerId":"1","reason":"wrong token"}}"#,
        );
        assert_eq!(status(&result), "allowed", "{}", result.to_wire());
        assert!(!m::boolean(m::player(&state, &key("1")).unwrap(), "claimed").unwrap());
        assert!(m::name_of(&state, &key("1")).is_empty());
        assert_eq!(m::array(state.value(), "corrections").len(), 1);
    }

    #[test]
    fn recover_claim_requires_a_reason() {
        let mut state = day_state();
        let result = run(
            &mut state,
            r#"{"id":"rc-2","type":"recoverClaim","payload":{"playerId":"1"}}"#,
        );
        assert_eq!(status(&result), "rejected");
        assert_eq!(error_code(&result), "error.16");
    }

    #[test]
    fn recover_claim_rejects_after_the_game_is_over() {
        let mut state = day_state();
        model::with_state_object(&mut state, |root| {
            set(root, "winner", object(vec![("team", text_value("evil"))]));
        });
        model::set_text(&mut state, "phase", "over");
        let result = run(
            &mut state,
            r#"{"id":"rc-3","type":"recoverClaim","payload":{"playerId":"1","reason":"x"}}"#,
        );
        assert_eq!(status(&result), "rejected");
        assert_eq!(error_code(&result), "error.6");
    }

    #[test]
    fn tinker_death_kills_the_tinker_by_day() {
        let mut state = day_state();
        let result = run(
            &mut state,
            r#"{"id":"tk-1","type":"tinkerDeath","payload":{"playerId":"3"}}"#,
        );
        assert_eq!(status(&result), "allowed");
        assert!(!m::is_alive(&state, &key("3")));
        assert_eq!(m::array(state.value(), "deaths").len(), 1);
    }

    #[test]
    fn tinker_death_rejects_a_non_tinker() {
        let mut state = day_state();
        let result = run(
            &mut state,
            r#"{"id":"tk-2","type":"tinkerDeath","payload":{"playerId":"1"}}"#,
        );
        assert_eq!(status(&result), "rejected");
        assert_eq!(error_code(&result), "error.58");
    }

    #[test]
    fn madness_penalty_records_a_review_without_execution() {
        let mut state = day_state();
        add_madness(&mut state, "2");
        let result = run(
            &mut state,
            r#"{"id":"mp-1","type":"madnessPenalty","payload":{"playerId":"2","penalty":"none","reason":"was mad enough"}}"#,
        );
        assert_eq!(status(&result), "allowed");
        let effect = &m::array(state.value(), "effects")[0];
        assert_eq!(m::string(effect, "decidedPenalty"), Some(key("none")));
        assert!(m::is_alive(&state, &key("2")));
    }

    #[test]
    fn madness_penalty_rejects_a_second_decision_the_same_day() {
        let mut state = day_state();
        add_madness(&mut state, "2");
        let first = run(
            &mut state,
            r#"{"id":"mp-2","type":"madnessPenalty","payload":{"playerId":"2","penalty":"none","reason":"ok"}}"#,
        );
        assert_eq!(status(&first), "allowed");
        let second = run(
            &mut state,
            r#"{"id":"mp-3","type":"madnessPenalty","payload":{"playerId":"2","penalty":"none","reason":"again"}}"#,
        );
        assert_eq!(status(&second), "rejected");
        assert_eq!(error_code(&second), "error.65");
    }

    #[test]
    fn madness_penalty_offers_the_legal_penalties_for_an_illegal_one() {
        let mut state = day_state();
        add_madness(&mut state, "2");
        let result = run(
            &mut state,
            r#"{"id":"mp-4","type":"madnessPenalty","payload":{"playerId":"2","penalty":"kill","reason":"x"}}"#,
        );
        assert_eq!(status(&result), "requires-storyteller-choice");
        assert_eq!(error_code(&result), "error.63");
    }

    #[test]
    fn madness_penalty_executes_the_player_for_the_day() {
        let mut state = day_state();
        add_madness(&mut state, "2");
        let result = run(
            &mut state,
            r#"{"id":"mp-5","type":"madnessPenalty","payload":{"playerId":"2","penalty":"execute","reason":"broke madness"}}"#,
        );
        assert_eq!(status(&result), "allowed", "{}", result.to_wire());
        assert!(!m::is_alive(&state, &key("2")));
        let execution = m::get(m::get(state.value(), "day").unwrap(), "execution").unwrap();
        assert_eq!(m::string(execution, "cause"), Some(key("madness")));
    }
}
