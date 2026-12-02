//! The Mutant (Sects & Violets, carried by the edition-neutral team model).
//!
//! Pinned source: `docs/official/wiki/Mutant.r1755.wikitext`.
//! TypeScript reference: `reconcileMutantMadness` and `applyMadnessPenalty` in
//! `src/core/engine/sv.ts`.
//!
//! "If you are 'mad' about being an Outsider, you might be executed."
//!
//! The Mutant holds one standing madness requirement for as long as they are
//! the living Mutant. The requirement is the kernel's `madness` effect with
//! the Mutant as both source and target, and the `Outsider` sentinel as the
//! character they must be mad about. Whether the player was actually mad and
//! whether to execute are Storyteller decisions; this module only stores the
//! requirement and gates the execution on it.

use grimoria_wire::{Value, Wtf16};

use crate::effects;
use crate::kernel::ExecutionContext;
use crate::state::State;

use super::day::{self, DayProblem};
use super::model;

pub const ROLE: &str = "mutant";

/// The character sentinel for the Mutant's "mad about being an Outsider"
/// requirement. It is not a script character, so no seat can match it.
pub const OUTSIDER: &str = "outsider";

/// The Storyteller may execute a mad Mutant.
pub const ERROR_NOT_MAD: &str = "error.mutant-not-mad";

/// Whether this player is currently mad about being an Outsider.
pub fn is_mad(state: &State, actor: &Wtf16) -> bool {
    effects::is_mad_about(
        state,
        actor,
        &Wtf16::from_utf8(OUTSIDER),
        effects::state_at(state),
    )
}

/// Marks the living Mutant's standing madness for the current day.
///
/// The token is reused rather than duplicated, so calling this on every day
/// reconciliation keeps one requirement per Mutant. A dead or changed holder
/// gets no token; the kernel already treats a dead source as inactive.
pub fn mark_mad(state: &mut State, actor: &Wtf16) -> Option<Value> {
    if model::player_role(state, actor).as_deref() != Some(ROLE) || !model::is_alive(state, actor) {
        return None;
    }
    let outsider = Wtf16::from_utf8(OUTSIDER);
    let day = model::day_number(state);
    let existing = model::array(state.value(), "effects")
        .iter()
        .find(|effect| {
            model::string_eq(effect, "kind", "madness")
                && model::string(effect, "targetId").as_ref() == Some(actor)
                && model::string(effect, "characterId").as_ref() == Some(&outsider)
        })
        .cloned();
    let mut effect = existing.unwrap_or_else(|| {
        effects::add_player_effect(
            state,
            "madness",
            actor,
            actor,
            effects::state_at(state),
            None,
        )
    });
    model::set(&mut effect, "characterId", Value::String(outsider));
    model::set(&mut effect, "day", Value::Number(f64::from(day)));
    let id = model::string(&effect, "id").unwrap_or_default();
    model::with_state_object(state, |root| {
        if let Some(Value::Array(effects)) = model::field_mut(root, "effects")
            && let Some(stored) = effects
                .iter_mut()
                .find(|stored| model::string(stored, "id").as_ref() == Some(&id))
        {
            *stored = effect;
        }
    });
    model::array(state.value(), "effects")
        .iter()
        .find(|stored| model::string(stored, "id").as_ref() == Some(&id))
        .cloned()
}

/// The Storyteller's madness execution: a no-nomination execution through the
/// shared pipeline, allowed only while the living Mutant is mad.
pub fn execute(
    state: &mut State,
    context: &mut ExecutionContext,
    player_id: &Wtf16,
) -> Result<Value, DayProblem> {
    if model::player_role(state, player_id).as_deref() != Some(ROLE) || !is_mad(state, player_id) {
        return Err(DayProblem {
            error_code: ERROR_NOT_MAD,
            reason: "Mutant не безумен из-за того, что он Outsider: казнь невозможна.".into(),
        });
    }
    day::execute_by_decision(state, context, player_id, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tb::model::{self, object, text_value};
    use crate::tb::setup::tests_support::game;

    fn w(text: &str) -> Wtf16 {
        Wtf16::from_utf8(text)
    }

    fn mutant_day() -> (State, ExecutionContext) {
        let mut state = game(5, &["mutant", "chef", "empath", "poisoner", "imp"]);
        for (id, role) in [("1", "mutant"), ("2", "chef"), ("3", "empath")] {
            model::with_player(&mut state, &w(id), |player| {
                model::set(player, "roleId", text_value(role));
                model::set(player, "team", text_value("good"));
            });
        }
        for (id, role) in [("4", "poisoner"), ("5", "imp")] {
            model::with_player(&mut state, &w(id), |player| {
                model::set(player, "roleId", text_value(role));
                model::set(player, "team", text_value("evil"));
            });
        }
        model::set_text(&mut state, "phase", "day");
        model::with_state_object(&mut state, |root| {
            model::set(
                root,
                "day",
                object(vec![
                    ("number", Value::Number(1.0)),
                    ("open", Value::Bool(false)),
                    ("ended", Value::Bool(false)),
                    ("nominations", Value::Array(Vec::new())),
                ]),
            );
        });
        let context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-12-02T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        (state, context)
    }

    #[test]
    fn the_mutant_is_marked_mad_about_being_an_outsider() {
        let (mut state, _) = mutant_day();
        let effect = mark_mad(&mut state, &w("1")).expect("the living Mutant is marked");
        assert!(is_mad(&state, &w("1")));
        assert_eq!(model::string(&effect, "kind"), Some(w("madness")));
        assert_eq!(model::string(&effect, "sourceId"), Some(w("1")));
        assert_eq!(model::string(&effect, "targetId"), Some(w("1")));
        assert_eq!(model::string(&effect, "characterId"), Some(w(OUTSIDER)));
        assert_eq!(model::integer(&effect, "day"), Some(1));

        mark_mad(&mut state, &w("1")).expect("the mark is reused");
        assert_eq!(
            model::array(state.value(), "effects").len(),
            1,
            "one standing requirement per Mutant"
        );
    }

    #[test]
    fn the_storyteller_may_execute_a_mad_mutant() {
        let (mut state, mut context) = mutant_day();
        mark_mad(&mut state, &w("1")).unwrap();
        execute(&mut state, &mut context, &w("1")).expect("the madness execution is allowed");
        assert!(!model::is_alive(&state, &w("1")));
        let execution = model::get(state.value(), "day")
            .and_then(|day| model::get(day, "execution"))
            .expect("the shared pipeline records the day's execution");
        assert_eq!(model::string(execution, "cause"), Some(w("vote")));
    }

    #[test]
    fn a_mutant_without_madness_is_not_executed() {
        let (mut state, mut context) = mutant_day();
        let result = execute(&mut state, &mut context, &w("1"));
        assert!(result.is_err(), "the execution needs an active madness");
        assert!(model::is_alive(&state, &w("1")));
        assert!(
            model::get(state.value(), "day")
                .and_then(|day| model::get(day, "execution"))
                .is_none(),
            "no execution is recorded"
        );
    }
}
