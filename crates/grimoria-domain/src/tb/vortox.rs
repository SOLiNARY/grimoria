//! The Vortox (`r3017`): each night except the first, choose a player who
//! dies. While a living, unimpaired Vortox is in play, Townsfolk abilities
//! yield false information, and each day with no execution ends in an evil
//! win.
//!
//! Pinned source: `docs/official/wiki/Vortox.r3017.wikitext`.
//! TypeScript reference: `src/core/roles/vortox/role.ts`.
//!
//! The false-information gate is [`crate::effects::information_must_be_false`];
//! every Townsfolk information role already consults it. This module owns the
//! Vortox-only predicates that the night and day kernels call.

use crate::effects;
use crate::state::State;

/// The step note a completed Vortox kill carries. The generic Demon-kill text
/// ("Died: {name}.") applies, so the shared key is reused unchanged.
pub const NOTE_KEY: &str = "note.impKilled";

/// The winning team when a day ends without an execution.
pub const WINNER: &str = "evil";

/// Whether a living, unimpaired Vortox is in play. A drunk or poisoned Vortox
/// has no ability, so it neither falsifies information nor wins the game.
pub fn alive(state: &State) -> bool {
    effects::information_must_be_false(state)
}

#[cfg(test)]
mod tests {
    use super::WINNER;
    use crate::effects::{self, AtPhase, DeadAt};
    use crate::kernel::ExecutionContext;
    use crate::state::State;
    use crate::tb::day;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;
    use grimoria_wire::{Value, Wtf16};

    const ROLES: [&str; 5] = ["vortox", "clockmaker", "dreamer", "oracle", "sage"];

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

    fn assign(state: &mut State, seat: &str, role: &str, team: &str) {
        model::with_player(state, &id(seat), |player| {
            set(player, "roleId", text_value(role));
            set(player, "team", text_value(team));
            set(player, "name", text_value(seat));
        });
    }

    fn base() -> State {
        let mut state = game(5, &ROLES);
        assign(&mut state, "1", "vortox", "evil");
        assign(&mut state, "2", "clockmaker", "good");
        assign(&mut state, "3", "dreamer", "good");
        assign(&mut state, "4", "oracle", "good");
        assign(&mut state, "5", "sage", "good");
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
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        state
    }

    fn night(night: u32) -> (State, ExecutionContext) {
        let mut state = base();
        model::with_state_object(&mut state, |root| {
            set(
                root,
                "night",
                object(vec![
                    ("number", Value::Number(f64::from(night))),
                    ("queue", Value::Array(Vec::new())),
                ]),
            );
            set(
                root,
                "day",
                object(vec![
                    ("number", Value::Number(f64::from(night))),
                    ("morning", Value::Array(Vec::new())),
                    ("nominations", Value::Array(Vec::new())),
                    ("activeNominationId", Value::Null),
                    ("execution", Value::Null),
                    ("ended", Value::Bool(false)),
                    ("open", Value::Bool(true)),
                ]),
            );
        });
        model::set_text(&mut state, "phase", "night");
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn day_state() -> (State, ExecutionContext) {
        let mut state = base();
        model::with_state_object(&mut state, |root| {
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
        });
        model::set_text(&mut state, "phase", "day");
        let context = context(&state);
        (state, context)
    }

    fn vortox_step(state: &State) -> Value {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "vortox"))
            .expect("the Vortox wakes")
    }

    fn complete(state: &mut State, context: &mut ExecutionContext, target: &str) -> Value {
        let key = model::string(&vortox_step(state), "key")
            .unwrap()
            .to_utf8()
            .unwrap();
        let options = object(vec![
            ("targetIds", Value::Array(vec![text_value(target)])),
            ("deathIds", Value::Array(vec![text_value(target)])),
        ]);
        let completed = complete_step(state, context, &key, &options).unwrap();
        // TS completeNightStep records the marked death after the step.
        super::super::outcomes::record_sv_outcome(state, context, &key, &options).unwrap();
        completed
    }

    fn note_key(step: &Value) -> String {
        model::string(step, "noteKey")
            .and_then(|key| key.to_utf8().ok())
            .unwrap_or_default()
    }

    fn winner(state: &State) -> Option<Value> {
        model::get(state.value(), "winner")
            .cloned()
            .filter(|winner| !matches!(winner, Value::Null))
    }

    #[test]
    fn the_chosen_player_dies() {
        let (mut state, mut context) = night(2);

        complete(&mut state, &mut context, "2");

        assert!(!model::is_alive(&state, &id("2")));
        let deaths = model::array(state.value(), "deaths");
        assert_eq!(deaths.len(), 1);
        assert_eq!(
            model::string(&deaths[0], "playerId").and_then(|value| value.to_utf8().ok()),
            Some("2".to_string())
        );
    }

    #[test]
    fn the_kill_note_names_the_victim() {
        let (mut state, mut context) = night(2);

        let completed = complete(&mut state, &mut context, "2");

        // TS keeps the default information note; the kill lives in the death.
        assert_eq!(note_key(&completed), "note.finished");
        let deaths = model::array(state.value(), "deaths");
        assert_eq!(
            model::string(&deaths[0], "ability").and_then(|value| value.to_utf8().ok()),
            Some("vortox".to_string())
        );
        assert_eq!(
            model::string(&deaths[0], "playerId").and_then(|value| value.to_utf8().ok()),
            Some("2".to_string())
        );
    }

    #[test]
    fn the_vortox_does_not_wake_on_the_first_night() {
        let (state, _) = night(1);

        assert!(
            night_queue(&state)
                .iter()
                .all(|step| !model::string_eq(step, "roleId", "vortox")),
            "the first night is excluded"
        );
    }

    #[test]
    fn no_execution_hands_evil_the_win() {
        let (mut state, mut context) = day_state();

        day::end_day(&mut state, &mut context).unwrap();

        let winner = winner(&state).expect("the game ends");
        assert_eq!(
            model::string(&winner, "team").and_then(|value| value.to_utf8().ok()),
            Some(WINNER.to_string())
        );
        assert_eq!(
            model::string(&winner, "reason").and_then(|value| value.to_utf8().ok()),
            Some("vortox".to_string())
        );
        assert_eq!(model::phase(&state), "over");
    }

    #[test]
    fn an_execution_prevents_the_vortox_win() {
        let (mut state, mut context) = day_state();
        model::with_state_object(&mut state, |root| {
            set(
                root,
                "day",
                object(vec![
                    ("number", Value::Number(2.0)),
                    ("morning", Value::Array(Vec::new())),
                    ("nominations", Value::Array(Vec::new())),
                    ("activeNominationId", Value::Null),
                    (
                        "execution",
                        object(vec![
                            ("playerId", text_value("3")),
                            ("cause", text_value("vote")),
                            ("deathId", Value::Null),
                            ("survived", Value::Bool(true)),
                        ]),
                    ),
                    ("ended", Value::Bool(false)),
                    ("open", Value::Bool(true)),
                ]),
            );
        });

        day::end_day(&mut state, &mut context).unwrap();

        assert!(winner(&state).is_none(), "no Vortox win after an execution");
        assert_eq!(model::phase(&state), "night");
    }

    #[test]
    fn a_living_unimpaired_vortox_forces_false_information() {
        let (mut state, _) = day_state();
        assert!(effects::information_must_be_false(&state));

        let at = DeadAt {
            phase: AtPhase::Night,
            number: 2,
        };
        effects::add_player_effect(&mut state, "poison", &id("2"), &id("1"), at, None);
        assert!(
            !effects::information_must_be_false(&state),
            "a poisoned Vortox has no ability"
        );

        let (mut state, _) = day_state();
        model::with_player(&mut state, &id("1"), |player| {
            set(player, "alive", Value::Bool(false));
        });
        assert!(
            !effects::information_must_be_false(&state),
            "a dead Vortox has no ability"
        );
    }
}
