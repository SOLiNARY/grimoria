//! Courtier: once per game at night, choose a character to be drunk for three
//! nights and three days.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{self, AtPhase, DeadAt};
use crate::state::State;

use super::model;

/// Spends the Courtier's once-per-game and makes the chosen character drunk
/// through the third night. An impaired Courtier still spends the ability.
pub fn resolve(state: &mut State, step: &Value, actor: &Wtf16, character: &Wtf16) {
    model::mark_used(state, actor, "courtier");
    let at = effects::state_at(state);
    let role = character.to_utf8().unwrap_or_default();
    if role == "goon" {
        super::goon::trigger(state, step, &[], true);
    }
    if effects::is_impaired(state, actor, at) {
        return;
    }
    let night = model::night_number(state).max(1);
    let expires = Some(DeadAt {
        phase: AtPhase::Night,
        number: night + 3,
    });
    let targets: Vec<Wtf16> = model::ordered(state)
        .into_iter()
        .filter(|(_, player)| model::role_of(player).as_deref() == Some(role.as_str()))
        .map(|(id, _)| id)
        .collect();
    for target in targets {
        effects::add_player_effect(state, "drunk", actor, &target, at, expires);
    }
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::effects::DeadAt;
    use crate::kernel::ExecutionContext;
    use crate::tb::model::{self, object, text_value};
    use crate::tb::night::{StepProblem, build_queue, complete_step};

    fn w(text: &str) -> Wtf16 {
        Wtf16::from_utf8(text)
    }

    fn given(character: &str) -> Value {
        object(vec![("character", text_value(character))])
    }

    fn courtier_state(effects: &str) -> (State, ExecutionContext) {
        let json = format!(
            r#"{{"v":4,"phase":"night","night":{{"number":2,"queue":[{{"key":"n2-1-courtier-1","kind":"role","roleId":"courtier","actorId":"1","order":1,"targetMode":"one-character","infoKind":"none","targetIds":[],"given":null,"result":null,"note":null,"pending":null,"done":false,"skipped":false,"completedAt":null}}],"blocked":[],"woke":[]}},"players":{{"1":{{"id":"1","alive":true,"roleId":"courtier"}},"2":{{"id":"2","alive":true,"roleId":"chef"}},"3":{{"id":"3","alive":true,"roleId":"imp"}},"4":{{"id":"4","alive":true,"roleId":"soldier"}}}},"order":["1","2","3","4"],"script":{{"roles":["courtier","chef","imp","soldier"]}},"effects":{effects},"deaths":[],"log":[]}}"#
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

    fn at(phase: AtPhase, number: u32) -> DeadAt {
        DeadAt { phase, number }
    }

    #[test]
    fn the_chosen_character_holder_is_drunk_and_others_are_not() {
        let (mut state, mut context) = courtier_state("[]");
        complete_step(
            &mut state,
            &mut context,
            "n2-1-courtier-1",
            &object(vec![("given", given("chef"))]),
        )
        .unwrap();

        let night = at(AtPhase::Night, 2);
        assert!(effects::is_impaired(&state, &w("2"), night));
        assert!(!effects::is_impaired(&state, &w("1"), night));
        assert!(!effects::is_impaired(&state, &w("3"), night));
        assert!(model::used_flag(&state, &w("1"), "courtier"));
        assert!(
            build_queue(&state)
                .iter()
                .all(|step| !model::string_eq(step, "roleId", "courtier")),
            "the spent Courtier does not wake again"
        );
    }

    #[test]
    fn the_drunk_expires_after_three_nights_and_three_days() {
        let (mut state, mut context) = courtier_state("[]");
        complete_step(
            &mut state,
            &mut context,
            "n2-1-courtier-1",
            &object(vec![("given", given("chef"))]),
        )
        .unwrap();

        for (phase, number, expected) in [
            (AtPhase::Night, 2, true),
            (AtPhase::Day, 2, true),
            (AtPhase::Night, 4, true),
            (AtPhase::Day, 4, true),
            (AtPhase::Night, 5, false),
            (AtPhase::Day, 5, false),
        ] {
            assert_eq!(
                effects::is_impaired(&state, &w("2"), at(phase, number)),
                expected,
                "{phase:?} {number}"
            );
        }
    }

    #[test]
    fn a_second_use_is_rejected() {
        let (mut state, mut context) = courtier_state("[]");
        complete_step(
            &mut state,
            &mut context,
            "n2-1-courtier-1",
            &object(vec![("given", given("chef"))]),
        )
        .unwrap();
        model::with_state_object(&mut state, |root| {
            if let Some(night) = model::field_mut(root, "night") {
                model::set(night, "number", Value::Number(3.0));
                if let Some(step) =
                    model::array_mut(night, "queue").and_then(|queue| queue.first_mut())
                {
                    model::set(step, "done", Value::Bool(false));
                }
            }
        });
        match complete_step(
            &mut state,
            &mut context,
            "n2-1-courtier-1",
            &object(vec![("given", given("chef"))]),
        ) {
            Err(StepProblem::Rejected { error_code, .. }) => assert_eq!(error_code, "error.30"),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn an_impaired_use_is_consumed_without_making_anyone_drunk() {
        let poison = r#"[{"id":"p","kind":"poison","sourceId":"3","targetId":"1","start":{"phase":"night","number":2},"expires":{"phase":"night","number":3},"active":true}]"#;
        let (mut state, mut context) = courtier_state(poison);
        let night = at(AtPhase::Night, 2);
        assert!(effects::is_impaired(&state, &w("1"), night));

        complete_step(
            &mut state,
            &mut context,
            "n2-1-courtier-1",
            &object(vec![("given", given("chef"))]),
        )
        .unwrap();

        assert!(model::used_flag(&state, &w("1"), "courtier"));
        assert!(!effects::is_impaired(&state, &w("2"), night));
        assert!(
            model::array(state.value(), "effects")
                .iter()
                .all(|effect| !model::string_eq(effect, "kind", "drunk"))
        );
        assert_eq!(model::array(state.value(), "effects").len(), 1);
    }
}
