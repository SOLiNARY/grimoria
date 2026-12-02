//! Registration, alignment and neighbour facts for Trouble Brewing.

use grimoria_wire::Wtf16;

use crate::effects::is_impaired;
use crate::state::State;

use super::model::{self};
use super::roles::{self, Team};

/// A Storyteller registration override, keyed by seat.
pub type Registrations = Vec<(Wtf16, String)>;

pub fn registration_for<'a>(registrations: &'a Registrations, id: &Wtf16) -> Option<&'a str> {
    registrations
        .iter()
        .find(|(seat, _)| seat == id)
        .map(|(_, value)| value.as_str())
}

fn registration_applies(state: &State, id: &Wtf16) -> bool {
    !is_impaired(state, id, crate::effects::state_at(state))
}

pub fn alignment_of(
    state: &State,
    id: &Wtf16,
    registrations: &Registrations,
) -> Option<&'static str> {
    model::player(state, id)?;
    if registration_applies(state, id)
        && let Some(override_value) = registration_for(registrations, id)
    {
        match override_value {
            "good" => return Some("good"),
            "evil" => return Some("evil"),
            _ => {}
        }
    }
    let team = model::team_of_player(state, id)?;
    Some(if team == Team::Minion || team == Team::Demon {
        "evil"
    } else {
        "good"
    })
}

pub fn registers_as_demon(state: &State, id: &Wtf16, registrations: &Registrations) -> bool {
    if model::player_role(state, id).as_deref() == Some("recluse")
        && registration_applies(state, id)
        && registration_for(registrations, id) == Some("demon")
    {
        return true;
    }
    model::player_role(state, id)
        .as_deref()
        .and_then(crate::registry::character)
        .is_some_and(|character| character.team == Team::Demon)
}

pub fn may_register_as(
    state: &State,
    id: &Wtf16,
    alignment: &str,
    registrations: &Registrations,
) -> bool {
    let Some(team) = model::player_role(state, id)
        .as_deref()
        .and_then(roles::team_of)
    else {
        return false;
    };
    let actual = if team == Team::Minion || team == Team::Demon {
        "evil"
    } else {
        "good"
    };
    if actual == alignment {
        return true;
    }
    if !registration_applies(state, id) {
        return false;
    }
    match (model::player_role(state, id).as_deref(), alignment) {
        (Some("spy"), "good") => true,
        (Some("recluse"), "evil") => true,
        _ => registration_for(registrations, id) == Some(alignment),
    }
}

pub fn registers_as(
    state: &State,
    id: &Wtf16,
    registration: &str,
    registrations: &Registrations,
) -> bool {
    let Some(team) = model::player_role(state, id)
        .as_deref()
        .and_then(roles::team_of)
    else {
        return false;
    };
    if team.as_str() == registration {
        return true;
    }
    if !registration_applies(state, id) {
        return false;
    }
    match (model::player_role(state, id).as_deref(), registration) {
        (Some("spy"), "townsfolk" | "outsider") => {
            registration_for(registrations, id) == Some(registration)
        }
        (Some("recluse"), "minion" | "demon") => {
            registration_for(registrations, id) == Some(registration)
        }
        _ => false,
    }
}

/// Whether a character is both in the current script and in the registry.
pub fn character_in_script(state: &State, id: &str) -> bool {
    crate::registry::character(id).is_some()
        && model::script_roles(state).iter().any(|role| role == id)
}

/// The characters a seat may be shown as. An impaired actor may be shown any
/// character; an impaired Spy or Recluse has no registration to offer.
pub fn character_choices(state: &State, target_id: &Wtf16, actor_impaired: bool) -> Vec<String> {
    if actor_impaired {
        return roles::ALL.iter().map(|id| (*id).to_string()).collect();
    }
    if is_impaired(state, target_id, crate::effects::state_at(state)) {
        return model::player_role(state, target_id).into_iter().collect();
    }
    match model::player_role(state, target_id).as_deref() {
        Some("recluse") => {
            let mut choices = vec!["recluse".to_string()];
            choices.extend(
                roles::ALL
                    .iter()
                    .filter(|id| matches!(roles::team_of(id), Some(Team::Minion | Team::Demon)))
                    .map(|id| (*id).to_string()),
            );
            choices
        }
        Some("spy") => {
            let mut choices = vec!["spy".to_string()];
            choices.extend(
                roles::ALL
                    .iter()
                    .filter(|id| {
                        matches!(roles::team_of(id), Some(Team::Townsfolk | Team::Outsider))
                    })
                    .map(|id| (*id).to_string()),
            );
            choices
        }
        Some(role) => vec![role.to_string()],
        None => Vec::new(),
    }
}

/// Whether a player registers as alive: still breathing and not the Zombuul's
/// registered death.
pub fn registers_alive(state: &State, id: &Wtf16) -> bool {
    model::is_alive(state, id)
        && !model::player(state, id)
            .is_some_and(|player| model::boolean(player, "registeredDead").unwrap_or(false))
}

/// The two nearest living neighbours, clockwise then counter-clockwise.
pub fn alive_neighbors(state: &State, id: &Wtf16) -> Vec<Wtf16> {
    let order = model::order(state);
    let Some(at) = order.iter().position(|candidate| candidate == id) else {
        return Vec::new();
    };
    let living: Vec<Wtf16> = model::living_ids(state)
        .into_iter()
        .filter(|candidate| registers_alive(state, candidate))
        .collect();
    let mut found = Vec::new();
    for direction in [-1isize, 1] {
        for step in 1..order.len() {
            let index =
                (at as isize + direction * step as isize).rem_euclid(order.len() as isize) as usize;
            let candidate = &order[index];
            if candidate == id {
                continue;
            }
            if living.iter().any(|living| living == candidate) {
                found.push(candidate.clone());
                break;
            }
        }
    }
    found.dedup();
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::model::object;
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
    fn the_alignment_predicate_matches_the_real_team_by_default() {
        let state = dealt(
            8,
            &[
                "washerwoman",
                "soldier",
                "virgin",
                "slayer",
                "mayor",
                "recluse",
                "poisoner",
                "imp",
            ],
        );
        for id in model::order(&state) {
            let expected = model::team_of_player(&state, &id).map(|team| {
                if matches!(team, roles::Team::Minion | roles::Team::Demon) {
                    "evil"
                } else {
                    "good"
                }
            });
            assert_eq!(
                alignment_of(&state, &id, &Vec::new()),
                expected,
                "registration alignment must match the real team"
            );
        }
    }

    #[test]
    fn a_sober_recluse_may_register_as_a_minion_or_demon() {
        let state = dealt(
            8,
            &[
                "washerwoman",
                "soldier",
                "virgin",
                "slayer",
                "mayor",
                "recluse",
                "poisoner",
                "imp",
            ],
        );
        let recluse = find_role(&state, "recluse");
        let choices = character_choices(&state, &recluse, false);
        assert!(choices.contains(&"imp".to_string()));
        assert!(choices.contains(&"recluse".to_string()));
        assert!(!choices.contains(&"soldier".to_string()));
    }

    #[test]
    fn a_poisoned_spy_has_no_registration() {
        let mut state = dealt(
            8,
            &[
                "washerwoman",
                "soldier",
                "virgin",
                "slayer",
                "mayor",
                "butler",
                "spy",
                "imp",
            ],
        );
        let spy = find_role(&state, "spy");
        let effect = object(vec![
            ("id", model::text_value("eff-1-0000")),
            ("kind", model::text_value("poison")),
            ("sourceId", model::text_value("1")),
            ("targetId", grimoria_wire::Value::String(spy.clone())),
            (
                "start",
                object(vec![
                    ("phase", model::text_value("night")),
                    ("number", grimoria_wire::Value::Number(1.0)),
                ]),
            ),
            ("active", grimoria_wire::Value::Bool(true)),
        ]);
        model::with_state_object(&mut state, |root| {
            model::set(root, "effects", grimoria_wire::Value::Array(vec![effect]));
        });
        assert_eq!(
            character_choices(&state, &spy, false),
            vec!["spy".to_string()]
        );
    }

    #[test]
    fn a_registered_dead_player_is_not_an_alive_neighbour() {
        let mut state = game(5, &["tealady", "zombuul", "imp", "chef", "soldier"]);
        for (id, role, team) in [
            ("1", "tealady", "good"),
            ("2", "zombuul", "evil"),
            ("3", "imp", "evil"),
            ("4", "chef", "good"),
            ("5", "soldier", "good"),
        ] {
            model::with_player(&mut state, &Wtf16::from_utf8(id), |player| {
                model::set(player, "roleId", model::text_value(role));
                model::set(player, "team", model::text_value(team));
            });
        }
        let tealady = Wtf16::from_utf8("1");
        let zombuul = Wtf16::from_utf8("2");
        assert!(alive_neighbors(&state, &tealady).contains(&zombuul));
        model::with_player(&mut state, &zombuul, |player| {
            model::set(player, "registeredDead", grimoria_wire::Value::Bool(true));
        });
        assert!(!alive_neighbors(&state, &tealady).contains(&zombuul));
    }
}
