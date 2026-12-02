//! The Philosopher (`r2421`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Philosopher.r2421.wikitext`.
//! TypeScript reference: `src/core/roles/philosopher/role.ts` and
//! `src/core/engine/sv.ts` (`philosopherAbilityStep`).
//!
//! "Once per game, at night, choose a good character: gain that ability. If
//! this character is in play, they are drunk." The chosen character is always
//! stored on the seat as `used.philosopherAbility`. The night queue inserts
//! the borrowed wake at the character's printed slot, or right after the
//! Philosopher's step for a first-night-only ability chosen later. A character
//! in play additionally makes its holder drunk for as long as the Philosopher
//! lives and is not impaired. The choice is optional, so an unspent
//! Philosopher may skip the step. A drunk or poisoned Philosopher spends the
//! ability without effect.

use grimoria_wire::{Value, Wtf16};

use crate::state::State;

use super::model::{self, object, set, text_value};

/// The step note key shared with the pinned text.
pub const NOTE_KEY: &str = "note.philosopherAbility";

/// Why a Philosopher choice is illegal.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem {
    pub error_code: &'static str,
    pub reason: String,
}

impl Problem {
    fn new(error_code: &'static str, reason: &str) -> Self {
        Self {
            error_code,
            reason: reason.to_string(),
        }
    }
}

/// What a completed Philosopher step produced.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The ability was gained and the borrowed wake may be queued.
    Gained,
    /// The chosen character was in play, so its holder is drunk instead.
    Held,
    /// The ability was spent but had no effect (drunk or poisoned).
    Impaired,
}

/// The ability borrowed from the Philosopher, if any.
pub fn borrowed(state: &State, actor: &Wtf16) -> Option<String> {
    model::player(state, actor)
        .and_then(|player| model::get(player, "used"))
        .and_then(|used| model::string(used, "philosopherAbility"))
        .and_then(|value| value.to_utf8().ok())
}

/// The character made drunk by the Philosopher, if any.
pub fn held(state: &State, actor: &Wtf16) -> Option<String> {
    model::player(state, actor)
        .and_then(|player| model::get(player, "used"))
        .and_then(|used| model::string(used, "philosopherHeld"))
        .and_then(|value| value.to_utf8().ok())
}

/// Whether the once-per-game ability is already spent.
pub fn spent(state: &State, actor: &Wtf16) -> bool {
    model::used_flag(state, actor, "philosopher")
}

/// Recomputes which character holder is drunk because a Philosopher borrowed
/// that ability. A holder leaving play ends the drink; a new holder starts it.
pub fn reconcile_drunk(state: &mut State) {
    let mut wanted: Vec<(Wtf16, Wtf16)> = Vec::new();
    for (id, player) in model::ordered(state) {
        if model::role_of(&player).as_deref() != Some("philosopher") {
            continue;
        }
        let Some(ability) = model::get(&player, "used")
            .and_then(|used| model::string(used, "philosopherAbility"))
            .and_then(|value| value.to_utf8().ok())
        else {
            continue;
        };
        let Some((owner, _)) = model::ordered(state)
            .into_iter()
            .find(|(_, holder)| model::role_of(holder).as_deref() == Some(ability.as_str()))
        else {
            continue;
        };
        wanted.push((id.clone(), owner.clone()));
    }
    model::with_state_object(state, |root| {
        let Some(effects) = model::array_mut(root, "effects") else {
            return;
        };
        for effect in effects.iter_mut() {
            if !model::boolean(effect, "philosopher").unwrap_or(false) {
                continue;
            }
            let id = model::string(effect, "id").unwrap_or_default();
            let keep = wanted.iter().any(|(philosopher, owner)| {
                id.to_utf8().ok() == Some(effect_id(philosopher, owner))
            });
            if !keep {
                model::set(effect, "active", Value::Bool(false));
            }
        }
    });
    let at = crate::effects::state_at(state);
    for (philosopher, owner) in wanted {
        let id = effect_id(&philosopher, &owner);
        let existing = model::array(state.value(), "effects")
            .iter()
            .position(|effect| model::string_eq(effect, "id", &id));
        if let Some(index) = existing {
            model::with_state_object(state, |root| {
                if let Some(Value::Array(effects)) = model::field_mut(root, "effects")
                    && let Some(effect) = effects.get_mut(index)
                {
                    model::set(effect, "active", Value::Bool(true));
                    model::set(effect, "targetId", Value::String(owner.clone()));
                    model::set(
                        effect,
                        "start",
                        object(vec![
                            (
                                "phase",
                                text_value(match at.phase {
                                    crate::effects::AtPhase::Night => "night",
                                    crate::effects::AtPhase::Day => "day",
                                }),
                            ),
                            ("number", Value::Number(f64::from(at.number))),
                        ]),
                    );
                }
            });
        } else {
            let effect = object(vec![
                ("id", Value::String(Wtf16::from_utf8(&id))),
                ("kind", text_value("drunk")),
                ("philosopher", Value::Bool(true)),
                ("sourceId", Value::String(philosopher.clone())),
                ("targetId", Value::String(owner.clone())),
                (
                    "start",
                    object(vec![
                        (
                            "phase",
                            text_value(match at.phase {
                                crate::effects::AtPhase::Night => "night",
                                crate::effects::AtPhase::Day => "day",
                            }),
                        ),
                        ("number", Value::Number(f64::from(at.number))),
                    ]),
                ),
                ("expires", Value::Null),
                ("active", Value::Bool(true)),
            ]);
            model::with_state_object(state, |root| {
                model::push(root, "effects", effect);
            });
        }
    }
}

fn effect_id(philosopher: &Wtf16, owner: &Wtf16) -> String {
    format!(
        "eff-philosopher-{}-{}",
        philosopher.to_utf8().unwrap_or_default(),
        owner.to_utf8().unwrap_or_default()
    )
}

/// Whether any seat already holds the chosen character.
fn in_play(state: &State, character: &str) -> bool {
    model::ordered(state)
        .into_iter()
        .any(|(_, player)| model::role_of(&player).as_deref() == Some(character))
}

/// Validates the chosen character before anything is spent.
pub fn choice_problem(state: &State, actor: &Wtf16, character: &str) -> Option<Problem> {
    if spent(state, actor) {
        return Some(Problem::new(
            "error.30",
            "Философ уже использовал свою способность.",
        ));
    }
    let Some(definition) = crate::registry::character(character) else {
        return Some(Problem::new("error.31", "Персонаж не найден."));
    };
    if !definition.team.is_good() {
        return Some(Problem::new("error.2", "Выберите доброго персонажа."));
    }
    None
}

/// Records the choice. The once-per-game flag is spent even when impaired;
/// only an unimpaired Philosopher actually gains the borrowed ability.
pub fn resolve(
    state: &mut State,
    actor: &Wtf16,
    character: &str,
    persistent_drunk: bool,
) -> Result<Outcome, Problem> {
    if let Some(problem) = choice_problem(state, actor, character) {
        return Err(problem);
    }
    model::mark_used(state, actor, "philosopher");
    if crate::effects::is_impaired(state, actor, crate::effects::state_at(state)) {
        return Ok(Outcome::Impaired);
    }
    // The Philosopher gains the ability for every choice (Philosopher r2421).
    model::with_player(state, actor, |player| {
        let mut used = model::get(player, "used")
            .cloned()
            .unwrap_or_else(|| object(Vec::new()));
        set(&mut used, "philosopherAbility", text_value(character));
        set(player, "used", used);
    });
    if in_play(state, character) {
        // The holder is drunk while the Philosopher lives and is not impaired
        // (Philosopher r2421). The effect has no expiry: the shared activity
        // check ends it when the source dies or becomes impaired.
        model::with_player(state, actor, |player| {
            let mut used = model::get(player, "used")
                .cloned()
                .unwrap_or_else(|| object(Vec::new()));
            set(&mut used, "philosopherHeld", text_value(character));
            set(player, "used", used);
        });
        let at = crate::effects::state_at(state);
        let expires = if persistent_drunk {
            None
        } else {
            Some(crate::effects::DeadAt {
                phase: crate::effects::AtPhase::Night,
                number: model::night_number(state).max(1) + 1,
            })
        };
        let holders: Vec<Wtf16> = model::ordered(state)
            .into_iter()
            .filter(|(_, player)| model::role_of(player).as_deref() == Some(character))
            .map(|(id, _)| id)
            .collect();
        for holder in holders {
            crate::effects::add_player_effect(state, "drunk", actor, &holder, at, expires);
        }
        return Ok(Outcome::Held);
    }
    Ok(Outcome::Gained)
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{build_queue, complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 7] = [
        "philosopher",
        "dreamer",
        "oracle",
        "chef",
        "clockmaker",
        "artist",
        "fanggu",
    ];

    fn w(text: &str) -> Wtf16 {
        Wtf16::from_utf8(text)
    }

    fn assign(state: &mut State, seat: &str, role: &str, team: &str) {
        model::with_player(state, &w(seat), |player| {
            set(player, "name", text_value(&format!("P{seat}")));
            set(player, "roleId", text_value(role));
            set(player, "team", text_value(team));
        });
    }

    /// Seat 1 is the Philosopher, 2 the Dreamer, 3 the Oracle, 4 the Chef and
    /// 5 a Fang Gu. The Clockmaker and the Artist are in the script but not in
    /// play, so they are legal choices.
    fn night_state(night: u32) -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        assign(&mut state, "1", "philosopher", "good");
        assign(&mut state, "2", "dreamer", "good");
        assign(&mut state, "3", "oracle", "good");
        assign(&mut state, "4", "chef", "good");
        assign(&mut state, "5", "fanggu", "evil");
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
                    ("number", Value::Number(f64::from(night))),
                    ("queue", Value::Array(Vec::new())),
                ]),
            );
            set(
                root,
                "day",
                object(vec![("number", Value::Number(f64::from(night)))]),
            );
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "night");
        let mut context = ExecutionContext::new(
            w("cmd"),
            w("2026-12-02T00:00:00.000Z"),
            w(crate::rulesets::FROZEN_DEFINITION),
            &w("fp"),
            &state,
        );
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn philosopher_step(state: &State) -> (Value, String) {
        let step = night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "philosopher"))
            .expect("the Philosopher wakes");
        let key = model::string(&step, "key")
            .and_then(|key| key.to_utf8().ok())
            .expect("the step has a key");
        (step, key)
    }

    fn options(character: &str) -> Value {
        object(vec![(
            "given",
            object(vec![("character", text_value(character))]),
        )])
    }

    fn borrow(
        state: &mut State,
        context: &mut ExecutionContext,
        character: &str,
    ) -> Result<Value, crate::tb::night::StepProblem> {
        let (_, key) = philosopher_step(state);
        complete_step(state, context, &key, &options(character))
    }

    fn add_drunk(state: &mut State, target: &str) {
        model::with_state_object(state, |root| {
            set(
                root,
                "effects",
                Value::Array(vec![object(vec![
                    ("id", text_value("eff-drunk")),
                    ("kind", text_value("drunk")),
                    ("sourceId", text_value("2")),
                    ("targetId", text_value(target)),
                    (
                        "start",
                        object(vec![
                            ("phase", text_value("night")),
                            ("number", Value::Number(1.0)),
                        ]),
                    ),
                    ("active", Value::Bool(true)),
                ])]),
            );
        });
    }

    #[test]
    fn the_borrowed_ability_is_recorded_and_spent() {
        let (mut state, mut context) = night_state(1);

        let completed = borrow(&mut state, &mut context, "clockmaker").unwrap();

        assert_eq!(
            super::borrowed(&state, &w("1")),
            Some("clockmaker".to_string())
        );
        assert!(spent(&state, &w("1")));
        assert_eq!(
            model::get(&completed, "given").and_then(|given| model::string(given, "character")),
            Some(w("clockmaker"))
        );
    }

    #[test]
    fn the_borrowed_wake_is_inserted_at_the_chosen_slot() {
        let (mut state, mut context) = night_state(1);
        borrow(&mut state, &mut context, "clockmaker").unwrap();

        let queue = night_queue(&state);
        let philosopher = queue
            .iter()
            .find(|step| model::string_eq(step, "roleId", "philosopher"))
            .expect("the Philosopher step stays");
        let borrowed = queue
            .iter()
            .find(|step| {
                model::string_eq(step, "roleId", "clockmaker")
                    && model::string(step, "actorId").as_ref() == Some(&w("1"))
            })
            .expect("the borrowed Clockmaker wakes");
        let dreamer = queue
            .iter()
            .find(|step| model::string_eq(step, "roleId", "dreamer"))
            .expect("the Dreamer wakes");
        assert!(
            model::number(borrowed, "order").unwrap()
                > model::number(philosopher, "order").unwrap(),
            "the borrowed wake follows the Philosopher"
        );
        assert!(
            model::number(borrowed, "order").unwrap() < model::number(dreamer, "order").unwrap(),
            "the borrowed Clockmaker wakes in its own slot"
        );
        assert_eq!(model::string(borrowed, "infoKind"), Some(w("number")));

        // The marker rebuilds the same wake on a later queue build.
        assert!(build_queue(&state).iter().any(|step| {
            model::string_eq(step, "roleId", "clockmaker")
                && model::string(step, "actorId").as_ref() == Some(&w("1"))
        }));
    }

    #[test]
    fn an_in_play_character_grants_the_ability_and_makes_its_holder_drunk() {
        let (mut state, mut context) = night_state(1);

        let completed = borrow(&mut state, &mut context, "dreamer").unwrap();

        assert!(spent(&state, &w("1")));
        assert_eq!(
            super::borrowed(&state, &w("1")).as_deref(),
            Some("dreamer"),
            "the pinned text grants the ability even when it is in play"
        );
        assert_eq!(super::held(&state, &w("1")).as_deref(), Some("dreamer"));
        assert!(crate::effects::is_impaired(
            &state,
            &w("2"),
            crate::effects::state_at(&state)
        ));
        let vars = crate::tb::model::get(&completed, "noteVars").expect("note variables");
        assert_eq!(
            crate::tb::model::string(vars, "drunk").and_then(|value| value.to_utf8().ok()),
            Some("P2".to_string()),
            "the note names the drunk holder"
        );
    }

    #[test]
    fn the_holder_becomes_sober_when_the_philosopher_dies() {
        let (mut state, mut context) = night_state(1);
        borrow(&mut state, &mut context, "dreamer").unwrap();
        assert!(crate::effects::is_impaired(
            &state,
            &w("2"),
            crate::effects::state_at(&state)
        ));

        let _ = crate::tb::death::kill(&mut state, &mut context, &w("1"), "night", "night", 1);

        assert!(!crate::effects::is_impaired(
            &state,
            &w("2"),
            crate::effects::state_at(&state)
        ));
    }

    #[test]
    fn the_philosopher_may_decline_and_keep_the_ability() {
        let (mut state, mut context) = night_state(1);
        let (_, key) = philosopher_step(&state);

        crate::tb::night::skip_step(&mut state, &mut context, &key, &w(""), false)
            .expect("the optional choice may be skipped");

        assert!(!spent(&state, &w("1")));
        assert_eq!(super::borrowed(&state, &w("1")), None);
    }

    #[test]
    fn a_drunk_philosopher_spends_without_gaining_the_ability() {
        let (mut state, mut context) = night_state(1);
        add_drunk(&mut state, "1");

        borrow(&mut state, &mut context, "clockmaker").unwrap();

        assert!(spent(&state, &w("1")));
        assert_eq!(super::borrowed(&state, &w("1")), None);
        assert!(night_queue(&state).iter().all(|step| {
            !(model::string_eq(step, "roleId", "clockmaker")
                && model::string(step, "actorId").as_ref() == Some(&w("1")))
        }));
    }

    #[test]
    fn the_ability_is_once_per_game() {
        let (mut state, mut context) = night_state(1);
        borrow(&mut state, &mut context, "clockmaker").unwrap();

        // A spent Philosopher never wakes again.
        assert!(build_queue(&state).iter().all(|step| !model::string_eq(
            step,
            "roleId",
            "philosopher"
        )));

        // A stale step left in the queue is refused too.
        let (mut stale, mut stale_context) = night_state(2);
        let (_, key) = philosopher_step(&stale);
        model::mark_used(&mut stale, &w("1"), "philosopher");
        let problem = complete_step(&mut stale, &mut stale_context, &key, &options("clockmaker"))
            .expect_err("a spent Philosopher cannot choose again");
        match problem {
            crate::tb::night::StepProblem::Rejected { error_code, .. } => {
                assert_eq!(error_code, "error.30");
            }
            other => panic!("expected a rejection, got {other:?}"),
        }
    }
    #[test]
    fn the_old_ruleset_keeps_the_expiring_drunk() {
        let (mut state, mut context) = night_state(1);
        context.ruleset =
            crate::rulesets::RulesetVersion::parse(crate::rulesets::STEP_CHOICE_LOG).unwrap();

        borrow(&mut state, &mut context, "dreamer").unwrap();

        assert_eq!(super::borrowed(&state, &w("1")).as_deref(), Some("dreamer"));
        let effect = crate::tb::model::array(state.value(), "effects")
            .iter()
            .find(|effect| crate::tb::model::string_eq(effect, "kind", "drunk"))
            .expect("the old ruleset still makes the holder drunk");
        assert!(
            !matches!(
                crate::tb::model::get(effect, "expires"),
                Some(Value::Null) | None
            ),
            "the old drunk expires at the next night"
        );
    }

    #[test]
    fn choosing_their_own_character_works_once_and_does_not_duplicate_the_step() {
        let (mut state, mut context) = night_state(1);

        let completed = borrow(&mut state, &mut context, "philosopher").unwrap();

        assert_eq!(
            super::borrowed(&state, &w("1")).as_deref(),
            Some("philosopher")
        );
        assert!(
            crate::effects::is_impaired(&state, &w("1"), crate::effects::state_at(&state)),
            "the chooser becomes drunk"
        );
        assert_ne!(
            crate::tb::model::string(&completed, "noteKey")
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("note.abilityFailed"),
            "the ability worked"
        );
        assert_eq!(
            night_queue(&state)
                .iter()
                .filter(|step| crate::tb::model::string_eq(step, "roleId", "philosopher"))
                .count(),
            1,
            "the self-copy must not duplicate the completed step"
        );
    }
}
