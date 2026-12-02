//! The Po (`r3104`, Bad Moon Rising).
//!
//! Pinned source: `docs/official/wiki/Po.r3104.wikitext`.
//! TypeScript reference: `src/core/roles/po/role.ts`.
//!
//! "Each night*, you may choose a player: they die. If your last choice was
//! no-one, choose 3 players tonight." The recorded choice is whether the Po
//! chose nobody, not whether anybody died: a drunk or poisoned Po who chose
//! nobody still gets three attacks the following night. The first night and an
//! Exorcist night are not choices, so they leave the record untouched.

use grimoria_wire::{Value, Wtf16};

use crate::kernel::ExecutionContext;
use crate::state::State;

use super::death;
use super::model::{self, object, text_value};

pub const NOTE_KEY: &str = "note.bmr.po";

/// The seat's stored `used` field: the last completed choice was "no one".
const NO_ONE_FIELD: &str = "poNoOne";

/// What one completed Po choice means.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// At least one player was chosen and the attack resolved.
    Killed,
    /// The Po chose nobody: next night it chooses three players.
    NoOne,
    /// The Po was drunk or poisoned, so no chosen player died.
    Impaired,
}

/// Whether the Po's last choice was "no one".
pub fn chose_no_one(state: &State, actor: &Wtf16) -> bool {
    model::used_flag(state, actor, NO_ONE_FIELD)
}

/// The target bounds for this night: exactly three after a no-one choice,
/// otherwise nobody or one player.
pub fn bounds(state: &State, actor: &Wtf16) -> (usize, usize) {
    if chose_no_one(state, actor) {
        (3, 3)
    } else {
        (0, 1)
    }
}

/// Puts the printed target shape and hint on the queued step.
pub fn configure_step(state: &State, actor: &Wtf16, step: &mut Value) {
    let (min, max) = bounds(state, actor);
    model::set(step, "targetMode", text_value("po"));
    model::set(step, "minTargets", Value::Number(min as f64));
    model::set(step, "maxTargets", Value::Number(max as f64));
    model::set(
        step,
        "note",
        text_value(if max == 3 {
            "Выберите трёх игроков: они погибают в выбранном порядке."
        } else {
            "Выберите игрока (он погибает) или никого. Если выбрано «никого», следующей ночью Po выберет трёх."
        }),
    );
    model::set(step, "noteKey", text_value(NOTE_KEY));
}

/// Records the choice, then kills every chosen player in order. A Goon chosen
/// during the attack makes the Po drunk from that point on, so `blocked_from`
/// names the first target that does not die (`r3104`: only the Moonchild dies
/// when the Po attacks the Moonchild, then the Goon).
pub fn resolve(
    state: &mut State,
    context: &mut ExecutionContext,
    actor: &Wtf16,
    targets: &[Wtf16],
    blocked_from: Option<usize>,
) -> Outcome {
    let no_one = targets.is_empty();
    record_no_one(state, actor, no_one);
    if no_one {
        return Outcome::NoOne;
    }
    let impaired = crate::effects::is_impaired(state, actor, crate::effects::state_at(state));
    if impaired && blocked_from.is_none() {
        return Outcome::Impaired;
    }
    let end = blocked_from.unwrap_or(targets.len()).min(targets.len());
    if end == 0 {
        // The Goon was the first target, so the Po was drunk before any death.
        return Outcome::Impaired;
    }
    let night = model::night_number(state).max(1);
    for target in &targets[..end] {
        death::kill(state, context, target, "demon", "night", night);
    }
    Outcome::Killed
}

fn record_no_one(state: &mut State, actor: &Wtf16, no_one: bool) {
    model::with_player(state, actor, |player| {
        if let Some(used) = model::field_mut(player, "used") {
            model::set(used, NO_ONE_FIELD, Value::Bool(no_one));
        } else {
            model::set(
                player,
                "used",
                object(vec![(NO_ONE_FIELD, Value::Bool(no_one))]),
            );
        }
    });
}

/// The host note for the completed step.
pub fn note(state: &State, targets: &[Wtf16], outcome: Outcome) -> (String, Value) {
    match outcome {
        Outcome::NoOne => (
            "Никто не выбран: следующей ночью Po выберет трёх игроков.".to_string(),
            Value::Null,
        ),
        Outcome::Impaired => (
            "Способность не сработала: Po отравлен или пьян.".to_string(),
            Value::Null,
        ),
        Outcome::Killed => {
            let names: Vec<Value> = targets
                .iter()
                .map(|target| Value::String(model::name_value(state, target)))
                .collect();
            let text = if names.len() == 1 {
                format!("Погиб: {}.", model::name_of(state, &targets[0]))
            } else {
                let labels: Vec<String> = targets
                    .iter()
                    .map(|target| model::name_of(state, target))
                    .collect();
                format!("Погибли: {}.", labels.join(", "))
            };
            (text, object(vec![("names", Value::Array(names))]))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tb::model::{self, set, text_value};
    use crate::tb::night::{StepProblem, complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;
    use grimoria_wire::Value;

    const ROLES: [&str; 5] = ["po", "chambermaid", "tinker", "gossip", "fool"];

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

    fn po_night(number: u32) -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        let assign = |state: &mut State, seat: &str, role: &str, team: &str| {
            model::with_player(state, &id(seat), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(team));
                set(player, "name", text_value(&format!("P{seat}")));
            });
        };
        assign(&mut state, "1", "po", "evil");
        assign(&mut state, "2", "chambermaid", "good");
        assign(&mut state, "3", "tinker", "good");
        assign(&mut state, "4", "gossip", "good");
        assign(&mut state, "5", "fool", "good");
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
                    ("number", Value::Number(f64::from(number))),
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

    fn po_step(state: &State) -> Value {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "po"))
            .expect("the Po wakes after the first night")
    }

    fn step_key(state: &State) -> String {
        model::string(&po_step(state), "key")
            .and_then(|key| key.to_utf8().ok())
            .unwrap()
    }

    fn complete(
        state: &mut State,
        context: &mut ExecutionContext,
        targets: &[&str],
    ) -> Result<Value, StepProblem> {
        let key = step_key(state);
        complete_step(
            state,
            context,
            &key,
            &model::object(vec![(
                "targetIds",
                Value::Array(targets.iter().map(|target| text_value(target)).collect()),
            )]),
        )
    }

    fn next_night(state: &mut State, context: &mut ExecutionContext, number: u32) {
        model::with_state_object(state, |root| {
            let night = model::field_mut(root, "night").unwrap();
            set(night, "number", Value::Number(f64::from(number)));
            set(night, "queue", Value::Array(Vec::new()));
        });
        start_night(state, context).unwrap();
    }

    fn death_ids(state: &State) -> Vec<Wtf16> {
        model::array(state.value(), "deaths")
            .iter()
            .filter_map(|death| model::string(death, "playerId"))
            .collect()
    }

    #[test]
    fn the_po_does_not_act_on_the_first_night() {
        let (state, _) = po_night(1);

        assert!(
            night_queue(&state)
                .iter()
                .all(|step| !model::string_eq(step, "roleId", "po")),
            "the Po stays asleep on the first night"
        );
    }

    #[test]
    fn a_normal_night_offers_nobody_or_one_player() {
        let (state, _) = po_night(2);
        let step = po_step(&state);

        assert_eq!(
            model::string(&step, "targetMode").and_then(|value| value.to_utf8().ok()),
            Some("po".to_string())
        );
        assert_eq!(
            (
                model::number(&step, "minTargets"),
                model::number(&step, "maxTargets")
            ),
            (Some(0.0), Some(1.0))
        );
    }

    #[test]
    fn one_player_dies_and_the_next_night_stays_normal() {
        let (mut state, mut context) = po_night(2);

        let completed = complete(&mut state, &mut context, &["2"]).unwrap();

        assert!(!model::is_alive(&state, &id("2")));
        assert!(!chose_no_one(&state, &id("1")));
        assert_eq!(death_ids(&state), vec![id("2")]);
        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some(NOTE_KEY.to_string())
        );

        next_night(&mut state, &mut context, 3);
        let (min, max) = bounds(&state, &id("1"));
        assert_eq!(
            (min, max),
            (0, 1),
            "a player choice does not arm the rampage"
        );
    }

    #[test]
    fn nobody_is_recorded_and_forces_three_targets_next_night() {
        let (mut state, mut context) = po_night(2);

        let completed = complete(&mut state, &mut context, &[]).unwrap();

        assert!(
            chose_no_one(&state, &id("1")),
            "the no-one choice is recorded"
        );
        assert!(death_ids(&state).is_empty());
        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some(NOTE_KEY.to_string())
        );

        next_night(&mut state, &mut context, 3);
        let step = po_step(&state);
        assert_eq!(
            (
                model::number(&step, "minTargets"),
                model::number(&step, "maxTargets")
            ),
            (Some(3.0), Some(3.0))
        );
        let error = complete(&mut state, &mut context, &["2"]).unwrap_err();
        match error {
            StepProblem::Rejected { error_code, .. } => assert_eq!(error_code, "error.41"),
            other => panic!("expected a rejection, got {other:?}"),
        }
    }

    #[test]
    fn the_rampage_kills_three_players_in_the_order_chosen() {
        let (mut state, mut context) = po_night(2);
        complete(&mut state, &mut context, &[]).unwrap();
        next_night(&mut state, &mut context, 3);

        complete(&mut state, &mut context, &["4", "2", "5"]).unwrap();

        assert_eq!(
            death_ids(&state),
            vec![id("4"), id("2")],
            "the deaths follow the chosen order; the Fool survives its first"
        );
        assert!(!model::is_alive(&state, &id("4")));
        assert!(!model::is_alive(&state, &id("2")));
        assert!(model::is_alive(&state, &id("5")));
        assert!(
            !chose_no_one(&state, &id("1")),
            "the rampage spends the charge"
        );
    }
}
