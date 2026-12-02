//! The Mastermind (`r2993`): if the Demon dies by execution, play one more
//! day; if a player is executed on that extra day, their team loses.
//!
//! Pinned source: `docs/official/wiki/Mastermind.r2993.wikitext`.
//! TypeScript reference: `src/core/roles/mastermind/role.ts`.
//!
//! The root `mastermind` record carries the living Minion, the day the Demon
//! was executed, and whether the extra day has begun. The extra day starts
//! only at the dawn after the intervening night, so the other characters still
//! get their normal night. A night Demon death never triggers the ability.

use grimoria_wire::{Value, Wtf16};

use crate::kernel::ExecutionContext;
use crate::state::State;

use super::death;
use super::model::{self, object};
use super::roles::Team;

fn record(state: &State) -> Option<&Value> {
    model::get(state.value(), "mastermind")
}

pub fn active(state: &State) -> bool {
    record(state).is_some_and(|record| model::boolean(record, "active").unwrap_or(false))
}

pub fn extra_day(state: &State) -> bool {
    record(state).is_some_and(|record| {
        model::boolean(record, "active").unwrap_or(false)
            && model::boolean(record, "extraDay").unwrap_or(false)
    })
}

/// Arms the extra day when the recorded execution death is a real Demon death
/// and a living, unimpaired Mastermind can use the ability. Called from
/// `check_win` after the death has been recorded.
pub fn arm(state: &mut State, context: &mut ExecutionContext) -> bool {
    if active(state) {
        return false;
    }
    let Some(death_id) = model::get(state.value(), "day")
        .and_then(|day| model::get(day, "execution"))
        .and_then(|execution| model::string(execution, "deathId"))
    else {
        return false;
    };
    let Some(death) = model::array(state.value(), "deaths")
        .iter()
        .find(|death| model::string(death, "id").as_ref() == Some(&death_id))
    else {
        return false;
    };
    if death::is_registered_death(death) {
        return false;
    }
    if model::string(death, "roleId")
        .and_then(|value| value.to_utf8().ok())
        .as_deref()
        .and_then(crate::registry::team_of)
        != Some(Team::Demon)
    {
        return false;
    }
    let Some((player_id, _)) = model::ordered(state).into_iter().find(|(id, player)| {
        model::role_of(player).as_deref() == Some("mastermind")
            && model::boolean(player, "alive").unwrap_or(false)
            && !crate::effects::is_impaired(state, id, crate::effects::state_at(state))
    }) else {
        return false;
    };
    let trigger_day = model::day_number(state);
    state.set(
        "mastermind",
        object(vec![
            ("active", Value::Bool(true)),
            ("extraDay", Value::Bool(false)),
            ("triggerDay", Value::Number(f64::from(trigger_day))),
            ("playerId", Value::String(player_id.clone())),
        ]),
    );
    super::setup::add_setup_log(
        state,
        context,
        "phase",
        "Кукловод продлевает игру",
        "Демон казнён, но игра продолжается ещё один день.",
        Some(&player_id),
        true,
    );
    true
}

/// The extra day begins at the dawn after the intervening night.
pub fn activate_extra_day(state: &mut State, night: u32) {
    let Some(record) = record(state) else {
        return;
    };
    if !model::boolean(record, "active").unwrap_or(false)
        || model::boolean(record, "extraDay").unwrap_or(false)
        || night <= model::integer(record, "triggerDay").unwrap_or(0)
    {
        return;
    }
    model::with_state_object(state, |root| {
        if let Some(record) = model::field_mut(root, "mastermind") {
            model::set(record, "extraDay", Value::Bool(true));
        }
    });
}

/// Resolves the extra day after an execution. The executed player's team
/// loses whether or not they actually died.
pub fn resolve_after_execution(
    state: &mut State,
    executed: &Wtf16,
    context: &mut ExecutionContext,
) -> bool {
    if !extra_day(state) {
        return false;
    }
    let good = model::alignment_of_player(state, executed) != Some("evil");
    death::set_winner(
        state,
        if good { "evil" } else { "good" },
        "mastermind",
        context,
    );
    true
}

/// No execution on the extra day: good wins.
pub fn resolve_without_execution(state: &mut State, context: &mut ExecutionContext) -> bool {
    if !extra_day(state) {
        return false;
    }
    death::set_winner(state, "good", "mastermind-no-execution", context);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tb::day::{end_day, execute_by_decision};
    use crate::tb::model::{set, text_value};
    use crate::tb::night::end_night;
    use crate::tb::setup::tests_support::{finish_night_queue, game};

    fn context(state: &State) -> ExecutionContext {
        ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            state,
        )
    }

    fn assign(state: &mut State, id: &str, role: &str, team: &str) {
        model::with_player(state, &Wtf16::from_utf8(id), |player| {
            set(player, "roleId", text_value(role));
            set(player, "team", text_value(team));
            set(player, "alive", Value::Bool(true));
        });
    }

    /// A five-seat day-one game, dealt by hand so the bag may carry BMR roles.
    fn prepared(mastermind: bool) -> (State, ExecutionContext) {
        let mut state = game(5, &["sailor", "gossip", "exorcist", "poisoner", "po"]);
        assign(&mut state, "1", "sailor", "good");
        assign(&mut state, "2", "gossip", "good");
        assign(&mut state, "3", "exorcist", "good");
        assign(
            &mut state,
            "4",
            if mastermind { "mastermind" } else { "poisoner" },
            "evil",
        );
        assign(&mut state, "5", "po", "evil");
        model::set_text(&mut state, "phase", "day");
        model::with_state_object(&mut state, |root| {
            for (name, value) in [
                ("mastermind", Value::Null),
                ("winner", Value::Null),
                ("lastDay", Value::Null),
                ("deaths", Value::Array(Vec::new())),
                ("executions", Value::Array(Vec::new())),
                ("effects", Value::Array(Vec::new())),
            ] {
                set(root, name, value);
            }
            set(
                root,
                "night",
                object(vec![
                    ("number", Value::Number(1.0)),
                    ("queue", Value::Array(Vec::new())),
                    ("currentIndex", Value::Number(0.0)),
                    ("demonChanged", Value::Bool(false)),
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
        });
        let context = context(&state);
        (state, context)
    }

    fn execute_demon(state: &mut State, context: &mut ExecutionContext) {
        let demon = model::actors(state, "po").first().cloned().unwrap();
        execute_by_decision(state, context, &demon, false).unwrap();
    }

    fn reach_extra_day() -> (State, ExecutionContext) {
        let (mut state, mut context) = prepared(true);
        execute_demon(&mut state, &mut context);
        end_day(&mut state, &mut context).unwrap();
        finish_night_queue(&mut state);
        end_night(&mut state, &mut context).unwrap();
        assert!(
            extra_day(&state),
            "the dawn after the night opens the extra day"
        );
        (state, context)
    }

    fn winner(state: &State) -> (Option<String>, Option<String>) {
        let winner = model::get(state.value(), "winner").cloned();
        (
            winner
                .as_ref()
                .and_then(|winner| model::string(winner, "team"))
                .and_then(|value| value.to_utf8().ok()),
            winner
                .as_ref()
                .and_then(|winner| model::string(winner, "reason"))
                .and_then(|value| value.to_utf8().ok()),
        )
    }

    #[test]
    fn a_demon_execution_is_suspended_while_the_mastermind_lives() {
        let (mut state, mut context) = prepared(true);
        execute_demon(&mut state, &mut context);
        assert_eq!(
            winner(&state),
            (None, None),
            "the Demon execution does not end the game"
        );
        let record = model::get(state.value(), "mastermind").expect("the Mastermind armed");
        assert_eq!(model::boolean(record, "active"), Some(true));
        assert_eq!(model::boolean(record, "extraDay"), Some(false));
        assert_eq!(model::integer(record, "triggerDay"), Some(1));
    }

    #[test]
    fn the_extra_day_gives_evil_the_win_after_a_good_execution() {
        let (mut state, mut context) = reach_extra_day();
        let good = model::actors(&state, "gossip").first().cloned().unwrap();
        execute_by_decision(&mut state, &mut context, &good, false).unwrap();
        assert_eq!(
            winner(&state),
            (Some("evil".to_string()), Some("mastermind".to_string()))
        );
    }

    #[test]
    fn the_extra_day_gives_good_the_win_after_an_evil_execution() {
        let (mut state, mut context) = reach_extra_day();
        let evil = model::actors(&state, "mastermind")
            .first()
            .cloned()
            .unwrap();
        execute_by_decision(&mut state, &mut context, &evil, false).unwrap();
        assert_eq!(
            winner(&state),
            (Some("good".to_string()), Some("mastermind".to_string()))
        );
    }

    #[test]
    fn the_extra_day_without_an_execution_gives_good_the_win() {
        let (mut state, mut context) = reach_extra_day();
        end_day(&mut state, &mut context).unwrap();
        assert_eq!(
            winner(&state),
            (
                Some("good".to_string()),
                Some("mastermind-no-execution".to_string())
            )
        );
    }

    #[test]
    fn without_a_mastermind_the_demon_execution_ends_the_game() {
        let (mut state, mut context) = prepared(false);
        execute_demon(&mut state, &mut context);
        assert_eq!(
            winner(&state),
            (Some("good".to_string()), Some("demon-dead".to_string()))
        );
    }

    #[test]
    fn a_night_demon_death_does_not_arm_the_mastermind() {
        let (mut state, mut context) = prepared(true);
        let demon = model::actors(&state, "po").first().cloned().unwrap();
        let _ = death::kill(&mut state, &mut context, &demon, "demon", "night", 1);
        death::check_win(&mut state, false, &mut context);
        assert_eq!(
            winner(&state),
            (Some("good".to_string()), Some("demon-dead".to_string()))
        );
        assert!(!active(&state));
    }
}
