//! The Fang Gu (`r2974`): each night except the first, choose a player who
//! dies. The first Outsider this kills becomes an evil Fang Gu and the old
//! Demon dies instead. The setup adds one Outsider.
//!
//! Pinned source: `docs/official/wiki/Fang_Gu.r2974.wikitext`.
//! TypeScript reference: `src/core/roles/fanggu/role.ts`.
//!
//! The jump is a one-shot: the `fangguJumped` marker stays set for the rest of
//! the game, so a later Outsider attack kills normally. If the chosen Outsider
//! would not die (impaired Demon, protection, an earlier jump), the attack
//! resolves like any other Demon attack and nobody changes character.

use grimoria_wire::{Value, Wtf16};

use crate::kernel::ExecutionContext;
use crate::state::State;

use super::{death, model, roles};

/// The game-scoped ONCE reminder. Set by the first successful jump and never
/// cleared until a fresh deal replaces the state.
pub fn jumped(state: &State) -> bool {
    model::boolean(state.value(), "fangguJumped").unwrap_or(false)
}

fn mark_jumped(state: &mut State) {
    model::with_state_object(state, |root| {
        model::set(root, "fangguJumped", Value::Bool(true));
    });
}

fn fool_would_survive(state: &State, target: &Wtf16) -> bool {
    model::player_role(state, target).as_deref() == Some("fool")
        && !model::used_flag(state, target, "fool")
}

fn is_outsider(state: &State, target: &Wtf16) -> bool {
    model::player_role(state, target)
        .as_deref()
        .and_then(crate::registry::team_of)
        == Some(roles::Team::Outsider)
}

/// Resolves the Fang Gu's attack. An Outsider that would die on a first jump
/// is replaced instead: the chosen player becomes an evil Fang Gu and the old
/// Demon dies. Every other attack goes through the normal Demon path.
pub fn resolve(
    state: &mut State,
    context: &mut ExecutionContext,
    attacker: &Wtf16,
    target: &Wtf16,
) -> death::Attack {
    let at = crate::effects::state_at(state);
    if jumped(state)
        || !is_outsider(state, target)
        || !model::is_alive(state, target)
        || crate::effects::is_impaired(state, attacker, at)
        || death::attack_prevented(state, target, at)
        || fool_would_survive(state, target)
    {
        return death::resolve_attack(state, context, attacker, target, None);
    }
    let living_before = model::living_ids(state).len();
    if !model::replace_role(state, target, "fanggu") {
        return death::resolve_attack(state, context, attacker, target, None);
    }
    mark_jumped(state);
    let number = model::night_number(state).max(1);
    let Some(death) = death::kill_with(state, context, attacker, "fanggu", "night", number, true)
    else {
        return death::Attack::NoDeath("Смерти нет.".to_string());
    };
    death::Attack::Death {
        player_id: attacker.clone(),
        death,
        inheritance: death::Inheritance::None,
        redirected: false,
        was_demon: true,
        living_before,
    }
}

#[cfg(test)]
mod tests {
    use crate::kernel::ExecutionContext;
    use crate::state::State;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{StepProblem, complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;
    use grimoria_wire::{Value, Wtf16};

    const ROLES: [&str; 5] = ["fanggu", "klutz", "moonchild", "chef", "empath"];

    fn id(raw: &str) -> Wtf16 {
        Wtf16::from_utf8(raw)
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

    fn fanggu_night() -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        let assign = |state: &mut State, seat: &str, role: &str, team: &str| {
            model::with_player(state, &id(seat), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "fanggu", "evil");
        assign(&mut state, "2", "klutz", "good");
        assign(&mut state, "3", "moonchild", "good");
        assign(&mut state, "4", "chef", "good");
        assign(&mut state, "5", "empath", "good");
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
            set(root, "fangguJumped", Value::Bool(false));
        });
        model::set_text(&mut state, "phase", "night");
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn advance_to(state: &mut State, context: &mut ExecutionContext, night: u32) {
        model::with_state_object(state, |root| {
            let current = model::field_mut(root, "night").unwrap();
            set(current, "number", Value::Number(f64::from(night)));
            set(current, "queue", Value::Array(Vec::new()));
            model::remove(current, "blocked");
            model::remove(current, "woke");
            if let Some(day) = model::field_mut(root, "day") {
                set(day, "number", Value::Number(f64::from(night)));
            }
        });
        start_night(state, context).unwrap();
    }

    fn fanggu_step(state: &State) -> Value {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "fanggu"))
            .expect("the Fang Gu wakes")
    }

    fn complete(
        state: &mut State,
        context: &mut ExecutionContext,
        target: &str,
    ) -> Result<Value, StepProblem> {
        let key = model::string(&fanggu_step(state), "key")
            .unwrap()
            .to_utf8()
            .unwrap();
        let options = object(vec![
            ("targetIds", Value::Array(vec![text_value(target)])),
            ("deathIds", Value::Array(vec![text_value(target)])),
        ]);
        let step = complete_step(state, context, &key, &options)?;
        // TS completeNightStep marks the death through recordSvOutcome.
        super::super::outcomes::record_sv_outcome(state, context, &key, &options).map_err(
            |problem| StepProblem::Rejected {
                error_code: problem.error_code,
                reason: problem.reason,
            },
        )?;
        Ok(step)
    }

    fn death_ids(state: &State) -> Vec<String> {
        model::array(state.value(), "deaths")
            .iter()
            .filter_map(|death| model::string(death, "playerId"))
            .filter_map(|value| value.to_utf8().ok())
            .collect()
    }

    #[test]
    fn the_first_outsider_killed_becomes_an_evil_fang_gu_and_the_old_demon_dies() {
        let (mut state, mut context) = fanggu_night();

        complete(&mut state, &mut context, "2").unwrap();

        assert_eq!(
            model::player_role(&state, &id("2")).as_deref(),
            Some("fanggu")
        );
        assert_eq!(model::alignment_of_player(&state, &id("2")), Some("evil"));
        assert!(model::is_alive(&state, &id("2")), "the Outsider survives");
        assert!(!model::is_alive(&state, &id("1")), "the old Demon dies");
        assert_eq!(death_ids(&state), ["1"]);
        assert!(super::jumped(&state), "the ONCE reminder is set");
        let changed_from = model::player(&state, &id("2"))
            .and_then(|player| model::string(player, "changedFrom"))
            .and_then(|value| value.to_utf8().ok());
        assert_eq!(changed_from.as_deref(), Some("klutz"));
    }

    #[test]
    fn a_second_outsider_kill_dies_normally() {
        let (mut state, mut context) = fanggu_night();
        complete(&mut state, &mut context, "2").unwrap();
        advance_to(&mut state, &mut context, 3);

        complete(&mut state, &mut context, "3").unwrap();

        assert!(
            !model::is_alive(&state, &id("3")),
            "the second Outsider dies"
        );
        assert!(model::is_alive(&state, &id("2")), "the new Fang Gu lives");
        assert_eq!(
            model::player_role(&state, &id("2")).as_deref(),
            Some("fanggu")
        );
        assert!(super::jumped(&state));
    }

    #[test]
    fn a_non_outsider_kill_is_a_normal_death() {
        let (mut state, mut context) = fanggu_night();

        complete(&mut state, &mut context, "4").unwrap();

        assert!(!model::is_alive(&state, &id("4")), "the Townsfolk dies");
        assert!(model::is_alive(&state, &id("1")), "the Fang Gu lives");
        assert_eq!(
            model::player_role(&state, &id("1")).as_deref(),
            Some("fanggu")
        );
        assert!(!super::jumped(&state), "nothing jumped");
    }

    #[test]
    fn the_setup_adds_one_outsider() {
        let base = crate::tb::roles::composition_for(8, &[]).unwrap();
        let fanggu = crate::tb::roles::composition_for(8, &["fanggu".to_string()]).unwrap();
        assert_eq!(base, [5, 1, 1, 1]);
        assert_eq!(fanggu, [4, 2, 1, 1]);
    }
    #[test]
    fn the_fool_survives_the_first_attack_and_blocks_the_jump() {
        let (mut state, mut context) = fanggu_night();
        model::with_player(&mut state, &id("2"), |player| {
            set(player, "roleId", text_value("fool"));
            set(player, "team", text_value("good"));
        });

        complete(&mut state, &mut context, "2").expect("the step completes");

        assert!(model::is_alive(&state, &id("2")), "the Fool survives once");
        assert!(model::is_alive(&state, &id("1")), "no jump happened");
        assert_eq!(model::boolean(state.value(), "fangguJumped"), Some(false));
        assert_eq!(
            model::player_role(&state, &id("2")).as_deref(),
            Some("fool")
        );
    }
}
