//! The Pukka (Bad Moon Rising).
//!
//! Pinned source: `docs/official/wiki/Pukka.r3074.wikitext`.
//!
//! "Each night, choose a player: they are poisoned. The previously poisoned
//! player dies then becomes healthy."
//!
//! One choice creates two effects: the poison impairs the victim immediately,
//! and a `pukka-death` pending resolves at the next Pukka step. The new poison
//! lands before the previous victim's death, so a protector can be impaired
//! before the death is judged. An impaired Pukka adds nothing and leaves the
//! waiting death on hold; protection still stops the death when it resolves.

use grimoria_wire::{Value, Wtf16};

use crate::effects::is_impaired;
use crate::kernel::ExecutionContext;
use crate::state::State;

use super::{death, model};

/// What one completed Pukka choice means.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The new target is poisoned. `killed` is the previous victim when its
    /// delayed death resolved tonight.
    Poisoned { killed: Option<Wtf16> },
    /// The Pukka was drunk or poisoned: no new poison, no death.
    Suspended,
}

/// Applies a completed Pukka choice: poison the target, then resolve the
/// previous victim's pending death.
pub fn resolve(
    state: &mut State,
    context: &mut ExecutionContext,
    actor: &Wtf16,
    target: &Wtf16,
) -> Outcome {
    let night = model::night_number(state).max(1);
    if is_impaired(state, actor, crate::effects::state_at(state)) {
        return Outcome::Suspended;
    }
    let previous = pending(state, actor);
    push_effect(state, "poison", actor, target, night, None);
    push_effect(state, "pukka-death", actor, target, night, Some(night + 1));
    let killed = previous.and_then(|pending| resolve_pending(state, context, &pending, night));
    Outcome::Poisoned { killed }
}

/// The oldest pending death from this Pukka that is not suspended until the
/// Pukka becomes healthy.
fn pending(state: &State, actor: &Wtf16) -> Option<Value> {
    let mut candidates: Vec<Value> = model::array(state.value(), "effects")
        .iter()
        .filter(|effect| {
            model::string_eq(effect, "kind", "pukka-death")
                && model::string(effect, "sourceId").as_ref() == Some(actor)
                && !matches!(model::get(effect, "active"), Some(Value::Bool(false)))
                && !model::boolean(effect, "resumeOnHealthy").unwrap_or(false)
        })
        .cloned()
        .collect();
    candidates.sort_by(|left, right| {
        resolve_night(left)
            .cmp(&resolve_night(right))
            .then_with(|| id_of(left).cmp(&id_of(right)))
    });
    candidates.into_iter().next()
}

/// Kills a previous victim while its poison is still active, then makes it
/// healthy by deactivating the poison and the pending death. An earlier death
/// (execution) skips the kill but still clears the effects.
fn resolve_pending(
    state: &mut State,
    context: &mut ExecutionContext,
    pending: &Value,
    night: u32,
) -> Option<Wtf16> {
    let target = model::string(pending, "targetId")?;
    if resolve_night(pending).is_some_and(|at| at > night) {
        return None;
    }
    let source = model::string(pending, "sourceId")?;
    let at = crate::effects::DeadAt {
        phase: crate::effects::AtPhase::Night,
        number: night,
    };
    let protected = ["protected", "safe"].iter().any(|kind| {
        crate::effects::active_effects(state, Some(kind), at)
            .iter()
            .any(|effect| effect.target_id.as_ref() == Some(&target))
    });
    let killed = if model::is_alive(state, &target) && !protected {
        death::kill(state, context, &target, "ability", "night", night).map(|_| target.clone())
    } else {
        None
    };
    clear_effects(state, &source, &target);
    killed
}

/// Deactivates every Pukka poison and pending death for one source and target.
fn clear_effects(state: &mut State, source: &Wtf16, target: &Wtf16) {
    model::with_state_object(state, |root| {
        if let Some(effects) = model::array_mut(root, "effects") {
            for effect in effects.iter_mut() {
                if model::string(effect, "sourceId").as_ref() != Some(source)
                    || model::string(effect, "targetId").as_ref() != Some(target)
                {
                    continue;
                }
                if model::string_eq(effect, "kind", "poison")
                    || model::string_eq(effect, "kind", "pukka-death")
                {
                    model::set(effect, "active", Value::Bool(false));
                }
            }
        }
    });
}

fn push_effect(
    state: &mut State,
    kind: &str,
    source: &Wtf16,
    target: &Wtf16,
    night: u32,
    resolve_at: Option<u32>,
) {
    let tag = if kind == "poison" { "poison" } else { "death" };
    let source_text = source.to_utf8().unwrap_or_default();
    let at = model::object(vec![
        ("phase", model::text_value("night")),
        ("number", Value::Number(f64::from(night))),
    ]);
    let mut fields = vec![
        (
            "id",
            model::text_value(&format!("eff-pukka-{tag}-{source_text}-{night}")),
        ),
        ("kind", model::text_value(kind)),
        ("sourceId", Value::String(source.clone())),
        ("targetId", Value::String(target.clone())),
        ("start", at),
        ("expires", Value::Null),
        ("active", Value::Bool(true)),
    ];
    if let Some(resolve_at) = resolve_at {
        fields.push((
            "resolve",
            model::object(vec![
                ("phase", model::text_value("night")),
                ("number", Value::Number(f64::from(resolve_at))),
            ]),
        ));
    }
    let effect = model::object(fields);
    model::with_state_object(state, |root| model::push(root, "effects", effect));
}

fn resolve_night(effect: &Value) -> Option<u32> {
    model::get(effect, "resolve").and_then(|resolve| model::integer(resolve, "number"))
}

fn id_of(effect: &Value) -> String {
    model::string(effect, "id")
        .and_then(|id| id.to_utf8().ok())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tb::model::{self, set, text_value};
    use crate::tb::night::{complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 5] = ["pukka", "chambermaid", "tinker", "gossip", "po"];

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

    fn pukka_night(night: u32) -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        let assign = |state: &mut State, seat: &str, role: &str, team: &str| {
            model::with_player(state, &id(seat), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "pukka", "evil");
        assign(&mut state, "2", "chambermaid", "good");
        assign(&mut state, "3", "tinker", "good");
        assign(&mut state, "4", "gossip", "good");
        assign(&mut state, "5", "po", "evil");
        model::with_state_object(&mut state, |root| {
            set(
                root,
                "script",
                model::object(vec![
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
                model::object(vec![
                    ("number", Value::Number(f64::from(night))),
                    ("queue", Value::Array(Vec::new())),
                ]),
            );
            set(
                root,
                "day",
                model::object(vec![
                    ("number", Value::Number(f64::from(night))),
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

    /// Moves to the next night without playing out the day.
    fn advance_night(state: &mut State, context: &mut ExecutionContext) {
        let next = model::night_number(state) + 1;
        model::with_state_object(state, |root| {
            let night = model::field_mut(root, "night").unwrap();
            set(night, "number", Value::Number(f64::from(next)));
            set(night, "queue", Value::Array(Vec::new()));
        });
        start_night(state, context).unwrap();
    }

    fn pukka_key(state: &State) -> String {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "pukka"))
            .and_then(|step| model::string(&step, "key"))
            .and_then(|key| key.to_utf8().ok())
            .expect("the Pukka wakes tonight")
    }

    fn complete(state: &mut State, context: &mut ExecutionContext, target: &str) -> Value {
        let key = pukka_key(state);
        let options = model::object(vec![("targetIds", Value::Array(vec![text_value(target)]))]);
        complete_step(state, context, &key, &options).unwrap()
    }

    fn effects(state: &State) -> Vec<Value> {
        model::array(state.value(), "effects").to_vec()
    }

    fn active_pukka_effects(state: &State) -> Vec<Value> {
        effects(state)
            .into_iter()
            .filter(|effect| {
                model::string(effect, "sourceId").as_ref() == Some(&id("1"))
                    && !matches!(model::get(effect, "active"), Some(Value::Bool(false)))
            })
            .collect()
    }

    fn add_test_effect(state: &mut State, kind: &str, source: &str, target: &str, night: u32) {
        let effect = model::object(vec![
            ("id", text_value(&format!("test-{kind}-{target}"))),
            ("kind", text_value(kind)),
            ("sourceId", text_value(source)),
            ("targetId", text_value(target)),
            (
                "start",
                model::object(vec![
                    ("phase", text_value("night")),
                    ("number", Value::Number(f64::from(night))),
                ]),
            ),
            ("expires", Value::Null),
            ("active", Value::Bool(true)),
        ]);
        model::with_state_object(state, |root| model::push(root, "effects", effect));
    }

    #[test]
    fn the_pukka_wakes_every_night_including_the_first() {
        let (mut state, mut context) = pukka_night(1);
        let first = night_queue(&state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "pukka"))
            .expect("the Pukka acts during the first night");
        assert_eq!(
            model::string(&first, "targetMode")
                .and_then(|mode| mode.to_utf8().ok())
                .as_deref(),
            Some("one-any")
        );
        advance_night(&mut state, &mut context);
        assert!(
            night_queue(&state)
                .iter()
                .any(|step| model::string_eq(step, "roleId", "pukka"))
        );
    }

    #[test]
    fn the_first_choice_poisons_only_and_delays_the_death() {
        let (mut state, mut context) = pukka_night(1);
        let completed = complete(&mut state, &mut context, "2");
        let result = model::get(&completed, "result").expect("the step records its result");
        assert_eq!(
            model::string(result, "poisonedId")
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("2")
        );
        let active = active_pukka_effects(&state);
        assert_eq!(active.len(), 2, "one poison and one pending death");
        assert!(active.iter().any(|effect| {
            model::string_eq(effect, "kind", "poison")
                && model::string(effect, "targetId").as_ref() == Some(&id("2"))
        }));
        assert!(active.iter().any(|effect| {
            model::string_eq(effect, "kind", "pukka-death")
                && model::string(effect, "targetId").as_ref() == Some(&id("2"))
                && resolve_night(effect) == Some(2)
        }));
        assert!(model::is_alive(&state, &id("2")));
        assert!(model::array(state.value(), "deaths").is_empty());
        assert!(is_impaired(
            &state,
            &id("2"),
            crate::effects::state_at(&state)
        ));
    }

    #[test]
    fn the_previous_victim_dies_when_the_next_target_is_chosen() {
        let (mut state, mut context) = pukka_night(1);
        complete(&mut state, &mut context, "2");
        advance_night(&mut state, &mut context);
        complete(&mut state, &mut context, "3");

        assert!(!model::is_alive(&state, &id("2")));
        assert!(model::is_alive(&state, &id("3")));
        assert!(
            model::array(state.value(), "deaths")
                .iter()
                .any(|death| model::string(death, "playerId").as_ref() == Some(&id("2")))
        );
        assert!(
            effects(&state)
                .iter()
                .filter(|effect| {
                    model::string(effect, "targetId").as_ref() == Some(&id("2"))
                        && (model::string_eq(effect, "kind", "poison")
                            || model::string_eq(effect, "kind", "pukka-death"))
                })
                .all(|effect| matches!(model::get(effect, "active"), Some(Value::Bool(false))))
        );
        assert!(
            active_pukka_effects(&state)
                .iter()
                .all(|effect| model::string(effect, "targetId").as_ref() == Some(&id("3")))
        );
    }

    #[test]
    fn one_poison_is_active_at_a_time() {
        let (mut state, mut context) = pukka_night(1);
        complete(&mut state, &mut context, "2");
        advance_night(&mut state, &mut context);
        complete(&mut state, &mut context, "3");
        advance_night(&mut state, &mut context);
        complete(&mut state, &mut context, "4");

        let active = active_pukka_effects(&state);
        assert_eq!(active.len(), 2, "one poison and one pending death");
        assert!(
            active
                .iter()
                .all(|effect| model::string(effect, "targetId").as_ref() == Some(&id("4")))
        );
        let poisons = active
            .iter()
            .filter(|effect| model::string_eq(effect, "kind", "poison"))
            .count();
        assert_eq!(poisons, 1);
        assert!(!model::is_alive(&state, &id("2")));
        assert!(!model::is_alive(&state, &id("3")));
        assert!(model::is_alive(&state, &id("4")));
    }

    #[test]
    fn an_impaired_pukka_poisons_nobody_and_kills_nobody() {
        let (mut state, mut context) = pukka_night(1);
        complete(&mut state, &mut context, "2");
        add_test_effect(&mut state, "drunk", "4", "1", 2);
        advance_night(&mut state, &mut context);
        let completed = complete(&mut state, &mut context, "3");

        assert!(
            model::is_alive(&state, &id("2")),
            "the waiting death is on hold"
        );
        assert!(model::is_alive(&state, &id("3")));
        assert_eq!(
            model::string(&completed, "noteKey")
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("note.pukkaSuspended")
        );
        let active = active_pukka_effects(&state);
        assert_eq!(active.len(), 2, "no new poison and no new pending death");
        assert!(
            active
                .iter()
                .all(|effect| { model::string(effect, "targetId").as_ref() == Some(&id("2")) })
        );
    }

    #[test]
    fn protection_blocks_the_delayed_death() {
        let (mut state, mut context) = pukka_night(1);
        complete(&mut state, &mut context, "2");
        add_test_effect(&mut state, "protected", "4", "2", 1);
        advance_night(&mut state, &mut context);
        complete(&mut state, &mut context, "3");

        assert!(
            model::is_alive(&state, &id("2")),
            "the protected victim survives"
        );
        assert!(model::is_alive(&state, &id("3")));
        assert!(model::array(state.value(), "deaths").is_empty());
        assert!(
            effects(&state)
                .iter()
                .filter(|effect| {
                    model::string(effect, "targetId").as_ref() == Some(&id("2"))
                        && (model::string_eq(effect, "kind", "poison")
                            || model::string_eq(effect, "kind", "pukka-death"))
                })
                .all(|effect| matches!(model::get(effect, "active"), Some(Value::Bool(false)))),
            "the prevented victim becomes healthy"
        );
        assert!(
            active_pukka_effects(&state)
                .iter()
                .all(|effect| model::string(effect, "targetId").as_ref() == Some(&id("3")))
        );
    }
}
