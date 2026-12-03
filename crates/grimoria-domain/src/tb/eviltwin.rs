//! The Evil Twin (`r3101`): "You & an opposing player know each other. If the
//! good player is executed, evil wins. Good can't win if you both live."
//!
//! Pinned source: `docs/official/wiki/Evil_Twin.r3101.wikitext`.
//! TypeScript reference: `src/core/roles/eviltwin/role.ts` and
//! `src/core/engine/death.ts` (`evilTwinPair`, `checkWin`).
//!
//! The pair is two players, not two characters: a character change never moves
//! the pair. The Storyteller's chosen ids in `setup.evilTwinGoodPlayerId` and
//! `setup.evilTwinPlayerId` are authoritative; a save without them falls back
//! to the player holding the `evilTwinGoodId` character and the player holding
//! the `eviltwin` character.

use grimoria_wire::{Value, Wtf16};

use crate::state::State;

use super::model::{self, object, text_value};

/// The first-night introduction note key, shared with the pinned text.
pub const NOTE_KEY: &str = "note.sv.evilTwin";
/// The note shown while the Storyteller has not chosen the opposing player.
pub const MISSING_KEY: &str = "note.sv.evilTwinMissing";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pair {
    pub good: Wtf16,
    pub evil: Wtf16,
}

fn stored(state: &State, name: &str) -> Option<Wtf16> {
    model::get(state.value(), "setup")
        .and_then(|setup| model::string(setup, name))
        .filter(|id| model::player(state, id).is_some())
}

fn holder(state: &State) -> Option<Wtf16> {
    model::ordered(state)
        .into_iter()
        .find(|(_, player)| model::role_of(player).as_deref() == Some("eviltwin"))
        .map(|(id, _)| id)
}

/// The TypeScript retention predicate: a Minion the Vigormortis killed keeps
/// its ability while a sober, healthy Vigormortis lives.
fn keeps_ability(state: &State, player_id: &Wtf16) -> bool {
    let Some(role) = model::player_role(state, player_id) else {
        return false;
    };
    if super::roles::team_of(&role) != Some(super::roles::Team::Minion) {
        return false;
    }
    let at = crate::effects::state_at(state);
    let graph = crate::effects::effect_graph(state, at);
    if crate::effects::is_impaired_with_graph(&graph, player_id) {
        return false;
    }
    let killed = model::array(state.value(), "deaths").iter().any(|death| {
        let player = model::string(death, "playerId");
        let matches_player = player.as_ref() == Some(player_id);
        let demon = model::boolean(death, "demon").unwrap_or(false);
        let ability = model::string(death, "ability").and_then(|value| value.to_utf8().ok());
        let fake = model::boolean(death, "fake").unwrap_or(false);
        matches_player && !fake && demon && ability.as_deref() == Some("vigormortis")
    });
    if !killed {
        return false;
    }
    model::ordered(state).into_iter().any(|(id, player)| {
        model::role_of(&player).as_deref() == Some("vigormortis")
            && model::boolean(&player, "alive").unwrap_or(false)
            && !crate::effects::is_impaired_with_graph(&graph, &id)
    })
}

/// The stored pair, or the pair inferred from the two characters. The pair is
/// one good and one evil player; an inconsistent pair has no ability.
pub fn pair(state: &State) -> Option<Pair> {
    let evil = stored(state, "evilTwinPlayerId").or_else(|| holder(state))?;
    let good = stored(state, "evilTwinGoodPlayerId").or_else(|| {
        let role = model::get(state.value(), "setup")
            .and_then(|setup| model::string(setup, "evilTwinGoodId"))
            .and_then(|value| value.to_utf8().ok())?;
        model::ordered(state)
            .into_iter()
            .find(|(_, player)| model::role_of(player).as_deref() == Some(role.as_str()))
            .map(|(id, _)| id)
    })?;
    if good == evil {
        return None;
    }
    if model::alignment_of_player(state, &good)? != "good"
        || model::alignment_of_player(state, &evil)? != "evil"
    {
        return None;
    }
    Some(Pair { good, evil })
}

/// True while the holder works and the stored pair is missing or illegal.
/// The night cannot end until the Storyteller names both players.
pub fn partner_missing(state: &State) -> bool {
    let Some(holder) = holder(state) else {
        return false;
    };
    let works = model::is_alive(state, &holder) || keeps_ability(state, &holder);
    if !works {
        return false;
    }
    // Only the Storyteller's stored pair clears the gate; the character
    // fallback is not a chosen pair (TypeScript evilTwinPartnerMissing).
    let Some(good) = stored(state, "evilTwinGoodPlayerId") else {
        return true;
    };
    let Some(evil) = stored(state, "evilTwinPlayerId") else {
        return true;
    };
    if good == evil {
        return true;
    }
    if model::alignment_of_player(state, &good) != Some("good")
        || model::alignment_of_player(state, &evil) != Some("evil")
    {
        return true;
    }
    holder != good && holder != evil
}

/// The pair while the Evil Twin's ability works: the holder is alive, or is the
/// player being executed (the death is resolved after the ability), or retains
/// its ability through the Vigormortis. A drunk or poisoned holder has none.
pub fn ability(state: &State, executing: Option<&Wtf16>) -> Option<Pair> {
    let pair = pair(state)?;
    let holder = holder(state)?;
    if holder != pair.good && holder != pair.evil {
        return None;
    }
    let alive = model::is_alive(state, &holder);
    if !alive && Some(&holder) != executing && !keeps_ability(state, &holder) {
        return None;
    }
    if crate::effects::is_impaired(state, &holder, crate::effects::state_at(state)) {
        return None;
    }
    Some(pair)
}

/// "If the good player is executed, evil wins."
pub fn good_twin_executed(state: &State, executed: &Wtf16) -> bool {
    ability(state, Some(executed)).is_some_and(|pair| &pair.good == executed)
}

/// "Good can't win if you both live."
pub fn blocks_good_win(state: &State) -> bool {
    ability(state, None).is_some_and(|pair| {
        model::is_alive(state, &pair.good) && model::is_alive(state, &pair.evil)
    })
}

/// The Russian label the journal text carries (TypeScript `roleLabel`).
fn label(role_id: &str) -> String {
    let russian = super::roles::label_ru(role_id);
    if russian == "—" {
        role_id.to_string()
    } else {
        russian.to_string()
    }
}

/// The first-night introduction: the two players and the character the Good
/// Twin has. The fourth value is the typed record the journal keeps (the
/// reference engine's `given`), written only when the ruleset records it.
pub fn note(
    state: &State,
    actor: Option<&Wtf16>,
) -> (Option<&'static str>, String, Value, Option<Value>) {
    let actor_name = actor.map_or_else(|| "—".to_string(), |id| model::name_of(state, id));
    let Some(pair) = pair(state) else {
        let text = format!(
            "Покажите Близнецам друг друга: {actor_name} и —. Выберите партнёра в ручной правке."
        );
        let vars = object(vec![("actor", text_value(&actor_name))]);
        return (Some(MISSING_KEY), text, vars, None);
    };
    let twin_name = model::name_of(state, &pair.good);
    let twin_role = model::player_role(state, &pair.good).unwrap_or_default();
    let text = format!(
        "Покажите Близнецам друг друга: {actor_name} и {twin_name} ({}).",
        label(&twin_role)
    );
    let vars = object(vec![
        ("actor", text_value(&actor_name)),
        ("twin", text_value(&twin_name)),
        ("twinRole", text_value(&twin_role)),
    ]);
    let shown = object(vec![
        ("kind", text_value("note")),
        ("textKey", text_value(NOTE_KEY)),
        ("textVars", vars.clone()),
        ("text", text_value(&text)),
        (
            "shown",
            Value::Array(vec![
                object(vec![
                    ("playerId", Value::String(pair.evil.clone())),
                    (
                        "roleId",
                        model::player_role(state, &pair.evil)
                            .map_or(Value::Null, |role| text_value(&role)),
                    ),
                ]),
                object(vec![
                    ("playerId", Value::String(pair.good.clone())),
                    (
                        "roleId",
                        model::player_role(state, &pair.good)
                            .map_or(Value::Null, |role| text_value(&role)),
                    ),
                ]),
            ]),
        ),
    ]);
    (Some(NOTE_KEY), text, vars, Some(shown))
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 5] = ["eviltwin", "clockmaker", "artist", "soldier", "imp"];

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

    fn assign(state: &mut State, seat: &str, role: &str, team: &str) {
        model::with_player(state, &id(seat), |player| {
            set(player, "name", text_value(&format!("P{seat}")));
            set(player, "roleId", text_value(role));
            set(player, "team", text_value(team));
        });
    }

    /// Seat 1 is the Evil Twin, seat 2 the Good Twin (Clockmaker), seat 5 the
    /// Demon. The pair is left implicit so the character fallback is tested.
    fn night_state() -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        assign(&mut state, "1", "eviltwin", "evil");
        assign(&mut state, "2", "clockmaker", "good");
        assign(&mut state, "3", "artist", "good");
        assign(&mut state, "4", "soldier", "good");
        assign(&mut state, "5", "imp", "evil");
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
                    ("number", Value::Number(1.0)),
                    ("queue", Value::Array(Vec::new())),
                    ("blocked", Value::Array(Vec::new())),
                ]),
            );
            set(root, "day", object(vec![("number", Value::Number(1.0))]));
            set(root, "deaths", Value::Array(Vec::new()));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
            if let Some(setup) = model::field_mut(root, "setup") {
                set(setup, "evilTwinGoodId", text_value("clockmaker"));
                set(setup, "evilTwinGoodPlayerId", Value::Null);
                set(setup, "evilTwinPlayerId", Value::Null);
            }
        });
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn step_key(state: &State) -> String {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "eviltwin"))
            .and_then(|step| model::string(&step, "key"))
            .and_then(|key| key.to_utf8().ok())
            .expect("the Evil Twin wakes on the first night")
    }

    fn execute(state: &mut State, context: &mut ExecutionContext, seat: &str) {
        let _ = crate::tb::death::kill(state, context, &id(seat), "execution", "day", 1);
        model::with_state_object(state, |root| {
            if let Some(day) = model::field_mut(root, "day") {
                set(
                    day,
                    "execution",
                    object(vec![
                        ("playerId", text_value(seat)),
                        ("cause", text_value("execution")),
                    ]),
                );
            }
        });
    }

    fn winner_team(state: &State) -> Option<String> {
        let winner = model::get(state.value(), "winner")?;
        if matches!(winner, Value::Null) {
            return None;
        }
        model::string(winner, "team").and_then(|team| team.to_utf8().ok())
    }

    #[test]
    fn the_first_night_names_both_twins_and_the_good_character() {
        let (mut state, mut context) = night_state();
        let key = step_key(&state);
        let completed = complete_step(&mut state, &mut context, &key, &object(Vec::new())).unwrap();

        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some("note.finished".to_string())
        );
        let text = model::string(&completed, "note")
            .and_then(|text| text.to_utf8().ok())
            .unwrap();
        assert_eq!(text, "Шаг выполнен.");
        assert!(!matches!(
            model::get(&completed, "given"),
            None | Some(Value::Null)
        ));
        assert_eq!(
            pair(&state),
            Some(Pair {
                good: id("2"),
                evil: id("1")
            })
        );
    }

    #[test]
    fn the_good_twins_execution_wins_for_evil() {
        let (mut state, mut context) = night_state();
        execute(&mut state, &mut context, "2");

        let winner = crate::tb::death::check_win(&mut state, false, &mut context).unwrap();

        assert_eq!(
            model::string(&winner, "team").and_then(|team| team.to_utf8().ok()),
            Some("evil".to_string())
        );
        assert_eq!(
            model::string(&winner, "reason").and_then(|reason| reason.to_utf8().ok()),
            Some("evil-twin".to_string())
        );
    }

    #[test]
    fn both_twins_alive_block_the_good_win() {
        let (mut state, mut context) = night_state();
        let _ = crate::tb::death::kill(&mut state, &mut context, &id("5"), "night", "night", 1);

        let winner = crate::tb::death::check_win(&mut state, false, &mut context);

        assert!(winner.is_none());
        assert_eq!(winner_team(&state), None);
    }

    #[test]
    fn a_dead_twin_lifts_the_block() {
        let (mut state, mut context) = night_state();
        let _ = crate::tb::death::kill(&mut state, &mut context, &id("1"), "night", "night", 1);
        let _ = crate::tb::death::kill(&mut state, &mut context, &id("5"), "night", "night", 1);

        let winner = crate::tb::death::check_win(&mut state, false, &mut context).unwrap();

        assert_eq!(
            model::string(&winner, "team").and_then(|team| team.to_utf8().ok()),
            Some("good".to_string())
        );
        assert_eq!(
            model::string(&winner, "reason").and_then(|reason| reason.to_utf8().ok()),
            Some("demon-dead".to_string())
        );
    }

    #[test]
    fn executing_the_evil_twin_does_not_end_the_game() {
        let (mut state, mut context) = night_state();
        execute(&mut state, &mut context, "1");

        let winner = crate::tb::death::check_win(&mut state, false, &mut context);

        assert!(winner.is_none());
        assert_eq!(winner_team(&state), None);
    }
    #[test]
    fn the_pinned_pair_survives_a_character_swap() {
        let (mut state, mut context) = night_state();
        model::with_state_object(&mut state, |root| {
            if let Some(setup) = model::field_mut(root, "setup") {
                set(setup, "evilTwinPlayerId", text_value("1"));
                set(setup, "evilTwinGoodPlayerId", text_value("2"));
            }
        });
        // A character swap changes both roles, never the stored players.
        assert!(model::replace_role(&mut state, &id("2"), "artist"));

        execute(&mut state, &mut context, "2");
        let winner = crate::tb::death::check_win(&mut state, false, &mut context)
            .expect("the good twin's execution wins");

        assert_eq!(
            model::string(&winner, "team").and_then(|team| team.to_utf8().ok()),
            Some("evil".to_string())
        );
        assert_eq!(
            model::string(&winner, "reason").and_then(|reason| reason.to_utf8().ok()),
            Some("evil-twin".to_string())
        );
    }
}
