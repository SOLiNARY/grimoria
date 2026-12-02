//! The Shabaloth (`r1790`): each night except the first, choose two players
//! who die in order. The next night the Storyteller may regurgitate one player
//! the Shabaloth chose the previous night.
//!
//! Pinned source: `docs/official/wiki/Shabaloth.r1790.wikitext`.
//! TypeScript reference: `src/core/roles/shabaloth/role.ts`.
//!
//! The two chosen players are remembered even when a death is prevented, so the
//! next night still has "a dead player you chose last night" to bring back. A
//! drunk or poisoned Shabaloth kills nobody and remembers no choice; the
//! regurgitation itself is the Storyteller's decision and does not depend on the
//! Shabaloth's impairment.

use grimoria_wire::{Value, Wtf16};

use crate::kernel::ExecutionContext;
use crate::state::State;

use super::{death, model, night};

/// Why a requested regurgitation is illegal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rejection {
    /// The player was not chosen on the immediately preceding night.
    NotPrevious,
    /// The player is not dead, so there is nothing to bring back.
    NotDead,
}

impl Rejection {
    pub fn error_code(self) -> &'static str {
        match self {
            Self::NotPrevious => "error.51",
            Self::NotDead => "error.31",
        }
    }

    pub fn reason(self) -> &'static str {
        match self {
            Self::NotPrevious => "Шабало может поднять только цель прошлой ночи.",
            Self::NotDead => "Поднять можно только мёртвого игрока.",
        }
    }
}

/// The completed night's effect, used for the step note.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outcome {
    /// The players who actually died, in the order chosen.
    pub killed: Vec<Wtf16>,
    /// The previous night's player brought back, if any.
    pub resurrected: Option<Wtf16>,
    /// A drunk or poisoned Shabaloth kills nobody and remembers no choice.
    pub impaired: bool,
}

/// The two players chosen on the immediately preceding night, if any.
pub fn previous_targets(state: &State, actor: &Wtf16) -> Vec<Wtf16> {
    let night = model::night_number(state).max(1);
    let Some(used) = model::player(state, actor).and_then(|player| model::get(player, "used"))
    else {
        return Vec::new();
    };
    if model::integer(used, "shabalothTargetsNight") != Some(night.saturating_sub(1)) {
        return Vec::new();
    }
    model::string_ids(model::array(used, "shabalothTargets"))
}

/// Regurgitates the optional previous-night player, then kills the two chosen
/// players in order. The resurrection happens before the new attack, exactly
/// like the Storyteller resolving it just before waking the Shabaloth.
pub fn resolve(
    state: &mut State,
    context: &mut ExecutionContext,
    actor: &Wtf16,
    targets: &[Wtf16],
    resurrect: Option<&Wtf16>,
    after_order: f64,
    blocked_from: Option<usize>,
) -> Result<Outcome, Rejection> {
    let night = model::night_number(state).max(1);
    let mut resurrected = None;
    if let Some(target) = resurrect {
        if !previous_targets(state, actor)
            .iter()
            .any(|chosen| chosen == target)
        {
            return Err(Rejection::NotPrevious);
        }
        if !death::resurrect(state, target) {
            return Err(Rejection::NotDead);
        }
        night::insert_resurrected_step(state, target, after_order);
        resurrected = Some(target.clone());
    }

    let impaired = crate::effects::is_impaired(state, actor, crate::effects::state_at(state));
    let end = blocked_from.unwrap_or(targets.len()).min(targets.len());
    let mut killed = Vec::new();
    if impaired && blocked_from.is_none() {
        return Ok(Outcome {
            killed,
            resurrected,
            impaired: true,
        });
    }
    for target in &targets[..end] {
        if let death::Attack::Death { player_id, .. } =
            death::resolve_attack(state, context, actor, target, None)
        {
            killed.push(player_id);
        }
    }
    if !killed.is_empty() || end == targets.len() {
        remember(state, actor, targets, night);
    }
    Ok(Outcome {
        killed,
        resurrected,
        impaired,
    })
}

fn remember(state: &mut State, actor: &Wtf16, targets: &[Wtf16], night: u32) {
    model::with_player(state, actor, |player| {
        let mut used = model::get(player, "used")
            .cloned()
            .unwrap_or_else(|| model::object(Vec::new()));
        model::set(
            &mut used,
            "shabalothTargets",
            Value::Array(targets.iter().cloned().map(Value::String).collect()),
        );
        model::set(
            &mut used,
            "shabalothTargetsNight",
            Value::Number(f64::from(night)),
        );
        model::set(player, "used", used);
    });
}

#[cfg(test)]
mod tests {
    use crate::kernel::ExecutionContext;
    use crate::state::State;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{StepProblem, complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;
    use grimoria_wire::{Value, Wtf16};

    const ROLES: [&str; 5] = [
        "shabaloth",
        "chambermaid",
        "professor",
        "gossip",
        "moonchild",
    ];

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

    fn shabaloth_night() -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        let assign = |state: &mut State, seat: &str, role: &str, team: &str| {
            model::with_player(state, &id(seat), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "shabaloth", "evil");
        assign(&mut state, "2", "chambermaid", "good");
        assign(&mut state, "3", "professor", "good");
        assign(&mut state, "4", "gossip", "good");
        assign(&mut state, "5", "moonchild", "good");
        model::with_state_object(&mut state, |root| {
            set(
                root,
                "script",
                object(vec![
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
                object(vec![
                    ("number", Value::Number(2.0)),
                    ("queue", Value::Array(Vec::new())),
                ]),
            );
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
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "night");
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    /// The same night with seat 5 turned into a living Goon. The Shabaloth's
    /// queue is unaffected: the Moonchild seat never has its own wake.
    fn goon_night() -> (State, ExecutionContext) {
        let (mut state, context) = shabaloth_night();
        model::with_player(&mut state, &id("5"), |player| {
            set(player, "roleId", text_value("goon"));
            set(player, "team", text_value("good"));
        });
        (state, context)
    }

    fn goon_drunk_active(state: &State, target: &Wtf16) -> bool {
        model::array(state.value(), "effects").iter().any(|effect| {
            model::string_eq(effect, "bmr", "goon")
                && model::string(effect, "targetId").as_ref() == Some(target)
                && model::boolean(effect, "active").unwrap_or(false)
        })
    }

    fn advance_to(state: &mut State, context: &mut ExecutionContext, night: u32) {
        model::with_state_object(state, |root| {
            let current = model::field_mut(root, "night").unwrap();
            set(current, "number", Value::Number(f64::from(night)));
            set(current, "queue", Value::Array(Vec::new()));
            model::remove(current, "blocked");
            model::remove(current, "woke");
            if let Some(day) = model::field_mut(root, "day") {
                set(day, "number", Value::Number(f64::from(night)));
            }
        });
        start_night(state, context).unwrap();
    }

    fn shabaloth_step(state: &State) -> Value {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "shabaloth"))
            .expect("the Shabaloth wakes")
    }

    fn complete(
        state: &mut State,
        context: &mut ExecutionContext,
        targets: &[&str],
        resurrect: Option<&str>,
    ) -> Result<Value, StepProblem> {
        let key = model::string(&shabaloth_step(state), "key")
            .unwrap()
            .to_utf8()
            .unwrap();
        let mut options = vec![(
            "targetIds",
            Value::Array(targets.iter().map(|target| text_value(target)).collect()),
        )];
        if let Some(target) = resurrect {
            options.push(("resurrectId", text_value(target)));
        }
        complete_step(state, context, &key, &object(options))
    }

    fn used_texts(state: &State, seat: &str, field: &str) -> Vec<String> {
        model::player(state, &id(seat))
            .and_then(|player| model::get(player, "used"))
            .map(|used| {
                model::array(used, field)
                    .iter()
                    .filter_map(|value| match value {
                        Value::String(value) => value.to_utf8().ok(),
                        _ => None,
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    fn used_night(state: &State, seat: &str, field: &str) -> Option<u32> {
        model::player(state, &id(seat))
            .and_then(|player| model::get(player, "used"))
            .and_then(|used| model::integer(used, field))
    }

    #[test]
    fn two_chosen_players_die_in_order() {
        let (mut state, mut context) = shabaloth_night();

        complete(&mut state, &mut context, &["2", "3"], None).unwrap();

        assert!(!model::is_alive(&state, &id("2")));
        assert!(!model::is_alive(&state, &id("3")));
        let deaths: Vec<String> = model::array(state.value(), "deaths")
            .iter()
            .filter_map(|death| model::string(death, "playerId"))
            .filter_map(|value| value.to_utf8().ok())
            .collect();
        assert_eq!(deaths, ["2", "3"]);
        assert_eq!(used_texts(&state, "1", "shabalothTargets"), ["2", "3"]);
        assert_eq!(used_night(&state, "1", "shabalothTargetsNight"), Some(2));
    }

    #[test]
    fn the_optional_regurgitation_revives_a_previous_victim_and_restores_an_ability() {
        let (mut state, mut context) = shabaloth_night();
        complete(&mut state, &mut context, &["2", "3"], None).unwrap();
        model::mark_used(&mut state, &id("2"), "fool");
        advance_to(&mut state, &mut context, 3);

        complete(&mut state, &mut context, &["4", "5"], Some("2")).unwrap();

        assert!(model::is_alive(&state, &id("2")));
        assert!(
            !model::used_flag(&state, &id("2"), "fool"),
            "the regurgitated player regains a used once-per-game ability"
        );
    }

    #[test]
    fn no_regurgitation_leaves_the_previous_victims_dead() {
        let (mut state, mut context) = shabaloth_night();
        complete(&mut state, &mut context, &["2", "3"], None).unwrap();
        advance_to(&mut state, &mut context, 3);

        complete(&mut state, &mut context, &["4", "5"], None).unwrap();

        assert!(!model::is_alive(&state, &id("2")));
        assert!(!model::is_alive(&state, &id("3")));
        assert!(!model::is_alive(&state, &id("4")));
        assert!(!model::is_alive(&state, &id("5")));
    }

    #[test]
    fn the_regurgitated_player_can_wake_later_that_night() {
        let (mut state, mut context) = shabaloth_night();
        complete(&mut state, &mut context, &["2", "3"], None).unwrap();
        model::mark_used(&mut state, &id("3"), "professor");
        advance_to(&mut state, &mut context, 3);
        let shabaloth_order = model::number(&shabaloth_step(&state), "order").unwrap();

        complete(&mut state, &mut context, &["4", "5"], Some("3")).unwrap();

        assert!(model::is_alive(&state, &id("3")));
        let professor = night_queue(&state)
            .into_iter()
            .find(|step| {
                model::string_eq(step, "roleId", "professor")
                    && model::string(step, "actorId").as_ref() == Some(&id("3"))
            })
            .expect("the regurgitated Professor wakes later tonight");
        assert!(model::number(&professor, "order").unwrap() > shabaloth_order);
        assert!(!model::boolean(&professor, "done").unwrap_or(true));
        assert!(!model::used_flag(&state, &id("3"), "professor"));
    }

    #[test]
    fn a_player_who_was_not_chosen_last_night_is_not_regurgitated() {
        let (mut state, mut context) = shabaloth_night();
        complete(&mut state, &mut context, &["2", "3"], None).unwrap();
        advance_to(&mut state, &mut context, 3);

        let error = complete(&mut state, &mut context, &["4", "5"], Some("5")).unwrap_err();

        match error {
            StepProblem::Rejected { error_code, .. } => assert_eq!(error_code, "error.51"),
            other => panic!("expected a rejection, got {other:?}"),
        }
        assert!(model::is_alive(&state, &id("5")));
        assert!(model::is_alive(&state, &id("4")));
    }

    #[test]
    fn a_shabaloth_choosing_the_goon_second_kills_only_the_earlier_target() {
        let (mut state, mut context) = goon_night();
        let goon = id("5");

        complete(&mut state, &mut context, &["2", "5"], None).unwrap();

        assert!(!model::is_alive(&state, &id("2")));
        assert!(
            model::is_alive(&state, &goon),
            "the Goon target is not attacked"
        );
        assert_eq!(model::alignment_of_player(&state, &goon), Some("evil"));
        assert!(goon_drunk_active(&state, &id("1")));
    }

    #[test]
    fn a_shabaloth_choosing_the_goon_first_kills_neither_target() {
        let (mut state, mut context) = goon_night();
        let goon = id("5");

        complete(&mut state, &mut context, &["5", "2"], None).unwrap();

        assert!(model::is_alive(&state, &goon));
        assert!(model::is_alive(&state, &id("2")));
        assert_eq!(model::alignment_of_player(&state, &goon), Some("evil"));
        assert!(goon_drunk_active(&state, &id("1")));
    }
}
