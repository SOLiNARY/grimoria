//! The Savant (`r2910`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Savant.r2910.wikitext`.
//! TypeScript reference: `src/core/engine/day.ts` (`savantVisit`,
//! `savantTruthChoices`).
//!
//! "Each day, you may visit the Storyteller to learn 2 things in private: 1 is
//! true & 1 is false." The Storyteller supplies both free-text statements and
//! declares which is true; the engine records the private exchange and never
//! interprets the text. A drunk or poisoned Savant may be given two true or two
//! false statements, and a living unimpaired Vortox makes both statements false.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{is_impaired, state_at};
use crate::kernel::ExecutionContext;
use crate::state::State;

use super::model::{self, object, set, text_value};

/// The Storyteller's declaration of which statements are true.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Truth {
    First,
    Second,
    Both,
    Neither,
}

impl Truth {
    fn as_str(self) -> &'static str {
        match self {
            Truth::First => "first",
            Truth::Second => "second",
            Truth::Both => "both",
            Truth::Neither => "neither",
        }
    }
}

/// One rejection from the Savant's visit.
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

const ONE_TRUE: [Truth; 2] = [Truth::First, Truth::Second];
const ANY_TRUTH: [Truth; 4] = [Truth::First, Truth::Second, Truth::Both, Truth::Neither];
const NO_TRUTH: [Truth; 1] = [Truth::Neither];

/// The truth patterns the current state permits: a living Vortox allows only
/// two false statements, an impaired Savant allows any pattern, and a healthy
/// Savant must get exactly one true statement.
pub fn truth_choices(state: &State, player_id: &Wtf16) -> &'static [Truth] {
    if vortox_falsifies(state) {
        return &NO_TRUTH;
    }
    if is_impaired(state, player_id, state_at(state)) {
        return &ANY_TRUTH;
    }
    &ONE_TRUE
}

/// Records one private visit: two statements and the Storyteller's truth
/// pattern. Each player may visit once per day; the visit is stored on the
/// state so later days can be told apart.
pub fn visit(
    state: &mut State,
    context: &mut ExecutionContext,
    player_id: &Wtf16,
    statements: [&str; 2],
    truth: Truth,
) -> Result<Value, Problem> {
    if model::phase(state) != "day" {
        return Err(Problem::new("error.7", "Сейчас не день."));
    }
    let day_ended = model::get(state.value(), "day")
        .is_some_and(|day| model::boolean(day, "ended").unwrap_or(false));
    if day_ended {
        return Err(Problem::new("error.8", "День уже завершён."));
    }
    let Some(player) = model::player(state, player_id) else {
        return Err(Problem::new("error.1", "Игрок не найден."));
    };
    if !model::boolean(player, "alive").unwrap_or(false) || !has_ability(player) {
        return Err(Problem::new("error.29", "Этого персонажа нет среди живых."));
    }

    let day = model::day_number(state);
    let already_visited = model::get(state.value(), "savant").is_some_and(|savant| {
        model::integer(savant, "day") == Some(day)
            && model::string(savant, "playerId").as_ref() == Some(player_id)
    });
    if already_visited {
        return Err(Problem::new(
            "error.69",
            "Савант уже посещал ведущего в этот день.",
        ));
    }

    let first = statements[0].trim();
    let second = statements[1].trim();
    if first.is_empty() || second.is_empty() {
        return Err(Problem::new(
            "error.70",
            "Запишите два утверждения Саванта.",
        ));
    }
    if first == second {
        return Err(Problem::new(
            "error.70",
            "Два утверждения должны различаться.",
        ));
    }
    if !truth_choices(state, player_id).contains(&truth) {
        return Err(Problem::new(
            "error.71",
            "Одно утверждение истинно, другое ложно; при отравлении ведущий может выбрать иначе, а Вортокс делает оба ложными.",
        ));
    }

    let record = object(vec![
        ("day", Value::Number(f64::from(day))),
        ("playerId", Value::String(player_id.clone())),
        (
            "statements",
            Value::Array(vec![text_value(first), text_value(second)]),
        ),
        ("truth", text_value(truth.as_str())),
    ]);
    model::with_state_object(state, |root| set(root, "savant", record.clone()));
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
        ("phase", text_value(&format!("День {}", day.max(1)))),
        ("kind", text_value("ability")),
        ("title", text_value("Савант посещает ведущего")),
        (
            "detail",
            text_value(&format!(
                "Утверждение 1: {first} Утверждение 2: {second}. Истина: {}.",
                truth.as_str()
            )),
        ),
        ("playerId", Value::String(player_id.clone())),
        ("secret", Value::Bool(true)),
    ]);
    model::add_log(state, log);
    Ok(object(vec![("ok", Value::Bool(true)), ("savant", record)]))
}

/// The effective Savant, or a good character the Philosopher borrowed.
fn has_ability(player: &Value) -> bool {
    model::effective_role(player).as_deref() == Some("savant")
        || model::get(player, "used")
            .and_then(|used| model::string(used, "philosopherAbility"))
            .and_then(|value| value.to_utf8().ok())
            .as_deref()
            == Some("savant")
}

/// A living, unimpaired Vortox makes Townsfolk information false.
fn vortox_falsifies(state: &State) -> bool {
    let at = state_at(state);
    model::ordered(state).into_iter().any(|(id, player)| {
        model::role_of(&player).as_deref() == Some("vortox")
            && model::boolean(&player, "alive").unwrap_or(false)
            && !is_impaired(state, &id, at)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::effects::{AtPhase, DeadAt, add_player_effect};
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 5] = ["savant", "artist", "oracle", "seamstress", "po"];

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

    fn savant_state(day: u32) -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        let assign = |state: &mut State, id: &str, role: &str, team: &str| {
            model::with_player(state, &w(id), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "savant", "good");
        assign(&mut state, "2", "artist", "good");
        assign(&mut state, "3", "oracle", "good");
        assign(&mut state, "4", "seamstress", "good");
        assign(&mut state, "5", "po", "evil");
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
            set(root, "effects", Value::Array(Vec::new()));
            set(root, "savant", Value::Null);
        });
        model::set_text(&mut state, "phase", "day");
        let context = context(&state);
        (state, context)
    }

    fn kill(state: &mut State, id: &Wtf16) {
        model::with_player(state, id, |player| set(player, "alive", Value::Bool(false)));
    }

    fn make_vortox(state: &mut State) {
        model::with_player(state, &w("4"), |player| {
            set(player, "roleId", text_value("vortox"));
            set(player, "team", text_value("evil"));
        });
    }

    fn impair(state: &mut State, target: &Wtf16) {
        add_player_effect(
            state,
            "poison",
            &w("5"),
            target,
            DeadAt {
                phase: AtPhase::Day,
                number: 1,
            },
            None,
        );
    }

    fn visit_ok(
        state: &mut State,
        context: &mut ExecutionContext,
        statements: [&str; 2],
        truth: Truth,
    ) -> Value {
        visit(state, context, &w("1"), statements, truth).unwrap()
    }

    #[test]
    fn the_savant_visits_once_per_day() {
        let (mut state, mut context) = savant_state(1);
        visit_ok(&mut state, &mut context, ["A", "B"], Truth::First);
        let problem =
            visit(&mut state, &mut context, &w("1"), ["C", "D"], Truth::Second).unwrap_err();
        assert_eq!(problem.error_code, "error.69");

        model::with_state_object(&mut state, |root| {
            if let Some(day) = model::field_mut(root, "day") {
                set(day, "number", Value::Number(2.0));
            }
        });
        visit_ok(&mut state, &mut context, ["C", "D"], Truth::Second);
    }

    #[test]
    fn a_healthy_savant_gets_exactly_one_true_statement() {
        for truth in [Truth::First, Truth::Second] {
            let (mut state, mut context) = savant_state(1);
            let result = visit_ok(&mut state, &mut context, ["A", "B"], truth);
            assert_eq!(
                result,
                object(vec![
                    ("ok", Value::Bool(true)),
                    (
                        "savant",
                        model::get(state.value(), "savant").unwrap().clone()
                    ),
                ])
            );
        }

        for truth in [Truth::Both, Truth::Neither] {
            let (mut state, mut context) = savant_state(1);
            let problem = visit(&mut state, &mut context, &w("1"), ["A", "B"], truth).unwrap_err();
            assert_eq!(problem.error_code, "error.71");
            assert!(matches!(
                model::get(state.value(), "savant"),
                Some(Value::Null)
            ));
        }
    }

    #[test]
    fn the_statements_are_stored_with_their_truth() {
        let (mut state, mut context) = savant_state(2);
        visit_ok(
            &mut state,
            &mut context,
            [" first ", "second "],
            Truth::Second,
        );

        let savant = model::get(state.value(), "savant").unwrap();
        assert_eq!(model::integer(savant, "day"), Some(2));
        assert_eq!(model::string(savant, "playerId"), Some(w("1")));
        assert_eq!(
            model::strings(model::array(savant, "statements").iter().cloned()),
            vec!["first", "second"]
        );
        assert_eq!(model::string(savant, "truth"), Some(w("second")));
    }

    #[test]
    fn empty_or_identical_statements_are_rejected() {
        let (mut state, mut context) = savant_state(1);
        for statements in [["", "B"], ["A", "  "], ["A", "A"]] {
            let problem =
                visit(&mut state, &mut context, &w("1"), statements, Truth::First).unwrap_err();
            assert_eq!(problem.error_code, "error.70");
        }
        assert!(matches!(
            model::get(state.value(), "savant"),
            Some(Value::Null)
        ));
    }

    #[test]
    fn an_absent_savant_is_rejected() {
        let (mut state, mut context) = savant_state(1);
        let problem =
            visit(&mut state, &mut context, &w("2"), ["A", "B"], Truth::First).unwrap_err();
        assert_eq!(problem.error_code, "error.29");
    }

    #[test]
    fn a_dead_savant_is_rejected() {
        let (mut state, mut context) = savant_state(1);
        kill(&mut state, &w("1"));
        let problem =
            visit(&mut state, &mut context, &w("1"), ["A", "B"], Truth::First).unwrap_err();
        assert_eq!(problem.error_code, "error.29");
    }

    #[test]
    fn a_drunk_or_poisoned_savant_may_get_any_pattern() {
        for truth in [Truth::First, Truth::Second, Truth::Both, Truth::Neither] {
            let (mut state, mut context) = savant_state(1);
            impair(&mut state, &w("1"));
            visit_ok(&mut state, &mut context, ["A", "B"], truth);
        }
    }

    #[test]
    fn a_living_vortox_makes_both_statements_false() {
        let (mut state, mut context) = savant_state(1);
        make_vortox(&mut state);
        let problem =
            visit(&mut state, &mut context, &w("1"), ["A", "B"], Truth::First).unwrap_err();
        assert_eq!(problem.error_code, "error.71");

        visit_ok(&mut state, &mut context, ["A", "B"], Truth::Neither);
    }

    #[test]
    fn an_impaired_vortox_does_not_falsify() {
        let (mut state, mut context) = savant_state(1);
        make_vortox(&mut state);
        impair(&mut state, &w("4"));
        assert_eq!(truth_choices(&state, &w("1")), &ONE_TRUE);

        visit_ok(&mut state, &mut context, ["A", "B"], Truth::First);
    }

    #[test]
    fn the_philosopher_can_borrow_the_savant() {
        let (mut state, mut context) = savant_state(1);
        model::with_player(&mut state, &w("2"), |player| {
            set(player, "roleId", text_value("philosopher"));
            set(
                player,
                "used",
                object(vec![("philosopherAbility", text_value("savant"))]),
            );
        });

        visit(&mut state, &mut context, &w("2"), ["A", "B"], Truth::First).unwrap();
    }
}
