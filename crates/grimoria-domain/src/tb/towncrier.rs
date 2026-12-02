//! The Town Crier (`r3145`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Town_Crier.r3145.wikitext`.
//! TypeScript reference: `src/core/roles/towncrier/role.ts` and
//! `src/core/engine/sv.ts` (`svInfoForStep`).
//!
//! "Each night*, you learn if a Minion nominated today." The answer reads the
//! day that just ended, which is `lastDay`: `night - 1`. A nomination-time
//! `minionNomination` snapshot wins over the fallback scan of the nominator's
//! current role, so a character change later is not read back into the answer.
//! A Demon nomination is not a Minion nomination. A living, unimpaired Vortox
//! ([`information_must_be_false`]) forces the false answer; a drunk or
//! poisoned holder leaves the answer to the Storyteller.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{information_must_be_false, is_impaired, state_at};
use crate::state::State;

use super::information::Info;
use super::model;
use super::roles::{self, Team};

/// The step's note keys, shared with the pinned text.
pub const YES_KEY: &str = "note.sv.towncrierYes";
pub const NO_KEY: &str = "note.sv.towncrierNo";
pub const NO_DAY_KEY: &str = "note.sv.noDay";

/// The only fact the Town Crier reads: whether a Minion nominated.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Nominations {
    pub minion_nominated: bool,
}

fn nomination_minion_nominated(state: &State, nomination: &Value) -> bool {
    // The snapshot records the team at nomination time (Town Crier r3145: a
    // later character change neither hides the original Minion nor adds a new
    // one).
    if let Some(Value::Bool(snapshot)) = model::get(nomination, "minionNomination") {
        return *snapshot;
    }
    let Some(nominator) = model::string(nomination, "nominatorId") else {
        return false;
    };
    model::player_role(state, &nominator)
        .as_deref()
        .and_then(roles::team_of)
        == Some(Team::Minion)
}

/// The ended day's nomination ledger, or `None` when `lastDay` is missing or
/// is not the day before the current night.
pub fn nominations_on(state: &State, day_number: u32) -> Option<Nominations> {
    let day = model::get(state.value(), "lastDay")?;
    if model::integer(day, "number") != Some(day_number) {
        return None;
    }
    if !matches!(model::get(day, "nominations"), Some(Value::Array(_))) {
        return None;
    }
    // An aggregate ledger keeps totals without nominator identities, so its
    // presence never answers from a partial record.
    if model::get(day, "voteCounts").is_some() {
        return None;
    }
    let nominations = model::array(day, "nominations");
    Some(Nominations {
        minion_nominated: nominations
            .iter()
            .any(|nomination| nomination_minion_nominated(state, nomination)),
    })
}

/// The yes-or-no answer for the current night. A missing day and impairment
/// leave the answer to the Storyteller; a Vortox forces the false one.
pub fn info(state: &State, actor: Option<&Wtf16>) -> Info {
    let night = model::night_number(state).max(1);
    let impaired = actor.is_some_and(|id| is_impaired(state, id, state_at(state)));
    let Some(nominations) = nominations_on(state, night.saturating_sub(1)) else {
        return Info::YesNo {
            value: false,
            impaired: true,
        };
    };
    let value = if information_must_be_false(state) {
        !nominations.minion_nominated
    } else {
        nominations.minion_nominated
    };
    Info::YesNo { value, impaired }
}

/// The completed step's note: the yes or no the Town Crier learned, or the
/// manual-answer prompt when the ended day has no usable ledger.
pub fn note(state: &State, impaired: bool) -> (Option<&'static str>, String, Value) {
    let night = model::night_number(state).max(1);
    let Some(nominations) = nominations_on(state, night.saturating_sub(1)) else {
        return (
            Some(NO_DAY_KEY),
            "Нет данных о прошедшем дне: ведущий отвечает вручную.".to_string(),
            Value::Null,
        );
    };
    let vortox = information_must_be_false(state);
    let value = if vortox {
        !nominations.minion_nominated
    } else {
        nominations.minion_nominated
    };
    let key = if value { YES_KEY } else { NO_KEY };
    let mut text = format!(
        "Приспешник выдвигал сегодня: {}.",
        if value { "да" } else { "нет" }
    );
    if vortox {
        text.push_str(" Ведущий даёт ложную информацию.");
    } else if impaired {
        text.push_str(
            " Способность не сработала: ведущий может дать ложную информацию или правду.",
        );
    }
    (Some(key), text, Value::Null)
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{build_queue, complete_step, start_night};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 5] = ["towncrier", "cerenovus", "vortox", "clockmaker", "dreamer"];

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

    fn context(state: &State) -> crate::kernel::ExecutionContext {
        crate::kernel::ExecutionContext::new(
            w("cmd"),
            w("2026-12-02T00:00:00.000Z"),
            w(crate::command::RULESET_VERSION),
            &w("fp"),
            state,
        )
    }

    fn nomination(nominator: &str, snapshot: Option<bool>) -> Value {
        let mut fields = vec![
            ("id", text_value("nom-1-1")),
            ("nominatorId", text_value(nominator)),
            ("nomineeId", text_value("5")),
            ("votes", Value::Array(Vec::new())),
        ];
        if let Some(snapshot) = snapshot {
            fields.push(("minionNomination", Value::Bool(snapshot)));
        }
        object(fields)
    }

    fn kill_vortox(state: &mut State) {
        model::with_player(state, &w("3"), |player| {
            model::set(player, "alive", Value::Bool(false));
        });
    }

    fn night_state(night: u32, nominations: Value) -> State {
        let mut state = game(5, &ROLES);
        assign(&mut state, "1", "towncrier", "good");
        assign(&mut state, "2", "cerenovus", "evil");
        assign(&mut state, "3", "vortox", "evil");
        assign(&mut state, "4", "clockmaker", "good");
        assign(&mut state, "5", "dreamer", "good");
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
            set(
                root,
                "lastDay",
                object(vec![
                    ("number", Value::Number(f64::from(night.saturating_sub(1)))),
                    ("nominations", nominations),
                ]),
            );
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        state
    }

    fn towncrier_step(state: &State) -> Option<Value> {
        build_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "towncrier"))
    }

    #[test]
    fn a_minion_nomination_answers_yes() {
        let mut state = night_state(2, Value::Array(vec![nomination("2", None)]));
        kill_vortox(&mut state);

        assert_eq!(
            nominations_on(&state, 1),
            Some(Nominations {
                minion_nominated: true
            })
        );
        assert_eq!(
            info(&state, Some(&w("1"))),
            Info::YesNo {
                value: true,
                impaired: false
            }
        );
    }

    #[test]
    fn a_day_without_a_minion_nomination_answers_no() {
        let state = night_state(2, Value::Array(vec![nomination("4", None)]));

        assert_eq!(
            nominations_on(&state, 1),
            Some(Nominations {
                minion_nominated: false
            })
        );
    }

    #[test]
    fn a_demon_nomination_is_not_a_minion_nomination() {
        let state = night_state(2, Value::Array(vec![nomination("3", None)]));

        assert_eq!(
            nominations_on(&state, 1),
            Some(Nominations {
                minion_nominated: false
            })
        );
    }

    #[test]
    fn a_nomination_time_snapshot_survives_a_character_change() {
        // Seat 2 is a Minion now, but the recorded nominator was not.
        let state = night_state(2, Value::Array(vec![nomination("2", Some(false))]));

        assert_eq!(
            nominations_on(&state, 1),
            Some(Nominations {
                minion_nominated: false
            })
        );
    }

    #[test]
    fn the_first_night_has_no_towncrier_step() {
        let state = night_state(1, Value::Null);
        assert!(towncrier_step(&state).is_none());

        let later = night_state(2, Value::Array(Vec::new()));
        assert!(towncrier_step(&later).is_some());
    }

    #[test]
    fn a_missing_ended_day_is_a_manual_answer() {
        let mut state = night_state(2, Value::Null);
        model::with_state_object(&mut state, |root| set(root, "lastDay", Value::Null));

        assert_eq!(nominations_on(&state, 1), None);
        assert_eq!(
            info(&state, Some(&w("1"))),
            Info::YesNo {
                value: false,
                impaired: true
            }
        );
        assert_eq!(note(&state, false).0, Some(NO_DAY_KEY));
    }

    #[test]
    fn an_impaired_towncrier_leaves_the_answer_to_the_storyteller() {
        let mut state = night_state(2, Value::Array(vec![nomination("2", None)]));
        kill_vortox(&mut state);
        let start = object(vec![
            ("phase", text_value("night")),
            ("number", Value::Number(1.0)),
        ]);
        model::with_state_object(&mut state, |root| {
            set(
                root,
                "effects",
                Value::Array(vec![object(vec![
                    ("id", text_value("p")),
                    ("kind", text_value("poison")),
                    ("sourceId", text_value("4")),
                    ("targetId", text_value("1")),
                    ("start", start),
                    ("active", Value::Bool(true)),
                ])]),
            );
        });

        let info = info(&state, Some(&w("1")));
        assert_eq!(
            info,
            Info::YesNo {
                value: true,
                impaired: true
            }
        );
        assert!(info.needs_choice());
        let (_, text, _) = note(&state, true);
        assert!(text.contains("может дать ложную информацию"), "{text}");
    }

    #[test]
    fn a_vortox_forces_the_false_answer() {
        let state = night_state(2, Value::Array(vec![nomination("2", None)]));

        assert_eq!(
            info(&state, Some(&w("1"))),
            Info::YesNo {
                value: false,
                impaired: false
            }
        );
        let (key, text, _) = note(&state, false);
        assert_eq!(key, Some(NO_KEY));
        assert!(text.contains("Ведущий даёт ложную информацию"), "{text}");
    }

    #[test]
    fn the_completed_step_carries_the_yes_no_note() {
        let mut state = night_state(2, Value::Array(vec![nomination("2", None)]));
        kill_vortox(&mut state);
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        let key = model::string(&towncrier_step(&state).unwrap(), "key")
            .and_then(|key| key.to_utf8().ok())
            .expect("the step has a key");

        let completed = complete_step(
            &mut state,
            &mut context,
            &key,
            &object(vec![("targetIds", Value::Array(Vec::new()))]),
        )
        .expect("the healthy Town Crier needs no host answer");

        assert_eq!(
            model::string(&completed, "infoKind").and_then(|kind| kind.to_utf8().ok()),
            Some("yes-no".to_string())
        );
        assert_eq!(
            model::string(&completed, "targetMode").and_then(|mode| mode.to_utf8().ok()),
            Some("none".to_string())
        );
        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some(YES_KEY.to_string())
        );
        assert_eq!(model::get(&completed, "noteVars"), Some(&Value::Null));
        assert_eq!(
            model::string(&completed, "note").and_then(|note| note.to_utf8().ok()),
            Some("Приспешник выдвигал сегодня: да.".to_string())
        );
        let given = model::get(&completed, "given").expect("the answer is recorded");
        assert_eq!(model::boolean(given, "value"), Some(true));
    }

    #[test]
    fn an_aggregate_ledger_is_a_manual_answer() {
        let mut state = night_state(2, Value::Array(vec![nomination("2", None)]));
        model::with_state_object(&mut state, |root| {
            if let Some(day) = model::field_mut(root, "lastDay") {
                set(day, "voteCounts", Value::Object(Vec::new()));
            }
        });
        assert_eq!(nominations_on(&state, 1), None);
    }
}
