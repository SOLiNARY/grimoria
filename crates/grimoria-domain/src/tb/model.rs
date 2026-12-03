//! Lossless accessors over the `pg.game.v4` state.
//!
//! The state stays a parsed JSON object; these helpers read and write the
//! fields the Trouble Brewing commands own. A missing or mistyped field reads
//! as `None` instead of panicking.

use grimoria_wire::{Value, Wtf16};

use crate::state::{State, entries, field, text};

use super::roles::{self, Team};

pub fn key(name: &str) -> Wtf16 {
    Wtf16::from_utf8(name)
}

pub fn text_value(value: &str) -> Value {
    Value::String(Wtf16::from_utf8(value))
}

pub fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Object(
        fields
            .into_iter()
            .map(|(name, value)| (key(name), value))
            .collect(),
    )
}

pub fn field_mut<'a>(value: &'a mut Value, name: &str) -> Option<&'a mut Value> {
    let Value::Object(fields) = value else {
        return None;
    };
    fields
        .iter_mut()
        .find(|(field_name, _)| field_name.to_utf8().as_deref() == Ok(name))
        .map(|(_, value)| value)
}

pub fn get<'a>(value: &'a Value, name: &str) -> Option<&'a Value> {
    entries(value).and_then(|fields| field(fields, name))
}

pub fn string(value: &Value, name: &str) -> Option<Wtf16> {
    text(get(value, name))
}

pub fn string_eq(value: &Value, name: &str, expected: &str) -> bool {
    string(value, name)
        .and_then(|value| value.to_utf8().ok())
        .is_some_and(|value| value == expected)
}

pub fn boolean(value: &Value, name: &str) -> Option<bool> {
    match get(value, name) {
        Some(Value::Bool(value)) => Some(*value),
        _ => None,
    }
}

pub fn number(value: &Value, name: &str) -> Option<f64> {
    match get(value, name) {
        Some(Value::Number(value)) => Some(*value),
        _ => None,
    }
}

pub fn integer(value: &Value, name: &str) -> Option<u32> {
    number(value, name)
        .filter(|value| *value >= 0.0)
        .map(|value| value as u32)
}

pub fn array<'a>(value: &'a Value, name: &str) -> &'a [Value] {
    match get(value, name) {
        Some(Value::Array(values)) => values,
        _ => &[],
    }
}

pub fn array_mut<'a>(value: &'a mut Value, name: &str) -> Option<&'a mut Vec<Value>> {
    match field_mut(value, name) {
        Some(Value::Array(values)) => Some(values),
        _ => None,
    }
}

pub fn set_text(state: &mut State, name: &str, value: &str) {
    state.set(name, text_value(value));
}

pub fn set_number(state: &mut State, value: u32) {
    state.set("number", Value::Number(f64::from(value)));
}

pub fn set_bool(state: &mut State, name: &str, value: bool) {
    state.set(name, Value::Bool(value));
}

pub fn set_number_field(state: &mut State, name: &str, value: u32) {
    state.set(name, Value::Number(f64::from(value)));
}

pub fn set(value: &mut Value, name: &str, replacement: Value) {
    let Value::Object(fields) = value else {
        return;
    };
    if let Some((_, slot)) = fields
        .iter_mut()
        .find(|(field_name, _)| field_name.to_utf8().as_deref() == Ok(name))
    {
        *slot = replacement;
    } else {
        fields.push((key(name), replacement));
    }
}

pub fn remove(value: &mut Value, name: &str) {
    if let Value::Object(fields) = value {
        fields.retain(|(field_name, _)| field_name.to_utf8().as_deref() != Ok(name));
    }
}

pub fn push(value: &mut Value, name: &str, item: Value) {
    match array_mut(value, name) {
        Some(values) => values.push(item),
        None => set(value, name, Value::Array(vec![item])),
    }
}

// ---------------------------------------------------------------------------
// Players

pub fn order(state: &State) -> Vec<Wtf16> {
    array(state.value(), "order")
        .iter()
        .filter_map(|value| match value {
            Value::String(value) => Some(value.clone()),
            _ => None,
        })
        .collect()
}

pub fn player<'a>(state: &'a State, id: &Wtf16) -> Option<&'a Value> {
    let players = get(state.value(), "players")?;
    entries(players)?
        .iter()
        .find(|(name, _)| name == id)
        .map(|(_, value)| value)
}

/// Runs one mutation against the root object and writes the result back.
pub fn with_state_object<R>(state: &mut State, mutate: impl FnOnce(&mut Value) -> R) -> R {
    let mut root = state.to_value();
    let result = mutate(&mut root);
    *state = State::from_value(root).expect("the state remains an object");
    result
}

pub fn with_player<R>(
    state: &mut State,
    id: &Wtf16,
    mutate: impl FnOnce(&mut Value) -> R,
) -> Option<R> {
    with_state_object(state, |root| {
        let Value::Object(fields) = root else {
            return None;
        };
        let players = fields
            .iter_mut()
            .find(|(name, _)| name.to_utf8().as_deref() == Ok("players"))
            .map(|(_, value)| value)?;
        let Value::Object(players) = players else {
            return None;
        };
        players
            .iter_mut()
            .find(|(name, _)| name == id)
            .map(|(_, value)| mutate(value))
    })
}

pub fn ordered(state: &State) -> Vec<(Wtf16, Value)> {
    order(state)
        .into_iter()
        .filter_map(|id| player(state, &id).map(|value| (id, value.clone())))
        .collect()
}

pub fn living_ids(state: &State) -> Vec<Wtf16> {
    ordered(state)
        .into_iter()
        .filter(|(_, player)| boolean(player, "alive").unwrap_or(false))
        .map(|(id, _)| id)
        .collect()
}

pub fn role_of(player: &Value) -> Option<String> {
    string(player, "roleId").and_then(|value| value.to_utf8().ok())
}

pub fn effective_role(player: &Value) -> Option<String> {
    let actual = role_of(player);
    if actual.as_deref() == Some("drunk") {
        return string(player, "shownRoleId").and_then(|value| value.to_utf8().ok());
    }
    actual
}

pub fn player_role(state: &State, id: &Wtf16) -> Option<String> {
    player(state, id).and_then(role_of)
}

pub fn player_effective_role(state: &State, id: &Wtf16) -> Option<String> {
    player(state, id).and_then(effective_role)
}

/// The player's current alignment. A changed `team` (the Goon) wins over the
/// character's printed team, matching `realTeamOf` in the reference engine.
pub fn alignment_of_player(state: &State, id: &Wtf16) -> Option<&'static str> {
    if let Some(player) = player(state, id)
        && let Some(team) = string(player, "team").and_then(|value| value.to_utf8().ok())
    {
        match team.as_str() {
            "good" => return Some("good"),
            "evil" => return Some("evil"),
            _ => {}
        }
    }
    team_of_player(state, id).map(|team| if team.is_good() { "good" } else { "evil" })
}

pub fn team_of_player(state: &State, id: &Wtf16) -> Option<Team> {
    let role = player_role(state, id)?;
    let printed = roles::team_of(&role);
    let stored = player(state, id)
        .and_then(|player| string(player, "team"))
        .and_then(|value| value.to_utf8().ok());
    match (stored.as_deref(), printed) {
        (Some("evil"), Some(team)) if team.is_good() => Some(Team::Minion),
        (Some("good"), Some(team)) if !team.is_good() => Some(Team::Outsider),
        _ => printed,
    }
}

pub fn is_alive(state: &State, id: &Wtf16) -> bool {
    player(state, id)
        .and_then(|player| boolean(player, "alive"))
        .unwrap_or(false)
}

pub fn name_value(state: &State, id: &Wtf16) -> Wtf16 {
    player(state, id)
        .and_then(|player| string(player, "name"))
        .unwrap_or_default()
}

pub fn name_of(state: &State, id: &Wtf16) -> String {
    player(state, id)
        .and_then(|player| string(player, "name"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default()
}

pub fn seat_of(state: &State, id: &Wtf16) -> usize {
    order(state)
        .iter()
        .position(|candidate| candidate == id)
        .map_or(0, |at| at + 1)
}

pub fn id_of(state: &State, raw: &str) -> Option<Wtf16> {
    order(state)
        .into_iter()
        .find(|id| id.to_utf8().as_deref() == Ok(raw))
}

// ---------------------------------------------------------------------------
// Phases

pub fn phase(state: &State) -> String {
    state
        .string("phase")
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default()
}

pub fn night_number(state: &State) -> u32 {
    get(state.value(), "night")
        .and_then(|night| integer(night, "number"))
        .unwrap_or(0)
}

pub fn day_number(state: &State) -> u32 {
    get(state.value(), "day")
        .and_then(|day| integer(day, "number"))
        .unwrap_or(0)
}

pub fn setup_count(state: &State) -> u32 {
    get(state.value(), "setup")
        .and_then(|setup| integer(setup, "count"))
        .unwrap_or(0)
}

pub fn setup_roles(state: &State) -> Vec<String> {
    get(state.value(), "setup")
        .map(|setup| {
            array(setup, "roles")
                .iter()
                .filter_map(|value| match value {
                    Value::String(value) => value.to_utf8().ok(),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn script_roles(state: &State) -> Vec<String> {
    get(state.value(), "script")
        .map(|script| {
            array(script, "roles")
                .iter()
                .filter_map(|value| match value {
                    Value::String(value) => value.to_utf8().ok(),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn script_edition(state: &State) -> String {
    get(state.value(), "script")
        .and_then(|script| string(script, "edition"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default()
}

/// Whether the script declares an edition either directly or through one of
/// its roles, matching `isBmrScript`/`isSnvScript` in the reference engine.
pub fn script_is_edition(state: &State, edition: &str) -> bool {
    if script_edition(state) == edition {
        return true;
    }
    script_roles(state).into_iter().any(|role| {
        crate::registry::character(&role)
            .is_some_and(|character| character.edition.as_str() == edition)
    })
}

pub fn script_has_role(state: &State, role_id: &str) -> bool {
    script_roles(state).into_iter().any(|role| role == role_id)
}

/// The registry edition of a role, used to classify a queued night step.
pub fn role_edition(role_id: &str) -> Option<crate::registry::Edition> {
    crate::registry::character(role_id).map(|character| character.edition)
}

pub fn role_is_supported(role_id: &str) -> bool {
    crate::registry::character(role_id).is_some()
}

pub fn log_count(state: &State) -> usize {
    array(state.value(), "log").len()
}

pub fn add_log(state: &mut State, entry: Value) {
    with_state_object(state, |root| push(root, "log", entry));
}

pub fn state_id(state: &State) -> String {
    state
        .string("id")
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default()
}

pub fn nullable_string(value: Option<&Value>) -> Value {
    match value {
        Some(Value::String(value)) => Value::String(value.clone()),
        _ => Value::Null,
    }
}

pub fn strings(values: impl IntoIterator<Item = Value>) -> Vec<String> {
    values
        .into_iter()
        .filter_map(|value| match value {
            Value::String(value) => value.to_utf8().ok(),
            _ => None,
        })
        .collect()
}

pub fn string_ids(values: &[Value]) -> Vec<Wtf16> {
    values
        .iter()
        .filter_map(|value| match value {
            Value::String(value) => Some(value.clone()),
            _ => None,
        })
        .collect()
}

/// Reads the seats whose effective character is `role_id`.
pub fn actors(state: &State, role_id: &str) -> Vec<Wtf16> {
    ordered(state)
        .into_iter()
        .filter(|(_, player)| effective_role(player).as_deref() == Some(role_id))
        .map(|(id, _)| id)
        .collect()
}

pub fn first_actor(state: &State, role_id: &str) -> Option<Wtf16> {
    ordered(state)
        .into_iter()
        .find(|(_, player)| {
            boolean(player, "alive").unwrap_or(false)
                && effective_role(player).as_deref() == Some(role_id)
        })
        .map(|(id, _)| id)
}

/// The last execution death of one day.
pub fn execution_death(state: &State, day: u32) -> Option<&Value> {
    array(state.value(), "deaths").iter().rev().find(|death| {
        string_eq(death, "cause", "execution")
            && string_eq(death, "phase", "day")
            && integer(death, "number") == Some(day)
    })
}

fn alignment(team: Team) -> &'static str {
    if team.is_good() { "good" } else { "evil" }
}

fn write_role(state: &mut State, id: &Wtf16, role_id: &str, team: &str, previous: Option<&str>) {
    with_player(state, id, |player| {
        set(
            player,
            "changedFrom",
            previous.map_or(Value::Null, text_value),
        );
        set(player, "roleId", text_value(role_id));
        set(player, "shownRoleId", text_value(role_id));
        set(player, "team", text_value(team));
        set(player, "used", Value::Object(Vec::new()));
    });
}

/// Replaces a seat's character and alignment from the registry, resets its
/// once-per-game use, and re-queues the new wake when it is still ahead.
pub fn replace_role(state: &mut State, id: &Wtf16, new_role: &str) -> bool {
    replace_role_with(state, id, new_role, true)
}

/// The same change without a queued wake. The Pit-Hag's created Demon is
/// resolved by the step's arbitrary deaths, never by its own turn (r2998).
pub fn replace_role_with(state: &mut State, id: &Wtf16, new_role: &str, requeue: bool) -> bool {
    let Some(character) = crate::registry::character(new_role) else {
        return false;
    };
    let Some(previous) = player_role(state, id) else {
        return false;
    };
    if previous == new_role {
        return true;
    }
    write_role(
        state,
        id,
        character.id,
        alignment(character.team),
        Some(previous.as_str()),
    );
    if requeue {
        super::night::requeue_after_role_change(state, id);
    }
    true
}

/// Swaps two seats' characters and their current alignments.
pub fn swap_roles(state: &mut State, first: &Wtf16, second: &Wtf16) -> bool {
    if first == second {
        return false;
    }
    let Some(first_role) = player_role(state, first) else {
        return false;
    };
    let Some(second_role) = player_role(state, second) else {
        return false;
    };
    if first_role == second_role {
        return false;
    }
    let Some(first_team) = alignment_of_player(state, first) else {
        return false;
    };
    let Some(second_team) = alignment_of_player(state, second) else {
        return false;
    };
    write_role(
        state,
        first,
        &second_role,
        second_team,
        Some(first_role.as_str()),
    );
    write_role(
        state,
        second,
        &first_role,
        first_team,
        Some(second_role.as_str()),
    );
    super::night::requeue_after_role_change(state, first);
    super::night::requeue_after_role_change(state, second);
    true
}

/// Changes only a seat's alignment; the character and its used flags stay.
pub fn set_alignment(state: &mut State, id: &Wtf16, team: &str) -> bool {
    if !matches!(team, "good" | "evil") || player(state, id).is_none() {
        return false;
    }
    with_player(state, id, |player| set(player, "team", text_value(team)));
    true
}

pub fn mark_used(state: &mut State, id: &Wtf16, field_name: &str) {
    with_player(state, id, |player| {
        let mut used = get(player, "used")
            .cloned()
            .unwrap_or(Value::Object(Vec::new()));
        set(&mut used, field_name, Value::Bool(true));
        set(player, "used", used);
    });
}

pub fn used_flag(state: &State, id: &Wtf16, field_name: &str) -> bool {
    player(state, id)
        .and_then(|player| get(player, "used"))
        .and_then(|used| boolean(used, field_name))
        .unwrap_or(false)
}

/// Reads the seat at a one-based position of the order.
pub fn id_at(state: &State, index: usize) -> Option<Wtf16> {
    order(state).get(index).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tb::night::{build_queue, night_queue};
    use crate::tb::setup::tests_support::game;

    fn night_state() -> State {
        let mut state = game(5, &["poisoner", "imp", "chef", "soldier", "mayor"]);
        for (id, role, team) in [
            ("1", "poisoner", "evil"),
            ("2", "imp", "evil"),
            ("3", "chef", "good"),
            ("4", "soldier", "good"),
            ("5", "mayor", "good"),
        ] {
            with_player(&mut state, &key(id), |player| {
                set(player, "roleId", text_value(role));
                set(player, "team", text_value(team));
            });
        }
        set_text(&mut state, "phase", "night");
        with_state_object(&mut state, |root| {
            set(
                root,
                "night",
                object(vec![
                    ("number", Value::Number(2.0)),
                    ("queue", Value::Array(Vec::new())),
                    ("currentIndex", Value::Number(0.0)),
                    ("demonChanged", Value::Bool(false)),
                ]),
            );
        });
        let queue = build_queue(&state);
        with_state_object(&mut state, |root| {
            if let Some(night) = field_mut(root, "night") {
                set(night, "queue", Value::Array(queue));
            }
        });
        state
    }

    fn finish_step(state: &mut State, role_id: &str) {
        with_state_object(state, |root| {
            if let Some(Value::Array(queue)) =
                field_mut(root, "night").and_then(|night| field_mut(night, "queue"))
                && let Some(step) = queue
                    .iter_mut()
                    .find(|step| string_eq(step, "roleId", role_id))
            {
                set(step, "done", Value::Bool(true));
            }
        });
    }

    fn team_text(state: &State, id: &Wtf16) -> Option<String> {
        player(state, id)
            .and_then(|player| string(player, "team"))
            .and_then(|value| value.to_utf8().ok())
    }

    fn living_demons(state: &State) -> usize {
        living_ids(state)
            .into_iter()
            .filter(|id| team_of_player(state, id) == Some(Team::Demon))
            .count()
    }

    #[test]
    fn replace_role_takes_the_registry_team_and_resets_use() {
        let mut state = night_state();
        let first = key("1");
        mark_used(&mut state, &first, "poisoner");
        assert!(replace_role(&mut state, &first, "empath"));

        let player = player(&state, &first).unwrap();
        assert_eq!(role_of(player).as_deref(), Some("empath"));
        assert_eq!(team_text(&state, &first).as_deref(), Some("good"));
        assert_eq!(
            changed_from(&state, &first).as_deref(),
            Some("poisoner"),
            "the previous character is recorded"
        );
        assert_eq!(
            get(player, "used")
                .and_then(entries)
                .map(|entries| entries.len()),
            Some(0),
            "the new character starts with fresh once-per-game use"
        );
        assert_eq!(alignment_of_player(&state, &first), Some("good"));
    }

    #[test]
    fn replace_role_requeues_only_a_later_wake() {
        let mut state = night_state();
        finish_step(&mut state, "poisoner");
        let first = key("1");
        assert!(replace_role(&mut state, &first, "empath"));
        assert!(
            night_queue(&state)
                .iter()
                .any(|step| string_eq(step, "roleId", "empath")
                    && string(step, "actorId").as_ref() == Some(&first)
                    && !boolean(step, "done").unwrap_or(false)),
            "the Empath's slot is later tonight"
        );

        let second = key("2");
        assert!(replace_role(&mut state, &second, "monk"));
        assert!(
            !night_queue(&state)
                .iter()
                .any(|step| string_eq(step, "roleId", "monk")),
            "an earlier slot is not retroactive"
        );
    }

    #[test]
    fn replacing_with_a_demon_changes_the_demon_count() {
        let mut state = night_state();
        let chef = key("3");
        assert_eq!(living_demons(&state), 1);
        assert!(replace_role(&mut state, &chef, "fanggu"));
        assert_eq!(team_text(&state, &chef).as_deref(), Some("evil"));
        assert_eq!(living_demons(&state), 2);
    }

    #[test]
    fn swap_roles_exchanges_characters_and_teams() {
        let mut state = night_state();
        let poisoner = key("1");
        let chef = key("3");
        mark_used(&mut state, &poisoner, "poisoner");
        assert!(swap_roles(&mut state, &poisoner, &chef));

        assert_eq!(player_role(&state, &poisoner).as_deref(), Some("chef"));
        assert_eq!(team_text(&state, &poisoner).as_deref(), Some("good"));
        assert_eq!(player_role(&state, &chef).as_deref(), Some("poisoner"));
        assert_eq!(team_text(&state, &chef).as_deref(), Some("evil"));
        assert_eq!(changed_from(&state, &poisoner).as_deref(), Some("poisoner"));
        assert_eq!(changed_from(&state, &chef).as_deref(), Some("chef"));
        assert!(!used_flag(&state, &poisoner, "poisoner"));
    }

    #[test]
    fn set_alignment_changes_only_the_team() {
        let mut state = night_state();
        let chef = key("3");
        assert!(set_alignment(&mut state, &chef, "evil"));
        assert_eq!(player_role(&state, &chef).as_deref(), Some("chef"));
        assert_eq!(team_text(&state, &chef).as_deref(), Some("evil"));
        assert_eq!(alignment_of_player(&state, &chef), Some("evil"));
        assert!(!set_alignment(&mut state, &chef, "purple"));
    }

    fn changed_from(state: &State, id: &Wtf16) -> Option<String> {
        player(state, id)
            .and_then(|player| string(player, "changedFrom"))
            .and_then(|value| value.to_utf8().ok())
    }

    #[test]
    fn a_player_field_round_trips() {
        let json = r#"{"phase":"setup","order":["1"],"players":{"1":{"id":"1","seat":1,"name":"","roleId":null,"alive":true}}}"#;
        let mut state = State::parse(json).unwrap();
        assert_eq!(role_of(player(&state, &key("1")).unwrap()), None);
        with_player(&mut state, &key("1"), |player| {
            set(player, "roleId", text_value("imp"));
            set(player, "name", text_value("Аня"));
        })
        .unwrap();
        let player = player(&state, &key("1")).unwrap();
        assert_eq!(role_of(player).as_deref(), Some("imp"));
        assert_eq!(name_of(&state, &key("1")), "Аня");
        assert!(is_alive(&state, &key("1")));
    }

    #[test]
    fn effective_role_unmasks_the_drunk() {
        let json = r#"{"players":{"1":{"roleId":"drunk","shownRoleId":"empath"}}}"#;
        let state = State::parse(json).unwrap();
        assert_eq!(
            effective_role(player(&state, &key("1")).unwrap()).as_deref(),
            Some("empath")
        );
    }
}
