//! The Oracle (`r2909`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Oracle.r2909.wikitext`.
//! TypeScript reference: `src/core/roles/oracle/role.ts` and
//! `src/core/engine/sv.ts` (`svInfoForStep`).
//!
//! "Each night*, you learn how many dead players are evil." The count is read
//! from the current roster, not from the death log: a player the Zombuul has
//! registered dead is one of the dead, and a resurrected player is not. Each
//! dead player's alignment goes through the registration helper, so a dead
//! Spy or Recluse may be counted by the alignment they register as.
//!
//! A drunk or poisoned Oracle may be shown any number; a living, unimpaired
//! Vortox (r3017) forces a false one.

use grimoria_wire::Wtf16;

use crate::effects::{information_must_be_false, is_impaired, state_at};
use crate::state::State;

use super::information::Info;
use super::model::{self, object};
use super::registration::{self, Registrations};

/// The step note key shared with the pinned text (`note.sv.oracle`).
pub const NOTE_KEY: &str = "note.sv.oracle";

/// How many players register as dead and as evil.
pub fn count(state: &State, registrations: &Registrations) -> u32 {
    model::order(state)
        .iter()
        .filter(|id| !registration::registers_alive(state, id))
        .filter(|id| registration::alignment_of(state, id, registrations) == Some("evil"))
        .count() as u32
}

/// The Oracle's number for the current night. An impaired Oracle may be shown
/// any number; a Vortox forbids the true one.
pub fn info(state: &State, actor: Option<&Wtf16>, registrations: &Registrations) -> Info {
    let value = count(state, registrations);
    let possible: Vec<u32> = (0..=model::order(state).len() as u32).collect();
    if information_must_be_false(state) {
        let legal: Vec<u32> = possible
            .iter()
            .copied()
            .filter(|number| *number != value)
            .collect();
        return Info::Number {
            value: legal.first().copied().unwrap_or(value),
            possible,
            legal,
            // `impaired` selects the free-choice options; a Vortox already
            // owns the legal set, so the host picks from the false numbers.
            impaired: false,
        };
    }
    let impaired = actor.is_some_and(|id| is_impaired(state, id, state_at(state)));
    Info::Number {
        value,
        possible: possible.clone(),
        legal: if impaired { possible } else { vec![value] },
        impaired,
    }
}

/// The completed step's note: the number the host actually showed.
pub fn note(
    state: &State,
    step: &grimoria_wire::Value,
    registrations: &Registrations,
) -> (Option<&'static str>, String, grimoria_wire::Value) {
    let value = given_number(step).unwrap_or_else(|| count(state, registrations));
    (
        Some(NOTE_KEY),
        format!("Мёртвых злых игроков: {value}."),
        object(vec![(
            "value",
            grimoria_wire::Value::Number(f64::from(value)),
        )]),
    )
}

/// The host's chosen number, either bare or inside `{"value": n}`.
fn given_number(step: &grimoria_wire::Value) -> Option<u32> {
    match model::get(step, "given")? {
        grimoria_wire::Value::Number(number) => Some(number.max(0.0) as u32),
        given => Some(model::number(given, "value")?.max(0.0) as u32),
    }
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 5] = ["oracle", "chef", "po", "clockmaker", "savant"];

    fn id(raw: &str) -> Wtf16 {
        Wtf16::from_utf8(raw)
    }

    fn assign(state: &mut State, seat: &str, role: &str, team: &str) {
        model::with_player(state, &id(seat), |player| {
            set(player, "roleId", text_value(role));
            set(player, "team", text_value(team));
        });
    }

    fn die(state: &mut State, seat: &str) {
        model::with_player(state, &id(seat), |player| {
            set(player, "alive", Value::Bool(false));
        });
    }

    fn night_state(night: u32) -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        assign(&mut state, "1", "oracle", "good");
        assign(&mut state, "2", "chef", "good");
        assign(&mut state, "3", "po", "evil");
        assign(&mut state, "4", "clockmaker", "good");
        assign(&mut state, "5", "savant", "good");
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
                    ("number", Value::Number(f64::from(night))),
                    ("queue", Value::Array(Vec::new())),
                ]),
            );
            set(
                root,
                "day",
                object(vec![(
                    "number",
                    Value::Number(f64::from(night.saturating_sub(1))),
                )]),
            );
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "night");
        let mut context = ExecutionContext::new(
            id("cmd"),
            id("2026-12-02T00:00:00.000Z"),
            id(crate::command::RULESET_VERSION),
            &id("fp"),
            &state,
        );
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn oracle_step(state: &State) -> Option<Value> {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "oracle"))
    }

    #[test]
    fn zero_evil_dead_players_is_zero() {
        let (mut state, _) = night_state(2);
        die(&mut state, "2");
        die(&mut state, "4");

        assert_eq!(count(&state, &Vec::new()), 0);
    }

    #[test]
    fn two_dead_evil_players_are_two() {
        let (mut state, _) = night_state(2);
        assign(&mut state, "5", "fanggu", "evil");
        die(&mut state, "3");
        die(&mut state, "5");

        assert_eq!(count(&state, &Vec::new()), 2);
    }

    #[test]
    fn a_registered_dead_zombuul_counts_by_its_registered_alignment() {
        let (mut state, _) = night_state(2);
        assign(&mut state, "2", "zombuul", "evil");
        model::with_player(&mut state, &id("2"), |player| {
            // The first death is announced but the Zombuul is still breathing.
            set(player, "registeredDead", Value::Bool(true));
        });

        assert_eq!(count(&state, &Vec::new()), 1);
        assert_eq!(
            count(&state, &vec![(id("2"), "good".to_string())]),
            0,
            "a Storyteller registration of good removes it from the count"
        );
    }

    #[test]
    fn dead_spy_and_recluse_use_their_registered_alignment() {
        let (mut state, _) = night_state(2);
        assign(&mut state, "2", "spy", "evil");
        assign(&mut state, "3", "recluse", "good");
        die(&mut state, "2");
        die(&mut state, "3");

        assert_eq!(count(&state, &Vec::new()), 1, "the dead Spy is evil");
        assert_eq!(
            count(&state, &vec![(id("2"), "good".to_string())]),
            0,
            "a Spy may register as good"
        );
        assert_eq!(
            count(&state, &vec![(id("3"), "evil".to_string())]),
            2,
            "a Recluse may register as evil"
        );
    }

    #[test]
    fn the_oracle_does_not_wake_on_the_first_night() {
        let (state, _) = night_state(1);
        assert!(oracle_step(&state).is_none());

        let (state, _) = night_state(2);
        let step = oracle_step(&state).expect("the Oracle wakes after the first night");
        assert_eq!(model::string(&step, "infoKind"), Some(id("number")));
        assert_eq!(model::string(&step, "targetMode"), Some(id("none")));
    }

    #[test]
    fn the_completed_step_emits_the_number_note() {
        let (mut state, mut context) = night_state(2);
        die(&mut state, "3");
        let key = model::string(&oracle_step(&state).unwrap(), "key")
            .and_then(|key| key.to_utf8().ok())
            .unwrap();

        let completed = complete_step(&mut state, &mut context, &key, &object(Vec::new())).unwrap();

        assert!(model::string_eq(&completed, "noteKey", NOTE_KEY));
        assert_eq!(
            model::string(&completed, "note").and_then(|value| value.to_utf8().ok()),
            Some("Мёртвых злых игроков: 1.".to_string())
        );
        let vars = model::get(&completed, "noteVars").unwrap();
        assert_eq!(model::integer(vars, "value"), Some(1));
    }

    #[test]
    fn an_impaired_oracle_may_be_shown_any_number() {
        let (mut state, _) = night_state(2);
        die(&mut state, "3");
        let poison = object(vec![
            ("id", text_value("p")),
            ("kind", text_value("poison")),
            ("sourceId", text_value("2")),
            ("targetId", Value::String(id("1"))),
            (
                "start",
                object(vec![
                    ("phase", text_value("night")),
                    ("number", Value::Number(1.0)),
                ]),
            ),
            ("active", Value::Bool(true)),
        ]);
        model::with_state_object(&mut state, |root| {
            set(root, "effects", Value::Array(vec![poison]));
        });

        let info = info(&state, Some(&id("1")), &Vec::new());
        assert!(info.needs_choice());
        assert_eq!(info.options().len(), 6, "every number up to the seat count");
    }

    #[test]
    fn a_vortox_forbids_the_true_number() {
        let (mut state, _) = night_state(2);
        die(&mut state, "3");
        assign(&mut state, "4", "vortox", "evil");

        let info = info(&state, Some(&id("1")), &Vec::new());
        match &info {
            Info::Number { value, legal, .. } => {
                assert_ne!(*value, 1);
                assert!(!legal.contains(&1));
            }
            other => panic!("expected a number, got {other:?}"),
        }
        assert!(info.needs_choice());
        assert!(!info.options().contains(&Value::Number(1.0)));
    }
}
