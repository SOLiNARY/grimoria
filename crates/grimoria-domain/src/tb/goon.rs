//! The Goon (`r2977`): each night the first player whose ability chooses the
//! Goon is drunk until dusk, and the Goon takes that player's alignment. Later
//! choosers that night work normally. The character stays the Goon; only the
//! stored `team` alignment changes.

use grimoria_wire::{Value, Wtf16};

use crate::effects;
use crate::state::State;

use super::model::{self, object, text_value};

/// Roles whose queued targets are Storyteller consequences rather than the
/// player choosing the Goon (`r2977`).
const STORYTELLER_TARGETS: [&str; 4] = ["lunatic", "grandmother", "gossip", "moonchild"];

/// Evidence that this step's chooser triggered the Goon.
pub struct Trigger {
    /// True when the granted drunk is the only thing impairing the chooser, so
    /// the Assassin still resolves its printed effect (`r2977`).
    pub sole_impairment: bool,
}

/// Applies the Goon's trigger when this step's actor is the first player
/// tonight to choose the living, unimpaired Goon. A Courtier chooses the Goon
/// character rather than its seat, and that counts too (`r2977`).
pub fn trigger(
    state: &mut State,
    step: &Value,
    targets: &[Wtf16],
    chose_goon_character: bool,
) -> Option<Trigger> {
    let role = model::string(step, "roleId")?.to_utf8().ok()?;
    if role == "goon" || STORYTELLER_TARGETS.contains(&role.as_str()) {
        return None;
    }
    let actor = model::string(step, "actorId")?;
    let goon = living_goon(state)?;
    if !chose_goon_character && !targets.contains(&goon) {
        return None;
    }
    let at = effects::state_at(state);
    if effects::is_impaired(state, &goon, at) || chosen_this_night(state, at.number) {
        return None;
    }
    let sole_impairment = !effects::is_impaired(state, &actor, at);
    let alignment = model::alignment_of_player(state, &actor)?;
    // Jinx `goon+pithag`: a Goon the Pit-Hag made from an evil player cannot
    // turn good through its own ability.
    let stays_evil = alignment == "good"
        && model::player(state, &goon)
            .and_then(|player| model::get(player, "used"))
            .and_then(|used| model::boolean(used, "goonFromEvil"))
            .unwrap_or(false);
    add_drunk(state, &goon, &actor, at);
    if !stays_evil {
        model::with_player(state, &goon, |player| {
            model::set(player, "team", text_value(alignment));
        });
    }
    Some(Trigger { sole_impairment })
}

/// Hides the Goon's granted drunkenness for one resolution. Used only for the
/// Assassin, whose printed effect still resolves while that drunk is the sole
/// impairment (`r2977`).
pub fn suspend_grant(state: &mut State, actor: &Wtf16) -> Vec<usize> {
    let mut suspended = Vec::new();
    model::with_state_object(state, |root| {
        let Some(effects) = model::array_mut(root, "effects") else {
            return;
        };
        for (index, effect) in effects.iter_mut().enumerate() {
            if model::string_eq(effect, "bmr", "goon")
                && model::string(effect, "targetId").as_ref() == Some(actor)
                && model::boolean(effect, "active").unwrap_or(true)
            {
                model::set(effect, "active", Value::Bool(false));
                suspended.push(index);
            }
        }
    });
    suspended
}

pub fn restore_grant(state: &mut State, suspended: &[usize]) {
    model::with_state_object(state, |root| {
        let Some(effects) = model::array_mut(root, "effects") else {
            return;
        };
        for index in suspended {
            if let Some(effect) = effects.get_mut(*index) {
                model::set(effect, "active", Value::Bool(true));
            }
        }
    });
}

fn living_goon(state: &State) -> Option<Wtf16> {
    model::ordered(state)
        .into_iter()
        .find(|(_, player)| {
            model::role_of(player).as_deref() == Some("goon")
                && model::boolean(player, "alive").unwrap_or(false)
        })
        .map(|(id, _)| id)
}

/// The first-chooser marker: one `bmr: "goon"` effect per night.
fn chosen_this_night(state: &State, night: u32) -> bool {
    model::array(state.value(), "effects").iter().any(|effect| {
        model::string_eq(effect, "bmr", "goon")
            && model::get(effect, "start").is_some_and(|start| {
                model::string_eq(start, "phase", "night")
                    && model::integer(start, "number") == Some(night)
            })
    })
}

fn add_drunk(state: &mut State, goon: &Wtf16, actor: &Wtf16, at: effects::DeadAt) {
    let night = at.number.max(1);
    let effect = object(vec![
        (
            "id",
            text_value(&format!(
                "eff-goon-{night}-{}",
                goon.to_utf8().unwrap_or_default()
            )),
        ),
        ("kind", text_value("drunk")),
        ("bmr", text_value("goon")),
        ("sourceId", Value::String(actor.clone())),
        ("targetId", Value::String(actor.clone())),
        (
            "start",
            object(vec![
                ("phase", text_value("night")),
                ("number", Value::Number(f64::from(night))),
            ]),
        ),
        (
            "expires",
            object(vec![
                ("phase", text_value("night")),
                ("number", Value::Number(f64::from(night + 1))),
            ]),
        ),
        ("active", Value::Bool(true)),
        ("permanent", Value::Bool(true)),
    ]);
    model::with_state_object(state, |root| model::push(root, "effects", effect));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::night::complete_step;
    use crate::tb::registration;

    fn w(text: &str) -> Wtf16 {
        Wtf16::from_utf8(text)
    }

    fn step(key: &str, role: &str, actor: &str, target_mode: &str, order: u32) -> Value {
        object(vec![
            ("key", text_value(key)),
            ("kind", text_value("role")),
            ("roleId", text_value(role)),
            ("actorId", Value::String(w(actor))),
            ("order", Value::Number(f64::from(order))),
            ("targetMode", text_value(target_mode)),
            ("infoKind", text_value("none")),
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

    fn goon_night(night: u32, steps: Vec<Value>) -> (State, ExecutionContext) {
        let json = format!(
            r#"{{"v":4,"phase":"night","night":{{"number":{night},"queue":[],"blocked":[],"woke":[]}},"players":{{"1":{{"id":"1","name":"Гун","alive":true,"roleId":"goon","team":"good"}},"2":{{"id":"2","name":"Ада","alive":true,"roleId":"poisoner","team":"evil"}},"3":{{"id":"3","name":"Борис","alive":true,"roleId":"monk","team":"good"}},"4":{{"id":"4","name":"Вера","alive":true,"roleId":"assassin","team":"evil"}},"5":{{"id":"5","name":"Демон","alive":true,"roleId":"imp","team":"evil"}}}},"order":["1","2","3","4","5"],"script":{{"roles":["goon","poisoner","monk","assassin","imp"]}},"effects":[],"deaths":[],"log":[]}}"#
        );
        let mut state = State::parse(&json).unwrap();
        model::with_state_object(&mut state, |root| {
            let night = model::field_mut(root, "night").unwrap();
            model::set(night, "queue", Value::Array(steps));
        });
        let context = ExecutionContext::new(
            w("cmd"),
            w("2026-12-02T00:00:00.000Z"),
            w(crate::command::RULESET_VERSION),
            &w("fp"),
            &state,
        );
        (state, context)
    }

    fn choose(state: &mut State, context: &mut ExecutionContext, key: &str, target: &str) -> Value {
        complete_step(
            state,
            context,
            key,
            &object(vec![(
                "targetIds",
                Value::Array(vec![Value::String(w(target))]),
            )]),
        )
        .unwrap()
    }

    #[test]
    fn the_first_chooser_is_drunk_and_the_goon_takes_their_alignment() {
        let (mut state, mut context) = goon_night(
            2,
            vec![step("n2-1-poisoner-2", "poisoner", "2", "one-any", 1)],
        );
        choose(&mut state, &mut context, "n2-1-poisoner-2", "1");

        let at = effects::state_at(&state);
        let goon = w("1");
        assert!(effects::is_impaired(&state, &w("2"), at));
        assert!(!effects::is_impaired(&state, &goon, at));
        assert_eq!(model::player_role(&state, &goon).as_deref(), Some("goon"));
        assert_eq!(
            model::string(model::player(&state, &goon).unwrap(), "team")
                .and_then(|team| team.to_utf8().ok())
                .as_deref(),
            Some("evil")
        );
        assert_eq!(
            model::alignment_of_player(&state, &goon),
            Some("evil"),
            "the stored alignment drives checks"
        );
        assert_eq!(
            registration::alignment_of(&state, &goon, &Vec::new()),
            Some("evil"),
            "registration sees the Goon's new alignment"
        );
    }

    #[test]
    fn a_later_chooser_that_night_is_not_affected() {
        let (mut state, mut context) = goon_night(
            2,
            vec![
                step("n2-1-poisoner-2", "poisoner", "2", "one-any", 1),
                step("n2-2-monk-3", "monk", "3", "one-other", 2),
            ],
        );
        choose(&mut state, &mut context, "n2-1-poisoner-2", "1");
        choose(&mut state, &mut context, "n2-2-monk-3", "1");

        let at = effects::state_at(&state);
        let goon = w("1");
        assert!(
            !effects::is_impaired(&state, &w("3"), at),
            "the second chooser works"
        );
        assert_eq!(model::alignment_of_player(&state, &goon), Some("evil"));
        assert!(
            effects::active_effects(&state, Some("protected"), at)
                .iter()
                .any(|effect| effect.target_id.as_ref() == Some(&goon)),
            "the Monk's effect still lands on the Goon"
        );
    }

    #[test]
    fn the_assassin_still_kills_the_goon() {
        let (mut state, mut context) = goon_night(
            2,
            vec![step("n2-1-assassin-4", "assassin", "4", "one-any", 1)],
        );
        choose(&mut state, &mut context, "n2-1-assassin-4", "1");

        let goon = w("1");
        assert!(
            !model::is_alive(&state, &goon),
            "the Assassin's attack lands"
        );
        assert!(effects::is_impaired(
            &state,
            &w("4"),
            effects::state_at(&state)
        ));
        assert_eq!(model::alignment_of_player(&state, &goon), Some("evil"));
        assert_eq!(model::player_role(&state, &goon).as_deref(), Some("goon"));
    }

    #[test]
    fn the_courtier_choosing_the_goon_character_triggers_it() {
        let (mut state, mut context) = goon_night(
            2,
            vec![step("n2-1-courtier-2", "courtier", "2", "one-character", 1)],
        );
        let character = object(vec![("character", text_value("goon"))]);
        complete_step(
            &mut state,
            &mut context,
            "n2-1-courtier-2",
            &object(vec![("given", character)]),
        )
        .unwrap();

        let at = effects::state_at(&state);
        assert!(
            effects::is_impaired(&state, &w("2"), at),
            "the Courtier is drunk"
        );
        assert_eq!(model::alignment_of_player(&state, &w("1")), Some("evil"));
        assert!(
            model::array(state.value(), "effects")
                .iter()
                .all(|effect| model::string(effect, "characterId").is_none()),
            "the Courtier's three-night drunk never lands"
        );
    }

    #[test]
    fn the_first_chooser_marker_resets_at_the_next_night() {
        let (mut state, mut context) = goon_night(
            2,
            vec![step("n2-1-poisoner-2", "poisoner", "2", "one-any", 1)],
        );
        choose(&mut state, &mut context, "n2-1-poisoner-2", "1");
        assert_eq!(model::alignment_of_player(&state, &w("1")), Some("evil"));

        let next = step("n3-1-monk-3", "monk", "3", "one-other", 1);
        model::with_state_object(&mut state, |root| {
            let night = model::field_mut(root, "night").unwrap();
            model::set(night, "number", Value::Number(3.0));
            model::set(night, "queue", Value::Array(vec![next]));
        });
        choose(&mut state, &mut context, "n3-1-monk-3", "1");

        let at = effects::state_at(&state);
        assert!(
            effects::is_impaired(&state, &w("3"), at),
            "the next night triggers again"
        );
        assert_eq!(
            model::alignment_of_player(&state, &w("1")),
            Some("good"),
            "the Goon takes the new chooser's alignment"
        );
    }
}
