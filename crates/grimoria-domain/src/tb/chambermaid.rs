//! The Chambermaid (Bad Moon Rising).
//!
//! Pinned source: `docs/official/wiki/Chambermaid.r2966.wikitext`.
//! TypeScript reference: `src/core/roles/chambermaid/role.ts`.
//!
//! "Each night, choose 2 alive players (not yourself): you learn how many woke
//! tonight due to their ability." The whole night is read, so a role printed
//! after the Chambermaid still counts. Drunk or poisoned players still woke;
//! system wakes are not abilities and carry no actor. Because the choice never
//! includes the Chambermaid herself, her own wake is never counted.

use grimoria_wire::Wtf16;

use crate::state::State;

use super::information::Info;
use super::model;
use super::night;
use super::registration;

/// A printed target restriction the command refuses.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TargetProblem {
    /// The Chambermaid chose herself; the choice must be another player.
    SelfTarget,
    /// A chosen player does not register as alive.
    DeadTarget,
}

impl TargetProblem {
    pub fn error_code(self) -> &'static str {
        match self {
            Self::SelfTarget => "error.40",
            Self::DeadTarget => "error.55",
        }
    }

    pub fn reason(self) -> &'static str {
        match self {
            Self::SelfTarget => "Нельзя выбрать себя.",
            Self::DeadTarget => "Нельзя выбрать мёртвого игрока.",
        }
    }
}

/// How many of the chosen players woke tonight to use their ability.
pub fn count(state: &State, targets: &[Wtf16]) -> u32 {
    let woke = night::woke_tonight(state);
    targets
        .iter()
        .filter(|target| woke.contains(target))
        .count() as u32
}

/// The printed choice: two players who register as alive, never the actor.
pub fn target_problem(
    state: &State,
    actor: Option<&Wtf16>,
    targets: &[Wtf16],
) -> Option<TargetProblem> {
    if actor.is_some_and(|actor| targets.contains(actor)) {
        return Some(TargetProblem::SelfTarget);
    }
    if targets
        .iter()
        .any(|target| !registration::registers_alive(state, target))
    {
        return Some(TargetProblem::DeadTarget);
    }
    None
}

/// The Chambermaid only wakes when two other players can be chosen.
pub fn can_wake(state: &State, actor: &Wtf16) -> bool {
    model::living_ids(state)
        .into_iter()
        .filter(|id| id != actor && registration::registers_alive(state, id))
        .count()
        >= 2
}

/// The number answer for the step. An impaired Chambermaid may be shown any of
/// 0, 1 or 2, so the host chooses among every possible value.
pub fn info(state: &State, actor: Option<&Wtf16>, targets: &[Wtf16]) -> Info {
    let value = count(state, targets);
    let impaired = actor
        .is_some_and(|id| crate::effects::is_impaired(state, id, crate::effects::state_at(state)));
    Info::Number {
        value,
        possible: vec![0, 1, 2],
        legal: vec![value],
        impaired,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::setup::tests_support::game;
    use grimoria_wire::Value;

    use super::super::model::{object, text_value};

    fn id(raw: &str) -> Wtf16 {
        Wtf16::from_utf8(raw)
    }

    fn step(key: &str, role_id: &str, actor: &str) -> Value {
        object(vec![
            ("key", text_value(key)),
            ("kind", text_value("role")),
            ("roleId", text_value(role_id)),
            ("actorId", Value::String(id(actor))),
            ("actorName", text_value("")),
            ("actorAlive", Value::Bool(true)),
            ("order", Value::Number(0.0)),
            ("targetMode", text_value("two")),
            ("infoKind", text_value("number")),
            ("targetIds", Value::Array(Vec::new())),
            ("given", Value::Null),
            ("result", Value::Null),
            ("note", Value::Null),
            ("pending", Value::Null),
            ("done", Value::Bool(false)),
            ("skipped", Value::Bool(false)),
            ("completedAt", Value::Null),
        ])
    }

    fn state_with(queue: Vec<Value>) -> State {
        let mut state = game(4, &["chambermaid", "chef", "empath", "imp"]);
        for (player, role, team) in [
            ("1", "chambermaid", "good"),
            ("2", "chef", "good"),
            ("3", "empath", "good"),
            ("4", "imp", "evil"),
        ] {
            model::with_player(&mut state, &id(player), |value| {
                model::set(value, "roleId", text_value(role));
                model::set(value, "team", text_value(team));
            });
        }
        model::with_state_object(&mut state, |root| {
            model::set(root, "phase", text_value("night"));
            model::set(
                root,
                "night",
                object(vec![
                    ("number", Value::Number(2.0)),
                    ("queue", Value::Array(queue)),
                    ("blocked", Value::Array(Vec::new())),
                ]),
            );
            model::set(root, "effects", Value::Array(Vec::new()));
            model::set(root, "deaths", Value::Array(Vec::new()));
            model::set(root, "executions", Value::Array(Vec::new()));
            model::set(root, "log", Value::Array(Vec::new()));
        });
        state
    }

    fn context(state: &State) -> ExecutionContext {
        ExecutionContext::new(
            id("cmd"),
            id("2026-11-30T00:00:00.000Z"),
            id(crate::command::RULESET_VERSION),
            &id("fp"),
            state,
        )
    }

    fn targets(ids: &[&str]) -> Value {
        Value::Array(ids.iter().map(|raw| Value::String(id(raw))).collect())
    }

    #[test]
    fn no_wake_among_the_chosen_players_counts_zero() {
        let state = state_with(vec![step("n2-1-chambermaid-1", "chambermaid", "1")]);
        assert_eq!(count(&state, &[id("2"), id("3")]), 0);
    }

    #[test]
    fn both_chosen_players_waking_counts_two() {
        let state = state_with(vec![
            step("n2-1-chambermaid-1", "chambermaid", "1"),
            step("n2-2-chef-2", "chef", "2"),
            step("n2-3-empath-3", "empath", "3"),
        ]);
        assert_eq!(count(&state, &[id("2"), id("3")]), 2);
    }

    #[test]
    fn a_skipped_step_does_not_count_as_a_wake() {
        let mut skipped = step("n2-2-chef-2", "chef", "2");
        model::set(&mut skipped, "skipped", Value::Bool(true));
        let state = state_with(vec![
            step("n2-1-chambermaid-1", "chambermaid", "1"),
            skipped,
            step("n2-3-empath-3", "empath", "3"),
        ]);
        assert_eq!(count(&state, &[id("2"), id("3")]), 1);
    }

    #[test]
    fn system_wakes_are_not_counted() {
        let mut system = step("n2-0-minioninfo-all", "chambermaid", "2");
        model::set(&mut system, "kind", text_value("system"));
        model::set(&mut system, "actorId", Value::Null);
        model::set(
            &mut system,
            "actorIds",
            Value::Array(vec![Value::String(id("2"))]),
        );
        let state = state_with(vec![step("n2-1-chambermaid-1", "chambermaid", "1"), system]);
        assert_eq!(count(&state, &[id("2"), id("3")]), 0);
    }

    #[test]
    fn fewer_than_two_other_living_players_suppresses_the_wake() {
        let mut state = state_with(vec![]);
        assert!(can_wake(&state, &id("1")));
        for player in ["2", "3"] {
            model::with_player(&mut state, &id(player), |value| {
                model::set(value, "alive", Value::Bool(false));
            });
        }
        assert!(!can_wake(&state, &id("1")));
    }

    #[test]
    fn a_poisoned_player_still_counts_as_having_woken() {
        let mut state = state_with(vec![
            step("n2-1-chambermaid-1", "chambermaid", "1"),
            step("n2-2-chef-2", "chef", "2"),
        ]);
        model::with_state_object(&mut state, |root| {
            model::set(
                root,
                "effects",
                Value::Array(vec![object(vec![
                    ("id", text_value("eff-poison")),
                    ("kind", text_value("poison")),
                    ("sourceId", Value::String(id("4"))),
                    ("targetId", Value::String(id("2"))),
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
        assert!(crate::effects::is_impaired(
            &state,
            &id("2"),
            crate::effects::state_at(&state)
        ));
        assert_eq!(count(&state, &[id("2"), id("3")]), 1);
    }

    #[test]
    fn the_chambermaid_may_not_choose_herself() {
        let state = state_with(vec![step("n2-1-chambermaid-1", "chambermaid", "1")]);
        assert_eq!(
            target_problem(&state, Some(&id("1")), &[id("1"), id("2")]),
            Some(TargetProblem::SelfTarget)
        );
    }

    #[test]
    fn a_dead_player_cannot_be_chosen() {
        let mut state = state_with(vec![step("n2-1-chambermaid-1", "chambermaid", "1")]);
        model::with_player(&mut state, &id("3"), |player| {
            model::set(player, "alive", Value::Bool(false));
        });
        assert_eq!(
            target_problem(&state, Some(&id("1")), &[id("2"), id("3")]),
            Some(TargetProblem::DeadTarget)
        );
    }

    #[test]
    fn a_registered_dead_player_cannot_be_chosen() {
        let mut state = state_with(vec![step("n2-1-chambermaid-1", "chambermaid", "1")]);
        model::with_player(&mut state, &id("3"), |player| {
            model::set(player, "registeredDead", Value::Bool(true));
        });
        assert_eq!(
            target_problem(&state, Some(&id("1")), &[id("2"), id("3")]),
            Some(TargetProblem::DeadTarget)
        );
    }

    #[test]
    fn the_completed_step_stores_the_number_and_its_note() {
        let mut state = state_with(vec![
            step("n2-1-chambermaid-1", "chambermaid", "1"),
            step("n2-2-chef-2", "chef", "2"),
            step("n2-3-empath-3", "empath", "3"),
        ]);
        let mut context = context(&state);
        let options = object(vec![("targetIds", targets(&["2", "3"]))]);
        let completed =
            night::complete_step(&mut state, &mut context, "n2-1-chambermaid-1", &options)
                .expect("the step completes");
        assert_eq!(
            model::get(&completed, "given").and_then(|given| model::number(given, "value")),
            Some(2.0)
        );
        // TS stores the number in `given` and keeps the finished note.
        assert_eq!(
            model::string(&completed, "noteKey")
                .and_then(|key| key.to_utf8().ok())
                .as_deref(),
            Some("note.finished")
        );
        assert!(matches!(
            model::get(&completed, "noteVars"),
            None | Some(Value::Null)
        ));
    }

    #[test]
    fn the_completed_step_refuses_itself_and_the_dead() {
        let mut state = state_with(vec![step("n2-1-chambermaid-1", "chambermaid", "1")]);
        model::with_player(&mut state, &id("3"), |player| {
            model::set(player, "alive", Value::Bool(false));
        });
        let mut context = context(&state);
        for (ids, code) in [(["1", "2"], "error.40"), (["2", "3"], "error.55")] {
            let options = object(vec![("targetIds", targets(&ids))]);
            match night::complete_step(&mut state, &mut context, "n2-1-chambermaid-1", &options) {
                Err(night::StepProblem::Rejected { error_code, .. }) => {
                    assert_eq!(error_code, code)
                }
                other => panic!("unexpected {other:?}"),
            }
        }
    }

    #[test]
    fn a_consequence_only_step_is_not_a_wake() {
        let state = state_with(vec![
            step("n2-1-chef-2", "chef", "2"),
            step("n2-2-gossip-3", "gossip", "3"),
        ]);
        assert_eq!(super::super::night::woke_tonight(&state), vec![id("2")]);
    }

    #[test]
    fn a_blocked_step_is_not_a_wake() {
        let mut state = state_with(vec![
            step("n2-1-chef-2", "chef", "2"),
            step("n2-2-empath-3", "empath", "3"),
        ]);
        model::with_state_object(&mut state, |root| {
            if let Some(night) = model::field_mut(root, "night") {
                model::set(night, "blocked", Value::Array(vec![Value::String(id("3"))]));
            }
        });
        assert_eq!(super::super::night::woke_tonight(&state), vec![id("2")]);
    }
}
