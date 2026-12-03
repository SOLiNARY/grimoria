//! Trouble Brewing setup: validation, distribution and seat claims.

use grimoria_wire::{Value, Wtf16};

use crate::kernel::ExecutionContext;
use crate::state::State;

use super::model::{
    self, array, boolean, get, key, object, set, string, text_value, with_player, with_state_object,
};
use super::roles::{self, composition_for_shift};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem {
    pub code: String,
    pub message: String,
}

impl Problem {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }

    pub fn to_value(&self) -> Value {
        object(vec![
            ("code", text_value(&self.code)),
            ("message", text_value(&self.message)),
        ])
    }
}

fn setup_object(state: &State) -> Option<&Value> {
    get(state.value(), "setup")
}

fn roles_in_play(state: &State) -> Vec<String> {
    model::setup_roles(state)
}

fn bag_counts(state: &State, roles: &[String]) -> [u32; 4] {
    let mut counts = [0; 4];
    for id in roles {
        match crate::script::team_in(state, id) {
            Some(roles::Team::Townsfolk) => counts[0] += 1,
            Some(roles::Team::Outsider) => counts[1] += 1,
            Some(roles::Team::Minion) => counts[2] += 1,
            Some(roles::Team::Demon) => counts[3] += 1,
            None => {}
        }
    }
    counts
}

/// Validates the prepared bag against the official composition.
pub fn setup_problems(state: &State) -> Vec<Problem> {
    let mut problems = Vec::new();
    let count = model::setup_count(state);
    if !(5..=15).contains(&count) {
        problems.push(Problem::new(
            "count",
            "Число игроков должно быть от 5 до 15.",
        ));
        return problems;
    }
    let roles = roles_in_play(state);
    let script = model::script_roles(state);
    if roles.len() != count as usize {
        problems.push(Problem::new(
            "size",
            format!("Выбрано {} ролей, нужно {}.", roles.len(), count),
        ));
    }
    let mut unique = roles.clone();
    unique.sort();
    unique.dedup();
    if unique.len() != roles.len() {
        problems.push(Problem::new("duplicate", "Одна роль выбрана дважды."));
    }
    for id in &roles {
        if !crate::script::role_is_known(state, id) {
            problems.push(Problem::new("unknown", format!("Неизвестная роль: {id}.")));
        } else if !script.iter().any(|candidate| candidate == id) {
            problems.push(Problem::new(
                "outside-script",
                format!("{id} не входит в выбранный сценарий."),
            ));
        }
    }
    let godfather_shift = super::godfather::setup_outsider_shift(state);
    if let Some(required) = composition_for_shift(count, &roles, godfather_shift) {
        let have = bag_counts(state, &roles);
        if required != have {
            problems.push(Problem::new(
                "composition",
                format!(
                    "Состав мешка не совпадает: нужно {}/{}/{}/{}, выбрано {}/{}/{}/{}.",
                    required[0],
                    required[1],
                    required[2],
                    required[3],
                    have[0],
                    have[1],
                    have[2],
                    have[3]
                ),
            ));
        }
    } else {
        // The TypeScript oracle names the modifier that cannot apply: a
        // Godfather minus-one at a base row with no Outsider (setup spec
        // "Godfather minus"), and every other negative shift generically.
        let base_outsiders = roles::composition(count).map_or(0, |value| value[1]);
        if godfather_shift < 0 && base_outsiders == 0 && roles.iter().any(|id| id == "godfather") {
            problems.push(Problem::new(
                "godfather-minus",
                format!(
                    "Крёстный Отец не может убрать Изгоя: в базовом составе для {count} игроков их нет."
                ),
            ));
        } else {
            problems.push(Problem::new(
                "composition-impossible",
                format!(
                    "Модификаторы состава невозможны: в базовом составе для {count} игроков не хватает ролей для выбранных сдвигов."
                ),
            ));
        }
    }
    if roles.iter().any(|id| id == "drunk") {
        let mask = setup_object(state)
            .and_then(|setup| string(setup, "drunkShownId"))
            .and_then(|value| value.to_utf8().ok());
        let valid = mask
            .as_deref()
            .is_some_and(|id| crate::registry::team_of(id) == Some(roles::Team::Townsfolk))
            && mask
                .as_deref()
                .is_some_and(|id| !roles.iter().any(|role| role == id));
        if !valid {
            problems.push(Problem::new(
                "drunk-mask",
                "Пьяница: выберите неиграющего горожанина.",
            ));
        }
    }
    if count >= 7 {
        let chosen: Vec<String> = setup_object(state)
            .map(|setup| {
                array(setup, "bluffs")
                    .iter()
                    .filter_map(|value| match value {
                        Value::String(value) => value.to_utf8().ok(),
                        _ => None,
                    })
                    .collect()
            })
            .unwrap_or_default();
        if chosen.len() != 3 {
            problems.push(Problem::new("bluffs", "Демону нужны три ложных персонажа."));
        }
    }
    problems
}

/// Setup secrets still missing after a deal.
pub fn secrets_problems(state: &State) -> Vec<Problem> {
    let mut problems = setup_problems(state);
    if !problems.is_empty() {
        return problems;
    }
    if model::phase(state) == "setup" {
        problems.push(Problem::new("not-dealt", "Сначала раздайте роли."));
        return problems;
    }
    let players = model::ordered(state);
    let has = |role: &str| {
        players
            .iter()
            .any(|(_, player)| model::role_of(player).as_deref() == Some(role))
    };
    if has("fortuneteller") {
        let herring = setup_object(state)
            .and_then(|setup| string(setup, "herringId"))
            .and_then(|value| value.to_utf8().ok());
        if herring.is_none() {
            problems.push(Problem::new("herring", "Выберите красную селёдку Гадалки."));
        }
    }
    for (role, label) in [
        ("washerwoman", "Прачка"),
        ("librarian", "Библиотекарь"),
        ("investigator", "Сыщик"),
    ] {
        if !has(role) {
            continue;
        }
        let info = setup_object(state)
            .and_then(|setup| get(setup, "info"))
            .and_then(|info| get(info, role));
        let usable = info.is_some_and(|info| {
            get(info, "zero").and_then(|zero| match zero {
                Value::Bool(value) => Some(*value),
                _ => None,
            }) == Some(true)
                || (get(info, "roleId").is_some() && array(info, "pair").len() == 2)
        });
        if !usable {
            problems.push(Problem::new(
                &format!("info-{role}"),
                format!("{label}: выберите роль и двух игроков."),
            ));
        }
    }
    problems
}

fn info_pair(role_id: &str, pair: [&Wtf16; 2]) -> Value {
    object(vec![
        ("roleId", text_value(role_id)),
        (
            "pair",
            Value::Array(vec![
                Value::String(pair[0].clone()),
                Value::String(pair[1].clone()),
            ]),
        ),
        ("matchIndex", Value::Number(0.0)),
    ])
}

/// Mirrors the TypeScript normalizeBag: the bag keeps only legal derived
/// masks and bluffs, so a reload validates the same state the host saw.
pub fn normalize_bag(state: &mut State) {
    let roles = model::setup_roles(state);
    let script_roles = model::script_roles(state);
    let has = |role: &str| roles.iter().any(|id| id == role);
    let demon = roles
        .iter()
        .find(|id| crate::registry::team_of(id) == Some(roles::Team::Demon));
    let first_demon = script_roles
        .iter()
        .find(|id| crate::registry::team_of(id) == Some(roles::Team::Demon));
    let stored_shift = model::get(state.value(), "setup")
        .and_then(|setup| model::number(setup, "godfatherOutsider"));
    let godfather_shift =
        (!has("godfather") || !matches!(stored_shift, Some(-1.0) | Some(1.0))).then_some(1.0);
    let mut evil_twin_good: Option<Option<String>> = None;
    if !has("eviltwin") {
        evil_twin_good = Some(None);
    } else {
        let current = model::get(state.value(), "setup")
            .and_then(|setup| model::string(setup, "evilTwinGoodId"))
            .and_then(|value| value.to_utf8().ok());
        let legal = current.clone().filter(|id| {
            id != "eviltwin"
                && roles.iter().any(|role| role == id)
                && matches!(
                    crate::registry::team_of(id),
                    Some(roles::Team::Townsfolk) | Some(roles::Team::Outsider)
                )
        });
        if legal != current {
            evil_twin_good = Some(legal);
        }
    }
    let mut drunk: Option<Option<String>> = None;
    if !has("drunk") {
        drunk = Some(None);
    } else {
        let current = model::get(state.value(), "setup")
            .and_then(|setup| model::string(setup, "drunkShownId"))
            .and_then(|value| value.to_utf8().ok());
        let legal = current.clone().filter(|id| {
            script_roles.iter().any(|role| role == id)
                && crate::registry::team_of(id) == Some(roles::Team::Townsfolk)
                && !roles.iter().any(|role| role == id)
        });
        let fallback = script_roles
            .iter()
            .find(|id| {
                crate::registry::team_of(id) == Some(roles::Team::Townsfolk)
                    && !roles.iter().any(|role| &role == id)
            })
            .cloned();
        let next = legal.or(fallback);
        if next != current {
            drunk = Some(next);
        }
    }
    let mut lunatic_shown: Option<Option<String>> = None;
    let mut lunatic_explicit = None;
    let mut lunatic_bluffs: Option<Vec<String>> = None;
    if !has("lunatic") {
        lunatic_shown = Some(None);
        lunatic_explicit = Some(false);
        lunatic_bluffs = Some(Vec::new());
    } else {
        let explicit = model::get(state.value(), "setup")
            .and_then(|setup| model::boolean(setup, "lunaticShownExplicit"))
            .unwrap_or(false);
        let current = model::get(state.value(), "setup")
            .and_then(|setup| model::string(setup, "lunaticShownId"))
            .and_then(|value| value.to_utf8().ok());
        let legal_current = current
            .as_ref()
            .is_some_and(|id| crate::registry::team_of(id) == Some(roles::Team::Demon));
        if !explicit || !legal_current {
            let next = demon.cloned().or_else(|| first_demon.cloned());
            if next != current {
                lunatic_shown = Some(next);
            }
            lunatic_explicit = Some(false);
        }
        let eligible = crate::catalog::bluff_candidates(&script_roles, &roles, None, "lunatic");
        let stored: Vec<String> = model::get(state.value(), "setup")
            .map(|setup| model::array(setup, "lunaticBluffs"))
            .unwrap_or_default()
            .iter()
            .filter_map(|value| {
                crate::state::text(Some(value)).and_then(|text| text.to_utf8().ok())
            })
            .collect();
        let mut seen = Vec::new();
        let filtered: Vec<String> = stored
            .into_iter()
            .filter(|id| {
                if !eligible.contains(id) || seen.contains(id) {
                    return false;
                }
                seen.push(id.clone());
                true
            })
            .take(3)
            .collect();
        let current_bluffs: Vec<String> = model::get(state.value(), "setup")
            .map(|setup| model::array(setup, "lunaticBluffs"))
            .unwrap_or_default()
            .iter()
            .filter_map(|value| {
                crate::state::text(Some(value)).and_then(|text| text.to_utf8().ok())
            })
            .collect();
        if filtered != current_bluffs {
            lunatic_bluffs = Some(filtered);
        }
    }
    let drunk_shown = model::get(state.value(), "setup")
        .and_then(|setup| model::string(setup, "drunkShownId"))
        .and_then(|value| value.to_utf8().ok());
    let needed = crate::catalog::required_bluffs(model::setup_count(state)) > 0;
    let eligible_bluffs =
        crate::catalog::bluff_candidates(&script_roles, &roles, drunk_shown.as_deref(), "demon");
    let stored_bluffs: Vec<String> = model::get(state.value(), "setup")
        .map(|setup| model::array(setup, "bluffs"))
        .unwrap_or_default()
        .iter()
        .filter_map(|value| crate::state::text(Some(value)).and_then(|text| text.to_utf8().ok()))
        .collect();
    let mut seen_bluffs = Vec::new();
    let next_bluffs: Vec<String> = if needed {
        stored_bluffs
            .clone()
            .into_iter()
            .filter(|id| {
                if !eligible_bluffs.contains(id) || seen_bluffs.contains(id) {
                    return false;
                }
                seen_bluffs.push(id.clone());
                true
            })
            .take(3)
            .collect()
    } else {
        Vec::new()
    };
    let bluffs_changed = next_bluffs != stored_bluffs;
    model::with_state_object(state, |root| {
        if let Some(setup) = model::field_mut(root, "setup") {
            if let Some(shift) = godfather_shift {
                model::set(setup, "godfatherOutsider", Value::Number(shift));
            }
            if let Some(value) = evil_twin_good {
                model::set(
                    setup,
                    "evilTwinGoodId",
                    value.map_or(Value::Null, |id| model::text_value(&id)),
                );
            }
            if let Some(value) = drunk {
                model::set(
                    setup,
                    "drunkShownId",
                    value.map_or(Value::Null, |id| model::text_value(&id)),
                );
            }
            if let Some(value) = lunatic_shown {
                model::set(
                    setup,
                    "lunaticShownId",
                    value.map_or(Value::Null, |id| model::text_value(&id)),
                );
            }
            if let Some(value) = lunatic_explicit
                && model::get(setup, "lunaticShownExplicit").is_some()
            {
                model::set(setup, "lunaticShownExplicit", Value::Bool(value));
            }
            if let Some(value) = lunatic_bluffs
                && model::get(setup, "lunaticBluffs").is_some()
            {
                model::set(
                    setup,
                    "lunaticBluffs",
                    Value::Array(value.into_iter().map(|id| model::text_value(&id)).collect()),
                );
            }
            if bluffs_changed {
                model::set(
                    setup,
                    "bluffs",
                    Value::Array(
                        next_bluffs
                            .into_iter()
                            .map(|id| model::text_value(&id))
                            .collect(),
                    ),
                );
            }
        }
    });
}

fn pick_pair(state: &State, team: roles::Team, actor_role: &str) -> Option<Value> {
    let players = model::ordered(state);
    let members: Vec<Wtf16> = players
        .iter()
        .filter(|(_, player)| {
            model::role_of(player)
                .as_deref()
                .and_then(crate::registry::team_of)
                == Some(team)
        })
        .map(|(id, _)| id.clone())
        .collect();
    if members.is_empty() {
        return None;
    }
    let actor = players
        .iter()
        .find(|(_, player)| model::role_of(player).as_deref() == Some(actor_role))
        .map(|(id, _)| id.clone());
    let true_player = members
        .iter()
        .find(|id| actor.as_ref() != Some(id))
        .cloned()
        .unwrap_or_else(|| members[0].clone());
    let decoy = players
        .iter()
        .map(|(id, _)| id.clone())
        .find(|id| id != &true_player)?;
    let role = model::player_role(state, &true_player)?;
    Some(info_pair(&role, [&true_player, &decoy]))
}

/// Fills every missing Storyteller secret with the oracle's first legal choice.
pub fn auto_secrets(state: &mut State, only_missing: bool) {
    let roles_in_bag = roles_in_play(state);
    let missing = |role_id: &str| info_missing(state, role_id);

    let herring = if roles_in_bag.iter().any(|id| id == "fortuneteller")
        && (!only_missing
            || setup_object(state)
                .and_then(|setup| get(setup, "herringId"))
                .is_none_or(|value| matches!(value, Value::Null)))
    {
        model::ordered(state)
            .iter()
            .find(|(_, player)| {
                model::role_of(player).as_deref() != Some("fortuneteller")
                    && model::role_of(player)
                        .as_deref()
                        .and_then(crate::registry::team_of)
                        .is_some_and(roles::Team::is_good)
            })
            .map(|(id, _)| id.clone())
    } else {
        None
    };

    let washerwoman = (roles_in_bag.iter().any(|id| id == "washerwoman")
        && (!only_missing || missing("washerwoman")))
    .then(|| pick_pair(state, roles::Team::Townsfolk, "washerwoman"))
    .flatten();
    let librarian = (roles_in_bag.iter().any(|id| id == "librarian")
        && (!only_missing || missing("librarian")))
    .then(|| {
        let outsiders = model::ordered(state)
            .into_iter()
            .filter(|(_, player)| {
                model::role_of(player)
                    .as_deref()
                    .and_then(crate::registry::team_of)
                    == Some(roles::Team::Outsider)
            })
            .count();
        if outsiders == 0 {
            Some(object(vec![
                ("zero", Value::Bool(true)),
                ("pair", Value::Array(Vec::new())),
            ]))
        } else {
            pick_pair(state, roles::Team::Outsider, "librarian")
        }
    })
    .flatten();
    let investigator = (roles_in_bag.iter().any(|id| id == "investigator")
        && (!only_missing || missing("investigator")))
    .then(|| pick_pair(state, roles::Team::Minion, "investigator"))
    .flatten();

    if herring.is_none() && washerwoman.is_none() && librarian.is_none() && investigator.is_none() {
        return;
    }
    with_setup(state, |setup| {
        if let Some(herring) = herring {
            set(setup, "herringId", Value::String(herring));
        }
        if !matches!(get(setup, "info"), Some(Value::Object(_))) {
            set(setup, "info", Value::Object(Vec::new()));
        }
        let info = super::model::field_mut(setup, "info").expect("info is an object");
        if let Some(value) = washerwoman {
            set(info, "washerwoman", value);
        }
        if let Some(value) = librarian {
            set(info, "librarian", value);
        }
        if let Some(value) = investigator {
            set(info, "investigator", value);
        }
    });
}

fn info_missing(state: &State, role_id: &str) -> bool {
    setup_object(state)
        .and_then(|setup| get(setup, "info"))
        .and_then(|info| get(info, role_id))
        .is_none_or(|value| matches!(value, Value::Null))
}

/// Creates a fresh setup state, matching `createGame` field order.
pub fn create_game(count: u32, at: &Wtf16) -> State {
    let size = count.clamp(5, 15);
    let players: Vec<(Wtf16, Value)> = (1..=size)
        .map(|index| {
            let id = index.to_string();
            (
                key(&id),
                object(vec![
                    ("id", text_value(&id)),
                    ("seat", Value::Number(f64::from(index))),
                    ("name", text_value("")),
                    ("roleId", Value::Null),
                    ("shownRoleId", Value::Null),
                    ("team", Value::Null),
                    ("alive", Value::Bool(true)),
                    ("claimed", Value::Bool(false)),
                    ("reminders", Value::Array(Vec::new())),
                    ("used", Value::Object(Vec::new())),
                    ("voteToken", Value::Bool(true)),
                    ("butlerMasterId", Value::Null),
                    ("changedFrom", Value::Null),
                    ("deadAt", Value::Null),
                    ("notes", text_value("")),
                ]),
            )
        })
        .collect();
    let order = Value::Array(
        (1..=size)
            .map(|index| text_value(&index.to_string()))
            .collect(),
    );
    let script = object(vec![
        ("id", text_value("tb")),
        ("name", text_value("Trouble Brewing")),
        ("edition", text_value("tb")),
        ("source", text_value("official")),
        (
            "roles",
            Value::Array(roles::ALL.iter().map(|id| text_value(id)).collect()),
        ),
    ]);
    let setup = object(vec![
        ("count", Value::Number(f64::from(size))),
        ("roles", Value::Array(Vec::new())),
        ("bluffs", Value::Array(Vec::new())),
        ("drunkShownId", Value::Null),
        ("lunaticShownId", Value::Null),
        ("lunaticShownExplicit", Value::Bool(false)),
        ("lunaticBluffs", Value::Array(Vec::new())),
        ("godfatherOutsider", Value::Number(1.0)),
        ("grandmotherId", Value::Null),
        ("evilTwinGoodId", Value::Null),
        ("evilTwinGoodPlayerId", Value::Null),
        ("evilTwinPlayerId", Value::Null),
        ("herringId", Value::Null),
        (
            "info",
            object(vec![
                ("washerwoman", Value::Null),
                ("librarian", Value::Null),
                ("investigator", Value::Null),
            ]),
        ),
        ("ready", Value::Bool(false)),
    ]);
    State::from_value(object(vec![
        ("v", Value::Number(4.0)),
        ("scriptId", text_value("tb")),
        ("script", script),
        ("createdAt", Value::String(at.clone())),
        ("updatedAt", Value::String(at.clone())),
        ("phase", text_value("setup")),
        ("setup", setup),
        ("order", order),
        ("players", Value::Object(players)),
        ("bluffs", Value::Array(Vec::new())),
        ("herringId", Value::Null),
        ("gossip", Value::Null),
        ("juggler", Value::Null),
        ("jugglers", Value::Object(Vec::new())),
        ("artist", Value::Null),
        ("savant", Value::Null),
        ("abnormal", Value::Array(Vec::new())),
        ("lastDay", Value::Null),
        ("mastermind", Value::Null),
        ("fangguJumped", Value::Bool(false)),
        (
            "night",
            object(vec![
                ("number", Value::Number(0.0)),
                ("queue", Value::Array(Vec::new())),
                ("currentIndex", Value::Number(0.0)),
                ("demonChanged", Value::Bool(false)),
            ]),
        ),
        (
            "day",
            object(vec![
                ("number", Value::Number(0.0)),
                ("morning", Value::Array(Vec::new())),
                ("nominations", Value::Array(Vec::new())),
                ("activeNominationId", Value::Null),
                ("execution", Value::Null),
                ("ended", Value::Bool(false)),
                ("open", Value::Bool(false)),
            ]),
        ),
        ("deaths", Value::Array(Vec::new())),
        ("executions", Value::Array(Vec::new())),
        ("effects", Value::Array(Vec::new())),
        ("corrections", Value::Array(Vec::new())),
        ("log", Value::Array(Vec::new())),
        ("notes", text_value("")),
        ("winner", Value::Null),
        ("reviewOpen", Value::Bool(false)),
        ("publicRevealed", Value::Bool(false)),
        ("applied", Value::Object(Vec::new())),
        (
            "journal",
            object(vec![
                ("base", Value::Null),
                ("entries", Value::Array(Vec::new())),
            ]),
        ),
        ("storageError", Value::Null),
        ("migratedFrom", Value::Null),
    ]))
    .expect("fresh state is an object")
}

/// Replaces the roster with empty seats of a new size.
pub fn set_roster(state: &mut State, count: u32) {
    let created = model::get(state.value(), "createdAt")
        .cloned()
        .unwrap_or(Value::Null);
    let applied = model::get(state.value(), "applied")
        .cloned()
        .unwrap_or(Value::Null);
    let journal = model::get(state.value(), "journal")
        .cloned()
        .unwrap_or(Value::Null);
    let storage = model::get(state.value(), "storageError")
        .cloned()
        .unwrap_or(Value::Null);
    let script = model::get(state.value(), "script").cloned();
    let script_id = model::get(state.value(), "scriptId").cloned();
    let migrated = model::get(state.value(), "migratedFrom")
        .cloned()
        .unwrap_or(Value::Null);
    let at = model::get(state.value(), "updatedAt")
        .cloned()
        .unwrap_or(Value::Null);
    let jugglers = model::get(state.value(), "jugglers").cloned();
    let mut fresh = create_game(count, &Wtf16::from_utf8("")).to_value();
    // Legacy saves omit the per-holder ledger; adding it changes later seeds.
    match jugglers {
        Some(value) => model::set(&mut fresh, "jugglers", value),
        None => model::remove(&mut fresh, "jugglers"),
    }
    for (name, value) in [
        ("createdAt", created),
        ("updatedAt", at),
        ("applied", applied),
        ("journal", journal),
        ("storageError", storage),
        ("migratedFrom", migrated),
    ] {
        model::set(&mut fresh, name, value);
    }
    if let Some(script) = script {
        model::set(&mut fresh, "script", script);
    }
    if let Some(script_id) = script_id {
        model::set(&mut fresh, "scriptId", script_id);
    }
    *state = State::from_value(fresh).expect("roster state is an object");
}

fn with_setup<R>(state: &mut State, mutate: impl FnOnce(&mut Value) -> R) -> Option<R> {
    with_state_object(state, |root| {
        let setup = super::model::field_mut(root, "setup")?;
        Some(mutate(setup))
    })
}

fn team_alignment(team: Option<roles::Team>) -> Value {
    match team {
        Some(roles::Team::Minion | roles::Team::Demon) => text_value("evil"),
        Some(_) => text_value("good"),
        None => Value::Null,
    }
}

/// Deals the bag over the seat order, or validates an explicit assignment.
pub fn deal_game(
    state: &mut State,
    assignment: Option<&Value>,
    context: &mut ExecutionContext,
) -> Result<(), String> {
    let problems = setup_problems(state);
    if let Some(problem) = problems.first() {
        return Err(problem.message.clone());
    }
    let roles = roles_in_play(state);
    let ordered = model::order(state);

    if let Some(assignment) = assignment {
        let fields = crate::state::entries(assignment).unwrap_or(&[]);
        for (id, value) in fields {
            let Some(player_id) = id.to_utf8().ok() else {
                return Err("Место не найдено.".to_string());
            };
            let Some(role) = crate::state::text(Some(value)).and_then(|v| v.to_utf8().ok()) else {
                return Err(format!("Роль не входит в сценарий: {player_id}"));
            };
            if !model::id_of(state, &player_id).is_some() {
                return Err(format!("Место {player_id} не найдено."));
            }
            if !crate::registry::is_registered(&role) || !model::script_roles(state).contains(&role)
            {
                return Err(format!("Роль не входит в сценарий: {role}"));
            }
        }
        let mut placed = Vec::new();
        for id in &ordered {
            let value = crate::state::field(fields, &id.to_utf8().unwrap_or_default())
                .and_then(|value| crate::state::text(Some(value)))
                .and_then(|value| value.to_utf8().ok());
            let Some(position) = ordered.iter().position(|candidate| candidate == id) else {
                continue;
            };
            match value {
                Some(role) => placed.push(role),
                None => {
                    return Err(format!(
                        "Раздача не совпадает с составом: у места {} нет роли.",
                        position + 1
                    ));
                }
            }
        }
        let mut bag = roles.clone();
        bag.sort();
        let mut dealt = placed.clone();
        dealt.sort();
        if bag != dealt {
            return Err("Раздача не совпадает с составом мешка.".to_string());
        }
    }

    let mut shuffled = roles.clone();
    if assignment.is_none() {
        for index in (1..shuffled.len()).rev() {
            let draw = context.next_random();
            let swap = (draw * (index + 1) as f64).floor() as usize;
            shuffled.swap(index, swap);
        }
    }

    let drunk_mask = setup_object(state)
        .and_then(|setup| string(setup, "drunkShownId"))
        .and_then(|value| value.to_utf8().ok());
    for (index, id) in ordered.iter().enumerate() {
        let role = if let Some(assignment) = assignment {
            let fields = crate::state::entries(assignment).unwrap_or(&[]);
            crate::state::field(fields, &id.to_utf8().unwrap_or_default())
                .and_then(|value| crate::state::text(Some(value)))
                .and_then(|value| value.to_utf8().ok())
        } else {
            shuffled.get(index).cloned()
        };
        let role_value = match &role {
            Some(role) => text_value(role),
            None => Value::Null,
        };
        let shown = match role.as_deref() {
            Some("drunk") => drunk_mask
                .clone()
                .map_or(Value::Null, |mask| text_value(&mask)),
            Some(role) => text_value(role),
            None => Value::Null,
        };
        let team = role.as_deref().and_then(crate::registry::team_of);
        with_player(state, id, |player| {
            set(player, "roleId", role_value);
            set(player, "shownRoleId", shown);
            set(player, "team", team_alignment(team));
            set(player, "alive", Value::Bool(true));
            set(player, "claimed", Value::Bool(false));
            set(player, "reminders", Value::Array(Vec::new()));
            set(player, "used", Value::Object(Vec::new()));
            set(player, "voteToken", Value::Bool(true));
            set(player, "butlerMasterId", Value::Null);
            set(player, "changedFrom", Value::Null);
            set(player, "deadAt", Value::Null);
            set(player, "notes", text_value(""));
        });
    }

    // Pin the twin pair to player ids at deal (Evil Twin r3101): later
    // character swaps must not break the win condition.
    if let Some(evil) = ordered
        .iter()
        .find(|id| model::player_role(state, id).as_deref() == Some("eviltwin"))
    {
        let good = ordered
            .iter()
            .find(|id| {
                *id != evil && model::team_of_player(state, id).is_some_and(|team| team.is_good())
            })
            .cloned();
        model::with_state_object(state, |root| {
            if let Some(setup) = model::field_mut(root, "setup") {
                set(setup, "evilTwinPlayerId", Value::String(evil.clone()));
                if let Some(good) = good {
                    set(setup, "evilTwinGoodPlayerId", Value::String(good));
                }
            }
        });
    }

    let bluffs = setup_object(state)
        .map(|setup| {
            if model::setup_count(state) >= 7 {
                get(setup, "bluffs")
                    .cloned()
                    .unwrap_or(Value::Array(Vec::new()))
            } else {
                Value::Array(Vec::new())
            }
        })
        .unwrap_or(Value::Array(Vec::new()));
    state.set("bluffs", bluffs);
    state.set("herringId", Value::Null);
    with_setup(state, |setup| {
        set(setup, "herringId", Value::Null);
        set(
            setup,
            "info",
            object(vec![
                ("washerwoman", Value::Null),
                ("librarian", Value::Null),
                ("investigator", Value::Null),
            ]),
        );
    });
    model::set_text(state, "phase", "deal");
    state.set(
        "night",
        object(vec![
            ("number", Value::Number(1.0)),
            ("queue", Value::Array(Vec::new())),
            ("currentIndex", Value::Number(0.0)),
            ("demonChanged", Value::Bool(false)),
        ]),
    );
    state.set(
        "day",
        object(vec![
            ("number", Value::Number(1.0)),
            ("morning", Value::Array(Vec::new())),
            ("nominations", Value::Array(Vec::new())),
            ("activeNominationId", Value::Null),
            ("execution", Value::Null),
            ("ended", Value::Bool(false)),
            ("open", Value::Bool(false)),
        ]),
    );
    for (name, value) in [
        ("deaths", Value::Array(Vec::new())),
        ("executions", Value::Array(Vec::new())),
        ("effects", Value::Array(Vec::new())),
        ("corrections", Value::Array(Vec::new())),
        ("gossip", Value::Null),
        ("lastDay", Value::Null),
        ("winner", Value::Null),
        ("reviewOpen", Value::Bool(false)),
        ("publicRevealed", Value::Bool(false)),
        ("notes", text_value("")),
        ("log", Value::Array(Vec::new())),
    ] {
        state.set(name, value);
    }
    add_setup_log(
        state,
        context,
        "setup",
        "Роли разданы",
        "Передайте устройство по кругу. Не обсуждайте роли до конца первой ночи.",
        None,
        false,
    );
    Ok(())
}

pub fn claim_seat(state: &mut State, id: &Wtf16, name: &str) -> Result<(), &'static str> {
    let Some(player) = model::player(state, id) else {
        return Err("error.1");
    };
    if model::role_of(player).is_none() {
        return Err("error.48");
    }
    if boolean(player, "claimed").unwrap_or(false) {
        return Err("error.49");
    }
    let trimmed: String = name.trim().chars().take(24).collect();
    with_player(state, id, |player| {
        if !trimmed.is_empty() {
            set(player, "name", text_value(&trimmed));
        }
        set(player, "claimed", Value::Bool(true));
    });
    Ok(())
}

pub fn add_setup_log(
    state: &mut State,
    context: &mut ExecutionContext,
    kind: &str,
    title: &str,
    detail: &str,
    player_id: Option<&Wtf16>,
    secret: bool,
) {
    let phase = match model::phase(state).as_str() {
        "day" => format!("День {}", model::day_number(state)),
        "night" => format!("Ночь {}", model::night_number(state)),
        "over" => "Итог".to_string(),
        _ => "Подготовка".to_string(),
    };
    let count = model::log_count(state);
    let entry = object(vec![
        (
            "id",
            text_value(&format!("log-{}-{}", count + 1, context.next_id_suffix(5))),
        ),
        ("at", Value::String(context.at.clone())),
        ("phase", text_value(&phase)),
        ("kind", text_value(kind)),
        ("title", text_value(title)),
        ("detail", text_value(detail)),
        (
            "playerId",
            player_id.map_or(Value::Null, |id| Value::String(id.clone())),
        ),
        ("secret", Value::Bool(secret)),
    ]);
    model::add_log(state, entry);
}

/// Advances setup to the first night, one host action.
pub fn start_game(
    state: &mut State,
    assignment: Option<&Value>,
    secrets: bool,
    context: &mut ExecutionContext,
) -> Result<(), String> {
    if model::setup_roles(state).is_empty() {
        return Err("Сначала соберите мешок.".to_string());
    }
    if model::phase(state) == "setup" {
        deal_game(state, assignment, context)?;
    }
    let ordered = model::order(state);
    for (index, id) in ordered.iter().enumerate() {
        with_player(state, id, |player| {
            set(player, "seat", Value::Number((index + 1) as f64));
        });
    }
    if model::phase(state) == "deal" {
        model::set_text(state, "phase", "seat");
    }
    if secrets {
        auto_secrets(state, true);
    }
    super::night::start_night(state, context)?;
    Ok(())
}

#[cfg(test)]
pub mod tests_support {
    use super::*;
    use crate::tb::model::key;

    pub fn game(count: u32, roles: &[&str]) -> State {
        let players: Vec<(Wtf16, Value)> = (1..=count)
            .map(|index| {
                (
                    key(&index.to_string()),
                    object(vec![
                        ("id", text_value(&index.to_string())),
                        ("seat", Value::Number(f64::from(index))),
                        ("name", text_value("")),
                        ("roleId", Value::Null),
                        ("shownRoleId", Value::Null),
                        ("team", Value::Null),
                        ("alive", Value::Bool(true)),
                        ("claimed", Value::Bool(false)),
                        ("reminders", Value::Array(Vec::new())),
                        ("used", Value::Object(Vec::new())),
                        ("voteToken", Value::Bool(true)),
                        ("butlerMasterId", Value::Null),
                        ("changedFrom", Value::Null),
                        ("deadAt", Value::Null),
                        ("notes", text_value("")),
                    ]),
                )
            })
            .collect();
        let order = Value::Array(
            (1..=count)
                .map(|index| text_value(&index.to_string()))
                .collect(),
        );
        let script = object(vec![
            ("id", text_value("tb")),
            ("name", text_value("Trouble Brewing")),
            ("edition", text_value("tb")),
            (
                "roles",
                Value::Array(roles::ALL.iter().map(|id| text_value(id)).collect()),
            ),
        ]);
        let setup = object(vec![
            ("count", Value::Number(f64::from(count))),
            (
                "roles",
                Value::Array(roles.iter().map(|id| text_value(id)).collect()),
            ),
            ("bluffs", Value::Array(Vec::new())),
            ("drunkShownId", Value::Null),
            ("herringId", Value::Null),
            (
                "info",
                object(vec![
                    ("washerwoman", Value::Null),
                    ("librarian", Value::Null),
                    ("investigator", Value::Null),
                ]),
            ),
            ("ready", Value::Bool(false)),
        ]);
        State::from_value(object(vec![
            ("v", Value::Number(4.0)),
            ("scriptId", text_value("tb")),
            ("script", script),
            ("phase", text_value("setup")),
            ("setup", setup),
            ("order", order),
            ("players", Value::Object(players)),
            ("log", Value::Array(Vec::new())),
            ("applied", Value::Object(Vec::new())),
            (
                "journal",
                object(vec![
                    ("base", Value::Null),
                    ("entries", Value::Array(Vec::new())),
                ]),
            ),
            ("notes", text_value("")),
        ]))
        .unwrap()
    }

    pub fn inputs() -> crate::command::Inputs {
        crate::command::Inputs::parse(
            r#"{"timestamp":"2026-11-30T00:00:00.000Z","seed":"seed","id":"cmd"}"#,
        )
        .unwrap()
    }

    pub fn finish_night_queue(state: &mut State) {
        with_state_object(state, |root| {
            if let Some(night) = model::field_mut(root, "night")
                && let Some(queue) = super::model::array_mut(night, "queue")
            {
                for step in queue.iter_mut() {
                    super::model::set(step, "done", Value::Bool(true));
                }
            }
        });
    }

    pub fn with_bluffs(state: &mut State) {
        with_setup(state, |setup| {
            set(
                setup,
                "bluffs",
                Value::Array(vec![
                    text_value("soldier"),
                    text_value("saint"),
                    text_value("recluse"),
                ]),
            );
        });
    }

    #[test]
    fn an_eight_player_bag_is_legal() {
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
        assert_eq!(setup_problems(&state), Vec::new());
    }

    #[test]
    fn a_bag_with_the_wrong_composition_is_rejected() {
        let state = game(
            8,
            &[
                "washerwoman",
                "librarian",
                "investigator",
                "chef",
                "empath",
                "butler",
                "poisoner",
                "baron",
            ],
        );
        assert!(
            setup_problems(&state)
                .iter()
                .any(|problem| problem.code == "composition")
        );
    }

    #[test]
    fn the_godfather_minus_without_a_base_outsider_is_named() {
        let mut state = game(
            7,
            &[
                "washerwoman",
                "librarian",
                "investigator",
                "chef",
                "empath",
                "godfather",
                "imp",
            ],
        );
        with_state_object(&mut state, |root| {
            if let Some(script) = model::field_mut(root, "script") {
                let mut list = model::array(script, "roles").to_vec();
                list.push(text_value("godfather"));
                model::set(script, "roles", Value::Array(list));
            }
            if let Some(setup) = model::field_mut(root, "setup") {
                model::set(setup, "godfatherOutsider", Value::Number(-1.0));
            }
        });
        let problems = setup_problems(&state);
        assert!(
            problems
                .iter()
                .any(|problem| problem.code == "godfather-minus"),
            "{problems:?}"
        );
    }

    #[test]
    fn the_setup_modifiers_compose_in_any_script_order() {
        let ordered = roles::composition_for_shift(
            9,
            &[
                "godfather".to_string(),
                "fanggu".to_string(),
                "vigormortis".to_string(),
            ],
            1,
        )
        .unwrap();
        let reversed = roles::composition_for_shift(
            9,
            &[
                "vigormortis".to_string(),
                "fanggu".to_string(),
                "godfather".to_string(),
            ],
            1,
        )
        .unwrap();
        assert_eq!(ordered, reversed);
        let base = roles::composition(9).unwrap();
        // Godfather +1 and Fang Gu +1 with the Vigormortis -1: one extra
        // Outsider and one fewer Townsfolk.
        assert_eq!(ordered[1], base[1] + 1);
        assert_eq!(ordered[0], base[0] - 1);
    }

    #[test]
    fn a_deal_places_every_role_once_and_reaches_the_first_night() {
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
        // Prepare the three bluffs the seven-plus rule asks for.
        with_setup(&mut state, |setup| {
            set(
                setup,
                "bluffs",
                Value::Array(vec![
                    text_value("soldier"),
                    text_value("saint"),
                    text_value("recluse"),
                ]),
            );
        });
        let mut context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        start_game(&mut state, None, true, &mut context).unwrap();
        assert_eq!(model::phase(&state), "night");
        let mut dealt = Vec::new();
        for (_, player) in model::ordered(&state) {
            dealt.push(model::role_of(&player).unwrap());
        }
        dealt.sort();
        let mut bag = model::setup_roles(&state);
        bag.sort();
        assert_eq!(dealt, bag);
        let _ = inputs();
    }

    #[test]
    fn a_claim_marks_the_seat_and_keeps_a_trimmed_name() {
        let mut state = game(5, &["washerwoman", "soldier", "butler", "poisoner", "imp"]);
        with_player(&mut state, &key("1"), |player| {
            set(player, "roleId", text_value("soldier"));
        });
        claim_seat(&mut state, &key("1"), "  Аня  ").unwrap();
        assert_eq!(model::name_of(&state, &key("1")), "Аня");
        assert!(boolean(model::player(&state, &key("1")).unwrap(), "claimed").unwrap());
        assert_eq!(claim_seat(&mut state, &key("1"), "Боря"), Err("error.49"));
    }
}
