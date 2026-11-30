//! Structural state invariants mirroring the TypeScript oracle.

use std::collections::HashSet;

use grimoria_wire::{Value, Wtf16};

use crate::state::{State, entries, field};

const SUPPORTED_ROLE_IDS: [&str; 72] = [
    "washerwoman",
    "librarian",
    "investigator",
    "chef",
    "empath",
    "fortuneteller",
    "undertaker",
    "monk",
    "ravenkeeper",
    "virgin",
    "slayer",
    "soldier",
    "mayor",
    "butler",
    "drunk",
    "recluse",
    "saint",
    "poisoner",
    "spy",
    "scarletwoman",
    "baron",
    "imp",
    "chambermaid",
    "courtier",
    "exorcist",
    "fool",
    "gambler",
    "gossip",
    "grandmother",
    "innkeeper",
    "minstrel",
    "pacifist",
    "professor",
    "sailor",
    "tealady",
    "goon",
    "lunatic",
    "moonchild",
    "tinker",
    "assassin",
    "devilsadvocate",
    "godfather",
    "mastermind",
    "po",
    "pukka",
    "shabaloth",
    "zombuul",
    "artist",
    "clockmaker",
    "dreamer",
    "flowergirl",
    "juggler",
    "mathematician",
    "oracle",
    "philosopher",
    "sage",
    "savant",
    "seamstress",
    "snakecharmer",
    "towncrier",
    "barber",
    "klutz",
    "mutant",
    "sweetheart",
    "cerenovus",
    "eviltwin",
    "pithag",
    "witch",
    "fanggu",
    "nodashii",
    "vigormortis",
    "vortox",
];

fn field_units(value: Option<&Value>) -> Option<Wtf16> {
    match value {
        Some(Value::String(text)) => Some(text.clone()),
        _ => None,
    }
}

fn append_id(prefix: &str, id: &Wtf16) -> Wtf16 {
    let mut text = Wtf16::from_utf8(prefix);
    for unit in id.as_code_units() {
        text.push_unit(*unit);
    }
    text
}

fn array(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Array(items)) => items,
        _ => &[],
    }
}

fn string_units(value: Option<&Value>) -> Vec<Wtf16> {
    array(value)
        .iter()
        .filter_map(|item| match item {
            Value::String(text) => Some(text.clone()),
            _ => None,
        })
        .collect()
}

pub fn check_invariants(state: &State) -> Vec<Wtf16> {
    let mut errors = Vec::new();
    let players = state.get("players").and_then(entries).unwrap_or(&[]);
    let player_ids: HashSet<Wtf16> = players.iter().map(|(id, _)| id.clone()).collect();
    let order = string_units(state.get("order"));
    let script_roles = state
        .get("script")
        .and_then(entries)
        .and_then(|script| field(script, "roles"))
        .map(|roles| string_units(Some(roles)))
        .unwrap_or_default();

    let phase = field_units(state.get("phase"));
    if !matches!(
        phase
            .as_ref()
            .and_then(|phase| phase.to_utf8().ok())
            .as_deref(),
        Some("setup" | "deal" | "seat" | "night" | "day" | "over")
    ) {
        errors.push(append_id(
            "Неизвестная фаза: ",
            phase.as_ref().unwrap_or(&Wtf16::default()),
        ));
    }
    if order.iter().collect::<HashSet<_>>().len() != order.len() {
        errors.push(Wtf16::from_utf8("Порядок мест содержит повторы."));
    }
    for id in &order {
        if !player_ids.contains(id) {
            errors.push(append_id("Место без игрока: ", id));
        }
    }
    if player_ids.len() != order.len() {
        errors.push(Wtf16::from_utf8("Игроки не совпадают с порядком мест."));
    }
    for (id, player) in players {
        let Some(fields) = entries(player) else {
            errors.push(append_id("Некорректный игрок: ", id));
            continue;
        };
        if field_units(field(fields, "id")).as_ref() != Some(id) {
            errors.push(append_id("Некорректный игрок: ", id));
        }
        if let Some(role) = field_units(field(fields, "roleId"))
            && !script_roles.contains(&role)
        {
            errors.push(append_id("Роль вне сценария: ", id));
        }
        if let Some(shown) = field_units(field(fields, "shownRoleId"))
            && !SUPPORTED_ROLE_IDS
                .iter()
                .any(|role| Wtf16::from_utf8(role) == shown)
        {
            errors.push(append_id("Показанная роль неизвестна: ", id));
        }
        if let Some(master) = field_units(field(fields, "butlerMasterId"))
            && !player_ids.contains(&master)
        {
            errors.push(append_id("Мастер Дворецкого не найден: ", id));
        }
    }

    let mut effect_ids = HashSet::new();
    for effect in array(state.get("effects")) {
        let fields = entries(effect).unwrap_or(&[]);
        let Some(id) = field_units(field(fields, "id")) else {
            errors.push(Wtf16::from_utf8("Эффект без id."));
            continue;
        };
        if !effect_ids.insert(id.clone()) {
            errors.push(append_id("Повтор эффекта: ", &id));
        }
        if let Some(source) = field_units(field(fields, "sourceId"))
            && !player_ids.contains(&source)
        {
            errors.push(append_id("Источник эффекта не найден: ", &id));
        }
        if let Some(target) = field_units(field(fields, "targetId"))
            && !player_ids.contains(&target)
        {
            errors.push(append_id("Цель эффекта не найдена: ", &id));
        }
    }
    for death in array(state.get("deaths")) {
        if !field_units(field(entries(death).unwrap_or(&[]), "playerId"))
            .is_some_and(|id| player_ids.contains(&id))
        {
            errors.push(Wtf16::from_utf8("Смерть без игрока."));
        }
    }
    for execution in array(state.get("executions")) {
        if !field_units(field(entries(execution).unwrap_or(&[]), "playerId"))
            .is_some_and(|id| player_ids.contains(&id))
        {
            errors.push(Wtf16::from_utf8("Казнь без игрока."));
        }
    }
    if let Some(day) = state.get("day").and_then(entries) {
        for nomination in array(field(day, "nominations")) {
            let fields = entries(nomination).unwrap_or(&[]);
            let nominator = field_units(field(fields, "nominatorId"));
            let nominee = field_units(field(fields, "nomineeId"));
            if !nominator.is_some_and(|id| player_ids.contains(&id))
                || !nominee.is_some_and(|id| player_ids.contains(&id))
            {
                errors.push(Wtf16::from_utf8(
                    "Номинация ссылается на отсутствующего игрока.",
                ));
            }
        }
        for death in array(field(day, "morning")) {
            if !field_units(field(entries(death).unwrap_or(&[]), "playerId"))
                .is_some_and(|id| player_ids.contains(&id))
            {
                errors.push(Wtf16::from_utf8("Утренняя смерть без игрока."));
            }
        }
        if let Some(execution) = field(day, "execution").and_then(entries)
            && !field_units(field(execution, "playerId")).is_some_and(|id| player_ids.contains(&id))
        {
            errors.push(Wtf16::from_utf8("Казнь без игрока."));
        }
    }
    if let Some(setup) = state.get("setup").and_then(entries) {
        let missing = [
            "grandmotherId",
            "evilTwinGoodPlayerId",
            "evilTwinPlayerId",
            "herringId",
        ]
        .iter()
        .any(|name| {
            field_units(field(setup, name))
                .is_some_and(|reference| !player_ids.contains(&reference))
        });
        if missing {
            errors.push(Wtf16::from_utf8("Ссылка настройки не найдена."));
        }
    }
    if let Some(mastermind) = state.get("mastermind").and_then(entries)
        && let Some(player_id) = field_units(field(mastermind, "playerId"))
        && !player_ids.contains(&player_id)
    {
        errors.push(Wtf16::from_utf8("Кукловод не найден."));
    }

    let mut keys = HashSet::new();
    for step in array(
        state
            .get("night")
            .and_then(entries)
            .and_then(|night| field(night, "queue")),
    ) {
        let fields = entries(step).unwrap_or(&[]);
        let Some(key) = field_units(field(fields, "key")) else {
            errors.push(Wtf16::from_utf8("Ночной шаг без ключа."));
            continue;
        };
        if !keys.insert(key.clone()) {
            errors.push(append_id("Повтор ночного шага: ", &key));
        }
        if let Some(actor) = field_units(field(fields, "actorId"))
            && !player_ids.contains(&actor)
        {
            errors.push(append_id("Ночной актёр не найден: ", &actor));
        }
    }

    if state
        .get("winner")
        .is_some_and(|winner| !matches!(winner, Value::Null))
        && phase
            .as_ref()
            .and_then(|phase| phase.to_utf8().ok())
            .as_deref()
            != Some("over")
    {
        errors.push(Wtf16::from_utf8("Победитель объявлен вне фазы завершения."));
    }
    {
        let queue = array(
            state
                .get("night")
                .and_then(entries)
                .and_then(|night| field(night, "queue")),
        );
        let pending_heir = queue.iter().any(|step| {
            field(entries(step).unwrap_or(&[]), "pending")
                .and_then(entries)
                .and_then(|pending| field_units(field(pending, "kind")))
                .is_some_and(|kind| kind.to_utf8().ok().as_deref() == Some("demon-inheritance"))
        });
        if pending_heir
            && state
                .get("winner")
                .is_some_and(|winner| !matches!(winner, Value::Null))
        {
            errors.push(Wtf16::from_utf8(
                "Победитель объявлен до выбора наследника Демона.",
            ));
        }
    }
    if let Some(day) = state.get("day").and_then(entries)
        && let Some(active) = field_units(field(day, "activeNominationId"))
    {
        let found = array(field(day, "nominations")).iter().any(|nomination| {
            field_units(field(entries(nomination).unwrap_or(&[]), "id")).as_ref() == Some(&active)
        });
        if !found {
            errors.push(Wtf16::from_utf8("Активная номинация не найдена."));
        }
    }
    errors
}
