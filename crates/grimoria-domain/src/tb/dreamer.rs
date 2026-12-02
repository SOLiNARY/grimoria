//! The Dreamer (`r2904`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Dreamer.r2904.wikitext`.
//! TypeScript reference: `src/core/roles/dreamer/role.ts` and
//! `src/core/engine/sv.ts` (`svInfoForStep`).
//!
//! "Each night, choose a player (not yourself or Travellers): you learn 1 good
//! & 1 evil character, 1 of which is correct." The paired tokens come from the
//! whole registry by kind, never the script: the printed text names a kind, so
//! a custom script does not reduce the legal answers.
//!
//! The Storyteller's pair is derived with the reference rules: a sober Dreamer
//! is shown a character the target may register as plus an opposite-kind
//! character; a drunk or poisoned Dreamer may be shown any pair; a living,
//! unimpaired Vortox makes both tokens false. The engine has no kernel
//! falsification helper, so the Vortox gate lives here.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{is_impaired, state_at};
use crate::state::State;

use super::model;
use super::registration;

/// The step note key shared with the pinned text (`note.sv.dreamer`).
pub const NOTE_KEY: &str = "note.sv.dreamer";

/// Whether the answer may be false and why.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Flags {
    pub impaired: bool,
    pub vortox: bool,
}

/// One good and one evil character token.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pair {
    pub good: String,
    pub evil: String,
}

/// Whether a living, unimpaired Vortox makes Townsfolk information false
/// (Vortox r3017). The Dreamer is a Townsfolk, so no actor check is needed.
pub fn vortox_falsifies(state: &State) -> bool {
    model::ordered(state).into_iter().any(|(id, player)| {
        model::role_of(&player).as_deref() == Some("vortox")
            && model::boolean(&player, "alive").unwrap_or(false)
            && !is_impaired(state, &id, state_at(state))
    })
}

/// The first legal pair for `target`, following the reference order.
///
/// The pools are every registered good and every registered evil character.
/// Without impairment a pair is legal when either token is a character the
/// target may register as; under a Vortox neither token may be the target's
/// character; an impaired Dreamer takes the first pair of every combination.
pub fn pair(state: &State, target: &Wtf16, flags: Flags) -> Option<Pair> {
    let true_role = model::player_role(state, target);
    let possible = registration::character_choices(state, target, flags.impaired);
    for good in crate::registry::all().iter().filter(|c| c.team.is_good()) {
        for evil in crate::registry::all().iter().filter(|c| !c.team.is_good()) {
            let legal = if flags.vortox {
                true_role.as_deref() != Some(good.id) && true_role.as_deref() != Some(evil.id)
            } else if flags.impaired {
                true
            } else {
                possible.iter().any(|id| id == good.id) || possible.iter().any(|id| id == evil.id)
            };
            if legal {
                return Some(Pair {
                    good: good.id.to_string(),
                    evil: evil.id.to_string(),
                });
            }
        }
    }
    None
}

/// The completed step's note: both characters, the target and the falsity.
pub fn note(
    state: &State,
    target: &Wtf16,
    impaired: bool,
) -> (Option<&'static str>, String, Value) {
    let flags = Flags {
        impaired,
        vortox: vortox_falsifies(state),
    };
    let Some(pair) = pair(state, target, flags) else {
        return (
            Some(NOTE_KEY),
            "Сон: персонажи не найдены.".to_string(),
            Value::Null,
        );
    };
    let name = model::name_of(state, target);
    let good = label(&pair.good);
    let evil = label(&pair.evil);
    let text = if flags.vortox {
        format!(
            "Сон о {name}: {good} или {evil}. Информация ложна: ни один из них не персонаж {name}."
        )
    } else if impaired {
        format!("Сон о {name}: {good} или {evil}. Информация может быть ложной.")
    } else {
        format!("Сон о {name}: {good} или {evil}. Один из них — персонаж {name}.")
    };
    let vars = model::object(vec![
        ("target", Value::String(model::name_value(state, target))),
        ("good", model::text_value(&pair.good)),
        ("evil", model::text_value(&pair.evil)),
    ]);
    (Some(NOTE_KEY), text, vars)
}

fn label(id: &str) -> String {
    crate::registry::character(id).map_or_else(|| id.to_string(), |c| c.name.to_string())
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{StepProblem, complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 5] = ["dreamer", "chef", "po", "tinker", "moonchild"];

    fn id(raw: &str) -> Wtf16 {
        Wtf16::from_utf8(raw)
    }

    fn context(state: &State) -> crate::kernel::ExecutionContext {
        crate::kernel::ExecutionContext::new(
            id("cmd"),
            id("2026-12-02T00:00:00.000Z"),
            id(crate::command::RULESET_VERSION),
            &id("fp"),
            state,
        )
    }

    fn assign(state: &mut State, seat: &str, role: &str, team: &str) {
        model::with_player(state, &id(seat), |player| {
            set(player, "name", text_value(&format!("P{seat}")));
            set(player, "roleId", text_value(role));
            set(player, "team", text_value(team));
        });
    }

    fn night_state() -> (State, crate::kernel::ExecutionContext) {
        let mut state = game(5, &ROLES);
        assign(&mut state, "1", "dreamer", "good");
        assign(&mut state, "2", "chef", "good");
        assign(&mut state, "3", "po", "evil");
        assign(&mut state, "4", "tinker", "good");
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
                    ("number", Value::Number(1.0)),
                    ("queue", Value::Array(Vec::new())),
                ]),
            );
            set(root, "day", object(vec![("number", Value::Number(0.0))]));
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "night");
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn step(state: &State) -> Value {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "dreamer"))
            .expect("the Dreamer wakes")
    }

    fn complete(
        state: &mut State,
        context: &mut crate::kernel::ExecutionContext,
        targets: &[&str],
    ) -> Result<Value, StepProblem> {
        let key = model::string(&step(state), "key")
            .and_then(|key| key.to_utf8().ok())
            .expect("the step has a key");
        complete_step(
            state,
            context,
            &key,
            &object(vec![(
                "targetIds",
                Value::Array(targets.iter().map(|target| text_value(target)).collect()),
            )]),
        )
    }

    fn team(id: &str) -> crate::registry::Team {
        crate::registry::team_of(id).expect("the token is registered")
    }

    #[test]
    fn the_pair_is_one_good_and_one_evil_character() {
        let (state, _) = night_state();
        let pair = pair(
            &state,
            &id("2"),
            Flags {
                impaired: false,
                vortox: false,
            },
        )
        .expect("a sober pair exists");

        assert!(team(&pair.good).is_good(), "{}", pair.good);
        assert!(!team(&pair.evil).is_good(), "{}", pair.evil);
    }

    #[test]
    fn exactly_one_token_is_the_targets_character() {
        let (state, _) = night_state();

        // A good target: the good token is the character, the evil one is not.
        let good_target = pair(
            &state,
            &id("2"),
            Flags {
                impaired: false,
                vortox: false,
            },
        )
        .unwrap();
        assert_eq!(good_target.good, "chef");
        assert_ne!(good_target.evil, "chef");

        // An evil target: the evil token is the character.
        let evil_target = pair(
            &state,
            &id("3"),
            Flags {
                impaired: false,
                vortox: false,
            },
        )
        .unwrap();
        assert_eq!(evil_target.evil, "po");
        assert_ne!(evil_target.good, "po");
    }

    #[test]
    fn the_dreamer_cannot_choose_itself() {
        let (mut state, mut context) = night_state();

        match complete(&mut state, &mut context, &["1"]) {
            Err(StepProblem::Rejected { error_code, .. }) => assert_eq!(error_code, "error.40"),
            other => panic!("expected a self-target rejection, got {other:?}"),
        }
        assert!(!model::boolean(&step(&state), "done").unwrap_or(false));
    }

    #[test]
    fn the_note_carries_both_characters_and_the_target() {
        let (mut state, mut context) = night_state();
        let completed = complete(&mut state, &mut context, &["2"]).unwrap();

        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some(NOTE_KEY.to_string())
        );
        let vars = model::get(&completed, "noteVars").expect("the note carries the pair");
        assert_eq!(
            model::string(vars, "target").and_then(|value| value.to_utf8().ok()),
            Some("P2".to_string())
        );
        assert_eq!(
            model::string(vars, "good").and_then(|value| value.to_utf8().ok()),
            Some("chef".to_string())
        );
        assert!(model::string(vars, "evil").is_some());
        let text = model::string(&completed, "note")
            .and_then(|value| value.to_utf8().ok())
            .unwrap();
        assert!(text.contains("P2"), "{text}");
        assert!(text.contains("Chef"), "the good label: {text}");
    }

    #[test]
    fn a_vortox_forbids_the_true_character() {
        let (mut state, _) = night_state();
        assign(&mut state, "4", "vortox", "evil");

        assert!(vortox_falsifies(&state));
        let pair = pair(
            &state,
            &id("2"),
            Flags {
                impaired: false,
                vortox: true,
            },
        )
        .unwrap();
        assert_ne!(pair.good, "chef");
        assert_ne!(pair.evil, "chef");
    }
}
