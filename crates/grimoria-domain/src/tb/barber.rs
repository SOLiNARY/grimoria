//! The Barber (`r1757`, Sects & Violets).
//!
//! "If you died today or tonight, the Demon may choose 2 players (not another
//! Demon) to swap characters." The swap exchanges characters only; each seat
//! keeps the alignment it had before the swap.

use grimoria_wire::{Value, Wtf16};

use crate::state::State;

use super::model;

pub const ROLE: &str = "barber";

/// Whether this seat currently holds the Barber ability, printed or borrowed
/// from the Philosopher.
fn holds_ability(player: &Value) -> bool {
    model::role_of(player).as_deref() == Some(ROLE)
        || model::get(player, "used")
            .is_some_and(|used| model::string_eq(used, "philosopherAbility", ROLE))
}

/// The latest death of one seat, when it was a sober death of its current
/// character tonight or today.
fn died_recently_as_barber(state: &State, id: &Wtf16, night: u32) -> bool {
    let Some(role) = model::player(state, id).and_then(model::role_of) else {
        return false;
    };
    model::array(state.value(), "deaths")
        .iter()
        .rev()
        .find(|death| model::string(death, "playerId").as_ref() == Some(id))
        .is_some_and(|death| {
            model::string_eq(death, "roleId", &role)
                && !model::boolean(death, "impaired").unwrap_or(false)
                && ((model::string_eq(death, "phase", "night")
                    && model::integer(death, "number") == Some(night))
                    || (model::string_eq(death, "phase", "day")
                        && model::integer(death, "number") == Some(night.saturating_sub(1))))
        })
}

/// The dead Barber whose sober death happened this night or the preceding day.
/// A player who died before becoming the Barber has no matching death record.
pub fn died_recently(state: &State, night: u32) -> Option<Wtf16> {
    model::ordered(state).into_iter().find_map(|(id, player)| {
        (!model::boolean(&player, "alive").unwrap_or(false)
            && holds_ability(&player)
            && died_recently_as_barber(state, &id, night))
        .then_some(id)
    })
}

/// Queues the death-triggered swap after a night death. A death during the day
/// is picked up by the next night's queue.
pub fn on_death(state: &mut State, victim: &Wtf16) {
    if model::phase(state) != "night" {
        return;
    }
    let night = model::night_number(state).max(1);
    let eligible = model::player(state, victim).is_some_and(holds_ability)
        && died_recently_as_barber(state, victim, night);
    if eligible {
        super::night::insert_death_step(state, ROLE, victim);
    }
}

/// Swaps two characters while each seat keeps its own alignment.
pub fn swap(state: &mut State, first: &Wtf16, second: &Wtf16) -> bool {
    let Some(first_alignment) = model::alignment_of_player(state, first) else {
        return false;
    };
    let Some(second_alignment) = model::alignment_of_player(state, second) else {
        return false;
    };
    if !model::swap_roles(state, first, second) {
        return false;
    }
    model::set_alignment(state, first, first_alignment);
    model::set_alignment(state, second, second_alignment);
    true
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::model::{self, object};
    use crate::tb::night::{build_queue, complete_step};

    fn w(text: &str) -> Wtf16 {
        Wtf16::from_utf8(text)
    }

    fn barber_state(phase: &str, number: u32) -> (State, ExecutionContext) {
        let json = format!(
            r#"{{"v":4,"phase":"{phase}","night":{{"number":{number},"queue":[],"blocked":[],"woke":[]}},"players":{{"1":{{"id":"1","seat":1,"name":"","roleId":"barber","alive":true,"deadAt":null,"used":{{}}}},"2":{{"id":"2","seat":2,"name":"","roleId":"chef","alive":true,"deadAt":null,"used":{{}}}},"3":{{"id":"3","seat":3,"name":"","roleId":"imp","alive":true,"deadAt":null,"used":{{}}}},"4":{{"id":"4","seat":4,"name":"","roleId":"soldier","alive":true,"deadAt":null,"used":{{}}}},"5":{{"id":"5","seat":5,"name":"","roleId":"mayor","alive":true,"deadAt":null,"used":{{}}}}}},"order":["1","2","3","4","5"],"script":{{"id":"snv","name":"Sects & Violets","edition":"snv","roles":["barber","chef","imp","soldier","mayor"]}},"effects":[],"deaths":[],"log":[]}}"#
        );
        let state = State::parse(&json).unwrap();
        let context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-12-02T00:00:00.000Z"),
            Wtf16::from_utf8(crate::rulesets::FROZEN_DEFINITION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        (state, context)
    }

    fn kill(state: &mut State, context: &mut ExecutionContext, phase: &str, number: u32) {
        crate::tb::death::kill(state, context, &w("1"), "demon", phase, number).unwrap();
    }

    fn barber_steps(state: &State) -> Vec<Value> {
        crate::tb::night::night_queue(state)
            .into_iter()
            .filter(|step| model::string_eq(step, "roleId", ROLE))
            .collect()
    }

    #[test]
    fn a_night_death_queues_the_swap() {
        let (mut state, mut context) = barber_state("night", 2);
        kill(&mut state, &mut context, "night", 2);

        let steps = barber_steps(&state);
        assert_eq!(steps.len(), 1);
        assert_eq!(model::string(&steps[0], "actorId"), Some(w("1")));
        assert_eq!(
            model::string(&steps[0], "targetMode").and_then(|value| value.to_utf8().ok()),
            Some("two".to_string())
        );
        assert!(
            !model::boolean(&steps[0], "deadTonight").unwrap_or(false),
            "TS adds no deadTonight to the Barber swap"
        );
    }

    #[test]
    fn the_swap_changes_characters_but_not_alignments() {
        let (mut state, mut context) = barber_state("night", 2);
        kill(&mut state, &mut context, "night", 2);
        let key = model::string(&barber_steps(&state)[0], "key").unwrap();

        complete_step(
            &mut state,
            &mut context,
            &key.to_utf8().unwrap(),
            &object(vec![(
                "targetIds",
                Value::Array(vec![Value::String(w("2")), Value::String(w("4"))]),
            )]),
        )
        .unwrap();

        assert_eq!(
            model::player_role(&state, &w("2")).as_deref(),
            Some("soldier")
        );
        assert_eq!(model::player_role(&state, &w("4")).as_deref(), Some("chef"));
        assert_eq!(model::alignment_of_player(&state, &w("2")), Some("good"));
        assert_eq!(model::alignment_of_player(&state, &w("4")), Some("good"));

        // The seat that received a first-night-only character wakes at once
        // under the frozen-definition ruleset (INFO-006, Barber r1757).
        let barber_order = model::number(&barber_steps(&state)[0], "order").unwrap_or(0.0);
        let created = crate::tb::night::night_queue(&state)
            .into_iter()
            .find(|step| {
                model::string_eq(step, "roleId", "chef")
                    && model::string(step, "actorId") == Some(w("4"))
            })
            .expect("the receiving seat wakes");
        assert!(
            model::number(&created, "order").is_some_and(|order| order > barber_order),
            "the created wake follows the Barber step"
        );
    }

    #[test]
    fn the_demon_may_not_swap_another_demon() {
        let (mut state, mut context) = barber_state("night", 2);
        kill(&mut state, &mut context, "night", 2);
        let key = model::string(&barber_steps(&state)[0], "key").unwrap();

        let rejected = complete_step(
            &mut state,
            &mut context,
            &key.to_utf8().unwrap(),
            &object(vec![(
                "targetIds",
                Value::Array(vec![Value::String(w("2")), Value::String(w("3"))]),
            )]),
        )
        .unwrap_err();

        match rejected {
            crate::tb::night::StepProblem::Rejected { error_code, .. } => {
                assert_eq!(error_code, "error.53");
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn no_death_queues_no_step() {
        let (state, _context) = barber_state("night", 2);
        assert!(
            build_queue(&state)
                .iter()
                .all(|step| !model::string_eq(step, "roleId", ROLE))
        );
    }

    #[test]
    fn the_step_is_queued_once() {
        let (mut state, mut context) = barber_state("night", 2);
        kill(&mut state, &mut context, "night", 2);
        on_death(&mut state, &w("1"));
        assert_eq!(barber_steps(&state).len(), 1);
    }

    #[test]
    fn a_day_death_queues_the_swap_for_the_next_night() {
        let (mut state, mut context) = barber_state("day", 1);
        kill(&mut state, &mut context, "day", 1);
        assert!(
            barber_steps(&state).is_empty(),
            "no night wake during the day"
        );

        model::with_state_object(&mut state, |root| {
            if let Some(night) = model::field_mut(root, "night") {
                model::set(night, "number", Value::Number(2.0));
            }
        });
        assert!(
            build_queue(&state)
                .iter()
                .any(|step| model::string_eq(step, "roleId", ROLE))
        );
    }
}
