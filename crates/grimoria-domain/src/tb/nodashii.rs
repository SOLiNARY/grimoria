//! The No Dashii (`r3158`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/No_Dashii.r3158.wikitext`.
//! TypeScript reference: `src/core/engine/sv.ts` (`reconcileNoDashiiPoison`).
//!
//! "Each night*, choose a player: they die. Your 2 Townsfolk neighbors are
//! poisoned." The neighbours are found by printed character, walking the seat
//! order in both directions: Outsiders, Minions and Travellers are skipped and
//! a dead Townsfolk still counts. The poison has no expiry but is recomputed
//! after every death and character change; it ends when the No Dashii dies,
//! loses the ability, or becomes drunk or poisoned.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{self, DeadAt};
use crate::state::State;

use super::{model, roles};

/// The effect marker that keeps a No Dashii poison distinct from a permanent
/// poison (the Snake Charmer's) whose source later becomes the No Dashii.
const MARKER: &str = "nodashii";

/// Recomputes the No Dashii poisons for every living, unimpaired holder.
///
/// Existing records are deactivated when their source or target is no longer
/// wanted and reactivated when a seat becomes a neighbour again, so the
/// engine keeps one record per source/target pair.
pub fn reconcile(state: &mut State) {
    let order = model::order(state);
    let has_source = order
        .iter()
        .any(|id| model::player_role(state, id).as_deref() == Some("nodashii"));
    let has_effect = model::array(state.value(), "effects")
        .iter()
        .any(is_nodashii_poison);
    if !has_source && !has_effect {
        return;
    }
    let at = effects::state_at(state);
    let graph = effects::effect_graph(state, at);
    let mut desired: Vec<(Wtf16, Wtf16)> = Vec::new();
    for (seat, source) in order.iter().enumerate() {
        if model::player_role(state, source).as_deref() != Some("nodashii")
            || !model::is_alive(state, source)
            || effects::is_impaired_with_graph(&graph, source)
        {
            continue;
        }
        for direction in [-1isize, 1] {
            if let Some(target) = nearest_townsfolk(state, &graph, &order, seat, direction, at)
                && !desired
                    .iter()
                    .any(|(chosen, other)| chosen == source && other == &target)
            {
                desired.push((source.clone(), target));
            }
        }
    }

    model::with_state_object(state, |root| {
        let Some(effects) = model::array_mut(root, "effects") else {
            return;
        };
        for effect in effects.iter_mut() {
            if !is_nodashii_poison(effect) {
                continue;
            }
            let source = model::string(effect, "sourceId");
            let target = model::string(effect, "targetId");
            let wanted = source
                .as_ref()
                .zip(target.as_ref())
                .is_some_and(|(source, target)| {
                    desired
                        .iter()
                        .any(|(chosen, neighbour)| chosen == source && neighbour == target)
                });
            if !wanted {
                model::set(effect, "active", Value::Bool(false));
            }
        }
    });

    for (source, target) in desired {
        if revive(state, &source, &target, at) {
            continue;
        }
        let effect = model::object(vec![
            (
                "id",
                model::text_value(&format!(
                    "eff-nodashii-{}-{}",
                    source.to_utf8().unwrap_or_default(),
                    target.to_utf8().unwrap_or_default()
                )),
            ),
            ("kind", model::text_value("poison")),
            (MARKER, Value::Bool(true)),
            ("sourceId", Value::String(source)),
            ("targetId", Value::String(target)),
            ("start", at_value(at)),
            ("expires", Value::Null),
            ("active", Value::Bool(true)),
        ]);
        model::with_state_object(state, |root| model::push(root, "effects", effect));
    }
}

/// The nearest Townsfolk from one seat, or `None` when the nearest one is
/// protected: a Soldier or a Monk target is skipped without looking past them
/// (the TypeScript reconciliation does the same).
fn nearest_townsfolk(
    state: &State,
    graph: &effects::GraphResult,
    order: &[Wtf16],
    seat: usize,
    direction: isize,
    at: DeadAt,
) -> Option<Wtf16> {
    let len = order.len() as isize;
    for step in 1..len {
        let index = (seat as isize + direction * step).rem_euclid(len) as usize;
        let target = &order[index];
        if !is_townsfolk(state, target) {
            continue;
        }
        let protected = effects::soldier_safe_with_graph(state, target, graph)
            || effects::protection_for_with_graph(state, target, at, graph).is_some();
        if protected {
            return None;
        }
        return Some(target.clone());
    }
    None
}

fn is_townsfolk(state: &State, id: &Wtf16) -> bool {
    model::player_role(state, id)
        .as_deref()
        .and_then(roles::team_of)
        == Some(roles::Team::Townsfolk)
}

fn is_nodashii_poison(effect: &Value) -> bool {
    if !model::string_eq(effect, "kind", "poison")
        || model::boolean(effect, "permanent").unwrap_or(false)
    {
        return false;
    }
    model::boolean(effect, MARKER).unwrap_or(false)
        || model::string(effect, "id")
            .is_some_and(|id| id.to_utf8().is_ok_and(|id| id.starts_with("eff-nodashii-")))
}

/// Reactivates an existing record for this source and target. The start is
/// reset when the seat becomes poisoned again (No Dashii r3158).
fn revive(state: &mut State, source: &Wtf16, target: &Wtf16, at: DeadAt) -> bool {
    let mut found = false;
    model::with_state_object(state, |root| {
        let Some(effects) = model::array_mut(root, "effects") else {
            return;
        };
        for effect in effects.iter_mut() {
            if !is_nodashii_poison(effect)
                || model::string(effect, "sourceId").as_ref() != Some(source)
                || model::string(effect, "targetId").as_ref() != Some(target)
            {
                continue;
            }
            found = true;
            if !model::boolean(effect, "active").unwrap_or(false) {
                model::set(effect, "active", Value::Bool(true));
                model::set(effect, "start", at_value(at));
                model::set(effect, "expires", Value::Null);
            }
            break;
        }
    });
    found
}

fn at_value(at: DeadAt) -> Value {
    model::object(vec![
        (
            "phase",
            model::text_value(match at.phase {
                effects::AtPhase::Night => "night",
                effects::AtPhase::Day => "day",
            }),
        ),
        ("number", Value::Number(f64::from(at.number))),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::death;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 6] = [
        "nodashii",
        "witch",
        "clockmaker",
        "dreamer",
        "klutz",
        "artist",
    ];

    fn id(raw: &str) -> Wtf16 {
        Wtf16::from_utf8(raw)
    }

    fn context(state: &State) -> ExecutionContext {
        ExecutionContext::new(
            id("cmd"),
            id("2026-12-02T00:00:00.000Z"),
            id(crate::command::RULESET_VERSION),
            &id("fp"),
            state,
        )
    }

    fn nodashii_night() -> (State, ExecutionContext) {
        let mut state = game(6, &ROLES);
        let assign = |state: &mut State, seat: &str, role: &str, team: &str| {
            model::with_player(state, &id(seat), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(team));
                set(player, "name", text_value(&format!("P{seat}")));
            });
        };
        assign(&mut state, "1", "nodashii", "evil");
        assign(&mut state, "2", "witch", "evil");
        assign(&mut state, "3", "clockmaker", "good");
        assign(&mut state, "4", "dreamer", "good");
        assign(&mut state, "5", "klutz", "good");
        assign(&mut state, "6", "artist", "good");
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
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "night");
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn complete(
        state: &mut State,
        context: &mut ExecutionContext,
        target: &str,
    ) -> Result<Value, crate::tb::night::StepProblem> {
        let step = night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "nodashii"))
            .expect("the No Dashii wakes after the first night");
        let key = model::string(&step, "key").unwrap().to_utf8().unwrap();
        let options = object(vec![
            ("targetIds", Value::Array(vec![text_value(target)])),
            ("deathIds", Value::Array(vec![text_value(target)])),
        ]);
        let completed = complete_step(state, context, &key, &options)?;
        // TS completeNightStep records the marked death after the step.
        super::super::outcomes::record_sv_outcome(state, context, &key, &options).map_err(
            |problem| crate::tb::night::StepProblem::Rejected {
                error_code: problem.error_code,
                reason: problem.reason,
            },
        )?;
        Ok(completed)
    }

    fn active_poisons(state: &State) -> Vec<Wtf16> {
        model::array(state.value(), "effects")
            .iter()
            .filter(|effect| is_nodashii_poison(effect))
            .filter(|effect| model::boolean(effect, "active").unwrap_or(false))
            .filter_map(|effect| model::string(effect, "targetId"))
            .collect()
    }

    #[test]
    fn the_strike_kills_and_records_the_note() {
        let (mut state, mut context) = nodashii_night();

        let completed = complete(&mut state, &mut context, "4").unwrap();

        assert!(!model::is_alive(&state, &id("4")));
        assert!(
            model::array(state.value(), "deaths")
                .iter()
                .any(|death| model::string(death, "playerId").as_ref() == Some(&id("4")))
        );
        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some("note.finished".to_string())
        );
    }

    #[test]
    fn the_nearest_townsfolk_are_poisoned_across_dead_and_non_townsfolk_seats() {
        let (mut state, _) = nodashii_night();
        model::with_player(&mut state, &id("3"), |player| {
            set(player, "alive", Value::Bool(false));
        });
        reconcile(&mut state);

        let mut poisons = active_poisons(&state);
        poisons.sort();
        assert_eq!(
            poisons,
            vec![id("3"), id("6")],
            "seat 2 (Minion) and seat 5 (Outsider) are skipped; the dead Clockmaker still counts"
        );
        assert!(
            !active_poisons(&state).contains(&id("4")),
            "the next Townsfolk past a dead neighbour is not poisoned"
        );
    }

    #[test]
    fn the_poison_is_removed_when_the_source_dies() {
        let (mut state, mut context) = nodashii_night();
        assert!(!active_poisons(&state).is_empty());

        death::kill(&mut state, &mut context, &id("1"), "ability", "night", 2);
        reconcile(&mut state);

        assert!(
            active_poisons(&state).is_empty(),
            "a dead No Dashii no longer poisons"
        );
    }

    #[test]
    fn a_seat_that_leaves_and_re_enters_townsfolk_keeps_one_record() {
        let (mut state, _) = nodashii_night();
        assert!(active_poisons(&state).contains(&id("3")));

        model::with_player(&mut state, &id("3"), |player| {
            set(player, "roleId", text_value("klutz"));
        });
        reconcile(&mut state);
        assert!(!active_poisons(&state).contains(&id("3")));

        model::with_player(&mut state, &id("3"), |player| {
            set(player, "roleId", text_value("clockmaker"));
        });
        reconcile(&mut state);
        assert!(active_poisons(&state).contains(&id("3")));

        let ids: Vec<String> = model::array(state.value(), "effects")
            .iter()
            .filter_map(|effect| model::string(effect, "id"))
            .filter_map(|id| id.to_utf8().ok())
            .collect();
        let unique: std::collections::HashSet<_> = ids.iter().collect();
        assert_eq!(unique.len(), ids.len(), "effect ids stay unique");
    }
}
