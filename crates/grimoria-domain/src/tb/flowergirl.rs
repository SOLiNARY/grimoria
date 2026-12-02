//! The Flowergirl (`r2907`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Flowergirl.r2907.wikitext`.
//! TypeScript reference: `src/core/roles/flowergirl/role.ts` and
//! `src/core/engine/sv.ts` (`svInfoForStep`).
//!
//! "Each night*, you learn if a Demon voted today." The answer reads the day
//! that just ended, which is `lastDay`: `night - 1`. A vote-time
//! `demonVoters` snapshot wins over the fallback scan of current roles, so a
//! Demon whose character changed later is still the one who voted. A Minion
//! vote is never a Demon vote. A living, unimpaired Vortox
//! ([`information_must_be_false`]) forces the false answer; a drunk or
//! poisoned holder leaves the answer to the Storyteller.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{information_must_be_false, is_impaired, state_at};
use crate::state::State;

use super::information::Info;
use super::model;
use super::roles::{self, Team};

/// The step's note keys, shared with the pinned text.
pub const YES_KEY: &str = "note.sv.flowergirlYes";
pub const NO_KEY: &str = "note.sv.flowergirlNo";
pub const NO_DAY_KEY: &str = "note.sv.noDay";

/// The only fact the Flowergirl reads: whether a Demon voted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Votes {
    pub demon_voted: bool,
}

fn nomination_demon_voted(state: &State, nomination: &Value) -> bool {
    // The snapshot records the team at vote time (Flowergirl r2907: a later
    // character change neither hides the original Demon nor adds a new one).
    if let Some(Value::Array(snapshot)) = model::get(nomination, "demonVoters") {
        return !snapshot.is_empty();
    }
    model::array(nomination, "votes").iter().any(|voter| {
        let Value::String(id) = voter else {
            return false;
        };
        model::player_role(state, id)
            .as_deref()
            .and_then(roles::team_of)
            == Some(Team::Demon)
    })
}

/// The ended day's vote ledger, or `None` when `lastDay` is missing or is not
/// the day before the current night.
pub fn votes_on(state: &State, day_number: u32) -> Option<Votes> {
    let day = model::get(state.value(), "lastDay")?;
    if model::integer(day, "number") != Some(day_number) {
        return None;
    }
    if !matches!(model::get(day, "nominations"), Some(Value::Array(_))) {
        return None;
    }
    // An aggregate ledger keeps totals without voter identities, so its
    // presence never answers from a partial record.
    if model::get(day, "voteCounts").is_some() {
        return None;
    }
    let nominations = model::array(day, "nominations");
    Some(Votes {
        demon_voted: nominations
            .iter()
            .any(|nomination| nomination_demon_voted(state, nomination)),
    })
}

/// The yes-or-no answer for the current night. A missing day and impairment
/// leave the answer to the Storyteller, as does a Vortox: its information must
/// be false, but the reference keeps the truthful value and asks the host.
pub fn info(state: &State, actor: Option<&Wtf16>) -> Info {
    let night = model::night_number(state).max(1);
    let impaired = actor.is_some_and(|id| is_impaired(state, id, state_at(state)));
    let Some(votes) = votes_on(state, night.saturating_sub(1)) else {
        return Info::YesNo {
            value: false,
            impaired: true,
        };
    };
    Info::YesNo {
        value: votes.demon_voted,
        impaired: impaired || information_must_be_false(state),
    }
}

/// The completed step's note: the yes or no the Flowergirl learned, or the
/// manual-answer prompt when the ended day has no usable ledger.
pub fn note(state: &State, impaired: bool) -> (Option<&'static str>, String, Value) {
    let night = model::night_number(state).max(1);
    let Some(votes) = votes_on(state, night.saturating_sub(1)) else {
        return (
            Some(NO_DAY_KEY),
            "Нет данных о прошедшем дне: ведущий отвечает вручную.".to_string(),
            Value::Null,
        );
    };
    let vortox = information_must_be_false(state);
    let value = votes.demon_voted;
    let key = if value { YES_KEY } else { NO_KEY };
    let mut text = format!(
        "Демон голосовал сегодня: {}.",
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

    const ROLES: [&str; 5] = ["flowergirl", "imp", "cerenovus", "clockmaker", "dreamer"];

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

    fn nomination(votes: &[&str], demon_voters: Option<&[&str]>) -> Value {
        let mut fields = vec![
            ("id", text_value("nom-1-1")),
            (
                "votes",
                Value::Array(votes.iter().map(|voter| text_value(voter)).collect()),
            ),
        ];
        if let Some(demons) = demon_voters {
            fields.push((
                "demonVoters",
                Value::Array(demons.iter().map(|demon| text_value(demon)).collect()),
            ));
        }
        object(fields)
    }

    fn night_state(night: u32, nominations: Value) -> State {
        let mut state = game(5, &ROLES);
        assign(&mut state, "1", "flowergirl", "good");
        assign(&mut state, "2", "clockmaker", "good");
        assign(&mut state, "3", "imp", "evil");
        assign(&mut state, "4", "cerenovus", "evil");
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

    fn flowergirl_step(state: &State) -> Option<Value> {
        build_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "flowergirl"))
    }

    #[test]
    fn a_demon_vote_answers_yes() {
        let state = night_state(2, Value::Array(vec![nomination(&["3"], None)]));

        assert_eq!(votes_on(&state, 1), Some(Votes { demon_voted: true }));
        assert_eq!(
            info(&state, Some(&w("1"))),
            Info::YesNo {
                value: true,
                impaired: false
            }
        );
    }

    #[test]
    fn a_minion_vote_is_not_a_demon_vote() {
        let state = night_state(2, Value::Array(vec![nomination(&["1", "4"], None)]));

        assert_eq!(votes_on(&state, 1), Some(Votes { demon_voted: false }));
    }

    #[test]
    fn a_vote_time_snapshot_survives_a_character_change() {
        // Seat 3 is the Demon now, but the recorded voter was not the Demon.
        let state = night_state(2, Value::Array(vec![nomination(&["3"], Some(&[]))]));

        assert_eq!(votes_on(&state, 1), Some(Votes { demon_voted: false }));
    }

    #[test]
    fn the_first_night_has_no_flowergirl_step() {
        let state = night_state(1, Value::Null);
        assert!(flowergirl_step(&state).is_none());

        let later = night_state(2, Value::Array(Vec::new()));
        assert!(flowergirl_step(&later).is_some());
    }

    #[test]
    fn a_missing_ended_day_is_a_manual_answer() {
        let mut state = night_state(2, Value::Null);
        model::with_state_object(&mut state, |root| set(root, "lastDay", Value::Null));

        assert_eq!(votes_on(&state, 1), None);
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
    fn a_vortox_keeps_the_truth_and_asks_for_false_information() {
        let mut state = night_state(2, Value::Array(vec![nomination(&["3"], None)]));
        assign(&mut state, "4", "vortox", "evil");

        assert_eq!(
            info(&state, Some(&w("1"))),
            Info::YesNo {
                value: true,
                impaired: true
            }
        );
        let (key, text, _) = note(&state, false);
        assert_eq!(key, Some(YES_KEY));
        assert!(text.contains("Демон голосовал сегодня: да."), "{text}");
        assert!(text.contains("Ведущий даёт ложную информацию"), "{text}");
    }

    #[test]
    fn the_completed_step_carries_the_yes_no_note() {
        let mut state = night_state(2, Value::Array(vec![nomination(&["3"], None)]));
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        let key = model::string(&flowergirl_step(&state).unwrap(), "key")
            .and_then(|key| key.to_utf8().ok())
            .expect("the step has a key");

        let completed = complete_step(
            &mut state,
            &mut context,
            &key,
            &object(vec![("targetIds", Value::Array(Vec::new()))]),
        )
        .expect("the healthy Flowergirl needs no host answer");

        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some(YES_KEY.to_string())
        );
        assert_eq!(model::get(&completed, "noteVars"), Some(&Value::Null));
        assert_eq!(
            model::string(&completed, "note").and_then(|note| note.to_utf8().ok()),
            Some("Демон голосовал сегодня: да.".to_string())
        );
        let given = model::get(&completed, "given").expect("the answer is recorded");
        assert_eq!(model::boolean(given, "value"), Some(true));
    }

    #[test]
    fn a_second_day_ledger_does_not_answer_tonight() {
        let state = night_state(3, Value::Array(vec![nomination(&["3"], None)]));
        assert_eq!(votes_on(&state, 1), None);
    }

    #[test]
    fn an_aggregate_ledger_is_a_manual_answer() {
        let mut state = night_state(2, Value::Array(vec![nomination(&["3"], None)]));
        model::with_state_object(&mut state, |root| {
            if let Some(day) = model::field_mut(root, "lastDay") {
                set(day, "voteCounts", Value::Object(Vec::new()));
            }
        });
        assert_eq!(votes_on(&state, 1), None);
    }
}
