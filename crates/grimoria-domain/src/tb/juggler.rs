//! The Juggler (`r2401`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Juggler.r2401.wikitext`.
//! TypeScript reference: `src/core/engine/day.ts` (`jugglerGuess`,
//! `reportJugglerGuesses`) and `src/core/roles/juggler/role.ts`.
//!
//! "On your 1st day, publicly guess up to 5 players' characters. That night,
//! you learn how many you got correct." The guesses and their CORRECT count
//! are fixed on the guessing day, so a later character change cannot move the
//! answer. The holder wakes once, on the night after the guessing day.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{is_impaired, state_at};
use crate::state::State;

use super::information::Info;
use super::model::{self, object};

/// The note key shared by every Juggler step (see the TypeScript role).
pub const NOTE_KEY: &str = "note.sv.juggler";

/// One public player/character guess. The same player may be guessed more than
/// once with different characters.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Guess {
    pub player_id: Wtf16,
    pub role_id: String,
}

/// One rejection from the day's public guesses.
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

/// The living Juggler.
pub fn holder(state: &State) -> Option<Wtf16> {
    model::first_actor(state, "juggler")
}

/// The holder's own record, preferring the per-holder ledger.
fn record_for(state: &State, actor: &Wtf16) -> Option<Value> {
    if let Some(jugglers) = model::get(state.value(), "jugglers")
        && let Some(key) = actor.to_utf8().ok()
        && let Some(record) = model::get(jugglers, &key)
        && !matches!(record, Value::Null)
    {
        return Some(record.clone());
    }
    let legacy = model::get(state.value(), "juggler")?;
    if matches!(legacy, Value::Null) {
        return None;
    }
    match model::string(legacy, "holderId") {
        Some(holder) if &holder != actor => None,
        _ => Some(legacy.clone()),
    }
}

/// The guesses stored for `actor`'s first day.
pub fn guesses(state: &State, actor: &Wtf16) -> Vec<Guess> {
    let Some(record) = record_for(state, actor) else {
        return Vec::new();
    };
    model::array(&record, "guesses")
        .iter()
        .filter_map(|guess| {
            Some(Guess {
                player_id: model::string(guess, "playerId")?,
                role_id: model::string(guess, "roleId")?.to_utf8().ok()?,
            })
        })
        .collect()
}

fn day_of(state: &State, actor: &Wtf16) -> Option<u32> {
    record_for(state, actor).and_then(|record| model::integer(&record, "day"))
}

/// The CORRECT count marked on the guessing day. A record without the stored
/// count falls back to comparing the guesses with the current characters.
pub fn correct(state: &State, actor: &Wtf16) -> u32 {
    if let Some(record) = record_for(state, actor)
        && let Some(stored) = model::integer(&record, "correct")
    {
        return stored;
    }
    guesses(state, actor)
        .iter()
        .filter(|guess| {
            model::player_role(state, &guess.player_id).as_deref() == Some(guess.role_id.as_str())
        })
        .count() as u32
}

/// Whether the Juggler answers on `night`: the night after the guessing day,
/// once per game.
pub fn wakes(state: &State, actor: &Wtf16, night: u32) -> bool {
    !model::used_flag(state, actor, "juggler")
        && night
            .checked_sub(1)
            .is_some_and(|day| day_of(state, actor) == Some(day))
}

/// The Juggler's number. The stored count is used so the answer follows the
/// guessing day rather than the character at night.
pub fn info(state: &State, actor: &Wtf16) -> Info {
    let value = correct(state, actor);
    let vortox = crate::effects::information_must_be_false(state);
    let legal = if vortox {
        (0..=5).filter(|number| *number != value).collect()
    } else {
        vec![value]
    };
    Info::Number {
        value,
        possible: (0..=5).collect(),
        legal,
        impaired: is_impaired(state, actor, state_at(state)) || vortox,
    }
}

fn is_script_role(state: &State, role_id: &str) -> bool {
    crate::registry::character(role_id).is_some()
        && model::script_roles(state)
            .iter()
            .any(|role| role.as_str() == role_id)
}

/// Records the Juggler's public guesses for their first day. Zero to five
/// pairs are legal; a sixth pair is rejected. Repeat guesses are allowed.
pub fn record(state: &mut State, guesses: &[Guess]) -> Result<Value, Problem> {
    if model::phase(state) != "day" {
        return Err(Problem::new("error.7", "Сейчас не день."));
    }
    let Some(holder) = holder(state) else {
        return Err(Problem::new("error.29", "Жонглёра нет в игре."));
    };
    if guesses.len() > 5 {
        return Err(Problem::new(
            "error.39",
            "Можно угадать не больше пяти игроков.",
        ));
    }
    let day = model::day_number(state);
    if day_of(state, &holder).is_some_and(|recorded| recorded != day) {
        return Err(Problem::new(
            "error.7",
            "Жонглёр угадывает в свой первый день.",
        ));
    }
    for guess in guesses {
        if model::player(state, &guess.player_id).is_none() {
            return Err(Problem::new("error.31", "Цель не найдена."));
        }
        if !is_script_role(state, &guess.role_id) {
            return Err(Problem::new("error.2", "Выберите роль из сценария."));
        }
    }
    let correct = guesses
        .iter()
        .filter(|guess| {
            model::player_role(state, &guess.player_id).as_deref() == Some(guess.role_id.as_str())
        })
        .count() as u32;
    let record = object(vec![
        ("day", Value::Number(f64::from(day))),
        (
            "guesses",
            Value::Array(
                guesses
                    .iter()
                    .map(|guess| {
                        object(vec![
                            ("playerId", Value::String(guess.player_id.clone())),
                            ("roleId", model::text_value(&guess.role_id)),
                        ])
                    })
                    .collect(),
            ),
        ),
        ("correct", Value::Number(f64::from(correct))),
        ("holderId", Value::String(holder.clone())),
    ]);
    store(state, &holder, &record);
    Ok(record)
}

/// A Juggler that entered play without guessing still answers on the night
/// after their first day. The day phase calls this when the day ends so the
/// zero-guess record exists before the next queue is built.
pub fn remember_day(state: &mut State) {
    let Some(holder) = holder(state) else {
        return;
    };
    if record_for(state, &holder).is_some() {
        return;
    }
    let record = object(vec![
        ("day", Value::Number(f64::from(model::day_number(state)))),
        ("guesses", Value::Array(Vec::new())),
        ("correct", Value::Number(0.0)),
        ("holderId", Value::String(holder.clone())),
    ]);
    store(state, &holder, &record);
}

fn store(state: &mut State, holder: &Wtf16, record: &Value) {
    let key = holder.to_utf8().unwrap_or_default();
    model::with_state_object(state, |root| {
        model::set(root, "juggler", record.clone());
        let mut ledgers = model::get(root, "jugglers")
            .cloned()
            .unwrap_or(Value::Object(Vec::new()));
        if !matches!(ledgers, Value::Object(_)) {
            ledgers = Value::Object(Vec::new());
        }
        model::set(&mut ledgers, &key, record.clone());
        model::set(root, "jugglers", ledgers);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{build_queue, complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 5] = ["juggler", "clockmaker", "dreamer", "nodashii", "fanggu"];

    fn kill_nodashii(state: &mut State) {
        for (id, player) in model::ordered(state) {
            if model::role_of(&player).as_deref() == Some("nodashii") {
                model::with_player(state, &id, |player| {
                    set(player, "alive", Value::Bool(false));
                });
            }
        }
    }

    fn w(raw: &str) -> Wtf16 {
        Wtf16::from_utf8(raw)
    }

    fn context(state: &State) -> ExecutionContext {
        ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-12-02T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            state,
        )
    }

    fn juggler_state(day: u32, night: u32) -> (State, ExecutionContext) {
        let mut state = game(ROLES.len() as u32, &ROLES);
        let teams = ["good", "good", "good", "evil", "evil"];
        for (index, role) in ROLES.iter().enumerate() {
            model::with_player(&mut state, &w(&(index + 1).to_string()), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(teams[index]));
            });
        }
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
                "day",
                object(vec![
                    ("number", Value::Number(f64::from(day))),
                    ("morning", Value::Array(Vec::new())),
                    ("nominations", Value::Array(Vec::new())),
                    ("activeNominationId", Value::Null),
                    ("execution", Value::Null),
                    ("ended", Value::Bool(false)),
                    ("open", Value::Bool(true)),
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
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "day");
        let context = context(&state);
        (state, context)
    }

    fn guess(player: &str, role: &str) -> Guess {
        Guess {
            player_id: w(player),
            role_id: role.to_string(),
        }
    }

    fn juggler_key(state: &State) -> String {
        night_queue(state)
            .iter()
            .find(|step| model::string_eq(step, "roleId", "juggler"))
            .and_then(|step| model::string(step, "key"))
            .and_then(|value| value.to_utf8().ok())
            .expect("the Juggler's step is queued")
    }

    #[test]
    fn up_to_five_guesses_are_recorded_with_their_count() {
        let (mut state, _) = juggler_state(1, 2);
        let guesses = [
            guess("2", "clockmaker"),
            guess("3", "dreamer"),
            guess("4", "fanggu"),
            guess("5", "nodashii"),
            guess("2", "dreamer"),
        ];

        let record = record(&mut state, &guesses).unwrap();

        assert_eq!(model::integer(&record, "day"), Some(1));
        assert_eq!(model::array(&record, "guesses").len(), 5);
        assert_eq!(model::integer(&record, "correct"), Some(2));
        assert_eq!(correct(&state, &w("1")), 2);
        assert_eq!(&guesses[..], super::guesses(&state, &w("1")).as_slice());
    }

    #[test]
    fn a_sixth_guess_is_rejected_and_an_empty_list_is_legal() {
        let (mut state, _) = juggler_state(1, 2);
        let empty = record(&mut state, &[]).unwrap();
        assert_eq!(model::integer(&empty, "correct"), Some(0));

        let six = vec![guess("2", "clockmaker"); 6];
        let problem = record(&mut state, &six).unwrap_err();
        assert_eq!(problem.error_code, "error.39");
        // The rejected list does not replace the recorded one.
        assert!(super::guesses(&state, &w("1")).is_empty());
    }

    #[test]
    fn missing_players_and_off_script_roles_are_rejected() {
        let (mut state, _) = juggler_state(1, 2);

        let problem = record(&mut state, &[guess("9", "clockmaker")]).unwrap_err();
        assert_eq!(problem.error_code, "error.31");

        let problem = record(&mut state, &[guess("2", "imp")]).unwrap_err();
        assert_eq!(problem.error_code, "error.2");

        // A wrong but legal guess is recorded and simply does not count.
        let record = record(&mut state, &[guess("2", "dreamer")]).unwrap();
        assert_eq!(model::integer(&record, "correct"), Some(0));
    }

    #[test]
    fn the_count_is_fixed_on_the_guessing_day() {
        let (mut state, _) = juggler_state(1, 2);
        record(
            &mut state,
            &[guess("2", "clockmaker"), guess("3", "clockmaker")],
        )
        .unwrap();

        model::with_player(&mut state, &w("2"), |player| {
            set(player, "roleId", text_value("sailor"));
        });

        assert_eq!(correct(&state, &w("1")), 1);
    }

    #[test]
    fn the_juggler_answers_once_on_the_night_after_the_guessing_day() {
        let (mut state, mut context) = juggler_state(1, 2);
        kill_nodashii(&mut state);
        record(
            &mut state,
            &[guess("2", "clockmaker"), guess("3", "dreamer")],
        )
        .unwrap();
        model::set_text(&mut state, "phase", "night");

        start_night(&mut state, &mut context).unwrap();
        let step = night_queue(&state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "juggler"))
            .expect("the Juggler answers after the guessing day");
        assert_eq!(model::string(&step, "infoKind"), Some(w("number")));
        assert_eq!(model::string(&step, "targetMode"), Some(w("none")));

        let key = juggler_key(&state);
        let completed =
            complete_step(&mut state, &mut context, &key, &Value::Object(Vec::new())).unwrap();
        assert!(model::boolean(&completed, "done").unwrap());
        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some("note.finished".to_string())
        );
        assert!(matches!(
            model::get(&completed, "noteVars"),
            None | Some(Value::Null)
        ));
        let given = model::get(&completed, "given").expect("the answer is recorded");
        assert_eq!(model::number(given, "value"), Some(2.0));
        assert!(model::used_flag(&state, &w("1"), "juggler"));

        // Once per game: rebuilding the same night's queue omits the step.
        assert!(
            !build_queue(&state)
                .iter()
                .any(|step| model::string_eq(step, "roleId", "juggler"))
        );
    }

    #[test]
    fn no_step_before_the_guessing_day_or_before_a_record() {
        let (state, _) = juggler_state(1, 2);
        assert!(!wakes(&state, &w("1"), 2));
        assert!(
            !build_queue(&state)
                .iter()
                .any(|step| model::string_eq(step, "roleId", "juggler"))
        );

        // A record from day 1 only answers on night 2, not on a later night.
        let (mut state, _) = juggler_state(1, 3);
        record(&mut state, &[guess("2", "clockmaker")]).unwrap();
        assert!(
            !build_queue(&state)
                .iter()
                .any(|step| model::string_eq(step, "roleId", "juggler"))
        );
    }

    #[test]
    fn a_second_days_guesses_are_rejected() {
        let (mut state, _) = juggler_state(1, 2);
        record(&mut state, &[guess("2", "clockmaker")]).unwrap();
        model::with_state_object(&mut state, |root| {
            let day = model::field_mut(root, "day").unwrap();
            set(day, "number", Value::Number(2.0));
        });

        let problem = record(&mut state, &[guess("3", "dreamer")]).unwrap_err();
        assert_eq!(problem.error_code, "error.7");
    }

    #[test]
    fn zero_guesses_still_answer_zero() {
        let (mut state, mut context) = juggler_state(1, 2);
        kill_nodashii(&mut state);
        // The day's end persists a zero-guess record when none was made.
        remember_day(&mut state);
        assert_eq!(day_of(&state, &w("1")), Some(1));
        model::set_text(&mut state, "phase", "night");
        start_night(&mut state, &mut context).unwrap();
        let key = juggler_key(&state);
        let completed =
            complete_step(&mut state, &mut context, &key, &Value::Object(Vec::new())).unwrap();
        let given = model::get(&completed, "given").expect("the answer is recorded");
        assert_eq!(model::number(given, "value"), Some(0.0));
    }
}
