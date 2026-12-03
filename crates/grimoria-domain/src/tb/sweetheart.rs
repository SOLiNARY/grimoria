//! The Sweetheart (Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Sweetheart.r2704.wikitext`.
//!
//! "When you die, 1 player is drunk from now on."
//!
//! The death inserts the Storyteller's one-any choice. The chosen player keeps
//! a no-expiry drunk effect; because its source is already dead, the effect is
//! marked `onDeath` or the effect graph would discard it.

use grimoria_wire::{Value, Wtf16};

use crate::effects;
use crate::state::State;

use super::model::{self, object, text_value};

pub const ROLE: &str = "sweetheart";

/// Makes the chosen player drunk for the rest of the game.
pub fn mark_drunk(state: &mut State, source: &Wtf16, target: &Wtf16) -> Value {
    let at = effects::state_at(state);
    let mut effect = effects::add_player_effect(state, "drunk", source, target, at, None);
    model::set(&mut effect, "onDeath", Value::Bool(true));
    let id = model::string(&effect, "id").unwrap_or_default();
    // TS names the Sweetheart effect after the role and the target
    // (`sv.ts`/role module) and marks the start cause.
    let fixed_id = format!("eff-sweetheart-{}", target.to_utf8().unwrap_or_default());
    let start = object(vec![
        (
            "phase",
            text_value(match at.phase {
                crate::effects::AtPhase::Night => "night",
                crate::effects::AtPhase::Day => "day",
            }),
        ),
        ("number", Value::Number(f64::from(at.number))),
        ("cause", text_value("ability")),
    ]);
    model::set(&mut effect, "id", text_value(&fixed_id));
    model::set(&mut effect, "start", start.clone());
    model::with_state_object(state, |root| {
        if let Some(Value::Array(effects)) = model::field_mut(root, "effects")
            && let Some(stored) = effects
                .iter_mut()
                .find(|stored| model::string(stored, "id").as_ref() == Some(&id))
        {
            model::set(stored, "id", text_value(&fixed_id));
            model::set(stored, "start", start);
            model::set(stored, "onDeath", Value::Bool(true));
        }
    });
    effect
}

/// The dead Sweetheart whose death happened this night or the preceding day.
pub fn died_recently(state: &State, night: u32) -> Option<Wtf16> {
    model::ordered(state)
        .into_iter()
        .find(|(_, player)| {
            model::effective_role(player).as_deref() == Some(ROLE)
                && !model::boolean(player, "alive").unwrap_or(false)
                && model::get(player, "deadAt").is_some_and(|dead_at| {
                    (model::string_eq(dead_at, "phase", "night")
                        && model::integer(dead_at, "number") == Some(night))
                        || (model::string_eq(dead_at, "phase", "day")
                            && model::integer(dead_at, "number") == Some(night.saturating_sub(1)))
                })
        })
        .map(|(id, _)| id)
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::effects::{AtPhase, DeadAt};
    use crate::kernel::ExecutionContext;
    use crate::tb::model::{self, object};
    use crate::tb::night::{build_queue, complete_step};

    fn w(text: &str) -> Wtf16 {
        Wtf16::from_utf8(text)
    }

    fn sweetheart_state(phase: &str, number: u32) -> (State, ExecutionContext) {
        let json = format!(
            r#"{{"v":4,"phase":"{phase}","night":{{"number":{number},"queue":[],"blocked":[],"woke":[]}},"players":{{"1":{{"id":"1","seat":1,"name":"","roleId":"sweetheart","alive":true,"deadAt":null,"used":{{}}}},"2":{{"id":"2","seat":2,"name":"","roleId":"chef","alive":true,"deadAt":null,"used":{{}}}},"3":{{"id":"3","seat":3,"name":"","roleId":"imp","alive":true,"deadAt":null,"used":{{}}}},"4":{{"id":"4","seat":4,"name":"","roleId":"soldier","alive":true,"deadAt":null,"used":{{}}}},"5":{{"id":"5","seat":5,"name":"","roleId":"mayor","alive":true,"deadAt":null,"used":{{}}}}}},"order":["1","2","3","4","5"],"script":{{"id":"snv","name":"Sects & Violets","edition":"snv","roles":["sweetheart","chef","imp","soldier","mayor"]}},"effects":[],"deaths":[],"log":[]}}"#
        );
        let state = State::parse(&json).unwrap();
        let context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-12-02T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        (state, context)
    }

    fn kill(state: &mut State, context: &mut ExecutionContext, phase: &str, number: u32) {
        crate::tb::death::kill(state, context, &w("1"), "demon", phase, number).unwrap();
    }

    fn queue(state: &State) -> Vec<Value> {
        model::get(state.value(), "night")
            .map(|night| model::array(night, "queue").to_vec())
            .unwrap_or_default()
    }

    fn sweetheart_step(state: &State) -> Option<Value> {
        queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", ROLE))
    }

    #[test]
    fn a_night_death_inserts_the_storyteller_choice() {
        let (mut state, mut context) = sweetheart_state("night", 2);
        kill(&mut state, &mut context, "night", 2);

        let step = sweetheart_step(&state).expect("the death queues the Sweetheart step");
        assert_eq!(model::string(&step, "actorId"), Some(w("1")));
        assert_eq!(
            model::string(&step, "targetMode").and_then(|value| value.to_utf8().ok()),
            Some("one-any".to_string())
        );
        assert!(
            !model::boolean(&step, "deadTonight").unwrap_or(false),
            "TS adds no deadTonight to the Sweetheart choice"
        );
    }

    #[test]
    fn the_chosen_player_stays_drunk_on_later_nights() {
        let (mut state, mut context) = sweetheart_state("night", 2);
        kill(&mut state, &mut context, "night", 2);
        let key = model::string(&sweetheart_step(&state).unwrap(), "key").unwrap();
        complete_step(
            &mut state,
            &mut context,
            &key.to_utf8().unwrap(),
            &object(vec![(
                "targetIds",
                Value::Array(vec![Value::String(w("2"))]),
            )]),
        )
        .unwrap();

        for (phase, number) in [
            (AtPhase::Night, 2),
            (AtPhase::Day, 3),
            (AtPhase::Night, 7),
            (AtPhase::Day, 9),
        ] {
            assert!(
                effects::is_impaired(&state, &w("2"), DeadAt { phase, number }),
                "drunk at {phase:?} {number}"
            );
        }
        assert!(!effects::is_impaired(
            &state,
            &w("3"),
            DeadAt {
                phase: AtPhase::Night,
                number: 7
            }
        ));
    }

    #[test]
    fn the_drunk_survives_its_dead_source() {
        let (mut state, mut context) = sweetheart_state("night", 2);
        kill(&mut state, &mut context, "night", 2);
        assert!(!model::is_alive(&state, &w("1")));
        let key = model::string(&sweetheart_step(&state).unwrap(), "key").unwrap();
        complete_step(
            &mut state,
            &mut context,
            &key.to_utf8().unwrap(),
            &object(vec![(
                "targetIds",
                Value::Array(vec![Value::String(w("2"))]),
            )]),
        )
        .unwrap();

        assert!(effects::is_impaired(
            &state,
            &w("2"),
            DeadAt {
                phase: AtPhase::Night,
                number: 4
            }
        ));
    }

    #[test]
    fn no_choice_applies_no_effect() {
        let (mut state, mut context) = sweetheart_state("night", 2);
        kill(&mut state, &mut context, "night", 2);
        let key = model::string(&sweetheart_step(&state).unwrap(), "key").unwrap();
        assert!(
            complete_step(
                &mut state,
                &mut context,
                &key.to_utf8().unwrap(),
                &object(vec![]),
            )
            .is_err()
        );
        assert!(model::array(state.value(), "effects").is_empty());
        assert!(!effects::is_impaired(
            &state,
            &w("2"),
            DeadAt {
                phase: AtPhase::Night,
                number: 3
            }
        ));
    }

    #[test]
    fn a_day_death_queues_the_choice_for_the_next_night() {
        let (mut state, mut context) = sweetheart_state("day", 1);
        kill(&mut state, &mut context, "day", 1);
        assert!(queue(&state).is_empty(), "no night wake during the day");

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
