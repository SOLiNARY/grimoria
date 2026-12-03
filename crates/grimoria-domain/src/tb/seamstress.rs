//! The Seamstress (`r1999`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Seamstress.r1999.wikitext`.
//! TypeScript reference: `src/core/roles/seamstress/role.ts` and
//! `src/core/engine/sv.ts` (`svInfoForStep`).
//!
//! "Once per game, at night, choose 2 players (not yourself): you learn if
//! they are the same alignment." Both targets may be alive or dead or
//! Travellers. The answer follows the registrations in play
//! ([`registration::alignment_of`] already ignores an override on an impaired
//! seat), while an impaired holder leaves the answer to the Storyteller and a
//! living, unimpaired Vortox forces false information.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{information_must_be_false, is_impaired, state_at};
use crate::state::State;

use super::information::Info;
use super::model;
use super::registration::{self, Registrations};

/// The step's note keys, shared with the TypeScript `note.sv.seamstress*`
/// entries.
pub const SAME_KEY: &str = "note.sv.seamstressSame";
pub const DIFFERENT_KEY: &str = "note.sv.seamstressDifferent";

/// Whether the once-per-game ability has already been spent.
pub fn spent(state: &State, actor: &Wtf16) -> bool {
    model::used_flag(state, actor, "seamstress")
}

fn same_alignment(
    state: &State,
    first: &Wtf16,
    second: &Wtf16,
    registrations: &Registrations,
) -> Option<bool> {
    Some(
        registration::alignment_of(state, first, registrations)?
            == registration::alignment_of(state, second, registrations)?,
    )
}

fn answer(state: &State, targets: &[Wtf16], registrations: &Registrations) -> bool {
    match (targets.first(), targets.get(1)) {
        (Some(first), Some(second)) => {
            same_alignment(state, first, second, registrations).unwrap_or(false)
        }
        _ => false,
    }
}

/// The yes-or-no answer. A drunk or poisoned Seamstress may receive either
/// answer, and a Vortox forbids the true one, so both leave the choice to the
/// host.
pub fn info(
    state: &State,
    actor: Option<&Wtf16>,
    targets: &[Wtf16],
    registrations: &Registrations,
) -> Info {
    let impaired = actor.is_some_and(|id| is_impaired(state, id, state_at(state)));
    Info::YesNo {
        value: answer(state, targets, registrations),
        impaired: impaired || information_must_be_false(state),
    }
}

fn given_value(given: Option<&Value>) -> Option<bool> {
    match given? {
        Value::Bool(value) => Some(*value),
        value => model::boolean(value, "value"),
    }
}

/// The completed step's note: the yes or no the Seamstress learned, taken
/// from the host's answer when one was stored.
pub fn note(
    state: &State,
    targets: &[Wtf16],
    given: Option<&Value>,
    impaired: bool,
    registrations: &Registrations,
) -> (Option<&'static str>, String, Value) {
    let same = given_value(given).unwrap_or_else(|| answer(state, targets, registrations));
    let key = if same { SAME_KEY } else { DIFFERENT_KEY };
    let first = targets.first().map(|id| model::name_of(state, id));
    let second = targets.get(1).map(|id| model::name_of(state, id));
    let (Some(first), Some(second)) = (first, second) else {
        return (Some(key), "Цели не выбраны.".to_string(), Value::Null);
    };
    let mut text = format!(
        "{first} и {second}: {}.",
        if same {
            "на одной стороне"
        } else {
            "на разных сторонах"
        }
    );
    if information_must_be_false(state) {
        text.push_str(" Ведущий даёт ложную информацию.");
    } else if impaired {
        text.push_str(
            " Способность не сработала: ведущий может дать ложную информацию или правду.",
        );
    }
    (
        Some(key),
        text,
        model::object(vec![
            ("a", model::text_value(&first)),
            ("b", model::text_value(&second)),
        ]),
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

    const ROLES: [&str; 5] = [
        "seamstress",
        "clockmaker",
        "recluse",
        "cerenovus",
        "dreamer",
    ];

    fn w(text: &str) -> Wtf16 {
        Wtf16::from_utf8(text)
    }

    fn assign(state: &mut State, seat: &str, role: &str, team: &str) {
        model::with_player(state, &w(seat), |player| {
            set(player, "name", text_value(&format!("P{seat}")));
            set(player, "roleId", text_value(role));
            set(player, "team", text_value(team));
        });
    }

    fn context(state: &State) -> ExecutionContext {
        ExecutionContext::new(
            w("cmd"),
            w("2026-12-02T00:00:00.000Z"),
            w(crate::command::RULESET_VERSION),
            &w("fp"),
            state,
        )
    }

    /// Seat 1 is the Seamstress, 2 and 5 are good, 4 is evil, and 3 is a good
    /// Recluse that may register as evil. Seat 6 is a spare good Soldier (a
    /// Vortox in the false-information test).
    fn night_state(night: u32) -> State {
        let mut state = game(6, &ROLES);
        assign(&mut state, "1", "seamstress", "good");
        assign(&mut state, "2", "clockmaker", "good");
        assign(&mut state, "3", "recluse", "good");
        assign(&mut state, "4", "cerenovus", "evil");
        assign(&mut state, "5", "dreamer", "good");
        assign(&mut state, "6", "soldier", "good");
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
            set(root, "phase", text_value("night"));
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
                object(vec![("number", Value::Number(f64::from(night)))]),
            );
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        state
    }

    fn poison(state: &mut State, target: &str) {
        model::with_state_object(state, |root| {
            set(
                root,
                "effects",
                Value::Array(vec![object(vec![
                    ("id", text_value("eff-poison")),
                    ("kind", text_value("poison")),
                    ("sourceId", text_value("4")),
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

    fn targets(seats: &[&str]) -> Value {
        object(vec![(
            "targetIds",
            Value::Array(seats.iter().map(|seat| text_value(seat)).collect()),
        )])
    }

    fn step_and_key(state: &State) -> (Value, String) {
        let step = night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "seamstress"))
            .expect("the Seamstress wakes");
        let key = model::string(&step, "key")
            .and_then(|key| key.to_utf8().ok())
            .expect("the step has a key");
        (step, key)
    }

    fn complete(state: &mut State, context: &mut ExecutionContext, seats: &[&str]) -> Value {
        let (_, key) = step_and_key(state);
        complete_step(state, context, &key, &targets(seats)).expect("the step completes")
    }

    #[test]
    fn two_good_players_answer_yes() {
        let mut state = night_state(1);
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();

        assert_eq!(
            info(&state, Some(&w("1")), &[w("2"), w("5")], &Vec::new()),
            Info::YesNo {
                value: true,
                impaired: false
            }
        );

        let completed = complete(&mut state, &mut context, &["2", "5"]);
        let given = model::get(&completed, "given").expect("the answer is recorded");
        assert_eq!(model::boolean(given, "value"), Some(true));
        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some("note.finished".to_string())
        );
        assert!(spent(&state, &w("1")));
    }

    #[test]
    fn a_good_and_an_evil_player_answer_no() {
        let mut state = night_state(1);
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();

        assert_eq!(
            info(&state, Some(&w("1")), &[w("2"), w("4")], &Vec::new()),
            Info::YesNo {
                value: false,
                impaired: false
            }
        );

        let completed = complete(&mut state, &mut context, &["2", "4"]);
        let given = model::get(&completed, "given").expect("the answer is recorded");
        assert_eq!(model::boolean(given, "value"), Some(false));
        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some("note.finished".to_string())
        );
    }

    #[test]
    fn the_seamstress_cannot_choose_herself() {
        let mut state = night_state(1);
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        let (_, key) = step_and_key(&state);

        let problem = complete_step(&mut state, &mut context, &key, &targets(&["1", "2"]))
            .expect_err("the holder is not a legal target");
        match problem {
            crate::tb::night::StepProblem::Rejected { error_code, .. } => {
                assert_eq!(error_code, "error.40");
            }
            other => panic!("expected a rejection, got {other:?}"),
        }
        assert!(!spent(&state, &w("1")), "a rejected choice spends nothing");
    }

    #[test]
    fn a_second_use_is_rejected() {
        let mut state = night_state(1);
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        complete(&mut state, &mut context, &["2", "5"]);
        assert!(spent(&state, &w("1")));

        // The holder never wakes again, on this night or a later one.
        assert!(build_queue(&state).iter().all(|step| !model::string_eq(
            step,
            "roleId",
            "seamstress"
        )));
        let next = {
            let mut next = night_state(2);
            model::with_player(&mut next, &w("1"), |player| {
                set(player, "roleId", text_value("seamstress"));
            });
            model::mark_used(&mut next, &w("1"), "seamstress");
            next
        };
        assert!(build_queue(&next).iter().all(|step| !model::string_eq(
            step,
            "roleId",
            "seamstress"
        )));

        // A stale step left in a queue is refused too.
        let mut stale = night_state(1);
        let mut stale_context = self::context(&stale);
        start_night(&mut stale, &mut stale_context).unwrap();
        let (_, key) = step_and_key(&stale);
        model::mark_used(&mut stale, &w("1"), "seamstress");
        let problem = complete_step(&mut stale, &mut stale_context, &key, &targets(&["2", "5"]))
            .expect_err("a spent Seamstress cannot use the ability again");
        match problem {
            crate::tb::night::StepProblem::Rejected { error_code, .. } => {
                assert_eq!(error_code, "error.30");
            }
            other => panic!("expected a rejection, got {other:?}"),
        }
    }

    #[test]
    fn a_registered_alignment_flips_the_answer() {
        let mut state = night_state(1);
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();

        // The good Recluse registers as evil.
        let registered = vec![(w("3"), "evil".to_string())];
        assert_eq!(
            info(&state, Some(&w("1")), &[w("2"), w("3")], &Vec::new()),
            Info::YesNo {
                value: true,
                impaired: false
            }
        );
        assert_eq!(
            info(&state, Some(&w("1")), &[w("2"), w("3")], &registered),
            Info::YesNo {
                value: false,
                impaired: false
            }
        );

        let (_, key) = step_and_key(&state);
        let mut options = targets(&["2", "3"]);
        set(
            &mut options,
            "registrations",
            object(vec![("3", text_value("evil"))]),
        );
        let completed = complete_step(&mut state, &mut context, &key, &options).unwrap();
        let given = model::get(&completed, "given").expect("the answer is recorded");
        assert_eq!(model::boolean(given, "value"), Some(false));
        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some("note.finished".to_string())
        );
    }

    #[test]
    fn the_note_reports_the_pair() {
        let state = night_state(1);

        let (key, text, vars) = note(&state, &[w("2"), w("5")], None, false, &Vec::new());
        assert_eq!(key, Some(SAME_KEY));
        assert!(text.contains("P2 и P5: на одной стороне."), "{text}");
        assert_eq!(
            model::string(&vars, "a").and_then(|value| value.to_utf8().ok()),
            Some("P2".to_string())
        );
        assert_eq!(
            model::string(&vars, "b").and_then(|value| value.to_utf8().ok()),
            Some("P5".to_string())
        );

        let (key, text, _) = note(&state, &[w("2"), w("4")], None, false, &Vec::new());
        assert_eq!(key, Some(DIFFERENT_KEY));
        assert!(text.contains("P2 и P4: на разных сторонах."), "{text}");
        assert!(!text.contains("ложную"), "{text}");
    }

    #[test]
    fn an_impaired_seamstress_may_still_learn_the_true_answer() {
        let mut state = night_state(1);
        poison(&mut state, "1");

        let info = info(&state, Some(&w("1")), &[w("2"), w("5")], &Vec::new());
        assert_eq!(
            info,
            Info::YesNo {
                value: true,
                impaired: true
            }
        );
        // The true answer stays offered; the host may choose it.
        assert_eq!(info.options(), vec![Value::Bool(true), Value::Bool(false)]);
        let (key, text, _) = note(&state, &[w("2"), w("5")], None, true, &Vec::new());
        assert_eq!(key, Some(SAME_KEY));
        assert!(text.contains("Способность не сработала"), "{text}");
    }

    #[test]
    fn a_vortox_forces_a_false_answer() {
        let mut state = night_state(1);
        assign(&mut state, "6", "vortox", "evil");
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();

        assert_eq!(
            info(&state, Some(&w("1")), &[w("2"), w("5")], &Vec::new()),
            Info::YesNo {
                value: true,
                impaired: true
            }
        );

        let (_, key) = step_and_key(&state);
        let problem = complete_step(&mut state, &mut context, &key, &targets(&["2", "5"]))
            .expect_err("the Storyteller must supply the false answer");
        assert!(matches!(
            problem,
            crate::tb::night::StepProblem::Choice { .. }
        ));

        let (key, text, _) = note(&state, &[w("2"), w("5")], None, false, &Vec::new());
        assert_eq!(key, Some(SAME_KEY));
        assert!(text.contains("Ведущий даёт ложную информацию"), "{text}");
    }
}
