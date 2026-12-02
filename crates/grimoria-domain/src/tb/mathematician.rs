//! The Mathematician (`r3153`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Mathematician.r3153.wikitext`.
//! TypeScript reference: `src/core/roles/mathematician/role.ts`,
//! `src/core/engine/information-facts.ts` (`abnormalCount`) and
//! `src/core/engine/sv.ts` (`recordAbnormal`, `svInfoForStep`).
//!
//! "Each night, you learn how many players' abilities worked abnormally
//! (since dawn) due to another character's ability."
//!
//! The Storyteller decides which abilities were abnormal and calls [`record`].
//! The engine only stores the mark and counts the distinct characters in the
//! current dawn-to-dawn window; it never infers a cause. The mark keeps its
//! `day` so a later wake can tell today's marks from yesterday's, and the
//! window resets at each dawn.
//!
//! An impaired Mathematician may be shown any number, while a living,
//! unimpaired Vortox forbids the true one (`effects::information_must_be_false`).
//! The Mathematician never detects its own failing ability.

use std::collections::HashSet;

use grimoria_wire::{Value, Wtf16};

use crate::effects::{information_must_be_false, is_impaired, state_at};
use crate::state::State;

use super::information::Info;
use super::model::{self, object, text_value};

/// The step note key shared with the pinned text (`note.sv.mathematician`).
pub const NOTE_KEY: &str = "note.sv.mathematician";

/// Why an ABNORMAL mark is refused.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem {
    pub error_code: &'static str,
    pub reason: String,
}

impl Problem {
    fn new(error_code: &'static str, reason: &str) -> Self {
        Self {
            error_code,
            reason: reason.to_string(),
        }
    }
}

/// The day whose dawn opened the current window.
///
/// Day `N` starts at the dawn that closes night `N`; night `N + 1` runs before
/// the next dawn, so its marks still belong to day `N`. This makes the window
/// "since dawn" and resets it at every dawn without touching the ledger.
fn window_day(state: &State) -> u32 {
    if model::phase(state) == "night" {
        model::night_number(state).saturating_sub(1)
    } else {
        model::day_number(state)
    }
}

/// Whether `player` holds the Mathematician ability, including the one a
/// Philosopher borrowed.
fn holds_mathematician(player: &Value) -> bool {
    model::effective_role(player).as_deref() == Some("mathematician")
        || model::get(player, "used")
            .is_some_and(|used| model::string_eq(used, "philosopherAbility", "mathematician"))
}

/// Records one ABNORMAL reminder: a character whose ability worked abnormally
/// because of another character since dawn.
///
/// The mark stores the window day, the character and the Storyteller's reason.
/// A second mark for the same character in the same window is refused ("one
/// ABNORMAL reminder per character"), as is a mark on the Mathematician's own
/// seat ("does not detect their own ability failing"). The command wiring adds
/// the secret log.
pub fn record(state: &mut State, player_id: &Wtf16, reason: &str) -> Result<Value, Problem> {
    if !matches!(model::phase(state).as_str(), "day" | "night") {
        return Err(Problem::new("error.7", "Сейчас не день и не ночь."));
    }
    let Some(player) = model::player(state, player_id) else {
        return Err(Problem::new("error.1", "Игрок не найден."));
    };
    if holds_mathematician(player) {
        return Err(Problem::new(
            "error.mathematician-self",
            "Математик не замечает собственную аномальную способность.",
        ));
    }
    let text = reason.trim();
    if text.is_empty() {
        return Err(Problem::new(
            "error.72",
            "Запишите причину аномальной работы.",
        ));
    }
    let day = window_day(state);
    let duplicate = model::array(state.value(), "abnormal").iter().any(|mark| {
        model::integer(mark, "day") == Some(day)
            && model::string(mark, "playerId").as_ref() == Some(player_id)
    });
    if duplicate {
        return Err(Problem::new(
            "error.72",
            "У этого игрока уже есть отметка с прошлого пробуждения Математика.",
        ));
    }
    let mark = object(vec![
        ("day", Value::Number(f64::from(day))),
        ("playerId", Value::String(player_id.clone())),
        ("reason", text_value(text)),
    ]);
    model::with_state_object(state, |root| model::push(root, "abnormal", mark.clone()));
    Ok(object(vec![("ok", Value::Bool(true)), ("mark", mark)]))
}

/// How many distinct characters carry a mark in the current window.
///
/// A legacy save may hold two marks for one character; the count is characters,
/// not events, so the duplicate counts once.
pub fn count(state: &State) -> u32 {
    let day = window_day(state);
    let mut seen = HashSet::new();
    for mark in model::array(state.value(), "abnormal") {
        if model::integer(mark, "day") != Some(day) {
            continue;
        }
        if let Some(player_id) = model::string(mark, "playerId") {
            seen.insert(player_id);
        }
    }
    seen.len() as u32
}

/// The number answer for the step.
///
/// A healthy Mathematician sees only the true count. An impaired one may be
/// shown any number from zero to the seat count, and a living Vortox removes
/// the true count from the choices. The Vortox gate already excludes an
/// impaired Vortox and a dead one.
pub fn info(state: &State, actor: Option<&Wtf16>) -> Info {
    let value = count(state);
    let seats = model::order(state).len() as u32;
    let possible: Vec<u32> = (0..=seats).collect();
    if information_must_be_false(state) {
        // `accept_given` admits every `possible` value, so the true count must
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
    let impaired = actor.is_some_and(|id| is_impaired(state, id, state_at(state)));
    Info::Number {
        value,
        possible,
        legal: vec![value],
        impaired,
    }
}

/// The completed step's note: the number the Mathematician learned.
///
/// The host's answer wins when one was stored, otherwise the true count is
/// reported. The note is secret; its key and `value` variable match the
/// TypeScript `note.sv.mathematician` entry.
pub fn note(
    state: &State,
    given: Option<&Value>,
    impaired: bool,
) -> (Option<&'static str>, String, Value) {
    let value = given
        .and_then(|given| model::number(given, "value"))
        .map_or_else(|| count(state), |number| number.max(0.0) as u32);
    let vortox = information_must_be_false(state);
    let mut text = format!("Способности сработали некорректно: {value}.");
    if vortox {
        text.push_str(" Ведущий даёт ложную информацию.");
    } else if impaired {
        text.push_str(
            " Способность не сработала: ведущий может дать ложную информацию или правду.",
        );
    }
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
    use crate::tb::night::{complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 8] = [
        "mathematician",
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

    /// Eight seats: the Mathematician on 1, a Minion on 6 and the Demon on 7.
    fn base() -> State {
        let mut state = game(8, &ROLES);
        assign(&mut state, "1", "mathematician", "good");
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
            set(
                root,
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
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
            set(root, "abnormal", Value::Array(Vec::new()));
        });
        state
    }

    fn day_state() -> State {
        let mut state = base();
        model::set_text(&mut state, "phase", "day");
        state
    }

    fn night_state() -> (State, ExecutionContext) {
        let mut state = base();
        model::set_text(&mut state, "phase", "night");
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn step(state: &State) -> Value {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "mathematician"))
            .expect("the Mathematician wakes")
    }

    fn complete(state: &mut State, context: &mut ExecutionContext) -> Value {
        let key = model::string(&step(state), "key")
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
    fn the_count_is_zero_or_two_and_refuses_the_mathematician() {
        let mut state = day_state();
        assert_eq!(count(&state), 0, "no ABNORMAL reminder counts zero");

        record(
            &mut state,
            &id("2"),
            "The Recluse registered as evil to the Chef.",
        )
        .unwrap();
        record(
            &mut state,
            &id("3"),
            "The poisoned Soldier died from the Imp's attack.",
        )
        .unwrap();
        assert_eq!(count(&state), 2, "two characters carry a reminder");

        assert!(
            record(&mut state, &id("1"), "own ability").is_err(),
            "the Mathematician cannot mark itself"
        );
        assert!(
            record(&mut state, &id("2"), "duplicate").is_err(),
            "one reminder per character in the window"
        );
        assert_eq!(count(&state), 2);
    }

    #[test]
    fn only_the_current_days_records_count() {
        let mut state = day_state();
        record(&mut state, &id("2"), "A day 1 working.").unwrap();

        // The next dawn opens day 2; the day 1 mark is outside the window.
        model::with_state_object(&mut state, |root| {
            let day = model::field_mut(root, "day").expect("day exists");
            set(day, "number", Value::Number(2.0));
        });
        assert_eq!(count(&state), 0, "the previous day's mark is dropped");

        record(&mut state, &id("3"), "A day 2 working.").unwrap();
        assert_eq!(count(&state), 1);

        // Night 2 runs before the next dawn, so its marks stay in day 1's window.
        model::set_text(&mut state, "phase", "night");
        model::with_state_object(&mut state, |root| {
            let night = model::field_mut(root, "night").expect("night exists");
            set(night, "number", Value::Number(2.0));
            let day = model::field_mut(root, "day").expect("day exists");
            set(day, "number", Value::Number(2.0));
        });
        model::with_state_object(&mut state, |root| {
            set(root, "abnormal", Value::Array(Vec::new()));
        });
        record(&mut state, &id("2"), "A preceding-day working.").unwrap();
        assert_eq!(count(&state), 1, "the mark from day 1 counts at night 2");
        record(&mut state, &id("3"), "A night working.").unwrap();
        assert_eq!(count(&state), 2, "the same night's mark joins the window");
    }

    #[test]
    fn the_completed_step_stores_the_count_and_the_note() {
        let (mut state, mut context) = night_state();
        record(&mut state, &id("2"), "The Chef woke twice.").unwrap();
        record(&mut state, &id("3"), "The Drunk got a false answer.").unwrap();
        assert_eq!(count(&state), 2);

        let completed = complete(&mut state, &mut context);
        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some(NOTE_KEY.to_string())
        );
        let vars = model::get(&completed, "noteVars").expect("the note carries the number");
        assert_eq!(model::number(vars, "value"), Some(2.0));
        let text = model::string(&completed, "note")
            .and_then(|value| value.to_utf8().ok())
            .unwrap();
        assert_eq!(text, "Способности сработали некорректно: 2.");
    }

    #[test]
    fn an_impaired_mathematician_may_still_answer_the_true_count() {
        let (mut state, _) = night_state();
        record(
            &mut state,
            &id("2"),
            "A poisoned Oracle gave a false answer.",
        )
        .unwrap();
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
    fn a_living_vortox_forbids_the_true_count() {
        let (mut state, _) = night_state();
        assign(&mut state, "8", "vortox", "evil");
        record(&mut state, &id("2"), "False information from the Vortox.").unwrap();

        match info(&state, Some(&id("1"))) {
            Info::Number {
                value,
                possible,
                impaired,
                ..
            } => {
                assert!(impaired, "the Vortox forces a host choice");
                assert_eq!(value, 1);
                assert!(!possible.contains(&1), "the true count is not offered");
                assert!(possible.contains(&0));
            }
            other => panic!("unexpected {other:?}"),
        }
    }
}
