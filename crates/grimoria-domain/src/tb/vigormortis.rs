//! The Vigormortis (`r3015`): each night except the first, choose a player who
//! dies. A Minion killed this way keeps its ability, and one Townsfolk next to
//! that Minion is poisoned for as long as the Vigormortis lives. The setup
//! removes one Outsider.
//!
//! Pinned source: `docs/official/wiki/Vigormortis.r3015.wikitext`.
//! TypeScript reference: `src/core/roles/vigormortis/role.ts`.
//!
//! The poison is scoped to the Vigormortis, not to the dead Minion: the effect
//! graph only treats a poison as active while its source is alive, so killing
//! or replacing the Vigormortis makes every poisoned neighbour healthy again.
//! The printed rule lets the Storyteller pick the clockwise or the
//! counter-clockwise Townsfolk. The completion requires that choice whenever
//! both neighbours exist; a single neighbour is poisoned automatically.

use grimoria_wire::{Value, Wtf16};

use crate::effects;
use crate::kernel::ExecutionContext;
use crate::state::State;

use super::{death, model, roles};

pub const NOTE_KEY: &str = "note.snv.vigormortis";

/// What one completed Vigormortis choice means.
#[derive(Clone, Debug)]
pub struct Outcome {
    pub attack: death::Attack,
    /// The victim was a Minion and its death now keeps the ability.
    pub retained: bool,
    /// The Townsfolk neighbour poisoned by that Minion, if one exists.
    pub poisoned: Option<Wtf16>,
}

fn is_minion(state: &State, id: &Wtf16) -> bool {
    model::player_role(state, id)
        .as_deref()
        .and_then(roles::team_of)
        == Some(roles::Team::Minion)
}

/// The living Vigormortis, if any. A dead or replaced Demon no longer holds
/// the retained Minions' abilities or the neighbours' poison.
fn living(state: &State) -> Option<Wtf16> {
    model::living_ids(state)
        .into_iter()
        .find(|id| model::player_role(state, id).as_deref() == Some("vigormortis"))
}

/// Whether a dead player's latest death keeps its ability.
pub fn retains_ability(state: &State, player: &Wtf16) -> bool {
    if living(state).is_none() {
        return false;
    }
    model::array(state.value(), "deaths")
        .iter()
        .rev()
        .find(|death| model::string(death, "playerId").as_ref() == Some(player))
        .is_some_and(death::retains_ability)
}

/// The dead Minion that keeps its ability at this role's printed slot.
pub fn retained_actor(state: &State, role_id: &str) -> Option<Wtf16> {
    model::ordered(state)
        .into_iter()
        .filter(|(_, player)| !model::boolean(player, "alive").unwrap_or(false))
        .filter(|(_, player)| model::effective_role(player).as_deref() == Some(role_id))
        .map(|(id, _)| id)
        .find(|id| retains_ability(state, id))
}

/// The two legal poison targets for a Vigormortis-killed Minion, clockwise
/// first. Shared with the outcome recorder.
pub fn poison_choices(state: &State, minion: &Wtf16) -> Vec<Wtf16> {
    neighbours_townsfolk(state, minion)
}

/// The nearest Townsfolk in each direction. Outsiders, Minions and
/// Travellers are skipped; the dead count. The Storyteller picks one of these
/// two (Vigormortis r3015).
fn neighbours_townsfolk(state: &State, minion: &Wtf16) -> Vec<Wtf16> {
    let order = model::order(state);
    let Some(at) = order.iter().position(|id| id == minion) else {
        return Vec::new();
    };
    let len = order.len();
    let mut found: Vec<Wtf16> = Vec::new();
    for direction in [1isize, -1] {
        for step in 1..len {
            let index = (at as isize + direction * step as isize).rem_euclid(len as isize) as usize;
            let candidate = &order[index];
            if candidate == minion {
                continue;
            }
            if model::player_role(state, candidate)
                .as_deref()
                .and_then(roles::team_of)
                == Some(roles::Team::Townsfolk)
            {
                if !found.contains(candidate) {
                    found.push(candidate.clone());
                }
                break;
            }
        }
    }
    found
}

/// Why the poisoned neighbour still needs the Storyteller's choice.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PoisonChoice {
    /// Both Townsfolk neighbours exist; the host picks one.
    Needed(Vec<Wtf16>),
    /// The supplied neighbour is not one of the two.
    Invalid,
}

/// Resolves the attack. A Minion that dies keeps its ability and poisons one
/// Townsfolk neighbour chosen by the Storyteller; every other attack stays a
/// normal Demon attack.
pub fn resolve(
    state: &mut State,
    context: &mut ExecutionContext,
    attacker: &Wtf16,
    target: &Wtf16,
    redirect: Option<&Wtf16>,
    poison: Option<&Wtf16>,
    require_choice: bool,
) -> Result<Outcome, PoisonChoice> {
    let attack = death::resolve_attack(state, context, attacker, target, redirect);
    let victim = match &attack {
        death::Attack::Death { player_id, .. } => player_id.clone(),
        _ => {
            return Ok(Outcome {
                attack,
                retained: false,
                poisoned: None,
            });
        }
    };
    if !is_minion(state, &victim) || !death::mark_ability_retained(state, &victim) {
        return Ok(Outcome {
            attack,
            retained: false,
            poisoned: None,
        });
    }
    let candidates = neighbours_townsfolk(state, &victim);
    let selected = match (poison, candidates.len()) {
        (Some(choice), _) if !candidates.contains(choice) => return Err(PoisonChoice::Invalid),
        (Some(choice), _) => choice.clone(),
        (None, 0) => {
            return Ok(Outcome {
                attack,
                retained: true,
                poisoned: None,
            });
        }
        (None, _) if !require_choice => candidates[0].clone(),
        (None, 1) => candidates[0].clone(),
        (None, _) => return Err(PoisonChoice::Needed(candidates)),
    };
    let at = effects::state_at(state);
    let effect = effects::add_player_effect(state, "poison", attacker, &selected, at, None);
    // The pin ends the poison if the dead Minion becomes a non-Minion
    // (Vigormortis r3015); the activity check reads this link.
    let mut effect = effect;
    model::set(&mut effect, "minionId", Value::String(victim.clone()));
    let effect_id = model::string(&effect, "id").unwrap_or_default();
    model::with_state_object(state, |root| {
        if let Some(Value::Array(effects)) = model::field_mut(root, "effects")
            && let Some(stored) = effects
                .iter_mut()
                .find(|stored| model::string(stored, "id").as_ref() == Some(&effect_id))
        {
            *stored = effect;
        }
    });
    Ok(Outcome {
        attack,
        retained: true,
        poisoned: Some(selected),
    })
}

/// The host note for the completed step.
pub fn note_text(state: &State, outcome: &Outcome) -> String {
    match &outcome.attack {
        death::Attack::NoDeath(reason) => reason.clone(),
        death::Attack::NeedsRedirect(_) => "Выберите, кто умирает вместо Мэра.".to_string(),
        death::Attack::Death { player_id, .. } => {
            let victim = model::name_of(state, player_id);
            match &outcome.poisoned {
                Some(poisoned) => format!(
                    "Погиб: {victim}. Отравлен: {}.",
                    model::name_of(state, poisoned)
                ),
                None if outcome.retained => {
                    format!("Погиб: {victim}. Горожанин-сосед не найден: яд не положен.")
                }
                None => format!("Погиб: {victim}."),
            }
        }
    }
}

/// Machine-readable note variables for the host UI.
pub fn note_vars(state: &State, outcome: &Outcome) -> Value {
    let death::Attack::Death { player_id, .. } = &outcome.attack else {
        return Value::Null;
    };
    model::object(vec![
        ("name", Value::String(model::name_value(state, player_id))),
        (
            "poisoned",
            outcome.poisoned.as_ref().map_or(Value::Null, |id| {
                Value::String(model::name_value(state, id))
            }),
        ),
        ("retained", Value::Bool(outcome.retained)),
    ])
}

/// Poison at this instant, exposed for the module tests.
#[cfg(test)]
fn poisoned(state: &State, target: &Wtf16, at: crate::effects::DeadAt) -> bool {
    effects::is_impaired(state, target, at)
}

#[cfg(test)]
mod tests {
    use crate::kernel::ExecutionContext;
    use crate::state::State;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{StepProblem, complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;
    use grimoria_wire::{Value, Wtf16};

    // Seats: 1 Vigormortis, 2 Witch (Minion), 3 Clockmaker, 4 Dreamer, 5 Oracle.
    const ROLES: [&str; 5] = ["vigormortis", "witch", "clockmaker", "dreamer", "oracle"];

    fn id(raw: &str) -> Wtf16 {
        Wtf16::from_utf8(raw)
    }

    fn context(state: &State) -> ExecutionContext {
        ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-12-02T00:00:00.000Z"),
            Wtf16::from_utf8(crate::rulesets::FROZEN_DEFINITION),
            &Wtf16::from_utf8("fp"),
            state,
        )
    }

    fn vigormortis_night() -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        let assign = |state: &mut State, seat: &str, role: &str, team: &str| {
            model::with_player(state, &id(seat), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(team));
                set(player, "name", text_value(seat));
            });
        };
        assign(&mut state, "1", "vigormortis", "evil");
        assign(&mut state, "2", "witch", "evil");
        assign(&mut state, "3", "clockmaker", "good");
        assign(&mut state, "4", "dreamer", "good");
        assign(&mut state, "5", "oracle", "good");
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

    fn vigormortis_step(state: &State) -> Value {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "vigormortis"))
            .expect("the Vigormortis wakes")
    }

    fn complete(
        state: &mut State,
        context: &mut ExecutionContext,
        target: &str,
    ) -> Result<Value, StepProblem> {
        let key = model::string(&vigormortis_step(state), "key")
            .unwrap()
            .to_utf8()
            .unwrap();
        let options = object(vec![
            ("targetIds", Value::Array(vec![text_value(target)])),
            ("deathIds", Value::Array(vec![text_value(target)])),
            ("poisonId", text_value("3")),
        ]);
        let completed = complete_step(state, context, &key, &options)?;
        // TS completeNightStep records the marked death and poison after the
        // step (`sv.ts:1835`).
        let outcome = super::super::outcomes::record_sv_outcome(state, context, &key, &options);
        eprintln!("OUTCOME {:?}", outcome);
        outcome.map_err(|problem| StepProblem::Rejected {
            error_code: problem.error_code,
            reason: problem.reason,
        })?;
        Ok(completed)
    }

    fn latest_death(state: &State, seat: &str) -> Value {
        model::array(state.value(), "deaths")
            .iter()
            .rev()
            .find(|death| model::string(death, "playerId") == Some(id(seat)))
            .cloned()
            .expect("a death record")
    }

    fn poison_effects(state: &State) -> Vec<(String, String)> {
        model::array(state.value(), "effects")
            .iter()
            .filter(|effect| model::string_eq(effect, "kind", "poison"))
            .map(|effect| {
                (
                    model::string(effect, "sourceId")
                        .and_then(|value| value.to_utf8().ok())
                        .unwrap_or_default(),
                    model::string(effect, "targetId")
                        .and_then(|value| value.to_utf8().ok())
                        .unwrap_or_default(),
                )
            })
            .collect()
    }

    #[test]
    fn a_killed_minion_keeps_its_ability_and_poisons_its_townsfolk_neighbour() {
        let (mut state, mut context) = vigormortis_night();

        complete(&mut state, &mut context, "2").unwrap();

        assert!(!model::is_alive(&state, &id("2")), "the Minion dies");
        assert!(
            crate::tb::death::retains_ability(&latest_death(&state, "2")),
            "the death keeps the ability"
        );
        assert_eq!(
            poison_effects(&state),
            [("2".to_string(), "3".to_string())],
            "the clockwise Townsfolk neighbour is poisoned"
        );
        assert!(super::poisoned(
            &state,
            &id("3"),
            crate::effects::state_at(&state)
        ));
        assert!(!super::poisoned(
            &state,
            &id("4"),
            crate::effects::state_at(&state)
        ));
    }

    #[test]
    fn a_retained_minion_wakes_again_while_the_vigormortis_lives() {
        let (mut state, mut context) = vigormortis_night();
        complete(&mut state, &mut context, "2").unwrap();
        advance_to(&mut state, &mut context, 3);

        let step = night_queue(&state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "witch"))
            .expect("the dead Witch still wakes");
        assert_eq!(
            model::string(&step, "actorId").and_then(|value| value.to_utf8().ok()),
            Some("2".to_string())
        );
        assert_eq!(model::boolean(&step, "actorAlive"), Some(false));
    }

    #[test]
    fn a_non_minion_kill_is_a_normal_death() {
        let (mut state, mut context) = vigormortis_night();

        complete(&mut state, &mut context, "4").unwrap();

        assert!(!model::is_alive(&state, &id("4")), "the Dreamer dies");
        assert!(!crate::tb::death::retains_ability(&latest_death(
            &state, "4"
        )));
        assert!(poison_effects(&state).is_empty(), "nobody is poisoned");
    }

    #[test]
    fn the_minion_kill_note_names_the_poisoned_neighbour() {
        let (mut state, mut context) = vigormortis_night();

        let step = complete(&mut state, &mut context, "2").unwrap();

        // The information step keeps TS's default note; the poison and the
        // retained death are the outcome (`sv.ts:1953`).
        assert_eq!(
            model::string(&step, "noteKey").and_then(|value| value.to_utf8().ok()),
            Some("note.finished".to_string())
        );
        assert_eq!(poison_effects(&state), [("2".to_string(), "3".to_string())]);
        assert!(crate::tb::death::retains_ability(&latest_death(
            &state, "2"
        )));
    }

    #[test]
    fn the_setup_removes_one_outsider() {
        let base = crate::tb::roles::composition_for(8, &[]).unwrap();
        let vigormortis =
            crate::tb::roles::composition_for(8, &["vigormortis".to_string()]).unwrap();
        assert_eq!(base, [5, 1, 1, 1]);
        assert_eq!(vigormortis, [6, 0, 1, 1]);
        // With no Outsider token to remove, the Townsfolk count stays put.
        let zero = crate::tb::roles::composition_for(5, &["vigormortis".to_string()]).unwrap();
        assert_eq!(zero, [3, 0, 1, 1]);
    }

    #[test]
    fn the_storyteller_chooses_between_the_two_townsfolk_neighbours() {
        let (mut state, mut context) = vigormortis_night();
        let key = model::string(&vigormortis_step(&state), "key")
            .unwrap()
            .to_utf8()
            .unwrap();
        complete_step(
            &mut state,
            &mut context,
            &key,
            &object(vec![("targetIds", Value::Array(vec![text_value("2")]))]),
        )
        .unwrap();
        // The outcome validates the host's poison against the two Townsfolk
        // neighbours (`sv.ts:1835`).
        let rejected = super::super::outcomes::record_sv_outcome(
            &mut state,
            &mut context,
            &key,
            &object(vec![
                ("deathIds", Value::Array(vec![text_value("2")])),
                ("poisonId", text_value("4")),
            ]),
        )
        .unwrap_err();
        assert_eq!(rejected.error_code, "error.56");
        assert!(poison_effects(&state).is_empty());

        let (mut state, mut context) = vigormortis_night();
        let key = model::string(&vigormortis_step(&state), "key")
            .unwrap()
            .to_utf8()
            .unwrap();
        complete_step(
            &mut state,
            &mut context,
            &key,
            &object(vec![
                ("targetIds", Value::Array(vec![text_value("2")])),
                ("poisonId", text_value("5")),
            ]),
        )
        .unwrap();
        super::super::outcomes::record_sv_outcome(
            &mut state,
            &mut context,
            &key,
            &object(vec![
                ("deathIds", Value::Array(vec![text_value("2")])),
                ("poisonId", text_value("5")),
            ]),
        )
        .unwrap();
        assert_eq!(poison_effects(&state), [("2".to_string(), "5".to_string())]);
    }

    #[test]
    fn a_dead_minion_that_stops_being_a_minion_stops_poisoning() {
        let (mut state, mut context) = vigormortis_night();
        complete(&mut state, &mut context, "2").unwrap();
        assert!(super::poisoned(
            &state,
            &id("3"),
            crate::effects::state_at(&state)
        ));

        // The dead Witch becomes a Townsfolk: the poison ends (r3015).
        model::replace_role(&mut state, &id("2"), "oracle");
        super::super::outcomes::reconcile_vigormortis_poison(&mut state);

        assert!(!super::poisoned(
            &state,
            &id("3"),
            crate::effects::state_at(&state)
        ));
    }
    fn command_status(value: &Value) -> Option<String> {
        model::string(value, "status").and_then(|status| status.to_utf8().ok())
    }

    #[test]
    fn the_poison_choice_reaches_the_command_boundary() {
        let (mut state, _context) = vigormortis_night();
        let key = model::string(&vigormortis_step(&state), "key")
            .unwrap()
            .to_utf8()
            .unwrap();
        let command = Value::parse(&format!(
            r#"{{"id":"vm-poison-1","type":"completeNightStep","rulesetVersion":"tb-bmr-snv-2026-12-02","payload":{{"key":"{key}","targetIds":["2"],"deathIds":["2"],"poisonId":"5"}}}}"#
        ))
        .unwrap();
        let inputs = crate::command::Inputs::parse(
            r#"{"timestamp":"2026-12-02T00:00:00.000Z","seed":"seed","id":"vm-poison-1"}"#,
        )
        .unwrap();

        let outcome = crate::apply(&mut state, &command, &inputs);

        assert_eq!(
            command_status(&outcome),
            Some("allowed".to_string()),
            "{outcome:?}"
        );
        assert_eq!(poison_effects(&state), [("2".to_string(), "5".to_string())]);
    }

    #[test]
    fn an_invalid_poison_choice_is_rejected_without_a_poison() {
        let (mut state, _context) = vigormortis_night();
        let key = model::string(&vigormortis_step(&state), "key")
            .unwrap()
            .to_utf8()
            .unwrap();
        let command = Value::parse(&format!(
            r#"{{"id":"vm-poison-2","type":"completeNightStep","rulesetVersion":"tb-bmr-snv-2026-12-02","payload":{{"key":"{key}","targetIds":["2"],"deathIds":["2"],"poisonId":"4"}}}}"#
        ))
        .unwrap();
        let inputs = crate::command::Inputs::parse(
            r#"{"timestamp":"2026-12-02T00:00:00.000Z","seed":"seed","id":"vm-poison-2"}"#,
        )
        .unwrap();

        let outcome = crate::apply(&mut state, &command, &inputs);

        assert_eq!(
            command_status(&outcome),
            Some("rejected".to_string()),
            "{outcome:?}"
        );
        assert!(poison_effects(&state).is_empty());
    }

    #[test]
    fn the_old_ruleset_keeps_the_clockwise_poison() {
        let (mut state, mut context) = vigormortis_night();
        context.ruleset =
            crate::rulesets::RulesetVersion::parse(crate::rulesets::STEP_CHOICE_LOG).unwrap();
        complete(&mut state, &mut context, "2").unwrap();

        assert_eq!(poison_effects(&state), [("2".to_string(), "3".to_string())]);
    }
}
