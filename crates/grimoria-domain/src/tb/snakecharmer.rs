//! Snake Charmer: each night, choose a player; a chosen Demon swaps characters
//! and alignments with the Snake Charmer and is then poisoned for good.

use grimoria_wire::Wtf16;

use crate::effects;
use crate::state::State;

use super::model;
use super::roles::{self, Team};

/// Resolves the chosen player. A drunk or poisoned Snake Charmer does nothing;
/// a player who is not the Demon is left alone; a Demon swaps characters and
/// alignments with the Snake Charmer, and the new Snake Charmer (the old Demon)
/// is permanently poisoned.
pub fn resolve(state: &mut State, actor: &Wtf16, target: &Wtf16) -> bool {
    let at = effects::state_at(state);
    if effects::is_impaired(state, actor, at) {
        return false;
    }
    let is_demon = model::player_role(state, target)
        .as_deref()
        .and_then(roles::team_of)
        == Some(Team::Demon);
    if !is_demon || !model::swap_roles(state, actor, target) {
        return false;
    }
    effects::add_permanent_poison(state, actor, target, at);
    true
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::effects::{AtPhase, DeadAt};
    use crate::kernel::ExecutionContext;
    use crate::tb::model::{self, object};
    use crate::tb::night::{StepProblem, complete_step};

    fn w(text: &str) -> Wtf16 {
        Wtf16::from_utf8(text)
    }

    fn targets(ids: &[&str]) -> Value {
        Value::Array(ids.iter().map(|id| Value::String(w(id))).collect())
    }

    fn snakecharmer_state(effects: &str) -> (State, ExecutionContext) {
        let json = format!(
            r#"{{"v":4,"phase":"night","night":{{"number":2,"queue":[{{"key":"n2-1-snakecharmer-6","kind":"role","roleId":"snakecharmer","actorId":"6","order":1,"targetMode":"one-any","infoKind":"note","targetIds":[],"given":null,"result":null,"note":null,"pending":null,"done":false,"skipped":false,"completedAt":null}}],"blocked":[],"woke":[]}},"players":{{"1":{{"id":"1","alive":true,"roleId":"chef","team":"good"}},"6":{{"id":"6","alive":true,"roleId":"snakecharmer","team":"good"}},"7":{{"id":"7","alive":true,"roleId":"fanggu","team":"evil"}}}},"order":["1","6","7"],"script":{{"roles":["chef","snakecharmer","fanggu"]}},"effects":{effects},"deaths":[],"log":[]}}"#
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

    fn complete(state: &mut State, context: &mut ExecutionContext, ids: &[&str]) -> Value {
        let options = object(vec![("targetIds", targets(ids))]);
        complete_step(state, context, "n2-1-snakecharmer-6", &options).unwrap()
    }

    fn at(phase: AtPhase, number: u32) -> DeadAt {
        DeadAt { phase, number }
    }

    #[test]
    fn a_demon_target_swaps_characters_and_alignments() {
        let (mut state, mut context) = snakecharmer_state("[]");
        complete(&mut state, &mut context, &["7"]);

        assert_eq!(
            model::player_role(&state, &w("6")).as_deref(),
            Some("fanggu")
        );
        assert_eq!(
            model::player_role(&state, &w("7")).as_deref(),
            Some("snakecharmer")
        );
        assert_eq!(model::alignment_of_player(&state, &w("6")), Some("evil"));
        assert_eq!(model::alignment_of_player(&state, &w("7")), Some("good"));
    }

    #[test]
    fn the_new_snake_charmer_is_permanently_poisoned() {
        let (mut state, mut context) = snakecharmer_state("[]");
        complete(&mut state, &mut context, &["7"]);

        assert!(effects::is_permanently_poisoned(
            &state,
            &w("7"),
            at(AtPhase::Night, 2)
        ));
        // The permanent marker outlives its source and later nights.
        assert!(effects::is_permanently_poisoned(
            &state,
            &w("7"),
            at(AtPhase::Night, 5)
        ));
        assert!(!effects::is_permanently_poisoned(
            &state,
            &w("6"),
            at(AtPhase::Night, 2)
        ));
    }

    #[test]
    fn a_non_demon_target_changes_nothing() {
        let (mut state, mut context) = snakecharmer_state("[]");
        complete(&mut state, &mut context, &["1"]);

        assert_eq!(
            model::player_role(&state, &w("6")).as_deref(),
            Some("snakecharmer")
        );
        assert_eq!(model::player_role(&state, &w("1")).as_deref(), Some("chef"));
        assert!(model::array(state.value(), "effects").is_empty());
    }

    #[test]
    fn the_ability_resolves_once_per_night() {
        let (mut state, mut context) = snakecharmer_state("[]");
        complete(&mut state, &mut context, &["7"]);

        let options = object(vec![("targetIds", targets(&["7"]))]);
        match complete_step(&mut state, &mut context, "n2-1-snakecharmer-6", &options) {
            Err(StepProblem::Rejected { error_code, .. }) => assert_eq!(error_code, "error.46"),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn a_drunk_or_poisoned_holder_changes_nothing() {
        for effect in [
            r#"{"id":"p","kind":"poison","sourceId":"7","targetId":"6","start":{"phase":"night","number":2},"expires":{"phase":"night","number":3},"active":true}"#,
            r#"{"id":"d","kind":"drunk","sourceId":"7","targetId":"6","start":{"phase":"night","number":2},"expires":{"phase":"night","number":3},"active":true}"#,
        ] {
            let (mut state, mut context) = snakecharmer_state(&format!("[{effect}]"));
            assert!(effects::is_impaired(&state, &w("6"), at(AtPhase::Night, 2)));

            complete(&mut state, &mut context, &["7"]);

            assert_eq!(
                model::player_role(&state, &w("6")).as_deref(),
                Some("snakecharmer")
            );
            assert_eq!(
                model::player_role(&state, &w("7")).as_deref(),
                Some("fanggu")
            );
            assert!(!effects::is_permanently_poisoned(
                &state,
                &w("7"),
                at(AtPhase::Night, 2)
            ));
            assert_eq!(model::array(state.value(), "effects").len(), 1);
        }
    }
}
