//! Privacy-preserving projections.
//!
//! These mirror `publicGameView` (`src/core/model/state.ts`) and the player
//! handoff (`src/ui/screens/player-projection.ts`). A projection never reads a
//! real role, note, effect, bluff or the journal; only the fields named here
//! reach the output.

use grimoria_wire::{Value, WireError, Wtf16};

use crate::state::{State, entries, field, text};

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Object(
        fields
            .into_iter()
            .map(|(name, value)| (Wtf16::from_utf8(name), value))
            .collect(),
    )
}

fn is_object(value: &Value) -> bool {
    matches!(value, Value::Object(_))
}

fn array(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Array(items)) => items,
        _ => &[],
    }
}

fn get<'a>(value: &'a Value, name: &str) -> Option<&'a Value> {
    entries(value).and_then(|fields| field(fields, name))
}

fn string_of(value: Option<&Value>) -> Option<Wtf16> {
    text(value)
}

fn utf8(value: Option<&Value>) -> Option<String> {
    string_of(value).and_then(|value| value.to_utf8().ok())
}

fn player_of<'a>(state: &'a State, id: &Wtf16) -> Option<&'a Value> {
    let players = state.get("players").filter(|value| is_object(value))?;
    entries(players)?
        .iter()
        .find(|(name, _)| name == id)
        .map(|(_, value)| value)
}

fn order(state: &State) -> &[Value] {
    array(state.get("order"))
}

/// `publicGameView`: phase, counters, announced deaths and the winner.
pub fn public_projection(state: &State) -> Value {
    let mut living = 0usize;
    let mut registered: Vec<Wtf16> = Vec::new();
    for id in order(state) {
        let Some(id) = string_of(Some(id)) else {
            continue;
        };
        let player = player_of(state, &id);
        if !matches!(
            player.and_then(|player| get(player, "alive")),
            Some(Value::Bool(true))
        ) {
            continue;
        }
        living += 1;
        if matches!(
            player.and_then(|player| get(player, "registeredDead")),
            Some(Value::Bool(true))
        ) {
            registered.push(id);
        }
    }

    let day = state.get("day").filter(|value| is_object(value));
    let night = state.get("night").filter(|value| is_object(value));
    let number_of = |container: Option<&Value>| {
        container
            .and_then(|container| get(container, "number"))
            .cloned()
            .unwrap_or(Value::Number(0.0))
    };

    let announced: Vec<Wtf16> = array(day.and_then(|day| get(day, "morning")))
        .iter()
        .filter_map(|death| string_of(get(death, "playerId")))
        .collect();
    let execution = day
        .and_then(|day| get(day, "execution"))
        .filter(|execution| !matches!(get(execution, "deathId"), None | Some(Value::Null)))
        .and_then(|execution| string_of(get(execution, "playerId")));

    let mut names: Vec<Value> = Vec::new();
    let mut seen: Vec<Wtf16> = Vec::new();
    for id in announced.into_iter().chain(execution).chain(registered) {
        if seen.contains(&id) {
            continue;
        }
        seen.push(id.clone());
        match player_of(state, &id) {
            None => names.push(Value::String(Wtf16::from_utf8("\u{2014}"))),
            Some(player) => {
                if let Some(name) =
                    string_of(get(player, "name")).filter(|name| !name.as_code_units().is_empty())
                {
                    names.push(Value::String(name));
                }
            }
        }
    }

    let winner = match state.get("winner") {
        Some(winner) if is_object(winner) => object(vec![
            ("team", get(winner, "team").cloned().unwrap_or(Value::Null)),
            (
                "reason",
                get(winner, "reason").cloned().unwrap_or(Value::Null),
            ),
        ]),
        _ => Value::Null,
    };

    object(vec![
        ("phase", state.get("phase").cloned().unwrap_or(Value::Null)),
        ("day", number_of(day)),
        ("night", number_of(night)),
        ("living", Value::Number(living as f64)),
        ("total", Value::Number(order(state).len() as f64)),
        ("deaths", Value::Array(names)),
        ("winner", winner),
    ])
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(value)) => *value,
        Some(Value::Number(value)) => *value != 0.0 && !value.is_nan(),
        Some(Value::String(value)) => !value.as_code_units().is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

fn shown_alignment(player: Option<&Value>) -> Value {
    let Some(player) = player else {
        return Value::Null;
    };
    if utf8(get(player, "roleId")).as_deref() != Some("goon") {
        return Value::Null;
    }
    match utf8(get(player, "team")) {
        Some(team) if team == "good" || team == "evil" => Value::String(Wtf16::from_utf8(&team)),
        _ => Value::Null,
    }
}

/// `projectSeats`: one public seat per order entry.
pub fn project_seats(state: &State) -> Value {
    let seats: Vec<Value> = order(state)
        .iter()
        .enumerate()
        .filter_map(|(index, id)| {
            let id = string_of(Some(id))?;
            let player = player_of(state, &id);
            let name = player
                .and_then(|player| get(player, "name"))
                .cloned()
                .unwrap_or_else(|| Value::String(Wtf16::from_utf8("")));
            let claimed = Value::Bool(truthy(player.and_then(|player| get(player, "claimed"))));
            let shown = player
                .and_then(|player| get(player, "shownRoleId"))
                .cloned()
                .unwrap_or(Value::Null);
            Some(object(vec![
                ("id", Value::String(id)),
                ("seat", Value::Number((index + 1) as f64)),
                ("name", name),
                ("claimed", claimed),
                ("shownRoleId", shown),
                ("shownAlignment", shown_alignment(player)),
            ]))
        })
        .collect();
    Value::Array(seats)
}

/// `handoffSession`: `JSON.stringify([createdAt, lastDealId])`.
pub fn handoff_session(state: &State) -> String {
    let created = state.get("createdAt").cloned().unwrap_or(Value::Null);
    let deal_id = state
        .get("journal")
        .filter(|value| is_object(value))
        .and_then(|journal| get(journal, "entries"))
        .and_then(|entries| match entries {
            Value::Array(items) => items
                .iter()
                .rev()
                .find(|entry| utf8(get(entry, "type")).as_deref() == Some("dealGame")),
            _ => None,
        })
        .and_then(|entry| get(entry, "id"))
        .cloned()
        .unwrap_or(Value::Null);
    Value::Array(vec![created, deal_id]).to_wire()
}

fn same(left: Option<&Value>, right: Option<&Value>) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(left), Some(right)) => left == right,
        _ => false,
    }
}

/// `revealedSeat`: rechecks a pending handoff selection against fresh seats.
///
/// The selection shape is `{ "session": string, "seat": Seat }` or null.
pub fn revealed_seat(seats: &Value, session: &str, selection: Option<&Value>) -> Value {
    let Some(selection) = selection.filter(|value| is_object(value)) else {
        return Value::Null;
    };
    if utf8(get(selection, "session")).as_deref() != Some(session) {
        return Value::Null;
    }
    let Some(original) = get(selection, "seat").filter(|value| is_object(value)) else {
        return Value::Null;
    };
    let Some(original_id) = string_of(get(original, "id")) else {
        return Value::Null;
    };
    let Value::Array(seats) = seats else {
        return Value::Null;
    };
    let Some(current) = seats
        .iter()
        .find(|candidate| string_of(get(candidate, "id")) == Some(original_id.clone()))
    else {
        return Value::Null;
    };
    if truthy(get(current, "claimed")) {
        return Value::Null;
    }
    if !same(get(current, "seat"), get(original, "seat"))
        || !same(get(current, "shownRoleId"), get(original, "shownRoleId"))
        || !same(
            get(current, "shownAlignment"),
            get(original, "shownAlignment"),
        )
    {
        return Value::Null;
    }
    current.clone()
}

/// Runs one projection by its TypeScript name.
///
/// `handoffSession` returns a JSON string, because the TypeScript function
/// returns a string. The other three return their JSON value.
pub fn projection_json(state_json: &str, name: &str, args_json: &str) -> String {
    let state = match State::parse(state_json) {
        Ok(state) => state,
        Err(error) => return error.to_failure_json(),
    };
    let args = match Value::parse(args_json) {
        Ok(args) => args,
        Err(error) => return error.to_failure_json(),
    };
    match name {
        "publicGameView" => public_projection(&state).to_wire(),
        "projectSeats" => project_seats(&state).to_wire(),
        "handoffSession" => Value::String(Wtf16::from_utf8(&handoff_session(&state))).to_wire(),
        "revealedSeat" => {
            let seats = get(&args, "seats").unwrap_or(&Value::Null);
            let session = utf8(get(&args, "session")).unwrap_or_default();
            revealed_seat(seats, &session, get(&args, "selection")).to_wire()
        }
        _ => WireError::ContractViolation {
            message: format!("unknown projection: {name}"),
        }
        .to_failure_json(),
    }
}
