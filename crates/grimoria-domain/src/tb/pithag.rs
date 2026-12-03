//! The Pit-Hag (`r2998`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Pit-Hag.r2998.wikitext`.
//! TypeScript reference: `src/core/roles/pithag/role.ts`.
//!
//! "Each night*, choose a player & a character they become (if not in play).
//! If a Demon is made, deaths tonight are arbitrary."
//!
//! The character is the host's answer; it must be a character from the script
//! that nobody currently holds. The change never alters alignment, so a good
//! player turned into an evil character stays good (and vice versa). Creating a
//! Demon opens the Storyteller's arbitrary deaths for the night; the created
//! Demon does not also take a normal night turn (the TypeScript engine
//! suppresses that wake).

use grimoria_wire::{Value, Wtf16};

use crate::effects::{is_impaired, state_at};
use crate::state::State;

use super::model::{self, object};
use super::roles::Team;

/// The completed step note key (TypeScript `note.characterBecame`). The
/// informational prompt keeps `note.sv.pithag` as the step given.
pub const NOTE_KEY: &str = "note.characterBecame";
/// The legal no-op when the chosen character is already in play.
pub const IN_PLAY_KEY: &str = "note.pithagInPlay";

/// What the Pit-Hag's choice did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// A drunk or poisoned Pit-Hag changes nobody and allows no death.
    Impaired,
    /// The character is already held by a player: nothing happens.
    InPlay,
    /// The target now has the chosen character with its alignment unchanged.
    Changed { created_demon: bool },
}

/// Converts the chosen player into the chosen character.
///
/// Returns `None` when the character is unknown or the target is not a player;
/// the command path already rejects those earlier.
pub fn resolve(
    state: &mut State,
    actor: &Wtf16,
    target: &Wtf16,
    character: &str,
) -> Option<Outcome> {
    let role = crate::registry::character(character)?;
    model::player(state, target)?;
    if is_impaired(state, actor, state_at(state)) {
        return Some(Outcome::Impaired);
    }
    if character_in_play(state, character) {
        return Some(Outcome::InPlay);
    }
    let alignment = model::alignment_of_player(state, target)?;
    // A created Demon never takes its own wake: its deaths are resolved on
    // the Pit-Hag step (r2998), so the change requeues nothing.
    if !model::replace_role_with(state, target, character, role.team != Team::Demon) {
        return None;
    }
    // A created Demon opens no wake and retires the seat's old step.
    if role.team == Team::Demon {
        super::night::requeue_for_role(state, target, true);
    }
    // `replace_role` takes the registry team; the Pit-Hag leaves the player's
    // alignment alone, so restore what it was before the change.
    model::set_alignment(state, target, alignment);
    Some(Outcome::Changed {
        created_demon: role.team == Team::Demon,
    })
}

/// The completed step's note, its locale key and its variables.
pub fn note(
    state: &State,
    target: &Wtf16,
    character: &str,
    outcome: Outcome,
) -> (Option<&'static str>, String, Value) {
    let label = crate::registry::character(character)
        .map_or_else(|| character.to_string(), |role| role.name.to_string());
    match outcome {
        Outcome::Impaired => (
            Some("note.abilityFailed"),
            "Способность не сработала: Пит-Хаг отравлен или пьян.".to_string(),
            Value::Null,
        ),
        Outcome::InPlay => (
            Some(IN_PLAY_KEY),
            format!("{label} уже в игре: ничего не происходит."),
            object(vec![("role", model::text_value(character))]),
        ),
        Outcome::Changed { created_demon } => {
            let name = model::name_of(state, target);
            let label = super::roles::label_ru(character);
            let mut text = format!("{name} становится: {label}.");
            if created_demon {
                text.push_str(" Смерти этой ночью выбирает ведущий.");
            }
            (
                Some(NOTE_KEY),
                text,
                object(vec![
                    ("name", Value::String(model::name_value(state, target))),
                    ("role", model::text_value(character)),
                ]),
            )
        }
    }
}

fn character_in_play(state: &State, character: &str) -> bool {
    model::ordered(state)
        .into_iter()
        .any(|(_, player)| model::role_of(&player).as_deref() == Some(character))
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::model::{self, text_value};
    use crate::tb::night::{build_queue, complete_step, night_queue};
    use crate::tb::setup::tests_support::game;

    const SCRIPT: [&str; 8] = [
        "pithag",
        "imp",
        "chef",
        "sage",
        "mayor",
        "soldier",
        "fanggu",
        "clockmaker",
    ];

    fn w(text: &str) -> Wtf16 {
        Wtf16::from_utf8(text)
    }

    fn night_state(night: u32) -> (State, ExecutionContext) {
        let mut state = game(5, &["pithag", "imp", "chef", "sage", "mayor"]);
        let script = object(vec![(
            "roles",
            Value::Array(SCRIPT.iter().map(|role| text_value(role)).collect()),
        )]);
        model::with_state_object(&mut state, |root| {
            model::set(root, "script", script);
        });
        for (id, role, team) in [
            ("1", "pithag", "evil"),
            ("2", "imp", "evil"),
            ("3", "chef", "good"),
            ("4", "sage", "good"),
            ("5", "mayor", "good"),
        ] {
            model::with_player(&mut state, &w(id), |player| {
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
        let queue = build_queue(&state);
        model::with_state_object(&mut state, |root| {
            if let Some(night) = model::field_mut(root, "night") {
                model::set(night, "queue", Value::Array(queue));
            }
        });
        let context = ExecutionContext::new(
            w("cmd"),
            w("2026-12-02T00:00:00.000Z"),
            w(crate::rulesets::FROZEN_DEFINITION),
            &w("fp"),
            &state,
        );
        (state, context)
    }

    fn pithag_key(state: &State) -> String {
        night_queue(state)
            .iter()
            .find(|step| model::string_eq(step, "roleId", "pithag"))
            .and_then(|step| model::string(step, "key"))
            .and_then(|key| key.to_utf8().ok())
            .expect("the Pit-Hag wakes")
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

    fn role_of(state: &State, id: &str) -> Option<String> {
        model::player_role(state, &w(id))
    }

    #[test]
    fn a_created_first_night_role_wakes_at_once() {
        let (mut state, mut context) = night_state(2);
        let pit_hag = night_queue(&state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "pithag"))
            .expect("the Pit-Hag wakes on the second night");
        let order = model::number(&pit_hag, "order").expect("the step order");
        let key = pithag_key(&state);

        complete_step(&mut state, &mut context, &key, &answer("3", "clockmaker"))
            .expect("the Pit-Hag completes with a non-Demon character");

        let created = night_queue(&state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "clockmaker"))
            .expect("the created first-night ability wakes");
        assert!(!model::boolean(&created, "done").unwrap_or(false));
        assert!(
            model::number(&created, "order").is_some_and(|created| created > order),
            "the created step follows the Pit-Hag step"
        );
    }

    #[test]
    fn the_pit_hag_does_not_wake_on_the_first_night() {
        let (state, _) = night_state(1);
        assert!(
            night_queue(&state)
                .iter()
                .all(|step| !model::string_eq(step, "roleId", "pithag")),
            "the first night has no Pit-Hag step"
        );
    }

    #[test]
    fn the_chosen_character_replaces_the_players_character() {
        let (mut state, mut context) = night_state(2);
        let key = pithag_key(&state);
        complete_step(&mut state, &mut context, &key, &answer("3", "soldier")).unwrap();

        assert_eq!(role_of(&state, "3").as_deref(), Some("soldier"));
        assert_eq!(
            model::player(&state, &w("3"))
                .and_then(|player| model::string(player, "changedFrom"))
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("chef"),
            "the previous character is recorded"
        );
    }

    #[test]
    fn the_change_keeps_the_players_alignment() {
        let (mut state, mut context) = night_state(2);
        let key = pithag_key(&state);
        complete_step(&mut state, &mut context, &key, &answer("3", "fanggu")).unwrap();

        assert_eq!(role_of(&state, "3").as_deref(), Some("fanggu"));
        assert_eq!(
            model::alignment_of_player(&state, &w("3")),
            Some("good"),
            "a good player turned into a Demon stays good"
        );
    }

    #[test]
    fn an_in_play_character_changes_nothing() {
        let (mut state, mut context) = night_state(2);
        let key = pithag_key(&state);
        let completed = complete_step(&mut state, &mut context, &key, &answer("3", "imp")).unwrap();

        assert_eq!(role_of(&state, "3").as_deref(), Some("chef"));
        assert_eq!(
            model::string(&completed, "noteKey").and_then(|value| value.to_utf8().ok()),
            Some(IN_PLAY_KEY.to_string())
        );
        assert!(
            crate::tb::night::night_queue(&state)
                .iter()
                .all(|step| model::string(step, "actorId").as_ref() != Some(&w("3"))),
            "an in-play answer creates no wake"
        );
    }

    #[test]
    fn an_impaired_pit_hag_creates_no_wake() {
        let (mut state, mut context) = night_state(2);
        let at = crate::effects::state_at(&state);
        crate::effects::add_player_effect(&mut state, "poison", &w("5"), &w("1"), at, None);
        let key = pithag_key(&state);

        complete_step(&mut state, &mut context, &key, &answer("3", "clockmaker"))
            .expect("the step completes without effect");

        assert!(
            crate::tb::night::night_queue(&state)
                .iter()
                .all(|step| model::string(step, "actorId").as_ref() != Some(&w("3"))),
            "an impaired answer creates no wake"
        );
    }

    #[test]
    fn deaths_are_rejected_when_no_demon_is_created() {
        let (mut state, mut context) = night_state(2);
        let key = pithag_key(&state);
        let options = object(vec![
            ("targetIds", Value::Array(vec![text_value("3")])),
            (
                "given",
                object(vec![("chosenRoleId", text_value("soldier"))]),
            ),
            ("deathIds", Value::Array(vec![text_value("5")])),
        ]);
        match complete_step(&mut state, &mut context, &key, &options) {
            Err(crate::tb::night::StepProblem::Rejected { error_code, .. }) => {
                assert_eq!(error_code, "error.51");
            }
            other => panic!("unexpected {other:?}"),
        }
        assert_eq!(role_of(&state, "3").as_deref(), Some("chef"));
        assert!(model::is_alive(&state, &w("5")));
    }

    #[test]
    fn a_created_demon_allows_arbitrary_deaths() {
        let (mut state, mut context) = night_state(2);
        let key = pithag_key(&state);
        let options = object(vec![
            ("targetIds", Value::Array(vec![text_value("3")])),
            (
                "given",
                object(vec![("chosenRoleId", text_value("fanggu"))]),
            ),
            ("deathIds", Value::Array(vec![text_value("5")])),
        ]);
        let step = complete_step(&mut state, &mut context, &key, &options).unwrap();
        // r2998: the created Demon opens the arbitrary deaths; they are
        // recorded on this step's outcome, exactly as the TypeScript engine
        // does, so the journal replay stays byte-identical.
        assert!(model::boolean(&step, "canKill").unwrap_or(false));
        let outcome = super::super::outcomes::record_sv_outcome(
            &mut state,
            &mut context,
            &key,
            &object(vec![("deathIds", Value::Array(vec![text_value("5")]))]),
        )
        .expect("the outcome records the death");
        assert_eq!(model::array(&outcome, "deaths").len(), 1);
        assert!(
            !model::is_alive(&state, &w("5")),
            "the Storyteller's arbitrary death lands"
        );
        let death = model::array(state.value(), "deaths")
            .last()
            .expect("the death is recorded");
        assert_eq!(
            model::string(death, "cause").and_then(|value| value.to_utf8().ok()),
            Some("ability".to_string())
        );
        assert!(
            night_queue(&state)
                .iter()
                .filter(|step| model::string_eq(step, "roleId", "fanggu"))
                .all(|step| model::boolean(step, "done").unwrap_or(false)
                    || model::boolean(step, "skipped").unwrap_or(false)),
            "the created Demon does not take a normal turn tonight"
        );
    }
    #[test]
    fn the_old_ruleset_does_not_requeue_the_created_wake() {
        let (mut state, mut context) = night_state(2);
        context.ruleset =
            crate::rulesets::RulesetVersion::parse(crate::rulesets::STEP_CHOICE_LOG).unwrap();
        let key = pithag_key(&state);

        complete_step(&mut state, &mut context, &key, &answer("3", "clockmaker"))
            .expect("the Pit-Hag completes");

        assert!(
            night_queue(&state)
                .iter()
                .all(|step| !model::string_eq(step, "roleId", "clockmaker")),
            "the old ruleset never queued the created wake"
        );
    }
}
