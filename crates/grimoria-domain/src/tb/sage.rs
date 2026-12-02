//! The Sage (`r3009`, Sects & Violets).
//!
//! Pinned source: `docs/official/wiki/Sage.r3009.wikitext`.
//! TypeScript reference: `src/core/roles/sage/role.ts` and
//! `src/core/engine/sv.ts` (`svInfoForStep`).
//!
//! "If the Demon kills you, you learn that it is 1 of 2 players." The Sage
//! never wakes while alive; a Demon kill inserts a death-triggered step at the
//! Sage's official slot. The pair always contains the Demon that made the
//! attack (the recorded `attackerId`, so a Demon character moved later that
//! night does not change the answer) and one other player, alive or dead.
//!
//! A drunk, poisoned or Drunk-shown-Sage answer may name any pair; a living,
//! unimpaired Vortox forbids the pair from naming the killer (Vortox r3017).
//! An unimpaired Recluse may register as the Demon, so a pair that names the
//! Recluse is also legal; naming it that way is the Storyteller's registration
//! choice (Recluse r3007 jinx).

use grimoria_wire::{Value, Wtf16};

use crate::effects::{information_must_be_false, is_impaired, state_at};
use crate::state::State;

use super::information::Info;
use super::model::{self, object};
use super::roles::Team;

/// The step note key shared with the pinned text (`note.sv.sage`).
pub const NOTE_KEY: &str = "note.sv.sage";

/// Queues the Sage's death-triggered wake. A Drunk shown the Sage wakes as the
/// Sage but has no ability, so it is checked through the effective role.
pub fn on_demon_kill(state: &mut State, victim: &Wtf16) {
    if model::player(state, victim)
        .and_then(model::effective_role)
        .as_deref()
        == Some("sage")
    {
        super::night::insert_death_step(state, "sage", victim);
    }
}

/// The Sage's pair for the current night.
pub fn info(state: &State, actor: Option<&Wtf16>) -> Info {
    let drunk = actor
        .and_then(|id| model::player_role(state, id))
        .as_deref()
        == Some("drunk");
    let impaired = actor.is_some_and(|id| is_impaired(state, id, state_at(state)));
    let vortox = information_must_be_false(state);
    let killer = demon_killer(state, actor);
    let recluse = unimpaired_recluse(state);
    let legal: Vec<(Wtf16, Wtf16)> = every_pair(state)
        .into_iter()
        .filter(|(left, right)| {
            if drunk || impaired {
                return true;
            }
            if vortox {
                return killer
                    .as_ref()
                    .is_none_or(|killer| left != killer && right != killer);
            }
            if killer.is_none() && recluse.is_none() {
                return true;
            }
            let names_killer = killer
                .as_ref()
                .is_some_and(|killer| left == killer || right == killer);
            let names_recluse = recluse
                .as_ref()
                .is_some_and(|recluse| left == recluse || right == recluse);
            names_killer || names_recluse
        })
        .collect();
    let pair = legal.first().cloned();
    Info::Prepared {
        role_id: None,
        pair: [
            pair.as_ref().map(|(left, _)| left.clone()),
            pair.as_ref().map(|(_, right)| right.clone()),
        ],
        zero: false,
        impaired: impaired || drunk || vortox,
        options: legal
            .iter()
            .map(|(left, right)| pair_key(left, right))
            .collect(),
    }
}

/// Rejects a pair the current answer does not allow. Only the two players
/// matter; their order in the answer is irrelevant.
pub fn accept(info: &Info, given: &Value) -> Result<(), String> {
    let Some((left, right)) = pair_of(given) else {
        return Err("Ответ должен назвать двух игроков.".to_string());
    };
    let forward = pair_key(&left, &right);
    let reverse = pair_key(&right, &left);
    let legal = info.options().into_iter().any(|option| match option {
        Value::String(text) => {
            text.to_utf8().as_deref() == Ok(forward.as_str())
                || text.to_utf8().as_deref() == Ok(reverse.as_str())
        }
        _ => false,
    });
    if legal {
        Ok(())
    } else {
        Err("Один из двух игроков должен быть Демоном.".to_string())
    }
}

/// The completed step's note: the two players the host actually showed.
pub fn note(state: &State, step: &Value, impaired: bool) -> (Option<&'static str>, String, Value) {
    let actor = model::string(step, "actorId");
    let pair =
        model::get(step, "given")
            .and_then(pair_of)
            .or_else(|| match info(state, actor.as_ref()) {
                Info::Prepared { pair, .. } => pair[0].clone().zip(pair[1].clone()),
                _ => None,
            });
    let drunk = actor
        .as_ref()
        .and_then(|id| model::player_role(state, id))
        .as_deref()
        == Some("drunk");
    let suffix = if impaired || drunk || information_must_be_false(state) {
        " Ведущий может дать ложную информацию: ни один из них не обязан быть Демоном."
    } else {
        ""
    };
    let text = format!("Демон убил Мудреца. Покажите 2 игроков, один из которых — Демон.{suffix}");
    let Some((left, right)) = pair else {
        return (Some(NOTE_KEY), text, Value::Null);
    };
    let left_name = model::name_of(state, &left);
    let right_name = model::name_of(state, &right);
    let vars = object(vec![
        (
            "pair",
            Value::Array(vec![Value::String(left), Value::String(right)]),
        ),
        (
            "names",
            model::text_value(&format!("{left_name} и {right_name}")),
        ),
    ]);
    (Some(NOTE_KEY), text, vars)
}

/// The recorded Demon who killed the Sage, else the current Demon for a death
/// written without an attack source. The pair names the killer even after the
/// Demon character moves to another seat.
fn demon_killer(state: &State, actor: Option<&Wtf16>) -> Option<Wtf16> {
    if let Some(actor) = actor
        && let Some(killer) = model::array(state.value(), "deaths")
            .iter()
            .rev()
            .find_map(|death| {
                let same = model::string(death, "playerId").as_ref() == Some(actor);
                if same && model::boolean(death, "demon").unwrap_or(false) {
                    model::string(death, "attackerId")
                } else {
                    None
                }
            })
        && model::player(state, &killer).is_some()
    {
        return Some(killer);
    }
    model::ordered(state)
        .into_iter()
        .find(|(id, _)| {
            model::player_role(state, id)
                .as_deref()
                .and_then(super::roles::team_of)
                == Some(Team::Demon)
        })
        .map(|(id, _)| id)
}

/// The first Recluse who may register as the Demon (Recluse r3007 jinx).
fn unimpaired_recluse(state: &State) -> Option<Wtf16> {
    model::ordered(state)
        .into_iter()
        .find(|(id, _)| {
            model::player_role(state, id).as_deref() == Some("recluse")
                && !is_impaired(state, id, state_at(state))
        })
        .map(|(id, _)| id)
}

fn every_pair(state: &State) -> Vec<(Wtf16, Wtf16)> {
    let seats = model::order(state);
    let mut pairs = Vec::new();
    for left in 0..seats.len() {
        for right in (left + 1)..seats.len() {
            pairs.push((seats[left].clone(), seats[right].clone()));
        }
    }
    pairs
}

fn pair_key(left: &Wtf16, right: &Wtf16) -> String {
    format!(
        "{}|{}",
        left.to_utf8().unwrap_or_default(),
        right.to_utf8().unwrap_or_default()
    )
}

fn pair_of(value: &Value) -> Option<(Wtf16, Wtf16)> {
    let pair = model::array(value, "pair");
    if pair.len() != 2 {
        return None;
    }
    let left = match pair.first()? {
        Value::String(id) => id.clone(),
        _ => return None,
    };
    let right = match pair.get(1)? {
        Value::String(id) => id.clone(),
        _ => return None,
    };
    Some((left, right))
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 5] = ["sage", "chef", "po", "clockmaker", "savant"];

    fn id(raw: &str) -> Wtf16 {
        Wtf16::from_utf8(raw)
    }

    fn assign(state: &mut State, seat: &str, role: &str, team: &str) {
        model::with_player(state, &id(seat), |player| {
            set(player, "roleId", text_value(role));
            set(player, "team", text_value(team));
        });
    }

    fn night_state(night: u32) -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        assign(&mut state, "1", "sage", "good");
        assign(&mut state, "2", "chef", "good");
        assign(&mut state, "3", "po", "evil");
        assign(&mut state, "4", "clockmaker", "good");
        assign(&mut state, "5", "savant", "good");
        for seat in ["1", "2", "3", "4", "5"] {
            model::with_player(&mut state, &id(seat), |player| {
                set(player, "name", text_value(&format!("P{seat}")));
            });
        }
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
                object(vec![(
                    "number",
                    Value::Number(f64::from(night.saturating_sub(1))),
                )]),
            );
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "night");
        let mut context = ExecutionContext::new(
            id("cmd"),
            id("2026-12-02T00:00:00.000Z"),
            id(crate::command::RULESET_VERSION),
            &id("fp"),
            &state,
        );
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn kill(
        state: &mut State,
        context: &mut ExecutionContext,
        seat: &str,
        cause: &str,
        phase: &str,
        number: u32,
    ) {
        crate::tb::death::kill(state, context, &id(seat), cause, phase, number);
    }

    fn sage_step(state: &State) -> Option<Value> {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "sage"))
    }

    fn options(info: &Info) -> Vec<String> {
        info.options()
            .into_iter()
            .filter_map(|option| match option {
                Value::String(text) => text.to_utf8().ok(),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_demon_kill_queues_the_sage_with_the_killer_in_every_pair() {
        let (mut state, mut context) = night_state(2);
        assert!(sage_step(&state).is_none(), "the living Sage never wakes");

        kill(&mut state, &mut context, "1", "demon", "night", 2);

        let step = sage_step(&state).expect("the Demon kill wakes the Sage");
        assert_eq!(model::boolean(&step, "deadTonight"), Some(true));
        let info = info(&state, Some(&id("1")));
        let options = options(&info);
        assert!(!options.is_empty());
        for option in &options {
            assert!(
                option.split('|').any(|seat| seat == "3"),
                "every pair names the Demon: {option}"
            );
        }
        match info {
            Info::Prepared { pair, .. } => {
                let pair: Vec<Wtf16> = pair.iter().flatten().cloned().collect();
                assert!(pair.contains(&id("3")));
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn an_execution_or_another_death_gives_no_sage_step() {
        let (mut state, mut context) = night_state(2);
        kill(&mut state, &mut context, "1", "execution", "day", 1);
        assert!(
            sage_step(&state).is_none(),
            "the executed Sage learns nothing"
        );

        let (mut state, mut context) = night_state(2);
        kill(&mut state, &mut context, "1", "ability", "night", 2);
        assert!(
            sage_step(&state).is_none(),
            "only the Demon's own kill wakes the Sage"
        );
    }

    #[test]
    fn the_pair_names_the_killer_after_the_demon_character_moves() {
        let (mut state, mut context) = night_state(2);
        kill(&mut state, &mut context, "1", "demon", "night", 2);
        model::with_state_object(&mut state, |root| {
            if let Some(Value::Array(deaths)) = model::field_mut(root, "deaths")
                && let Some(death) = deaths.last_mut()
            {
                model::set(death, "attackerId", Value::String(id("3")));
                model::set(death, "demon", Value::Bool(true));
            }
        });
        // The Barber moved the Demon character after the attack.
        assign(&mut state, "3", "artist", "good");
        assign(&mut state, "4", "po", "evil");

        let options = options(&info(&state, Some(&id("1"))));
        assert!(!options.is_empty());
        for option in &options {
            assert!(
                option.split('|').any(|seat| seat == "3"),
                "the pair names the killer, not the current holder: {option}"
            );
        }
        assert!(
            options
                .iter()
                .any(|option| !option.split('|').any(|seat| seat == "4")),
            "the current holder is not required"
        );
    }

    #[test]
    fn a_vortox_forbids_the_demon_and_impairment_opens_every_pair() {
        let (mut state, mut context) = night_state(2);
        assign(&mut state, "3", "vortox", "evil");
        kill(&mut state, &mut context, "1", "demon", "night", 2);
        let vortox_options = options(&info(&state, Some(&id("1"))));
        assert!(!vortox_options.is_empty());
        for option in &vortox_options {
            assert!(
                !option.split('|').any(|seat| seat == "3"),
                "the Vortox forbids naming the Demon: {option}"
            );
        }

        let (mut state, mut context) = night_state(2);
        kill(&mut state, &mut context, "1", "demon", "night", 2);
        let at = crate::effects::state_at(&state);
        crate::effects::add_player_effect(&mut state, "poison", &id("3"), &id("1"), at, None);
        let options = options(&info(&state, Some(&id("1"))));
        assert_eq!(options.len(), 10, "an impaired Sage may show any pair");
        assert!(options.iter().any(|option| option.as_str() == "1|3"));
        assert!(options.iter().any(|option| option.as_str() == "1|2"));
    }

    #[test]
    fn the_note_names_the_pair_the_host_showed() {
        let (mut state, mut context) = night_state(2);
        kill(&mut state, &mut context, "1", "demon", "night", 2);
        let key = model::string(&sage_step(&state).unwrap(), "key")
            .and_then(|key| key.to_utf8().ok())
            .unwrap();
        let given = object(vec![
            ("kind", text_value("player-pair")),
            (
                "pair",
                Value::Array(vec![Value::String(id("1")), Value::String(id("3"))]),
            ),
        ]);

        let completed = complete_step(
            &mut state,
            &mut context,
            &key,
            &object(vec![("given", given)]),
        )
        .unwrap();

        assert_eq!(model::string(&completed, "noteKey"), Some(id(NOTE_KEY)));
        let text = model::string(&completed, "note")
            .and_then(|text| text.to_utf8().ok())
            .unwrap();
        assert!(text.contains("Демон убил Мудреца"), "{text}");
        let vars = model::get(&completed, "noteVars").unwrap();
        let pair = model::array(vars, "pair");
        assert_eq!(pair.len(), 2);
        assert_eq!(pair[0], Value::String(id("1")));
        assert_eq!(pair[1], Value::String(id("3")));
        let names = model::string(vars, "names")
            .and_then(|names| names.to_utf8().ok())
            .unwrap();
        assert!(names.contains("P1") && names.contains("P3"), "{names}");
    }
}
