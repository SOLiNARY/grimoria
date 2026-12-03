//! Setup and catalog helpers ported from the TypeScript rule modules.
//!
//! Every entry mirrors one exported function or constant from
//! `src/core/model/rules.ts`, `presets.ts`, `night-order.ts`, `support.ts`,
//! `scripts.ts`, `src/core/engine/host-choice.ts`, `commands.ts` and `sv.ts`.
//! The dispatcher is state-independent: the caller passes plain arguments and
//! the function returns a value, so the WASM surface needs no session handle.
//!
//! Random helpers never use an ambient generator. `randomBag`, `swapBagRole`
//! and `swapCandidates` take the exact `rng` stream the TypeScript oracle
//! consumed, which keeps the fixture and the port byte-identical.
//!
//! Argument names carried in `args`:
//!
//! | catalog | args |
//! | --- | --- |
//! | `isBmrScript` / `isSnvScript` / `isManualScript` | `script` |
//! | `isMixedEdition` | `roles` (optional) |
//! | `orderedScriptRoles` | `roles`, `night` |
//! | `requiredBluffs` | `count` |
//! | `bluffCandidates` | `pool`, `roles`, optional `drunkShownId`, `recipient` |
//! | `swapCandidates` | `count`, `roles`, `pool`, `from`, optional `godfatherOutsider` |
//! | `swapBagRole` | `bag`, `from`, `to`, `pool`, `rng` |
//! | `deriveBagExtras` | `count`, `roles`, optional `pool` |
//! | `presetBag` / `officialPreset` | `scriptId`, `count`, optional `variant` |
//! | `bagMechanics` | `roles` (optional) |
//! | `randomBag` | `count`, `rng`, optional `pool`, optional `options` |
//! | `scriptSupport` | `roles` |
//! | `roleSupportEntries` | `roles` (optional) |
//! | `legalRegistrations` | `roleId` |
//! | `caseForStep` | `step`, optional `info`, optional `version` |
//! | `describeRegistrations` | `state`, `registrations` |
//! | `givenIsLegal` | `info`, `given`, optional `state`, optional `version` |
//! | `registrationError` | `state`, `registrations` |
//! | `COMMAND_STATUS` / `HOST_CHOICE_CASES` / `HOST_CHOICE_REASONS` / `MADNESS_PENALTIES` | none |

use std::collections::HashSet;

use grimoria_wire::{Value, WireError, Wtf16};

use crate::effects::{AtPhase, DeadAt};
use crate::registry::{self, Edition, Support, Team};
use crate::tb::model;

/// Runs one catalog helper by its exact TypeScript name.
pub fn catalog_json(name: &str, args_json: &str) -> String {
    let args = if args_json.trim().is_empty() {
        Value::Null
    } else {
        match Value::parse(args_json) {
            Ok(args) => args,
            Err(error) => return error.to_failure_json(),
        }
    };
    match run(name, &args) {
        Ok(result) => model::object(vec![("ok", Value::Bool(true)), ("result", result)]).to_wire(),
        Err(message) => WireError::ContractViolation { message }.to_failure_json(),
    }
}

/// Dispatches one catalog helper by its exact camelCase name.
pub fn run(name: &str, args: &Value) -> Result<Value, String> {
    match name {
        "COMMAND_STATUS" => Ok(command_status()),
        "HOST_CHOICE_CASES" => Ok(strings_str(HOST_CHOICE_CASES)),
        "HOST_CHOICE_REASONS" => Ok(host_choice_reasons()),
        "MADNESS_PENALTIES" => Ok(strings_str(MADNESS_PENALTIES)),
        "isBmrScript" => Ok(Value::Bool(is_bmr_script(arg(args, "script")))),
        "isSnvScript" => Ok(Value::Bool(is_snv_script(arg(args, "script")))),
        "isManualScript" => Ok(Value::Bool(is_manual_script(arg(args, "script")))),
        "isMixedEdition" => Ok(Value::Bool(is_mixed_edition(&arg_strings(args, "roles")))),
        "orderedScriptRoles" => Ok(strings(&ordered_script_roles(
            &arg_strings(args, "roles"),
            arg_number(args, "night").unwrap_or_default() as u32,
        ))),
        "requiredBluffs" => Ok(Value::Number(f64::from(required_bluffs(
            arg_number(args, "count").unwrap_or_default() as u32,
        )))),
        "bluffCandidates" => Ok(strings(&bluff_candidates(
            &arg_strings(args, "pool"),
            &arg_strings(args, "roles"),
            arg_string(args, "drunkShownId").as_deref(),
            arg_string(args, "recipient").as_deref().unwrap_or("demon"),
        ))),
        "swapCandidates" => Ok(strings(&swap_candidates(
            arg_number(args, "count").unwrap_or_default() as u32,
            &arg_strings(args, "roles"),
            &arg_strings(args, "pool"),
            arg_string(args, "from").as_deref().unwrap_or_default(),
            godfather_outsider(args)?,
        ))),
        "swapBagRole" => swap_bag_role(arg(args, "bag"), args),
        "deriveBagExtras" => Ok(derive_bag_extras(
            arg_number(args, "count").unwrap_or_default() as u32,
            &arg_strings(args, "roles"),
            &arg_strings(args, "pool"),
        )),
        "presetBag" | "officialPreset" => Ok(preset_bag(args).unwrap_or(Value::Null)),
        "bagMechanics" => Ok(bag_mechanics(&arg_strings(args, "roles"))),
        "randomBag" => random_bag(args),
        "scriptSupport" => Ok(script_support(&arg_strings(args, "roles"))),
        "roleSupportEntries" => Ok(role_support_entries(&arg_strings(args, "roles"))),
        "legalRegistrations" => Ok(strings(&legal_registrations(
            arg_string(args, "roleId").as_deref(),
        ))),
        "roleLabel" => Ok(Value::String(Wtf16::from_utf8(&role_label(
            arg_string(args, "roleId").as_deref(),
        )))),
        "bagErrors" => Ok(Value::Array(bag_errors(
            arg_number(args, "count").unwrap_or_default() as u32,
            &arg_strings(args, "roles"),
            &arg_strings(args, "bluffs"),
            arg_string(args, "drunkShownId").as_deref(),
            arg_string(args, "lunaticShownId").as_deref(),
            &arg_strings(args, "pool"),
            godfather_outsider(args)?,
        ))),
        "caseForStep" => Ok(Value::String(Wtf16::from_utf8(&case_for_step(args)))),
        "describeRegistrations" => Ok(Value::String(Wtf16::from_utf8(&describe_registrations(
            args,
        )?))),
        "givenIsLegal" => given_is_legal(args),
        "registrationError" => Ok(registration_error(args)?.map_or(Value::Null, |message| {
            Value::String(Wtf16::from_utf8(&message))
        })),
        other => Err(format!("unknown catalog helper: {other}")),
    }
}

/// Evaluates a state-taking ability predicate: `hasAbility` or
/// `hasTrueAbility`. Arguments carry `playerId` and `roleId`.
pub fn ability_json(state_json: &str, name: &str, args_json: &str) -> String {
    let state = match crate::State::parse(state_json) {
        Ok(state) => state,
        Err(error) => return error.to_failure_json(),
    };
    let args = if args_json.trim().is_empty() {
        Value::Null
    } else {
        match Value::parse(args_json) {
            Ok(args) => args,
            Err(error) => return error.to_failure_json(),
        }
    };
    match ability_predicate(&state, name, &args) {
        Ok(result) => model::object(vec![
            ("ok", Value::Bool(true)),
            ("result", Value::Bool(result)),
        ])
        .to_wire(),
        Err(message) => WireError::ContractViolation { message }.to_failure_json(),
    }
}

fn ability_predicate(state: &crate::State, name: &str, args: &Value) -> Result<bool, String> {
    let player_id =
        arg_string(args, "playerId").ok_or_else(|| "playerId is required".to_string())?;
    let role_id = arg_string(args, "roleId").ok_or_else(|| "roleId is required".to_string())?;
    let Some(player) =
        model::get(state.value(), "players").and_then(|players| model::get(players, &player_id))
    else {
        return Ok(false);
    };
    let printed = model::string(player, "roleId").and_then(|id| id.to_utf8().ok());
    let effective = if printed.as_deref() == Some("drunk") {
        model::string(player, "shownRoleId").and_then(|id| id.to_utf8().ok())
    } else {
        printed.clone()
    };
    let borrowed = model::get(player, "used")
        .and_then(|used| model::string(used, "philosopherAbility"))
        .and_then(|id| id.to_utf8().ok());
    let matches_borrowed = borrowed.as_deref() == Some(role_id.as_str());
    match name {
        "hasAbility" => Ok(effective.as_deref() == Some(role_id.as_str()) || matches_borrowed),
        "hasTrueAbility" => Ok(printed.as_deref() == Some(role_id.as_str()) || matches_borrowed),
        other => Err(format!("unknown ability predicate: {other}")),
    }
}

// ---------------------------------------------------------------------------
// Dispatcher entry points stay above the helper definitions.

const COMMAND_STATUS: [(&str, &str); 3] = [
    ("ALLOWED", "allowed"),
    ("REJECTED", "rejected"),
    ("CHOICE", "requires-storyteller-choice"),
];

const HOST_CHOICE_CASES: &[&str] = &[
    "false-information",
    "registration-ambiguity",
    "registration",
    "mayor-redirect",
    "demon-heir",
    "madness-penalty",
    "flowergirl-answer",
    "towncrier-answer",
    "information-pair",
    "pacifist-survival",
];

const HOST_CHOICE_REASONS: &[(&str, &str)] = &[
    (
        "false-information",
        "Способность даёт ложную информацию (Вортокс, отравление или опьянение): ведущий выбирает, что именно услышит игрок.",
    ),
    (
        "registration",
        "Шпион или Отшельник может регистрироваться иначе: ведущий выбирает, как способность видит этого игрока.",
    ),
    (
        "registration-ambiguity",
        "Ответ зависит от того, как регистрируются Шпион или Отшельник: ведущий выбирает один из законных вариантов.",
    ),
    (
        "mayor-redirect",
        "Смертельная атака на Мэра: ведущий выбирает, кто умирает вместо него, или что не умирает никто.",
    ),
    (
        "demon-heir",
        "Демон погиб: ведущий выбирает живого Приспешника, который становится новым Демоном.",
    ),
    (
        "flowergirl-answer",
        "Цветочница узнаёт, голосовал ли сегодня Демон: ведущий проверяет голоса и выбирает ответ.",
    ),
    (
        "towncrier-answer",
        "Глашатай узнаёт, выдвигал ли сегодня Приспешник: ведущий проверяет выдвижения и выбирает ответ.",
    ),
    (
        "madness-penalty",
        "Безумие могло быть нарушено: ведущий решает, казнить ли игрока или не применять последствий.",
    ),
    (
        "information-pair",
        "Ведущий показывает пару: содержимое ответа проверяется по официальному ограничению.",
    ),
    (
        "pacifist-survival",
        "Казнённый добрый игрок выжил по способности Пацифиста: ведущий записывает причину.",
    ),
];

const MADNESS_PENALTIES: &[&str] = &["execute", "none"];

fn command_status() -> Value {
    model::object(
        COMMAND_STATUS
            .iter()
            .map(|(key, value)| (*key, model::text_value(value)))
            .collect(),
    )
}

fn host_choice_reasons() -> Value {
    model::object(
        HOST_CHOICE_REASONS
            .iter()
            .map(|(key, value)| (*key, model::text_value(value)))
            .collect(),
    )
}

// ---------------------------------------------------------------------------
// Roles and editions

fn role_edition(id: &str) -> Option<Edition> {
    registry::character(id).map(|character| character.edition)
}

fn is_bmr_role(id: &str) -> bool {
    role_edition(id) == Some(Edition::Bmr)
}

fn is_snv_role(id: &str) -> bool {
    role_edition(id) == Some(Edition::Snv)
}

fn is_supported_role(id: &str) -> bool {
    registry::character(id).is_some()
}

fn role_team(id: &str) -> Option<Team> {
    registry::team_of(id)
}

fn is_good_role(id: &str) -> bool {
    role_team(id).is_some_and(Team::is_good)
}

fn team_of(id: &str) -> Option<&'static str> {
    role_team(id).map(Team::as_str)
}

fn role_edition_id(id: &str) -> Option<&'static str> {
    role_edition(id).map(Edition::as_str)
}

/// The supported role pool of one edition, in registry order.
fn edition_pool(edition: Edition) -> Vec<String> {
    registry::all()
        .iter()
        .filter(|character| character.edition == edition)
        .map(|character| character.id.to_string())
        .collect()
}

fn all_roles() -> Vec<String> {
    edition_pool(Edition::Tb)
}

fn bmr_roles() -> Vec<String> {
    edition_pool(Edition::Bmr)
}

fn snv_roles() -> Vec<String> {
    edition_pool(Edition::Snv)
}

const TEAMS: [&str; 4] = ["townsfolk", "outsider", "minion", "demon"];

const COMPOSITION: [(u32, [i32; 4]); 11] = [
    (5, [3, 0, 1, 1]),
    (6, [3, 1, 1, 1]),
    (7, [5, 0, 1, 1]),
    (8, [5, 1, 1, 1]),
    (9, [5, 2, 1, 1]),
    (10, [7, 0, 2, 1]),
    (11, [7, 1, 2, 1]),
    (12, [7, 2, 2, 1]),
    (13, [9, 0, 3, 1]),
    (14, [9, 1, 3, 1]),
    (15, [9, 2, 3, 1]),
];

fn base_composition(count: u32) -> Option<[i32; 4]> {
    COMPOSITION
        .iter()
        .find(|(value, _)| *value == count)
        .map(|(_, teams)| *teams)
}

fn composition_for(count: u32, roles: &[String], godfather_outsider: i32) -> Option<[i32; 4]> {
    let [townsfolk, base_outsider, minion, demon] = base_composition(count)?;
    let has = |role: &str| roles.iter().any(|id| id == role);
    let mut outsider = base_outsider;
    if has("baron") {
        outsider += 2;
    }
    if has("godfather") {
        outsider += if godfather_outsider == -1 { -1 } else { 1 };
    }
    if has("fanggu") {
        outsider += 1;
    }
    if has("vigormortis") && outsider > 0 {
        outsider -= 1;
    }
    let shift = outsider - base_outsider;
    Some([townsfolk - shift, outsider, minion, demon])
}

fn bag_counts(roles: &[String]) -> [i32; 4] {
    let mut counts = [0, 0, 0, 0];
    for id in roles {
        if let Some(team) = role_team(id) {
            counts[team_index(team)] += 1;
        }
    }
    counts
}

fn team_index(team: Team) -> usize {
    match team {
        Team::Townsfolk => 0,
        Team::Outsider => 1,
        Team::Minion => 2,
        Team::Demon => 3,
    }
}

fn outsider_shift(roles: &[String], godfather_outsider: i32) -> i32 {
    let has = |role: &str| roles.iter().any(|id| id == role);
    let mut shift = if has("baron") { 2 } else { 0 };
    if has("godfather") {
        shift += if godfather_outsider == -1 { -1 } else { 1 };
    }
    if has("fanggu") {
        shift += 1;
    }
    if has("vigormortis") {
        shift -= 1;
    }
    shift
}

pub(crate) fn required_bluffs(count: u32) -> u32 {
    if count >= 7 { 3 } else { 0 }
}

// ---------------------------------------------------------------------------
// Script predicates

fn is_manual_script(script: Option<&Value>) -> bool {
    script
        .and_then(|script| model::boolean(script, "manualOnly"))
        .unwrap_or(false)
}

fn script_has_role(script: Option<&Value>, predicate: fn(&str) -> bool) -> bool {
    script.is_some_and(|script| {
        model::array(script, "roles").iter().any(|role| match role {
            Value::String(id) => id.to_utf8().is_ok_and(|id| predicate(&id)),
            _ => false,
        })
    })
}

fn is_bmr_script(script: Option<&Value>) -> bool {
    let Some(script) = script else {
        return false;
    };
    if model::string_eq(script, "edition", "bmr") {
        return true;
    }
    script_has_role(Some(script), is_bmr_role)
}

fn is_snv_script(script: Option<&Value>) -> bool {
    let Some(script) = script else {
        return false;
    };
    if model::string_eq(script, "edition", "snv") {
        return true;
    }
    script_has_role(Some(script), is_snv_role)
}

fn is_mixed_edition(roles: &[String]) -> bool {
    roles
        .iter()
        .filter_map(|id| role_edition_id(id))
        .collect::<HashSet<_>>()
        .len()
        > 1
}

const NIGHT_FIRST_ORDER: &[&str] = &[
    "philosopher",
    "minioninfo",
    "lunatic",
    "demoninfo",
    "sailor",
    "poisoner",
    "courtier",
    "snakecharmer",
    "godfather",
    "devilsadvocate",
    "eviltwin",
    "witch",
    "cerenovus",
    "pukka",
    "washerwoman",
    "librarian",
    "investigator",
    "chef",
    "empath",
    "fortuneteller",
    "butler",
    "grandmother",
    "clockmaker",
    "dreamer",
    "seamstress",
    "spy",
    "chambermaid",
    "mathematician",
];

const NIGHT_OTHER_ORDER: &[&str] = &[
    "philosopher",
    "sailor",
    "poisoner",
    "courtier",
    "innkeeper",
    "gambler",
    "snakecharmer",
    "monk",
    "devilsadvocate",
    "witch",
    "cerenovus",
    "pithag",
    "scarletwoman",
    "lunatic",
    "exorcist",
    "imp",
    "zombuul",
    "pukka",
    "shabaloth",
    "po",
    "fanggu",
    "nodashii",
    "vortox",
    "vigormortis",
    "assassin",
    "godfather",
    "gossip",
    "barber",
    "sweetheart",
    "sage",
    "professor",
    "tinker",
    "moonchild",
    "grandmother",
    "ravenkeeper",
    "empath",
    "fortuneteller",
    "undertaker",
    "dreamer",
    "flowergirl",
    "towncrier",
    "oracle",
    "seamstress",
    "juggler",
    "butler",
    "spy",
    "chambermaid",
    "mathematician",
];

fn ordered_script_roles(roles: &[String], night: u32) -> Vec<String> {
    let order = if night == 1 {
        NIGHT_FIRST_ORDER
    } else {
        NIGHT_OTHER_ORDER
    };
    let pool: HashSet<&str> = roles.iter().map(String::as_str).collect();
    order
        .iter()
        .filter(|id| pool.contains(*id) && **id != "minioninfo" && **id != "demoninfo")
        .map(|id| (*id).to_string())
        .collect()
}

/// The official shared nightsheet rank of one role, for a mixed script.
pub fn official_night_rank(role_id: &str, night: u32) -> Option<usize> {
    let order = if night == 1 {
        NIGHT_FIRST_ORDER
    } else {
        NIGHT_OTHER_ORDER
    };
    order.iter().position(|id| *id == role_id)
}

// ---------------------------------------------------------------------------
// Bag helpers

fn dedupe(list: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    list.iter()
        .filter(|id| seen.insert((*id).clone()))
        .cloned()
        .collect()
}

pub(crate) fn bluff_candidates(
    pool: &[String],
    roles: &[String],
    drunk_shown: Option<&str>,
    recipient: &str,
) -> Vec<String> {
    dedupe(pool)
        .into_iter()
        .filter(|id| {
            is_good_role(id)
                && (recipient == "lunatic"
                    || (!roles.contains(id) && Some(id.as_str()) != drunk_shown))
        })
        .collect()
}

fn swap_candidates(
    count: u32,
    roles: &[String],
    pool: &[String],
    from: &str,
    godfather_outsider: i32,
) -> Vec<String> {
    let Some(team) = role_team(from) else {
        return Vec::new();
    };
    if !roles.contains(&from.to_string()) {
        return Vec::new();
    }
    dedupe(pool)
        .into_iter()
        .filter(|id| {
            if id.as_str() == from || roles.contains(id) || role_team(id) != Some(team) {
                return false;
            }
            let next: Vec<String> = roles
                .iter()
                .map(|role| {
                    if role.as_str() == from {
                        id.clone()
                    } else {
                        role.clone()
                    }
                })
                .collect();
            let Some(need) = composition_for(count, &next, godfather_outsider) else {
                return false;
            };
            let have = bag_counts(&next);
            TEAMS
                .iter()
                .enumerate()
                .all(|(index, _)| have[index] == need[index])
        })
        .collect()
}

fn value_or_null(text: Option<&String>) -> Value {
    text.map_or(Value::Null, |text| model::text_value(text))
}

fn value_or_null_owned(text: Option<String>) -> Value {
    text.map_or(Value::Null, |text| model::text_value(&text))
}

fn derive_bag_extras(count: u32, roles: &[String], pool: &[String]) -> Value {
    let used: HashSet<&str> = roles.iter().map(String::as_str).collect();
    let drunk_shown = if used.contains("drunk") {
        pool.iter()
            .find(|id| team_of(id) == Some("townsfolk") && !used.contains(id.as_str()))
            .cloned()
    } else {
        None
    };
    let bluffs = if required_bluffs(count) == 3 {
        unused_good(pool, &used, drunk_shown.as_deref())
            .into_iter()
            .take(3)
            .collect()
    } else {
        Vec::new()
    };
    let demon = roles
        .iter()
        .find(|id| team_of(id) == Some("demon"))
        .or_else(|| pool.iter().find(|id| team_of(id) == Some("demon")))
        .cloned();
    let lunatic = used.contains("lunatic");
    let evil_twin = used.contains("eviltwin");
    let good = roles.iter().find(|id| is_good_role(id)).cloned();
    model::object(vec![
        ("bluffs", strings(&bluffs)),
        ("drunkShownId", value_or_null(drunk_shown.as_ref())),
        (
            "lunaticShownId",
            if lunatic {
                value_or_null(demon.as_ref())
            } else {
                Value::Null
            },
        ),
        ("lunaticShownExplicit", Value::Bool(false)),
        ("lunaticBluffs", Value::Array(Vec::new())),
        ("godfatherOutsider", Value::Number(1.0)),
        (
            "evilTwinGoodId",
            if evil_twin {
                value_or_null_owned(good)
            } else {
                Value::Null
            },
        ),
    ])
}

fn unused_good(pool: &[String], used: &HashSet<&str>, mask: Option<&str>) -> Vec<String> {
    let good: Vec<&String> = pool
        .iter()
        .filter(|id| !used.contains(id.as_str()) && Some(id.as_str()) != mask && is_good_role(id))
        .collect();
    good.iter()
        .filter(|id| team_of(id) == Some("townsfolk"))
        .chain(good.iter().filter(|id| team_of(id) == Some("outsider")))
        .map(|id| (*id).clone())
        .collect()
}

const PRESET_TEXT: &[(&str, &str)] = &[("tb", PRESET_TB), ("bmr", PRESET_BMR), ("snv", PRESET_SNV)];

const PRESET_TB: &str = r#"
5|chef empath fortuneteller poisoner imp;empath fortuneteller monk scarletwoman imp;chef undertaker virgin spy imp
6|chef empath fortuneteller butler poisoner imp;empath fortuneteller monk recluse scarletwoman imp;chef undertaker virgin drunk spy imp
7|chef empath fortuneteller undertaker washerwoman poisoner imp;empath fortuneteller monk soldier ravenkeeper scarletwoman imp;chef undertaker virgin slayer mayor spy imp
8|chef empath fortuneteller undertaker washerwoman butler poisoner imp;empath fortuneteller monk soldier ravenkeeper recluse scarletwoman imp;chef undertaker virgin slayer mayor drunk spy imp
9|chef empath fortuneteller undertaker washerwoman butler recluse poisoner imp;empath fortuneteller monk soldier ravenkeeper recluse butler scarletwoman imp;chef undertaker virgin slayer mayor drunk saint spy imp
10|chef empath fortuneteller undertaker washerwoman monk virgin poisoner scarletwoman imp;empath fortuneteller monk soldier ravenkeeper chef undertaker scarletwoman poisoner imp;chef undertaker virgin slayer mayor ravenkeeper empath spy poisoner imp
11|chef empath fortuneteller undertaker washerwoman monk virgin butler poisoner scarletwoman imp;empath fortuneteller monk soldier ravenkeeper chef undertaker recluse scarletwoman poisoner imp;chef undertaker virgin slayer mayor ravenkeeper empath drunk spy poisoner imp
12|chef empath fortuneteller undertaker washerwoman monk virgin butler recluse poisoner scarletwoman imp;empath fortuneteller monk soldier ravenkeeper chef undertaker recluse butler scarletwoman poisoner imp;chef undertaker virgin slayer mayor ravenkeeper empath drunk saint spy poisoner imp
13|chef empath fortuneteller undertaker washerwoman monk virgin slayer ravenkeeper poisoner scarletwoman spy imp;empath fortuneteller monk soldier ravenkeeper chef undertaker slayer librarian scarletwoman poisoner spy imp;chef undertaker virgin slayer mayor ravenkeeper empath librarian fortuneteller spy poisoner scarletwoman imp
14|chef empath fortuneteller undertaker washerwoman monk virgin slayer ravenkeeper butler poisoner scarletwoman spy imp;empath fortuneteller monk soldier ravenkeeper chef undertaker slayer librarian recluse scarletwoman poisoner spy imp;chef undertaker virgin slayer mayor ravenkeeper empath librarian fortuneteller drunk spy poisoner scarletwoman imp
15|chef empath fortuneteller undertaker washerwoman monk virgin slayer ravenkeeper butler recluse poisoner scarletwoman spy imp;empath fortuneteller monk soldier ravenkeeper chef undertaker slayer librarian recluse butler scarletwoman poisoner spy imp;chef undertaker virgin slayer mayor ravenkeeper empath librarian fortuneteller drunk saint spy poisoner scarletwoman imp
"#;

const PRESET_BMR: &str = r#"
5|chambermaid innkeeper fool devilsadvocate pukka;chambermaid gossip gambler assassin shabaloth;gambler gossip lunatic godfather zombuul
6|chambermaid innkeeper fool tinker devilsadvocate pukka;chambermaid gossip gambler moonchild assassin shabaloth;gambler gossip lunatic goon godfather zombuul
7|chambermaid innkeeper fool grandmother sailor devilsadvocate pukka;chambermaid gossip gambler grandmother courtier assassin shabaloth;gambler gossip professor tealady lunatic godfather zombuul
8|chambermaid innkeeper fool grandmother sailor tinker devilsadvocate pukka;chambermaid gossip gambler grandmother courtier moonchild assassin shabaloth;gambler gossip professor tealady lunatic goon godfather zombuul
9|chambermaid innkeeper fool grandmother sailor tinker goon devilsadvocate pukka;chambermaid gossip gambler grandmother courtier moonchild tinker assassin shabaloth;gambler gossip professor tealady lunatic goon tinker godfather zombuul
10|chambermaid innkeeper fool grandmother sailor exorcist gossip devilsadvocate assassin pukka;chambermaid gossip gambler grandmother courtier professor exorcist assassin mastermind shabaloth;gambler gossip professor tealady sailor minstrel lunatic godfather mastermind zombuul
11|chambermaid innkeeper fool grandmother sailor exorcist gossip tinker devilsadvocate assassin pukka;chambermaid gossip gambler grandmother courtier professor exorcist moonchild assassin mastermind shabaloth;gambler gossip professor tealady sailor minstrel lunatic goon godfather mastermind zombuul
12|chambermaid innkeeper fool grandmother sailor exorcist gossip tinker goon devilsadvocate assassin pukka;chambermaid gossip gambler grandmother courtier professor exorcist moonchild tinker assassin mastermind shabaloth;gambler gossip professor tealady sailor minstrel lunatic goon tinker godfather mastermind zombuul
13|chambermaid innkeeper fool grandmother sailor exorcist gossip courtier tealady devilsadvocate assassin mastermind pukka;chambermaid gossip gambler grandmother courtier professor exorcist minstrel innkeeper assassin mastermind devilsadvocate shabaloth;gambler gossip professor tealady sailor minstrel courtier chambermaid lunatic godfather mastermind assassin zombuul
14|chambermaid innkeeper fool grandmother sailor exorcist gossip courtier tealady tinker devilsadvocate assassin mastermind pukka;chambermaid gossip gambler grandmother courtier professor exorcist minstrel innkeeper moonchild assassin mastermind devilsadvocate shabaloth;gambler gossip professor tealady sailor minstrel courtier chambermaid lunatic goon godfather mastermind assassin zombuul
15|chambermaid innkeeper fool grandmother sailor exorcist gossip courtier tealady tinker goon devilsadvocate assassin mastermind pukka;chambermaid gossip gambler grandmother courtier professor exorcist minstrel innkeeper moonchild tinker assassin mastermind devilsadvocate shabaloth;gambler gossip professor tealady sailor minstrel courtier chambermaid lunatic goon tinker godfather mastermind assassin zombuul
"#;

const PRESET_SNV: &str = r#"
5|clockmaker dreamer seamstress witch nodashii;dreamer philosopher mutant cerenovus fanggu;mathematician flowergirl towncrier eviltwin vortox
6|clockmaker dreamer seamstress barber witch nodashii;dreamer philosopher mutant sweetheart cerenovus fanggu;mathematician flowergirl towncrier klutz eviltwin vortox
7|clockmaker dreamer seamstress oracle artist witch nodashii;dreamer philosopher snakecharmer savant mutant cerenovus fanggu;mathematician flowergirl towncrier juggler sage eviltwin vortox
8|clockmaker dreamer seamstress oracle artist barber witch nodashii;dreamer philosopher snakecharmer savant mutant sweetheart cerenovus fanggu;mathematician flowergirl towncrier juggler sage klutz eviltwin vortox
9|clockmaker dreamer seamstress oracle artist barber sweetheart witch nodashii;dreamer philosopher snakecharmer savant mutant sweetheart barber cerenovus fanggu;mathematician flowergirl towncrier juggler sage klutz sweetheart eviltwin vortox
10|clockmaker dreamer seamstress oracle artist flowergirl towncrier witch cerenovus nodashii;dreamer philosopher snakecharmer savant artist oracle mutant cerenovus pithag fanggu;mathematician flowergirl towncrier juggler sage dreamer savant eviltwin witch vortox
11|clockmaker dreamer seamstress oracle artist flowergirl towncrier barber witch cerenovus nodashii;dreamer philosopher snakecharmer savant artist oracle mutant sweetheart cerenovus pithag fanggu;mathematician flowergirl towncrier juggler sage dreamer savant klutz eviltwin witch vortox
12|clockmaker dreamer seamstress oracle artist flowergirl towncrier barber sweetheart witch cerenovus nodashii;dreamer philosopher snakecharmer savant artist oracle mutant sweetheart barber cerenovus pithag fanggu;mathematician flowergirl towncrier juggler sage dreamer savant klutz sweetheart eviltwin witch vortox
13|clockmaker dreamer seamstress oracle artist flowergirl towncrier sage mathematician witch cerenovus eviltwin nodashii;dreamer philosopher snakecharmer savant artist oracle clockmaker seamstress mutant cerenovus pithag witch fanggu;mathematician flowergirl towncrier juggler sage dreamer savant seamstress philosopher eviltwin witch cerenovus vortox
14|clockmaker dreamer seamstress oracle artist flowergirl towncrier sage mathematician barber witch cerenovus eviltwin nodashii;dreamer philosopher snakecharmer savant artist oracle clockmaker seamstress mutant sweetheart cerenovus pithag witch fanggu;mathematician flowergirl towncrier juggler sage dreamer savant seamstress philosopher klutz eviltwin witch cerenovus vortox
15|clockmaker dreamer seamstress oracle artist flowergirl towncrier sage mathematician barber sweetheart witch cerenovus eviltwin nodashii;dreamer philosopher snakecharmer savant artist oracle clockmaker seamstress mutant sweetheart barber cerenovus pithag witch fanggu;mathematician flowergirl towncrier juggler sage dreamer savant seamstress philosopher klutz sweetheart eviltwin witch cerenovus vortox
"#;

fn preset_roster(script_id: &str, count: u32, variant: usize) -> Option<Vec<String>> {
    let text = PRESET_TEXT
        .iter()
        .find(|(id, _)| *id == script_id)
        .map(|(_, text)| *text)?;
    let prefix = format!("{count}|");
    let line = text.lines().find(|line| line.starts_with(&prefix))?;
    let roster = line[prefix.len()..].split(';').nth(variant)?;
    Some(roster.split_whitespace().map(str::to_string).collect())
}

fn preset_pool(script_id: &str) -> Vec<String> {
    match script_id {
        "tb" => all_roles(),
        "bmr" => bmr_roles(),
        "snv" => snv_roles(),
        _ => Vec::new(),
    }
}

fn preset_bag(args: &Value) -> Option<Value> {
    let script_id = arg_string(args, "scriptId")?;
    let count = arg_number(args, "count")? as u32;
    let variant = arg_number(args, "variant").unwrap_or_default() as usize;
    let roles = preset_roster(&script_id, count, variant)?;
    let pool = preset_pool(&script_id);
    let extras = derive_bag_extras(count, &roles, &pool);
    let bluffs = value_strings(model::get(&extras, "bluffs"));
    let drunk = value_string(model::get(&extras, "drunkShownId"));
    let lunatic = value_string(model::get(&extras, "lunaticShownId"));
    let errors = bag_errors(
        count,
        &roles,
        &bluffs,
        drunk.as_deref(),
        lunatic.as_deref(),
        &pool,
        1,
    );
    let mut fields = vec![("roles".to_string(), strings(&roles))];
    if let Value::Object(entries) = &extras {
        for (key, value) in entries {
            fields.push((key.to_utf8().ok()?, value.clone()));
        }
    }
    let valid = errors.is_empty();
    let mut object: Vec<(&str, Value)> = fields
        .iter()
        .map(|(key, value)| (key.as_str(), value.clone()))
        .collect();
    object.push(("valid", Value::Bool(valid)));
    object.push(("errors", Value::Array(errors)));
    Some(model::object(object))
}

fn bag_errors(
    count: u32,
    roles: &[String],
    bluffs: &[String],
    drunk_shown: Option<&str>,
    lunatic_shown: Option<&str>,
    pool: &[String],
    godfather_outsider: i32,
) -> Vec<Value> {
    let mut errors = Vec::new();
    let add = |errors: &mut Vec<Value>, code: &str, message: String, vars: Option<Value>| {
        let mut fields = vec![
            ("code", model::text_value(code)),
            ("message", model::text_value(&message)),
        ];
        if let Some(vars) = vars {
            fields.push(("vars", vars));
        }
        errors.push(model::object(fields));
    };
    if !(5..=15).contains(&count) {
        add(
            &mut errors,
            "count",
            "Число игроков должно быть от 5 до 15.".to_string(),
            Some(model::object(vec![(
                "count",
                Value::Number(f64::from(count)),
            )])),
        );
        return errors;
    }
    if roles.len() != count as usize {
        add(
            &mut errors,
            "size",
            format!("Выбрано {} ролей, нужно {}.", roles.len(), count),
            Some(model::object(vec![
                ("count", Value::Number(roles.len() as f64)),
                ("required", Value::Number(f64::from(count))),
            ])),
        );
    }
    if dedupe(roles).len() != roles.len() {
        add(
            &mut errors,
            "duplicate",
            "Одна роль выбрана дважды.".to_string(),
            None,
        );
    }
    for id in roles {
        if !is_supported_role(id) {
            add(
                &mut errors,
                "unknown",
                format!("Неизвестная роль: {id}."),
                Some(model::object(vec![("role", model::text_value(id))])),
            );
        } else if !pool.contains(id) {
            add(
                &mut errors,
                "outside-script",
                format!("{} не входит в выбранный сценарий.", role_label(Some(id))),
                Some(model::object(vec![("role", model::text_value(id))])),
            );
        }
    }
    let required = composition_for(count, roles, godfather_outsider);
    let got = bag_counts(roles);
    if let Some(required) = required {
        let impossible = required.iter().any(|value| *value < 0);
        if impossible {
            add(
                &mut errors,
                "composition-impossible",
                format!(
                    "Модификаторы состава невозможны: в базовом составе для {count} игроков не хватает ролей для выбранных сдвигов."
                ),
                Some(model::object(vec![(
                    "count",
                    Value::Number(f64::from(count)),
                )])),
            );
        } else {
            for (index, team) in TEAMS.iter().enumerate() {
                if got[index] != required[index] {
                    add(
                        &mut errors,
                        &format!("team-{team}"),
                        format!(
                            "{}: {} из {}.",
                            team_label(team),
                            got[index],
                            required[index]
                        ),
                        Some(model::object(vec![
                            ("team", model::text_value(team)),
                            ("count", Value::Number(f64::from(got[index]))),
                            ("required", Value::Number(f64::from(required[index]))),
                        ])),
                    );
                }
            }
        }
    }
    if got[3] != 1 {
        add(
            &mut errors,
            "demon",
            "В игре должен быть ровно один Демон.".to_string(),
            None,
        );
    }
    let drunk = roles.iter().any(|id| id == "drunk");
    if !drunk && drunk_shown.is_some() {
        add(
            &mut errors,
            "drunk-unused",
            "Показанная роль Пьяницы задана, но Пьяницы нет в игре.".to_string(),
            Some(model::object(vec![(
                "shown",
                model::text_value(drunk_shown.unwrap_or_default()),
            )])),
        );
    }
    if drunk {
        match drunk_shown {
            None => add(
                &mut errors,
                "drunk-shown",
                "Выберите Горожанина, которого увидит Пьяница.".to_string(),
                None,
            ),
            Some(shown) if team_of(shown) != Some("townsfolk") => add(
                &mut errors,
                "drunk-team",
                "Пьянице можно показать только Горожанина.".to_string(),
                Some(model::object(vec![("shown", model::text_value(shown))])),
            ),
            Some(shown) if !pool.contains(&shown.to_string()) => add(
                &mut errors,
                "drunk-outside-script",
                "Показанная Пьянице роль не входит в выбранный сценарий.".to_string(),
                Some(model::object(vec![("shown", model::text_value(shown))])),
            ),
            Some(shown) if roles.iter().any(|id| id == shown) => add(
                &mut errors,
                "drunk-inplay",
                "Показанная Пьянице роль не должна быть в игре.".to_string(),
                Some(model::object(vec![("shown", model::text_value(shown))])),
            ),
            Some(_) => {}
        }
    }
    let lunatic = roles.iter().any(|id| id == "lunatic");
    if lunatic {
        match lunatic_shown {
            None => add(
                &mut errors,
                "lunatic-shown",
                "Выберите Демона, которого увидит Безумец.".to_string(),
                None,
            ),
            Some(shown) if team_of(shown) != Some("demon") => add(
                &mut errors,
                "lunatic-team",
                "Безумцу можно показать только Демона.".to_string(),
                Some(model::object(vec![("shown", model::text_value(shown))])),
            ),
            Some(shown) if !pool.contains(&shown.to_string()) => add(
                &mut errors,
                "lunatic-outside-script",
                "Показанный Безумцу Демон не входит в выбранный сценарий.".to_string(),
                Some(model::object(vec![("shown", model::text_value(shown))])),
            ),
            Some(_) => {}
        }
    } else if let Some(shown) = lunatic_shown {
        add(
            &mut errors,
            "lunatic-unused",
            "Показанный Демон Безумца задан, но Безумца нет в игре.".to_string(),
            Some(model::object(vec![("shown", model::text_value(shown))])),
        );
    }
    let needed = required_bluffs(count);
    if bluffs.len() != needed as usize {
        let message = if needed == 0 {
            "Для 5–6 игроков блефы Демона не выдаются.".to_string()
        } else {
            format!("Нужно ровно {needed} блефа, выбрано {}.", bluffs.len())
        };
        add(
            &mut errors,
            "bluffs-count",
            message,
            Some(model::object(vec![
                ("needed", Value::Number(f64::from(needed))),
                ("count", Value::Number(bluffs.len() as f64)),
            ])),
        );
    }
    if dedupe(bluffs).len() != bluffs.len() {
        add(
            &mut errors,
            "bluffs-duplicate",
            "Блефы не должны повторяться.".to_string(),
            None,
        );
    }
    for id in bluffs {
        if !is_good_role(id) {
            add(
                &mut errors,
                "bluffs-team",
                format!("{} — не добрая роль.", role_label(Some(id))),
                Some(model::object(vec![("role", model::text_value(id))])),
            );
        } else if !pool.contains(id) {
            add(
                &mut errors,
                "bluffs-outside-script",
                format!("{} не входит в выбранный сценарий.", role_label(Some(id))),
                Some(model::object(vec![("role", model::text_value(id))])),
            );
        }
        if roles.contains(id) {
            add(
                &mut errors,
                "bluffs-inplay",
                format!("{} уже в игре.", role_label(Some(id))),
                Some(model::object(vec![("role", model::text_value(id))])),
            );
        }
        if drunk && drunk_shown == Some(id.as_str()) {
            add(
                &mut errors,
                "bluffs-drunk",
                format!(
                    "{} — маска Пьяницы. Если отдать её Демону как блеф, Демон получит подсказку о Пьянице.",
                    role_label(Some(id))
                ),
                Some(model::object(vec![("role", model::text_value(id))])),
            );
        }
        if lunatic_shown == Some(id.as_str()) {
            add(
                &mut errors,
                "bluffs-lunatic",
                format!(
                    "{} — маска Безумца. Если отдать её Демону как блеф, Демон получит подсказку о Безумце.",
                    role_label(Some(id))
                ),
                Some(model::object(vec![("role", model::text_value(id))])),
            );
        }
    }
    errors
}

fn team_label(team: &str) -> &str {
    match team {
        "townsfolk" => "Горожане",
        "outsider" => "Изгои",
        "minion" => "Приспешники",
        "demon" => "Демоны",
        _ => team,
    }
}

fn bag_mechanics(roles: &[String]) -> Value {
    let set: HashSet<&str> = roles.iter().map(String::as_str).collect();
    let has = |id: &str| set.contains(id);
    let protection: Vec<String> = [
        "monk",
        "soldier",
        "innkeeper",
        "fool",
        "tealady",
        "pacifist",
        "sailor",
        "exorcist",
        "snakecharmer",
    ]
    .iter()
    .filter(|id| has(id))
    .map(|id| (*id).to_string())
    .collect();
    model::object(vec![
        ("shift", Value::Number(f64::from(outsider_shift(roles, 1)))),
        ("baron", Value::Bool(has("baron"))),
        ("godfather", Value::Bool(has("godfather"))),
        ("fanggu", Value::Bool(has("fanggu"))),
        ("vigormortis", Value::Bool(has("vigormortis"))),
        ("drunk", Value::Bool(has("drunk"))),
        ("lunatic", Value::Bool(has("lunatic"))),
        ("evilTwin", Value::Bool(has("eviltwin"))),
        ("vortox", Value::Bool(has("vortox"))),
        (
            "poison",
            Value::Bool(
                ["poisoner", "pukka", "nodashii", "vigormortis"]
                    .iter()
                    .any(|id| has(id)),
            ),
        ),
        ("protection", strings(&protection)),
        (
            "risk",
            Value::Number(
                roles
                    .iter()
                    .filter(|id| ROLE_TAGS_RISK.contains(&id.as_str()))
                    .count() as f64,
            ),
        ),
        (
            "information",
            Value::Number(
                roles
                    .iter()
                    .filter(|id| ROLE_TAGS_INFO.contains(&id.as_str()))
                    .count() as f64,
            ),
        ),
    ])
}

const ROLE_TAGS_INFO: &[&str] = &[
    "washerwoman",
    "librarian",
    "investigator",
    "chef",
    "empath",
    "fortuneteller",
    "undertaker",
    "ravenkeeper",
    "virgin",
    "spy",
    "chambermaid",
    "exorcist",
    "gambler",
    "grandmother",
    "gossip",
    "professor",
    "clockmaker",
    "dreamer",
    "seamstress",
    "oracle",
    "artist",
    "flowergirl",
    "towncrier",
    "savant",
    "mathematician",
    "juggler",
    "sage",
];

const ROLE_TAGS_RISK: &[&str] = &[
    "drunk",
    "recluse",
    "saint",
    "tinker",
    "moonchild",
    "goon",
    "lunatic",
    "gambler",
    "gossip",
    "professor",
    "barber",
    "klutz",
    "mutant",
    "sweetheart",
    "savant",
];

// ---------------------------------------------------------------------------
// Random helpers

struct Rng<'a> {
    values: &'a [Value],
    index: usize,
}

impl Rng<'_> {
    fn next(&mut self) -> Result<f64, String> {
        match self.values.get(self.index) {
            Some(Value::Number(value)) => {
                self.index += 1;
                Ok(*value)
            }
            _ => Err("rng stream exhausted".to_string()),
        }
    }
}

fn shuffle(list: &[String], rng: &mut Rng<'_>) -> Result<Vec<String>, String> {
    let mut out = list.to_vec();
    for index in (1..out.len()).rev() {
        let other = (rng.next()? * (index + 1) as f64).floor() as usize;
        out.swap(index, other);
    }
    Ok(out)
}

pub(crate) fn draw_pool(
    pool: &[String],
    count: usize,
    mut next: impl FnMut() -> f64,
) -> Option<Vec<String>> {
    if pool.len() < count {
        return None;
    }
    let mut out = pool.to_vec();
    for index in (1..out.len()).rev() {
        let other = (next() * (index + 1) as f64).floor() as usize;
        out.swap(index, other);
    }
    out.truncate(count);
    Some(out)
}

fn take(pool: &[String], count: usize, rng: &mut Rng<'_>) -> Result<Vec<String>, String> {
    if pool.len() < count {
        return Err("not enough roles".to_string());
    }
    let mut shuffled = shuffle(pool, rng)?;
    shuffled.truncate(count);
    Ok(shuffled)
}

fn random_bag(args: &Value) -> Result<Value, String> {
    let count = arg_number(args, "count").unwrap_or_default() as u32;
    let options = arg(args, "options");
    let godfather_outsider = options
        .and_then(|options| arg_number(options, "godfatherOutsider"))
        .map_or(1, |value| if value == -1.0 { -1 } else { 1 });
    let pool = match arg(args, "pool") {
        Some(pool) => value_strings(Some(pool)),
        None => all_roles(),
    };
    let values = arg(args, "rng")
        .and_then(|value| match value {
            Value::Array(items) => Some(items.as_slice()),
            _ => None,
        })
        .ok_or_else(|| "randomBag requires an explicit rng stream".to_string())?;
    let mut rng = Rng { values, index: 0 };

    let Some(base) = base_composition(count) else {
        return Err("Неподдерживаемое число игроков.".to_string());
    };
    let teams = teams_in(&pool);
    if teams.minion.len() < base[2] as usize || teams.demon.len() < base[3] as usize {
        return Err(format!("В сценарии не хватает ролей для {count} игроков."));
    }
    let minions = take(&teams.minion, base[2] as usize, &mut rng)?;
    let mut chosen: Option<(String, [i32; 4])> = None;
    for candidate in shuffle(&teams.demon, &mut rng)? {
        let mut next = minions.clone();
        next.push(candidate.clone());
        let Some(required) = composition_for(count, &next, godfather_outsider) else {
            continue;
        };
        if required[0] >= 0
            && required[1] >= 0
            && required[1] as usize <= teams.outsider.len()
            && required[0] as usize <= teams.townsfolk.len()
        {
            chosen = Some((candidate, required));
            break;
        }
    }
    let Some((demon, required)) = chosen else {
        return Err(format!("В сценарии не хватает ролей для {count} игроков."));
    };
    let outsiders = take(&teams.outsider, required[1] as usize, &mut rng)?;
    let townsfolk = take(&teams.townsfolk, required[0] as usize, &mut rng)?;
    let godfather_minus = minions.iter().any(|id| id == "godfather") && godfather_outsider == -1;
    let mut roles = townsfolk;
    roles.extend(outsiders);
    roles.extend(minions);
    roles.push(demon.clone());

    let drunk_shown = if roles.iter().any(|id| id == "drunk") {
        let unused: Vec<String> = teams
            .townsfolk
            .iter()
            .filter(|id| !roles.contains(id))
            .cloned()
            .collect();
        take(&unused, 1, &mut rng)?.first().cloned()
    } else {
        None
    };

    let mut bluffs = Vec::new();
    if required_bluffs(count) == 3 {
        let good_unused: Vec<String> = teams
            .townsfolk
            .iter()
            .chain(teams.outsider.iter())
            .filter(|id| !roles.contains(id) && Some(id.as_str()) != drunk_shown.as_deref())
            .cloned()
            .collect();
        let preferred: Vec<String> = good_unused
            .iter()
            .filter(|id| team_of(id) == Some("townsfolk"))
            .cloned()
            .collect();
        let mut bluff_pool = preferred;
        bluff_pool.extend(
            good_unused
                .iter()
                .filter(|id| team_of(id) == Some("outsider"))
                .cloned(),
        );
        if bluff_pool.len() < 3 {
            return Err("В сценарии не хватает добрых ролей для блефов Демона.".to_string());
        }
        bluffs = take(&bluff_pool, 3, &mut rng)?;
    }

    Ok(model::object(vec![
        ("roles", strings(&roles)),
        ("bluffs", strings(&bluffs)),
        ("drunkShownId", value_or_null(drunk_shown.as_ref())),
        (
            "lunaticShownId",
            if roles.iter().any(|id| id == "lunatic") {
                model::text_value(&demon)
            } else {
                Value::Null
            },
        ),
        ("lunaticShownExplicit", Value::Bool(false)),
        ("lunaticBluffs", Value::Array(Vec::new())),
        (
            "godfatherOutsider",
            Value::Number(if godfather_minus { -1.0 } else { 1.0 }),
        ),
    ]))
}

struct Teams {
    townsfolk: Vec<String>,
    outsider: Vec<String>,
    minion: Vec<String>,
    demon: Vec<String>,
}

fn teams_in(pool: &[String]) -> Teams {
    let mut teams = Teams {
        townsfolk: Vec::new(),
        outsider: Vec::new(),
        minion: Vec::new(),
        demon: Vec::new(),
    };
    for id in pool {
        match role_team(id) {
            Some(Team::Townsfolk) => teams.townsfolk.push(id.clone()),
            Some(Team::Outsider) => teams.outsider.push(id.clone()),
            Some(Team::Minion) => teams.minion.push(id.clone()),
            Some(Team::Demon) => teams.demon.push(id.clone()),
            None => {}
        }
    }
    teams
}

fn swap_bag_role(bag: Option<&Value>, args: &Value) -> Result<Value, String> {
    let Some(bag) = bag else {
        return Err("swapBagRole requires a bag".to_string());
    };
    let count = model::number(bag, "count").unwrap_or_default() as u32;
    let roles = value_strings(model::get(bag, "roles"));
    let bluffs = value_strings(model::get(bag, "bluffs"));
    let drunk_shown = value_string(model::get(bag, "drunkShownId"));
    let lunatic_shown = value_string(model::get(bag, "lunaticShownId"));
    let lunatic_explicit = model::boolean(bag, "lunaticShownExplicit").unwrap_or(false);
    let lunatic_bluffs = value_strings(model::get(bag, "lunaticBluffs"));
    let evil_twin = value_string(model::get(bag, "evilTwinGoodId"));
    let godfather_outsider = model::number(bag, "godfatherOutsider").unwrap_or(1.0);
    let godfather_outsider = if godfather_outsider == -1.0 { -1 } else { 1 };
    let from = arg_string(args, "from").unwrap_or_default();
    let to = arg_string(args, "to").unwrap_or_default();
    let pool = arg_strings(args, "pool");
    let values = arg(args, "rng")
        .and_then(|value| match value {
            Value::Array(items) => Some(items.as_slice()),
            _ => None,
        })
        .ok_or_else(|| "swapBagRole requires an explicit rng stream".to_string())?;
    let mut rng = Rng { values, index: 0 };

    let offered = swap_candidates(count, &roles, &pool, &from, godfather_outsider);
    if !offered.contains(&to) {
        return Ok(Value::Null);
    }
    let next: Vec<String> = roles
        .iter()
        .map(|role| {
            if role == &from {
                to.clone()
            } else {
                role.clone()
            }
        })
        .collect();
    let kept: Vec<String> = bluffs
        .iter()
        .filter(|id| !next.contains(id))
        .cloned()
        .collect();

    let mut drunk: Option<String> = None;
    if next.iter().any(|id| id == "drunk") {
        let masks = dedupe(&pool)
            .into_iter()
            .filter(|id| team_of(id) == Some("townsfolk") && !next.contains(id))
            .collect::<Vec<_>>();
        match &drunk_shown {
            Some(current) if masks.contains(current) => drunk = Some(current.clone()),
            _ => {
                let free: Vec<String> = masks
                    .iter()
                    .filter(|id| !kept.contains(id))
                    .cloned()
                    .collect();
                drunk = if free.is_empty() {
                    take(&masks, 1, &mut rng)?
                } else {
                    take(&free, 1, &mut rng)?
                }
                .first()
                .cloned();
            }
        }
    }

    let mut final_bluffs: Vec<String> = Vec::new();
    let needed = required_bluffs(count) as usize;
    if needed > 0 {
        let candidates = bluff_candidates(&pool, &next, drunk.as_deref(), "demon");
        final_bluffs = kept
            .iter()
            .filter(|id| candidates.contains(id))
            .take(needed)
            .cloned()
            .collect();
        let spare: Vec<String> = candidates
            .iter()
            .filter(|id| !final_bluffs.contains(id))
            .cloned()
            .collect();
        let spare_count = needed.saturating_sub(final_bluffs.len()).min(spare.len());
        final_bluffs.extend(take(&spare, spare_count, &mut rng)?);
    }

    let demon = next.iter().find(|id| team_of(id) == Some("demon")).cloned();
    let lunatic = next.iter().any(|id| id == "lunatic");
    let lunatic_shown = if lunatic {
        if lunatic_explicit && lunatic_shown.is_some() {
            lunatic_shown.clone()
        } else {
            demon.clone()
        }
    } else {
        None
    };
    let lunatic_bluffs = if lunatic {
        lunatic_bluffs.clone()
    } else {
        Vec::new()
    };
    let evil_twin_good = if !next.iter().any(|id| id == "eviltwin") {
        None
    } else if evil_twin.as_deref() == Some(from.as_str()) {
        if is_good_role(&to) {
            Some(to.clone())
        } else {
            None
        }
    } else {
        evil_twin
    };

    Ok(model::object(vec![
        ("roles", strings(&next)),
        ("bluffs", strings(&final_bluffs)),
        ("drunkShownId", value_or_null_owned(drunk)),
        ("lunaticShownId", value_or_null_owned(lunatic_shown)),
        ("lunaticBluffs", strings(&lunatic_bluffs)),
        ("evilTwinGoodId", value_or_null_owned(evil_twin_good)),
    ]))
}

// ---------------------------------------------------------------------------
// Support

const SUPPORT_VERIFIED: &[&str] = &[
    "assassin",
    "barber",
    "baron",
    "butler",
    "clockmaker",
    "courtier",
    "devilsadvocate",
    "drunk",
    "exorcist",
    "fanggu",
    "flowergirl",
    "fool",
    "fortuneteller",
    "gambler",
    "godfather",
    "goon",
    "gossip",
    "grandmother",
    "imp",
    "innkeeper",
    "investigator",
    "juggler",
    "klutz",
    "librarian",
    "lunatic",
    "mastermind",
    "mayor",
    "minstrel",
    "monk",
    "moonchild",
    "nodashii",
    "oracle",
    "philosopher",
    "pithag",
    "po",
    "poisoner",
    "professor",
    "ravenkeeper",
    "recluse",
    "sage",
    "sailor",
    "saint",
    "scarletwoman",
    "seamstress",
    "shabaloth",
    "slayer",
    "snakecharmer",
    "soldier",
    "spy",
    "sweetheart",
    "tealady",
    "towncrier",
    "undertaker",
    "vigormortis",
    "virgin",
    "washerwoman",
    "witch",
    "zombuul",
];

const SUPPORT_STORYTELLER: &[&str] = &[
    "artist",
    "cerenovus",
    "chambermaid",
    "chef",
    "dreamer",
    "empath",
    "eviltwin",
    "mathematician",
    "mutant",
    "pacifist",
    "pukka",
    "savant",
    "tinker",
    "vortox",
];

const ROLE_NAMES_RU: &[(&str, &str)] = &[
    ("washerwoman", "Прачка"),
    ("librarian", "Библиотекарь"),
    ("investigator", "Сыщик"),
    ("chef", "Повар"),
    ("empath", "Эмпат"),
    ("fortuneteller", "Гадалка"),
    ("undertaker", "Гробовщик"),
    ("monk", "Монах"),
    ("ravenkeeper", "Смотритель Воронов"),
    ("virgin", "Девственница"),
    ("slayer", "Истребитель"),
    ("soldier", "Солдат"),
    ("mayor", "Мэр"),
    ("butler", "Дворецкий"),
    ("drunk", "Пьяница"),
    ("recluse", "Затворник"),
    ("saint", "Святой"),
    ("poisoner", "Отравитель"),
    ("spy", "Шпион"),
    ("scarletwoman", "Блудница"),
    ("baron", "Барон"),
    ("imp", "Чёрт"),
    ("chambermaid", "Горничная"),
    ("courtier", "Придворный"),
    ("exorcist", "Экзорцист"),
    ("fool", "Шут"),
    ("gambler", "Азартный Игрок"),
    ("gossip", "Сплетница"),
    ("grandmother", "Бабушка"),
    ("innkeeper", "Трактирщик"),
    ("minstrel", "Менестрель"),
    ("pacifist", "Пацифист"),
    ("professor", "Профессор"),
    ("sailor", "Моряк"),
    ("tealady", "Травница"),
    ("goon", "Наёмник"),
    ("lunatic", "Безумец"),
    ("moonchild", "Дитя Луны"),
    ("tinker", "Механик"),
    ("assassin", "Ассасин"),
    ("devilsadvocate", "Адвокат Дьявола"),
    ("godfather", "Крёстный Отец"),
    ("mastermind", "Кукловод"),
    ("po", "По"),
    ("pukka", "Пукка"),
    ("shabaloth", "Шабалот"),
    ("zombuul", "Зомбул"),
    ("artist", "Художник"),
    ("clockmaker", "Часовщик"),
    ("dreamer", "Сновидец"),
    ("flowergirl", "Цветочница"),
    ("juggler", "Жонглёр"),
    ("mathematician", "Математик"),
    ("oracle", "Оракул"),
    ("philosopher", "Философ"),
    ("sage", "Мудрец"),
    ("savant", "Савант"),
    ("seamstress", "Швея"),
    ("snakecharmer", "Заклинатель Змей"),
    ("towncrier", "Глашатай"),
    ("barber", "Цирюльник"),
    ("klutz", "Растяпа"),
    ("mutant", "Уродец"),
    ("sweetheart", "Душечка"),
    ("cerenovus", "Цереновус"),
    ("eviltwin", "Злой Близнец"),
    ("pithag", "Яга"),
    ("witch", "Ведьма"),
    ("fanggu", "Фань Гу"),
    ("nodashii", "Но Даши"),
    ("vigormortis", "Вигормортис"),
    ("vortox", "Вортокс"),
];

fn role_label(role_id: Option<&str>) -> String {
    let Some(role_id) = role_id.filter(|id| !id.is_empty()) else {
        return "—".to_string();
    };
    if let Some((_, label)) = ROLE_NAMES_RU.iter().find(|(id, _)| *id == role_id) {
        return (*label).to_string();
    }
    registry::character(role_id).map_or_else(
        || role_id.to_string(),
        |character| character.name.to_string(),
    )
}

fn support_level(role_id: &str) -> Support {
    if SUPPORT_VERIFIED.contains(&role_id) {
        Support::Verified
    } else if SUPPORT_STORYTELLER.contains(&role_id) {
        Support::Storyteller
    } else {
        Support::Unsupported
    }
}

fn script_support(roles: &[String]) -> Value {
    let unique = dedupe(roles);
    let mut counts = [0u32; 3];
    let mut levels: Vec<(Wtf16, Value)> = Vec::new();
    for id in &unique {
        let level = support_level(id);
        let index = match level {
            Support::Verified => 0,
            Support::Storyteller => 1,
            Support::Unsupported => 2,
        };
        counts[index] += 1;
        levels.push((Wtf16::from_utf8(id), model::text_value(level.as_str())));
    }
    let jinxes = crate::jinx::script_jinxes(&unique);
    let interaction = crate::jinx::script_status(&unique);
    let level = if counts[2] > 0 || interaction == Some(Support::Unsupported) {
        "unsupported"
    } else if counts[1] > 0 || interaction == Some(Support::Storyteller) {
        "requires-storyteller-choice"
    } else {
        "verified"
    };
    let unknown: Vec<String> = unique
        .iter()
        .filter(|id| !is_supported_role(id))
        .cloned()
        .collect();
    model::object(vec![
        ("level", model::text_value(level)),
        (
            "counts",
            model::object(vec![
                ("verified", Value::Number(f64::from(counts[0]))),
                (
                    "requires-storyteller-choice",
                    Value::Number(f64::from(counts[1])),
                ),
                ("unsupported", Value::Number(f64::from(counts[2]))),
            ]),
        ),
        ("roles", Value::Object(levels)),
        ("unknown", strings(&unknown)),
        (
            "jinxes",
            Value::Array(jinxes.iter().map(|pair| jinx_value(pair)).collect()),
        ),
    ])
}

fn jinx_value(pair: &crate::jinx::JinxPair) -> Value {
    let mut roles = [pair.first.as_str(), pair.second.as_str()];
    roles.sort_unstable();
    let source = format!("docs/official/jinxes.json#{}/{}", roles[0], roles[1]);
    model::object(vec![
        (
            "roles",
            strings(&[roles[0].to_string(), roles[1].to_string()]),
        ),
        ("reason", model::text_value(&pair.reason)),
        ("source", model::text_value(&source)),
    ])
}

const DETAIL_KEYS: &[(&str, &str)] = &[
    ("goon", "roleSupport.goon"),
    ("lunatic", "roleSupport.lunatic"),
    ("tinker", "roleSupport.tinker"),
    ("pacifist", "roleSupport.pacifist"),
    ("mastermind", "roleSupport.mastermind"),
];

fn role_support_entries(roles: &[String]) -> Value {
    Value::Array(
        roles
            .iter()
            .map(|role_id| {
                let level = support_level(role_id);
                let status = match level {
                    Support::Verified => "verified",
                    Support::Storyteller => "host-choice",
                    Support::Unsupported => "unsupported",
                };
                let detail = DETAIL_KEYS
                    .iter()
                    .find(|(id, _)| id == role_id)
                    .map(|(_, key)| *key)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("roleSupport.detail.{}", level.as_str()));
                model::object(vec![
                    ("roleId", model::text_value(role_id)),
                    ("status", model::text_value(status)),
                    ("detail", model::text_value(&detail)),
                ])
            })
            .collect(),
    )
}

// ---------------------------------------------------------------------------
// Host choice helpers

fn requires_info_pair(version: Option<&str>) -> bool {
    matches!(
        version,
        None | Some("tb-bmr-snv-2026-11-18")
            | Some("tb-bmr-snv-2026-11-19")
            | Some("tb-bmr-snv-2026-11-20")
            | Some("tb-bmr-snv-2026-11-20.1")
            | Some("tb-bmr-snv-2026-11-21")
            | Some("tb-bmr-snv-2026-11-21.1")
            | Some("tb-bmr-snv-2026-11-23")
            | Some("tb-bmr-snv-2026-11-24")
            | Some("tb-bmr-snv-2026-12-02")
    )
}

fn validates_one_of_two(version: Option<&str>) -> bool {
    matches!(
        version,
        None | Some("tb-bmr-snv-2026-11-20.1")
            | Some("tb-bmr-snv-2026-11-21")
            | Some("tb-bmr-snv-2026-11-21.1")
            | Some("tb-bmr-snv-2026-11-23")
            | Some("tb-bmr-snv-2026-11-24")
            | Some("tb-bmr-snv-2026-12-02")
    )
}

fn case_for_step(args: &Value) -> String {
    let step = arg(args, "step");
    let role_id = step.and_then(|step| model::string(step, "roleId"));
    let role_id = role_id.and_then(|id| id.to_utf8().ok()).unwrap_or_default();
    if role_id == "flowergirl" {
        return "flowergirl-answer".to_string();
    }
    if role_id == "towncrier" {
        return "towncrier-answer".to_string();
    }
    let version = arg_string(args, "version");
    if (role_id == "dreamer" || role_id == "sage") && requires_info_pair(version.as_deref()) {
        return "information-pair".to_string();
    }
    if let Some(info) = arg(args, "info") {
        let impaired = model::boolean(info, "impaired");
        let falsified = model::boolean(info, "falsifiedSuffix");
        if impaired == Some(false) && falsified != Some(true) {
            return "registration-ambiguity".to_string();
        }
    }
    "false-information".to_string()
}

fn legal_registrations(role_id: Option<&str>) -> Vec<String> {
    match role_id {
        Some("spy") => vec!["good".to_string()],
        Some("recluse") => vec![
            "evil".to_string(),
            "demon".to_string(),
            "minion".to_string(),
        ],
        _ => Vec::new(),
    }
}

fn json_field<'a>(value: Option<&'a Value>, name: &str) -> Option<&'a Value> {
    value.and_then(|value| model::get(value, name))
}

fn json_text(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(text)) => text.to_utf8().ok(),
        _ => None,
    }
}

fn json_bool(value: Option<&Value>) -> Option<bool> {
    match value {
        Some(Value::Bool(value)) => Some(*value),
        _ => None,
    }
}

fn zero_answer_offered(info: &Value) -> bool {
    if json_bool(json_field(Some(info), "zero")) == Some(true) {
        return true;
    }
    model::array(info, "options")
        .iter()
        .any(|option| match option {
            Value::String(text) => text.to_utf8().as_deref() == Ok("zero"),
            Value::Number(number) => *number == 0.0,
            Value::Bool(value) => value.to_string() == "zero",
            _ => false,
        })
}

fn option_strings(info: &Value) -> Vec<String> {
    model::array(info, "options")
        .iter()
        .map(|option| match option {
            Value::String(text) => text.to_utf8().unwrap_or_default(),
            Value::Number(number) => number.to_string(),
            Value::Bool(value) => value.to_string(),
            _ => String::new(),
        })
        .collect()
}

fn pair_strings(value: Option<&Value>) -> Option<Vec<String>> {
    match value {
        Some(Value::Array(items)) => Some(
            items
                .iter()
                .map(|item| match item {
                    Value::String(text) => text.to_utf8().unwrap_or_default(),
                    Value::Number(number) => number.to_string(),
                    Value::Bool(value) => value.to_string(),
                    _ => String::new(),
                })
                .collect(),
        ),
        _ => None,
    }
}

fn player_exists(state: &Value, id: &str) -> bool {
    matches!(json_field(Some(state), "players"), Some(Value::Object(entries))
        if entries.iter().any(|(key, _)| key.to_utf8().as_deref() == Ok(id)))
}

fn given_is_legal(args: &Value) -> Result<Value, String> {
    let Some(info) = arg(args, "info") else {
        return Ok(Value::Bool(true));
    };
    let given = arg(args, "given");
    let state = arg(args, "state");
    let version = arg_string(args, "version");
    let needs_choice = json_bool(json_field(Some(info), "needsChoice")) == Some(true);
    let kind = json_text(json_field(Some(info), "kind")).unwrap_or_default();

    if validates_one_of_two(version.as_deref())
        && kind == "one-of-two"
        && (!needs_choice || given.is_some())
    {
        let Some(given) = given else {
            return Ok(Value::Bool(!needs_choice));
        };
        if json_bool(json_field(Some(given), "zero")) == Some(true) {
            if json_field(Some(given), "roleId").is_some_and(|value| !matches!(value, Value::Null))
            {
                return Ok(Value::Bool(false));
            }
            return Ok(Value::Bool(zero_answer_offered(info)));
        }
        let role_id = json_text(json_field(Some(given), "roleId")).unwrap_or_default();
        if role_id.is_empty() {
            return Ok(Value::Bool(false));
        }
        let options = option_strings(info);
        if needs_choice {
            if !options.contains(&role_id) {
                return Ok(Value::Bool(false));
            }
        } else if let Some(prepared) = json_text(json_field(Some(info), "roleId"))
            && role_id != prepared
        {
            return Ok(Value::Bool(false));
        }
        let Some(pair) = pair_strings(json_field(Some(given), "pair")) else {
            return Ok(Value::Bool(false));
        };
        if pair.len() != 2 || pair[0] == pair[1] {
            return Ok(Value::Bool(false));
        }
        if let Some(state) = state
            && !pair.iter().all(|id| player_exists(state, id))
        {
            return Ok(Value::Bool(false));
        }
        if !needs_choice
            && let Some(prepared) = pair_strings(json_field(Some(info), "pair"))
            && prepared.len() == 2
        {
            let mut prepared = prepared;
            let mut shown = pair.clone();
            prepared.sort();
            shown.sort();
            if prepared != shown {
                return Ok(Value::Bool(false));
            }
        }
        return Ok(Value::Bool(true));
    }
    if !needs_choice {
        return Ok(Value::Bool(true));
    }
    let Some(given) = given else {
        return Ok(Value::Bool(false));
    };
    let options = model::array(info, "options");
    if kind == "role-pair" || kind == "player-pair" {
        let pair = pair_strings(json_field(Some(given), "pair")).unwrap_or_default();
        if pair.len() != 2 || pair[0] == pair[1] {
            return Ok(Value::Bool(false));
        }
        return Ok(Value::Bool(option_strings(info).contains(&pair.join("|"))));
    }
    if kind == "number" {
        let Some(value) = json_field(Some(given), "value").and_then(|value| match value {
            Value::Number(number) => Some(*number),
            _ => None,
        }) else {
            return Ok(Value::Bool(false));
        };
        return Ok(Value::Bool(options.iter().any(|option| {
            match option {
                Value::Number(number) => *number == value,
                Value::String(text) => {
                    text.to_utf8()
                        .ok()
                        .and_then(|text| text.parse::<f64>().ok())
                        == Some(value)
                }
                _ => false,
            }
        })));
    }
    if kind == "yes-no" {
        let Some(value) = json_field(Some(given), "value").and_then(|value| json_bool(Some(value)))
        else {
            return Ok(Value::Bool(false));
        };
        return Ok(Value::Bool(options.iter().any(|option| match option {
            Value::Bool(option) => *option == value,
            _ => false,
        })));
    }
    if kind == "one-of-two" && json_bool(json_field(Some(given), "zero")) == Some(true) {
        if json_field(Some(given), "roleId").is_some_and(|value| !matches!(value, Value::Null)) {
            return Ok(Value::Bool(false));
        }
        return Ok(Value::Bool(zero_answer_offered(info)));
    }
    if kind == "character" || kind == "one-of-two" || kind == "role" {
        let role_id = json_text(json_field(Some(given), "roleId")).unwrap_or_default();
        return Ok(Value::Bool(option_strings(info).contains(&role_id)));
    }
    Ok(Value::Bool(options.is_empty()))
}

fn describe_registrations(args: &Value) -> Result<String, String> {
    let state =
        arg(args, "state").ok_or_else(|| "describeRegistrations requires a state".to_string())?;
    let registrations = arg(args, "registrations");
    let mut parts = Vec::new();
    if let Some(Value::Object(entries)) = registrations {
        for (player_id, value) in entries {
            let key = player_id.to_utf8().unwrap_or_default();
            let registration = json_text(Some(value)).unwrap_or_default();
            let player =
                json_field(Some(state), "players").and_then(|players| model::get(players, &key));
            let name = match player {
                Some(player) => {
                    let name = json_text(json_field(Some(player), "name")).unwrap_or_default();
                    if name.is_empty() {
                        let seat = model::number(player, "seat").unwrap_or_default();
                        format!("Игрок {seat}")
                    } else {
                        name
                    }
                }
                None => key.clone(),
            };
            parts.push(format!("{name} → {registration}"));
        }
    }
    Ok(if parts.is_empty() {
        "—".to_string()
    } else {
        parts.join(", ")
    })
}

fn current_at(state: &crate::State) -> DeadAt {
    if model::phase(state) == "day" {
        DeadAt {
            phase: AtPhase::Day,
            number: model::day_number(state)
                .max(model::night_number(state))
                .max(1),
        }
    } else {
        DeadAt {
            phase: AtPhase::Night,
            number: model::night_number(state).max(1),
        }
    }
}

fn registration_error(args: &Value) -> Result<Option<String>, String> {
    let state_value =
        arg(args, "state").ok_or_else(|| "registrationError requires a state".to_string())?;
    let state = crate::State::from_value(state_value.clone()).map_err(|error| error.to_string())?;
    let Some(Value::Object(entries)) = arg(args, "registrations") else {
        return Ok(None);
    };
    for (player_id, value) in entries {
        let key = player_id.to_utf8().unwrap_or_default();
        let Some(player) =
            json_field(Some(state_value), "players").and_then(|players| model::get(players, &key))
        else {
            return Ok(Some("Нет такого игрока для регистрации.".to_string()));
        };
        let role_id = json_text(json_field(Some(player), "roleId"));
        let legal = legal_registrations(role_id.as_deref());
        if legal.is_empty() {
            return Ok(Some("Этот персонаж не меняет регистрацию.".to_string()));
        }
        let id = json_text(json_field(Some(player), "id")).unwrap_or(key);
        if crate::effects::is_impaired(&state, &Wtf16::from_utf8(&id), current_at(&state)) {
            return Ok(Some(
                "Игрок отравлен или пьян: регистрация не действует.".to_string(),
            ));
        }
        let registration = json_text(Some(value)).unwrap_or_default();
        if !legal.contains(&registration) {
            return Ok(Some("Недопустимое значение регистрации.".to_string()));
        }
    }
    Ok(None)
}

// ---------------------------------------------------------------------------
// Argument helpers

fn arg<'a>(args: &'a Value, name: &str) -> Option<&'a Value> {
    model::get(args, name).filter(|value| !matches!(value, Value::Null))
}

fn arg_string(args: &Value, name: &str) -> Option<String> {
    match arg(args, name) {
        Some(Value::String(text)) => text.to_utf8().ok(),
        _ => None,
    }
}

fn arg_number(args: &Value, name: &str) -> Option<f64> {
    match arg(args, name) {
        Some(Value::Number(value)) => Some(*value),
        _ => None,
    }
}

fn arg_strings(args: &Value, name: &str) -> Vec<String> {
    value_strings(arg(args, name))
}

fn value_strings(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| match item {
                Value::String(text) => text.to_utf8().ok(),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn value_string(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(text)) => text.to_utf8().ok(),
        _ => None,
    }
}

fn godfather_outsider(args: &Value) -> Result<i32, String> {
    Ok(match arg_number(args, "godfatherOutsider") {
        Some(-1.0) => -1,
        _ => 1,
    })
}

fn strings(values: &[String]) -> Value {
    Value::Array(
        values
            .iter()
            .map(|value| model::text_value(value))
            .collect(),
    )
}

fn strings_str(values: &[&str]) -> Value {
    Value::Array(
        values
            .iter()
            .map(|value| model::text_value(value))
            .collect(),
    )
}
