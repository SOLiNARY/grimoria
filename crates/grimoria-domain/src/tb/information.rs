//! Trouble Brewing information answers and their legal Storyteller options.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{is_impaired, state_at};
use crate::state::State;

use super::model::{self, array, get, object, string, text_value};
use super::registration::{self, Registrations};
use super::roles::{self, Team};

#[derive(Clone, Debug, PartialEq)]
pub enum Info {
    None,
    Grimoire,
    /// One of two players is a prepared character; zero is the Librarian form.
    Prepared {
        role_id: Option<String>,
        pair: [Option<Wtf16>; 2],
        zero: bool,
        impaired: bool,
        options: Vec<String>,
    },
    Number {
        value: u32,
        possible: Vec<u32>,
        legal: Vec<u32>,
        impaired: bool,
    },
    YesNo {
        value: bool,
        impaired: bool,
    },
    Character {
        role_id: Option<String>,
        player_id: Option<Wtf16>,
        options: Vec<String>,
        impaired: bool,
    },
}

impl Info {
    pub fn needs_choice(&self) -> bool {
        match self {
            Self::Prepared {
                impaired, options, ..
            } => *impaired || options.len() > 1,
            Self::Number {
                legal, impaired, ..
            } => *impaired || legal.len() > 1,
            Self::YesNo { impaired, .. } => *impaired,
            Self::Character {
                options, impaired, ..
            } => *impaired || options.len() > 1,
            Self::None | Self::Grimoire => false,
        }
    }

    pub fn options(&self) -> Vec<Value> {
        match self {
            Self::Prepared {
                options,
                role_id,
                pair,
                zero,
                ..
            } => {
                if !options.is_empty() {
                    return options.iter().map(|id| text_value(id)).collect();
                }
                let mut values = Vec::new();
                if *zero {
                    values.push(text_value("zero"));
                } else if let Some(role_id) = role_id {
                    values.push(object(vec![
                        ("roleId", text_value(role_id)),
                        (
                            "pair",
                            Value::Array(
                                pair.iter()
                                    .map(|id| id.clone().map_or(Value::Null, Value::String))
                                    .collect(),
                            ),
                        ),
                    ]));
                }
                values
            }
            Self::Number {
                legal,
                impaired,
                possible,
                ..
            } => {
                if *impaired {
                    possible
                        .iter()
                        .map(|v| Value::Number(f64::from(*v)))
                        .collect()
                } else {
                    legal.iter().map(|v| Value::Number(f64::from(*v))).collect()
                }
            }
            Self::YesNo { .. } => vec![Value::Bool(true), Value::Bool(false)],
            Self::Character { options, .. } => options.iter().map(|id| text_value(id)).collect(),
            Self::None | Self::Grimoire => Vec::new(),
        }
    }

    pub fn to_value(&self) -> Value {
        match self {
            Self::None => object(vec![("kind", text_value("none"))]),
            Self::Grimoire => object(vec![("kind", text_value("grimoire"))]),
            Self::Prepared {
                role_id,
                pair,
                zero,
                impaired,
                options,
            } => {
                if *zero && !*impaired {
                    return object(vec![
                        ("kind", text_value("one-of-two")),
                        ("zero", Value::Bool(true)),
                        ("text", text_value("В игре нет Изгоев.")),
                    ]);
                }
                let mut fields = vec![
                    ("kind", text_value("one-of-two")),
                    ("roleId", role_id.as_deref().map_or(Value::Null, text_value)),
                    (
                        "pair",
                        Value::Array(
                            pair.iter()
                                .map(|id| id.clone().map_or(Value::Null, Value::String))
                                .collect(),
                        ),
                    ),
                ];
                if *zero {
                    fields.push(("zero", Value::Bool(true)));
                }
                fields.push(("matchIndex", Value::Number(0.0)));
                fields.push(("impaired", Value::Bool(*impaired)));
                fields.push(("needsChoice", Value::Bool(*impaired || options.len() > 1)));
                fields.push((
                    "options",
                    Value::Array(if *impaired {
                        options.iter().map(|id| text_value(id)).collect()
                    } else {
                        Vec::new()
                    }),
                ));
                object(fields)
            }
            Self::Number {
                value,
                possible,
                legal,
                impaired,
            } => object(vec![
                ("kind", text_value("number")),
                ("value", Value::Number(f64::from(*value))),
                ("impaired", Value::Bool(*impaired)),
                ("needsChoice", Value::Bool(*impaired || legal.len() > 1)),
                (
                    "options",
                    Value::Array(if *impaired {
                        possible
                            .iter()
                            .map(|v| Value::Number(f64::from(*v)))
                            .collect()
                    } else if legal.len() > 1 {
                        legal.iter().map(|v| Value::Number(f64::from(*v))).collect()
                    } else {
                        Vec::new()
                    }),
                ),
            ]),
            Self::YesNo { value, impaired } => object(vec![
                ("kind", text_value("yes-no")),
                ("value", Value::Bool(*value)),
                ("impaired", Value::Bool(*impaired)),
                ("needsChoice", Value::Bool(*impaired)),
                (
                    "options",
                    Value::Array(if *impaired {
                        vec![Value::Bool(true), Value::Bool(false)]
                    } else {
                        Vec::new()
                    }),
                ),
            ]),
            Self::Character {
                role_id,
                player_id,
                options,
                impaired,
            } => object(vec![
                ("kind", text_value("character")),
                ("roleId", role_id.as_deref().map_or(Value::Null, text_value)),
                (
                    "playerId",
                    player_id.clone().map_or(Value::Null, Value::String),
                ),
                ("impaired", Value::Bool(*impaired)),
                ("needsChoice", Value::Bool(*impaired || options.len() > 1)),
                (
                    "options",
                    Value::Array(options.iter().map(|id| text_value(id)).collect()),
                ),
            ]),
        }
    }
}

fn prepared_info(state: &State, role_id: &str, actor: Option<&Wtf16>, impaired: bool) -> Info {
    let setup_info = get(state.value(), "setup")
        .and_then(|setup| get(setup, "info"))
        .and_then(|info| get(info, role_id));
    let mut options: Vec<String> = match role_id {
        "washerwoman" => roles::TB_TOWNSFOLK
            .iter()
            .map(|id| (*id).to_string())
            .collect(),
        "librarian" => roles::TB_OUTSIDER
            .iter()
            .map(|id| (*id).to_string())
            .collect(),
        "investigator" => roles::TB_MINION
            .iter()
            .map(|id| (*id).to_string())
            .collect(),
        _ => Vec::new(),
    };
    if role_id == "librarian" {
        options.push("zero".to_string());
    }
    let zero = setup_info.is_some_and(|info| matches!(get(info, "zero"), Some(Value::Bool(true))));
    if zero {
        return Info::Prepared {
            role_id: None,
            pair: [None, None],
            zero: true,
            impaired,
            options: if impaired { options } else { Vec::new() },
        };
    }
    let role = setup_info
        .and_then(|info| string(info, "roleId"))
        .and_then(|value| value.to_utf8().ok());
    let pair = setup_info.map(|info| array(info, "pair")).unwrap_or(&[]);
    let pair = [
        pair.first().and_then(|value| match value {
            Value::String(value) => Some(value.clone()),
            _ => None,
        }),
        pair.get(1).and_then(|value| match value {
            Value::String(value) => Some(value.clone()),
            _ => None,
        }),
    ];
    let _ = actor;
    Info::Prepared {
        role_id: role,
        pair,
        zero: false,
        impaired,
        options: if impaired { options } else { Vec::new() },
    }
}

fn chef_info(state: &State, impaired: bool, registrations: &Registrations) -> Info {
    let order = model::order(state);
    let mut pairs = 0u32;
    let mut fewest = 0u32;
    let mut most = 0u32;
    for (index, id) in order.iter().enumerate() {
        let next = &order[(index + 1) % order.len()];
        let good =
            |seat: &Wtf16| registration::alignment_of(state, seat, registrations) == Some("good");
        if !good(id) && !good(next) {
            pairs += 1;
        }
        if registration::may_register_as(state, id, "evil", registrations)
            && registration::may_register_as(state, next, "evil", registrations)
        {
            most += 1;
        }
        if !registration::may_register_as(state, id, "good", registrations)
            && !registration::may_register_as(state, next, "good", registrations)
        {
            fewest += 1;
        }
    }
    let possible: Vec<u32> = (0..=order.len() as u32).collect();
    let legal: Vec<u32> = (fewest..=most).collect();
    Info::Number {
        value: if impaired {
            legal.first().copied().unwrap_or(pairs)
        } else {
            pairs
        },
        possible,
        legal,
        impaired,
    }
}

fn empath_info(
    state: &State,
    actor: &Wtf16,
    impaired: bool,
    registrations: &Registrations,
) -> Info {
    let value = registration::alive_neighbors(state, actor)
        .iter()
        .filter(|id| registration::alignment_of(state, id, registrations) == Some("evil"))
        .count() as u32;
    Info::Number {
        value,
        possible: vec![0, 1, 2],
        legal: vec![value],
        impaired,
    }
}

fn fortune_info(
    state: &State,
    targets: &[Wtf16],
    impaired: bool,
    registrations: &Registrations,
) -> Info {
    // `informationFacts` prefers a truthy `setup.herringId` and falls back to
    // the top-level `herringId`; legacy saves keep both fields.
    let setup_herring = get(state.value(), "setup").and_then(|setup| get(setup, "herringId"));
    let herring = setup_herring
        .and_then(|value| match value {
            Value::String(value) if !value.as_code_units().is_empty() => Some(value.clone()),
            _ => None,
        })
        .or_else(|| {
            get(state.value(), "herringId").and_then(|value| match value {
                Value::String(value) if !value.as_code_units().is_empty() => Some(value.clone()),
                _ => None,
            })
        });
    let value = targets.iter().any(|id| {
        registration::registers_as_demon(state, id, registrations) || herring.as_ref() == Some(id)
    });
    Info::YesNo { value, impaired }
}

fn character_info(
    state: &State,
    target: Option<&Wtf16>,
    actor_impaired: bool,
    registrations: &Registrations,
) -> Info {
    let Some(target) = target else {
        return Info::Character {
            role_id: None,
            player_id: None,
            options: roles::ALL.iter().map(|id| (*id).to_string()).collect(),
            impaired: actor_impaired,
        };
    };
    let role_id = model::player_role(state, target);
    let options = registration::character_choices(state, target, actor_impaired);
    let _ = registrations;
    Info::Character {
        role_id: if actor_impaired {
            options.first().cloned()
        } else {
            role_id
        },
        player_id: Some(target.clone()),
        options,
        impaired: actor_impaired,
    }
}

fn undertaker_info(state: &State, impaired: bool) -> Info {
    let night = model::night_number(state).max(1);
    let death = model::execution_death(state, night.saturating_sub(1));
    let Some(death) = death else {
        return Info::None;
    };
    let player_id = string(death, "playerId");
    let role_id = string(death, "roleId").and_then(|value| value.to_utf8().ok());
    let options = player_id
        .as_ref()
        .map(|id| registration::character_choices(state, id, impaired))
        .unwrap_or_default();
    Info::Character {
        role_id: if impaired {
            options.first().cloned()
        } else {
            role_id
        },
        player_id,
        options,
        impaired,
    }
}

/// Computes the answer for one step of the current night.
pub fn info_for_step(
    state: &State,
    step: &Value,
    target_ids: &[Wtf16],
    registrations: &Registrations,
) -> Info {
    let role = string(step, "roleId").and_then(|value| value.to_utf8().ok());
    let Some(role) = role else {
        return Info::None;
    };
    let actor = string(step, "actorId");
    let impaired = actor
        .as_ref()
        .is_some_and(|id| is_impaired(state, id, state_at(state)));
    match role.as_str() {
        "washerwoman" | "librarian" | "investigator" => {
            prepared_info(state, &role, actor.as_ref(), impaired)
        }
        "chef" => chef_info(state, impaired, registrations),
        "empath" => actor
            .as_ref()
            .map(|id| empath_info(state, id, impaired, registrations))
            .unwrap_or(Info::None),
        "fortuneteller" => fortune_info(state, target_ids, impaired, registrations),
        "undertaker" => undertaker_info(state, impaired),
        "ravenkeeper" => character_info(state, target_ids.first(), impaired, registrations),
        "spy" => Info::Grimoire,
        _ => Info::None,
    }
}

/// Reads the host answer into the step result, rejecting values outside the
/// offered options.
pub fn accept_given(
    info: &Info,
    given: Option<&Value>,
    strict_pair: bool,
) -> Result<Value, String> {
    let Some(given) = given else {
        return Err("Выберите ответ Ведущего.".to_string());
    };
    if strict_pair
        && matches!(info, Info::Prepared { .. })
        && !matches!(model::get(given, "zero"), Some(Value::Bool(true)))
        && !matches!(model::get(given, "pair"), Some(Value::Array(pair)) if pair.len() == 2)
    {
        return Err("Ответ должен назвать двух игроков.".to_string());
    }
    let offered = info.options();
    if offered.is_empty() || offered.iter().any(|option| option == given) {
        return Ok(given.clone());
    }
    // A number answer may arrive as a bare number, a boolean as a boolean.
    match info {
        Info::Number {
            legal,
            possible,
            impaired,
            ..
        } => {
            let allowed = |value: f64| {
                legal.contains(&(value as u32)) || (*impaired && possible.contains(&(value as u32)))
            };
            match given {
                Value::Number(value) if allowed(*value) => Ok(given.clone()),
                Value::Object(_) => match model::get(given, "value") {
                    Some(Value::Number(value)) if allowed(*value) => Ok(given.clone()),
                    _ => Err("Ответ вне допустимых значений.".to_string()),
                },
                _ => Err("Ответ вне допустимых значений.".to_string()),
            }
        }
        Info::YesNo { .. } => match given {
            Value::Bool(_) => Ok(given.clone()),
            Value::Object(_) if matches!(model::get(given, "value"), Some(Value::Bool(_))) => {
                Ok(given.clone())
            }
            _ => Err("Ответ должен быть «да» или «нет».".to_string()),
        },
        Info::Prepared { .. } => match given {
            Value::Object(_)
                if strict_pair
                    && !matches!(model::get(given, "pair"), Some(Value::Array(pair)) if pair.len() == 2) =>
            {
                Err("Ответ должен назвать двух игроков.".to_string())
            }
            Value::String(text)
                if text.to_utf8().as_deref() == Ok("zero")
                    && matches!(info, Info::Prepared { zero: true, .. }) =>
            {
                Ok(given.clone())
            }
            Value::Object(_) => Ok(given.clone()),
            _ => Err("Ответ должен быть парой или «ноль».".to_string()),
        },
        Info::Character { options, .. } => match given {
            Value::String(text)
                if options
                    .iter()
                    .any(|option| text.to_utf8().as_deref() == Ok(option.as_str())) =>
            {
                Ok(given.clone())
            }
            Value::Object(_) => match model::string(given, "roleId") {
                Some(role)
                    if options
                        .iter()
                        .any(|option| role.to_utf8().as_deref() == Ok(option.as_str())) =>
                {
                    Ok(given.clone())
                }
                _ => Err("Ответ вне допустимых персонажей.".to_string()),
            },
            _ => Err("Ответ вне допустимых персонажей.".to_string()),
        },
        _ => Err("Ответ вне допустимых значений.".to_string()),
    }
}

/// A player name when one is set, else the seat label (TypeScript describeGiven).
fn player_label(state: &State, id: &grimoria_wire::Wtf16) -> String {
    let name = model::name_of(state, id);
    if name.is_empty() {
        format!("Игрок {}", model::seat_of(state, id))
    } else {
        name
    }
}

pub fn describe_value(state: &State, given: &Value) -> String {
    // A host's own wording wins over the computed summary (TypeScript
    // describeGiven); a blank string falls through.
    if let Some(text) = model::string(given, "answerText")
        .and_then(|value| value.to_utf8().ok())
        .filter(|text| !text.trim().is_empty())
    {
        return text;
    }
    match model::string(given, "kind")
        .and_then(|value| value.to_utf8().ok())
        .as_deref()
    {
        Some("one-of-two") => {
            if matches!(model::get(given, "zero"), Some(Value::Bool(true))) {
                // TS describeGiven records the host's literal answer, "0".
                return "0".to_string();
            }
            let names: Vec<String> = model::array(given, "pair")
                .iter()
                .filter_map(|value| match value {
                    Value::String(id) => Some(player_label(state, id)),
                    _ => None,
                })
                .collect();
            format!(
                "{}: {}",
                model::string(given, "roleId")
                    .and_then(|value| value.to_utf8().ok())
                    .unwrap_or_else(|| "—".to_string()),
                names.join(" / ")
            )
        }
        Some("number") => model::number(given, "value").unwrap_or(0.0).to_string(),
        Some("yes-no") => match model::get(given, "value") {
            Some(Value::Bool(true)) => "да".to_string(),
            _ => "нет".to_string(),
        },
        Some("character") => model::string(given, "roleId")
            .and_then(|value| value.to_utf8().ok())
            .unwrap_or_else(|| "—".to_string()),
        _ => String::new(),
    }
}

pub fn describe_given(state: &State, info: &Info) -> String {
    match info {
        Info::Prepared {
            role_id,
            pair,
            zero,
            ..
        } => {
            if *zero {
                return "В игре нет Изгоев.".to_string();
            }
            let names: Vec<String> = pair
                .iter()
                .flatten()
                .map(|id| player_label(state, id))
                .collect();
            format!(
                "{}: {}",
                role_id.as_deref().unwrap_or("—"),
                names.join(" / ")
            )
        }
        Info::Number { value, .. } => value.to_string(),
        Info::YesNo { value, .. } => {
            if *value {
                "Да".to_string()
            } else {
                "Нет".to_string()
            }
        }
        Info::Character { role_id, .. } => role_id.clone().unwrap_or_else(|| "—".to_string()),
        Info::None | Info::Grimoire => String::new(),
    }
}

pub fn integer_count(value: Option<&Value>) -> Option<u32> {
    value.and_then(|value| match value {
        Value::Number(number) => Some(*number as u32),
        _ => None,
    })
}

pub fn team_is_outsider(team: Option<Team>) -> bool {
    team == Some(Team::Outsider)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernel::ExecutionContext;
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

    #[test]
    fn the_chef_counts_adjacent_evil_pairs() {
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
        let chef = find_role(&state, "chef");
        let step = object(vec![
            ("roleId", text_value("chef")),
            ("actorId", Value::String(chef)),
        ]);
        match info_for_step(&state, &step, &[], &Vec::new()) {
            Info::Number { possible, .. } => assert_eq!(possible, (0..=8).collect::<Vec<_>>()),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn the_fortune_teller_says_yes_for_the_imp() {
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
        let imp = find_role(&state, "imp");
        let step = object(vec![("roleId", text_value("fortuneteller"))]);
        assert_eq!(
            info_for_step(&state, &step, &[imp], &Vec::new()),
            Info::YesNo {
                value: true,
                impaired: false
            }
        );
    }

    #[test]
    fn a_legacy_setup_herring_wins_over_a_null_top_level_herring() {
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
        let target = find_role(&state, "chef");
        model::with_state_object(&mut state, |root| {
            model::set(root, "herringId", Value::Null);
            model::set(
                root,
                "setup",
                object(vec![("herringId", Value::String(target.clone()))]),
            );
        });
        let step = object(vec![("roleId", text_value("fortuneteller"))]);
        assert_eq!(
            info_for_step(&state, &step, &[target], &Vec::new()),
            Info::YesNo {
                value: true,
                impaired: false
            }
        );
    }

    #[test]
    fn a_prepared_pair_is_read_from_setup() {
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
        crate::tb::setup::auto_secrets(&mut state, false);
        let washer = find_role(&state, "washerwoman");
        let step = object(vec![
            ("roleId", text_value("washerwoman")),
            ("actorId", Value::String(washer)),
        ]);
        match info_for_step(&state, &step, &[], &Vec::new()) {
            Info::Prepared { role_id, pair, .. } => {
                assert!(role_id.is_some());
                assert!(pair[0].is_some() && pair[1].is_some());
            }
            other => panic!("unexpected {other:?}"),
        }
    }
}
