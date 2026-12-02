//! The Grandmother (`r2978`): first night learn a good player and their
//! character; if the Demon kills that grandchild, she dies too.
//!
//! Pinned source: `docs/official/wiki/Grandmother.r2978.wikitext`.
//! TypeScript reference: `src/core/roles/grandmother/role.ts`.
//!
//! "You start knowing a good player & their character. If the Demon kills
//! them, you die too." Executions and other deaths of the grandchild do not
//! kill the Grandmother, and her own impairment removes the ability.

use grimoria_wire::{Value, Wtf16};

use crate::state::State;

use super::information::Info;
use super::model;
use super::roles::Team;

/// The printed target: a good Townsfolk or Outsider. The choice is stored only
/// when this returns `None`.
pub fn target_problem(state: &State, targets: &[Wtf16]) -> Option<(&'static str, &'static str)> {
    let target = targets.first()?;
    let role_is_good = model::player_role(state, target)
        .as_deref()
        .and_then(crate::registry::character)
        .is_some_and(|character| matches!(character.team, Team::Townsfolk | Team::Outsider));
    let registers_evil = model::player(state, target)
        .and_then(|player| model::string(player, "team"))
        .and_then(|value| value.to_utf8().ok())
        .is_some_and(|team| team == "evil");
    (!role_is_good || registers_evil).then_some((
        "error.grandchild",
        "Внук должен быть добрым Горожанином или Изгоем.",
    ))
}

/// The grandchild chosen on the first night, if any.
pub fn grandchild(state: &State) -> Option<Wtf16> {
    model::get(state.value(), "setup").and_then(|setup| model::string(setup, "grandmotherId"))
}

/// The first-night answer: the grandchild's character, or a free choice while
/// the Grandmother is impaired.
pub fn info(state: &State, actor: Option<&Wtf16>, target: Option<&Wtf16>) -> Info {
    let impaired = actor
        .is_some_and(|id| crate::effects::is_impaired(state, id, crate::effects::state_at(state)));
    let options = target.map_or_else(Vec::new, |target| {
        super::registration::character_choices(state, target, impaired)
    });
    Info::Character {
        role_id: if impaired {
            options.first().cloned()
        } else {
            target.and_then(|target| model::player_role(state, target))
        },
        player_id: target.cloned(),
        options,
        impaired,
    }
}

/// Stores the accepted grandchild.
pub fn remember(state: &mut State, target: &Wtf16) {
    model::with_state_object(state, |root| {
        if let Some(setup) = model::field_mut(root, "setup") {
            model::set(setup, "grandmotherId", Value::String(target.clone()));
        }
    });
}

/// "If the Demon kills them, you die too." Called after the Demon has actually
/// killed a player: a drunk or poisoned Grandmother has no ability.
pub fn on_demon_kill(
    state: &mut State,
    context: &mut crate::kernel::ExecutionContext,
    attacker: &Wtf16,
    victim: &Wtf16,
) {
    let attacker_is_demon = model::player_role(state, attacker)
        .as_deref()
        .and_then(crate::registry::team_of)
        == Some(Team::Demon);
    if !attacker_is_demon {
        return;
    }
    if grandchild(state).as_ref() != Some(victim) {
        return;
    }
    let Some(grandmother) = model::living_ids(state)
        .into_iter()
        .find(|id| model::player_role(state, id).as_deref() == Some("grandmother"))
    else {
        return;
    };
    if crate::effects::is_impaired(state, &grandmother, crate::effects::state_at(state)) {
        return;
    }
    super::death::kill(
        state,
        context,
        &grandmother,
        "ability",
        "night",
        model::night_number(state).max(1),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{StepProblem, complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;
    use grimoria_wire::Value;

    const ROLES: [&str; 5] = ["grandmother", "chef", "empath", "soldier", "imp"];

    fn id(raw: &str) -> Wtf16 {
        Wtf16::from_utf8(raw)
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

    fn assign(state: &mut State, player: &str, role: &str, team: &str) {
        model::with_player(state, &id(player), |value| {
            set(value, "roleId", text_value(role));
            set(value, "team", text_value(team));
        });
    }

    fn night_state(number: u32) -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        assign(&mut state, "1", "grandmother", "good");
        assign(&mut state, "2", "chef", "good");
        assign(&mut state, "3", "empath", "good");
        assign(&mut state, "4", "soldier", "good");
        assign(&mut state, "5", "imp", "evil");
        model::with_player(&mut state, &id("2"), |player| {
            set(player, "name", text_value("Анна"));
        });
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
                "night",
                object(vec![
                    ("number", Value::Number(f64::from(number))),
                    ("queue", Value::Array(Vec::new())),
                    ("blocked", Value::Array(Vec::new())),
                ]),
            );
            set(root, "phase", text_value("night"));
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn grandmother_step(state: &State) -> Value {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "grandmother"))
            .expect("the Grandmother wakes on the first night")
    }

    fn complete(
        state: &mut State,
        context: &mut ExecutionContext,
        target: &str,
    ) -> Result<Value, StepProblem> {
        let key = model::string(&grandmother_step(state), "key")
            .unwrap()
            .to_utf8()
            .unwrap();
        complete_step(
            state,
            context,
            &key,
            &object(vec![(
                "targetIds",
                Value::Array(vec![Value::String(id(target))]),
            )]),
        )
    }

    fn poison(state: &mut State, target: &str) {
        model::with_state_object(state, |root| {
            set(
                root,
                "effects",
                Value::Array(vec![object(vec![
                    ("id", text_value("eff-1")),
                    ("kind", text_value("poison")),
                    ("sourceId", text_value("3")),
                    ("targetId", text_value(target)),
                    (
                        "start",
                        object(vec![
                            ("phase", text_value("night")),
                            ("number", Value::Number(1.0)),
                        ]),
                    ),
                    ("active", Value::Bool(true)),
                ])]),
            );
        });
    }

    #[test]
    fn the_first_night_names_the_grandchild_and_their_character() {
        let (mut state, mut context) = night_state(1);

        let completed = complete(&mut state, &mut context, "2").unwrap();

        let given = model::get(&completed, "given").unwrap();
        assert_eq!(
            model::string(given, "kind").and_then(|value| value.to_utf8().ok()),
            Some("character".to_string())
        );
        assert_eq!(model::string(given, "playerId"), Some(id("2")));
        assert_eq!(
            model::string(given, "roleId").and_then(|value| value.to_utf8().ok()),
            Some("chef".to_string())
        );
        assert_eq!(grandchild(&state), Some(id("2")));
        let note = model::string(&completed, "note")
            .and_then(|value| value.to_utf8().ok())
            .unwrap();
        assert!(
            note.contains("Анна"),
            "the note names the grandchild: {note}"
        );
    }

    #[test]
    fn the_grandmother_cannot_choose_an_evil_grandchild() {
        let (mut state, mut context) = night_state(1);

        let error = complete(&mut state, &mut context, "5").unwrap_err();
        match error {
            StepProblem::Rejected { error_code, .. } => assert_eq!(error_code, "error.grandchild"),
            other => panic!("expected a rejection, got {other:?}"),
        }
        assert_eq!(grandchild(&state), None);
    }

    #[test]
    fn the_grandmother_does_not_wake_after_the_first_night() {
        let (state, _) = night_state(2);
        assert!(night_queue(&state).iter().all(|step| !model::string_eq(
            step,
            "roleId",
            "grandmother"
        )));
    }

    #[test]
    fn the_demon_killing_the_grandchild_kills_the_grandmother() {
        let (mut state, mut context) = night_state(1);
        remember(&mut state, &id("2"));

        let attack =
            crate::tb::death::resolve_attack(&mut state, &mut context, &id("5"), &id("2"), None);

        assert!(matches!(attack, crate::tb::death::Attack::Death { .. }));
        assert!(!model::is_alive(&state, &id("2")));
        assert!(!model::is_alive(&state, &id("1")));
    }

    #[test]
    fn an_execution_or_another_death_does_not_kill_the_grandmother() {
        let (mut state, mut context) = night_state(1);
        remember(&mut state, &id("2"));
        crate::tb::death::kill(&mut state, &mut context, &id("2"), "execution", "day", 1);
        assert!(!model::is_alive(&state, &id("2")));
        assert!(model::is_alive(&state, &id("1")));

        let (mut state, mut context) = night_state(1);
        remember(&mut state, &id("2"));
        crate::tb::death::kill(&mut state, &mut context, &id("2"), "gambler", "night", 1);
        assert!(!model::is_alive(&state, &id("2")));
        assert!(model::is_alive(&state, &id("1")));
    }

    #[test]
    fn an_impaired_grandmother_survives_the_grandchild_death() {
        let (mut state, mut context) = night_state(1);
        remember(&mut state, &id("2"));
        poison(&mut state, "1");

        crate::tb::death::resolve_attack(&mut state, &mut context, &id("5"), &id("2"), None);

        assert!(!model::is_alive(&state, &id("2")));
        assert!(model::is_alive(&state, &id("1")));
    }
}
