//! The Witch (Sects & Violets, `r2682`).
//!
//! Pinned source: `docs/official/wiki/Witch.r2682.wikitext`.
//! TypeScript reference: `src/core/roles/witch/role.ts`.
//!
//! "Each night, choose a player: if they nominate tomorrow, they die. If just
//! 3 players live, you lose this ability."
//!
//! The choice is a `witch` effect that lasts until the next nightfall. A cursed
//! seat dies when it nominates, but the nomination still stands. The effect is
//! spent when it fires, and a fresh curse replaces the previous one. With three
//! or fewer players alive the Witch neither wakes nor curses.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{self, AtPhase, DeadAt};
use crate::kernel::ExecutionContext;
use crate::state::State;

use super::model;

/// The step note key shared with the pinned text (`note.sv.witch`).
pub const NOTE_KEY: &str = "note.sv.witch";
/// The note when the Witch has lost the ability at three alive players.
pub const INACTIVE_KEY: &str = "note.sv.witchInactive";

/// Places this night's curse, replacing any earlier curse from the same Witch.
pub fn curse(state: &mut State, actor: &Wtf16, target: &Wtf16) {
    if effects::is_impaired(state, actor, effects::state_at(state)) {
        return;
    }
    if model::living_ids(state).len() <= 3 {
        return;
    }
    let start = effects::state_at(state);
    deactivate(state, actor);
    effects::add_player_effect(
        state,
        "witch",
        actor,
        target,
        start,
        Some(DeadAt {
            phase: AtPhase::Night,
            number: model::night_number(state).max(1) + 1,
        }),
    );
}

/// The active curse on one seat, if the Witch is still allowed to curse.
pub fn active_curse(state: &State, target: &Wtf16) -> Option<effects::EffectRecord> {
    if model::living_ids(state).len() <= 3 {
        return None;
    }
    effects::active_effects(state, Some("witch"), effects::state_at(state))
        .into_iter()
        .find(|effect| effect.target_id.as_ref() == Some(target))
}

/// Spends the curse when its victim nominates. The death is a day death and
/// never cancels the nomination, so the vote still runs.
pub fn trigger(
    state: &mut State,
    context: &mut ExecutionContext,
    nominator: &Wtf16,
) -> Option<Value> {
    let curse = active_curse(state, nominator)?;
    trigger_effect(state, context, nominator, &curse)
}

/// Spends a curse captured before the nomination resolved, so a Virgin death
/// cannot hide it from the three-alive check.
pub fn trigger_effect(
    state: &mut State,
    context: &mut ExecutionContext,
    nominator: &Wtf16,
    curse: &effects::EffectRecord,
) -> Option<Value> {
    spend(state, &curse.id);
    super::death::kill(
        state,
        context,
        nominator,
        "ability",
        "day",
        model::day_number(state),
    )
}

/// The note the host reads on the Witch's own step.
pub fn note(
    state: &State,
    target: Option<&Wtf16>,
    impaired: bool,
) -> (Option<&'static str>, String, Value) {
    if impaired {
        return (
            Some("note.abilityFailed"),
            "Способность не сработала: игрок отравлен или пьян.".to_string(),
            Value::Null,
        );
    }
    let Some(target) = target else {
        return (
            Some("note.finished"),
            "Шаг выполнен.".to_string(),
            Value::Null,
        );
    };
    if model::living_ids(state).len() <= 3 {
        return (
            Some(INACTIVE_KEY),
            "Способность не действует: в живых трое.".to_string(),
            Value::Null,
        );
    }
    let name = model::name_of(state, target);
    (
        Some(NOTE_KEY),
        format!("Проклят: {name}."),
        model::object(vec![(
            "name",
            Value::String(model::name_value(state, target)),
        )]),
    )
}

fn deactivate(state: &mut State, source: &Wtf16) {
    model::with_state_object(state, |root| {
        if let Some(effects) = model::array_mut(root, "effects") {
            for effect in effects.iter_mut() {
                if model::string_eq(effect, "kind", "witch")
                    && model::string(effect, "sourceId").as_ref() == Some(source)
                {
                    model::set(effect, "active", Value::Bool(false));
                }
            }
        }
    });
}

fn spend(state: &mut State, id: &Wtf16) {
    model::with_state_object(state, |root| {
        if let Some(effects) = model::array_mut(root, "effects")
            && let Some(effect) = effects
                .iter_mut()
                .find(|effect| model::string(effect, "id").as_ref() == Some(id))
        {
            model::set(effect, "active", Value::Bool(false));
        }
    });
}

#[cfg(test)]
mod tests {
    use grimoria_wire::{Value, Wtf16};

    use crate::effects::{self, AtPhase};
    use crate::kernel::ExecutionContext;
    use crate::tb::day::{nominate, nominations};
    use crate::tb::model::{self, object, text_value};
    use crate::tb::night::{build_queue, complete_step};

    use super::*;

    fn w(text: &str) -> Wtf16 {
        Wtf16::from_utf8(text)
    }

    fn state_with(players: &[(&str, &str, bool)]) -> State {
        let mut entries = Vec::new();
        let mut order = Vec::new();
        for (id, role, alive) in players {
            entries.push((
                Wtf16::from_utf8(id),
                object(vec![
                    ("id", text_value(id)),
                    ("name", text_value(id)),
                    ("alive", Value::Bool(*alive)),
                    ("roleId", text_value(role)),
                ]),
            ));
            order.push(Value::String(w(id)));
        }
        let value = object(vec![
            ("v", Value::Number(4.0)),
            ("phase", text_value("night")),
            (
                "night",
                object(vec![
                    ("number", Value::Number(1.0)),
                    ("queue", Value::Array(Vec::new())),
                    ("blocked", Value::Array(Vec::new())),
                    ("woke", Value::Array(Vec::new())),
                ]),
            ),
            ("players", Value::Object(entries)),
            ("order", Value::Array(order)),
            (
                "script",
                object(vec![(
                    "roles",
                    Value::Array(
                        players
                            .iter()
                            .map(|(_, role, _)| text_value(role))
                            .collect(),
                    ),
                )]),
            ),
            ("effects", Value::Array(Vec::new())),
            ("deaths", Value::Array(Vec::new())),
            ("executions", Value::Array(Vec::new())),
            ("log", Value::Array(Vec::new())),
        ]);
        State::parse(&value.to_wire()).unwrap()
    }

    fn night() -> (State, ExecutionContext) {
        let mut state = state_with(&[
            ("1", "witch", true),
            ("2", "clockmaker", true),
            ("3", "dreamer", true),
            ("4", "savant", true),
            ("5", "imp", true),
        ]);
        let queue = build_queue(&state);
        model::with_state_object(&mut state, |root| {
            if let Some(night) = model::field_mut(root, "night") {
                model::set(night, "queue", Value::Array(queue));
            }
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

    fn to_day(state: &mut State, number: u32) {
        model::set_text(state, "phase", "day");
        let day = object(vec![
            ("number", Value::Number(f64::from(number))),
            ("open", Value::Bool(true)),
            ("ended", Value::Bool(false)),
            ("nominations", Value::Array(Vec::new())),
            ("activeNominationId", Value::Null),
        ]);
        model::with_state_object(state, |root| model::set(root, "day", day));
    }

    fn witch_step(state: &State) -> Value {
        build_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "witch"))
            .expect("the Witch wakes tonight")
    }

    fn complete_witch(state: &mut State, context: &mut ExecutionContext, target: &str) -> Value {
        let step = witch_step(state);
        let key = model::string(&step, "key").unwrap();
        complete_step(
            state,
            context,
            &key.to_utf8().unwrap(),
            &object(vec![(
                "targetIds",
                Value::Array(vec![Value::String(w(target))]),
            )]),
        )
        .expect("the step completes")
    }

    fn witch_effects(state: &State) -> Vec<Value> {
        model::array(state.value(), "effects")
            .iter()
            .filter(|effect| model::string_eq(effect, "kind", "witch"))
            .cloned()
            .collect()
    }

    #[test]
    fn the_night_step_curses_the_target_and_publishes_the_note() {
        let (mut state, mut context) = night();
        let completed = complete_witch(&mut state, &mut context, "2");

        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some("note.finished".to_string())
        );
        assert_eq!(
            model::string(&completed, "note").and_then(|note| note.to_utf8().ok()),
            Some("Шаг выполнен.".to_string())
        );
        let effects = witch_effects(&state);
        assert_eq!(effects.len(), 1);
        assert_eq!(
            model::string(&effects[0], "targetId"),
            Some(w("2")),
            "the chosen seat is cursed"
        );
        assert_eq!(
            model::string(&effects[0], "sourceId"),
            Some(w("1")),
            "the Witch is the curse's source"
        );
    }

    #[test]
    fn a_cursed_nominator_dies_and_the_nomination_stands() {
        let (mut state, mut context) = night();
        complete_witch(&mut state, &mut context, "2");
        to_day(&mut state, 1);

        nominate(&mut state, &mut context, &w("2"), &w("3"), &Vec::new())
            .expect("the cursed player may still nominate");

        assert!(
            !model::is_alive(&state, &w("2")),
            "the cursed nominator dies"
        );
        assert_eq!(nominations(&state).len(), 1, "the nomination still counts");
        assert!(
            !witch_effects(&state)
                .iter()
                .any(|effect| model::boolean(effect, "active").unwrap_or(true)),
            "the curse is spent when it fires"
        );
    }

    #[test]
    fn the_curse_expires_after_its_day() {
        let (mut state, mut context) = night();
        complete_witch(&mut state, &mut context, "2");
        to_day(&mut state, 1);
        assert!(active_curse(&state, &w("2")).is_some(), "active on its day");

        to_day(&mut state, 2);
        assert!(
            active_curse(&state, &w("2")).is_none(),
            "the curse lasts one day"
        );
        nominate(&mut state, &mut context, &w("2"), &w("3"), &Vec::new())
            .expect("the former target may nominate freely");
        assert!(model::is_alive(&state, &w("2")));
    }

    #[test]
    fn the_ability_stops_at_three_alive() {
        let mut state = state_with(&[
            ("1", "witch", true),
            ("2", "clockmaker", true),
            ("3", "imp", true),
            ("4", "savant", false),
            ("5", "dreamer", false),
        ]);
        assert!(
            !build_queue(&state)
                .iter()
                .any(|step| model::string_eq(step, "roleId", "witch")),
            "the Witch no longer wakes"
        );

        let at = effects::DeadAt {
            phase: AtPhase::Night,
            number: 1,
        };
        effects::add_player_effect(
            &mut state,
            "witch",
            &w("1"),
            &w("2"),
            at,
            Some(effects::DeadAt {
                phase: AtPhase::Night,
                number: 2,
            }),
        );
        to_day(&mut state, 1);
        let mut context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-12-02T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        nominate(&mut state, &mut context, &w("2"), &w("3"), &Vec::new())
            .expect("the player may nominate");
        assert!(
            model::is_alive(&state, &w("2")),
            "a curse is removed once only three players live"
        );
    }
}
