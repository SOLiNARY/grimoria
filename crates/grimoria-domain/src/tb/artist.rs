//! The Artist (`r3156`): once per game, during the day, privately ask the
//! Storyteller any yes/no question. The Storyteller answers "yes", "no" or
//! "I don't know".
//!
//! Pinned source: `docs/official/wiki/Artist.r3156.wikitext`.
//! TypeScript reference: `src/core/engine/day.ts` (`artistQuestion`).
//!
//! The engine records the free-form question and the Storyteller's answer; it
//! never interprets the question or computes an answer. A drunk or poisoned
//! Artist still spends the ability, and the recorded answer is the one the
//! Storyteller gave, which need not be truthful.

use grimoria_wire::{Value, Wtf16};

use crate::kernel::ExecutionContext;
use crate::state::State;

use super::model::{self, object, set, text_value};

/// Why an Artist question is illegal.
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

/// Whether `player` holds the Artist ability: their effective character, or
/// the ability borrowed from the Philosopher.
fn holds_artist(player: &Value) -> bool {
    model::effective_role(player).as_deref() == Some("artist")
        || model::get(player, "used")
            .is_some_and(|used| model::string_eq(used, "philosopherAbility", "artist"))
}

/// The living Artist, or `None` when there is no living holder.
pub fn living_holder(state: &State) -> Option<Wtf16> {
    model::ordered(state)
        .into_iter()
        .find(|(_, player)| {
            model::boolean(player, "alive").unwrap_or(false) && holds_artist(player)
        })
        .map(|(id, _)| id)
}

/// Records one private Artist question and the Storyteller's answer. The
/// ability is spent even when the Artist is impaired.
pub fn day_answer_for(
    state: &mut State,
    context: &mut ExecutionContext,
    player: &Wtf16,
    question: &str,
    answer: &str,
) -> Result<Value, Problem> {
    if living_holder(state).as_ref() != Some(player) {
        return Err(Problem::new(
            "error.29",
            "Художник должен быть живым и действующим.",
        ));
    }
    day_answer(state, context, question, answer)
}

pub fn day_answer(
    state: &mut State,
    context: &mut ExecutionContext,
    question: &str,
    answer: &str,
) -> Result<Value, Problem> {
    if model::phase(state) != "day" {
        return Err(Problem::new("error.7", "Сейчас не день."));
    }
    if model::get(state.value(), "day")
        .is_some_and(|day| model::boolean(day, "ended").unwrap_or(false))
    {
        return Err(Problem::new("error.8", "День уже завершён."));
    }
    let Some(artist) = living_holder(state) else {
        return Err(Problem::new("error.29", "Этого персонажа нет среди живых."));
    };
    if model::used_flag(state, &artist, "artist") {
        return Err(Problem::new("error.60", "Художник уже задал свой вопрос."));
    }
    let text = question.trim();
    if text.is_empty() {
        return Err(Problem::new("error.61", "Запишите вопрос Художника."));
    }
    if !matches!(answer, "yes" | "no" | "unknown") {
        return Err(Problem::new(
            "error.61",
            "Ответ ведущего: «да», «нет» или «не знаю».",
        ));
    }

    let record = object(vec![
        ("day", Value::Number(f64::from(model::day_number(state)))),
        ("playerId", Value::String(artist.clone())),
        ("question", text_value(text)),
        ("answer", text_value(answer)),
    ]);
    model::mark_used(state, &artist, "artist");
    model::with_state_object(state, |root| set(root, "artist", record.clone()));

    let log = object(vec![
        (
            "id",
            text_value(&format!(
                "log-{}-{}",
                model::log_count(state) + 1,
                context.next_id_suffix(5)
            )),
        ),
        ("at", Value::String(context.at.clone())),
        (
            "phase",
            text_value(&format!("День {}", model::day_number(state).max(1))),
        ),
        ("kind", text_value("ability")),
        ("title", text_value("Художник задаёт вопрос")),
        (
            "detail",
            text_value(&format!("Вопрос: {text} Ответ: {answer}.")),
        ),
        ("playerId", Value::String(artist)),
        ("secret", Value::Bool(true)),
    ]);
    model::add_log(state, log);

    Ok(object(vec![("ok", Value::Bool(true)), ("artist", record)]))
}

#[cfg(test)]
mod tests {
    use crate::effects::{self, AtPhase, DeadAt};
    use crate::kernel::ExecutionContext;
    use crate::state::State;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::setup::tests_support::game;
    use grimoria_wire::{Value, Wtf16};

    const ROLES: [&str; 5] = ["artist", "clockmaker", "dreamer", "oracle", "fanggu"];

    fn w(text: &str) -> Wtf16 {
        Wtf16::from_utf8(text)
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

    fn day_state() -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        let assign = |state: &mut State, id: &str, role: &str, team: &str| {
            model::with_player(state, &Wtf16::from_utf8(id), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "artist", "good");
        assign(&mut state, "2", "clockmaker", "good");
        assign(&mut state, "3", "dreamer", "good");
        assign(&mut state, "4", "oracle", "good");
        assign(&mut state, "5", "fanggu", "evil");
        model::with_state_object(&mut state, |root| {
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
                    ("open", Value::Bool(true)),
                ]),
            );
            set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "day");
        let context = context(&state);
        (state, context)
    }

    fn artist_record(state: &State) -> Option<Value> {
        model::get(state.value(), "artist").cloned()
    }

    fn add_drunk(state: &mut State, target: &str) {
        let effect = Value::parse(&format!(
            r#"{{"id":"drunk","kind":"drunk","sourceId":"3","targetId":"{target}","start":{{"phase":"night","number":1}},"expires":{{"phase":"night","number":2}},"active":true}}"#
        ))
        .unwrap();
        model::with_state_object(state, |root| model::push(root, "effects", effect));
    }

    #[test]
    fn a_living_artist_asks_one_question() {
        let (mut state, mut context) = day_state();

        let result =
            super::day_answer(&mut state, &mut context, "  Is the Demon here?  ", "yes").unwrap();

        assert_eq!(
            result,
            object(vec![
                ("ok", Value::Bool(true)),
                ("artist", artist_record(&state).unwrap()),
            ])
        );
        let record = artist_record(&state).expect("the question is stored");
        assert_eq!(model::integer(&record, "day"), Some(1));
        assert_eq!(model::string(&record, "playerId"), Some(w("1")));
        assert_eq!(
            model::string(&record, "question"),
            Some(w("Is the Demon here?"))
        );
        assert_eq!(model::string(&record, "answer"), Some(w("yes")));
        assert!(model::used_flag(&state, &w("1"), "artist"));
    }

    #[test]
    fn a_second_question_is_rejected() {
        let (mut state, mut context) = day_state();
        super::day_answer(&mut state, &mut context, "First?", "no").unwrap();

        let error = super::day_answer(&mut state, &mut context, "Second?", "yes").unwrap_err();

        assert_eq!(error.error_code, "error.60");
        let record = artist_record(&state).expect("the first question stays");
        assert_eq!(model::string(&record, "question"), Some(w("First?")));
    }

    #[test]
    fn the_answer_is_recorded_in_a_secret_log() {
        let (mut state, mut context) = day_state();
        super::day_answer(&mut state, &mut context, "Is David the Evil Twin?", "yes").unwrap();

        let log = model::array(state.value(), "log");
        assert_eq!(log.len(), 1);
        let entry = &log[0];
        assert!(model::boolean(entry, "secret").unwrap_or(false));
        assert_eq!(model::string(entry, "kind"), Some(w("ability")));
        assert_eq!(model::string(entry, "playerId"), Some(w("1")));
        let detail = model::string(entry, "detail")
            .and_then(|detail| detail.to_utf8().ok())
            .unwrap();
        assert!(detail.contains("Is David the Evil Twin?"));
        assert!(detail.contains("Ответ: yes"));
    }

    #[test]
    fn an_absent_or_dead_artist_is_rejected() {
        let (mut state, mut context) = day_state();
        model::with_player(&mut state, &w("1"), |player| {
            set(player, "alive", Value::Bool(false));
        });
        let error = super::day_answer(&mut state, &mut context, "Anyone?", "yes").unwrap_err();
        assert_eq!(error.error_code, "error.29");
        assert!(artist_record(&state).is_none());
        assert!(!model::used_flag(&state, &w("1"), "artist"));

        let (mut state, mut context) = day_state();
        model::with_player(&mut state, &w("1"), |player| {
            set(player, "roleId", text_value("clockmaker"));
        });
        let error = super::day_answer(&mut state, &mut context, "Anyone?", "yes").unwrap_err();
        assert_eq!(error.error_code, "error.29");
        assert!(artist_record(&state).is_none());
    }

    #[test]
    fn an_impaired_artist_spends_without_a_truthful_answer() {
        let (mut state, mut context) = day_state();
        add_drunk(&mut state, "1");
        assert!(effects::is_impaired(
            &state,
            &w("1"),
            DeadAt {
                phase: AtPhase::Day,
                number: 1,
            }
        ));

        let record = super::day_answer(&mut state, &mut context, "Does 2 + 2 = 4?", "no").unwrap();

        // The ability is spent, but the engine records the Storyteller's
        // answer as given; it does not compute or enforce truth.
        assert!(model::used_flag(&state, &w("1"), "artist"));
        assert_eq!(
            model::get(&record, "artist").and_then(|artist| model::string(artist, "answer")),
            Some(w("no"))
        );
        assert_eq!(
            model::string(&artist_record(&state).unwrap(), "answer"),
            Some(w("no"))
        );
    }

    #[test]
    fn a_blank_question_or_invalid_answer_is_rejected_without_spending() {
        let (mut state, mut context) = day_state();
        let blank = super::day_answer(&mut state, &mut context, "   ", "yes").unwrap_err();
        assert_eq!(blank.error_code, "error.61");
        let invalid = super::day_answer(&mut state, &mut context, "Is it?", "maybe").unwrap_err();
        assert_eq!(invalid.error_code, "error.61");
        assert!(artist_record(&state).is_none());
        assert!(!model::used_flag(&state, &w("1"), "artist"));
    }
}
