//! The Professor (`r1775`): once per game, at night, bring a dead Townsfolk
//! back to life. The ability is spent whether or not the resurrection works.

use grimoria_wire::Wtf16;

use crate::state::State;

use super::death;
use super::model;
use super::night;
use super::roles::Team;

/// The result of one Professor choice, used for the step note.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Resurrected,
    NotTownsfolk,
    Impaired,
}

/// Applies a completed Professor choice. The caller has already marked the
/// ability as used; the resurrection only happens for a dead Townsfolk while
/// the Professor is unimpaired. A successful resurrection re-opens the target's
/// wake when their night position is still ahead.
pub fn resolve(state: &mut State, actor: &Wtf16, target: &Wtf16, after_order: f64) -> Outcome {
    if crate::effects::is_impaired(state, actor, crate::effects::state_at(state)) {
        return Outcome::Impaired;
    }
    if !is_dead_townsfolk(state, target) || !death::resurrect(state, target) {
        return Outcome::NotTownsfolk;
    }
    night::insert_resurrected_step(state, target, after_order);
    Outcome::Resurrected
}

fn is_dead_townsfolk(state: &State, target: &Wtf16) -> bool {
    model::player_role(state, target)
        .as_deref()
        .and_then(crate::registry::character)
        .is_some_and(|character| character.team == Team::Townsfolk)
        && !model::is_alive(state, target)
}

#[cfg(test)]
mod tests {
    use crate::kernel::ExecutionContext;
    use crate::state::State;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{
        StepProblem, complete_step, night_queue, start_night, update_step_fields,
    };
    use crate::tb::setup::tests_support::game;
    use grimoria_wire::{Value, Wtf16};

    const ROLES: [&str; 5] = ["professor", "chambermaid", "tinker", "gossip", "po"];

    fn context(state: &State) -> ExecutionContext {
        ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            state,
        )
    }

    fn professor_night() -> (State, ExecutionContext) {
        professor_night_with(&ROLES)
    }

    fn professor_night_with(roles: &[&str]) -> (State, ExecutionContext) {
        let mut state = game(roles.len() as u32, roles);
        for (index, role) in roles.iter().enumerate() {
            let role = *role;
            let team = if crate::registry::character(role)
                .is_some_and(|character| character.team == crate::registry::Team::Demon)
            {
                "evil"
            } else {
                "good"
            };
            model::with_player(
                &mut state,
                &Wtf16::from_utf8(&(index + 1).to_string()),
                |player| {
                    set(player, "roleId", text_value(role));
                    set(player, "team", text_value(team));
                },
            );
        }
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
                        Value::Array(roles.iter().map(|role| text_value(role)).collect()),
                    ),
                ]),
            );
            set(
                root,
                "night",
                object(vec![
                    ("number", Value::Number(2.0)),
                    ("queue", Value::Array(Vec::new())),
                ]),
            );
            set(
                root,
                "day",
                object(vec![
                    ("number", Value::Number(2.0)),
                    ("morning", Value::Array(Vec::new())),
                    ("nominations", Value::Array(Vec::new())),
                    ("activeNominationId", Value::Null),
                    ("execution", Value::Null),
                    ("ended", Value::Bool(false)),
                    ("open", Value::Bool(true)),
                ]),
            );
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "night");
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn kill(state: &mut State, id: &str) {
        model::with_player(state, &Wtf16::from_utf8(id), |player| {
            set(player, "alive", Value::Bool(false));
            set(
                player,
                "deadAt",
                object(vec![
                    ("phase", text_value("night")),
                    ("number", Value::Number(1.0)),
                ]),
            );
        });
    }

    fn professor_step(state: &State) -> Value {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "professor"))
            .expect("the Professor wakes on night 2")
    }

    fn order_of(step: &Value) -> f64 {
        model::get(step, "order")
            .and_then(|value| match value {
                Value::Number(value) => Some(*value),
                _ => None,
            })
            .unwrap()
    }

    fn complete(
        state: &mut State,
        context: &mut ExecutionContext,
        target: &str,
    ) -> Result<Value, StepProblem> {
        let key = model::string(&professor_step(state), "key")
            .unwrap()
            .to_utf8()
            .unwrap();
        complete_step(
            state,
            context,
            &key,
            &object(vec![("targetIds", Value::Array(vec![text_value(target)]))]),
        )
    }

    #[test]
    fn a_dead_townsfolk_is_resurrected_and_wakes_later_that_night() {
        let (mut state, mut context) = professor_night();
        let professor = Wtf16::from_utf8("1");
        let chambermaid = Wtf16::from_utf8("2");
        kill(&mut state, "2");
        model::mark_used(&mut state, &chambermaid, "fool");
        let professor_order = order_of(&professor_step(&state));

        complete(&mut state, &mut context, "2").unwrap();

        assert!(model::is_alive(&state, &chambermaid));
        assert!(
            !model::used_flag(&state, &chambermaid, "fool"),
            "the resurrected player regains their used ability"
        );
        assert!(model::used_flag(&state, &professor, "professor"));
        let step = night_queue(&state)
            .into_iter()
            .find(|step| {
                model::string_eq(step, "roleId", "chambermaid")
                    && model::string(step, "actorId").as_ref() == Some(&chambermaid)
            })
            .expect("the revived Chambermaid wakes later tonight");
        assert!(order_of(&step) > professor_order);
        assert!(!model::boolean(&step, "done").unwrap_or(true));
    }

    #[test]
    fn a_dead_non_townsfolk_stays_dead_and_spends_the_ability() {
        let (mut state, mut context) = professor_night();
        let professor = Wtf16::from_utf8("1");
        let po = Wtf16::from_utf8("5");
        kill(&mut state, "5");
        let before = night_queue(&state).len();

        complete(&mut state, &mut context, "5").unwrap();

        assert!(!model::is_alive(&state, &po));
        assert!(model::used_flag(&state, &professor, "professor"));
        assert_eq!(night_queue(&state).len(), before);
    }

    #[test]
    fn an_impaired_professor_has_no_effect_but_spends_the_ability() {
        let (mut state, mut context) = professor_night();
        let professor = Wtf16::from_utf8("1");
        let chambermaid = Wtf16::from_utf8("2");
        kill(&mut state, "2");
        model::with_state_object(&mut state, |root| {
            set(
                root,
                "effects",
                Value::Array(vec![object(vec![
                    ("id", text_value("eff-1")),
                    ("kind", text_value("poison")),
                    ("sourceId", text_value("4")),
                    ("targetId", text_value("1")),
                    (
                        "start",
                        object(vec![
                            ("phase", text_value("night")),
                            ("number", Value::Number(2.0)),
                        ]),
                    ),
                    ("active", Value::Bool(true)),
                ])]),
            );
        });

        let before = night_queue(&state).len();
        complete(&mut state, &mut context, "2").unwrap();

        assert!(!model::is_alive(&state, &chambermaid));
        assert!(model::used_flag(&state, &professor, "professor"));
        assert_eq!(night_queue(&state).len(), before);
    }

    #[test]
    fn a_second_resurrection_is_rejected() {
        let (mut state, mut context) = professor_night();
        let chambermaid = Wtf16::from_utf8("2");
        kill(&mut state, "2");
        complete(&mut state, &mut context, "2").unwrap();

        let key = model::string(&professor_step(&state), "key")
            .unwrap()
            .to_utf8()
            .unwrap();
        update_step_fields(&mut state, &key, vec![("done", Value::Bool(false))]);
        let error = complete(&mut state, &mut context, "2").unwrap_err();
        match error {
            StepProblem::Rejected { error_code, .. } => assert_eq!(error_code, "error.30"),
            other => panic!("expected a rejection, got {other:?}"),
        }
        assert!(model::is_alive(&state, &chambermaid));
    }

    #[test]
    fn a_resurrected_first_night_townsfolk_wakes_after_the_professor() {
        let (mut state, mut context) =
            professor_night_with(&["professor", "washerwoman", "tinker", "gossip", "po"]);
        let washerwoman = Wtf16::from_utf8("2");
        kill(&mut state, "2");
        let professor_order = order_of(&professor_step(&state));

        complete(&mut state, &mut context, "2").unwrap();

        assert!(model::is_alive(&state, &washerwoman));
        let step = night_queue(&state)
            .into_iter()
            .find(|step| {
                model::string_eq(step, "roleId", "washerwoman")
                    && model::string(step, "actorId").as_ref() == Some(&washerwoman)
            })
            .expect("the revived Washerwoman wakes after the Professor");
        assert!(!model::boolean(&step, "done").unwrap_or(true));
        assert!(order_of(&step) > professor_order);
        assert!(model::string_eq(&step, "infoKind", "one-of-two"));
    }

    #[test]
    fn a_resurrected_exorcist_keeps_last_target_memory() {
        let (mut state, mut context) =
            professor_night_with(&["professor", "exorcist", "tinker", "gossip", "po"]);
        let exorcist = Wtf16::from_utf8("2");
        kill(&mut state, "2");
        model::with_player(&mut state, &exorcist, |player| {
            let mut used = model::get(player, "used")
                .cloned()
                .unwrap_or(Value::Object(Vec::new()));
            model::set(
                &mut used,
                "exorcistTarget",
                Value::String(Wtf16::from_utf8("4")),
            );
            model::set(&mut used, "exorcistTargetNight", Value::Number(1.0));
            model::set(&mut used, "fool", Value::Bool(true));
            model::set(player, "used", used);
        });

        complete(&mut state, &mut context, "2").unwrap();

        assert!(model::is_alive(&state, &exorcist));
        assert_eq!(
            crate::tb::exorcist::previous_target(&state, &exorcist),
            Some(Wtf16::from_utf8("4")),
            "the resurrection keeps the Exorcist's last-target memory"
        );
        assert!(
            !model::used_flag(&state, &exorcist, "fool"),
            "the once-per-game flags are still reset"
        );
    }
}
