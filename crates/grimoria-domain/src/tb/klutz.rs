//! The Klutz (Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Klutz.r1758.wikitext`.
//! TypeScript reference: `src/core/roles/klutz/role.ts` and `recordKlutzChoice`
//! in `src/core/engine/sv.ts`.
//!
//! "When you learn that you died, publicly choose 1 alive player: if they are
//! evil, your team loses."
//!
//! The choice is a public day action made as soon as the death is known. Both
//! alignments are frozen at that moment: a Goon that turns evil later does not
//! lose the game for the Klutz, and the Klutz's own team is the one that loses
//! even if it changes afterwards. The death is the trigger: nothing happens
//! until a dead, unspent Klutz points at somebody.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{is_impaired, state_at};
use crate::kernel::ExecutionContext;
use crate::state::State;

use super::{death, model};

/// A refused public choice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChoiceProblem {
    /// The choice is made while the game is still being played.
    NotPlayable,
    /// No dead Klutz is in the game.
    NoKlutz,
    /// The Klutz already made their one choice.
    AlreadyChosen,
    /// The chosen player does not exist or is not alive.
    DeadTarget,
}

impl ChoiceProblem {
    pub fn error_code(self) -> &'static str {
        match self {
            Self::NotPlayable => "error.7",
            Self::NoKlutz | Self::AlreadyChosen => "error.29",
            Self::DeadTarget => "error.31",
        }
    }

    pub fn reason(self) -> &'static str {
        match self {
            Self::NotPlayable => "Сейчас не день и не ночь.",
            Self::NoKlutz => "Растяпа не может выбрать.",
            Self::AlreadyChosen => "Растяпа уже выбрал игрока.",
            Self::DeadTarget => "Цель должна быть живой.",
        }
    }
}

/// The dead Klutz who has not made the public choice yet.
pub fn pending(state: &State) -> Option<Wtf16> {
    dead(state).filter(|actor| !used_flag(state, actor, "klutz"))
}

/// Whether this Klutz already made their one choice.
pub fn chosen(state: &State, actor: &Wtf16) -> bool {
    used_flag(state, actor, "klutz")
}

/// The public choice recorded on the Klutz's seat, if any.
pub fn chosen_target(state: &State, actor: &Wtf16) -> Option<Wtf16> {
    used_field(state, actor, "klutzTarget").and_then(|value| match value {
        Value::String(target) => Some(target),
        _ => None,
    })
}

/// The winning team when a recorded choice picked an evil player.
///
/// The stored choice-time flags decide: a good Klutz loses for good, an evil
/// Klutz loses for evil. An impaired Klutz's ability failed, so nothing loses.
/// `check_win` only calls this for a game that is not over yet.
pub fn loss(state: &State) -> Option<&'static str> {
    for (_, player) in model::ordered(state) {
        if model::role_of(&player).as_deref() != Some("klutz") {
            continue;
        }
        if !used(&player, "klutz").unwrap_or(false)
            || used(&player, "klutzFailed").unwrap_or(false)
            || !used(&player, "klutzTargetEvil").unwrap_or(false)
        {
            continue;
        }
        // The Klutz's team is the loser, so the other team wins.
        return Some(if used(&player, "klutzGood").unwrap_or(true) {
            "evil"
        } else {
            "good"
        });
    }
    None
}

/// Records the Klutz's public choice and lets the win check resolve it.
pub fn choose(
    state: &mut State,
    context: &mut ExecutionContext,
    target: &Wtf16,
) -> Result<Value, ChoiceProblem> {
    // The death can be learned during the night that killed the Klutz or the
    // day it is announced; the choice is public either way.
    if !matches!(model::phase(state).as_str(), "day" | "night") {
        return Err(ChoiceProblem::NotPlayable);
    }
    let Some(actor) = dead(state) else {
        return Err(ChoiceProblem::NoKlutz);
    };
    if used_flag(state, &actor, "klutz") {
        return Err(ChoiceProblem::AlreadyChosen);
    }
    if !model::is_alive(state, target) {
        return Err(ChoiceProblem::DeadTarget);
    }
    let target_good = is_good(state, target);
    let klutz_good = is_good(state, &actor);
    let failed = failed_at_death(state, &actor);
    store_choice(state, &actor, target, target_good, klutz_good, failed);
    let (note_key, detail) = choice_detail(target_good, klutz_good, failed);
    complete_choice_step(state, context, &actor, target, note_key, detail);
    add_choice_log(state, context, &actor, target, note_key, detail);
    // "If they are evil, your team loses": the game ends immediately.
    death::check_win(state, false, context);
    let name = model::name_of(state, target);
    Ok(model::object(vec![
        ("targetId", Value::String(target.clone())),
        ("name", Value::String(model::name_value(state, target))),
        ("evil", Value::Bool(!target_good)),
        ("lost", Value::Bool(!target_good && !failed)),
        ("klutzId", Value::String(actor)),
        ("nameText", model::text_value(&name)),
    ]))
}

/// The dead Klutz, chosen or not.
fn dead(state: &State) -> Option<Wtf16> {
    model::ordered(state)
        .into_iter()
        .find(|(_, player)| {
            model::role_of(player).as_deref() == Some("klutz")
                && !model::boolean(player, "alive").unwrap_or(false)
        })
        .map(|(id, _)| id)
}

/// The ability runs at the death, so the recorded death decides whether the
/// Klutz was drunk or poisoned then. The live graph is only a fallback.
fn failed_at_death(state: &State, actor: &Wtf16) -> bool {
    if let Some(death) = model::array(state.value(), "deaths")
        .iter()
        .rev()
        .find(|death| model::string(death, "playerId").as_ref() == Some(actor))
        && let Some(impaired) = model::boolean(death, "impaired")
    {
        return impaired;
    }
    is_impaired(state, actor, state_at(state))
}

fn store_choice(
    state: &mut State,
    actor: &Wtf16,
    target: &Wtf16,
    target_good: bool,
    klutz_good: bool,
    failed: bool,
) {
    model::with_player(state, actor, |player| {
        if let Some(used) = model::field_mut(player, "used") {
            model::set(used, "klutz", Value::Bool(true));
            model::set(used, "klutzTarget", Value::String(target.clone()));
            model::set(used, "klutzTargetEvil", Value::Bool(!target_good));
            model::set(used, "klutzGood", Value::Bool(klutz_good));
            model::set(used, "klutzFailed", Value::Bool(failed));
        } else {
            model::set(
                player,
                "used",
                model::object(vec![
                    ("klutz", Value::Bool(true)),
                    ("klutzTarget", Value::String(target.clone())),
                    ("klutzTargetEvil", Value::Bool(!target_good)),
                    ("klutzGood", Value::Bool(klutz_good)),
                    ("klutzFailed", Value::Bool(failed)),
                ]),
            );
        }
    });
}

/// The step note key and the public log detail for one choice.
fn choice_detail(
    target_good: bool,
    klutz_good: bool,
    failed: bool,
) -> (&'static str, &'static str) {
    if failed {
        (
            "note.abilityFailed",
            "Способность не сработала: Растяпа был отравлен или пьян.",
        )
    } else if target_good {
        (
            "note.klutzNotEvil",
            "Цель не злая: команда Растяпы не проигрывает.",
        )
    } else if klutz_good {
        ("note.klutzEvil", "Цель злая: команда Растяпы проигрывает.")
    } else {
        (
            "note.klutzEvil",
            "Цель злая: команда Растяпы (зло) проигрывает, побеждает добро.",
        )
    }
}

/// Marks the step the death queued, if the host has not already completed it.
fn complete_choice_step(
    state: &mut State,
    context: &ExecutionContext,
    actor: &Wtf16,
    target: &Wtf16,
    note_key: &str,
    detail: &str,
) {
    let target_name = model::name_of(state, target);
    let vars = model::object(vec![("name", model::text_value(&target_name))]);
    model::with_state_object(state, |root| {
        let queue = model::field_mut(root, "night")
            .and_then(|night| model::field_mut(night, "queue"))
            .and_then(|value| match value {
                Value::Array(items) => Some(items),
                _ => None,
            });
        let Some(queue) = queue else {
            return;
        };
        let Some(step) = queue.iter_mut().find(|step| {
            model::string_eq(step, "roleId", "klutz")
                && model::string(step, "actorId").as_ref() == Some(actor)
                && !model::boolean(step, "done").unwrap_or(false)
        }) else {
            return;
        };
        model::set(
            step,
            "targetIds",
            Value::Array(vec![Value::String(target.clone())]),
        );
        model::set(step, "note", model::text_value(detail));
        model::set(step, "noteKey", model::text_value(note_key));
        model::set(step, "noteVars", vars);
        model::set(step, "done", Value::Bool(true));
        model::set(step, "completedAt", Value::String(context.at.clone()));
    });
}

fn add_choice_log(
    state: &mut State,
    context: &mut ExecutionContext,
    actor: &Wtf16,
    target: &Wtf16,
    note_key: &str,
    detail: &str,
) {
    let target_name = model::name_of(state, target);
    let log = model::object(vec![
        (
            "id",
            model::text_value(&format!(
                "log-{}-{}",
                model::log_count(state) + 1,
                context.next_id_suffix(5)
            )),
        ),
        ("at", Value::String(context.at.clone())),
        (
            "phase",
            model::text_value(&format!("День {}", model::day_number(state).max(1))),
        ),
        ("kind", model::text_value("ability")),
        (
            "title",
            model::text_value(&format!("Растяпа выбирает {target_name}")),
        ),
        ("detail", model::text_value(detail)),
        ("noteKey", model::text_value(note_key)),
        ("playerId", Value::String(actor.clone())),
        ("secret", Value::Bool(false)),
    ]);
    model::add_log(state, log);
}

fn used_flag(state: &State, actor: &Wtf16, name: &str) -> bool {
    model::player(state, actor).is_some_and(|player| used(player, name).unwrap_or(false))
}

fn used_field(state: &State, actor: &Wtf16, name: &str) -> Option<Value> {
    model::player(state, actor)
        .and_then(|player| model::get(player, "used"))
        .and_then(|used| model::get(used, name))
        .cloned()
}

fn used(player: &Value, name: &str) -> Option<bool> {
    model::get(player, "used").and_then(|used| model::boolean(used, name))
}

/// The player's real alignment: the stored `team` wins over the printed team.
fn is_good(state: &State, id: &Wtf16) -> bool {
    let stored = model::player(state, id)
        .and_then(|player| model::string(player, "team"))
        .and_then(|value| value.to_utf8().ok());
    match stored.as_deref() {
        Some(team) => team == "good",
        None => model::team_of_player(state, id).is_some_and(|team| team.is_good()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tb::model::{self, set, text_value};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 5] = ["klutz", "goon", "tinker", "gossip", "po"];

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

    fn klutz_day() -> (State, ExecutionContext) {
        prepared(true)
    }

    fn prepared(dead: bool) -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        let assign = |state: &mut State, seat: &str, role: &str, team: &str| {
            model::with_player(state, &id(seat), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "klutz", "good");
        assign(&mut state, "2", "goon", "good");
        assign(&mut state, "3", "tinker", "good");
        assign(&mut state, "4", "gossip", "good");
        assign(&mut state, "5", "po", "evil");
        model::with_state_object(&mut state, |root| {
            set(
                root,
                "script",
                model::object(vec![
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
                model::object(vec![
                    ("number", Value::Number(2.0)),
                    ("queue", Value::Array(Vec::new())),
                ]),
            );
            set(
                root,
                "day",
                model::object(vec![
                    ("number", Value::Number(1.0)),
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
        model::set_text(&mut state, "phase", "day");
        if dead {
            kill(&mut state, "1", false);
        }
        let context = context(&state);
        (state, context)
    }

    fn kill(state: &mut State, seat: &str, impaired: bool) {
        model::with_player(state, &id(seat), |player| {
            set(player, "alive", Value::Bool(false));
            set(
                player,
                "deadAt",
                model::object(vec![
                    ("phase", text_value("night")),
                    ("number", Value::Number(1.0)),
                ]),
            );
        });
        let death = model::object(vec![
            ("id", text_value("death-1-test")),
            ("playerId", Value::String(id(seat))),
            ("roleId", text_value("klutz")),
            ("cause", text_value("demon")),
            ("phase", text_value("night")),
            ("number", Value::Number(1.0)),
            ("impaired", Value::Bool(impaired)),
        ]);
        model::with_state_object(state, |root| model::push(root, "deaths", death));
    }

    fn winner_team(state: &State) -> Option<String> {
        let winner = model::get(state.value(), "winner")?;
        if matches!(winner, Value::Null) {
            return None;
        }
        model::string(winner, "team").and_then(|value| value.to_utf8().ok())
    }

    #[test]
    fn the_choice_is_a_public_day_action() {
        let (mut state, mut context) = klutz_day();

        let choice = choose(&mut state, &mut context, &id("2")).unwrap();

        assert_eq!(model::string(&choice, "targetId"), Some(id("2")));
        assert_eq!(chosen_target(&state, &id("1")), Some(id("2")));
        assert!(chosen(&state, &id("1")));
        assert!(!used_flag(&state, &id("1"), "klutzTargetEvil"));
        assert!(used_flag(&state, &id("1"), "klutzGood"));
        let log = model::array(state.value(), "log").last().unwrap();
        assert!(
            !model::boolean(log, "secret").unwrap_or(true),
            "the choice is public"
        );
        assert!(
            model::string(log, "title")
                .and_then(|value| value.to_utf8().ok())
                .is_some_and(|title| title.contains("Растяпа"))
        );
    }

    #[test]
    fn a_good_choice_does_not_lose() {
        let (mut state, mut context) = klutz_day();

        choose(&mut state, &mut context, &id("2")).unwrap();

        assert_eq!(winner_team(&state), None);
    }

    #[test]
    fn an_evil_choice_wins_for_evil() {
        let (mut state, mut context) = klutz_day();

        choose(&mut state, &mut context, &id("5")).unwrap();

        let winner = model::get(state.value(), "winner").cloned().unwrap();
        assert_eq!(model::string(&winner, "team"), Some(id("evil")));
        assert_eq!(model::string(&winner, "reason"), Some(id("klutz")));
    }

    #[test]
    fn an_evil_klutz_choosing_evil_wins_for_good() {
        let (mut state, mut context) = klutz_day();
        model::with_player(&mut state, &id("1"), |player| {
            set(player, "team", text_value("evil"));
        });

        choose(&mut state, &mut context, &id("5")).unwrap();

        let winner = model::get(state.value(), "winner").cloned().unwrap();
        assert_eq!(model::string(&winner, "team"), Some(id("good")));
        assert_eq!(model::string(&winner, "reason"), Some(id("klutz")));
    }

    #[test]
    fn no_choice_has_no_effect() {
        let (mut state, mut context) = klutz_day();

        let winner = death::check_win(&mut state, false, &mut context);

        assert!(winner.is_none());
        assert_eq!(winner_team(&state), None);
    }

    #[test]
    fn the_choice_is_made_once() {
        let (mut state, mut context) = klutz_day();
        choose(&mut state, &mut context, &id("2")).unwrap();

        let error = choose(&mut state, &mut context, &id("3")).unwrap_err();

        assert_eq!(error, ChoiceProblem::AlreadyChosen);
        assert_eq!(chosen_target(&state, &id("1")), Some(id("2")));
        assert_eq!(winner_team(&state), None);
    }

    #[test]
    fn choice_time_alignment_decides_when_a_goon_flips() {
        let (mut state, mut context) = klutz_day();
        choose(&mut state, &mut context, &id("2")).unwrap();
        model::with_player(&mut state, &id("2"), |player| {
            set(player, "team", text_value("evil"));
        });

        death::check_win(&mut state, false, &mut context);

        assert_eq!(winner_team(&state), None, "the Goon was good when chosen");
    }

    #[test]
    fn a_dead_target_is_rejected() {
        let (mut state, mut context) = klutz_day();

        let error = choose(&mut state, &mut context, &id("1")).unwrap_err();

        assert_eq!(error, ChoiceProblem::DeadTarget);
        assert!(!chosen(&state, &id("1")));
    }

    #[test]
    fn a_choice_outside_the_day_is_rejected() {
        let (mut state, mut context) = klutz_day();
        model::set_text(&mut state, "phase", "setup");

        let error = choose(&mut state, &mut context, &id("2")).unwrap_err();

        assert_eq!(error, ChoiceProblem::NotPlayable);
        assert!(chosen_target(&state, &id("1")).is_none());
    }

    #[test]
    fn the_death_queues_and_the_choice_completes_the_step() {
        let (mut state, mut context) = prepared(false);
        model::set_text(&mut state, "phase", "night");

        death::kill(&mut state, &mut context, &id("1"), "ability", "night", 2);

        assert_eq!(pending(&state), Some(id("1")));
        let steps = crate::tb::night::night_queue(&state);
        assert_eq!(
            steps
                .iter()
                .filter(|step| model::string_eq(step, "roleId", "klutz"))
                .count(),
            1,
            "the death queues exactly one Klutz step"
        );

        model::set_text(&mut state, "phase", "day");
        choose(&mut state, &mut context, &id("2")).unwrap();

        let step = crate::tb::night::night_queue(&state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "klutz"))
            .unwrap();
        assert!(model::boolean(&step, "done").unwrap_or(false));
        assert_eq!(model::string(&step, "actorId"), Some(id("1")));
        assert_eq!(winner_team(&state), None);
    }

    #[test]
    fn an_impaired_klutz_loses_nothing() {
        let (mut state, mut context) = klutz_day();
        model::with_state_object(&mut state, |root| {
            if let Some(deaths) = model::array_mut(root, "deaths")
                && let Some(death) = deaths.last_mut()
            {
                set(death, "impaired", Value::Bool(true));
            }
        });

        choose(&mut state, &mut context, &id("5")).unwrap();

        assert_eq!(winner_team(&state), None, "a drunk or poisoned Klutz fails");
        assert!(chosen(&state, &id("1")), "the choice is still spent");
    }
}
