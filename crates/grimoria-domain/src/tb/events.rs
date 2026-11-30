//! Generic domain-event derivation, mirroring the TypeScript engine.

use grimoria_wire::{Value, Wtf16};

use crate::command::PreparedCommand;
use crate::state::{State, entries, field};

use super::model::{self, object, text_value};

fn event(prepared: &PreparedCommand, index: usize, kind: &str, payload: Value) -> Value {
    let mut id = prepared.id.clone();
    id.push_unit(u16::from(b':'));
    for digit in (index + 1).to_string().bytes() {
        id.push_unit(u16::from(digit));
    }
    object(vec![
        ("id", Value::String(id)),
        ("type", text_value(kind)),
        ("commandId", Value::String(prepared.id.clone())),
        ("commandType", text_value(prepared.type_name)),
        ("at", Value::String(prepared.at_iso.clone())),
        ("phase", Value::Null),
        ("payload", payload),
    ])
}

fn present(value: Option<&Value>) -> Value {
    value.cloned().unwrap_or(Value::Null)
}

fn same(left: Option<&Value>, right: Option<&Value>) -> bool {
    left == right
}

fn as_object(value: Option<&Value>) -> Value {
    match value {
        Some(Value::Object(_)) => value.cloned().unwrap(),
        _ => Value::Object(Vec::new()),
    }
}

fn as_array(value: Option<&Value>) -> Value {
    match value {
        Some(Value::Array(_)) => value.cloned().unwrap(),
        _ => Value::Array(Vec::new()),
    }
}

fn players(state: &State) -> Vec<(Wtf16, Value)> {
    entries(model::get(state.value(), "players").unwrap_or(&Value::Null))
        .map(|fields| {
            fields
                .iter()
                .map(|(id, value)| (id.clone(), value.clone()))
                .collect()
        })
        .unwrap_or_default()
}

fn player_field<'a>(player: &'a Value, name: &str) -> Option<&'a Value> {
    model::get(player, name)
}

fn effects(state: &State) -> Vec<(Wtf16, Value)> {
    model::array(state.value(), "effects")
        .iter()
        .filter_map(|effect| model::string(effect, "id").map(|id| (id, effect.clone())))
        .collect()
}

fn by_key(items: &[Value], name: &str) -> Vec<(Wtf16, Value)> {
    items
        .iter()
        .filter_map(|item| model::string(item, name).map(|id| (id, item.clone())))
        .collect()
}

fn find<'a>(items: &'a [(Wtf16, Value)], id: &Wtf16) -> Option<&'a Value> {
    items
        .iter()
        .find(|(candidate, _)| candidate == id)
        .map(|(_, value)| value)
}

fn union_ids(left: &[(Wtf16, Value)], right: &[(Wtf16, Value)]) -> Vec<Wtf16> {
    let mut ids: Vec<Wtf16> = left.iter().map(|(id, _)| id.clone()).collect();
    for (id, _) in right {
        if !ids.contains(id) {
            ids.push(id.clone());
        }
    }
    ids
}

/// Derives the TypeScript `deriveEvents` sequence for one committed command.
pub fn derive(before: &State, after: &State, prepared: &PreparedCommand) -> Vec<Value> {
    let mut events = Vec::new();
    let mut push = |kind: &str, payload: Value| {
        events.push(event(prepared, events.len(), kind, payload));
    };

    let before_players = players(before);
    let after_players = players(after);
    for id in union_ids(&before_players, &after_players) {
        let a = find(&before_players, &id);
        let b = find(&after_players, &id);
        match (a, b) {
            (None, Some(_)) | (Some(_), None) => {
                push(
                    if a.is_none() {
                        "player.added"
                    } else {
                        "player.removed"
                    },
                    object(vec![("playerId", Value::String(id.clone()))]),
                );
            }
            (None, None) => {}
            (Some(a), Some(b)) => {
                let alive_a = model::boolean(a, "alive").unwrap_or(true);
                let alive_b = model::boolean(b, "alive").unwrap_or(true);
                if alive_a != alive_b {
                    push(
                        "player.alive_changed",
                        object(vec![
                            ("playerId", Value::String(id.clone())),
                            ("alive", Value::Bool(alive_b)),
                            (
                                "cause",
                                player_field(b, "deadAt")
                                    .and_then(|dead_at| model::get(dead_at, "cause"))
                                    .cloned()
                                    .unwrap_or(Value::Null),
                            ),
                        ]),
                    );
                }
                if !same(player_field(a, "roleId"), player_field(b, "roleId")) {
                    push(
                        "player.role_changed",
                        object(vec![
                            ("playerId", Value::String(id.clone())),
                            ("from", present(player_field(a, "roleId"))),
                            ("to", present(player_field(b, "roleId"))),
                        ]),
                    );
                }
                if !same(
                    player_field(a, "shownRoleId"),
                    player_field(b, "shownRoleId"),
                ) {
                    push(
                        "player.shown_role_changed",
                        object(vec![
                            ("playerId", Value::String(id.clone())),
                            ("from", present(player_field(a, "shownRoleId"))),
                            ("to", present(player_field(b, "shownRoleId"))),
                        ]),
                    );
                }
                if !same(player_field(a, "team"), player_field(b, "team")) {
                    push(
                        "player.team_changed",
                        object(vec![
                            ("playerId", Value::String(id.clone())),
                            ("from", present(player_field(a, "team"))),
                            ("to", present(player_field(b, "team"))),
                        ]),
                    );
                }
                if !same(
                    player_field(a, "registeredDead"),
                    player_field(b, "registeredDead"),
                ) {
                    push(
                        "player.registered_dead_changed",
                        object(vec![
                            ("playerId", Value::String(id.clone())),
                            (
                                "registeredDead",
                                Value::Bool(model::boolean(b, "registeredDead").unwrap_or(false)),
                            ),
                        ]),
                    );
                }
                if !same(player_field(a, "voteToken"), player_field(b, "voteToken")) {
                    push(
                        "player.vote_token_changed",
                        object(vec![
                            ("playerId", Value::String(id.clone())),
                            (
                                "voteToken",
                                Value::Bool(model::boolean(b, "voteToken").unwrap_or(true)),
                            ),
                        ]),
                    );
                }
                if !same(
                    player_field(a, "butlerMasterId"),
                    player_field(b, "butlerMasterId"),
                ) {
                    push(
                        "player.butler_master_changed",
                        object(vec![
                            ("playerId", Value::String(id.clone())),
                            ("masterId", present(player_field(b, "butlerMasterId"))),
                        ]),
                    );
                }
                if !same(
                    Some(&as_object(player_field(a, "used"))),
                    Some(&as_object(player_field(b, "used"))),
                ) {
                    push(
                        "player.used_changed",
                        object(vec![
                            ("playerId", Value::String(id.clone())),
                            ("used", as_object(player_field(b, "used"))),
                        ]),
                    );
                }
                if !same(
                    Some(&as_array(player_field(a, "reminders"))),
                    Some(&as_array(player_field(b, "reminders"))),
                ) {
                    push(
                        "player.reminders_changed",
                        object(vec![
                            ("playerId", Value::String(id.clone())),
                            ("reminders", as_array(player_field(b, "reminders"))),
                        ]),
                    );
                }
                if !same(
                    Some(&present(player_field(a, "deadAt"))),
                    Some(&present(player_field(b, "deadAt"))),
                ) {
                    push(
                        "player.dead_at_changed",
                        object(vec![
                            ("playerId", Value::String(id.clone())),
                            ("deadAt", present(player_field(b, "deadAt"))),
                        ]),
                    );
                }
            }
        }
    }

    let before_effects = effects(before);
    let after_effects = effects(after);
    for id in union_ids(&before_effects, &after_effects) {
        match (find(&before_effects, &id), find(&after_effects, &id)) {
            (None, Some(b)) => push("effect.added", object(vec![("effect", b.clone())])),
            (Some(a), None) => push("effect.removed", object(vec![("effect", a.clone())])),
            (Some(a), Some(b)) => {
                if model::boolean(a, "active").unwrap_or(true)
                    != model::boolean(b, "active").unwrap_or(true)
                {
                    push(
                        "effect.active_changed",
                        object(vec![
                            ("effectId", Value::String(id.clone())),
                            (
                                "active",
                                Value::Bool(model::boolean(b, "active").unwrap_or(true)),
                            ),
                        ]),
                    );
                }
                if !same(model::get(a, "expires"), model::get(b, "expires"))
                    || !same(model::get(a, "kind"), model::get(b, "kind"))
                {
                    push(
                        "effect.updated",
                        object(vec![
                            ("effectId", Value::String(id.clone())),
                            ("effect", b.clone()),
                        ]),
                    );
                }
            }
            (None, None) => {}
        }
    }

    let before_deaths = by_key(model::array(before.value(), "deaths"), "id");
    for death in model::array(after.value(), "deaths") {
        if let Some(id) = model::string(death, "id")
            && find(&before_deaths, &id).is_none()
        {
            push("death.recorded", object(vec![("death", death.clone())]));
        }
    }
    let before_executions: Vec<(Wtf16, Value)> = model::array(before.value(), "executions")
        .iter()
        .filter_map(|execution| {
            let at = model::string(execution, "at")?;
            let player = model::string(execution, "playerId")?;
            let mut key = at;
            key.push_unit(u16::from(b':'));
            for unit in player.as_code_units() {
                key.push_unit(*unit);
            }
            Some((key, execution.clone()))
        })
        .collect();
    for execution in model::array(after.value(), "executions") {
        let at = model::string(execution, "at");
        let player = model::string(execution, "playerId");
        if let (Some(at), Some(player)) = (at, player) {
            let mut key = at.clone();
            key.push_unit(u16::from(b':'));
            for unit in player.as_code_units() {
                key.push_unit(*unit);
            }
            if find(&before_executions, &key).is_none() {
                push(
                    "execution.recorded",
                    object(vec![("execution", execution.clone())]),
                );
            }
        }
    }

    let before_vote_counts =
        model::get(before.value(), "day").and_then(|day| model::get(day, "voteCounts"));
    let after_vote_counts =
        model::get(after.value(), "day").and_then(|day| model::get(day, "voteCounts"));
    if let Some(Value::Object(counts)) = after_vote_counts {
        for (player, count) in counts {
            let before_count = before_vote_counts.and_then(|value| {
                field(
                    entries(value).unwrap_or(&[]),
                    &player.to_utf8().unwrap_or_default(),
                )
            });
            if before_count != Some(count) {
                push(
                    "votes.count_changed",
                    object(vec![
                        ("playerId", Value::String(player.clone())),
                        ("count", count.clone()),
                    ]),
                );
            }
        }
    }

    let before_nominations = model::get(before.value(), "day")
        .map(|day| by_key(model::array(day, "nominations"), "id"))
        .unwrap_or_default();
    let after_nominations = model::get(after.value(), "day")
        .map(|day| by_key(model::array(day, "nominations"), "id"))
        .unwrap_or_default();
    for id in union_ids(&before_nominations, &after_nominations) {
        match (
            find(&before_nominations, &id),
            find(&after_nominations, &id),
        ) {
            (None, Some(b)) => push("nomination.added", object(vec![("nomination", b.clone())])),
            (Some(_), None) => push(
                "nomination.cancelled",
                object(vec![("nominationId", Value::String(id.clone()))]),
            ),
            (Some(a), Some(b)) => {
                if !same(
                    model::get(a, "votes").filter(|value| matches!(value, Value::Array(_))),
                    model::get(b, "votes").filter(|value| matches!(value, Value::Array(_))),
                ) || model::integer(a, "count") != model::integer(b, "count")
                {
                    push(
                        "votes.recorded",
                        object(vec![
                            ("nominationId", Value::String(id.clone())),
                            (
                                "count",
                                Value::Number(f64::from(model::integer(b, "count").unwrap_or(0))),
                            ),
                            (
                                "threshold",
                                Value::Number(f64::from(
                                    model::integer(b, "threshold").unwrap_or(0),
                                )),
                            ),
                            ("votes", as_array(model::get(b, "votes"))),
                        ]),
                    );
                }
            }
            (None, None) => {}
        }
    }

    let before_steps = model::get(before.value(), "night")
        .map(|night| by_key(model::array(night, "queue"), "key"))
        .unwrap_or_default();
    let after_steps = model::get(after.value(), "night")
        .map(|night| by_key(model::array(night, "queue"), "key"))
        .unwrap_or_default();
    for id in union_ids(&before_steps, &after_steps) {
        match (find(&before_steps, &id), find(&after_steps, &id)) {
            (None, Some(b)) => push("step.added", object(vec![("step", b.clone())])),
            (Some(_), None) => push(
                "step.removed",
                object(vec![("stepKey", Value::String(id.clone()))]),
            ),
            (Some(a), Some(b)) => {
                if !model::boolean(a, "done").unwrap_or(false)
                    && model::boolean(b, "done").unwrap_or(false)
                    && !model::boolean(a, "skipped").unwrap_or(false)
                    && model::boolean(b, "skipped").unwrap_or(false)
                {
                    push(
                        "step.skipped",
                        object(vec![
                            ("stepKey", Value::String(id.clone())),
                            (
                                "roleId",
                                model::get(b, "roleId").cloned().unwrap_or(Value::Null),
                            ),
                        ]),
                    );
                }
                if !model::boolean(a, "done").unwrap_or(false)
                    && model::boolean(b, "done").unwrap_or(false)
                    && !model::boolean(b, "skipped").unwrap_or(false)
                {
                    push(
                        "step.completed",
                        object(vec![
                            ("stepKey", Value::String(id.clone())),
                            (
                                "roleId",
                                model::get(b, "roleId").cloned().unwrap_or(Value::Null),
                            ),
                        ]),
                    );
                }
                if !same(model::get(a, "targetIds"), model::get(b, "targetIds"))
                    || !same(model::get(a, "given"), model::get(b, "given"))
                    || !same(model::get(a, "pending"), model::get(b, "pending"))
                    || !same(model::get(a, "note"), model::get(b, "note"))
                {
                    push(
                        "step.updated",
                        object(vec![
                            ("stepKey", Value::String(id.clone())),
                            (
                                "roleId",
                                model::get(b, "roleId").cloned().unwrap_or(Value::Null),
                            ),
                        ]),
                    );
                }
            }
            (None, None) => {}
        }
    }

    let before_phase = model::phase(before);
    let after_phase = model::phase(after);
    if before_phase != after_phase {
        push(
            "phase.changed",
            object(vec![
                ("from", text_value(&before_phase)),
                ("to", text_value(&after_phase)),
            ]),
        );
    }
    let before_winner =
        model::get(before.value(), "winner").filter(|value| !matches!(value, Value::Null));
    let after_winner =
        model::get(after.value(), "winner").filter(|value| !matches!(value, Value::Null));
    if before_winner.is_none()
        && let Some(winner) = after_winner
    {
        push("winner.declared", object(vec![("winner", winner.clone())]));
    }
    if before_winner.is_some() && after_winner.is_none() {
        push("winner.cleared", Value::Object(Vec::new()));
    }
    if !same(
        model::get(before.value(), "script"),
        model::get(after.value(), "script"),
    ) || !same(
        model::get(before.value(), "scriptId"),
        model::get(after.value(), "scriptId"),
    ) {
        push(
            "script.changed",
            object(vec![(
                "scriptId",
                model::get(after.value(), "scriptId")
                    .cloned()
                    .unwrap_or(Value::Null),
            )]),
        );
    }
    if !same(
        model::get(before.value(), "order"),
        model::get(after.value(), "order"),
    ) {
        push(
            "order.changed",
            object(vec![(
                "order",
                as_array(model::get(after.value(), "order")),
            )]),
        );
    }
    if !same(
        model::get(before.value(), "setup"),
        model::get(after.value(), "setup"),
    ) {
        push(
            "setup.changed",
            object(vec![(
                "setup",
                model::get(after.value(), "setup")
                    .cloned()
                    .unwrap_or(Value::Null),
            )]),
        );
    }
    if before.notes() != after.notes() {
        push(
            "notes.changed",
            object(vec![("notes", Value::String(after.notes()))]),
        );
    }
    if model::boolean(before.value(), "reviewOpen") != model::boolean(after.value(), "reviewOpen") {
        push(
            "review.changed",
            object(vec![(
                "open",
                Value::Bool(model::boolean(after.value(), "reviewOpen").unwrap_or(false)),
            )]),
        );
    }

    let phase = model::phase(before);
    for event in events.iter_mut() {
        model::set(event, "phase", text_value(&phase));
    }
    events
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::{Inputs, apply};
    use crate::tb::setup::tests_support::{game, with_bluffs};

    fn inputs() -> Inputs {
        Inputs::parse(r#"{"timestamp":"2026-11-30T00:00:00.000Z","seed":"s","id":"e1"}"#).unwrap()
    }

    #[test]
    fn a_start_game_derives_phase_role_and_step_events() {
        let mut state = game(
            7,
            &[
                "washerwoman",
                "soldier",
                "virgin",
                "slayer",
                "mayor",
                "poisoner",
                "imp",
            ],
        );
        with_bluffs(&mut state);
        let command =
            Value::parse(r#"{"id":"e1","type":"startGame","payload":{"options":{}}}"#).unwrap();
        let result = apply(&mut state, &command, &inputs());
        let events = model::array(&result, "events");
        let kinds: Vec<String> = events
            .iter()
            .filter_map(|event| model::string(event, "type"))
            .filter_map(|value| value.to_utf8().ok())
            .collect();
        assert!(kinds.contains(&"phase.changed".to_string()));
        assert!(kinds.iter().any(|kind| kind == "player.role_changed"));
        assert!(kinds.iter().any(|kind| kind == "step.added"));
    }
}
