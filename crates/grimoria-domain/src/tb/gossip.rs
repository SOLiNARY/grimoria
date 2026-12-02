//! The Gossip (`r1773`): each day she may make a public statement; that night,
//! if the statement was true, the Storyteller kills a chosen player.
//!
//! The truth is judged when the statement is made, so the day command stores
//! it. Sobriety is judged when the ability resolves that night, so a Gossip
//! who was drunk during the day still kills if she is sober at night.

use grimoria_wire::Wtf16;

use crate::kernel::ExecutionContext;
use crate::state::State;

use super::model;

/// The day of the stored statement, if any.
pub fn statement_day(state: &State) -> Option<u32> {
    model::get(state.value(), "gossip").and_then(|gossip| model::integer(gossip, "day"))
}

/// Whether the statement stored for `day` was recorded as true.
pub fn statement_was_true(state: &State, day: u32) -> bool {
    model::get(state.value(), "gossip").is_some_and(|gossip| {
        model::integer(gossip, "day") == Some(day)
            && model::boolean(gossip, "truth").unwrap_or(false)
    })
}

/// The seat holding the Gossip's printed character, alive or dead.
pub fn holder(state: &State) -> Option<Wtf16> {
    model::ordered(state)
        .into_iter()
        .find(|(_, player)| model::role_of(player).as_deref() == Some("gossip"))
        .map(|(id, _)| id)
}

/// The living Gossip, or `None` when there is no Gossip in play.
pub fn living_holder(state: &State) -> Option<Wtf16> {
    holder(state).filter(|id| model::is_alive(state, id))
}

/// Whether the Gossip wakes on `night`: a true statement was recorded for the
/// day before and the Gossip is alive.
pub fn wakes(state: &State, night: u32) -> bool {
    night
        .checked_sub(1)
        .is_some_and(|day| statement_was_true(state, day))
        && living_holder(state).is_some()
}

/// Resolves the completed night choice. An impaired Gossip kills nobody; an
/// unimpaired one kills exactly the chosen player.
pub fn resolve(
    state: &mut State,
    context: &mut ExecutionContext,
    actor: &Wtf16,
    target: &Wtf16,
) -> bool {
    if crate::effects::is_impaired(state, actor, crate::effects::state_at(state)) {
        return false;
    }
    let night = model::night_number(state).max(1);
    super::death::kill(state, context, target, "gossip", "night", night).is_some()
}

#[cfg(test)]
mod tests {
    use crate::effects::{self, AtPhase, DeadAt};
    use crate::kernel::ExecutionContext;
    use crate::state::State;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{StepProblem, complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;
    use grimoria_wire::{Value, Wtf16};

    const ROLES: [&str; 5] = ["gossip", "chambermaid", "fool", "sailor", "po"];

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

    fn gossip_state(day: u32) -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        let assign = |state: &mut State, id: &str, role: &str, team: &str| {
            model::with_player(state, &Wtf16::from_utf8(id), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "gossip", "good");
        assign(&mut state, "2", "chambermaid", "good");
        assign(&mut state, "3", "fool", "good");
        assign(&mut state, "4", "sailor", "good");
        assign(&mut state, "5", "po", "evil");
        model::with_state_object(&mut state, |root| {
            set(
                root,
                "script",
                object(vec![
                    ("id", text_value("bmr")),
                    ("name", text_value("Bad Moon Rising")),
                    ("edition", text_value("bmr")),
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
                    ("number", Value::Number(f64::from(day + 1))),
                    ("queue", Value::Array(Vec::new())),
                    ("blocked", Value::Array(Vec::new())),
                    ("woke", Value::Array(Vec::new())),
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

    fn enter_night(state: &mut State, context: &mut ExecutionContext) {
        model::set_text(state, "phase", "night");
        start_night(state, context).unwrap();
    }

    fn gossip_step(state: &State) -> Option<Value> {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "gossip"))
    }

    fn step_key(step: &Value) -> String {
        model::string(step, "key")
            .and_then(|key| key.to_utf8().ok())
            .unwrap()
    }

    fn add_effect(state: &mut State, effect: &str) {
        let effect = Value::parse(effect).unwrap();
        model::with_state_object(state, |root| model::push(root, "effects", effect));
    }

    fn complete_kill(state: &mut State, context: &mut ExecutionContext, target: &str) {
        let step = gossip_step(state).expect("the Gossip wakes");
        complete_step(
            state,
            context,
            &step_key(&step),
            &object(vec![("targetIds", Value::Array(vec![text_value(target)]))]),
        )
        .unwrap();
    }

    #[test]
    fn a_true_statement_wakes_the_gossip_and_kills_one_player() {
        let (mut state, mut context) = gossip_state(1);
        crate::tb::day::gossip_statement(&mut state, &mut context, true).unwrap();
        assert!(super::statement_was_true(&state, 1));

        enter_night(&mut state, &mut context);
        assert!(gossip_step(&state).is_some());
        complete_kill(&mut state, &mut context, "2");

        assert!(!model::is_alive(&state, &w("2")));
        assert!(model::is_alive(&state, &w("3")));
        let deaths = model::array(state.value(), "deaths");
        assert_eq!(deaths.len(), 1);
        assert_eq!(
            model::string(&deaths[0], "cause").and_then(|cause| cause.to_utf8().ok()),
            Some("gossip".to_string())
        );
    }

    #[test]
    fn a_false_statement_never_wakes() {
        let (mut state, mut context) = gossip_state(1);
        crate::tb::day::gossip_statement(&mut state, &mut context, false).unwrap();

        enter_night(&mut state, &mut context);
        assert!(gossip_step(&state).is_none());
    }

    #[test]
    fn no_statement_never_wakes() {
        let (mut state, mut context) = gossip_state(1);

        enter_night(&mut state, &mut context);
        assert!(gossip_step(&state).is_none());
    }

    #[test]
    fn sobriety_is_judged_at_night() {
        let (mut state, mut context) = gossip_state(1);
        add_effect(
            &mut state,
            r#"{"id":"drunk","kind":"drunk","sourceId":"3","targetId":"1","start":{"phase":"night","number":1},"expires":{"phase":"night","number":2},"active":true}"#,
        );
        assert!(effects::is_impaired(
            &state,
            &w("1"),
            DeadAt {
                phase: AtPhase::Day,
                number: 1
            }
        ));

        crate::tb::day::gossip_statement(&mut state, &mut context, true).unwrap();
        enter_night(&mut state, &mut context);
        assert!(!effects::is_impaired(
            &state,
            &w("1"),
            DeadAt {
                phase: AtPhase::Night,
                number: 2
            }
        ));
        complete_kill(&mut state, &mut context, "2");

        assert!(!model::is_alive(&state, &w("2")));
    }

    #[test]
    fn an_impaired_gossip_kills_nobody_at_night() {
        let (mut state, mut context) = gossip_state(1);
        add_effect(
            &mut state,
            r#"{"id":"poison","kind":"poison","sourceId":"5","targetId":"1","start":{"phase":"night","number":2},"expires":{"phase":"night","number":3},"active":true}"#,
        );

        crate::tb::day::gossip_statement(&mut state, &mut context, true).unwrap();
        enter_night(&mut state, &mut context);
        complete_kill(&mut state, &mut context, "2");

        assert!(model::is_alive(&state, &w("2")));
        assert!(model::array(state.value(), "deaths").is_empty());
    }

    #[test]
    fn a_safe_victim_does_not_die() {
        let (mut state, mut context) = gossip_state(1);
        add_effect(
            &mut state,
            r#"{"id":"safe","kind":"safe","sourceId":"4","targetId":"2","start":{"phase":"night","number":2},"expires":{"phase":"night","number":3},"active":true}"#,
        );

        crate::tb::day::gossip_statement(&mut state, &mut context, true).unwrap();
        enter_night(&mut state, &mut context);
        complete_kill(&mut state, &mut context, "2");

        assert!(model::is_alive(&state, &w("2")));
        assert!(model::array(state.value(), "deaths").is_empty());
    }

    #[test]
    fn a_fool_survives_the_first_gossip_death_and_dies_to_the_next() {
        let (mut state, mut context) = gossip_state(1);
        crate::tb::day::gossip_statement(&mut state, &mut context, true).unwrap();
        enter_night(&mut state, &mut context);
        complete_kill(&mut state, &mut context, "3");

        assert!(model::is_alive(&state, &w("3")));
        assert!(model::used_flag(&state, &w("3"), "fool"));
        assert!(model::array(state.value(), "deaths").is_empty());

        // Record tomorrow's true statement and rebuild the next night.
        model::with_state_object(&mut state, |root| {
            if let Some(day) = model::field_mut(root, "day") {
                set(day, "number", Value::Number(2.0));
                set(day, "ended", Value::Bool(false));
            }
            if let Some(night) = model::field_mut(root, "night") {
                set(night, "number", Value::Number(3.0));
                set(night, "queue", Value::Array(Vec::new()));
            }
        });
        model::set_text(&mut state, "phase", "day");
        crate::tb::day::gossip_statement(&mut state, &mut context, true).unwrap();
        model::set_text(&mut state, "phase", "night");
        start_night(&mut state, &mut context).unwrap();
        complete_kill(&mut state, &mut context, "3");

        assert!(!model::is_alive(&state, &w("3")));
        assert_eq!(model::array(state.value(), "deaths").len(), 1);
    }

    #[test]
    fn only_one_player_dies() {
        let (mut state, mut context) = gossip_state(1);
        crate::tb::day::gossip_statement(&mut state, &mut context, true).unwrap();
        enter_night(&mut state, &mut context);
        let step = gossip_step(&state).unwrap();

        let two = object(vec![(
            "targetIds",
            Value::Array(vec![text_value("2"), text_value("3")]),
        )]);
        match complete_step(&mut state, &mut context, &step_key(&step), &two) {
            Err(StepProblem::Rejected { error_code, .. }) => assert_eq!(error_code, "error.39"),
            other => panic!("unexpected {other:?}"),
        }
        assert!(model::array(state.value(), "deaths").is_empty());

        complete_kill(&mut state, &mut context, "2");
        assert_eq!(model::array(state.value(), "deaths").len(), 1);
        assert!(model::is_alive(&state, &w("3")));
    }
}
