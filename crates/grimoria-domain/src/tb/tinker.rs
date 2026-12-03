//! The Tinker (`r1782`, Bad Moon Rising).
//!
//! Pinned source: `docs/official/wiki/Tinker.r1782.wikitext`.
//! TypeScript reference: `src/core/engine/day.ts` (`tinkerDeath`) and
//! `src/core/engine/bmr.ts` (the open step and its `deathIds`).
//!
//! "You might die at any time." The Storyteller may kill the Tinker during the
//! day (declared immediately) or the night (marked DEAD and announced at dawn).
//! The Tinker chooses nothing and never wakes; the death is a host decision.
//! A protected Tinker cannot die this way, and a drunk or poisoned Tinker has
//! no ability to kill.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{active_effects, is_impaired, protection_for, state_at};
use crate::kernel::ExecutionContext;
use crate::state::State;

use super::{death, model};

/// The step note key shared by every Tinker step (see the TypeScript role).
pub const NOTE_KEY: &str = "note.bmr.tinker";

/// One rejection from the Storyteller's kill.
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

/// What the Storyteller's decision did.
#[derive(Clone, Debug)]
pub enum Outcome {
    Died(Value),
    Protected,
}

/// Kills the Tinker on the Storyteller's decision. The current phase decides
/// the death record: a day death is announced now, a night death at dawn.
pub fn kill(
    state: &mut State,
    context: &mut ExecutionContext,
    player_id: &Wtf16,
) -> Result<Outcome, Problem> {
    let Some(player) = model::player(state, player_id) else {
        return Err(Problem::new("error.1", "Игрок не найден."));
    };
    if !model::boolean(player, "alive").unwrap_or(false) {
        return Err(Problem::new("error.58", "Тинкер не в игре или уже мёртв."));
    }
    let borrowed = model::get(player, "used")
        .and_then(|used| model::string(used, "philosopherAbility"))
        .and_then(|value| value.to_utf8().ok())
        .is_some_and(|ability| ability == "tinker");
    if model::role_of(player).as_deref() != Some("tinker") && !borrowed {
        return Err(Problem::new("error.58", "Тинкер не в игре или уже мёртв."));
    }
    let (phase, number) = match model::phase(state).as_str() {
        "day" => ("day", model::day_number(state).max(1)),
        "night" => ("night", model::night_number(state).max(1)),
        _ => return Err(Problem::new("error.7", "Сейчас не день.")),
    };
    if is_impaired(state, player_id, state_at(state)) {
        return Err(Problem::new(
            "error.59",
            "Тинкер отравлен или пьян: способность не работает.",
        ));
    }

    if is_protected(state, player_id) {
        return Ok(Outcome::Protected);
    }
    // `death::kill` applies the normal protections it owns (Tea Lady, Sailor).
    let Some(mut record) = death::kill(state, context, player_id, "ability", phase, number) else {
        return Ok(Outcome::Protected);
    };
    death::annotate_death(
        state,
        &mut record,
        &[
            ("ability", model::text_value("tinker")),
            ("bmr", model::text_value("tinker")),
        ],
    );
    death::check_win(state, false, context);
    Ok(Outcome::Died(record))
}

/// Marks the deaths the Storyteller picked on the Tinker's open night step.
///
/// "At any time, you may decide that the Tinker dies": only the Tinker dies on
/// its own step, and only while the ability works. A command recorded under an
/// older ruleset keeps any death it marked (`OPEN_TINKER_STEP`).
pub fn deaths_on_step(
    state: &mut State,
    context: &mut ExecutionContext,
    actor: &Wtf16,
    death_ids: &[Wtf16],
) -> Result<Vec<Value>, Problem> {
    if death_ids.is_empty() {
        return Ok(Vec::new());
    }
    if !crate::rulesets::marks_any_death_on_tinker_step(context.ruleset) {
        if death_ids.iter().any(|id| id != actor) {
            return Err(Problem::new(
                "error.51",
                "На шаге Механика может погибнуть только сам Механик.",
            ));
        }
        if is_impaired(state, actor, state_at(state)) {
            return Err(Problem::new(
                "error.59",
                "Механик отравлен или пьян: способность не работает.",
            ));
        }
    }
    let number = model::night_number(state).max(1);
    let mut deaths = Vec::new();
    for id in death_ids {
        if is_protected(state, id) {
            death::log_prevented(state, context, id, "ability", "protection");
            continue;
        }
        if let Some(mut death) = death::kill(state, context, id, "ability", "night", number) {
            death::annotate_death(
                state,
                &mut death,
                &[
                    ("ability", model::text_value("tinker")),
                    ("bmr", Value::Bool(true)),
                    ("bypassProtection", Value::Bool(false)),
                    ("demon", Value::Bool(false)),
                ],
            );
            deaths.push(death);
        }
    }
    Ok(deaths)
}

/// The Tinker cannot die from their ability while protected from death: the
/// Monk's `protected` effect and the Innkeeper's `safe` effect both hold. The
/// Tea Lady's and Sailor's protections are applied by `death::kill`.
fn is_protected(state: &State, id: &Wtf16) -> bool {
    let at = state_at(state);
    protection_for(state, id, at).is_some()
        || active_effects(state, Some("safe"), at)
            .iter()
            .any(|effect| effect.target_id.as_ref() == Some(id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{build_queue, complete_step, night_queue, start_night, woke_tonight};
    use crate::tb::setup::tests_support::{finish_night_queue, game};

    const BASE: [&str; 5] = ["chambermaid", "gossip", "tinker", "sailor", "po"];
    /// The Tea Lady on seat 2 has two good neighbours, the second the Tinker.
    const PROTECTED: [&str; 5] = ["chambermaid", "tealady", "tinker", "gossip", "po"];

    fn w(raw: &str) -> Wtf16 {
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

    fn tinker_state(roles: &[&str], phase: &str, number: u32) -> (State, ExecutionContext) {
        let mut state = game(roles.len() as u32, roles);
        for (index, role) in roles.iter().enumerate() {
            let team = if *role == "po" { "evil" } else { "good" };
            model::with_player(&mut state, &w(&(index + 1).to_string()), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(team));
            });
        }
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
                        Value::Array(roles.iter().map(|role| text_value(role)).collect()),
                    ),
                ]),
            );
            set(
                root,
                "night",
                object(vec![
                    ("number", Value::Number(f64::from(number))),
                    ("queue", Value::Array(Vec::new())),
                ]),
            );
            set(
                root,
                "day",
                object(vec![
                    ("number", Value::Number(f64::from(number))),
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
        model::set_text(&mut state, "phase", phase);
        let context = context(&state);
        (state, context)
    }

    fn tinker_key(state: &State) -> String {
        night_queue(state)
            .iter()
            .find(|step| model::string_eq(step, "roleId", "tinker"))
            .and_then(|step| model::string(step, "key"))
            .and_then(|value| value.to_utf8().ok())
            .expect("the Tinker's step is queued")
    }

    fn death_ids(ids: &[&str]) -> Value {
        object(vec![(
            "deathIds",
            Value::Array(ids.iter().map(|id| text_value(id)).collect()),
        )])
    }

    #[test]
    fn the_host_kills_the_tinker_during_the_day() {
        let (mut state, mut context) = tinker_state(&BASE, "day", 2);
        let tinker = w("3");

        let outcome = kill(&mut state, &mut context, &tinker).unwrap();

        let Outcome::Died(death) = outcome else {
            panic!("the Tinker should die");
        };
        assert_eq!(model::string(&death, "cause"), Some(w("ability")));
        assert_eq!(model::string(&death, "phase"), Some(w("day")));
        assert_eq!(model::integer(&death, "number"), Some(2));
        assert!(!model::is_alive(&state, &tinker));
    }

    #[test]
    fn the_host_kills_the_tinker_at_night_for_dawn() {
        let (mut state, mut context) = tinker_state(&BASE, "night", 2);
        let tinker = w("3");

        let Outcome::Died(death) = kill(&mut state, &mut context, &tinker).unwrap() else {
            panic!("the Tinker should die");
        };

        assert_eq!(model::string(&death, "cause"), Some(w("ability")));
        assert_eq!(model::string(&death, "phase"), Some(w("night")));
        assert_eq!(model::integer(&death, "number"), Some(2));
        assert!(!model::is_alive(&state, &tinker));

        finish_night_queue(&mut state);
        crate::tb::night::end_night(&mut state, &mut context).unwrap();
        let day = model::get(state.value(), "day").unwrap();
        assert!(
            model::array(day, "morning")
                .iter()
                .any(|entry| model::string(entry, "playerId") == Some(tinker.clone()))
        );
    }

    #[test]
    fn protection_stops_the_tinkers_ability_death() {
        let (mut state, mut context) = tinker_state(&PROTECTED, "day", 2);
        let tinker = w("3");

        let outcome = kill(&mut state, &mut context, &tinker).unwrap();

        assert!(matches!(outcome, Outcome::Protected));
        assert!(model::is_alive(&state, &tinker));
        assert!(model::array(state.value(), "deaths").is_empty());
    }

    #[test]
    fn an_impaired_tinker_has_no_ability() {
        let (mut state, mut context) = tinker_state(&BASE, "day", 2);
        let tinker = w("3");
        let at = crate::effects::state_at(&state);
        crate::effects::add_player_effect(&mut state, "poison", &w("5"), &tinker, at, None);

        let problem = kill(&mut state, &mut context, &tinker).unwrap_err();

        assert_eq!(problem.error_code, "error.59");
        assert!(model::is_alive(&state, &tinker));
    }

    #[test]
    fn the_first_night_has_a_tinker_step_and_the_host_can_mark_the_death() {
        let (mut state, mut context) = tinker_state(&BASE, "night", 1);

        start_night(&mut state, &mut context).unwrap();
        let step = night_queue(&state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "tinker"))
            .expect("the Tinker has a first-night step");
        assert_eq!(model::string(&step, "targetMode"), Some(w("none")));

        let key = tinker_key(&state);
        // The step itself resolves to nothing: the host marks the death on the
        // outcome, exactly as the TypeScript role module does.
        let completed = complete_step(&mut state, &mut context, &key, &object(Vec::new())).unwrap();

        assert!(model::is_alive(&state, &w("3")));
        assert!(model::boolean(&completed, "done").unwrap());
        let outcome = crate::tb::outcomes::record_bmr_outcome(
            &mut state,
            &mut context,
            &key,
            &death_ids(&["3"]),
        )
        .expect("the outcome records the death");
        assert_eq!(model::array(&outcome, "deaths").len(), 1);
        assert!(!model::is_alive(&state, &w("3")));
        // TS finishStep replaces the step note: the outcome carries the record.
        assert_eq!(
            model::string(&completed, "noteKey"),
            Some(w("note.finished"))
        );
    }

    #[test]
    fn the_tinker_does_not_wake_as_an_ability() {
        let (mut state, mut context) = tinker_state(&BASE, "night", 2);
        start_night(&mut state, &mut context).unwrap();

        let key = tinker_key(&state);
        complete_step(&mut state, &mut context, &key, &Value::Object(Vec::new())).unwrap();

        assert!(!woke_tonight(&state).contains(&w("3")));
    }

    #[test]
    fn only_the_tinker_may_die_on_the_open_step() {
        let (mut state, mut context) = tinker_state(&BASE, "night", 2);
        start_night(&mut state, &mut context).unwrap();
        let key = tinker_key(&state);

        complete_step(&mut state, &mut context, &key, &object(Vec::new())).unwrap();
        let problem = crate::tb::outcomes::record_bmr_outcome(
            &mut state,
            &mut context,
            &key,
            &death_ids(&["4"]),
        )
        .unwrap_err();
        assert_eq!(problem.error_code, "error.51");
        assert!(model::is_alive(&state, &w("4")));
    }

    #[test]
    fn the_step_is_built_outside_the_scripted_order() {
        let (state, _) = tinker_state(&BASE, "night", 2);
        let queue = build_queue(&state);
        assert!(
            queue
                .iter()
                .any(|step| model::string_eq(step, "roleId", "tinker"))
        );
    }
}
