//! The Moonchild (Bad Moon Rising).
//!
//! Pinned source: `docs/official/wiki/Moonchild.r1783.wikitext`.
//!
//! "When you learn that you died, publicly choose 1 alive player. Tonight, if it
//! was a good player, they die."
//!
//! The choice is a public day action made as soon as the death is learned. Both
//! alignments are frozen at that moment: a Goon that turns evil later still
//! dies, and an evil target still survives. The night step only resolves the
//! stored choice, once.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{is_impaired, state_at};
use crate::kernel::ExecutionContext;
use crate::state::State;

use super::{death, model};

/// A refused public choice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChoiceProblem {
    /// The Moonchild chooses during the day, after learning of the death.
    NotDay,
    /// No dead, unresolved Moonchild is waiting to choose.
    NoMoonchild,
    /// The Moonchild already made their one choice.
    AlreadyChosen,
    /// The chosen player does not exist or is not alive.
    DeadTarget,
}

impl ChoiceProblem {
    pub fn error_code(self) -> &'static str {
        match self {
            Self::NotDay => "error.7",
            Self::NoMoonchild | Self::AlreadyChosen => "error.29",
            Self::DeadTarget => "error.31",
        }
    }

    pub fn reason(self) -> &'static str {
        match self {
            Self::NotDay => "Сейчас не день.",
            Self::NoMoonchild => "Дитя Луны не может выбрать.",
            Self::AlreadyChosen => "Дитя Луны уже выбрало игрока.",
            Self::DeadTarget => "Цель должна быть живой.",
        }
    }
}

/// What one resolved night means.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The chosen player was good and dies.
    Killed,
    /// No public choice was recorded.
    NoChoice,
    /// The chosen player was evil when chosen.
    TargetEvil,
    /// The Moonchild was evil when choosing.
    MoonchildEvil,
    /// The chosen player is already dead.
    TargetDead,
    /// The Moonchild was drunk or poisoned at resolution.
    Impaired,
}

/// The dead Moonchild whose death has not been resolved yet.
pub fn pending(state: &State) -> Option<Wtf16> {
    model::ordered(state)
        .into_iter()
        .find(|(_, player)| {
            model::role_of(player).as_deref() == Some("moonchild")
                && !model::boolean(player, "alive").unwrap_or(false)
                && !resolved_state(player)
        })
        .map(|(id, _)| id)
}

/// Whether this Moonchild's death trigger was already resolved.
pub fn resolved(state: &State, actor: &Wtf16) -> bool {
    model::player(state, actor).is_some_and(resolved_state)
}

/// The public choice recorded on the Moonchild's seat, if any.
pub fn recorded_target(state: &State, actor: &Wtf16) -> Option<Wtf16> {
    used_field(state, actor, "moonchildTarget").and_then(|value| match value {
        Value::String(target) => Some(target),
        _ => None,
    })
}

/// The public day choice. It freezes the Moonchild's alignment and the chosen
/// player's alignment now; the night only resolves what was chosen.
pub fn choose(
    state: &mut State,
    context: &mut ExecutionContext,
    target: &Wtf16,
) -> Result<Value, ChoiceProblem> {
    if model::phase(state) != "day" {
        return Err(ChoiceProblem::NotDay);
    }
    let Some(actor) = pending(state) else {
        return Err(ChoiceProblem::NoMoonchild);
    };
    if recorded_target(state, &actor).is_some() || resolved(state, &actor) {
        return Err(ChoiceProblem::AlreadyChosen);
    }
    if !model::is_alive(state, target) {
        return Err(ChoiceProblem::DeadTarget);
    }
    let target_good = is_good(state, target);
    let moonchild_good = is_good(state, &actor);
    store_choice(state, &actor, target, target_good, moonchild_good);
    add_choice_log(state, context, &actor, target, target_good);
    let name = model::name_of(state, target);
    Ok(model::object(vec![
        ("targetId", Value::String(target.clone())),
        ("name", Value::String(model::name_value(state, target))),
        ("evil", Value::Bool(!target_good)),
        ("moonchildId", Value::String(actor)),
        ("nameText", model::text_value(&name)),
    ]))
}

/// Resolves the stored choice at night. The target is never taken from the
/// night step, and the choice-time alignments are the stored ones.
pub fn resolve(state: &mut State, context: &mut ExecutionContext, actor: &Wtf16) -> Outcome {
    let Some(target) = recorded_target(state, actor) else {
        return Outcome::NoChoice;
    };
    let target_good = used_bool(state, actor, "moonchildTargetEvil")
        .map(|evil| !evil)
        .unwrap_or_else(|| is_good(state, &target));
    let moonchild_good =
        used_bool(state, actor, "moonchildGood").unwrap_or_else(|| is_good(state, actor));
    mark_resolved(state, actor);
    if is_impaired(state, actor, state_at(state)) {
        return Outcome::Impaired;
    }
    if !moonchild_good {
        return Outcome::MoonchildEvil;
    }
    if !target_good {
        return Outcome::TargetEvil;
    }
    if !model::is_alive(state, &target) {
        return Outcome::TargetDead;
    }
    let number = model::night_number(state).max(1);
    death::kill(state, context, &target, "ability", "night", number);
    Outcome::Killed
}

fn store_choice(
    state: &mut State,
    actor: &Wtf16,
    target: &Wtf16,
    target_good: bool,
    moonchild_good: bool,
) {
    model::with_player(state, actor, |player| {
        if let Some(used) = model::field_mut(player, "used") {
            model::set(used, "moonchildTarget", Value::String(target.clone()));
            model::set(used, "moonchildTargetEvil", Value::Bool(!target_good));
            model::set(used, "moonchildGood", Value::Bool(moonchild_good));
        } else {
            model::set(
                player,
                "used",
                model::object(vec![
                    ("moonchildTarget", Value::String(target.clone())),
                    ("moonchildTargetEvil", Value::Bool(!target_good)),
                    ("moonchildGood", Value::Bool(moonchild_good)),
                ]),
            );
        }
    });
}

fn mark_resolved(state: &mut State, actor: &Wtf16) {
    model::with_player(state, actor, |player| {
        if let Some(used) = model::field_mut(player, "used") {
            model::set(used, "moonchildResolved", Value::Bool(true));
        } else {
            model::set(
                player,
                "used",
                model::object(vec![("moonchildResolved", Value::Bool(true))]),
            );
        }
    });
}

fn add_choice_log(
    state: &mut State,
    context: &mut ExecutionContext,
    actor: &Wtf16,
    target: &Wtf16,
    target_good: bool,
) {
    let target_name = model::name_of(state, target);
    let detail = if target_good {
        "Если цель добрая, она умрёт следующей ночью."
    } else {
        "Цель злая: проклятие не сработает."
    };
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
            model::text_value(&format!("Дитя Луны выбирает {target_name}")),
        ),
        ("detail", model::text_value(detail)),
        ("playerId", Value::String(actor.clone())),
        ("secret", Value::Bool(false)),
    ]);
    model::add_log(state, log);
}

fn resolved_state(player: &Value) -> bool {
    model::get(player, "used")
        .and_then(|used| model::boolean(used, "moonchildResolved"))
        .unwrap_or(false)
}

fn used_field(state: &State, actor: &Wtf16, name: &str) -> Option<Value> {
    model::player(state, actor)
        .and_then(|player| model::get(player, "used"))
        .and_then(|used| model::get(used, name))
        .cloned()
}

fn used_bool(state: &State, actor: &Wtf16, name: &str) -> Option<bool> {
    used_field(state, actor, name).and_then(|value| match value {
        Value::Bool(value) => Some(value),
        _ => None,
    })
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
    use crate::tb::night::{StepProblem, build_queue, complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 5] = ["moonchild", "goon", "tinker", "gossip", "po"];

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

    fn moonchild_day() -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        let assign = |state: &mut State, seat: &str, role: &str, team: &str| {
            model::with_player(state, &id(seat), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "moonchild", "good");
        assign(&mut state, "2", "goon", "good");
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
        kill(&mut state, "1");
        let context = context(&state);
        (state, context)
    }

    fn kill(state: &mut State, seat: &str) {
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
    }

    fn step(state: &State) -> Value {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "moonchild"))
            .expect("the chosen Moonchild is queued on the next night")
    }

    fn resolve_night(
        state: &mut State,
        context: &mut ExecutionContext,
    ) -> Result<Value, StepProblem> {
        let step = step(state);
        let key = model::string(&step, "key").unwrap().to_utf8().unwrap();
        // TS sets the step target from the public day choice (`bmr.ts:339`).
        let targets = model::array(&step, "targetIds").to_vec();
        complete_step(
            state,
            context,
            &key,
            &model::object(vec![("targetIds", Value::Array(targets))]),
        )
    }

    #[test]
    fn the_choice_is_a_public_day_action() {
        let (mut state, mut context) = moonchild_day();

        let choice = choose(&mut state, &mut context, &id("2")).unwrap();

        assert_eq!(model::string(&choice, "targetId"), Some(id("2")));
        assert_eq!(recorded_target(&state, &id("1")), Some(id("2")));
        assert_eq!(
            used_bool(&state, &id("1"), "moonchildTargetEvil"),
            Some(false)
        );
        assert_eq!(used_bool(&state, &id("1"), "moonchildGood"), Some(true));
        let log = model::array(state.value(), "log").last().unwrap();
        assert!(!model::boolean(log, "secret").unwrap_or(true));
        assert!(
            model::string(log, "title")
                .and_then(|value| value.to_utf8().ok())
                .is_some_and(|title| title.contains("Дитя Луны"))
        );
    }

    #[test]
    fn a_good_choice_dies_at_night() {
        let (mut state, mut context) = moonchild_day();
        choose(&mut state, &mut context, &id("2")).unwrap();
        start_night(&mut state, &mut context).unwrap();

        resolve_night(&mut state, &mut context).unwrap();

        assert!(!model::is_alive(&state, &id("2")));
        assert!(resolved(&state, &id("1")));
    }

    #[test]
    fn an_evil_target_does_nothing() {
        let (mut state, mut context) = moonchild_day();
        choose(&mut state, &mut context, &id("5")).unwrap();
        start_night(&mut state, &mut context).unwrap();

        resolve_night(&mut state, &mut context).unwrap();

        assert!(model::is_alive(&state, &id("5")));
        assert!(resolved(&state, &id("1")));
    }

    #[test]
    fn choice_time_alignment_decides_when_a_goon_flips() {
        let (mut state, mut context) = moonchild_day();
        choose(&mut state, &mut context, &id("2")).unwrap();
        model::with_player(&mut state, &id("2"), |player| {
            set(player, "team", text_value("evil"));
        });
        start_night(&mut state, &mut context).unwrap();

        resolve_night(&mut state, &mut context).unwrap();

        assert!(
            !model::is_alive(&state, &id("2")),
            "the Goon was good when chosen, so the curse still kills"
        );
    }

    #[test]
    fn an_evil_moonchild_curses_nobody() {
        let (mut state, mut context) = moonchild_day();
        model::with_player(&mut state, &id("1"), |player| {
            set(player, "team", text_value("evil"));
        });
        choose(&mut state, &mut context, &id("2")).unwrap();
        start_night(&mut state, &mut context).unwrap();

        resolve_night(&mut state, &mut context).unwrap();

        assert!(model::is_alive(&state, &id("2")));
        assert_eq!(used_bool(&state, &id("1"), "moonchildGood"), Some(false));
    }

    #[test]
    fn no_choice_means_no_night_step_and_no_death() {
        let (mut state, mut context) = moonchild_day();

        start_night(&mut state, &mut context).unwrap();

        assert!(
            build_queue(&state)
                .iter()
                .all(|step| !model::string_eq(step, "roleId", "moonchild")),
            "an unchosen Moonchild wakes for nothing"
        );
        assert!(model::is_alive(&state, &id("2")));
    }

    #[test]
    fn a_second_choice_is_rejected() {
        let (mut state, mut context) = moonchild_day();
        choose(&mut state, &mut context, &id("2")).unwrap();

        let error = choose(&mut state, &mut context, &id("3")).unwrap_err();

        assert_eq!(error, ChoiceProblem::AlreadyChosen);
        assert_eq!(recorded_target(&state, &id("1")), Some(id("2")));
    }

    #[test]
    fn no_choice_at_night_rejects_the_step_target() {
        let (mut state, mut context) = moonchild_day();
        choose(&mut state, &mut context, &id("2")).unwrap();
        start_night(&mut state, &mut context).unwrap();
        // bmr.ts:339 copies the public choice onto the night step, so the host
        // cannot point it at a different player.
        let step = step(&state);
        assert_eq!(
            model::string_ids(model::array(&step, "targetIds")),
            vec![id("2")]
        );
        let key = model::string(&step, "key").unwrap().to_utf8().unwrap();

        complete_step(
            &mut state,
            &mut context,
            &key,
            &model::object(vec![("targetIds", Value::Array(vec![text_value("3")]))]),
        )
        .unwrap();
        // The stored public choice resolves; the payload cannot redirect it.
        assert!(!model::is_alive(&state, &id("2")));
        assert!(model::is_alive(&state, &id("3")));
    }

    #[test]
    fn a_choice_outside_the_day_is_rejected() {
        let (mut state, mut context) = moonchild_day();
        model::set_text(&mut state, "phase", "night");

        let error = choose(&mut state, &mut context, &id("2")).unwrap_err();

        assert_eq!(error, ChoiceProblem::NotDay);
        assert!(recorded_target(&state, &id("1")).is_none());
    }

    #[test]
    fn the_moonchilds_own_death_does_not_trigger_twice() {
        let (mut state, mut context) = moonchild_day();
        choose(&mut state, &mut context, &id("2")).unwrap();
        start_night(&mut state, &mut context).unwrap();
        resolve_night(&mut state, &mut context).unwrap();
        let deaths = model::array(state.value(), "deaths").len();

        assert!(pending(&state).is_none());
        assert!(
            build_queue(&state)
                .iter()
                .all(|step| !model::string_eq(step, "roleId", "moonchild")),
            "a resolved Moonchild does not wake again"
        );
        assert_eq!(model::array(state.value(), "deaths").len(), deaths);
        model::set_text(&mut state, "phase", "day");
        assert_eq!(
            choose(&mut state, &mut context, &id("3")).unwrap_err(),
            ChoiceProblem::NoMoonchild
        );
    }
}
