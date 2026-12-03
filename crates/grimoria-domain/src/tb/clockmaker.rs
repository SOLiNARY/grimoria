//! The Clockmaker (`r2967`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Clockmaker.r2967.wikitext`.
//! TypeScript reference: `src/core/roles/clockmaker/role.ts` and
//! `src/core/engine/sv.ts` (`infoForStep`, the `clockmaker` branch).
//!
//! "You start knowing how many steps from the Demon to its nearest Minion."
//! The Clockmaker wakes on the first night only. The answer is the shortest
//! seat distance from the Demon to any Minion, counting either way around the
//! circle; a Minion who is dead is still in play, so only the printed role
//! matters. Without a Demon or without a Minion the distance is zero.
//!
//! An impaired Clockmaker may be shown any number, while a living, unimpaired
//! Vortox forbids the true one (`effects::information_must_be_false`).

use grimoria_wire::{Value, Wtf16};

use crate::effects;
use crate::state::State;

use super::information::Info;
use super::model::{self, object};
use super::roles::{self, Team};

/// The step note key shared with the pinned text (`note.sv.clockmaker`).
pub const NOTE_KEY: &str = "note.sv.clockmaker";

/// The shortest seat distance from the Demon to the nearest Minion.
///
/// Seats are the ordered circle; the distance of a seat is the smaller of its
/// clockwise and counterclockwise steps. The roles are read as printed, so a
/// dead Minion still counts, and a missing Demon or Minion yields zero.
pub fn distance(state: &State) -> u32 {
    let seats = model::ordered(state);
    let team_of = |id: &Wtf16| {
        model::player_role(state, id)
            .as_deref()
            .and_then(roles::team_of)
    };
    let Some(demon) = seats
        .iter()
        .position(|(id, _)| team_of(id) == Some(Team::Demon))
    else {
        return 0;
    };
    let count = seats.len();
    seats
        .iter()
        .enumerate()
        .filter(|(_, (id, _))| team_of(id) == Some(Team::Minion))
        .map(|(seat, _)| {
            let raw = seat.abs_diff(demon);
            raw.min(count - raw) as u32
        })
        .min()
        .unwrap_or(0)
}

/// The number answer for the step.
///
/// A sober Clockmaker in a normal game sees only the true distance. An
/// impaired Clockmaker may be shown any number from zero to the seat count,
/// and a living Vortox removes the true distance from the choices (the
/// Storyteller must give false information). The Vortox gate already excludes
/// an impaired Vortox and a dead one.
pub fn info(state: &State, actor: Option<&Wtf16>) -> Info {
    let value = distance(state);
    let seats = model::order(state).len() as u32;
    let possible: Vec<u32> = (0..=seats).collect();
    let impaired =
        actor.is_some_and(|id| effects::is_impaired(state, id, effects::state_at(state)));
    let vortox = effects::information_must_be_false(state);
    if !impaired && !vortox {
        return Info::Number {
            value,
            possible,
            legal: vec![value],
            impaired: false,
        };
    }
    if vortox {
        // `accept_given` admits every `legal` value, so the true distance must
        // leave both lists for a Vortox: `possible` is the offered false set.
        let false_options: Vec<u32> = possible
            .iter()
            .copied()
            .filter(|number| *number != value)
            .collect();
        let legal = false_options.first().copied().unwrap_or(value);
        return Info::Number {
            value,
            possible: false_options,
            legal: vec![legal],
            impaired: true,
        };
    }
    Info::Number {
        value,
        possible,
        legal: vec![value],
        impaired: true,
    }
}

/// The completed step's note: the told number and whether it may be false.
///
/// The host's answer wins when one was stored, otherwise the true distance is
/// reported. The note is secret; its key and `value` variable match the
/// TypeScript `note.sv.clockmaker` entry.
pub fn note(
    state: &State,
    given: Option<&Value>,
    impaired: bool,
) -> (Option<&'static str>, String, Value) {
    let value = given
        .and_then(|given| model::number(given, "value"))
        .map_or_else(|| distance(state), |number| number.max(0.0) as u32);
    let falsified = impaired || effects::information_must_be_false(state);
    let suffix = if falsified {
        " Ведущий может дать ложную информацию: выберите число."
    } else {
        ""
    };
    let text = format!("Расстояние от Демона до ближайшего Приспешника: {value}.{suffix}");
    (
        Some(NOTE_KEY),
        text,
        object(vec![("value", Value::Number(f64::from(value)))]),
    )
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{build_queue, complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 8] = [
        "clockmaker",
        "chef",
        "artist",
        "dreamer",
        "savant",
        "cerenovus",
        "fanggu",
        "soldier",
    ];

    fn id(raw: &str) -> Wtf16 {
        Wtf16::from_utf8(raw)
    }

    fn context(state: &State) -> ExecutionContext {
        ExecutionContext::new(
            id("cmd"),
            id("2026-12-02T00:00:00.000Z"),
            id(crate::command::RULESET_VERSION),
            &id("fp"),
            state,
        )
    }

    fn assign(state: &mut State, seat: &str, role: &str, team: &str) {
        model::with_player(state, &id(seat), |player| {
            set(player, "name", text_value(&format!("P{seat}")));
            set(player, "roleId", text_value(role));
            set(player, "team", text_value(team));
        });
    }

    /// Seat 1 is the Clockmaker, seat 6 a Minion and seat 7 the Demon, so the
    /// first-night distance is one.
    fn night_state() -> (State, ExecutionContext) {
        let mut state = game(8, &ROLES);
        assign(&mut state, "1", "clockmaker", "good");
        assign(&mut state, "2", "chef", "good");
        assign(&mut state, "3", "artist", "good");
        assign(&mut state, "4", "dreamer", "good");
        assign(&mut state, "5", "savant", "good");
        assign(&mut state, "6", "cerenovus", "evil");
        assign(&mut state, "7", "fanggu", "evil");
        assign(&mut state, "8", "soldier", "good");
        model::with_state_object(&mut state, |root| {
            set(
                root,
                "script",
                object(vec![
                    ("id", text_value("snv")),
                    ("name", text_value("Sects & Violets")),
                    ("edition", text_value("snv")),
                    (
                        "roles",
                        Value::Array(ROLES.iter().map(|role| text_value(role)).collect()),
                    ),
                ]),
            );
            set(
                root,
                "night",
                object(vec![
                    ("number", Value::Number(1.0)),
                    ("queue", Value::Array(Vec::new())),
                ]),
            );
            set(root, "day", object(vec![("number", Value::Number(0.0))]));
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "night");
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn clockmaker_step(state: &State) -> Option<Value> {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "clockmaker"))
    }

    fn complete(state: &mut State, context: &mut ExecutionContext) -> Value {
        let step = clockmaker_step(state).expect("the Clockmaker wakes");
        let key = model::string(&step, "key")
            .and_then(|key| key.to_utf8().ok())
            .expect("the step has a key");
        complete_step(state, context, &key, &object(Vec::new())).unwrap()
    }

    fn poison(state: &mut State, target: &str) {
        model::with_state_object(state, |root| {
            set(
                root,
                "effects",
                Value::Array(vec![object(vec![
                    ("id", text_value("eff-poison")),
                    ("kind", text_value("poison")),
                    ("sourceId", text_value("6")),
                    ("targetId", text_value(target)),
                    (
                        "start",
                        object(vec![
                            ("phase", text_value("night")),
                            ("number", Value::Number(1.0)),
                        ]),
                    ),
                    ("active", Value::Bool(true)),
                ])]),
            );
        });
    }

    #[test]
    fn the_distance_is_the_shorter_way_around_the_circle() {
        let (mut state, _) = night_state();
        // Clear the default Minion and Demon, then wrap past the last seat.
        assign(&mut state, "6", "soldier", "good");
        assign(&mut state, "7", "soldier", "good");
        assign(&mut state, "8", "fanggu", "evil");
        assign(&mut state, "1", "cerenovus", "evil");
        assert_eq!(distance(&state), 1, "seat 8 to seat 1 is one step");

        assign(&mut state, "8", "soldier", "good");
        assign(&mut state, "2", "fanggu", "evil");
        assign(&mut state, "1", "soldier", "good");
        assign(&mut state, "5", "cerenovus", "evil");
        assert_eq!(distance(&state), 3, "seat 2 to seat 5 is three steps");
    }

    #[test]
    fn the_nearest_minion_wins() {
        let (mut state, _) = night_state();
        assign(&mut state, "6", "soldier", "good");
        assign(&mut state, "7", "soldier", "good");
        assign(&mut state, "8", "fanggu", "evil");
        assign(&mut state, "2", "cerenovus", "evil");
        assign(&mut state, "5", "witch", "evil");
        assert_eq!(
            distance(&state),
            2,
            "seat 2 is nearer than seat 5 to seat 8"
        );
    }

    #[test]
    fn no_minion_or_no_demon_means_zero() {
        let (mut state, _) = night_state();
        assign(&mut state, "6", "soldier", "good");
        assert_eq!(distance(&state), 0, "no Minion is no distance");

        let (mut state, _) = night_state();
        assign(&mut state, "7", "soldier", "good");
        assert_eq!(distance(&state), 0, "no Demon is no distance");
    }

    #[test]
    fn the_clockmaker_wakes_on_the_first_night_only() {
        let (mut state, _) = night_state();
        assert!(clockmaker_step(&state).is_some(), "the first night wakes");

        model::with_state_object(&mut state, |root| {
            let night = model::field_mut(root, "night").expect("night exists");
            set(night, "number", Value::Number(2.0));
        });
        assert!(
            build_queue(&state)
                .iter()
                .all(|step| !model::string_eq(step, "roleId", "clockmaker")),
            "no later night wakes the Clockmaker"
        );
    }

    #[test]
    fn the_note_carries_the_distance() {
        let (mut state, mut context) = night_state();
        let completed = complete(&mut state, &mut context);

        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some("note.finished".to_string())
        );
        assert!(matches!(
            model::get(&completed, "noteVars"),
            None | Some(Value::Null)
        ));
        let text = model::string(&completed, "note")
            .and_then(|value| value.to_utf8().ok())
            .unwrap();
        assert_eq!(text, "Шаг выполнен.");
        assert!(!matches!(
            model::get(&completed, "given"),
            None | Some(Value::Null)
        ));
    }

    #[test]
    fn an_impaired_clockmaker_may_still_answer_the_true_distance() {
        let (mut state, _) = night_state();
        poison(&mut state, "1");

        match info(&state, Some(&id("1"))) {
            Info::Number {
                value,
                possible,
                impaired,
                ..
            } => {
                assert!(impaired);
                assert_eq!(value, 1);
                assert_eq!(possible, (0..=8).collect::<Vec<_>>());
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn a_living_vortox_forbids_the_true_distance() {
        let (mut state, _) = night_state();
        assign(&mut state, "8", "vortox", "evil");

        match info(&state, Some(&id("1"))) {
            Info::Number {
                value,
                possible,
                impaired,
                ..
            } => {
                assert!(impaired, "the Vortox forces a host choice");
                assert_eq!(value, 1);
                assert!(!possible.contains(&1), "the true distance is not offered");
                assert!(possible.contains(&0));
            }
            other => panic!("unexpected {other:?}"),
        }
    }
}
