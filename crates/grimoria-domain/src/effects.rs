//! Shared effect graph, cascade order and protection predicates.

use std::cmp::Reverse;
use std::collections::{BTreeSet, BinaryHeap, HashMap, HashSet};

use grimoria_wire::{Value, Wtf16};

use crate::state::{State, entries, field, text};

pub const CYCLIC_EFFECT_DEPENDENCY: &str = "CYCLIC_EFFECT_DEPENDENCY";
pub const CYCLIC_CASCADE: &str = "CYCLIC_CASCADE";
pub const DEFERRED_VIGORMORTIS_RETENTION: &str = "vigormortis-retention";
pub const UNSUPPORTED_EFFECT_IDENTITY: &str = "UNSUPPORTED_EFFECT_IDENTITY";

/// Role-specific retention is deliberately deferred to character migration.
pub fn deferred_effect_semantics(effect: &EffectRecord) -> Option<&'static str> {
    if effect.vigormortis {
        Some(DEFERRED_VIGORMORTIS_RETENTION)
    } else {
        None
    }
}

/// First effect in the state whose semantics are deferred.
pub fn deferred_state_effect(state: &State) -> Option<Wtf16> {
    state_effects(state)
        .into_iter()
        .find(|effect| deferred_effect_semantics(effect).is_some())
        .map(|effect| effect.id)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum AtPhase {
    Night,
    Day,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DeadAt {
    pub phase: AtPhase,
    pub number: u32,
}

impl DeadAt {
    pub fn cycle(self) -> i64 {
        match self.phase {
            AtPhase::Night => i64::from(self.number) * 2 - 1,
            AtPhase::Day => i64::from(self.number) * 2,
        }
    }
}

/// Lossless legacy effect with typed read-only fields.
#[derive(Clone, Debug)]
pub struct EffectRecord {
    pub raw: Value,
    pub id: Wtf16,
    pub kind: String,
    pub source_id: Option<Wtf16>,
    pub target_id: Option<Wtf16>,
    /// A script role instead of a seat, for character-scoped effects.
    pub character_id: Option<Wtf16>,
    pub start: Option<DeadAt>,
    pub expires: Option<DeadAt>,
    pub active: bool,
    pub permanent: bool,
    pub on_death: bool,
    pub vigormortis: bool,
    pub bmr: Option<String>,
    pub day: Option<u32>,
}

impl EffectRecord {
    pub fn from_value(value: &Value) -> Option<Self> {
        let fields = entries(value)?;
        let id = match field(fields, "id") {
            Some(Value::String(id)) if !id.as_code_units().is_empty() => id.clone(),
            _ => return None,
        };
        Some(Self {
            raw: value.clone(),
            id,
            kind: text(field(fields, "kind"))
                .and_then(|kind| kind.to_utf8().ok())
                .unwrap_or_default(),
            source_id: text(field(fields, "sourceId")),
            target_id: text(field(fields, "targetId")),
            character_id: text(field(fields, "characterId")),
            start: field(fields, "start").and_then(dead_at_value),
            expires: field(fields, "expires").and_then(dead_at_value),
            active: !matches!(field(fields, "active"), Some(Value::Bool(false))),
            permanent: matches!(field(fields, "permanent"), Some(Value::Bool(true))),
            on_death: matches!(field(fields, "onDeath"), Some(Value::Bool(true))),
            vigormortis: matches!(field(fields, "vigormortis"), Some(Value::Bool(true))),
            bmr: text(field(fields, "bmr")).and_then(|value| value.to_utf8().ok()),
            day: field(fields, "day").and_then(|value| match value {
                Value::Number(number) => Some(*number as u32),
                _ => None,
            }),
        })
    }

    pub fn to_value(&self) -> Value {
        self.raw.clone()
    }

    fn impairing(&self) -> bool {
        matches!(self.kind.as_str(), "poison" | "drunk")
    }

    fn cycle(&self) -> Option<i64> {
        self.start.map(DeadAt::cycle)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EffectGraph {
    pub active_poison: Vec<Wtf16>,
    pub active_drunk: Vec<Wtf16>,
    pub impaired: Vec<Wtf16>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GraphResult {
    Ok(EffectGraph),
    Cyclic { effect_ids: Vec<Wtf16> },
    Unsupported { effect_id: Wtf16 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventKind {
    Death,
    OnDeath,
    Delayed,
    ConditionalWake,
    Impairment,
    Win,
}

impl EventKind {
    fn priority(self) -> u32 {
        match self {
            Self::Death => 10,
            Self::OnDeath => 20,
            Self::Delayed => 30,
            Self::ConditionalWake => 40,
            Self::Impairment => 50,
            Self::Win => 60,
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "death" => Some(Self::Death),
            "on-death" => Some(Self::OnDeath),
            "delayed" => Some(Self::Delayed),
            "conditional-wake" => Some(Self::ConditionalWake),
            "impairment" => Some(Self::Impairment),
            "win" => Some(Self::Win),
            _ => None,
        }
    }
}

#[derive(Clone, Debug)]
pub struct CascadeItem {
    pub key: Wtf16,
    pub kind: Option<EventKind>,
    pub after: Vec<Wtf16>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CascadeResult {
    Ok(Vec<Wtf16>),
    Cyclic(Vec<Wtf16>),
    Unsupported { effect_id: Wtf16 },
}

pub fn order_cascade(items: &[CascadeItem]) -> CascadeResult {
    if items.len() > 1
        && let Some(item) = items.iter().find(|item| !collation_supported(&item.key))
    {
        return CascadeResult::Unsupported {
            effect_id: item.key.clone(),
        };
    }
    let mut by_key: HashMap<Wtf16, &CascadeItem> = HashMap::new();
    for item in items {
        by_key.insert(item.key.clone(), item);
    }
    let mut ids: Vec<Wtf16> = by_key.keys().cloned().collect();
    ids.sort();
    if ids.len() <= 1 {
        return CascadeResult::Ok(ids);
    }
    let keys: HashMap<Wtf16, CollationKey> = ids
        .iter()
        .map(|id| (id.clone(), collation_key(id)))
        .collect();
    let mut edges: HashMap<Wtf16, BTreeSet<Wtf16>> =
        ids.iter().map(|id| (id.clone(), BTreeSet::new())).collect();
    let mut indegree: HashMap<Wtf16, usize> = ids.iter().map(|id| (id.clone(), 0)).collect();
    for item in by_key.values() {
        for after in &item.after {
            let Some(dependency) = by_key.get(after) else {
                continue;
            };
            if dependency.key == item.key {
                continue;
            }
            if let Some(out) = edges.get_mut(&dependency.key)
                && out.insert(item.key.clone())
            {
                *indegree.get_mut(&item.key).unwrap() += 1;
            }
        }
    }
    let ready_order = |id: &Wtf16| {
        let priority = by_key
            .get(id)
            .and_then(|item| item.kind)
            .map_or(u32::MAX, EventKind::priority);
        (
            priority,
            keys.get(id).cloned().unwrap_or_default(),
            id.clone(),
        )
    };
    let mut ready: BinaryHeap<Reverse<(u32, CollationKey, Wtf16)>> = ids
        .iter()
        .filter(|id| indegree.get(*id).copied().unwrap_or(0) == 0)
        .map(|id| Reverse(ready_order(id)))
        .collect();
    let mut order = Vec::new();
    while let Some(Reverse((_, _, id))) = ready.pop() {
        if let Some(item) = by_key.get(&id) {
            order.push(item.key.clone());
        }
        if let Some(nexts) = edges.remove(&id) {
            for next in nexts {
                let degree = indegree.get_mut(&next).unwrap();
                *degree -= 1;
                if *degree == 0 {
                    ready.push(Reverse(ready_order(&next)));
                }
            }
        }
    }
    if order.len() != ids.len() {
        let resolved: HashSet<Wtf16> = order.iter().cloned().collect();
        return CascadeResult::Cyclic(
            ids.into_iter()
                .filter(|id| !resolved.contains(id))
                .collect(),
        );
    }
    CascadeResult::Ok(order)
}

const ASCII_ORDER: &[u8] =
    b" _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789abcdefghijklmnopqrstuvwxyz";

fn ascii_primary(unit: u16) -> Option<u16> {
    if !(0x20..=0x7E).contains(&unit) {
        return None;
    }
    let mut character = unit as u8;
    if character.is_ascii_uppercase() {
        character += b'a' - b'A';
    }
    Some(
        ASCII_ORDER
            .iter()
            .position(|candidate| *candidate == character)? as u16,
    )
}

fn ascii_tertiary(unit: u16) -> u8 {
    u8::from((unit as u8).is_ascii_uppercase())
}

/// Supported domain: printable ASCII U+0020..U+007E, with primary and
/// tertiary levels matching Node's en-US ASCII order. Space has the first
/// primary weight and every unit must have one. Identities outside the domain
/// cannot be collated and are rejected.
pub fn collation_supported(value: &Wtf16) -> bool {
    value
        .as_code_units()
        .iter()
        .all(|unit| (0x20..=0x7E).contains(unit))
}

/// Compares two identities inside the supported ASCII domain.
pub fn compare_supported(left: &Wtf16, right: &Wtf16) -> Option<std::cmp::Ordering> {
    (collation_supported(left) && collation_supported(right)).then(|| locale_compare(left, right))
}

fn locale_compare(left: &Wtf16, right: &Wtf16) -> std::cmp::Ordering {
    debug_assert!(collation_supported(left) && collation_supported(right));
    let left_units = left.as_code_units();
    let right_units = right.as_code_units();
    let left_primary: Vec<u16> = left_units
        .iter()
        .map(|unit| ascii_primary(*unit).expect("supported ASCII unit"))
        .collect();
    let right_primary: Vec<u16> = right_units
        .iter()
        .map(|unit| ascii_primary(*unit).expect("supported ASCII unit"))
        .collect();
    left_primary.cmp(&right_primary).then_with(|| {
        let left_tertiary: Vec<u8> = left_units
            .iter()
            .map(|unit| ascii_tertiary(*unit))
            .collect();
        let right_tertiary: Vec<u8> = right_units
            .iter()
            .map(|unit| ascii_tertiary(*unit))
            .collect();
        left_tertiary.cmp(&right_tertiary)
    })
}

#[derive(Clone, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
struct CollationKey {
    primary: Vec<u16>,
    tertiary: Vec<u8>,
}

fn collation_key(value: &Wtf16) -> CollationKey {
    let units = value.as_code_units();
    CollationKey {
        primary: units
            .iter()
            .map(|unit| ascii_primary(*unit).expect("supported ASCII unit"))
            .collect(),
        tertiary: units.iter().map(|unit| ascii_tertiary(*unit)).collect(),
    }
}

pub fn dead_at_from_value(value: &Value) -> Option<DeadAt> {
    dead_at_value(value)
}

pub fn cascade_items_from_value(value: &Value) -> Vec<CascadeItem> {
    match value {
        Value::Array(items) => items
            .iter()
            .filter_map(|item| {
                let fields = entries(item)?;
                Some(CascadeItem {
                    key: text(field(fields, "key"))?,
                    kind: text(field(fields, "kind"))
                        .and_then(|kind| kind.to_utf8().ok())
                        .and_then(|kind| EventKind::parse(&kind)),
                    after: field(fields, "after")
                        .and_then(|after| match after {
                            Value::Array(items) => Some(items),
                            _ => None,
                        })
                        .map(|items| {
                            items
                                .iter()
                                .filter_map(|item| match item {
                                    Value::String(text) => Some(text.clone()),
                                    _ => None,
                                })
                                .collect()
                        })
                        .unwrap_or_default(),
                })
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn dead_at_value(value: &Value) -> Option<DeadAt> {
    let fields = entries(value)?;
    let phase = match text(field(fields, "phase"))?.to_utf8().ok()?.as_str() {
        "night" => AtPhase::Night,
        "day" => AtPhase::Day,
        _ => return None,
    };
    let number = match field(fields, "number") {
        Some(Value::Number(number)) => *number as u32,
        _ => 0,
    };
    Some(DeadAt { phase, number })
}

pub fn state_at(state: &State) -> DeadAt {
    if state
        .string("phase")
        .and_then(|phase| phase.to_utf8().ok())
        .as_deref()
        == Some("day")
    {
        let number = state
            .get("day")
            .and_then(entries)
            .and_then(|day| field(day, "number"))
            .and_then(|value| match value {
                Value::Number(number) => Some(*number as u32),
                _ => None,
            })
            .unwrap_or(0);
        DeadAt {
            phase: AtPhase::Day,
            number,
        }
    } else {
        let number = state
            .get("night")
            .and_then(entries)
            .and_then(|night| field(night, "number"))
            .and_then(|value| match value {
                Value::Number(number) => Some(*number as u32),
                _ => None,
            })
            .unwrap_or(0);
        DeadAt {
            phase: AtPhase::Night,
            number,
        }
    }
}

fn state_effects(state: &State) -> Vec<EffectRecord> {
    state
        .get("effects")
        .and_then(|effects| match effects {
            Value::Array(items) => Some(items),
            _ => None,
        })
        .map(|items| items.iter().filter_map(EffectRecord::from_value).collect())
        .unwrap_or_default()
}

struct PlayerRecord {
    id: Wtf16,
    role_id: String,
    /// The role the player experiences: a Drunk is their shown character.
    effective_role: String,
    alive: bool,
}

fn players(state: &State) -> Vec<PlayerRecord> {
    entries(state.get("players").unwrap_or(&Value::Null))
        .map(|items| {
            items
                .iter()
                .filter_map(|(id, value)| {
                    let fields = entries(value)?;
                    let role_id = text(field(fields, "roleId"))
                        .and_then(|role| role.to_utf8().ok())
                        .unwrap_or_default();
                    let effective_role = if role_id == "drunk" {
                        text(field(fields, "shownRoleId"))
                            .and_then(|role| role.to_utf8().ok())
                            .unwrap_or_else(|| role_id.clone())
                    } else {
                        role_id.clone()
                    };
                    Some(PlayerRecord {
                        id: id.clone(),
                        role_id,
                        effective_role,
                        alive: !matches!(field(fields, "alive"), Some(Value::Bool(false))),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn started(effect: &EffectRecord, at: DeadAt) -> bool {
    effect.cycle().is_none_or(|cycle| cycle <= at.cycle())
}

fn expired(effect: &EffectRecord, at: DeadAt) -> bool {
    effect
        .expires
        .is_some_and(|expires| at.cycle() >= expires.cycle())
}

fn valid_source(effect: &EffectRecord, players: &[PlayerRecord]) -> bool {
    let Some(source) = effect
        .source_id
        .as_ref()
        .and_then(|id| players.iter().find(|player| &player.id == id))
    else {
        return false;
    };
    if source.role_id == "drunk" {
        return false;
    }
    if let Some(minion_id) = crate::tb::model::string(&effect.raw, "minionId") {
        let Some(minion) = players.iter().find(|player| player.id == minion_id) else {
            return false;
        };
        if crate::registry::team_of(&minion.role_id) != Some(crate::registry::Team::Minion) {
            return false;
        }
    }
    if effect.permanent {
        return true;
    }
    if effect.kind == "poison" {
        return source.alive;
    }
    if effect.kind == "drunk" && !source.alive {
        return effect.on_death;
    }
    true
}

fn topological(list: &[EffectRecord]) -> CascadeResult {
    let mut by_target: HashMap<&Wtf16, Vec<&Wtf16>> = HashMap::new();
    for effect in list {
        if let Some(target) = &effect.target_id {
            by_target.entry(target).or_default().push(&effect.id);
        }
    }
    let items: Vec<CascadeItem> = list
        .iter()
        .map(|effect| CascadeItem {
            key: effect.id.clone(),
            kind: Some(EventKind::Impairment),
            after: if effect.permanent && !effect.vigormortis {
                Vec::new()
            } else {
                match &effect.source_id {
                    Some(source) => by_target
                        .get(source)
                        .map(|ids| {
                            ids.iter()
                                .filter(|id| **id != &effect.id)
                                .map(|id| (*id).clone())
                                .collect()
                        })
                        .unwrap_or_default(),
                    None => list
                        .iter()
                        .filter(|other| other.id != effect.id && other.target_id.is_none())
                        .map(|other| other.id.clone())
                        .collect(),
                }
            },
        })
        .collect();
    order_cascade(&items)
}

fn resolve_at(at: DeadAt, candidates: &[EffectRecord], players: &[PlayerRecord]) -> GraphResult {
    let mut impaired: BTreeSet<Wtf16> = players
        .iter()
        .filter(|player| player.role_id == "drunk")
        .map(|player| player.id.clone())
        .collect();
    let list: Vec<EffectRecord> = candidates
        .iter()
        .filter(|effect| {
            effect.impairing()
                && effect.active
                && started(effect, at)
                && !expired(effect, at)
                && valid_source(effect, players)
        })
        .cloned()
        .collect();
    let order = match topological(&list) {
        CascadeResult::Ok(order) => order,
        CascadeResult::Cyclic(keys) => {
            return GraphResult::Cyclic { effect_ids: keys };
        }
        CascadeResult::Unsupported { effect_id } => {
            return GraphResult::Unsupported { effect_id };
        }
    };
    let by_id: HashMap<Wtf16, &EffectRecord> = list
        .iter()
        .map(|effect| (effect.id.clone(), effect))
        .collect();
    let mut active_poison = BTreeSet::new();
    let mut active_drunk = BTreeSet::new();
    for id in order {
        let Some(effect) = by_id.get(&id) else {
            continue;
        };
        let source_id = effect.source_id.clone().unwrap_or_default();
        let on_death_drunk = effect.kind == "drunk" && effect.on_death;
        if impaired.contains(&source_id) && !on_death_drunk && !effect.permanent {
            continue;
        }
        if effect.kind == "poison" {
            active_poison.insert(effect.id.clone());
        } else {
            active_drunk.insert(effect.id.clone());
        }
        if let Some(target) = &effect.target_id {
            impaired.insert(target.clone());
        }
        if let Some(character) = effect
            .character_id
            .as_ref()
            .and_then(|character| character.to_utf8().ok())
        {
            for player in players {
                if player.effective_role == character {
                    impaired.insert(player.id.clone());
                }
            }
        }
    }
    GraphResult::Ok(EffectGraph {
        active_poison: active_poison.into_iter().collect(),
        active_drunk: active_drunk.into_iter().collect(),
        impaired: impaired.into_iter().collect(),
    })
}

fn creation_invalid(
    effects: &[EffectRecord],
    players: &[PlayerRecord],
) -> Result<HashSet<Wtf16>, Vec<Wtf16>> {
    let mut invalid = HashSet::new();
    let mut ordered = effects.to_vec();
    ordered.sort_by(|left, right| {
        left.cycle()
            .cmp(&right.cycle())
            .then_with(|| locale_compare(&left.id, &right.id))
    });
    for effect in ordered {
        let Some(start) = effect.start else {
            continue;
        };
        let earlier: Vec<EffectRecord> = effects
            .iter()
            .filter(|other| {
                other.id != effect.id
                    && !invalid.contains(&other.id)
                    && other
                        .cycle()
                        .is_none_or(|cycle| cycle < effect.cycle().unwrap())
            })
            .cloned()
            .collect();
        if earlier.is_empty() {
            continue;
        }
        match resolve_at(start, &earlier, players) {
            GraphResult::Cyclic { effect_ids } => return Err(effect_ids),
            GraphResult::Unsupported { .. } => {}
            GraphResult::Ok(graph) => {
                let source = effect
                    .source_id
                    .as_ref()
                    .and_then(|id| players.iter().find(|player| &player.id == id));
                if effect.kind == "drunk"
                    && effect.on_death
                    && source.is_some_and(|source| !source.alive)
                {
                    continue;
                }
                if effect
                    .source_id
                    .as_ref()
                    .is_some_and(|source| graph.impaired.contains(source))
                    && !effect.permanent
                {
                    invalid.insert(effect.id.clone());
                }
            }
        }
    }
    Ok(invalid)
}

pub fn effect_graph(state: &State, at: DeadAt) -> GraphResult {
    let effects: Vec<EffectRecord> = state_effects(state)
        .into_iter()
        .filter(EffectRecord::impairing)
        .collect();
    if effects.len() > 1
        && let Some(effect) = effects
            .iter()
            .find(|effect| !collation_supported(&effect.id))
    {
        return GraphResult::Unsupported {
            effect_id: effect.id.clone(),
        };
    }
    let players = players(state);
    let invalid = match creation_invalid(&effects, &players) {
        Ok(invalid) => invalid,
        Err(ids) => return GraphResult::Cyclic { effect_ids: ids },
    };
    let current: Vec<EffectRecord> = effects
        .into_iter()
        .filter(|effect| !invalid.contains(&effect.id))
        .collect();
    let mut probes: Vec<DeadAt> = Vec::new();
    let mut seen = HashSet::new();
    let mut add_probe = |time: Option<DeadAt>| {
        if let Some(time) = time
            && seen.insert((time.phase, time.number))
        {
            probes.push(time);
        }
    };
    add_probe(Some(at));
    for effect in &current {
        add_probe(effect.start);
        add_probe(effect.expires);
    }
    for probe in probes {
        if let GraphResult::Cyclic { effect_ids } = resolve_at(probe, &current, &players) {
            return GraphResult::Cyclic { effect_ids };
        }
    }
    resolve_at(at, &current, &players)
}

/// Adds an effect scoped to a character (`characterId`) rather than a seat.
pub fn add_player_effect(
    state: &mut State,
    kind: &str,
    source_id: &Wtf16,
    target_id: &Wtf16,
    start: DeadAt,
    expires: Option<DeadAt>,
) -> Value {
    use crate::tb::model;
    let id = Wtf16::from_utf8(&format!(
        "eff-{}-{}",
        model::array(state.value(), "effects").len() + 1,
        target_id.to_utf8().unwrap_or_default()
    ));
    let at = |at: DeadAt| {
        model::object(vec![
            (
                "phase",
                model::text_value(match at.phase {
                    AtPhase::Night => "night",
                    AtPhase::Day => "day",
                }),
            ),
            ("number", Value::Number(f64::from(at.number))),
        ])
    };
    let effect = model::object(vec![
        ("id", Value::String(id)),
        ("kind", model::text_value(kind)),
        ("sourceId", Value::String(source_id.clone())),
        ("targetId", Value::String(target_id.clone())),
        ("start", at(start)),
        ("expires", expires.map_or(Value::Null, at)),
        ("active", Value::Bool(true)),
    ]);
    model::with_state_object(state, |root| {
        model::push(root, "effects", effect.clone());
    });
    effect
}

/// Adds a poison with no expiry and the `permanent` marker. The Snake Charmer
/// leaves the new Demon poisoned for the rest of the game.
pub fn add_permanent_poison(
    state: &mut State,
    source_id: &Wtf16,
    target_id: &Wtf16,
    start: DeadAt,
) -> Value {
    use crate::tb::model;
    let mut effect = add_player_effect(state, "poison", source_id, target_id, start, None);
    model::set(&mut effect, "permanent", Value::Bool(true));
    let id = model::string(&effect, "id").unwrap_or_default();
    model::with_state_object(state, |root| {
        if let Some(Value::Array(effects)) = model::field_mut(root, "effects")
            && let Some(stored) = effects
                .iter_mut()
                .find(|stored| model::string(stored, "id").as_ref() == Some(&id))
        {
            model::set(stored, "permanent", Value::Bool(true));
        }
    });
    effect
}

pub fn add_character_effect(
    state: &mut State,
    kind: &str,
    source_id: &Wtf16,
    character_id: &Wtf16,
    start: DeadAt,
    expires: Option<DeadAt>,
) -> Value {
    use crate::tb::model;
    let id = Wtf16::from_utf8(&format!(
        "eff-{}-{}",
        model::array(state.value(), "effects").len() + 1,
        character_id.to_utf8().unwrap_or_default()
    ));
    let at = |at: DeadAt| {
        model::object(vec![
            (
                "phase",
                model::text_value(match at.phase {
                    AtPhase::Night => "night",
                    AtPhase::Day => "day",
                }),
            ),
            ("number", Value::Number(f64::from(at.number))),
        ])
    };
    let effect = model::object(vec![
        ("id", Value::String(id)),
        ("kind", model::text_value(kind)),
        ("sourceId", Value::String(source_id.clone())),
        ("characterId", Value::String(character_id.clone())),
        ("start", at(start)),
        ("expires", expires.map_or(Value::Null, at)),
        ("active", Value::Bool(true)),
    ]);
    model::with_state_object(state, |root| model::push(root, "effects", effect.clone()));
    effect
}

pub fn effect_by_id(state: &State, id: &Wtf16) -> Option<EffectRecord> {
    state_effects(state)
        .into_iter()
        .find(|effect| &effect.id == id)
}

pub fn is_impaired(state: &State, player_id: &Wtf16, at: DeadAt) -> bool {
    is_impaired_with_graph(&effect_graph(state, at), player_id)
}

pub fn is_impaired_with_graph(graph: &GraphResult, player_id: &Wtf16) -> bool {
    match graph {
        GraphResult::Ok(graph) => graph.impaired.contains(player_id),
        GraphResult::Cyclic { .. } | GraphResult::Unsupported { .. } => false,
    }
}

pub fn effect_active(
    state: &State,
    effect: &EffectRecord,
    at: DeadAt,
    graph: &GraphResult,
) -> bool {
    if !effect.active {
        return false;
    }
    if effect.cycle().is_some_and(|cycle| at.cycle() < cycle) {
        return false;
    }
    if expired(effect, at) {
        return false;
    }
    if effect.kind == "role-change" {
        return true;
    }
    let GraphResult::Ok(resolved) = graph else {
        return false;
    };
    if effect.kind == "drunk" {
        return resolved.active_drunk.contains(&effect.id);
    }
    if effect.kind == "poison" {
        return resolved.active_poison.contains(&effect.id);
    }
    let players = players(state);
    let Some(source_id) = &effect.source_id else {
        return false;
    };
    let Some(source) = players.iter().find(|player| &player.id == source_id) else {
        return false;
    };
    if !source.alive && !retained_by_vigormortis(state, source_id) {
        return false;
    }
    !resolved.impaired.contains(source_id)
}

fn retained_by_vigormortis(state: &State, source_id: &Wtf16) -> bool {
    let retained = crate::tb::model::array(state.value(), "deaths")
        .iter()
        .rev()
        .find(|death| crate::tb::model::string(death, "playerId").as_ref() == Some(source_id))
        .is_some_and(crate::tb::death::retains_ability);
    if !retained {
        return false;
    }
    crate::tb::model::ordered(state)
        .into_iter()
        .any(|(id, player)| {
            crate::tb::model::role_of(&player).as_deref() == Some("vigormortis")
                && crate::tb::model::is_alive(state, &id)
        })
}

/// Whether a player is currently mad about a character.
pub fn is_mad_about(state: &State, player_id: &Wtf16, character_id: &Wtf16, at: DeadAt) -> bool {
    active_effects(state, Some("madness"), at)
        .iter()
        .any(|effect| {
            effect.target_id.as_ref() == Some(player_id)
                && effect.character_id.as_ref() == Some(character_id)
        })
}

/// Whether a player carries a permanent poison: a `poison` effect with no
/// expiry and the `permanent` marker (the Snake Charmer's new Demon).
pub fn is_permanently_poisoned(state: &State, player_id: &Wtf16, at: DeadAt) -> bool {
    active_effects(state, Some("poison"), at)
        .iter()
        .any(|effect| {
            effect.target_id.as_ref() == Some(player_id)
                && effect.permanent
                && effect.expires.is_none()
        })
}

/// The Vortox's false-information requirement: a living, unimpaired Vortox is
/// in play, so Townsfolk information must be false.
pub fn information_must_be_false(state: &State) -> bool {
    let at = state_at(state);
    let GraphResult::Ok(graph) = effect_graph(state, at) else {
        return false;
    };
    players(state).iter().any(|player| {
        player.role_id == "vortox" && player.alive && !graph.impaired.contains(&player.id)
    })
}

pub fn active_effects(state: &State, kind: Option<&str>, at: DeadAt) -> Vec<EffectRecord> {
    let graph = effect_graph(state, at);
    active_effects_with_graph(state, kind, at, &graph)
}

pub fn active_effects_with_graph(
    state: &State,
    kind: Option<&str>,
    at: DeadAt,
    graph: &GraphResult,
) -> Vec<EffectRecord> {
    state_effects(state)
        .into_iter()
        .filter(|effect| kind.is_none_or(|kind| effect.kind == kind))
        .filter(|effect| effect_active(state, effect, at, graph))
        .collect()
}

pub fn protection_for(state: &State, target_id: &Wtf16, at: DeadAt) -> Option<EffectRecord> {
    let graph = effect_graph(state, at);
    protection_for_with_graph(state, target_id, at, &graph)
}

pub fn protection_for_with_graph(
    state: &State,
    target_id: &Wtf16,
    at: DeadAt,
    graph: &GraphResult,
) -> Option<EffectRecord> {
    active_effects_with_graph(state, Some("protected"), at, graph)
        .into_iter()
        .find(|effect| effect.target_id.as_ref() == Some(target_id))
}

fn player_role(state: &State, player_id: &Wtf16) -> Option<PlayerRecord> {
    players(state)
        .into_iter()
        .find(|player| &player.id == player_id)
}

pub fn soldier_safe(state: &State, player_id: &Wtf16, at: DeadAt) -> bool {
    soldier_safe_with_graph(state, player_id, &effect_graph(state, at))
}

pub fn soldier_safe_with_graph(state: &State, player_id: &Wtf16, graph: &GraphResult) -> bool {
    player_role(state, player_id).is_some_and(|player| {
        player.role_id == "soldier" && !is_impaired_with_graph(graph, player_id)
    })
}

pub fn mayor_redirects(state: &State, player_id: &Wtf16, at: DeadAt) -> bool {
    mayor_redirects_with_graph(state, player_id, &effect_graph(state, at))
}

pub fn mayor_redirects_with_graph(state: &State, player_id: &Wtf16, graph: &GraphResult) -> bool {
    player_role(state, player_id).is_some_and(|player| {
        player.role_id == "mayor" && !is_impaired_with_graph(graph, player_id)
    })
}

pub fn butler_master(state: &State, player_id: &Wtf16, at: DeadAt) -> Option<Wtf16> {
    let graph = effect_graph(state, at);
    butler_master_with_graph(state, player_id, at, &graph)
}

pub fn butler_master_with_graph(
    state: &State,
    player_id: &Wtf16,
    at: DeadAt,
    graph: &GraphResult,
) -> Option<Wtf16> {
    let player = player_role(state, player_id)?;
    if player.role_id != "butler" || is_impaired_with_graph(graph, player_id) {
        return None;
    }
    active_effects_with_graph(state, Some("butler"), at, graph)
        .into_iter()
        .find(|effect| effect.source_id.as_ref() == Some(player_id))
        .and_then(|effect| effect.target_id)
}

pub fn effect_graph_value(result: &GraphResult) -> Value {
    match result {
        GraphResult::Ok(graph) => Value::Object(vec![
            (Wtf16::from_utf8("ok"), Value::Bool(true)),
            (
                Wtf16::from_utf8("activePoison"),
                strings_value(&graph.active_poison),
            ),
            (
                Wtf16::from_utf8("activeDrunk"),
                strings_value(&graph.active_drunk),
            ),
            (Wtf16::from_utf8("impaired"), strings_value(&graph.impaired)),
        ]),
        GraphResult::Cyclic { effect_ids } => Value::Object(vec![
            (Wtf16::from_utf8("ok"), Value::Bool(false)),
            (
                Wtf16::from_utf8("errorCode"),
                Value::String(Wtf16::from_utf8(CYCLIC_EFFECT_DEPENDENCY)),
            ),
            (Wtf16::from_utf8("effectIds"), strings_value(effect_ids)),
        ]),
        GraphResult::Unsupported { effect_id } => Value::Object(vec![
            (Wtf16::from_utf8("ok"), Value::Bool(false)),
            (
                Wtf16::from_utf8("errorCode"),
                Value::String(Wtf16::from_utf8(UNSUPPORTED_EFFECT_IDENTITY)),
            ),
            (
                Wtf16::from_utf8("effectIds"),
                strings_value(std::slice::from_ref(effect_id)),
            ),
        ]),
    }
}

pub fn cascade_value(result: &CascadeResult) -> Value {
    match result {
        CascadeResult::Ok(order) => Value::Object(vec![
            (Wtf16::from_utf8("ok"), Value::Bool(true)),
            (Wtf16::from_utf8("order"), strings_value(order)),
        ]),
        CascadeResult::Cyclic(keys) => Value::Object(vec![
            (Wtf16::from_utf8("ok"), Value::Bool(false)),
            (
                Wtf16::from_utf8("errorCode"),
                Value::String(Wtf16::from_utf8(CYCLIC_CASCADE)),
            ),
            (Wtf16::from_utf8("keys"), strings_value(keys)),
        ]),
        CascadeResult::Unsupported { effect_id } => Value::Object(vec![
            (Wtf16::from_utf8("ok"), Value::Bool(false)),
            (
                Wtf16::from_utf8("errorCode"),
                Value::String(Wtf16::from_utf8(UNSUPPORTED_EFFECT_IDENTITY)),
            ),
            (
                Wtf16::from_utf8("keys"),
                strings_value(std::slice::from_ref(effect_id)),
            ),
        ]),
    }
}

fn strings_value(values: &[Wtf16]) -> Value {
    Value::Array(values.iter().cloned().map(Value::String).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(text: &str) -> Wtf16 {
        Wtf16::from_utf8(text)
    }

    fn state(effects: &str) -> State {
        State::parse(&format!(
            r#"{{"v":4,"phase":"night","night":{{"number":2}},"players":{{"1":{{"id":"1","roleId":"poisoner","alive":true}},"2":{{"id":"2","roleId":"imp","alive":true}},"3":{{"id":"3","roleId":"chef","alive":true}},"4":{{"id":"4","roleId":"soldier","alive":true}}}},"order":["1","2","3","4"],"effects":{effects}}}"#
        ))
        .unwrap()
    }

    fn at(phase: AtPhase, number: u32) -> DeadAt {
        DeadAt { phase, number }
    }

    #[test]
    fn effect_records_roundtrip_legacy_bytes() {
        let value = Value::parse(
            r#"{"id":"e1","kind":"poison","sourceId":"1","targetId":"3","start":{"phase":"night","number":1},"active":true,"unknown":{"10":1,"2":2},"note":"a\ud800"}"#,
        )
        .unwrap();
        let effect = EffectRecord::from_value(&value).unwrap();
        assert_eq!(effect.to_value().to_wire(), value.to_wire());
    }

    #[test]
    fn character_effects_round_trip_their_scope() {
        let value = Value::parse(
            r#"{"id":"p","kind":"drunk","sourceId":"1","characterId":"chef","start":{"phase":"night","number":1},"expires":{"phase":"day","number":2},"active":true}"#,
        )
        .unwrap();
        let effect = EffectRecord::from_value(&value).unwrap();
        assert_eq!(effect.character_id, Some(w("chef")));
        assert_eq!(effect.target_id, None);
        assert_eq!(effect.to_value().to_wire(), value.to_wire());

        let malformed = Value::parse(
            r#"{"id":"m","kind":"drunk","sourceId":"1","characterId":7,"active":true}"#,
        )
        .unwrap();
        assert_eq!(
            EffectRecord::from_value(&malformed).unwrap().character_id,
            None,
            "a non-string character scope is ignored, not an identity"
        );
    }

    #[test]
    fn madness_records_round_trip_and_detect_the_character() {
        let value = Value::parse(
            r#"{"id":"mad","kind":"madness","sourceId":"1","targetId":"3","characterId":"chef","day":2,"start":{"phase":"night","number":2},"active":true}"#,
        )
        .unwrap();
        let effect = EffectRecord::from_value(&value).unwrap();
        assert_eq!(effect.character_id, Some(w("chef")));
        assert_eq!(effect.day, Some(2));
        assert_eq!(effect.to_value().to_wire(), value.to_wire());

        let state = state(
            r#"[{"id":"mad","kind":"madness","sourceId":"1","targetId":"3","characterId":"chef","day":2,"start":{"phase":"night","number":2},"active":true}]"#,
        );
        assert!(is_mad_about(
            &state,
            &w("3"),
            &w("chef"),
            at(AtPhase::Night, 2)
        ));
        assert!(!is_mad_about(
            &state,
            &w("3"),
            &w("imp"),
            at(AtPhase::Night, 2)
        ));
        assert!(!is_mad_about(
            &state,
            &w("2"),
            &w("chef"),
            at(AtPhase::Night, 2)
        ));
    }

    #[test]
    fn a_permanent_poison_has_no_expiry_and_survives_its_source() {
        let state = state(
            r#"[{"id":"snake","kind":"poison","sourceId":"1","targetId":"3","start":{"phase":"night","number":1},"permanent":true,"active":true},{"id":"suppress","kind":"poison","sourceId":"2","targetId":"1","start":{"phase":"night","number":1},"active":true},{"id":"dated","kind":"poison","sourceId":"1","targetId":"4","start":{"phase":"night","number":1},"expires":{"phase":"night","number":3},"permanent":true,"active":true}]"#,
        );
        assert!(is_permanently_poisoned(
            &state,
            &w("3"),
            at(AtPhase::Night, 2)
        ));
        assert!(
            !is_permanently_poisoned(&state, &w("4"), at(AtPhase::Night, 2)),
            "a permanent marker does not remove the expiry"
        );

        let mut created = self::state("[]");
        let effect = add_permanent_poison(&mut created, &w("1"), &w("3"), at(AtPhase::Night, 2));
        let id = crate::tb::model::string(&effect, "id").unwrap();
        let stored = effect_by_id(&created, &id).unwrap();
        assert!(stored.permanent);
        assert!(stored.expires.is_none());
        assert!(is_permanently_poisoned(
            &created,
            &w("3"),
            at(AtPhase::Night, 2)
        ));
    }

    #[test]
    fn a_living_unimpaired_vortox_forces_false_information() {
        let state = State::parse(
            r#"{"v":4,"phase":"day","day":{"number":2},"players":{"1":{"id":"1","roleId":"vortox","alive":true},"2":{"id":"2","roleId":"poisoner","alive":true}},"order":["1","2"],"effects":[]}"#,
        )
        .unwrap();
        assert!(information_must_be_false(&state));

        let impaired = State::parse(
            r#"{"v":4,"phase":"day","day":{"number":2},"players":{"1":{"id":"1","roleId":"vortox","alive":true},"2":{"id":"2","roleId":"poisoner","alive":true}},"order":["1","2"],"effects":[{"id":"p","kind":"poison","sourceId":"2","targetId":"1","start":{"phase":"night","number":1},"active":true}]}"#,
        )
        .unwrap();
        assert!(
            !information_must_be_false(&impaired),
            "an impaired Vortox says nothing"
        );

        let dead = State::parse(
            r#"{"v":4,"phase":"day","day":{"number":2},"players":{"1":{"id":"1","roleId":"vortox","alive":false},"2":{"id":"2","roleId":"poisoner","alive":true}},"order":["1","2"],"effects":[]}"#,
        )
        .unwrap();
        assert!(!information_must_be_false(&dead));
    }

    #[test]
    fn add_character_effect_writes_the_scope_and_lifetime() {
        let mut state = state("[]");
        let value = add_character_effect(
            &mut state,
            "drunk",
            &w("1"),
            &w("chef"),
            at(AtPhase::Night, 2),
            Some(at(AtPhase::Day, 3)),
        );
        let id = crate::tb::model::string(&value, "id").unwrap();
        let stored = effect_by_id(&state, &id).unwrap();
        assert_eq!(stored.kind, "drunk");
        assert_eq!(stored.character_id, Some(w("chef")));
        assert_eq!(stored.start, Some(at(AtPhase::Night, 2)));
        assert_eq!(stored.expires, Some(at(AtPhase::Day, 3)));
        assert!(stored.active);
    }

    #[test]
    fn effect_records_require_a_non_empty_string_identity() {
        for value in [
            r#"{"kind":"poison"}"#,
            r#"{"id":7,"kind":"poison"}"#,
            r#"{"id":"","kind":"poison"}"#,
        ] {
            assert!(
                EffectRecord::from_value(&Value::parse(value).unwrap()).is_none(),
                "{value}"
            );
        }
    }

    #[test]
    fn a_later_poison_suspends_an_earlier_effect() {
        let state = state(
            r#"[{"id":"e1","kind":"poison","sourceId":"1","targetId":"3","start":{"phase":"night","number":1},"active":true},{"id":"e2","kind":"poison","sourceId":"2","targetId":"1","start":{"phase":"night","number":1},"active":true}]"#,
        );
        let graph = effect_graph(&state, at(AtPhase::Night, 2));
        assert_eq!(
            graph,
            GraphResult::Ok(EffectGraph {
                active_poison: vec![w("e2")],
                active_drunk: Vec::new(),
                impaired: vec![w("1")],
            })
        );
    }

    #[test]
    fn future_expired_permanent_and_on_death_effects_are_distinct() {
        let state = state(
            r#"[{"id":"future","kind":"poison","sourceId":"1","targetId":"3","start":{"phase":"night","number":3},"active":true},{"id":"expired","kind":"poison","sourceId":"1","targetId":"3","start":{"phase":"night","number":1},"expires":{"phase":"night","number":2},"active":true},{"id":"permanent","kind":"poison","sourceId":"1","targetId":"4","start":{"phase":"night","number":1},"permanent":true,"active":true},{"id":"death","kind":"drunk","sourceId":"2","targetId":"3","start":{"phase":"night","number":1},"onDeath":true,"active":true}]"#,
        );
        let graph = effect_graph(&state, at(AtPhase::Night, 2));
        let GraphResult::Ok(graph) = graph else {
            panic!("expected graph");
        };
        assert!(graph.active_poison.contains(&w("permanent")));
        assert!(!graph.active_poison.contains(&w("future")));
        assert!(!graph.active_poison.contains(&w("expired")));
        assert!(graph.active_drunk.contains(&w("death")));
    }

    #[test]
    fn a_permanent_effect_ignores_source_impairment() {
        let state = state(
            r#"[{"id":"suspend","kind":"poison","sourceId":"2","targetId":"1","start":{"phase":"night","number":1},"active":true},{"id":"permanent","kind":"poison","sourceId":"1","targetId":"4","start":{"phase":"night","number":1},"permanent":true,"active":true}]"#,
        );
        let GraphResult::Ok(graph) = effect_graph(&state, at(AtPhase::Night, 2)) else {
            panic!("expected graph");
        };
        assert!(graph.active_poison.contains(&w("permanent")));
        assert!(graph.active_poison.contains(&w("suspend")));
    }

    #[test]
    fn missing_start_effects_are_earlier_history() {
        let state = state(
            r#"[{"id":"origin","kind":"poison","sourceId":"2","targetId":"1","expires":{"phase":"night","number":3},"active":true},{"id":"later","kind":"poison","sourceId":"1","targetId":"3","start":{"phase":"night","number":2},"active":true}]"#,
        );
        let GraphResult::Ok(graph) = effect_graph(&state, at(AtPhase::Night, 4)) else {
            panic!("expected graph");
        };
        assert!(graph.active_poison.is_empty());
        assert!(graph.impaired.is_empty());
    }

    #[test]
    fn a_cycle_returns_sorted_effect_ids() {
        let state = state(
            r#"[{"id":"a","kind":"poison","sourceId":"1","targetId":"2","start":{"phase":"night","number":1},"active":true},{"id":"b","kind":"poison","sourceId":"2","targetId":"1","start":{"phase":"night","number":1},"active":true}]"#,
        );
        assert_eq!(
            effect_graph(&state, at(AtPhase::Night, 2)),
            GraphResult::Cyclic {
                effect_ids: vec![w("a"), w("b")],
            }
        );
    }

    #[test]
    fn deferred_vigormortis_retention_is_explicit() {
        let value = Value::parse(
            r#"{"id":"v","kind":"madness","sourceId":"1","targetId":"3","start":{"phase":"night","number":1},"active":true,"vigormortis":true}"#,
        )
        .unwrap();
        let effect = EffectRecord::from_value(&value).unwrap();
        assert_eq!(
            deferred_effect_semantics(&effect),
            Some(DEFERRED_VIGORMORTIS_RETENTION)
        );
    }

    #[test]
    fn escaped_and_surrogate_identities_do_not_collide() {
        let lone = Wtf16::from_code_units(vec![0x65, 0xD800]);
        let literal = Wtf16::from_utf8("e\\uD800");
        assert_ne!(lone, literal);
        let value = Value::Object(vec![
            (Wtf16::from_utf8("id"), Value::String(literal.clone())),
            (
                Wtf16::from_utf8("kind"),
                Value::String(Wtf16::from_utf8("poison")),
            ),
        ]);
        let effect = EffectRecord::from_value(&value).unwrap();
        assert_eq!(effect.id, literal);
        assert_eq!(effect.to_value().to_wire(), value.to_wire());
        let lone_value = Value::Object(vec![
            (Wtf16::from_utf8("id"), Value::String(lone.clone())),
            (
                Wtf16::from_utf8("kind"),
                Value::String(Wtf16::from_utf8("poison")),
            ),
        ]);
        let lone_effect = EffectRecord::from_value(&lone_value).unwrap();
        assert_eq!(lone_effect.id, lone);
        assert_ne!(lone_effect.id, literal);
        assert_eq!(lone_effect.to_value().to_wire(), lone_value.to_wire());
        let supplementary = Wtf16::from_utf8("e😀");
        assert_eq!(supplementary.as_code_units().len(), 3);
        assert_eq!(
            Wtf16::from_code_units(supplementary.as_code_units().to_vec()),
            supplementary
        );
    }

    #[test]
    fn ascii_collation_is_pinned_and_outside_domain_fails_closed() {
        assert!(collation_supported(&w("a!.")));
        assert!(collation_supported(&w("~")));
        for outside in ["à", "á", "a\u{300}", "a\u{301}", "é", "Ω", "😀", "\u{7f}"] {
            assert!(!collation_supported(&w(outside)), "{outside}");
        }
        let alphabet = w(" _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789abcdefghijklmnopqrstuvwxyz");
        assert_eq!(alphabet.as_code_units().len(), 69);
        let mut keys = [w("a"), w("A"), w("a!"), w("a."), w("Ab"), w("ac")];
        keys.sort_by(locale_compare);
        assert_eq!(keys, [w("a"), w("A"), w("a!"), w("a."), w("Ab"), w("ac")]);
        assert_eq!(locale_compare(&w("Ab"), &w("ac")), std::cmp::Ordering::Less);
        assert_eq!(locale_compare(&w("a!"), &w("a.")), std::cmp::Ordering::Less);
        assert_eq!(locale_compare(&w("a"), &w("A")), std::cmp::Ordering::Less);
        let unsupported = vec![
            CascadeItem {
                key: w("à"),
                kind: None,
                after: Vec::new(),
            },
            CascadeItem {
                key: w("á"),
                kind: None,
                after: Vec::new(),
            },
        ];
        assert_eq!(
            order_cascade(&unsupported),
            CascadeResult::Unsupported { effect_id: w("à") }
        );
        let combining = vec![
            CascadeItem {
                key: w("a\u{300}"),
                kind: None,
                after: Vec::new(),
            },
            CascadeItem {
                key: w("a\u{301}"),
                kind: None,
                after: Vec::new(),
            },
        ];
        assert_eq!(
            order_cascade(&combining),
            CascadeResult::Unsupported {
                effect_id: w("a\u{300}")
            }
        );
    }

    #[test]
    fn cascade_order_and_cycle_match_the_shared_priorities() {
        let items = vec![
            CascadeItem {
                key: w("win"),
                kind: Some(EventKind::Win),
                after: Vec::new(),
            },
            CascadeItem {
                key: w("death"),
                kind: Some(EventKind::Death),
                after: Vec::new(),
            },
            CascadeItem {
                key: w("wake"),
                kind: Some(EventKind::OnDeath),
                after: vec![w("death")],
            },
            CascadeItem {
                key: w("z"),
                kind: Some(EventKind::Delayed),
                after: Vec::new(),
            },
            CascadeItem {
                key: w("a"),
                kind: Some(EventKind::Delayed),
                after: Vec::new(),
            },
        ];
        assert_eq!(
            order_cascade(&items),
            CascadeResult::Ok(vec![w("death"), w("wake"), w("a"), w("z"), w("win")])
        );
        let cycle = vec![
            CascadeItem {
                key: w("a"),
                kind: None,
                after: vec![w("b")],
            },
            CascadeItem {
                key: w("b"),
                kind: None,
                after: vec![w("a")],
            },
        ];
        assert_eq!(
            order_cascade(&cycle),
            CascadeResult::Cyclic(vec![w("a"), w("b")])
        );
    }

    #[test]
    fn a_long_cascade_chain_keeps_the_dependency_order() {
        let mut items: Vec<CascadeItem> = (0..1000)
            .map(|index| CascadeItem {
                key: w(&format!("e{index}")),
                kind: Some(if index % 3 == 0 {
                    EventKind::Death
                } else {
                    EventKind::Delayed
                }),
                after: if index == 0 {
                    Vec::new()
                } else {
                    vec![w(&format!("e{}", index - 1))]
                },
            })
            .collect();
        items.reverse();
        let CascadeResult::Ok(order) = order_cascade(&items) else {
            panic!("expected a resolved cascade");
        };
        let expected: Vec<Wtf16> = (0..1000).map(|index| w(&format!("e{index}"))).collect();
        assert_eq!(order, expected);
    }

    #[test]
    fn a_large_ready_set_uses_the_priority_then_collation_order() {
        let items: Vec<CascadeItem> = (0..500)
            .map(|index| CascadeItem {
                key: w(&format!("k{index}")),
                kind: Some(match index % 4 {
                    0 => EventKind::Win,
                    1 => EventKind::Delayed,
                    2 => EventKind::Death,
                    _ => EventKind::OnDeath,
                }),
                after: Vec::new(),
            })
            .collect();
        let CascadeResult::Ok(order) = order_cascade(&items) else {
            panic!("expected a resolved cascade");
        };
        let priority = |id: &Wtf16| {
            items
                .iter()
                .find(|item| &item.key == id)
                .and_then(|item| item.kind)
                .map_or(u32::MAX, EventKind::priority)
        };
        let mut expected: Vec<Wtf16> = items.iter().map(|item| item.key.clone()).collect();
        expected.sort_by(|left, right| {
            priority(left)
                .cmp(&priority(right))
                .then_with(|| locale_compare(left, right))
        });
        assert_eq!(order, expected);
    }

    #[test]
    fn protection_is_shared_and_suspended_with_its_source() {
        let state = state(
            r#"[{"id":"guard","kind":"protected","sourceId":"1","targetId":"3","start":{"phase":"night","number":1},"active":true},{"id":"poison","kind":"poison","sourceId":"2","targetId":"1","start":{"phase":"night","number":1},"active":true}]"#,
        );
        assert!(protection_for(&state, &w("3"), at(AtPhase::Night, 2)).is_none());
        assert!(soldier_safe(&state, &w("4"), at(AtPhase::Night, 2)));
    }

    #[test]
    fn predicate_identity_boundaries_preserve_lone_surrogates() {
        let state = State::parse(
            r#"{"v":4,"phase":"night","night":{"number":2},"players":{"p\ud800":{"id":"p\ud800","roleId":"poisoner","alive":true},"s\ud800":{"id":"s\ud800","roleId":"soldier","alive":true},"m\ud800":{"id":"m\ud800","roleId":"mayor","alive":true},"b\ud800":{"id":"b\ud800","roleId":"butler","alive":true},"t\ud800":{"id":"t\ud800","roleId":"chef","alive":true}},"order":["p\ud800","s\ud800","m\ud800","b\ud800","t\ud800"],"effects":[{"id":"protect","kind":"protected","sourceId":"p\ud800","targetId":"t\ud800","start":{"phase":"night","number":1},"active":true},{"id":"butler","kind":"butler","sourceId":"b\ud800","targetId":"m\ud800","start":{"phase":"night","number":1},"active":true},{"id":"poison","kind":"poison","sourceId":"p\ud800","targetId":"s\ud800","start":{"phase":"night","number":1},"active":true}]}"#,
        )
        .unwrap();
        let lone = |prefix: &str| {
            let mut units: Vec<u16> = prefix.encode_utf16().collect();
            units.push(0xD800);
            Wtf16::from_code_units(units)
        };
        let target = lone("t");
        let soldier = lone("s");
        let mayor = lone("m");
        let butler = lone("b");
        assert_eq!(
            protection_for(&state, &target, at(AtPhase::Night, 2))
                .map(|effect| effect.id)
                .as_ref(),
            Some(&w("protect"))
        );
        assert!(is_impaired(&state, &soldier, at(AtPhase::Night, 2)));
        assert!(!soldier_safe(&state, &soldier, at(AtPhase::Night, 2)));
        assert!(mayor_redirects(&state, &mayor, at(AtPhase::Night, 2)));
        assert_eq!(
            butler_master(&state, &butler, at(AtPhase::Night, 2)),
            Some(mayor.clone())
        );

        let lone_effect = Wtf16::from_code_units(vec![0x65, 0xD800]);
        let single = State::parse(
            r#"{"v":4,"phase":"night","night":{"number":2},"players":{"1":{"id":"1","roleId":"poisoner","alive":true}},"order":["1"],"effects":[{"id":"e\ud800","kind":"poison","sourceId":"1","targetId":"1","start":{"phase":"night","number":1},"active":true}]}"#,
        )
        .unwrap();
        let effect = effect_by_id(&single, &lone_effect).unwrap();
        let graph = effect_graph(&single, at(AtPhase::Night, 2));
        assert!(effect_active(
            &single,
            &effect,
            at(AtPhase::Night, 2),
            &graph
        ));
        assert!(!collation_supported(&lone_effect));
    }

    #[test]
    fn invariants_reject_duplicate_effects_and_missing_references() {
        let state = state(
            r#"[{"id":"same","kind":"poison","sourceId":"missing","targetId":"3","start":{"phase":"night","number":1},"active":true},{"id":"same","kind":"drunk","sourceId":"1","targetId":"missing","start":{"phase":"night","number":1},"active":true}]"#,
        );
        let errors = crate::invariants::check_invariants(&state);
        let text: Vec<String> = errors
            .iter()
            .map(|error| error.to_utf8().unwrap_or_default())
            .collect();
        assert!(text.iter().any(|error| error.contains("Повтор эффекта")));
        assert!(text.iter().any(|error| error.contains("Источник эффекта")));
        assert!(text.iter().any(|error| error.contains("Цель эффекта")));
    }

    #[test]
    fn post_command_rejects_a_cyclic_draft() {
        let state = state(
            r#"[{"id":"a","kind":"poison","sourceId":"1","targetId":"2","start":{"phase":"night","number":1},"active":true},{"id":"b","kind":"poison","sourceId":"2","targetId":"1","start":{"phase":"night","number":1},"active":true}]"#,
        );
        let failure = crate::lifecycle::post_command(&state).unwrap_err();
        assert_eq!(failure.error_code, CYCLIC_EFFECT_DEPENDENCY);
        assert_eq!(failure.reason, crate::lifecycle::CYCLE_REASON);
        assert_eq!(failure.errors, vec![w("a"), w("b")]);
    }
}
