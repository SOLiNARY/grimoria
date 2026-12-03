//! Night-outcome recording for Bad Moon Rising and Sects & Violets.
//!
//! TypeScript reference: `bmr.ts` (`recordBmrOutcome`, `resurrectPlayer`) and
//! `sv.ts` (`recordSvOutcome`, `reconcileVigormortisPoison`). The host marks
//! the deaths and the optional resurrection/poison after the step itself
//! resolved; these functions validate that mark against the step's ability,
//! apply it through the shared death path, and run the same win check.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{self, AtPhase, DeadAt};
use crate::kernel::ExecutionContext;
use crate::state::State;

use super::model::{self, object, set, text_value};
use super::night;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OutcomeProblem {
    pub error_code: &'static str,
    pub reason: String,
}

impl OutcomeProblem {
    fn new(error_code: &'static str, reason: &str) -> Self {
        Self {
            error_code,
            reason: reason.to_string(),
        }
    }
}

fn id_of(value: Option<&Value>) -> Option<Wtf16> {
    match value {
        Some(Value::String(value)) if !value.as_code_units().is_empty() => Some(value.clone()),
        _ => None,
    }
}

fn ids_of(value: Option<&Value>) -> Vec<Wtf16> {
    match value {
        Some(Value::Array(values)) => model::string_ids(values),
        _ => Vec::new(),
    }
}

fn current_at(state: &State) -> DeadAt {
    effects::state_at(state)
}

fn current_at_parts(state: &State) -> (&'static str, u32) {
    super::corrections::current_at(state)
}

fn step_by_key(state: &State, key: &str) -> Option<Value> {
    night::night_queue(state)
        .into_iter()
        .find(|step| model::string_eq(step, "key", key))
}

fn role_edition_is(role: &str, edition: crate::registry::Edition) -> bool {
    model::role_edition(role) == Some(edition)
}

fn step_edition(step: &Value, role: &str, edition: crate::registry::Edition) -> bool {
    model::boolean(step, edition.as_str()).unwrap_or(false) || role_edition_is(role, edition)
}

/// Roles that own killing abilities in the outcome panel (`role.ts`).
fn can_kill(step: &Value, role: &str) -> bool {
    model::boolean(step, "canKill").unwrap_or(false)
        || matches!(
            role,
            "assassin"
                | "fanggu"
                | "godfather"
                | "gossip"
                | "moonchild"
                | "nodashii"
                | "po"
                | "shabaloth"
                | "tinker"
                | "vigormortis"
                | "vortox"
                | "zombuul"
                | "pithag"
        )
}

fn can_resurrect(step: &Value, role: &str) -> bool {
    model::boolean(step, "canResurrect").unwrap_or(false)
        || matches!(role, "professor" | "shabaloth")
}

fn max_targets(step: &Value, role: &str) -> Option<u32> {
    if let Some(value) = model::number(step, "maxTargets") {
        return Some(value as u32);
    }
    match role {
        "po" => Some(3),
        _ => None,
    }
}

fn chosen_targets(step: &Value) -> Vec<Wtf16> {
    model::string_ids(model::array(step, "targetIds"))
}

fn is_outsider(state: &State, id: &Wtf16) -> bool {
    model::player_role(state, id)
        .as_deref()
        .and_then(crate::registry::team_of)
        == Some(crate::registry::Team::Outsider)
}

fn is_minion(state: &State, id: &Wtf16) -> bool {
    model::player_role(state, id)
        .as_deref()
        .and_then(crate::registry::team_of)
        == Some(crate::registry::Team::Minion)
}

fn is_demon_role(role: &str) -> bool {
    matches!(
        role,
        "fanggu" | "nodashii" | "vigormortis" | "vortox" | "po" | "pukka" | "shabaloth" | "zombuul"
    )
}

fn is_bmr_demon(role: &str) -> bool {
    matches!(role, "po" | "pukka" | "shabaloth" | "zombuul")
}

fn goon_id(state: &State) -> Option<Wtf16> {
    model::ordered(state)
        .into_iter()
        .find(|(_, player)| {
            model::role_of(player).as_deref() == Some("goon")
                && model::boolean(player, "alive").unwrap_or(false)
        })
        .map(|(id, _)| id)
}

/// The Goon effect from this night, if the chooser picked the Goon first.
fn goon_trigger(state: &State, actor: &Wtf16, at: DeadAt) -> bool {
    effects::active_effects(state, Some("drunk"), at)
        .iter()
        .any(|effect| {
            model::string_eq(&effect.raw, "bmr", "goon") && effect.target_id.as_ref() == Some(actor)
        })
}

fn goon_only_impairment(state: &State, actor: &Wtf16, at: DeadAt) -> bool {
    effects::active_effects(state, None, at)
        .iter()
        .filter(|effect| matches!(effect.kind.as_str(), "poison" | "drunk"))
        .filter(|effect| effect.target_id.as_ref() == Some(actor))
        .count()
        == 1
        && goon_trigger(state, actor, at)
}

fn demon_blocked(state: &State, step: &Value, actor: Option<&Wtf16>) -> bool {
    if model::boolean(step, "blocked").unwrap_or(false) {
        return true;
    }
    let Some(actor) = actor else {
        return false;
    };
    model::get(state.value(), "night")
        .map(|night| {
            model::string_ids(model::array(night, "blocked"))
                .iter()
                .any(|blocked| blocked == actor)
        })
        .unwrap_or(false)
}

const BMR_NIGHT_FIRST: [&str; 8] = [
    "courtier",
    "godfather",
    "devilsadvocate",
    "pukka",
    "grandmother",
    "chambermaid",
    "professor",
    "tinker",
];

const BMR_NIGHT_OTHER: [&str; 19] = [
    "sailor",
    "courtier",
    "innkeeper",
    "gambler",
    "devilsadvocate",
    "lunatic",
    "exorcist",
    "zombuul",
    "pukka",
    "shabaloth",
    "po",
    "assassin",
    "godfather",
    "gossip",
    "professor",
    "tinker",
    "moonchild",
    "grandmother",
    "chambermaid",
];

fn bmr_restores_step(state: &State, player_id: &Wtf16) -> bool {
    let Some(role) = model::player_role(state, player_id) else {
        return false;
    };
    let night = model::night_number(state).max(1);
    let sequence: &[&str] = if night == 1 {
        &BMR_NIGHT_FIRST
    } else {
        &BMR_NIGHT_OTHER
    };
    sequence.contains(&role.as_str())
}

fn resurrect_with_log(
    state: &mut State,
    context: &mut ExecutionContext,
    player_id: &Wtf16,
    after_order: Option<f64>,
) -> Option<Value> {
    if !super::death::resurrect(state, player_id) {
        return None;
    }
    if let Some(after_order) = after_order {
        night::insert_resurrected_step(state, player_id, after_order);
    }
    let name = model::name_of(state, player_id);
    let role = model::player_role(state, player_id).unwrap_or_default();
    super::setup::add_setup_log(
        state,
        context,
        "death",
        &format!("{name} возвращается"),
        &format!("Роль: {}.", super::roles::label_ru(&role)),
        Some(player_id),
        true,
    );
    model::with_state_object(state, |root| {
        if let Some(Value::Array(log)) = model::field_mut(root, "log")
            && let Some(latest) = log.last_mut()
        {
            set(latest, "consequence", text_value("revived"));
        }
    });
    model::player(state, player_id).cloned()
}

fn vigormortis_active(state: &State) -> bool {
    let at = current_at(state);
    let graph = effects::effect_graph(state, at);
    model::ordered(state).into_iter().any(|(id, player)| {
        model::role_of(&player).as_deref() == Some("vigormortis")
            && model::boolean(&player, "alive").unwrap_or(false)
            && !effects::is_impaired_with_graph(&graph, &id)
    })
}

pub(crate) fn reconcile_vigormortis_poison(state: &mut State) {
    let active = vigormortis_active(state);
    let at = current_at(state);
    let graph = effects::effect_graph(state, at);
    let mut wanted: Vec<(Wtf16, bool)> = Vec::new();
    for effect in model::array(state.value(), "effects") {
        if !model::boolean(effect, "vigormortis").unwrap_or(false) {
            continue;
        }
        let Some(id) = model::string(effect, "id") else {
            continue;
        };
        let should_be_active = active
            && model::string(effect, "sourceId").is_some_and(|source| {
                model::player_role(state, &source)
                    .as_deref()
                    .and_then(crate::registry::team_of)
                    == Some(crate::registry::Team::Minion)
                    && !effects::is_impaired_with_graph(&graph, &source)
            });
        wanted.push((id, should_be_active));
    }
    model::with_state_object(state, |root| {
        let Some(effects) = model::array_mut(root, "effects") else {
            return;
        };
        for effect in effects.iter_mut() {
            let Some(id) = model::string(effect, "id") else {
                continue;
            };
            if let Some((_, should_be_active)) =
                wanted.iter().find(|(wanted_id, _)| *wanted_id == id)
            {
                model::set(effect, "active", Value::Bool(*should_be_active));
            }
        }
    });
}

fn log_prevents(state: &mut State, context: &mut ExecutionContext, player_id: &Wtf16) {
    let name = model::name_of(state, player_id);
    super::setup::add_setup_log(
        state,
        context,
        "death",
        &format!("{name}: смерть предотвращена"),
        "Защита сработала.",
        Some(player_id),
        true,
    );
    model::with_state_object(state, |root| {
        if let Some(Value::Array(log)) = model::field_mut(root, "log")
            && let Some(latest) = log.last_mut()
        {
            set(latest, "consequence", text_value("prevented"));
        }
    });
}

/// Records the Bad Moon Rising deaths and optional regurgitation the host
/// marked on an already completed step.
pub fn record_bmr_outcome(
    state: &mut State,
    context: &mut ExecutionContext,
    step_key: &str,
    options: &Value,
) -> Result<Value, OutcomeProblem> {
    let Some(step) = step_by_key(state, step_key) else {
        return Err(OutcomeProblem::new("error.36", "Шаг не найден."));
    };
    let role = model::string(&step, "roleId")
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    if !step_edition(&step, &role, crate::registry::Edition::Bmr) {
        return Err(OutcomeProblem::new("error.36", "Шаг не найден."));
    }
    if role == "pukka" {
        let deaths = model::get(&step, "result")
            .and_then(|result| model::get(result, "deaths"))
            .cloned()
            .unwrap_or(Value::Array(Vec::new()));
        return Ok(object(vec![
            ("ok", Value::Bool(true)),
            ("deaths", deaths),
            ("resurrected", Value::Null),
        ]));
    }
    if model::get(state.value(), "winner").is_some_and(|winner| !matches!(winner, Value::Null)) {
        return Err(OutcomeProblem::new("error.6", "Игра уже окончена."));
    }
    let at = current_at(state);
    let death_ids: Vec<Wtf16> = ids_of(model::get(options, "deathIds"))
        .into_iter()
        .filter(|id| model::player(state, id).is_some())
        .collect();
    let resurrect = id_of(model::get(options, "resurrectId"));
    let actor = model::string(&step, "actorId");
    let chosen = chosen_targets(&step);

    if demon_blocked(state, &step, actor.as_ref()) && !death_ids.is_empty() {
        return Err(OutcomeProblem::new(
            "error.52",
            "Демон не проснулся этой ночью: смерти невозможны.",
        ));
    }
    let goon_impaired = model::boolean(&step, "goonImpaired").unwrap_or_else(|| {
        actor
            .as_ref()
            .is_some_and(|actor| goon_trigger(state, actor, at))
    });
    let goon_only = model::boolean(&step, "goonImpairedOnly").unwrap_or_else(|| {
        actor
            .as_ref()
            .is_some_and(|actor| goon_only_impairment(state, actor, at))
    });
    let goon_exception =
        goon_impaired && goon_only && matches!(role.as_str(), "assassin" | "moonchild");
    if goon_impaired && !goon_exception {
        let goon = goon_id(state);
        let blocked: Vec<Wtf16> = death_ids
            .iter()
            .filter(|id| {
                let position = chosen.iter().position(|chosen| chosen == *id);
                let goon_position = goon
                    .as_ref()
                    .and_then(|goon| chosen.iter().position(|chosen| chosen == goon));
                match (goon_position, position) {
                    (None, _) | (_, None) => true,
                    (Some(goon), Some(position)) => position >= goon,
                }
            })
            .cloned()
            .collect();
        if !blocked.is_empty() {
            return Err(OutcomeProblem::new(
                "error.52",
                "Способность не сработала: Наёмник сделал игрока пьяным.",
            ));
        }
    }
    const IMPAIRABLE_DEATH: [&str; 8] = [
        "po",
        "pukka",
        "zombuul",
        "shabaloth",
        "godfather",
        "gossip",
        "assassin",
        "moonchild",
    ];
    if let Some(actor) = actor.as_ref()
        && IMPAIRABLE_DEATH.contains(&role.as_str())
        && !goon_exception
        && !goon_impaired
        && effects::is_impaired(state, actor, at)
    {
        return Err(OutcomeProblem::new(
            "error.52",
            "Способность не сработала: игрок отравлен или пьян.",
        ));
    }
    if role == "moonchild" && !death_ids.is_empty() {
        let chosen_evil = actor
            .as_ref()
            .and_then(|actor| model::player(state, actor))
            .and_then(|player| model::get(player, "used"))
            .and_then(|used| model::boolean(used, "moonchildTargetEvil"));
        let illegal = death_ids.iter().any(|id| {
            let target = model::player(state, id);
            let was_good = match chosen_evil {
                Some(chosen_evil) => !chosen_evil,
                None => target
                    .map(|player| {
                        model::string(player, "team")
                            .and_then(|team| team.to_utf8().ok())
                            .as_deref()
                            == Some("good")
                            || model::get(player, "team").is_none()
                            || matches!(model::get(player, "team"), Some(Value::Null))
                    })
                    .unwrap_or(false),
            };
            target.is_none() || !was_good
        });
        if illegal {
            return Err(OutcomeProblem::new(
                "error.51",
                "Лунный ребёнок убивает только добрую цель.",
            ));
        }
    }
    let tinker_step = role == "tinker";
    if !death_ids.is_empty() && !tinker_step {
        if !can_kill(&step, &role) {
            return Err(OutcomeProblem::new(
                "error.51",
                "Движок сам разрешает смерть этого шага.",
            ));
        }
        if chosen.is_empty() || death_ids.iter().any(|id| !chosen.contains(id)) {
            return Err(OutcomeProblem::new(
                "error.51",
                "Смерть должна совпадать с выбранными целями.",
            ));
        }
        if let Some(maximum) = max_targets(&step, &role)
            && death_ids.len() > maximum as usize
        {
            return Err(OutcomeProblem::new(
                "error.51",
                "Смертей больше, чем позволяет способность.",
            ));
        }
    }
    if !death_ids.is_empty()
        && tinker_step
        && !crate::rulesets::marks_any_death_on_tinker_step(context.ruleset)
    {
        if death_ids.iter().any(|id| Some(id) != actor.as_ref()) {
            return Err(OutcomeProblem::new(
                "error.51",
                "На шаге Механика может погибнуть только сам Механик.",
            ));
        }
        if let Some(actor) = actor.as_ref()
            && effects::is_impaired(state, actor, at)
        {
            return Err(OutcomeProblem::new(
                "error.59",
                "Механик отравлен или пьян: способность не работает.",
            ));
        }
    }
    if let Some(resurrect_id) = resurrect.as_ref() {
        if !can_resurrect(&step, &role) && !crate::rulesets::resurrects_on_any_step(context.ruleset)
        {
            return Err(OutcomeProblem::new(
                "error.51",
                "Способность этого шага никого не возвращает.",
            ));
        }
        if role == "professor" {
            let target = model::player(state, resurrect_id);
            let usable = actor
                .as_ref()
                .and_then(|actor| model::player(state, actor))
                .and_then(|player| model::get(player, "used"))
                .and_then(|used| model::boolean(used, "professor"))
                .unwrap_or(false);
            let unimpaired = actor
                .as_ref()
                .is_some_and(|actor| !effects::is_impaired(state, actor, at));
            let chosen_first = chosen.first().cloned();
            let allowed = model::boolean(&step, "done").unwrap_or(false)
                && usable
                && unimpaired
                && chosen_first.as_ref() == Some(resurrect_id)
                && target.is_some_and(|target| {
                    model::is_alive(state, resurrect_id)
                        || model::role_of(target)
                            .as_deref()
                            .and_then(crate::registry::team_of)
                            == Some(crate::registry::Team::Townsfolk)
                });
            if !allowed {
                return Err(OutcomeProblem::new(
                    "error.51",
                    "Профессор может вернуть только выбранную цель.",
                ));
            }
        }
        if role == "shabaloth" {
            let previous = actor
                .as_ref()
                .map(|actor| super::shabaloth::previous_targets(state, actor))
                .unwrap_or_default();
            if !previous.iter().any(|target| target == resurrect_id) {
                return Err(OutcomeProblem::new(
                    "error.51",
                    "Шабало может поднять только цель прошлой ночи.",
                ));
            }
        }
    }

    let (phase, number) = current_at_parts(state);
    let after_order = model::number(&step, "order").unwrap_or(f64::INFINITY);
    let mut resurrected = None;
    if resurrect.is_some() && role == "shabaloth" {
        resurrected = resurrect.as_ref().and_then(|id| {
            let restore = bmr_restores_step(state, id).then_some(after_order);
            resurrect_with_log(state, context, id, restore)
        });
    }
    let mut deaths = Vec::new();
    for id in &death_ids {
        let death = super::death::kill_with(
            state,
            context,
            id,
            "ability",
            phase,
            number,
            role == "assassin",
        );
        if let Some(mut death) = death {
            super::death::annotate_death(
                state,
                &mut death,
                &[
                    ("demon", Value::Bool(is_bmr_demon(&role))),
                    ("ability", text_value(&role)),
                    ("bmr", Value::Bool(true)),
                    ("bypassProtection", Value::Bool(role == "assassin")),
                ],
            );
            if is_demon_role(&role)
                && let Some(actor) = actor.as_ref()
            {
                super::grandmother::on_demon_kill(state, context, actor, id);
            }
            deaths.push(death);
        }
    }
    if resurrect.is_some() && role != "shabaloth" {
        resurrected = resurrect.as_ref().and_then(|id| {
            let restore = bmr_restores_step(state, id).then_some(after_order);
            resurrect_with_log(state, context, id, restore)
        });
    }
    if role == "shabaloth"
        && !chosen.is_empty()
        && let Some(actor) = actor.as_ref()
    {
        let night = model::night_number(state).max(1);
        model::with_player(state, actor, |player| {
            let mut used = model::get(player, "used")
                .cloned()
                .unwrap_or_else(|| object(Vec::new()));
            set(
                &mut used,
                "shabalothTargets",
                Value::Array(chosen.iter().cloned().map(Value::String).collect()),
            );
            set(
                &mut used,
                "shabalothTargetsNight",
                Value::Number(f64::from(night)),
            );
            set(player, "used", used);
        });
    }
    super::death::check_win(state, false, context);
    let title = format!("Итог: {}", super::roles::label_ru(&role));
    let detail = if deaths.is_empty() {
        "Смертей нет.".to_string()
    } else {
        let names: Vec<String> = deaths
            .iter()
            .filter_map(|death| model::string(death, "playerId"))
            .map(|id| model::name_of(state, &id))
            .collect();
        format!("Погибли: {}.", names.join(", "))
    };
    super::setup::add_setup_log(state, context, "night", &title, &detail, None, true);
    Ok(object(vec![
        ("ok", Value::Bool(true)),
        ("deaths", Value::Array(deaths)),
        ("resurrected", resurrected.unwrap_or(Value::Null)),
    ]))
}

/// Records the Sects & Violets deaths and optional Vigormortis poison the host
/// marked on an already completed step.
pub fn record_sv_outcome(
    state: &mut State,
    context: &mut ExecutionContext,
    step_key: &str,
    options: &Value,
) -> Result<Value, OutcomeProblem> {
    let Some(step) = step_by_key(state, step_key) else {
        return Err(OutcomeProblem::new("error.36", "Шаг не найден."));
    };
    let role = model::string(&step, "roleId")
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    if !step_edition(&step, &role, crate::registry::Edition::Snv) {
        return Err(OutcomeProblem::new("error.36", "Шаг не найден."));
    }
    let at = current_at(state);
    let death_ids: Vec<Wtf16> = ids_of(model::get(options, "deathIds"))
        .into_iter()
        .filter(|id| model::player(state, id).is_some())
        .collect();
    if !death_ids.is_empty()
        && !can_kill(&step, &role)
        && !(role == "pithag" && crate::rulesets::marks_pithag_deaths_on_any_step(context.ruleset))
    {
        return Err(OutcomeProblem::new(
            "error.51",
            "Движок сам разрешает смерть этого шага.",
        ));
    }
    let mut poison_id: Option<Wtf16> = None;
    let mut poisoned_minion: Option<Wtf16> = None;
    if role == "vigormortis"
        && let Some(target) = death_ids.first()
        && is_minion(state, target)
    {
        let legal = super::vigormortis::poison_choices(state, target);
        if let Some(choice) = id_of(model::get(options, "poisonId")) {
            if !legal.contains(&choice) {
                return Err(OutcomeProblem::new(
                    "error.56",
                    "Выберите Горожанина-соседа.",
                ));
            }
            poison_id = Some(choice);
        } else {
            poison_id = legal.first().cloned();
        }
        poisoned_minion = Some(target.clone());
    }
    let demon = is_demon_role(&role);
    let actor = model::string(&step, "actorId");
    if demon
        && !death_ids.is_empty()
        && let Some(actor) = actor.as_ref()
        && effects::is_impaired(state, actor, at)
    {
        return Err(OutcomeProblem::new(
            "error.52",
            "Способность не сработала: игрок отравлен или пьян.",
        ));
    }
    let (phase, number) = current_at_parts(state);
    let mut deaths = Vec::new();
    let mut jumped = false;
    if role == "fanggu"
        && let Some(old_demon) = actor.as_ref()
        && let Some(target) = death_ids.first()
        && model::is_alive(state, target)
        && is_outsider(state, target)
        && !effects::is_impaired(state, old_demon, at)
        && !super::fanggu::jumped(state)
        && !super::death::attack_prevented(state, target, at)
        && !(model::player_role(state, target).as_deref() == Some("fool")
            && !model::used_flag(state, target, "fool"))
    {
        jumped = true;
        model::set_bool(state, "fangguJumped", true);
        model::with_player(state, old_demon, |player| {
            let mut used = model::get(player, "used")
                .cloned()
                .unwrap_or_else(|| object(Vec::new()));
            set(&mut used, "fanggu", Value::Bool(true));
            set(player, "used", used);
        });
        let previous = model::player_role(state, target);
        model::with_player(state, target, |player| {
            set(
                player,
                "changedFrom",
                previous.as_deref().map_or(Value::Null, text_value),
            );
            set(player, "roleId", text_value("fanggu"));
            set(player, "shownRoleId", text_value("fanggu"));
            set(player, "team", text_value("evil"));
            let used = model::get(player, "used")
                .cloned()
                .unwrap_or_else(|| object(Vec::new()));
            set(player, "used", used);
        });
        let target_name = model::name_of(state, target);
        super::setup::add_setup_log(
            state,
            context,
            "ability",
            "Фань Гу переселяется",
            &format!("{target_name} становится злым Фань Гу; прежний Демон умирает."),
            None,
            true,
        );
        if model::is_alive(state, old_demon)
            && let Some(mut death) =
                super::death::kill(state, context, old_demon, "ability", phase, number)
        {
            super::death::annotate_death(
                state,
                &mut death,
                &[
                    ("demon", Value::Bool(false)),
                    ("ability", text_value("fanggu")),
                ],
            );
            deaths.push(death);
        }
        super::philosopher::reconcile_drunk(state);
    }
    if !jumped {
        for id in &death_ids {
            if demon && effects::protection_for(state, id, at).is_some() {
                log_prevents(state, context, id);
                continue;
            }
            if let Some(mut death) =
                super::death::kill(state, context, id, "ability", phase, number)
            {
                let mut fields = vec![
                    ("demon", Value::Bool(demon)),
                    ("ability", text_value(&role)),
                ];
                if role == "vigormortis" && is_minion(state, id) {
                    super::death::mark_ability_retained(state, id);
                }
                if let Some(actor) = actor.as_ref()
                    && crate::rulesets::records_attack_source(context.ruleset)
                {
                    fields.push(("attackerId", Value::String(actor.clone())));
                }
                super::death::annotate_death(state, &mut death, &fields);
                deaths.push(death);
            }
        }
    }
    let poisoned_death = poisoned_minion.as_ref().and_then(|minion| {
        deaths
            .iter()
            .find(|death| model::string(death, "playerId").as_ref() == Some(minion))
    });
    if let (Some(poison_id), Some(minion), Some(_)) =
        (poison_id.as_ref(), poisoned_minion.as_ref(), poisoned_death)
    {
        let effect = object(vec![
            (
                "id",
                text_value(&format!(
                    "eff-vigormortis-{}-{}",
                    minion.to_utf8().unwrap_or_default(),
                    poison_id.to_utf8().unwrap_or_default()
                )),
            ),
            ("kind", text_value("poison")),
            ("vigormortis", Value::Bool(true)),
            ("permanent", Value::Bool(true)),
            ("sourceId", Value::String(minion.clone())),
            ("targetId", Value::String(poison_id.clone())),
            ("start", dead_at_value(at)),
            ("expires", Value::Null),
            ("active", Value::Bool(true)),
        ]);
        model::with_state_object(state, |root| model::push(root, "effects", effect));
    }
    super::nodashii::reconcile(state);
    reconcile_vigormortis_poison(state);
    super::death::check_win(state, false, context);
    Ok(object(vec![
        ("ok", Value::Bool(true)),
        ("deaths", Value::Array(deaths)),
    ]))
}

fn dead_at_value(at: DeadAt) -> Value {
    object(vec![
        (
            "phase",
            text_value(match at.phase {
                AtPhase::Night => "night",
                AtPhase::Day => "day",
            }),
        ),
        ("number", Value::Number(f64::from(at.number))),
    ])
}

/// The standalone `resurrectPlayer` command: a dead player comes back, keeps
/// their ability use, and the host records why.
pub fn resurrect_player(
    state: &mut State,
    context: &mut ExecutionContext,
    player_id: &Wtf16,
) -> Option<Value> {
    resurrect_with_log(state, context, player_id, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::{Inputs, apply};
    use crate::state::{entries, field, text};
    use crate::tb::model::{self as m, key};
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

    fn night_state(edition: &str, role: &str) -> State {
        let mut state = game(5, &[role, "chambermaid", "chef", "empath", "soldier"]);
        model::with_player(&mut state, &key("1"), |player| {
            set(player, "roleId", text_value(role));
            set(
                player,
                "team",
                text_value(if role == "po" || role == "nodashii" || role == "fanggu" {
                    "evil"
                } else {
                    "good"
                }),
            );
        });
        model::with_state_object(&mut state, |root| {
            set(
                root,
                "script",
                object(vec![
                    ("id", text_value(edition)),
                    ("name", text_value(edition)),
                    ("edition", text_value(edition)),
                    (
                        "roles",
                        Value::Array(
                            [role, "chambermaid", "chef", "empath", "soldier"]
                                .iter()
                                .map(|role| text_value(role))
                                .collect(),
                        ),
                    ),
                ]),
            );
            set(
                root,
                "night",
                object(vec![
                    ("number", Value::Number(2.0)),
                    (
                        "queue",
                        Value::Array(vec![object(vec![
                            ("key", text_value("n2-1-test-1")),
                            ("kind", text_value("role")),
                            ("roleId", text_value(role)),
                            ("actorId", Value::String(key("1"))),
                            ("order", Value::Number(1.0)),
                            ("targetIds", Value::Array(vec![Value::String(key("2"))])),
                        ])]),
                    ),
                    ("blocked", Value::Array(Vec::new())),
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
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "night");
        state
    }

    #[test]
    fn record_bmr_outcome_kills_the_marked_target() {
        let mut state = night_state("bmr", "po");
        let result = run(
            &mut state,
            r#"{"id":"bmr-1","type":"recordBmrOutcome","payload":{"stepKey":"n2-1-test-1","options":{"deathIds":["2"]}}}"#,
        );
        assert_eq!(status(&result), "allowed", "{}", result.to_wire());
        assert!(!m::is_alive(&state, &key("2")));
        assert_eq!(m::array(state.value(), "deaths").len(), 1);
    }

    #[test]
    fn record_bmr_outcome_rejects_a_death_on_a_non_killing_step() {
        let mut state = night_state("bmr", "chambermaid");
        let result = run(
            &mut state,
            r#"{"id":"bmr-2","type":"recordBmrOutcome","payload":{"stepKey":"n2-1-test-1","options":{"deathIds":["2"]}}}"#,
        );
        assert_eq!(status(&result), "rejected");
        assert_eq!(error_code(&result), "error.51");
        assert!(m::is_alive(&state, &key("2")));
    }

    #[test]
    fn record_bmr_outcome_rejects_when_the_game_is_over() {
        let mut state = night_state("bmr", "po");
        model::with_state_object(&mut state, |root| {
            set(root, "winner", object(vec![("team", text_value("evil"))]));
        });
        model::set_text(&mut state, "phase", "over");
        let result = run(
            &mut state,
            r#"{"id":"bmr-3","type":"recordBmrOutcome","payload":{"stepKey":"n2-1-test-1","options":{"deathIds":["2"]}}}"#,
        );
        assert_eq!(status(&result), "rejected");
        assert_eq!(error_code(&result), "error.6");
    }

    #[test]
    fn record_sv_outcome_kills_the_marked_target() {
        let mut state = night_state("snv", "nodashii");
        let result = run(
            &mut state,
            r#"{"id":"sv-1","type":"recordSvOutcome","payload":{"stepKey":"n2-1-test-1","options":{"deathIds":["2"]}}}"#,
        );
        assert_eq!(status(&result), "allowed", "{}", result.to_wire());
        assert!(!m::is_alive(&state, &key("2")));
        assert_eq!(m::array(state.value(), "deaths").len(), 1);
    }

    #[test]
    fn record_sv_outcome_rejects_a_death_on_a_non_killing_step() {
        let mut state = night_state("snv", "dreamer");
        let result = run(
            &mut state,
            r#"{"id":"sv-2","type":"recordSvOutcome","payload":{"stepKey":"n2-1-test-1","options":{"deathIds":["2"]}}}"#,
        );
        assert_eq!(status(&result), "rejected");
        assert_eq!(error_code(&result), "error.51");
    }

    #[test]
    fn resurrect_player_brings_back_a_dead_player() {
        let mut state = night_state("bmr", "po");
        model::with_player(&mut state, &key("3"), |player| {
            set(player, "alive", Value::Bool(false));
        });
        let result = run(
            &mut state,
            r#"{"id":"res-1","type":"resurrectPlayer","payload":{"playerId":"3"}}"#,
        );
        assert_eq!(status(&result), "allowed");
        assert!(m::is_alive(&state, &key("3")));
        assert!(
            model::with_player(&mut state, &key("3"), |player| {
                m::boolean(player, "voteToken").unwrap_or(false)
            })
            .unwrap_or(false)
        );
    }

    #[test]
    fn resurrect_player_rejects_a_living_player() {
        let mut state = night_state("bmr", "po");
        let result = run(
            &mut state,
            r#"{"id":"res-2","type":"resurrectPlayer","payload":{"playerId":"2"}}"#,
        );
        assert_eq!(status(&result), "rejected");
        assert_eq!(error_code(&result), "");
        assert_eq!(
            text(field(entries(&result).unwrap(), "reason"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("Игрок не может вернуться.")
        );
    }

    #[test]
    fn resurrect_player_rejects_during_the_day() {
        let mut state = night_state("bmr", "po");
        model::set_text(&mut state, "phase", "day");
        let result = run(
            &mut state,
            r#"{"id":"res-3","type":"resurrectPlayer","payload":{"playerId":"3"}}"#,
        );
        assert_eq!(status(&result), "rejected");
        assert_eq!(error_code(&result), "error.78");
    }
}
