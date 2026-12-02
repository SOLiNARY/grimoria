//! `pg.game.v4` save envelope, import validation and journal integrity.
//!
//! Mirrors `exportGame`, `importGame`, `validateState` and
//! `journalIntegrity` from the TypeScript engine. A save is an untyped
//! external boundary: every field is validated here before it reaches the
//! engine, unknown fields are preserved, and import never throws.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{CYCLIC_EFFECT_DEPENDENCY, GraphResult, effect_graph, state_at};
use crate::registry;
use crate::state::{State, entries, field, text};

pub const SCHEMA_VERSION: f64 = 4.0;
pub const STORAGE_KEY: &str = "pg.game.v4";
pub const LEGACY_KEY: &str = "pg.game.v3";
pub const LEGACY_V2_KEY: &str = "pg.game.v2";
pub const FORMAT: &str = "pocket-grimoire";
pub const WARNING: &str = "Файл содержит секретные роли, эффекты и заметки Рассказчика.";
pub const NON_REPRODUCING: &str = "The journal does not reproduce the saved state.";

const PHASES: [&str; 6] = ["setup", "deal", "seat", "night", "day", "over"];

fn key(name: &str) -> Wtf16 {
    Wtf16::from_utf8(name)
}

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Object(
        fields
            .into_iter()
            .map(|(name, value)| (key(name), value))
            .collect(),
    )
}

fn get<'a>(value: &'a Value, name: &str) -> Option<&'a Value> {
    entries(value).and_then(|fields| field(fields, name))
}

fn get_mut<'a>(value: &'a mut Value, name: &str) -> Option<&'a mut Value> {
    let Value::Object(fields) = value else {
        return None;
    };
    fields
        .iter_mut()
        .find(|(field_name, _)| field_name.to_utf8().as_deref() == Ok(name))
        .map(|(_, value)| value)
}

fn set(value: &mut Value, name: &str, replacement: Value) {
    let Value::Object(fields) = value else {
        return;
    };
    if let Some((_, existing)) = fields
        .iter_mut()
        .find(|(field_name, _)| field_name.to_utf8().as_deref() == Ok(name))
    {
        *existing = replacement;
    } else {
        fields.push((key(name), replacement));
    }
}

fn remove(value: &mut Value, name: &str) {
    if let Value::Object(fields) = value {
        fields.retain(|(field_name, _)| field_name.to_utf8().as_deref() != Ok(name));
    }
}

fn array(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Array(items)) => items,
        _ => &[],
    }
}

fn is_object(value: &Value) -> bool {
    matches!(value, Value::Object(_))
}

fn is_string(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::String(_)))
}

fn as_string(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(text)) => text.to_utf8().ok(),
        _ => None,
    }
}

fn as_number(value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Number(number)) => Some(*number),
        _ => None,
    }
}

fn is_int(value: f64) -> bool {
    value.is_finite() && value.fract() == 0.0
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

/// ECMAScript `String(value)` for the validation message suffix.
fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(value)) => value.to_string(),
        Some(Value::Number(value)) => Value::Number(*value).to_wire(),
        Some(Value::String(value)) => value.to_utf8().unwrap_or_default(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| match item {
                Value::Null => String::new(),
                _ => js_string(Some(item)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

fn role_edition(id: &str) -> Option<&'static str> {
    registry::character(id).and_then(|character| match character.edition {
        registry::Edition::Tb => Some("tb"),
        registry::Edition::Bmr => Some("bmr"),
        registry::Edition::Snv => Some("snv"),
        registry::Edition::Carousel => None,
    })
}

fn is_supported_role(id: &str) -> bool {
    role_edition(id).is_some()
}

fn is_tb_role(id: &str) -> bool {
    role_edition(id) == Some("tb")
}

fn role_team(id: &str) -> Option<&'static str> {
    registry::team_of(id).map(registry::Team::as_str)
}

fn editions_in(roles: &[String]) -> Vec<&'static str> {
    let mut editions: Vec<&'static str> = Vec::new();
    for id in roles {
        if let Some(edition) = role_edition(id)
            && !editions.contains(&edition)
        {
            editions.push(edition);
        }
    }
    editions
}

fn is_mixed_edition(roles: &[String]) -> bool {
    editions_in(roles).len() > 1
}

fn is_cycle(value: Option<&Value>) -> bool {
    let Some(value) = value.filter(|value| is_object(value)) else {
        return false;
    };
    as_string(get(value, "phase")).is_some_and(|phase| PHASES.contains(&phase.as_str()))
        && as_number(get(value, "number")).is_some_and(is_int)
}

/// `ValidationProblem`-free import failure, matching the TS result shape.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SaveError {
    pub error: String,
    pub error_code: Option<&'static str>,
    pub errors: Option<Vec<Wtf16>>,
}

impl SaveError {
    fn message(error: impl Into<String>) -> Self {
        Self {
            error: error.into(),
            error_code: None,
            errors: None,
        }
    }

    fn cycle(effect_ids: Vec<Wtf16>) -> Self {
        Self {
            error: "Циклическая зависимость эффектов.".to_string(),
            error_code: Some(CYCLIC_EFFECT_DEPENDENCY),
            errors: Some(effect_ids),
        }
    }

    /// The exact `importGame` failure object.
    pub fn to_value(&self) -> Value {
        let mut fields = vec![
            ("ok", Value::Bool(false)),
            ("error", Value::String(Wtf16::from_utf8(&self.error))),
        ];
        if let Some(code) = self.error_code {
            fields.push(("errorCode", Value::String(Wtf16::from_utf8(code))));
        }
        if let Some(errors) = &self.errors {
            fields.push((
                "errors",
                Value::Array(errors.iter().cloned().map(Value::String).collect()),
            ));
        }
        object(fields)
    }
}

impl Default for SaveError {
    fn default() -> Self {
        Self::message("Файл не содержит состояния игры.")
    }
}

// ---------------------------------------------------------------------------
// Export

/// Builds the `pg.game.v4` envelope. `exported_at` replaces the ambient clock.
pub fn export_save(state: &State, exported_at: &Wtf16) -> Value {
    object(vec![
        ("format", Value::String(Wtf16::from_utf8(FORMAT))),
        ("version", Value::Number(SCHEMA_VERSION)),
        ("exportedAt", Value::String(exported_at.clone())),
        ("warning", Value::String(Wtf16::from_utf8(WARNING))),
        ("game", state.to_value()),
    ])
}

/// The pretty two-space export bytes `JSON.stringify(value, null, 2)` emits.
pub fn export_save_text(state: &State, exported_at: &Wtf16) -> String {
    pretty(&export_save(state, exported_at), 0)
}

fn pretty(value: &Value, depth: usize) -> String {
    let pad = "  ".repeat(depth + 1);
    let close = "  ".repeat(depth);
    match value {
        Value::Array(items) if !items.is_empty() => format!(
            "[\n{pad}{}\n{close}]",
            items
                .iter()
                .map(|item| pretty(item, depth + 1))
                .collect::<Vec<_>>()
                .join(&format!(",\n{pad}"))
        ),
        Value::Object(fields) if !fields.is_empty() => format!(
            "{{\n{pad}{}\n{close}}}",
            fields
                .iter()
                .map(|(name, item)| format!(
                    "{}: {}",
                    Value::String(name.clone()).to_wire(),
                    pretty(item, depth + 1)
                ))
                .collect::<Vec<_>>()
                .join(&format!(",\n{pad}"))
        ),
        _ => value.to_wire(),
    }
}

// ---------------------------------------------------------------------------
// Journal integrity

fn canonical_state(state: &State) -> String {
    let mut value = state.to_value();
    for name in [
        "storageError",
        "revision",
        "updatedAt",
        "createdAt",
        "applied",
        "journal",
        "migratedFrom",
        "log",
        "corrections",
    ] {
        remove(&mut value, name);
    }
    value.to_legacy_canonical()
}

/// Proves that a journal rebuilds the saved state.
pub fn journal_integrity(state: &State) -> Option<String> {
    let journal = state.get("journal")?;
    let entries = array(get(journal, "entries"));
    let base = get(journal, "base");
    if base.is_none_or(|base| matches!(base, Value::Null)) {
        return (!entries.is_empty()).then(|| NON_REPRODUCING.to_string());
    }
    let mut replayed = state.clone();
    let result = crate::command::replay(&mut replayed);
    if !matches!(get(&result, "ok"), Some(Value::Bool(true))) {
        return Some(
            get(&result, "error")
                .and_then(|error| as_string(Some(error)))
                .unwrap_or_else(|| NON_REPRODUCING.to_string()),
        );
    }
    if canonical_state(&replayed) != canonical_state(state) {
        return Some(NON_REPRODUCING.to_string());
    }
    None
}

// ---------------------------------------------------------------------------
// Migration

fn empty_player(id: &str, index: usize) -> Value {
    object(vec![
        ("id", Value::String(Wtf16::from_utf8(id))),
        ("seat", Value::Number((index + 1) as f64)),
        ("name", Value::String(Wtf16::from_utf8(""))),
        ("roleId", Value::Null),
        ("shownRoleId", Value::Null),
        ("team", Value::Null),
        ("alive", Value::Bool(true)),
        ("claimed", Value::Bool(false)),
        ("reminders", Value::Array(Vec::new())),
        ("used", Value::Object(Vec::new())),
        ("voteToken", Value::Bool(true)),
        ("butlerMasterId", Value::Null),
        ("changedFrom", Value::Null),
        ("deadAt", Value::Null),
        ("notes", Value::String(Wtf16::from_utf8(""))),
    ])
}

fn plain_value(value: &Value) -> Wtf16 {
    match value {
        Value::Number(number) => Value::Number(*number).to_wire().into(),
        Value::Bool(value) => Wtf16::from_utf8(if *value { "true" } else { "false" }),
        Value::String(value) => value.clone(),
        Value::Null => Wtf16::from_utf8("null"),
        Value::Array(items) => Wtf16::from_utf8(
            &items
                .iter()
                .map(|item| match item {
                    Value::Null => String::new(),
                    _ => js_string(Some(item)),
                })
                .collect::<Vec<_>>()
                .join(","),
        ),
        Value::Object(_) => Wtf16::from_utf8("[object Object]"),
    }
}

fn trouble_brewing_script() -> Value {
    object(vec![
        ("id", Value::String(Wtf16::from_utf8("tb"))),
        ("name", Value::String(Wtf16::from_utf8("Trouble Brewing"))),
        ("edition", Value::String(Wtf16::from_utf8("tb"))),
        ("source", Value::String(Wtf16::from_utf8("official"))),
        (
            "roles",
            Value::Array(
                crate::tb::roles::ALL
                    .iter()
                    .map(|role| Value::String(Wtf16::from_utf8(role)))
                    .collect(),
            ),
        ),
    ])
}

/// Puts `journal` right after `applied`, matching `placeJournal`.
pub fn place_journal(state: &mut State, journal: Value) {
    let mut root = state.to_value();
    remove(&mut root, "journal");
    if let Value::Object(fields) = &mut root {
        let at = fields
            .iter()
            .position(|(name, _)| name.to_utf8().as_deref() == Ok("applied"));
        match at {
            Some(index) => fields.insert(index + 1, (key("journal"), journal)),
            None => fields.push((key("journal"), journal)),
        }
    }
    *state = State::from_value(root).expect("the state remains an object");
}

fn legacy_count(old_players: Option<&Value>, old_order: Option<&Value>) -> u32 {
    if let Some(Value::Array(order)) = old_order
        && !order.is_empty()
    {
        return order.len() as u32;
    }
    let players = entries(
        old_players
            .filter(|value| is_object(value))
            .unwrap_or(&Value::Null),
    )
    .map_or(0, |entries| entries.len() as u32);
    if players == 0 { 8 } else { players }
}

fn legacy_number(old: &Value, name: &str) -> f64 {
    match as_number(get(old, name)) {
        Some(number) if number != 0.0 => number,
        _ => 1.0,
    }
}

/// `migrateV2`. `at` replaces the ambient clock used by `createGame`.
pub fn migrate_v2(old: &Value, at: &Wtf16) -> Result<State, SaveError> {
    let old_players = get(old, "players").filter(|value| is_object(value));
    let count = legacy_count(old_players, get(old, "order"));
    let mut state = crate::tb::setup::create_game(count, at);
    let mut root = state.to_value();
    set(
        &mut root,
        "migratedFrom",
        Value::String(Wtf16::from_utf8("v2")),
    );
    if let Some(created) = as_string(get(old, "updatedAt")) {
        set(
            &mut root,
            "createdAt",
            Value::String(Wtf16::from_utf8(&created)),
        );
    }
    if let Some(notes) = as_string(get(old, "notes")) {
        set(&mut root, "notes", Value::String(Wtf16::from_utf8(&notes)));
    }
    let mut order: Vec<Wtf16> = match get(old, "order") {
        Some(Value::Array(items)) if !items.is_empty() => items.iter().map(plain_value).collect(),
        _ => array(get(&root, "order")).iter().map(plain_value).collect(),
    };
    if order.len() != count as usize {
        order.truncate(count as usize);
        while order.len() < count as usize {
            order.push(Wtf16::from_utf8(&(order.len() + 1).to_string()));
        }
    }
    set(
        &mut root,
        "order",
        Value::Array(order.iter().cloned().map(Value::String).collect()),
    );

    let night_number = legacy_number(old, "night");
    let created_at = get(&root, "createdAt").cloned().unwrap_or(Value::Null);
    let mut deaths: Vec<Value> = Vec::new();
    for (index, id) in order.iter().enumerate() {
        let raw = old_players
            .and_then(|players| get(players, &id.to_utf8().unwrap_or_default()))
            .filter(|value| is_object(value));
        let id_text = id.to_utf8().unwrap_or_default();
        let base = get(&root, "players")
            .and_then(|players| get(players, &id_text))
            .cloned()
            .unwrap_or_else(|| empty_player(&id_text, index));
        let role =
            as_string(raw.and_then(|raw| get(raw, "roleId"))).filter(|role| is_tb_role(role));
        let shown = match as_string(raw.and_then(|raw| get(raw, "shownRoleId"))) {
            Some(shown) if is_tb_role(&shown) => Some(shown),
            _ => role.clone(),
        };
        let alive = !matches!(
            raw.and_then(|raw| get(raw, "alive")),
            Some(Value::Bool(false))
        );
        let mut player = base;
        for (name, value) in [
            ("id", Value::String(Wtf16::from_utf8(&id_text))),
            ("seat", Value::Number(id_text.parse::<f64>().unwrap_or(0.0))),
        ] {
            set(&mut player, name, value);
        }
        let name = raw
            .and_then(|raw| get(raw, "name"))
            .filter(|value| truthy(Some(value)))
            .map(|value| js_string(Some(value)))
            .unwrap_or_default()
            .trim()
            .to_string();
        set(&mut player, "name", Value::String(Wtf16::from_utf8(&name)));
        set(
            &mut player,
            "roleId",
            role.clone()
                .map_or(Value::Null, |role| Value::String(Wtf16::from_utf8(&role))),
        );
        set(
            &mut player,
            "shownRoleId",
            shown
                .clone()
                .map_or(Value::Null, |role| Value::String(Wtf16::from_utf8(&role))),
        );
        let team = role.as_ref().map(|role| {
            let team = role_team(role);
            if matches!(team, Some("minion" | "demon")) {
                "evil"
            } else {
                "good"
            }
        });
        set(
            &mut player,
            "team",
            team.map_or(Value::Null, |team| Value::String(Wtf16::from_utf8(team))),
        );
        set(&mut player, "alive", Value::Bool(alive));
        set(
            &mut player,
            "claimed",
            Value::Bool(truthy(raw.and_then(|raw| get(raw, "claimed")))),
        );
        let reminders: Vec<Value> = array(raw.and_then(|raw| get(raw, "reminders")))
            .iter()
            .filter(|value| is_string(Some(value)))
            .cloned()
            .collect();
        set(&mut player, "reminders", Value::Array(reminders));
        set(&mut player, "used", Value::Object(Vec::new()));
        set(&mut player, "voteToken", Value::Bool(true));
        set(
            &mut player,
            "deadAt",
            if alive {
                Value::Null
            } else {
                object(vec![
                    ("phase", Value::String(Wtf16::from_utf8("night"))),
                    ("number", Value::Number(night_number)),
                    ("cause", Value::String(Wtf16::from_utf8("legacy"))),
                ])
            },
        );
        if let Some(players) = get_mut(&mut root, "players") {
            set(players, &id_text, player);
        }
        if !alive {
            deaths.push(object(vec![
                (
                    "id",
                    Value::String(Wtf16::from_utf8(&format!("legacy-{id_text}"))),
                ),
                ("playerId", Value::String(id.clone())),
                (
                    "roleId",
                    role.map_or(Value::Null, |role| Value::String(Wtf16::from_utf8(&role))),
                ),
                ("cause", Value::String(Wtf16::from_utf8("legacy"))),
                ("phase", Value::String(Wtf16::from_utf8("night"))),
                ("number", Value::Number(night_number)),
                ("at", created_at.clone()),
                ("impaired", Value::Bool(false)),
                ("livingBefore", Value::Number(f64::from(count))),
            ]));
        }
    }
    set(&mut root, "deaths", Value::Array(deaths));

    let mut roles: Vec<String> = Vec::new();
    for id in &order {
        let player = get(&root, "players")
            .and_then(|players| get(players, &id.to_utf8().unwrap_or_default()));
        if let Some(role) = player
            .and_then(|player| get(player, "roleId"))
            .and_then(|role| as_string(Some(role)))
            && !roles.contains(&role)
        {
            roles.push(role);
        }
    }
    let setup_bluffs: Vec<Value> = array(get(old, "bluffs"))
        .iter()
        .filter(|value| truthy(Some(value)))
        .cloned()
        .collect();
    let drunk_shown = order.iter().find_map(|id| {
        let player = get(&root, "players")
            .and_then(|players| get(players, &id.to_utf8().unwrap_or_default()))?;
        (as_string(get(player, "roleId")).as_deref() == Some("drunk"))
            .then(|| as_string(get(player, "shownRoleId")))
            .flatten()
    });
    let setup = get_mut(&mut root, "setup").expect("createGame writes setup");
    set(setup, "count", Value::Number(f64::from(count)));
    set(
        setup,
        "roles",
        Value::Array(
            roles
                .iter()
                .map(|role| Value::String(Wtf16::from_utf8(role)))
                .collect(),
        ),
    );
    set(setup, "bluffs", Value::Array(setup_bluffs.clone()));
    set(
        setup,
        "drunkShownId",
        drunk_shown.map_or(Value::Null, |shown| Value::String(Wtf16::from_utf8(&shown))),
    );
    set(&mut root, "bluffs", Value::Array(setup_bluffs));
    if let Some(night) = get_mut(&mut root, "night") {
        set(night, "number", Value::Number(night_number));
    }
    if let Some(day) = get_mut(&mut root, "day") {
        set(day, "number", Value::Number(night_number.max(1.0)));
    }
    set(
        &mut root,
        "phase",
        Value::String(Wtf16::from_utf8(if roles.is_empty() {
            "setup"
        } else {
            "night"
        })),
    );
    let log: Vec<Value> = array(get(old, "log"))
        .iter()
        .filter(|value| is_object(value))
        .cloned()
        .collect();
    set(&mut root, "log", Value::Array(log));
    let mut queue: Vec<Value> = Vec::new();
    for (index, step) in array(get(old, "nightOrder")).iter().enumerate() {
        if !is_object(step) {
            return Err(SaveError::message(
                "Invalid legacy save: Invalid legacy night step.",
            ));
        }
        let title = match get(step, "role") {
            Some(value) if truthy(Some(value)) => js_string(Some(value)),
            _ => match get(step, "roleId") {
                Some(value) if truthy(Some(value)) => js_string(Some(value)),
                _ => "Шаг".to_string(),
            },
        };
        queue.push(object(vec![
            (
                "key",
                Value::String(Wtf16::from_utf8(&format!("legacy-{index}"))),
            ),
            ("kind", Value::String(Wtf16::from_utf8("legacy"))),
            (
                "roleId",
                as_string(get(step, "roleId"))
                    .map_or(Value::Null, |role| Value::String(Wtf16::from_utf8(&role))),
            ),
            ("actorId", Value::Null),
            ("title", Value::String(Wtf16::from_utf8(&title))),
            (
                "instruction",
                match as_string(get(step, "step")) {
                    Some(instruction) => Value::String(Wtf16::from_utf8(&instruction)),
                    None => Value::String(Wtf16::from_utf8("")),
                },
            ),
            ("done", Value::Bool(truthy(get(step, "done")))),
            ("legacy", Value::Bool(true)),
        ]));
    }
    if let Some(night) = get_mut(&mut root, "night") {
        set(night, "queue", Value::Array(queue));
    }
    if let Some(setup) = get_mut(&mut root, "setup") {
        set(setup, "ready", Value::Bool(roles.len() == count as usize));
    }
    for (index, id) in order.iter().enumerate() {
        if let Some(player) = get_mut(&mut root, "players")
            .and_then(|players| get_mut(players, &id.to_utf8().unwrap_or_default()))
        {
            set(player, "seat", Value::Number((index + 1) as f64));
        }
    }
    state = State::from_value(root).expect("the migrated state is an object");
    Ok(state)
}

/// `migrateV3`: fills the current schema over a lossless clone.
pub fn migrate_v3(old: &Value) -> State {
    let mut root = old.clone();
    set(&mut root, "v", Value::Number(SCHEMA_VERSION));
    set(&mut root, "scriptId", Value::String(Wtf16::from_utf8("tb")));
    set(&mut root, "script", trouble_brewing_script());
    set(
        &mut root,
        "migratedFrom",
        Value::String(Wtf16::from_utf8("v3")),
    );
    if get(&root, "journal").is_none() {
        let journal = object(vec![
            ("base", Value::Null),
            ("entries", Value::Array(Vec::new())),
        ]);
        set(&mut root, "journal", journal);
    }
    let journal = get(&root, "journal").cloned().unwrap_or(Value::Null);
    let mut state = State::from_value(root).expect("the legacy save is an object");
    place_journal(&mut state, journal);
    let mut root = state.to_value();
    let order: Vec<Value> = array(get(&root, "order")).to_vec();
    if let Some(players) = get_mut(&mut root, "players")
        && is_object(players)
    {
        for (index, id) in order.iter().enumerate() {
            let Some(id) = as_string(Some(id)) else {
                continue;
            };
            let Some(player) = get_mut(players, &id) else {
                continue;
            };
            if is_object(player) {
                set(player, "seat", Value::Number((index + 1) as f64));
            }
        }
    }
    State::from_value(root).expect("the migrated state is an object")
}

fn script_of(script: &Value, roles: &[String]) -> Option<Value> {
    let id = as_string(get(script, "id"))?;
    let name = as_string(get(script, "name"))?;
    let edition = as_string(get(script, "edition"))?;
    if !matches!(edition.as_str(), "tb" | "bmr" | "snv" | "custom") {
        return None;
    }
    let mut fields = vec![
        ("id", Value::String(Wtf16::from_utf8(&id))),
        ("name", Value::String(Wtf16::from_utf8(&name))),
        ("edition", Value::String(Wtf16::from_utf8(&edition))),
        (
            "roles",
            Value::Array(
                roles
                    .iter()
                    .map(|role| Value::String(Wtf16::from_utf8(role)))
                    .collect(),
            ),
        ),
    ];
    if let Some(source) = as_string(get(script, "source")) {
        fields.push(("source", Value::String(Wtf16::from_utf8(&source))));
    }
    if let Some(author) = as_string(get(script, "author")) {
        fields.push(("author", Value::String(Wtf16::from_utf8(&author))));
    }
    Some(object(fields))
}

fn script_runs_automatically(script: &Value, roles: &[String]) -> bool {
    let Some(candidate) = script_of(script, roles) else {
        return false;
    };
    let definition = crate::script::ScriptDefinition {
        id: as_string(get(&candidate, "id")).unwrap_or_default(),
        name: as_string(get(&candidate, "name")).unwrap_or_default(),
        edition: as_string(get(&candidate, "edition")).unwrap_or_default(),
        source: as_string(get(&candidate, "source")).unwrap_or_default(),
        author: as_string(get(&candidate, "author")).unwrap_or_default(),
        manual_only: false,
        ruleset_revision: None,
        roles: roles.to_vec(),
    };
    crate::script::compatibility(&definition).automatic
}

/// `normalizeScriptState`, mutating the candidate like the TypeScript helper.
pub fn normalize_script_state(value: &mut Value) {
    if !is_object(value) || !get(value, "script").is_some_and(is_object) {
        return;
    }
    let Some(script) = get(value, "script").cloned() else {
        return;
    };
    let roles: Vec<String> = array(get(&script, "roles"))
        .iter()
        .filter_map(|role| as_string(Some(role)))
        .collect();
    let mut draft = script;
    if matches!(get(&draft, "manualOnly"), Some(Value::Bool(true))) && !is_mixed_edition(&roles) {
        set(&mut draft, "manualOnly", Value::Bool(false));
    }
    if as_string(get(&draft, "edition")).as_deref() != Some("custom") {
        if let Some(script) = get_mut(value, "script") {
            *script = draft;
        }
        return;
    }
    if as_string(get(&draft, "id")).as_deref() == Some("custom") {
        set(
            &mut draft,
            "id",
            Value::String(Wtf16::from_utf8("custom-draft")),
        );
        set(
            value,
            "scriptId",
            Value::String(Wtf16::from_utf8("custom-draft")),
        );
    }
    if get(&draft, "manualOnly").is_none()
        && is_mixed_edition(&roles)
        && !script_runs_automatically(&draft, &roles)
    {
        set(&mut draft, "manualOnly", Value::Bool(true));
    }
    if let Some(script) = get_mut(value, "script") {
        *script = draft;
    }
}

// ---------------------------------------------------------------------------
// Validation

const DEFINITION_FIELDS: [&str; 7] = [
    "id",
    "name",
    "edition",
    "rulesetRevision",
    "registryRevision",
    "revision",
    "roles",
];
const DEFINITION_ROLE_FIELDS: [&str; 8] = [
    "id",
    "team",
    "edition",
    "oldid",
    "firstNight",
    "otherNight",
    "setup",
    "support",
];
const DEFINITION_TEAMS: [&str; 4] = ["townsfolk", "outsider", "minion", "demon"];
const DEFINITION_EDITIONS: [&str; 4] = ["tb", "bmr", "snv", "carousel"];
const DEFINITION_SUPPORT: [&str; 3] = ["verified", "requires-storyteller-choice", "unsupported"];

fn is_digits(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn is_oldid(value: &str) -> bool {
    value.is_empty()
        || (value.starts_with('r')
            && value.len() > 1
            && value[1..].bytes().all(|byte| byte.is_ascii_digit()))
}

fn validate_script_definition(
    value: &Value,
    script_id: Option<&Value>,
    script_roles: &[Wtf16],
) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    macro_rules! check {
        ($ok:expr, $message:expr $(,)?) => {
            if !$ok {
                errors.push($message.to_string());
            }
        };
    }
    if !is_object(value) {
        return vec!["Invalid script definition.".to_string()];
    }
    for (name, _) in entries(value).unwrap_or(&[]) {
        let name = name.to_utf8().unwrap_or_default();
        check!(
            DEFINITION_FIELDS.contains(&name.as_str()),
            &format!("Unknown script definition field: {name}"),
        );
    }
    check!(
        get(value, "id") == script_id,
        "Script definition ID mismatch.",
    );
    check!(
        as_string(get(value, "name")).is_some_and(|name| !name.trim().is_empty()),
        "Invalid script definition name.",
    );
    check!(
        as_string(get(value, "edition"))
            .is_some_and(|edition| matches!(edition.as_str(), "tb" | "bmr" | "snv" | "custom")),
        "Invalid script definition edition.",
    );
    check!(
        as_string(get(value, "rulesetRevision")).as_deref()
            == Some(crate::rulesets::FROZEN_DEFINITION),
        "Invalid script definition ruleset revision.",
    );
    check!(
        as_string(get(value, "registryRevision")).is_some_and(|revision| is_digits(&revision)),
        "Invalid script definition registry revision.",
    );
    check!(
        as_string(get(value, "revision")).is_some_and(|revision| is_digits(&revision)),
        "Invalid script definition revision.",
    );
    let Some(roles) = get(value, "roles").filter(|value| matches!(value, Value::Array(_))) else {
        errors.push("Missing script definition roles.".to_string());
        return errors;
    };
    let roles = array(Some(roles));
    check!(
        roles.len() == script_roles.len(),
        "Script definition roster length mismatch.",
    );
    let mut ids: Vec<Wtf16> = Vec::new();
    for role in roles {
        if !is_object(role) {
            errors.push("Invalid script definition role.".to_string());
            continue;
        }
        for (name, _) in entries(role).unwrap_or(&[]) {
            let name = name.to_utf8().unwrap_or_default();
            check!(
                DEFINITION_ROLE_FIELDS.contains(&name.as_str()),
                &format!("Unknown script definition role field: {name}"),
            );
        }
        check!(
            is_string(get(role, "id")),
            "Invalid script definition role ID."
        );
        if let Some(id) = text(get(role, "id")) {
            ids.push(id);
        }
        check!(
            as_string(get(role, "team"))
                .is_some_and(|team| DEFINITION_TEAMS.contains(&team.as_str())),
            "Invalid script definition team.",
        );
        check!(
            as_string(get(role, "edition"))
                .is_some_and(|edition| DEFINITION_EDITIONS.contains(&edition.as_str())),
            "Invalid script definition role edition.",
        );
        check!(
            as_string(get(role, "oldid")).is_some_and(|oldid| is_oldid(&oldid)),
            "Invalid script definition oldid.",
        );
        check!(
            matches!(get(role, "firstNight"), Some(Value::Null))
                || as_number(get(role, "firstNight"))
                    .is_some_and(|value| is_int(value) && value >= 0.0),
            "Invalid script definition first-night position.",
        );
        check!(
            matches!(get(role, "otherNight"), Some(Value::Null))
                || as_number(get(role, "otherNight"))
                    .is_some_and(|value| is_int(value) && value >= 0.0),
            "Invalid script definition other-night position.",
        );
        check!(
            matches!(get(role, "setup"), Some(Value::Bool(_))),
            "Invalid script definition setup flag.",
        );
        check!(
            as_string(get(role, "support"))
                .is_some_and(|support| DEFINITION_SUPPORT.contains(&support.as_str())),
            "Invalid script definition support.",
        );
    }
    let mut unique: Vec<Wtf16> = Vec::new();
    for id in &ids {
        if !unique.contains(id) {
            unique.push(id.clone());
        }
    }
    check!(
        unique.len() == ids.len(),
        "Duplicate script definition roles."
    );
    check!(
        ids.len() == script_roles.len() && ids == script_roles,
        "Script definition roles do not match the script.",
    );
    errors
}

fn in_script(id: Option<&Value>, script_roles: &[Wtf16]) -> bool {
    let Some(id) = text(id) else {
        return false;
    };
    id.to_utf8().ok().is_some_and(|id| is_supported_role(&id)) && script_roles.contains(&id)
}

fn validate_state_structure(value: &Value) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    macro_rules! check {
        ($ok:expr, $message:expr $(,)?) => {
            if !$ok {
                errors.push($message.to_string());
            }
        };
    }
    if !is_object(value) {
        return vec!["Invalid game object.".to_string()];
    }
    check!(
        matches!(get(value, "v"), Some(Value::Number(number)) if *number == SCHEMA_VERSION),
        "Unsupported schema version."
    );
    check!(
        as_string(get(value, "phase")).is_some_and(|phase| PHASES.contains(&phase.as_str())),
        "Invalid phase."
    );
    let script = get(value, "script").filter(|value| is_object(value));
    let script_roles_values: Vec<Wtf16> = array(script.and_then(|script| get(script, "roles")))
        .iter()
        .filter_map(|role| text(Some(role)))
        .collect();
    let script_roles_len = array(script.and_then(|script| get(script, "roles"))).len();
    check!(script.is_some(), "Missing script.");
    if let Some(script) = script {
        check!(
            as_string(get(script, "id")).is_some_and(|id| !id.is_empty()),
            "Invalid script ID."
        );
        check!(
            get(script, "id") == get(value, "scriptId"),
            "Script mismatch."
        );
        check!(
            as_string(get(script, "name")).is_some_and(|name| !name.trim().is_empty()),
            "Invalid script name."
        );
        check!(
            as_string(get(script, "edition"))
                .is_some_and(|edition| matches!(edition.as_str(), "tb" | "bmr" | "snv" | "custom")),
            "Invalid script edition."
        );
        check!(
            get(script, "source").is_none() || is_string(get(script, "source")),
            "Invalid script source."
        );
        check!(
            get(script, "author").is_none() || is_string(get(script, "author")),
            "Invalid script author."
        );
        check!(
            get(script, "manualOnly").is_none()
                || matches!(get(script, "manualOnly"), Some(Value::Bool(_))),
            "Invalid manual-only flag."
        );
        check!(
            script_roles_len >= 5 || as_string(get(value, "phase")).as_deref() == Some("setup"),
            "Invalid script roster."
        );
        check!(
            script_roles_len <= crate::tb::roles::ALL.len() + BMR_ALL_LEN + SNV_ALL_LEN,
            "Invalid script roster."
        );
        let mut unique: Vec<Wtf16> = Vec::new();
        for role in &script_roles_values {
            if !unique.contains(role) {
                unique.push(role.clone());
            }
        }
        check!(
            unique.len() == script_roles_values.len(),
            "Duplicate script roles."
        );
        for role in &script_roles_values {
            let role_id = role.to_utf8().unwrap_or_default();
            check!(
                is_supported_role(&role_id),
                &format!("Unsupported script role: {role_id}")
            );
        }
        let script_id = as_string(get(script, "id")).unwrap_or_default();
        if script_id == "tb" {
            check!(
                as_string(get(script, "edition")).as_deref() == Some("tb"),
                "Invalid Trouble Brewing edition."
            );
            check!(
                script_roles_values.len() == crate::tb::roles::ALL.len()
                    && crate::tb::roles::ALL.iter().all(|id| script_roles_values
                        .iter()
                        .any(|role| role.to_utf8().as_deref() == Ok(id))),
                "Invalid Trouble Brewing roster."
            );
        } else if script_id == "bmr" {
            check!(
                as_string(get(script, "edition")).as_deref() == Some("bmr"),
                "Invalid Bad Moon Rising edition."
            );
            check!(
                script_roles_len == BMR_ALL_LEN && all_roles(&script_roles_values, "bmr"),
                "Invalid Bad Moon Rising roster."
            );
        } else if script_id == "snv" {
            check!(
                as_string(get(script, "edition")).as_deref() == Some("snv"),
                "Invalid Sects and Violets edition."
            );
            check!(
                script_roles_len == SNV_ALL_LEN && all_roles(&script_roles_values, "snv"),
                "Invalid Sects and Violets roster."
            );
        } else {
            check!(
                !script_id.is_empty()
                    && (script_id == "custom" || script_id.starts_with("custom-")),
                "Invalid custom script ID."
            );
            check!(
                as_string(get(script, "edition")).as_deref() == Some("custom"),
                "Invalid custom script edition."
            );
            let roles: Vec<String> = script_roles_values
                .iter()
                .filter_map(|role| role.to_utf8().ok())
                .collect();
            let from_tb = roles.iter().all(|id| role_edition(id) == Some("tb"));
            let from_bmr = roles.iter().all(|id| role_edition(id) == Some("bmr"));
            let from_snv = roles.iter().all(|id| role_edition(id) == Some("snv"));
            let mixed = !(from_tb || from_bmr || from_snv);
            check!(
                !mixed
                    || matches!(get(script, "manualOnly"), Some(Value::Bool(true)))
                    || script_runs_automatically(script, &roles),
                "Mixed-edition scripts need a certified automatic compatibility or manual-only mode."
            );
        }
        if matches!(get(script, "manualOnly"), Some(Value::Bool(true))) {
            let roles: Vec<String> = script_roles_values
                .iter()
                .filter_map(|role| role.to_utf8().ok())
                .collect();
            check!(
                is_mixed_edition(&roles),
                "Manual-only mode requires a mixed-edition script."
            );
        }
    }
    if let Some(definition) = get(value, "scriptDefinition") {
        errors.extend(validate_script_definition(
            definition,
            get(value, "scriptId"),
            &script_roles_values,
        ));
    }

    let players = get(value, "players").filter(|value| is_object(value));
    let order = array(get(value, "order"));
    let player_ref = |id: Option<&Value>| {
        let Some(id) = as_string(id) else {
            return false;
        };
        players.is_some_and(|players| {
            entries(players).is_some_and(|entries| field(entries, &id).is_some())
        })
    };
    let valid_vote_counts = |counts: Option<&Value>| {
        counts.is_none_or(|counts| {
            is_object(counts)
                && entries(counts).unwrap_or(&[]).iter().all(|(id, count)| {
                    player_ref(Some(&Value::String(id.clone())))
                        && as_number(Some(count)).is_some_and(|count| {
                            is_int(count) && (0.0..=order.len() as f64).contains(&count)
                        })
                })
        })
    };
    check!(players.is_some(), "Missing players.");
    let mut unique_order: Vec<Wtf16> = Vec::new();
    for id in order {
        if let Some(id) = text(Some(id))
            && !unique_order.contains(&id)
        {
            unique_order.push(id);
        }
    }
    check!(
        (5..=15).contains(&order.len()) && unique_order.len() == order.len(),
        "Invalid seat order."
    );
    check!(
        players.map_or(0, |players| entries(players)
            .map_or(0, |entries| entries.len()))
            == order.len(),
        "Roster does not match seats."
    );
    for id in order {
        if !player_ref(Some(id)) {
            errors.push(format!("Unknown seat: {}", js_string(Some(id))));
        }
    }
    let player_entries: &[(Wtf16, Value)] = players.and_then(entries).unwrap_or(&[]);
    for (raw_id, player) in player_entries {
        let id = raw_id.to_utf8().unwrap_or_default();
        if !is_object(player) {
            errors.push(format!("Invalid player: {id}"));
            continue;
        }
        check!(
            get(player, "id").is_some_and(|value| text(Some(value)) == Some(raw_id.clone()))
                && order
                    .iter()
                    .any(|value| text(Some(value)) == Some(raw_id.clone())),
            &format!("Invalid player ID: {id}")
        );
        let position = order
            .iter()
            .position(|value| text(Some(value)) == Some(raw_id.clone()));
        check!(
            as_number(get(player, "seat")).is_some_and(
                |seat| is_int(seat) && position.map(|at| at + 1) == Some(seat as usize)
            ),
            &format!("Invalid seat: {id}")
        );
        check!(
            is_string(get(player, "name")) && is_string(get(player, "notes")),
            &format!("Invalid player text: {id}")
        );
        for name in ["alive", "claimed", "voteToken"] {
            check!(
                matches!(get(player, name), Some(Value::Bool(_))),
                &format!("Invalid {name}: {id}")
            );
        }
        check!(
            get(player, "registeredDead").is_none()
                || matches!(get(player, "registeredDead"), Some(Value::Bool(_))),
            &format!("Invalid registered death: {id}")
        );
        check!(
            match get(player, "reminders") {
                Some(Value::Array(items)) => items.iter().all(|item| is_string(Some(item))),
                _ => false,
            },
            &format!("Invalid reminders: {id}")
        );
        check!(
            get(player, "used").is_some_and(is_object),
            &format!("Invalid used abilities: {id}")
        );
        for name in ["roleId", "shownRoleId"] {
            let role = get(player, name);
            check!(
                matches!(role, Some(Value::Null)) || in_script(role, &script_roles_values),
                &format!("Invalid role: {id}")
            );
        }
        let master = get(player, "butlerMasterId");
        check!(
            master.is_none_or(|value| matches!(value, Value::Null)) || player_ref(master),
            "Invalid Butler master."
        );
    }
    for name in ["log", "deaths", "executions", "effects", "corrections"] {
        check!(
            match get(value, name) {
                Some(Value::Array(items)) => items.iter().all(is_object),
                _ => false,
            },
            &format!("Invalid {name}.")
        );
    }
    check!(
        is_string(get(value, "notes")) && get(value, "applied").is_some_and(is_object),
        "Invalid notes or action ledger."
    );
    if let Some(journal) = get(value, "journal") {
        check!(is_object(journal), "Invalid command journal.");
        if is_object(journal) {
            check!(
                match get(journal, "entries") {
                    Some(Value::Array(items)) => items.iter().all(is_object),
                    _ => false,
                },
                "Invalid command journal entries."
            );
            let base = get(journal, "base");
            check!(
                matches!(base, Some(Value::Null))
                    || base.is_some_and(|base| {
                        is_object(base)
                            && get(base, "journal").is_none()
                            && validate_state(base).is_empty()
                    }),
                "Invalid command journal base."
            );
        }
    }
    check!(
        get(value, "gossip")
            .is_none_or(|gossip| matches!(gossip, Value::Null) || is_object(gossip)),
        "Invalid gossip."
    );
    check!(
        get(value, "abnormal").is_none_or(
            |abnormal| matches!(abnormal, Value::Null) || matches!(abnormal, Value::Array(_))
        ),
        "Invalid abnormal marks."
    );
    for mark in array(get(value, "abnormal")) {
        check!(
            is_object(mark)
                && is_string(get(mark, "playerId"))
                && player_ref(get(mark, "playerId")),
            "Invalid abnormal mark player."
        );
        check!(
            is_object(mark) && is_string(get(mark, "reason")),
            "Invalid abnormal mark reason."
        );
        check!(
            get(mark, "at")
                .is_some_and(|at| { is_object(at) && as_number(get(at, "number")).is_some() }),
            "Invalid abnormal mark time."
        );
    }
    let juggler = get(value, "juggler").filter(|value| is_object(value));
    check!(
        get(value, "juggler").is_none_or(|value| matches!(value, Value::Null)) || juggler.is_some(),
        "Invalid Juggler state."
    );
    if let Some(juggler) = juggler {
        check!(
            as_number(get(juggler, "day")).is_some(),
            "Invalid Juggler day."
        );
        let valid = match get(juggler, "guesses") {
            Some(Value::Array(items)) => items.iter().all(|entry| {
                is_object(entry)
                    && is_string(get(entry, "playerId"))
                    && is_string(get(entry, "roleId"))
            }),
            Some(Value::Object(_)) => true,
            _ => false,
        };
        check!(valid, "Invalid Juggler guesses.");
    }
    let artist = get(value, "artist").filter(|value| is_object(value));
    check!(
        get(value, "artist").is_none_or(|value| matches!(value, Value::Null)) || artist.is_some(),
        "Invalid Artist state."
    );
    if let Some(artist) = artist {
        check!(
            as_number(get(artist, "day")).is_some(),
            "Invalid Artist day."
        );
        check!(
            is_string(get(artist, "question")),
            "Invalid Artist question."
        );
        check!(
            matches!(
                as_string(get(artist, "answer")).as_deref(),
                Some("yes" | "no" | "unknown")
            ),
            "Invalid Artist answer."
        );
        check!(
            get(artist, "playerId").is_none_or(|value| matches!(value, Value::Null))
                || player_ref(get(artist, "playerId")),
            "Invalid Artist player."
        );
    }
    let savant = get(value, "savant").filter(|value| is_object(value));
    check!(
        get(value, "savant").is_none_or(|value| matches!(value, Value::Null)) || savant.is_some(),
        "Invalid Savant state."
    );
    if let Some(savant) = savant {
        check!(
            as_number(get(savant, "day")).is_some(),
            "Invalid Savant day."
        );
        check!(
            match get(savant, "statements") {
                Some(Value::Array(items)) =>
                    items.len() == 2 && items.iter().all(|item| is_string(Some(item))),
                _ => false,
            },
            "Invalid Savant statements."
        );
        check!(
            matches!(
                as_string(get(savant, "truth")).as_deref(),
                Some("first" | "second" | "both" | "neither")
            ),
            "Invalid Savant truth."
        );
        check!(
            get(savant, "playerId").is_none_or(|value| matches!(value, Value::Null))
                || player_ref(get(savant, "playerId")),
            "Invalid Savant player."
        );
    }
    let last_day = get(value, "lastDay").filter(|value| is_object(value));
    check!(
        get(value, "lastDay").is_none_or(|value| matches!(value, Value::Null))
            || last_day.is_some(),
        "Invalid last-day state."
    );
    if let Some(last_day) = last_day {
        check!(
            valid_vote_counts(get(last_day, "voteCounts")),
            "Invalid last-day vote counts."
        );
        check!(
            as_number(get(last_day, "number")).is_some(),
            "Invalid last-day number."
        );
        check!(
            matches!(get(last_day, "nominations"), Some(Value::Array(_))),
            "Invalid last-day nominations."
        );
        check!(
            get(last_day, "execution").is_none_or(|value| matches!(value, Value::Null))
                || get(last_day, "execution")
                    .is_some_and(|value| is_object(value) && player_ref(get(value, "playerId"))),
            "Invalid last-day execution."
        );
        for nomination in array(get(last_day, "nominations")) {
            check!(
                is_object(nomination)
                    && player_ref(get(nomination, "nominatorId"))
                    && player_ref(get(nomination, "nomineeId")),
                "Invalid last-day nomination players."
            );
        }
    }
    let mastermind = get(value, "mastermind");
    check!(
        mastermind.is_none_or(|value| matches!(value, Value::Null) || is_object(value)),
        "Invalid Mastermind state."
    );
    if let Some(mastermind) = mastermind.filter(|value| is_object(value)) {
        check!(
            get(mastermind, "playerId").is_none_or(|value| matches!(value, Value::Null))
                || player_ref(get(mastermind, "playerId")),
            "Invalid Mastermind player."
        );
    }
    check!(
        get(value, "fangguJumped").is_none()
            || matches!(get(value, "fangguJumped"), Some(Value::Bool(_))),
        "Invalid Fang Gu once flag."
    );
    check!(
        match get(value, "bluffs") {
            Some(Value::Array(items)) => items
                .iter()
                .all(|item| in_script(Some(item), &script_roles_values)),
            _ => false,
        },
        "Invalid bluffs."
    );
    match get(value, "setup") {
        None => errors.push("Missing setup.".to_string()),
        Some(setup) if !is_object(setup) => errors.push("Missing setup.".to_string()),
        Some(setup) => {
            check!(
                as_number(get(setup, "count")) == Some(order.len() as f64),
                "Invalid player count."
            );
            for name in ["roles", "bluffs"] {
                check!(
                    match get(setup, name) {
                        Some(Value::Array(items)) => items
                            .iter()
                            .all(|item| in_script(Some(item), &script_roles_values)),
                        _ => false,
                    },
                    &format!("Invalid setup {name}.")
                );
            }
            check!(
                get(setup, "info").is_some_and(is_object),
                "Invalid setup information."
            );
            if let Some(info) = get(setup, "info").filter(|value| is_object(value)) {
                for (_, entry) in entries(info).unwrap_or(&[]) {
                    check!(
                        matches!(entry, Value::Null)
                            || (is_object(entry)
                                && match get(entry, "pair") {
                                    Some(Value::Array(pair)) =>
                                        pair.iter().all(|id| player_ref(Some(id))),
                                    _ => false,
                                }),
                        "Invalid information pair."
                    );
                }
            }
            check!(
                get(setup, "herringId").is_none_or(|value| matches!(value, Value::Null))
                    || player_ref(get(setup, "herringId")),
                "Invalid red herring."
            );
            check!(
                get(setup, "drunkShownId").is_none_or(|value| matches!(value, Value::Null))
                    || in_script(get(setup, "drunkShownId"), &script_roles_values),
                "Invalid Drunk mask."
            );
            let lunatic_in_play = array(get(setup, "roles"))
                .iter()
                .any(|role| as_string(Some(role)).as_deref() == Some("lunatic"));
            check!(
                !lunatic_in_play
                    || (get(setup, "lunaticShownId")
                        .is_some_and(|value| !matches!(value, Value::Null))
                        && in_script(get(setup, "lunaticShownId"), &script_roles_values)),
                "Invalid Lunatic mask."
            );
            check!(
                get(setup, "lunaticShownExplicit").is_none()
                    || matches!(get(setup, "lunaticShownExplicit"), Some(Value::Bool(_))),
                "Invalid Lunatic mask mode."
            );
            check!(
                get(setup, "lunaticBluffs").is_none()
                    || match get(setup, "lunaticBluffs") {
                        Some(Value::Array(items)) => {
                            let mut unique: Vec<Wtf16> = Vec::new();
                            items.len() <= 3
                                && items.iter().all(|item| {
                                    let supported = in_script(Some(item), &script_roles_values)
                                        && as_string(Some(item)).is_some_and(|id| {
                                            matches!(role_team(&id), Some("townsfolk" | "outsider"))
                                        });
                                    if let Some(item) = text(Some(item))
                                        && !unique.contains(&item)
                                    {
                                        unique.push(item);
                                    }
                                    supported
                                })
                                && unique.len() == items.len()
                        }
                        _ => false,
                    },
                "Invalid Lunatic bluffs."
            );
            check!(
                get(setup, "godfatherOutsider").is_none_or(|value| matches!(value, Value::Null))
                    || as_number(get(setup, "godfatherOutsider")).is_some_and(|value| is_int(
                        value
                    ) && (value
                        == 1.0
                        || value == -1.0)),
                "Invalid Godfather setup."
            );
            check!(
                get(setup, "grandmotherId").is_none_or(|value| matches!(value, Value::Null))
                    || player_ref(get(setup, "grandmotherId")),
                "Invalid grandchild."
            );
            check!(
                get(setup, "evilTwinGoodId").is_none_or(|value| matches!(value, Value::Null))
                    || in_script(get(setup, "evilTwinGoodId"), &script_roles_values),
                "Invalid Evil Twin twin."
            );
            check!(
                get(setup, "evilTwinGoodPlayerId").is_none_or(|value| matches!(value, Value::Null))
                    || player_ref(get(setup, "evilTwinGoodPlayerId")),
                "Invalid Evil Twin good player."
            );
            check!(
                get(setup, "evilTwinPlayerId").is_none_or(|value| matches!(value, Value::Null))
                    || player_ref(get(setup, "evilTwinPlayerId")),
                "Invalid Evil Twin player."
            );
        }
    }
    match get(value, "night") {
        None => errors.push("Missing night.".to_string()),
        Some(night) if !is_object(night) => errors.push("Missing night.".to_string()),
        Some(night) => {
            check!(
                as_number(get(night, "number"))
                    .is_some_and(|number| is_int(number) && number >= 0.0),
                "Invalid night number."
            );
            check!(
                matches!(get(night, "queue"), Some(Value::Array(_))),
                "Invalid night queue."
            );
            if let Some(Value::Array(queue)) = get(night, "queue") {
                check!(
                    as_number(get(night, "currentIndex")).is_some_and(|index| {
                        is_int(index) && index >= 0.0 && index <= queue.len() as f64
                    }),
                    "Invalid night position."
                );
                let mut keys: Vec<Wtf16> = Vec::new();
                for step in queue {
                    if !is_object(step) {
                        errors.push("Invalid night step.".to_string());
                        continue;
                    }
                    let step_key = text(get(step, "key"));
                    check!(
                        step_key.is_some()
                            && !step_key.as_ref().is_some_and(|key| keys.contains(key)),
                        "Invalid step key."
                    );
                    if let Some(key) = step_key
                        && !keys.contains(&key)
                    {
                        keys.push(key);
                    }
                    check!(
                        get(step, "actorId").is_none_or(|value| matches!(value, Value::Null))
                            || player_ref(get(step, "actorId")),
                        "Unknown night actor."
                    );
                    check!(
                        get(step, "roleId").is_none_or(|value| matches!(value, Value::Null))
                            || in_script(get(step, "roleId"), &script_roles_values),
                        "Unknown night role."
                    );
                }
            }
        }
    }
    match get(value, "day") {
        None => errors.push("Missing day.".to_string()),
        Some(day) if !is_object(day) => errors.push("Missing day.".to_string()),
        Some(day) => {
            check!(
                as_number(get(day, "number")).is_some_and(|number| is_int(number) && number >= 0.0),
                "Invalid day number."
            );
            check!(
                valid_vote_counts(get(day, "voteCounts")),
                "Invalid day vote counts."
            );
            for name in ["morning", "nominations"] {
                check!(
                    match get(day, name) {
                        Some(Value::Array(items)) => items.iter().all(is_object),
                        _ => false,
                    },
                    &format!("Invalid day {name}.")
                );
            }
            check!(
                matches!(get(day, "open"), Some(Value::Bool(_)))
                    && matches!(get(day, "ended"), Some(Value::Bool(_))),
                "Invalid day status."
            );
            check!(
                get(day, "execution").is_none_or(|value| matches!(value, Value::Null))
                    || get(day, "execution")
                        .is_some_and(|value| is_object(value) && player_ref(get(value, "playerId"))),
                "Invalid execution."
            );
            for death in array(get(day, "morning")) {
                check!(
                    is_object(death) && player_ref(get(death, "playerId")),
                    "Invalid morning death."
                );
            }
            for nomination in array(get(day, "nominations")) {
                check!(
                    is_object(nomination)
                        && player_ref(get(nomination, "nominatorId"))
                        && player_ref(get(nomination, "nomineeId")),
                    "Invalid nomination players."
                );
            }
        }
    }
    for name in ["deaths", "executions"] {
        if let Some(Value::Array(items)) = get(value, name) {
            for event in items {
                check!(
                    is_object(event) && player_ref(get(event, "playerId")),
                    &format!("Unknown {name} player.")
                );
            }
        }
    }
    for effect in array(get(value, "effects")) {
        if !is_object(effect) {
            errors.push("Invalid effect.".to_string());
            continue;
        }
        check!(
            player_ref(get(effect, "sourceId")),
            "Invalid effect source."
        );
        check!(
            player_ref(get(effect, "targetId")),
            "Invalid effect target."
        );
        check!(
            matches!(get(effect, "active"), Some(Value::Bool(_))),
            "Invalid effect status."
        );
        check!(is_cycle(get(effect, "start")), "Invalid effect interval.");
        check!(
            get(effect, "expires").is_none_or(|value| matches!(value, Value::Null))
                || is_cycle(get(effect, "expires")),
            "Invalid effect interval."
        );
    }
    check!(
        matches!(get(value, "winner"), Some(Value::Null))
            || get(value, "winner").is_some_and(|winner| {
                is_object(winner)
                    && is_string(get(winner, "team"))
                    && matches!(
                        as_string(get(winner, "team")).as_deref(),
                        Some("good" | "evil")
                    )
            }),
        "Invalid winner."
    );
    errors
}

const BMR_ALL_LEN: usize = 25;
const SNV_ALL_LEN: usize = 25;

fn all_roles(roles: &[Wtf16], edition: &'static str) -> bool {
    roles.iter().all(|role| {
        role.to_utf8()
            .ok()
            .is_some_and(|role| role_edition(&role) == Some(edition))
    })
}

/// `validateState`: structure first, then the effect dependency graph.
pub fn validate_state(value: &Value) -> Vec<String> {
    let mut errors = validate_state_structure(value);
    if errors.is_empty()
        && is_object(value)
        && let Ok(state) = State::from_value(value.clone())
        && let GraphResult::Cyclic { effect_ids } = effect_graph(&state, state_at(&state))
    {
        errors.push(format!(
            "Cyclic effect dependency: {}",
            effect_ids
                .iter()
                .map(|id| id.to_utf8().unwrap_or_default())
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    errors
}

fn real_team(player: &Value) -> Option<&'static str> {
    if let Some(team) = as_string(get(player, "team")).filter(|team| !team.is_empty()) {
        return match team.as_str() {
            "good" => Some("good"),
            "evil" => Some("evil"),
            _ => None,
        };
    }
    match role_team(&as_string(get(player, "roleId")).unwrap_or_default()) {
        Some("minion" | "demon") => Some("evil"),
        Some(_) => Some("good"),
        None => None,
    }
}

fn players_of(state: &State) -> Vec<Value> {
    state
        .get("players")
        .and_then(entries)
        .map(|entries| entries.iter().map(|(_, value)| value.clone()).collect())
        .unwrap_or_default()
}

fn resolve_evil_twin_players(state: &mut State) {
    let players = players_of(state);
    let setup_id = |name: &str| -> Option<String> {
        state
            .get("setup")
            .and_then(|setup| get(setup, name))
            .and_then(|value| as_string(Some(value)))
    };
    let by_id = |id: &str| {
        players
            .iter()
            .find(|player| as_string(get(player, "id")).as_deref() == Some(id))
            .cloned()
    };
    let stored_good = setup_id("evilTwinGoodPlayerId").and_then(|id| by_id(&id));
    let stored_evil = setup_id("evilTwinPlayerId").and_then(|id| by_id(&id));
    let mut root = state.to_value();
    let setup = get_mut(&mut root, "setup").expect("a validated state has setup");
    if stored_good.is_some() || stored_evil.is_some() {
        if let (Some(good), Some(evil)) = (&stored_good, &stored_evil)
            && real_team(good) == Some("good")
            && real_team(evil) == Some("evil")
        {
            return;
        }
        let good = [&stored_good, &stored_evil]
            .into_iter()
            .flatten()
            .find(|player| real_team(player) == Some("good"))
            .or_else(|| {
                players
                    .iter()
                    .find(|player| real_team(player) == Some("good"))
            });
        let evil = [&stored_good, &stored_evil]
            .into_iter()
            .flatten()
            .find(|player| real_team(player) == Some("evil"))
            .or_else(|| {
                players
                    .iter()
                    .find(|player| real_team(player) == Some("evil"))
            });
        set(
            setup,
            "evilTwinGoodPlayerId",
            good.and_then(|player| get(player, "id").cloned())
                .unwrap_or(Value::Null),
        );
        set(
            setup,
            "evilTwinPlayerId",
            evil.and_then(|player| get(player, "id").cloned())
                .unwrap_or(Value::Null),
        );
        *state = State::from_value(root).expect("the state remains an object");
        return;
    }
    if get(setup, "evilTwinGoodPlayerId").is_some() && get(setup, "evilTwinPlayerId").is_some() {
        return;
    }
    set(setup, "evilTwinGoodPlayerId", Value::Null);
    set(setup, "evilTwinPlayerId", Value::Null);
    let Some(good_role) = as_string(get(setup, "evilTwinGoodId")) else {
        *state = State::from_value(root).expect("the state remains an object");
        return;
    };
    let evil = players
        .iter()
        .find(|player| as_string(get(player, "roleId")).as_deref() == Some("eviltwin"));
    let good = players
        .iter()
        .find(|player| as_string(get(player, "roleId")).as_deref() == Some(good_role.as_str()));
    if let (Some(evil), Some(good)) = (evil, good)
        && as_string(get(evil, "id")) != as_string(get(good, "id"))
    {
        set(
            setup,
            "evilTwinPlayerId",
            get(evil, "id").cloned().unwrap_or(Value::Null),
        );
        set(
            setup,
            "evilTwinGoodPlayerId",
            get(good, "id").cloned().unwrap_or(Value::Null),
        );
    }
    *state = State::from_value(root).expect("the state remains an object");
}

// ---------------------------------------------------------------------------
// Import

fn effect_graph_cycle(state: &State) -> Option<SaveError> {
    match effect_graph(state, state_at(state)) {
        GraphResult::Cyclic { effect_ids } => Some(SaveError::cycle(effect_ids)),
        GraphResult::Ok(_) | GraphResult::Unsupported { .. } => None,
    }
}

/// Imports one saved value. `at` replaces the ambient clock of `createGame`
/// for v2 migration; every other path is deterministic.
pub fn import_save(value: &Value, at: &Wtf16) -> Result<State, SaveError> {
    let mut candidate = value.clone();
    if let Value::Object(envelope) = &candidate
        && field(envelope, "format")
            .and_then(|format| as_string(Some(format)))
            .as_deref()
            == Some(FORMAT)
        && let Some(game) = field(envelope, "game").filter(|game| is_object(game))
    {
        candidate = game.clone();
    }
    if !is_object(&candidate) {
        return Err(SaveError::message("Файл не содержит состояния игры."));
    }
    if matches!(get(&candidate, "v"), Some(Value::Number(version)) if *version == 2.0 || *version == 3.0)
    {
        let migrated = match get(&candidate, "v") {
            Some(Value::Number(version)) if *version == 2.0 => migrate_v2(&candidate, at)?,
            _ => migrate_v3(&candidate),
        };
        let errors = validate_state_structure(migrated.value());
        if !errors.is_empty() {
            return Err(SaveError::message(errors.join(" ")));
        }
        if let Some(error) = effect_graph_cycle(&migrated) {
            return Err(error);
        }
        let mut migrated = migrated;
        resolve_evil_twin_players(&mut migrated);
        return Ok(migrated);
    }
    normalize_script_state(&mut candidate);
    let errors = validate_state_structure(&candidate);
    if !errors.is_empty() {
        return Err(SaveError::message(errors.join(" ")));
    }
    let mut state = State::from_value(candidate.clone()).expect("the candidate is an object");
    if let Some(error) = effect_graph_cycle(&state) {
        return Err(error);
    }
    let journal = match get(&candidate, "journal") {
        Some(journal) => journal.clone(),
        None => object(vec![
            ("base", Value::Null),
            ("entries", Value::Array(Vec::new())),
        ]),
    };
    place_journal(&mut state, journal);
    state.set("storageError", Value::Null);
    let migrated_from = match as_string(get(&candidate, "migratedFrom")) {
        Some(value) => Value::String(Wtf16::from_utf8(&value)),
        None => Value::Null,
    };
    state.set("migratedFrom", migrated_from);
    resolve_evil_twin_players(&mut state);
    Ok(state)
}

/// Parses a text save and imports it.
///
/// A syntax error message differs from `JSON.parse`, because the Rust parser
/// reports byte offsets; every structural result matches the TypeScript one.
pub fn import_save_text(text: &str, at: &Wtf16) -> Result<State, SaveError> {
    match Value::parse(text) {
        Ok(value) => import_save(&value, at),
        Err(error) => Err(SaveError::message(format!(
            "Файл не является JSON: {error}"
        ))),
    }
}
