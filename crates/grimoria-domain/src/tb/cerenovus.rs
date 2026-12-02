//! The Cerenovus (`r3048`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Cerenovus.r3048.wikitext`.
//! TypeScript reference: `src/core/roles/cerenovus/role.ts`.
//!
//! "Each night, choose a player & a good character: they are 'mad' they are
//! this character tomorrow, or might be executed."
//!
//! The host names one player and one Townsfolk or Outsider of the script. A
//! sober, healthy Cerenovus makes the player mad about that character through
//! the following day and night, until the next dawn. The Storyteller decides
//! whether the player was mad enough and may execute them through the normal
//! execution path; the token itself never executes anybody.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{self, DeadAt};
use crate::state::State;

use super::model::{self, object};

/// The step note key shared with the pinned text (`note.madness`).
pub const NOTE_KEY: &str = "note.madness";

/// Adds the madness token for one Cerenovus choice.
///
/// Returns `false` when the Cerenovus is drunk or poisoned: a failed ability
/// makes nobody mad. The host has already rejected a character that is not a
/// good character of the script.
pub fn resolve(state: &mut State, actor: &Wtf16, target: &Wtf16, character: &str) -> bool {
    let at = effects::state_at(state);
    if effects::is_impaired(state, actor, at) {
        return false;
    }
    let expires = DeadAt {
        phase: crate::effects::AtPhase::Day,
        number: at.number + 1,
    };
    let mut effect = effects::add_player_effect(state, "madness", actor, target, at, Some(expires));
    let character_value = Wtf16::from_utf8(character);
    model::set(
        &mut effect,
        "characterId",
        Value::String(character_value.clone()),
    );
    // `add_player_effect` stores a copy, so write the character on the stored
    // record too (`add_permanent_poison` follows the same pattern).
    let id = model::string(&effect, "id");
    model::with_state_object(state, |root| {
        if let Some(effects) = model::array_mut(root, "effects")
            && let Some(stored) = effects
                .iter_mut()
                .find(|stored| model::string(stored, "id") == id)
        {
            model::set(stored, "characterId", Value::String(character_value));
        }
    });
    true
}

/// The completed step's note, its locale key and its variables.
pub fn note(
    state: &State,
    target: &Wtf16,
    character: &str,
) -> (Option<&'static str>, String, Value) {
    let label = crate::registry::character(character)
        .map_or_else(|| character.to_string(), |role| role.name.to_string());
    (
        Some(NOTE_KEY),
        format!(
            "{} должен быть «помешан» на роли {label} до следующего рассвета.",
            model::name_of(state, target)
        ),
        object(vec![
            ("name", Value::String(model::name_value(state, target))),
            ("role", model::text_value(character)),
        ]),
    )
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::effects::{AtPhase, DeadAt};
    use crate::kernel::ExecutionContext;
    use crate::tb::model::{self, object, text_value};
    use crate::tb::night::{StepProblem, build_queue, complete_step, night_queue};
    use crate::tb::setup::tests_support::game;

    const SCRIPT: [&str; 6] = ["cerenovus", "imp", "chef", "artist", "sage", "oracle"];
    const ROLES: [(&str, &str); 5] = [
        ("1", "cerenovus"),
        ("2", "chef"),
        ("3", "artist"),
        ("4", "sage"),
        ("5", "imp"),
    ];

    fn w(text: &str) -> Wtf16 {
        Wtf16::from_utf8(text)
    }

    fn at(phase: AtPhase, number: u32) -> DeadAt {
        DeadAt { phase, number }
    }

    fn night_state(night: u32) -> (State, ExecutionContext) {
        let mut state = game(5, &["cerenovus", "imp", "chef", "artist", "sage"]);
        model::with_state_object(&mut state, |root| {
            model::set(
                root,
                "script",
                object(vec![(
                    "roles",
                    Value::Array(SCRIPT.iter().map(|role| text_value(role)).collect()),
                )]),
            );
        });
        for (index, (id, role)) in ROLES.iter().enumerate() {
            let team = if crate::registry::character(role)
                .is_some_and(|character| character.team == crate::registry::Team::Demon)
                || *role == "cerenovus"
            {
                "evil"
            } else {
                "good"
            };
            model::with_player(&mut state, &w(id), |player| {
                model::set(player, "name", text_value(&format!("P{}", index + 1)));
                model::set(player, "roleId", text_value(role));
                model::set(player, "shownRoleId", text_value(role));
                model::set(player, "team", text_value(team));
            });
        }
        model::set_text(&mut state, "phase", "night");
        model::with_state_object(&mut state, |root| {
            model::set(
                root,
                "night",
                object(vec![
                    ("number", Value::Number(f64::from(night))),
                    ("queue", Value::Array(Vec::new())),
                    ("blocked", Value::Array(Vec::new())),
                    ("woke", Value::Array(Vec::new())),
                ]),
            );
        });
        renight(&mut state, night);
        let context = ExecutionContext::new(
            w("cmd"),
            w("2026-12-02T00:00:00.000Z"),
            w(crate::rulesets::FROZEN_DEFINITION),
            &w("fp"),
            &state,
        );
        (state, context)
    }

    fn renight(state: &mut State, night: u32) {
        model::with_state_object(state, |root| {
            if let Some(value) = model::field_mut(root, "night") {
                model::set(value, "number", Value::Number(f64::from(night)));
                model::set(value, "queue", Value::Array(Vec::new()));
            }
        });
        let queue = build_queue(state);
        model::with_state_object(state, |root| {
            if let Some(value) = model::field_mut(root, "night") {
                model::set(value, "queue", Value::Array(queue));
            }
        });
    }

    fn key(state: &State) -> String {
        night_queue(state)
            .iter()
            .find(|step| model::string_eq(step, "roleId", "cerenovus"))
            .and_then(|step| model::string(step, "key"))
            .and_then(|key| key.to_utf8().ok())
            .expect("the Cerenovus wakes")
    }

    fn answer(target: &str, character: &str) -> Value {
        object(vec![
            ("targetIds", Value::Array(vec![text_value(target)])),
            (
                "given",
                object(vec![("chosenRoleId", text_value(character))]),
            ),
        ])
    }

    #[test]
    fn the_madness_lasts_until_the_next_dawn() {
        let (mut state, mut context) = night_state(2);
        let key = key(&state);
        complete_step(&mut state, &mut context, &key, &answer("2", "artist")).unwrap();

        assert!(effects::is_mad_about(
            &state,
            &w("2"),
            &w("artist"),
            at(AtPhase::Night, 2)
        ));
        assert!(effects::is_mad_about(
            &state,
            &w("2"),
            &w("artist"),
            at(AtPhase::Day, 2)
        ));
        assert!(effects::is_mad_about(
            &state,
            &w("2"),
            &w("artist"),
            at(AtPhase::Night, 3)
        ));
        assert!(!effects::is_mad_about(
            &state,
            &w("2"),
            &w("artist"),
            at(AtPhase::Day, 3)
        ));
        assert!(!effects::is_mad_about(
            &state,
            &w("2"),
            &w("sage"),
            at(AtPhase::Day, 2)
        ));
    }

    #[test]
    fn a_second_night_makes_a_new_choice() {
        let (mut state, mut context) = night_state(2);
        let first = key(&state);
        complete_step(&mut state, &mut context, &first, &answer("2", "artist")).unwrap();

        renight(&mut state, 3);
        let second = key(&state);
        complete_step(&mut state, &mut context, &second, &answer("4", "sage")).unwrap();

        assert!(effects::is_mad_about(
            &state,
            &w("4"),
            &w("sage"),
            at(AtPhase::Day, 3)
        ));
        assert!(!effects::is_mad_about(
            &state,
            &w("4"),
            &w("artist"),
            at(AtPhase::Day, 3)
        ));
        assert_eq!(
            model::array(state.value(), "effects")
                .iter()
                .filter(|effect| model::string_eq(effect, "kind", "madness"))
                .count(),
            2,
            "each night's choice is its own token"
        );
    }

    #[test]
    fn a_drunk_or_poisoned_cerenovus_makes_nobody_mad() {
        let (mut state, mut context) = night_state(2);
        let actor = w("1");
        effects::add_player_effect(
            &mut state,
            "poison",
            &w("5"),
            &actor,
            at(AtPhase::Night, 2),
            Some(at(AtPhase::Night, 3)),
        );
        let key = key(&state);
        let completed =
            complete_step(&mut state, &mut context, &key, &answer("2", "artist")).unwrap();

        assert!(!effects::is_mad_about(
            &state,
            &w("2"),
            &w("artist"),
            at(AtPhase::Day, 2)
        ));
        assert_eq!(
            model::string(&completed, "noteKey").and_then(|value| value.to_utf8().ok()),
            Some("note.abilityFailed".to_string()),
            "the impaired step warns instead of silently finishing"
        );
        assert_eq!(
            model::array(state.value(), "effects")
                .iter()
                .filter(|effect| model::string_eq(effect, "kind", "madness"))
                .count(),
            0
        );
    }

    #[test]
    fn the_note_names_the_player_and_the_character() {
        let (mut state, mut context) = night_state(2);
        let key = key(&state);
        let completed =
            complete_step(&mut state, &mut context, &key, &answer("2", "artist")).unwrap();

        assert_eq!(
            model::string(&completed, "noteKey").and_then(|value| value.to_utf8().ok()),
            Some(NOTE_KEY.to_string())
        );
        let note = model::string(&completed, "note")
            .and_then(|value| value.to_utf8().ok())
            .unwrap_or_default();
        assert!(note.contains("P2"), "{note}");
        assert!(note.contains("Artist"), "{note}");
        let vars = model::get(&completed, "noteVars").expect("the note variables");
        assert_eq!(
            model::string(vars, "name").and_then(|value| value.to_utf8().ok()),
            Some("P2".to_string())
        );
        assert_eq!(
            model::string(vars, "role").and_then(|value| value.to_utf8().ok()),
            Some("artist".to_string())
        );
    }

    #[test]
    fn an_evil_character_is_refused() {
        let (mut state, mut context) = night_state(2);
        let key = key(&state);
        match complete_step(&mut state, &mut context, &key, &answer("2", "imp")) {
            Err(StepProblem::Rejected { error_code, .. }) => assert_eq!(error_code, "error.2"),
            other => panic!("unexpected {other:?}"),
        }
        assert!(model::array(state.value(), "effects").is_empty());
    }
    #[test]
    fn the_old_ruleset_keeps_the_silent_finish() {
        let (mut state, mut context) = night_state(2);
        context.ruleset =
            crate::rulesets::RulesetVersion::parse(crate::rulesets::STEP_CHOICE_LOG).unwrap();
        effects::add_player_effect(
            &mut state,
            "poison",
            &w("5"),
            &w("1"),
            at(AtPhase::Night, 2),
            Some(at(AtPhase::Night, 3)),
        );
        let key = key(&state);
        let completed =
            complete_step(&mut state, &mut context, &key, &answer("2", "artist")).unwrap();

        assert_eq!(
            model::string(&completed, "noteKey").and_then(|value| value.to_utf8().ok()),
            Some("note.finished".to_string())
        );
    }
}
