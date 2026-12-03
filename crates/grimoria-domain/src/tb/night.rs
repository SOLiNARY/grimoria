//! Trouble Brewing night queue construction.
//!
//! The queue is the official nightsheet filtered to the seats in play. Step
//! completion and ability resolution are added by the character migration; the
//! queue itself is the host's ordered wake list.

use grimoria_wire::{Value, Wtf16};

use crate::kernel::ExecutionContext;
use crate::state::State;

use super::model::{self, object, set, text_value};
use super::roles::{self, Team};
use super::setup::add_setup_log;

fn make_system_step(night: u32, index: usize, system: &str) -> Value {
    let info_kind = match system {
        "minioninfo" => "minion-info",
        "demoninfo" => "demon-info",
        "demonchange" => "note",
        _ => "none",
    };
    object(vec![
        ("key", text_value(&format!("n{night}-{index}-{system}-all"))),
        ("kind", text_value("system")),
        ("system", text_value(system)),
        ("roleId", Value::Null),
        ("actorId", Value::Null),
        ("actorIds", Value::Array(Vec::new())),
        ("order", Value::Number(index as f64)),
        ("targetMode", text_value("none")),
        ("infoKind", text_value(info_kind)),
        ("targetIds", Value::Array(Vec::new())),
        ("given", Value::Null),
        ("result", Value::Null),
        ("note", Value::Null),
        ("pending", Value::Null),
        ("done", Value::Bool(false)),
        ("skipped", Value::Bool(false)),
        ("completedAt", Value::Null),
    ])
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum EditionShape {
    Tb,
    Bmr,
    Snv,
}

fn edition_shape(state: &State) -> EditionShape {
    if model::script_is_edition(state, "bmr") {
        EditionShape::Bmr
    } else if model::script_is_edition(state, "snv") {
        EditionShape::Snv
    } else {
        EditionShape::Tb
    }
}

#[derive(Clone, Copy, Default)]
struct StepMeta {
    optional: bool,
    can_kill: bool,
    can_resurrect: bool,
    note_key: Option<&'static str>,
    min: Option<usize>,
    max: Option<usize>,
}

fn bounds(target_mode: &str, meta: StepMeta) -> (usize, usize) {
    let default = match target_mode {
        "none" => 0,
        "two" => 2,
        _ => 1,
    };
    (meta.min.unwrap_or(default), meta.max.unwrap_or(default))
}

fn bmr_step_meta(role_id: &str, night: u32) -> StepMeta {
    match role_id {
        "assassin" => StepMeta {
            optional: true,
            can_kill: true,
            note_key: Some("note.bmr.assassin"),
            ..StepMeta::default()
        },
        "courtier" => StepMeta {
            optional: true,
            note_key: Some("note.bmr.courtier"),
            ..StepMeta::default()
        },
        "devilsadvocate" => StepMeta {
            note_key: Some(if night == 1 {
                "note.bmr.devilAdvocateFirst"
            } else {
                "note.bmr.devilAdvocateOther"
            }),
            ..StepMeta::default()
        },
        "exorcist" => StepMeta {
            note_key: Some("note.bmr.exorcist"),
            ..StepMeta::default()
        },
        "gambler" => StepMeta {
            note_key: Some("note.bmr.gambler"),
            ..StepMeta::default()
        },
        "godfather" if night > 1 => StepMeta {
            can_kill: true,
            note_key: Some("note.bmr.godfather"),
            ..StepMeta::default()
        },
        "gossip" => StepMeta {
            can_kill: true,
            note_key: Some("note.bmr.gossip"),
            ..StepMeta::default()
        },
        "grandmother" if night > 1 => StepMeta {
            note_key: Some("note.bmr.grandmotherDeath"),
            ..StepMeta::default()
        },
        "innkeeper" => StepMeta {
            note_key: Some("note.bmr.innkeeper"),
            ..StepMeta::default()
        },
        "lunatic" if night > 1 => StepMeta {
            note_key: Some("note.bmr.lunatic"),
            ..StepMeta::default()
        },
        "moonchild" => StepMeta {
            can_kill: true,
            note_key: Some("note.bmr.moonchild"),
            ..StepMeta::default()
        },
        "po" => StepMeta {
            can_kill: true,
            note_key: Some("note.bmr.po"),
            min: Some(0),
            max: Some(3),
            ..StepMeta::default()
        },
        "professor" => StepMeta {
            optional: true,
            can_resurrect: true,
            note_key: Some("note.bmr.professor"),
            ..StepMeta::default()
        },
        "pukka" => StepMeta {
            note_key: Some("note.bmr.pukka"),
            ..StepMeta::default()
        },
        "sailor" => StepMeta {
            note_key: Some("note.bmr.sailor"),
            ..StepMeta::default()
        },
        "shabaloth" => StepMeta {
            can_kill: true,
            can_resurrect: true,
            note_key: Some("note.bmr.shabaloth"),
            ..StepMeta::default()
        },
        "tinker" => StepMeta {
            can_kill: true,
            note_key: Some("note.bmr.tinker"),
            ..StepMeta::default()
        },
        "zombuul" => StepMeta {
            can_kill: true,
            note_key: Some("note.bmr.zombuul"),
            ..StepMeta::default()
        },
        _ => StepMeta::default(),
    }
}

fn sv_step_meta(role_id: &str) -> StepMeta {
    match role_id {
        "fanggu" | "nodashii" | "vigormortis" | "vortox" => StepMeta {
            can_kill: true,
            ..StepMeta::default()
        },
        "barber" | "philosopher" | "seamstress" => StepMeta {
            optional: true,
            ..StepMeta::default()
        },
        "moonchild" => StepMeta {
            can_kill: true,
            ..StepMeta::default()
        },
        _ => StepMeta::default(),
    }
}

fn make_role_step(
    state: &State,
    night: u32,
    index: usize,
    role_id: &str,
    actor: &Wtf16,
    info_kind: &str,
    target_mode: &str,
) -> Value {
    let actor_name = model::name_value(state, actor);
    let key = text_value(&format!(
        "n{night}-{index}-{role_id}-{}",
        actor.to_utf8().unwrap_or_default()
    ));
    let shape = edition_shape(state);
    if shape == EditionShape::Tb {
        return object(vec![
            ("key", key),
            ("kind", text_value("role")),
            ("roleId", text_value(role_id)),
            ("actorId", Value::String(actor.clone())),
            ("actorName", Value::String(actor_name)),
            ("actorAlive", Value::Bool(model::is_alive(state, actor))),
            ("order", Value::Number(index as f64)),
            ("targetMode", text_value(target_mode)),
            ("infoKind", text_value(info_kind)),
            ("targetIds", Value::Array(Vec::new())),
            ("redirectId", Value::Null),
            ("registrations", Value::Object(Vec::new())),
            ("given", Value::Null),
            ("result", Value::Null),
            ("note", Value::Null),
            ("pending", Value::Null),
            ("done", Value::Bool(false)),
            ("skipped", Value::Bool(false)),
            ("completedAt", Value::Null),
        ]);
    }
    let meta = match shape {
        EditionShape::Bmr => bmr_step_meta(role_id, night),
        EditionShape::Snv => sv_step_meta(role_id),
        EditionShape::Tb => StepMeta::default(),
    };
    let (min, max) = bounds(target_mode, meta);
    if shape == EditionShape::Bmr {
        return object(vec![
            ("key", key),
            ("kind", text_value("role")),
            ("bmr", Value::Bool(true)),
            ("roleId", text_value(role_id)),
            ("actorId", Value::String(actor.clone())),
            ("actorName", Value::String(actor_name)),
            ("actorAlive", Value::Bool(model::is_alive(state, actor))),
            ("order", Value::Number(index as f64)),
            ("targetMode", text_value(target_mode)),
            ("minTargets", Value::Number(min as f64)),
            ("maxTargets", Value::Number(max as f64)),
            ("infoKind", text_value(info_kind)),
            ("optional", Value::Bool(meta.optional)),
            ("canKill", Value::Bool(meta.can_kill)),
            ("canResurrect", Value::Bool(meta.can_resurrect)),
            ("note", Value::Null),
            ("noteKey", meta.note_key.map_or(Value::Null, text_value)),
            ("targetIds", Value::Array(Vec::new())),
            ("registrations", Value::Object(Vec::new())),
            ("given", Value::Null),
            ("result", Value::Null),
            ("pending", Value::Null),
            ("done", Value::Bool(false)),
            ("skipped", Value::Bool(false)),
            ("completedAt", Value::Null),
        ]);
    }
    object(vec![
        ("key", key),
        ("kind", text_value("role")),
        ("sv", Value::Bool(true)),
        ("roleId", text_value(role_id)),
        ("actorId", Value::String(actor.clone())),
        ("actorName", Value::String(actor_name)),
        ("actorAlive", Value::Bool(model::is_alive(state, actor))),
        ("order", Value::Number(index as f64)),
        ("targetMode", text_value(target_mode)),
        ("minTargets", Value::Number(min as f64)),
        ("maxTargets", Value::Number(max as f64)),
        ("infoKind", text_value(info_kind)),
        ("optional", Value::Bool(meta.optional)),
        ("canKill", Value::Bool(meta.can_kill)),
        ("targetIds", Value::Array(Vec::new())),
        ("given", Value::Null),
        ("result", Value::Null),
        ("note", Value::Null),
        ("pending", Value::Null),
        ("done", Value::Bool(false)),
        ("skipped", Value::Bool(false)),
        ("completedAt", Value::Null),
    ])
}

fn role_step_spec(role_id: &str, night: u32) -> (&'static str, &'static str) {
    match role_id {
        "washerwoman" | "librarian" | "investigator" => ("one-of-two", "none"),
        "chef" | "empath" => ("number", "none"),
        "fortuneteller" => ("yes-no", "two"),
        "undertaker" => ("character", "none"),
        "ravenkeeper" => ("character", "one-any"),
        "monk" => ("none", "one-other"),
        "butler" => ("none", "one-other"),
        "poisoner" => ("none", "one-any"),
        "juggler" => ("number", "none"),
        "clockmaker" => ("number", "none"),
        // "Each night, you learn how many players' abilities worked
        // abnormally since dawn" (Mathematician r3153); it reads the ledger
        // and takes no target.
        "mathematician" => ("number", "none"),
        "sailor" => ("none", "one-any"),
        "innkeeper" => ("none", "two"),
        "devilsadvocate" => ("none", "one-any"),
        "assassin" => ("none", "one-any"),
        "professor" => ("none", "one-any"),
        "shabaloth" => ("none", "two"),
        "po" => ("none", "po"),
        "pukka" => ("none", "one-any"),
        "fanggu" => ("none", "one-any"),
        "vigormortis" => ("none", "one-any"),
        "imp" => ("none", "one-any"),
        "zombuul" => ("none", "one-any"),
        // "Each night*, choose a player: they die" (Vortox r3017). The first
        // night is excluded by the registry's missing `first_night`.
        "vortox" => ("none", "one-any"),
        "nodashii" => ("none", "one-any"),
        "gambler" => ("none", "one-any"),
        "gossip" => ("none", "one-any"),
        // The first night is information; every later wake takes a victim.
        "godfather" if night > 1 => ("none", "one-any"),
        "godfather" => ("note", "none"),
        "exorcist" => ("none", "one-any"),
        // "Each night, choose a player: if they nominate tomorrow, they die"
        // (Witch r2682). Any seat may be cursed, dead or alive.
        "witch" => ("note", "one-any"),
        "courtier" => ("none", "none"),
        // "Each night, choose an alive player" (Snake Charmer r2905).
        "snakecharmer" => ("note", "one-any"),
        // "Each night, choose a player & a good character" (Cerenovus r3048).
        "cerenovus" => ("note", "one-any"),
        "chambermaid" => ("number", "two"),
        "lunatic" if night == 1 => ("note", "none"),
        "lunatic" => ("none", "one-any"),
        "grandmother" => ("character", "one-any"),
        "moonchild" => ("note", "one-any"),
        // "When you die, 1 player is drunk from now on" (Sweetheart r2704).
        "sweetheart" => ("note", "one-any"),
        // "If you died today or tonight, the Demon may choose 2 players ...
        // to swap characters" (Barber r1757). The dead Barber never wakes;
        // the Demon makes the choice at the death-triggered step.
        "barber" => ("note", "two"),
        // Dreamer r2904: "they point at any player"; the command rejects
        // their own seat, not the queue's target mode.
        "dreamer" => ("note", "one-any"),
        // "Each night except the first, wake the Oracle" (Oracle r2909).
        "oracle" => ("number", "none"),
        // "Each night*, choose a player & a character they become (if not in
        // play)" (Pit-Hag r2998). The character is the host's separate answer,
        // so only the player is a target here.
        "pithag" => ("note", "one-any"),
        // The twins only wake together on the first night to learn each other
        // (Evil Twin r3101); the pair is the Storyteller's stored choice.
        "eviltwin" => ("note", "none"),
        // Only a Demon kill inserts the Sage's death-triggered step (Sage
        // r3009); the pair of players is the host's answer.
        "sage" => ("note", "none"),
        // "Each night*, you learn if a Demon voted today" (Flowergirl r2907);
        // the answer comes from the ended day, so the step takes no target.
        "flowergirl" => ("yes-no", "none"),
        // "Each night except the first, you learn if a Minion nominated
        // today" (Town Crier r3145); the answer comes from the ended day, so
        // the step takes no target.
        "towncrier" => ("yes-no", "none"),
        // "Choose 2 players (not yourself)" (Seamstress r1999); the answer is
        // yes when both register the same alignment.
        "seamstress" => ("yes-no", "two"),
        // "Choose a good character: gain that ability. If this character is
        // in play, they are drunk" (Philosopher r2421); the character arrives
        // in `given.character`.
        "philosopher" => ("note", "none"),
        "spy" => ("grimoire", "none"),
        "scarletwoman" => ("none", "none"),
        _ => ("none", "none"),
    }
}

fn good_script_roles(state: &State) -> Value {
    Value::Array(
        model::script_roles(state)
            .into_iter()
            .filter(|role| {
                crate::registry::character(role).is_some_and(|character| {
                    matches!(character.team, Team::Townsfolk | Team::Outsider)
                })
            })
            .map(|role| text_value(&role))
            .collect(),
    )
}

fn living_with_role(state: &State, role_id: &str) -> Option<Wtf16> {
    model::first_actor(state, role_id)
}

/// Whether anybody died during one day. A registered death (the Zombuul's
/// first death) is marked DIED TODAY and also stops the Zombuul from waking.
fn someone_died_on_day(state: &State, day: u32) -> bool {
    model::array(state.value(), "deaths").iter().any(|death| {
        model::string_eq(death, "phase", "day") && model::integer(death, "number") == Some(day)
    })
}

/// The ordered role ids for one night, before seats and deaths are applied.
fn night_sequence(state: &State, night: u32) -> Vec<String> {
    let first = night == 1;
    let all_tb = model::script_roles(state).iter().all(|id| {
        crate::registry::character(id)
            .is_some_and(|character| character.edition == crate::registry::Edition::Tb)
    });
    if all_tb && crate::script::frozen_definition(state).is_none() {
        let sequence: &[&str] = if first {
            &roles::FIRST_NIGHT
        } else {
            &roles::OTHER_NIGHT
        };
        return sequence.iter().map(|role| (*role).to_string()).collect();
    }
    let mut ordered: Vec<(u32, String)> = Vec::new();
    if first {
        ordered.push((19, "minioninfo".to_string()));
        ordered.push((23, "demoninfo".to_string()));
    }
    for role_id in model::script_roles(state) {
        if let Some(position) = crate::script::night_position(state, &role_id, first) {
            ordered.push((position, role_id));
        }
    }
    ordered.sort_by_key(|(position, _)| *position);
    ordered.into_iter().map(|(_, role)| role).collect()
}

/// The Moonchild's one delayed wake: a dead holder whose death is unresolved.
/// The step is added after the scripted roles, so the curse lands after every
/// other nightly ability (Moonchild r1783).
fn moonchild_step(state: &State, night: u32, index: usize) -> Option<Value> {
    let actor = super::moonchild::pending(state)?;
    // The night step only resolves a choice made during the day; without a
    // public choice the Moonchild does not wake at all.
    super::moonchild::recorded_target(state, &actor)?;
    let blocked = model::get(state.value(), "night")
        .map(|night| model::string_ids(model::array(night, "blocked")))
        .unwrap_or_default();
    if blocked.contains(&actor) {
        return None;
    }
    let (info_kind, target_mode) = role_step_spec("moonchild", night);
    let mut step = make_role_step(
        state,
        night,
        index,
        "moonchild",
        &actor,
        info_kind,
        target_mode,
    );
    if let Some(target) = super::moonchild::recorded_target(state, &actor) {
        set(
            &mut step,
            "targetIds",
            Value::Array(vec![Value::String(target)]),
        );
    }
    set(&mut step, "actorAlive", Value::Bool(false));
    set(&mut step, "deadTonight", Value::Bool(true));
    Some(step)
}

/// Roles whose printed night slot is a death trigger, never a normal wake; a
/// borrowed ability must not wake a living Philosopher for them.
const NO_BORROWED_WAKE: [&str; 5] = ["sage", "sweetheart", "moonchild", "ravenkeeper", "barber"];

/// The printed slot of the borrowed ability's normal wake on this night.
fn borrowed_wake_index(state: &State, night: u32, character: &str) -> Option<usize> {
    if NO_BORROWED_WAKE.contains(&character) {
        return None;
    }
    night_sequence(state, night)
        .iter()
        .position(|role| role.as_str() == character)
}

/// Builds the borrowed ability's wake for the current night. A first-night-only
/// ability chosen on a later night resolves right after the Philosopher's own
/// step (Philosopher r2421).
fn borrowed_wake_step(
    state: &State,
    night: u32,
    actor: &Wtf16,
    character: &str,
    chosen_now: bool,
    after_order: Option<f64>,
) -> Option<Value> {
    let sequence = night_sequence(state, night);
    let (slot, order) = match borrowed_wake_index(state, night, character) {
        Some(index) => (index, index as f64),
        None => {
            if !chosen_now
                || night == 1
                || crate::script::night_position(state, character, true).is_none()
            {
                return None;
            }
            (sequence.len(), after_order? + 0.1)
        }
    };
    let (info_kind, target_mode) = role_step_spec(character, night);
    let mut step = make_role_step(state, night, slot, character, actor, info_kind, target_mode);
    set(&mut step, "order", Value::Number(order));
    Some(step)
}

/// Inserts a newly built step into the state's queue by its `order`. A step
/// whose key already exists is skipped, matching the TypeScript guard: a
/// self-choice copy must not duplicate the step being completed.
fn insert_queue_step(state: &mut State, step: Value) {
    if let Some(key) = model::string(&step, "key")
        && night_queue(state)
            .iter()
            .any(|existing| model::string(existing, "key").as_ref() == Some(&key))
    {
        return;
    }
    let order = model::number(&step, "order").unwrap_or(f64::INFINITY);
    model::with_state_object(state, |root| {
        if let Some(queue) = model::field_mut(root, "night")
            .and_then(|night| model::field_mut(night, "queue"))
            .and_then(|value| match value {
                Value::Array(items) => Some(items),
                _ => None,
            })
        {
            let at = queue
                .iter()
                .position(|existing| {
                    model::number(existing, "order").is_some_and(|value| value > order)
                })
                .unwrap_or(queue.len());
            queue.insert(at, step);
        }
    });
}

/// Inserts a step into a freshly built queue by its `order`.
fn insert_built_step(steps: &mut Vec<Value>, step: Value) {
    let order = model::number(&step, "order").unwrap_or(f64::INFINITY);
    let at = steps
        .iter()
        .position(|existing| model::number(existing, "order").is_some_and(|value| value > order))
        .unwrap_or(steps.len());
    steps.insert(at, step);
}

fn mixed_script(state: &State) -> bool {
    let mut edition = None;
    for role in model::script_roles(state) {
        let Some(character) = crate::registry::character(&role) else {
            continue;
        };
        match edition {
            None => edition = Some(character.edition),
            Some(previous) if previous != character.edition => return true,
            Some(_) => {}
        }
    }
    false
}

fn key_rank(step: &Value) -> f64 {
    model::string(step, "key")
        .and_then(|value| value.to_utf8().ok())
        .and_then(|key| {
            key.split('-')
                .nth(1)
                .and_then(|value| value.parse::<f64>().ok())
        })
        .unwrap_or(0.0)
}

fn step_edition(step: &Value) -> f64 {
    let Some(role) = model::string(step, "roleId").and_then(|value| value.to_utf8().ok()) else {
        return 0.0;
    };
    match crate::registry::character(&role).map(|character| character.edition) {
        Some(crate::registry::Edition::Bmr) => 1.0,
        Some(crate::registry::Edition::Snv) => 2.0,
        _ => 0.0,
    }
}

/// Mirrors the TypeScript mixedStepRank: system introductions and every
/// printed role use the shared nightsheet position; an unprinted step keeps a
/// stable position after the printed ones.
fn mixed_rank(step: &Value, night: u32) -> f64 {
    if let Some(system) = model::string(step, "system").and_then(|value| value.to_utf8().ok()) {
        if system == "minioninfo" || system == "demoninfo" {
            return crate::catalog::official_night_rank(&system, 1)
                .map_or(1000.0, |rank| rank as f64);
        }
        if system == "demonchange" {
            return model::number(step, "order").unwrap_or(1000.0);
        }
    }
    if let Some(role) = model::string(step, "roleId").and_then(|value| value.to_utf8().ok())
        && let Some(rank) = crate::catalog::official_night_rank(&role, night)
    {
        return rank as f64;
    }
    1000.0 + step_edition(step) * 100.0 + key_rank(step) / 100.0
}

/// Keeps the edition-local step keys and rewrites the order to the shared
/// nightsheet rank, exactly like normalizeMixedQueue in the TypeScript oracle.
fn normalize_mixed_steps(steps: &[Value], night: u32) -> Vec<Value> {
    let mut ranked: Vec<(f64, f64, String, Value)> = steps
        .iter()
        .map(|step| {
            let rank = mixed_rank(step, night);
            let order = model::number(step, "order").unwrap_or(0.0);
            let key = model::string(step, "key")
                .and_then(|value| value.to_utf8().ok())
                .unwrap_or_default();
            (rank, order, key, step.clone())
        })
        .collect();
    ranked.sort_by(|left, right| {
        left.0
            .partial_cmp(&right.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(
                left.1
                    .partial_cmp(&right.1)
                    .unwrap_or(std::cmp::Ordering::Equal),
            )
            .then(left.2.cmp(&right.2))
    });
    ranked
        .into_iter()
        .map(|(rank, _, _, mut step)| {
            set(&mut step, "order", Value::Number(rank));
            step
        })
        .collect()
}

/// Builds the queue for the current night number.
pub fn build_queue(state: &State) -> Vec<Value> {
    if model::boolean(
        model::get(state.value(), "script").unwrap_or(&Value::Null),
        "manualOnly",
    ) == Some(true)
    {
        return Vec::new();
    }
    let night = model::night_number(state).max(1);
    let first = night == 1;
    let shape = edition_shape(state);
    let blocked = model::get(state.value(), "night")
        .map(|night| model::string_ids(model::array(night, "blocked")))
        .unwrap_or_default();
    let is_blocked = |id: &Wtf16| blocked.iter().any(|blocked| blocked == id);
    let role_blocked = |role_id: &str| {
        blocked
            .iter()
            .any(|id| id.to_utf8().as_deref() == Ok(role_id))
    };
    let sequence = night_sequence(state, night);
    let size = model::order(state).len();
    let living = model::living_ids(state);
    let mut steps = Vec::new();
    for (index, role_id) in sequence.iter().enumerate() {
        let role_id = role_id.as_str();
        if role_blocked(role_id) {
            continue;
        }
        // The Scarlet Woman is passive; her succession resolves when the Demon
        // dies, not as a nightly wake. The TypeScript queue omits this entry.
        if role_id == "scarletwoman" {
            continue;
        }
        // The Grandmother only learns her grandchild on the first night; her
        // other-night reminder is the Demon-kill condition, not a wake.
        if role_id == "grandmother" && !first {
            continue;
        }
        if role_id == "minioninfo" {
            if !first || size < 7 {
                continue;
            }
            let minions: Vec<Wtf16> = living
                .iter()
                .filter(|id| {
                    model::player_role(state, id)
                        .as_deref()
                        .and_then(roles::team_of)
                        == Some(Team::Minion)
                })
                .cloned()
                .collect();
            let demon = living.iter().find(|id| {
                model::player_role(state, id)
                    .as_deref()
                    .and_then(roles::team_of)
                    == Some(Team::Demon)
            });
            if minions.is_empty() || demon.is_none() {
                continue;
            }
            let mut step = make_system_step(night, index, "minioninfo");
            set(
                &mut step,
                "actorIds",
                Value::Array(minions.into_iter().map(Value::String).collect()),
            );
            set(
                &mut step,
                "demonId",
                demon.map_or(Value::Null, |id| Value::String(id.clone())),
            );
            steps.push(step);
            continue;
        }
        if role_id == "demoninfo" {
            if !first || size < 7 {
                continue;
            }
            // The badge team check is edition-bound; resolve the real Demon
            // through the registry so Bad Moon Rising Demons are found too.
            let demon = living.iter().find(|id| {
                model::player_role(state, id)
                    .as_deref()
                    .is_some_and(super::lunatic::is_demon_role)
            });
            let Some(demon) = demon else {
                continue;
            };
            let mut step = make_system_step(night, index, "demoninfo");
            set(
                &mut step,
                "actorIds",
                Value::Array(vec![Value::String(demon.clone())]),
            );
            set(&mut step, "demonId", Value::String(demon.clone()));
            if let Some(lunatic) = super::lunatic::living(state) {
                set(&mut step, "lunaticId", Value::String(lunatic));
            }
            set(
                &mut step,
                "bluffs",
                model::get(state.value(), "bluffs")
                    .cloned()
                    .unwrap_or(Value::Array(Vec::new())),
            );
            steps.push(step);
            continue;
        }
        if role_id == "undertaker" && model::execution_death(state, night - 1).is_none() {
            continue;
        }
        if role_id == "ravenkeeper" {
            let died_tonight = model::ordered(state)
                .into_iter()
                .find(|(_, player)| {
                    model::effective_role(player).as_deref() == Some("ravenkeeper")
                        && !model::boolean(player, "alive").unwrap_or(false)
                        && model::get(player, "deadAt").is_some_and(|dead_at| {
                            model::string_eq(dead_at, "phase", "night")
                                && model::integer(dead_at, "number") == Some(night)
                        })
                })
                .map(|(id, _)| id);
            if let Some(actor) = died_tonight {
                if is_blocked(&actor) {
                    continue;
                }
                let mut step =
                    make_role_step(state, night, index, role_id, &actor, "character", "one-any");
                set(&mut step, "actorAlive", Value::Bool(false));
                set(&mut step, "deadTonight", Value::Bool(true));
                steps.push(step);
            }
            continue;
        }
        if role_id == "moonchild" {
            // The Moonchild never wakes while alive; a pending death is queued
            // after the scripted roles below.
            continue;
        }
        if role_id == "sweetheart" {
            // The Sweetheart only wakes after dying this night or the
            // preceding day (Sweetheart r2704).
            let Some(actor) = super::sweetheart::died_recently(state, night) else {
                continue;
            };
            if is_blocked(&actor) {
                continue;
            }
            let (info_kind, target_mode) = role_step_spec(role_id, night);
            let mut step =
                make_role_step(state, night, index, role_id, &actor, info_kind, target_mode);
            set(&mut step, "actorAlive", Value::Bool(false));
            set(&mut step, "deadTonight", Value::Bool(true));
            steps.push(step);
            continue;
        }
        if role_id == "barber" {
            // The Barber only wakes after their own sober death today or
            // tonight (Barber r1757).
            let Some(actor) = super::barber::died_recently(state, night) else {
                continue;
            };
            // The Demon makes the swap, so no step exists without a living
            // Demon (Barber r1757).
            let demon_alive = model::ordered(state).into_iter().any(|(id, player)| {
                model::role_of(&player)
                    .as_deref()
                    .and_then(crate::registry::team_of)
                    == Some(crate::registry::Team::Demon)
                    && model::is_alive(state, &id)
            });
            if !demon_alive {
                continue;
            }
            if is_blocked(&actor) {
                continue;
            }
            let (info_kind, target_mode) = role_step_spec(role_id, night);
            let mut step =
                make_role_step(state, night, index, role_id, &actor, info_kind, target_mode);
            set(&mut step, "actorAlive", Value::Bool(false));
            set(&mut step, "deadTonight", Value::Bool(true));
            steps.push(step);
            continue;
        }
        if role_id == "sage" {
            // The Sage knows nothing while alive; only a Demon kill inserts
            // the death-triggered step at her official slot.
            continue;
        }
        // "If just 3 players live, you lose this ability" (Witch r2682).
        if role_id == "witch" && living.len() <= 3 {
            continue;
        }
        let actor = match living_with_role(state, role_id) {
            Some(actor) => actor,
            // A Minion killed by the Vigormortis keeps acting at its printed
            // slot while the Vigormortis lives (r3015).
            None => match super::vigormortis::retained_actor(state, role_id) {
                Some(actor) => actor,
                None => continue,
            },
        };
        if is_blocked(&actor) {
            continue;
        }
        // The Chambermaid does not wake when fewer than two other players can
        // be chosen (Chambermaid r2966).
        if role_id == "chambermaid" && !super::chambermaid::can_wake(state, &actor) {
            continue;
        }
        // The Gossip only wakes after a true statement for the previous day.
        if role_id == "gossip" && !super::gossip::wakes(state, night) {
            continue;
        }
        // The Juggler answers once, on the night after their guessing day.
        if role_id == "juggler" && !super::juggler::wakes(state, &actor, night) {
            continue;
        }
        // "Once per game" (Seamstress r1999): a spent holder never wakes again.
        if role_id == "seamstress" && super::seamstress::spent(state, &actor) {
            continue;
        }
        // A spent Philosopher keeps the borrowed ability but never chooses
        // again (Philosopher r2421).
        if role_id == "philosopher" && super::philosopher::spent(state, &actor) {
            continue;
        }
        // The Godfather learns the Outsiders on the first night and otherwise
        // only wakes after an Outsider died during the day.
        if role_id == "godfather" && !first && !super::godfather::wakes(state, night) {
            continue;
        }
        if role_id == "assassin" && model::used_flag(state, &actor, "assassin") {
            continue;
        }
        if role_id == "courtier" && model::used_flag(state, &actor, "courtier") {
            continue;
        }
        if role_id == "professor" && model::used_flag(state, &actor, "professor") {
            continue;
        }
        if role_id == "zombuul" && someone_died_on_day(state, night.saturating_sub(1)) {
            continue;
        }
        // A Lunatic who believes they are the Zombuul stays asleep after a day
        // with a death, exactly like the real Zombuul (Lunatic r3112).
        if role_id == "lunatic" && super::lunatic::skips_wake(state, night) {
            continue;
        }
        let (info_kind, target_mode) = role_step_spec(role_id, night);
        let mut step = make_role_step(state, night, index, role_id, &actor, info_kind, target_mode);
        // TS `bmr.ts:339` copies the public day choice onto the night step.
        if role_id == "moonchild"
            && let Some(target) = model::player(state, &actor)
                .and_then(|player| model::get(player, "used"))
                .and_then(|used| model::string(used, "moonchildTarget"))
        {
            set(
                &mut step,
                "targetIds",
                Value::Array(vec![Value::String(target)]),
            );
        }
        if shape == EditionShape::Bmr && matches!(role_id, "courtier" | "gambler") {
            set(
                &mut step,
                "roleChoices",
                Value::Array(
                    model::script_roles(state)
                        .into_iter()
                        .map(|role| text_value(&role))
                        .collect(),
                ),
            );
        }
        if shape == EditionShape::Bmr
            && role_id == "exorcist"
            && let Some(target) = super::exorcist::previous_target(state, &actor)
        {
            set(&mut step, "previousTarget", Value::String(target));
        }
        if shape == EditionShape::Snv {
            if matches!(role_id, "philosopher" | "cerenovus") {
                set(&mut step, "roleChoices", good_script_roles(state));
            } else if role_id == "pithag" {
                set(
                    &mut step,
                    "roleChoices",
                    Value::Array(
                        model::script_roles(state)
                            .into_iter()
                            .map(|role| text_value(&role))
                            .collect(),
                    ),
                );
            }
        }
        if role_id == "tinker" {
            set(&mut step, "noteKey", text_value(super::tinker::NOTE_KEY));
        }
        if role_id == "lunatic" {
            super::lunatic::configure_step(state, night, &mut step);
        }
        if role_id == "po" {
            super::po::configure_step(state, &actor, &mut step);
        }
        if super::lunatic::is_demon_role(role_id) && super::lunatic::living(state).is_some() {
            // TS marks a Demon step as a note while a Lunatic is in play; the
            // report itself is written when the Lunatic completes.
            set(&mut step, "infoKind", text_value("note"));
        }
        if role_id == "undertaker" {
            let latest = model::array(state.value(), "executions").last().cloned();
            let death = latest.as_ref().and_then(|execution| {
                let id = model::string(execution, "deathId")?;
                model::array(state.value(), "deaths")
                    .iter()
                    .find(|death| model::string(death, "id").as_ref() == Some(&id))
            });
            if let Some(death) = death {
                set(
                    &mut step,
                    "executedId",
                    Value::String(model::string(death, "playerId").unwrap_or_default()),
                );
                set(
                    &mut step,
                    "executedRoleId",
                    model::string(death, "roleId").map_or(Value::Null, Value::String),
                );
            }
        }
        steps.push(step);
    }
    // Tinker r1782: "You might die at any time." The role never wakes and has
    // no printed first-night slot, so the host's open step is appended after
    // the scripted roles (first-night start under FIRST_NIGHT_TINKER).
    if first
        && let Some(actor) = living_with_role(state, "tinker")
        && !is_blocked(&actor)
    {
        // The TypeScript reference appends the first-night Tinker step at the
        // sequence length, after every scripted role.
        let index = sequence.len();
        let mut step = make_role_step(state, night, index, "tinker", &actor, "none", "none");
        set(&mut step, "noteKey", text_value(super::tinker::NOTE_KEY));
        steps.push(step);
    }
    if let Some(step) = moonchild_step(state, night, steps.len()) {
        steps.push(step);
    }
    // A previously chosen ability wakes again at its own printed slot
    // (Philosopher r2421).
    for (actor, player) in model::ordered(state) {
        if !model::boolean(&player, "alive").unwrap_or(false)
            || model::effective_role(&player).as_deref() != Some("philosopher")
        {
            continue;
        }
        let Some(character) = super::philosopher::borrowed(state, &actor) else {
            continue;
        };
        if steps.iter().any(|step| {
            model::string_eq(step, "roleId", &character)
                && model::string(step, "actorId").as_ref() == Some(&actor)
        }) {
            continue;
        }
        if let Some(step) = borrowed_wake_step(state, night, &actor, &character, false, None) {
            insert_built_step(&mut steps, step);
        }
    }
    if mixed_script(state) {
        return normalize_mixed_steps(&steps, night);
    }
    steps
}

pub fn insert_demon_change_night(state: &mut State, context: &mut ExecutionContext) {
    let night = model::night_number(state).max(1);
    let key = format!("n{night}-3.5-demonchange-all");
    if night_queue(state)
        .iter()
        .any(|step| model::string_eq(step, "key", &key))
    {
        return;
    }
    let step = object(vec![
        ("key", text_value(&key)),
        ("kind", text_value("system")),
        ("system", text_value("demonchange")),
        ("roleId", Value::Null),
        ("actorId", Value::Null),
        ("actorIds", Value::Array(Vec::new())),
        ("order", Value::Number(3.5)),
        ("targetMode", text_value("none")),
        ("infoKind", text_value("note")),
        ("targetIds", Value::Array(Vec::new())),
        ("given", Value::Null),
        ("result", Value::Null),
        (
            "note",
            text_value(
                "Демон сменился. Разбудите нового Демона и покажите жетон Чёрта. Новый Демон не действует этой ночью повторно.",
            ),
        ),
        ("pending", Value::Null),
        ("done", Value::Bool(false)),
        ("skipped", Value::Bool(false)),
        ("completedAt", Value::Null),
        ("noteKey", text_value("note.demonChanged")),
    ]);
    model::with_state_object(state, |root| {
        if let Some(queue) = model::field_mut(root, "night")
            .and_then(|night| model::field_mut(night, "queue"))
            .and_then(|value| match value {
                Value::Array(items) => Some(items),
                _ => None,
            })
        {
            let at = queue
                .iter()
                .position(|existing| {
                    model::get(existing, "order")
                        .and_then(|value| match value {
                            Value::Number(value) => Some(*value),
                            _ => None,
                        })
                        .is_some_and(|value| value > 3.5)
                })
                .unwrap_or(queue.len());
            queue.insert(at, step);
        }
    });
    let _ = context;
}

pub fn insert_death_step(state: &mut State, role_id: &str, actor: &Wtf16) {
    if night_queue(state).iter().any(|step| {
        model::string_eq(step, "roleId", role_id)
            && model::string(step, "actorId").as_ref() == Some(actor)
    }) {
        return;
    }
    let night = model::night_number(state).max(1);
    // The frozen definition governs the printed slot when it exists; the
    // static table is only the legacy fallback.
    let index = night_sequence(state, night)
        .iter()
        .position(|role| role.as_str() == role_id)
        .or_else(|| roles::OTHER_NIGHT.iter().position(|role| *role == role_id))
        .unwrap_or_else(|| night_queue(state).len());
    let (info_kind, target_mode) = role_step_spec(role_id, night);
    let mut step = make_role_step(state, night, index, role_id, actor, info_kind, target_mode);
    // TS adds `deadTonight` only to the Ravenkeeper's inserted wake
    // (`night.ts:485`); the other death-triggered roles get no extra field.
    if role_id == "ravenkeeper" {
        set(&mut step, "deadTonight", Value::Bool(true));
    }
    let order = index as f64;
    model::with_state_object(state, |root| {
        if let Some(queue) = model::field_mut(root, "night")
            .and_then(|night| model::field_mut(night, "queue"))
            .and_then(|value| match value {
                Value::Array(items) => Some(items),
                _ => None,
            })
        {
            let at = queue
                .iter()
                .position(|existing| {
                    model::get(existing, "order")
                        .and_then(|value| match value {
                            Value::Number(value) => Some(*value),
                            _ => None,
                        })
                        .is_some_and(|value| value > order)
                })
                .unwrap_or(queue.len());
            queue.insert(at, step);
        }
    });
}

/// Re-opens or inserts the wake of a player resurrected during the night when
/// their printed night position is still ahead of the ability that revived
/// them. A death-pruned step is revived instead of duplicated.
pub fn insert_resurrected_step(state: &mut State, actor: &Wtf16, after_order: f64) {
    let Some(role_id) = model::player_role(state, actor) else {
        return;
    };
    // The Sage never wakes normally; a Demon kill already inserted her
    // death-triggered step, and resurrection does not add another.
    if role_id == "sage" {
        return;
    }
    let night = model::night_number(state).max(1);
    let sequence = night_sequence(state, night);
    let Some(index) = sequence.iter().position(|role| role == &role_id) else {
        // A first-night-only character has no other-night position; the
        // Professor wakes them as soon as he goes to sleep (Professor r1775).
        let Some(_) = crate::script::night_position(state, &role_id, true) else {
            return;
        };
        let (info_kind, target_mode) = role_step_spec(&role_id, night);
        let mut step = make_role_step(
            state,
            night,
            sequence.len(),
            &role_id,
            actor,
            info_kind,
            target_mode,
        );
        model::set(&mut step, "order", Value::Number(after_order + 0.5));
        model::with_state_object(state, |root| {
            if let Some(queue) = model::field_mut(root, "night")
                .and_then(|night| model::field_mut(night, "queue"))
                .and_then(|value| match value {
                    Value::Array(items) => Some(items),
                    _ => None,
                })
            {
                let at = queue
                    .iter()
                    .position(|existing| {
                        model::get(existing, "order")
                            .and_then(|value| match value {
                                Value::Number(value) => Some(*value),
                                _ => None,
                            })
                            .is_some_and(|value| value > after_order + 0.5)
                    })
                    .unwrap_or(queue.len());
                queue.insert(at, step);
            }
        });
        return;
    };
    if index as f64 <= after_order {
        return;
    }
    let mut reopened = false;
    model::with_state_object(state, |root| {
        if let Some(night) = model::field_mut(root, "night")
            && let Some(queue) = model::array_mut(night, "queue")
            && let Some(step) = queue.iter_mut().find(|step| {
                model::string_eq(step, "kind", "role")
                    && model::string(step, "actorId").as_ref() == Some(actor)
            })
        {
            model::set(step, "done", Value::Bool(false));
            model::set(step, "skipped", Value::Bool(false));
            model::set(step, "completedAt", Value::Null);
            model::set(step, "note", Value::Null);
            model::set(step, "noteKey", Value::Null);
            model::set(step, "noteVars", Value::Null);
            reopened = true;
        }
    });
    if reopened {
        return;
    }
    let (info_kind, target_mode) = role_step_spec(&role_id, night);
    let step = make_role_step(state, night, index, &role_id, actor, info_kind, target_mode);
    let order = index as f64;
    model::with_state_object(state, |root| {
        if let Some(queue) = model::field_mut(root, "night")
            .and_then(|night| model::field_mut(night, "queue"))
            .and_then(|value| match value {
                Value::Array(items) => Some(items),
                _ => None,
            })
        {
            let at = queue
                .iter()
                .position(|existing| {
                    model::get(existing, "order")
                        .and_then(|value| match value {
                            Value::Number(value) => Some(*value),
                            _ => None,
                        })
                        .is_some_and(|value| value > order)
                })
                .unwrap_or(queue.len());
            queue.insert(at, step);
        }
    });
}

/// Rebuilds a changed seat's unfinished wake: the old character's pending step
/// is retired, and the new character's step is added when its printed slot is
/// still ahead of the current one. A slot already passed is not retroactive.
pub fn requeue_after_role_change(state: &mut State, actor: &Wtf16) {
    requeue_for_role(state, actor, false);
}

/// The shared requeue. `suppress_insert` still retires the actor opened steps
/// for the previous character, but adds no wake for the new one.
pub fn requeue_for_role(state: &mut State, actor: &Wtf16, suppress_insert: bool) {
    if model::phase(state) != "night" || !model::is_alive(state, actor) {
        return;
    }
    let Some(role_id) = model::player_role(state, actor) else {
        return;
    };
    // A newly created living Sage has no normal wake; a later Demon kill
    // inserts the death-triggered step.
    if role_id == "sage" {
        return;
    }
    let night = model::night_number(state).max(1);
    let sequence = night_sequence(state, night);
    let current_order = current_step(state).and_then(|step| model::number(&step, "order"));
    for step in night_queue(state) {
        if model::boolean(&step, "done").unwrap_or(false)
            || model::boolean(&step, "skipped").unwrap_or(false)
            || model::string(&step, "actorId").as_ref() != Some(actor)
            || model::string_eq(&step, "roleId", &role_id)
        {
            continue;
        }
        if let Some(key) = model::string(&step, "key").and_then(|key| key.to_utf8().ok()) {
            update_step_fields(state, &key, vec![("skipped", Value::Bool(true))]);
        }
    }
    // ponytail: role-specific wake conditions (Ravenkeeper, Undertaker) are
    // not re-evaluated here; the role module gates its own step.
    let Some(index) = sequence.iter().position(|role| role == &role_id) else {
        return;
    };
    if suppress_insert {
        return;
    }
    let Some(current_order) = current_order else {
        return;
    };
    if index as f64 <= current_order {
        return;
    }
    if night_queue(state).iter().any(|step| {
        model::string(step, "actorId").as_ref() == Some(actor)
            && model::string_eq(step, "roleId", &role_id)
            && !model::boolean(step, "done").unwrap_or(false)
            && !model::boolean(step, "skipped").unwrap_or(false)
    }) {
        return;
    }
    let (info_kind, target_mode) = role_step_spec(&role_id, night);
    let step = make_role_step(state, night, index, &role_id, actor, info_kind, target_mode);
    let order = index as f64;
    model::with_state_object(state, |root| {
        if let Some(queue) = model::field_mut(root, "night")
            .and_then(|night| model::field_mut(night, "queue"))
            .and_then(|value| match value {
                Value::Array(items) => Some(items),
                _ => None,
            })
        {
            let at = queue
                .iter()
                .position(|existing| {
                    model::number(existing, "order").is_some_and(|value| value > order)
                })
                .unwrap_or(queue.len());
            queue.insert(at, step);
        }
    });
}

/// Adds the created first-night "start knowing" wake right after the step
/// that created the character (INFO-006, Glossary r3168). The caller gates it
/// on the frozen-definition ruleset.
pub fn insert_created_first_night_step(state: &mut State, actor: &Wtf16, after_order: f64) {
    if model::phase(state) != "night" || !model::is_alive(state, actor) {
        return;
    }
    let Some(role_id) = model::player_role(state, actor) else {
        return;
    };
    let night = model::night_number(state).max(1);
    if night <= 1
        || crate::script::night_position(state, &role_id, true).is_none()
        // A character with a slot tonight keeps it (or missed it); the helper
        // is only for first-night-only abilities created mid-game (INFO-006).
        || night_sequence(state, night)
            .iter()
            .any(|role| role == &role_id)
    {
        return;
    }
    if night_queue(state).iter().any(|step| {
        model::string(step, "actorId").as_ref() == Some(actor)
            && model::string_eq(step, "roleId", &role_id)
            && !model::boolean(step, "done").unwrap_or(false)
            && !model::boolean(step, "skipped").unwrap_or(false)
    }) {
        return;
    }
    let (info_kind, target_mode) = role_step_spec(&role_id, night);
    let slot = night_queue(state).len();
    let mut step = make_role_step(state, night, slot, &role_id, actor, info_kind, target_mode);
    set(&mut step, "order", Value::Number(after_order + 0.1));
    model::with_state_object(state, |root| {
        if let Some(queue) = model::field_mut(root, "night")
            .and_then(|night| model::field_mut(night, "queue"))
            .and_then(|value| match value {
                Value::Array(items) => Some(items),
                _ => None,
            })
        {
            let at = queue
                .iter()
                .position(|existing| {
                    model::number(existing, "order").is_some_and(|value| value > after_order + 0.1)
                })
                .unwrap_or(queue.len());
            queue.insert(at, step);
        }
    });
}

/// Begins the current night and stores its queue.
pub fn start_night(state: &mut State, context: &mut ExecutionContext) -> Result<(), String> {
    if model::phase(state) == "night" && !night_queue(state).is_empty() {
        return Ok(());
    }
    if model::setup_roles(state).is_empty() {
        return Err("Сначала раздайте роли.".to_string());
    }
    if model::ordered(state)
        .iter()
        .any(|(_, player)| model::role_of(player).is_none())
    {
        return Err("Раздайте роли всем игрокам.".to_string());
    }
    model::set_text(state, "phase", "night");
    let night = model::night_number(state).max(1);
    model::with_state_object(state, |root| {
        let night_value = super::model::field_mut(root, "night").expect("night exists");
        set(night_value, "number", Value::Number(f64::from(night)));
        set(night_value, "demonChanged", Value::Bool(false));
        set(night_value, "currentIndex", Value::Number(0.0));
        model::remove(night_value, "woke");
        model::remove(night_value, "blocked");
    });
    let mut queue = build_queue(state);
    // Tinker r1782 permits the death at any time, so the first night has the
    // step from `FIRST_NIGHT_TINKER` onward; older journals keep their queue.
    if night == 1 && !crate::rulesets::builds_first_night_tinker(context.ruleset) {
        queue.retain(|step| !model::string_eq(step, "roleId", "tinker"));
    }
    model::with_state_object(state, |root| {
        let night_value = super::model::field_mut(root, "night").expect("night exists");
        set(night_value, "queue", Value::Array(queue));
    });
    super::model::with_state_object(state, |root| {
        if let Some(day) = super::model::field_mut(root, "day") {
            set(day, "number", Value::Number(f64::from(night)));
        }
        if let Some(setup) = super::model::field_mut(root, "setup") {
            set(setup, "ready", Value::Bool(true));
        }
    });
    // The No Dashii's neighbours are poisoned from the first night on, even
    // though the Demon only wakes from the second (No Dashii r3158).
    super::nodashii::reconcile(state);
    add_setup_log(
        state,
        context,
        "phase",
        &format!("Ночь {night}"),
        "Разбудите роли по порядку. Не называйте роли вслух.",
        None,
        false,
    );
    Ok(())
}

pub fn night_queue(state: &State) -> Vec<Value> {
    model::get(state.value(), "night")
        .map(|night| model::array(night, "queue").to_vec())
        .unwrap_or_default()
}

/// The players who woke tonight to use an ability.
pub fn woke_tonight(state: &State) -> Vec<Wtf16> {
    // Roles printed as a choice or a consequence do not wake (Chambermaid
    // r2966, wake-facts in the TypeScript reference).
    const NOT_A_WAKE: &[&str] = &[
        "gossip",
        "tinker",
        "moonchild",
        "barber",
        "sweetheart",
        "klutz",
    ];
    let blocked = model::get(state.value(), "night")
        .map(|night| model::string_ids(model::array(night, "blocked")))
        .unwrap_or_default();
    let mut woke: Vec<Wtf16> = Vec::new();
    for step in night_queue(state) {
        if model::boolean(&step, "skipped").unwrap_or(false) {
            continue;
        }
        let role = model::string(&step, "roleId")
            .and_then(|value| value.to_utf8().ok())
            .unwrap_or_default();
        if NOT_A_WAKE.contains(&role.as_str()) {
            continue;
        }
        let Some(actor) = model::string(&step, "actorId") else {
            continue;
        };
        if blocked.contains(&actor) {
            continue;
        }
        if !woke.contains(&actor) {
            woke.push(actor);
        }
    }
    woke
}

/// Marks one player or role id as blocked for the current night.
pub fn block_step(state: &mut State, id: &Wtf16) {
    model::with_state_object(state, |root| {
        let Some(night) = model::field_mut(root, "night") else {
            return;
        };
        let mut blocked = model::string_ids(model::array(night, "blocked"));
        if !blocked.contains(id) {
            blocked.push(id.clone());
        }
        set(
            night,
            "blocked",
            Value::Array(blocked.into_iter().map(Value::String).collect()),
        );
    });
}

pub fn current_step(state: &State) -> Option<Value> {
    night_queue(state).into_iter().find(|step| {
        !model::boolean(step, "done").unwrap_or(false)
            && !model::boolean(step, "skipped").unwrap_or(false)
    })
}

/// One completion failure: a rejection or a required Storyteller choice.
#[derive(Clone, Debug)]
pub enum StepProblem {
    Rejected {
        error_code: &'static str,
        reason: String,
    },
    Choice {
        choice: Value,
        reason: String,
        error_code: Option<&'static str>,
    },
}

impl StepProblem {
    fn rejected(error_code: &'static str, reason: impl Into<String>) -> Self {
        Self::Rejected {
            error_code,
            reason: reason.into(),
        }
    }
}

fn step_index(state: &State, key: &str) -> Option<usize> {
    night_queue(state)
        .iter()
        .position(|step| model::string_eq(step, "key", key))
}

#[allow(clippy::too_many_arguments)]
fn add_effect(
    state: &mut State,
    context: &mut ExecutionContext,
    kind: &str,
    source: &Wtf16,
    target: &Wtf16,
    expires_phase: &str,
    expires_number: u32,
    replace: bool,
) {
    let number = model::night_number(state).max(1);
    if replace {
        model::with_state_object(state, |root| {
            if let Some(effects) = model::array_mut(root, "effects") {
                for effect in effects.iter_mut() {
                    if model::string_eq(effect, "kind", kind)
                        && model::string(effect, "sourceId").as_ref() == Some(source)
                    {
                        model::set(effect, "active", Value::Bool(false));
                    }
                }
            }
        });
    }
    let count = model::array(state.value(), "effects").len();
    let effect = object(vec![
        (
            "id",
            text_value(&format!("eff-{}-{}", count + 1, context.next_id_suffix(4))),
        ),
        ("kind", text_value(kind)),
        ("sourceId", Value::String(source.clone())),
        ("targetId", Value::String(target.clone())),
        (
            "start",
            object(vec![
                ("phase", text_value("night")),
                ("number", Value::Number(f64::from(number))),
            ]),
        ),
        (
            "expires",
            object(vec![
                ("phase", text_value(expires_phase)),
                ("number", Value::Number(f64::from(expires_number))),
            ]),
        ),
        ("active", Value::Bool(true)),
    ]);
    model::with_state_object(state, |root| model::push(root, "effects", effect));
}

fn parse_id(value: Option<&Value>) -> Option<Wtf16> {
    match value {
        Some(Value::String(value)) => Some(value.clone()),
        _ => None,
    }
}

fn parse_ids(value: Option<&Value>) -> Vec<Wtf16> {
    match value {
        Some(Value::Array(values)) => values
            .iter()
            .filter_map(|value| match value {
                Value::String(value) => Some(value.clone()),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// Reads a character id from a bare string or an answer object.
fn character_answer(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(value)) => value.to_utf8().ok(),
        Some(value) => model::string(value, "character")
            .or_else(|| model::string(value, "roleId"))
            .or_else(|| model::string(value, "chosenRoleId"))
            .and_then(|value| value.to_utf8().ok()),
        None => None,
    }
}

fn parse_registrations(value: Option<&Value>) -> super::registration::Registrations {
    crate::state::entries(value.unwrap_or(&Value::Null))
        .map(|fields| {
            fields
                .iter()
                .filter_map(|(id, value)| match value {
                    Value::String(value) => value.to_utf8().ok().map(|value| (id.clone(), value)),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Completes one step from the host's options.
pub fn complete_step(
    state: &mut State,
    context: &mut ExecutionContext,
    key: &str,
    options: &Value,
) -> Result<Value, StepProblem> {
    let index = step_index(state, key)
        .ok_or_else(|| StepProblem::rejected("error.36", "Шаг не найден."))?;
    let step = night_queue(state)[index].clone();
    if model::boolean(&step, "done").unwrap_or(false) {
        return Err(StepProblem::rejected("error.46", "Шаг уже выполнен."));
    }
    let blocked = model::get(state.value(), "night")
        .map(|night| model::string_ids(model::array(night, "blocked")))
        .unwrap_or_default();
    if let Some(actor) = model::string(&step, "actorId")
        && blocked.iter().any(|blocked| blocked == &actor)
    {
        return Err(StepProblem::rejected(
            "error.52",
            "Этот игрок не просыпается этой ночью: шаг заблокирован.",
        ));
    }
    let role = model::string(&step, "roleId").and_then(|value| value.to_utf8().ok());
    let actor = model::string(&step, "actorId");
    // The day transition builds the queue without passing through
    // `start_night`, so refresh the No Dashii's poison before the first
    // ability of the night resolves (No Dashii r3158).
    super::nodashii::reconcile(state);
    let targets = parse_ids(model::get(options, "targetIds"));
    let given = model::get(options, "given")
        .filter(|value| !matches!(value, Value::Null))
        .cloned();
    let registrations = parse_registrations(model::get(options, "registrations"));
    let redirect = parse_id(model::get(options, "redirectId"));
    let poison = parse_id(model::get(options, "poisonId"));
    let drunk_id = parse_id(model::get(options, "drunkId"));
    // The Shabaloth's optional regurgitation. The command pipeline forwards
    // `resurrectId` on the legacy completeStep path; completeNightStep carries
    // it inside `given`, so both shapes are accepted.
    let resurrect = parse_id(model::get(options, "resurrectId")).or_else(|| {
        model::get(options, "given").and_then(|given| parse_id(model::get(given, "resurrectId")))
    });
    let death_ids = parse_ids(model::get(options, "deathIds"));

    if model::string_eq(&step, "kind", "system") {
        let system = model::string(&step, "system")
            .and_then(|value| value.to_utf8().ok())
            .unwrap_or_default();
        let given = if system == "minioninfo" {
            object(vec![
                ("kind", text_value("minion-info")),
                (
                    "demonId",
                    model::get(&step, "demonId").cloned().unwrap_or(Value::Null),
                ),
                (
                    "actorIds",
                    model::get(&step, "actorIds")
                        .cloned()
                        .unwrap_or(Value::Array(Vec::new())),
                ),
            ])
        } else if system == "demoninfo" {
            object(vec![
                ("kind", text_value("demon-info")),
                (
                    "bluffs",
                    model::get(&step, "bluffs")
                        .cloned()
                        .unwrap_or(Value::Array(Vec::new())),
                ),
                (
                    "lunaticId",
                    model::get(&step, "lunaticId")
                        .cloned()
                        .unwrap_or(Value::Null),
                ),
                (
                    "actorIds",
                    model::get(&step, "actorIds")
                        .cloned()
                        .unwrap_or(Value::Array(Vec::new())),
                ),
            ])
        } else {
            object(vec![
                ("kind", text_value("note")),
                (
                    "text",
                    model::get(&step, "note")
                        .filter(|note| !matches!(note, Value::Null))
                        .cloned()
                        .unwrap_or_else(|| text_value("Шаг выполнен.")),
                ),
            ])
        };
        let completed = mark_step(
            state,
            context,
            key,
            &targets,
            Some(given),
            None,
            false,
            None,
        )
        .ok_or_else(|| StepProblem::rejected("error.36", "Шаг не найден."))?;
        let (title, detail) = if system == "minioninfo" {
            (
                "Знакомство Приспешников",
                "Информация показана.".to_string(),
            )
        } else if system == "demonchange" {
            (
                "Смена Демона",
                model::string(&step, "note")
                    .and_then(|note| note.to_utf8().ok())
                    .unwrap_or_default(),
            )
        } else {
            ("Знакомство Демона", "Информация показана.".to_string())
        };
        add_setup_log(state, context, "night", title, &detail, None, true);
        return Ok(completed);
    }

    let mode = model::string(&step, "targetMode")
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    match mode.as_str() {
        "one-any" | "one-other" => {
            // The first-night Lunatic points at as many players as there are
            // Minions, so its step takes its bounds from `minTargets` and
            // `maxTargets` instead of the generic one-target rule.
            let (min, max) = if role.as_deref() == Some("lunatic") {
                super::lunatic::bounds(&step)
            } else {
                (1, 1)
            };
            let duplicate = targets
                .iter()
                .enumerate()
                .any(|(at, target)| targets[..at].contains(target));
            if targets.len() < min || targets.len() > max || duplicate {
                let (code, reason) = if max > 1 {
                    ("error.41", "Выберите нужное число разных игроков.")
                } else {
                    ("error.39", "Выберите одну цель.")
                };
                return Err(StepProblem::rejected(code, reason));
            }
            if mode == "one-other" && Some(&targets[0]) == actor.as_ref() {
                return Err(StepProblem::rejected("error.40", "Нельзя выбрать себя."));
            }
        }
        "po" => {
            // The printed Po chooses nobody or one player, then exactly three
            // after a no-one night. The Lunatic shown the Po only pretends:
            // its bounds stay zero to one and nothing dies either way.
            let (min, max) = super::lunatic::bounds(&step);
            let duplicate = targets
                .iter()
                .enumerate()
                .any(|(at, target)| targets[..at].contains(target));
            if targets.len() < min || targets.len() > max || duplicate {
                return Err(StepProblem::rejected(
                    "error.41",
                    "Выберите нужное число разных игроков.",
                ));
            }
        }
        "two" | "two-other" => {
            if targets.len() != 2 || targets[0] == targets[1] {
                return Err(StepProblem::rejected(
                    "error.41",
                    "Выберите двух разных игроков.",
                ));
            }
            if mode == "two-other" && actor.as_ref().is_some_and(|actor| targets.contains(actor)) {
                return Err(StepProblem::rejected("error.40", "Нельзя выбрать себя."));
            }
        }
        "one-character" => {
            if !targets.is_empty() {
                return Err(StepProblem::rejected("error.39", "Шаг не берёт цель."));
            }
        }
        "player-character" => {
            if targets.len() != 1 {
                return Err(StepProblem::rejected("error.39", "Выберите одну цель."));
            }
        }
        _ => {
            if !targets.is_empty() {
                return Err(StepProblem::rejected("error.39", "Шаг не берёт цель."));
            }
        }
    }
    if matches!(role.as_deref(), Some("dreamer" | "seamstress"))
        && actor.as_ref().is_some_and(|actor| targets.contains(actor))
    {
        return Err(StepProblem::rejected("error.40", "Нельзя выбрать себя."));
    }
    for target in &targets {
        if model::player(state, target).is_none() {
            return Err(StepProblem::rejected("error.31", "Цель не найдена."));
        }
    }
    // The Chambermaid chooses two players who register as alive, never herself
    // (Chambermaid r2966).
    if role.as_deref() == Some("chambermaid")
        && let Some(problem) = super::chambermaid::target_problem(state, actor.as_ref(), &targets)
    {
        return Err(StepProblem::rejected(
            problem.error_code(),
            problem.reason(),
        ));
    }
    // The grandchild is a good Townsfolk or Outsider (Grandmother r2978).
    if role.as_deref() == Some("grandmother")
        && let Some((error_code, reason)) = super::grandmother::target_problem(state, &targets)
    {
        return Err(StepProblem::rejected(error_code, reason));
    }

    let character_given = if matches!(mode.as_str(), "one-character" | "player-character")
        || matches!(
            role.as_deref(),
            Some("pithag" | "philosopher" | "courtier" | "gambler")
        ) {
        let character = character_answer(given.as_ref()).or_else(|| {
            model::string(options, "roleId")
                .or_else(|| model::string(options, "chosenRoleId"))
                .and_then(|value| value.to_utf8().ok())
        });
        if let Some(character) = character {
            if !super::registration::character_in_script(state, &character) {
                return Err(StepProblem::rejected("error.31", "Персонаж не найден."));
            }
            Some(object(vec![("character", text_value(&character))]))
        } else if matches!(
            role.as_deref(),
            Some("philosopher" | "courtier" | "gambler")
        ) {
            None
        } else {
            return Err(StepProblem::rejected("error.39", "Выберите персонажа."));
        }
    } else {
        None
    };

    // The Goon makes its first chooser drunk before that ability resolves, so
    // the chooser's information is already the drunk answer (Goon r2977).
    let chose_goon_character = role.as_deref() == Some("courtier")
        && character_given
            .as_ref()
            .and_then(|given| model::string(given, "character"))
            .and_then(|character| character.to_utf8().ok())
            .as_deref()
            == Some("goon");
    let goon = super::goon::trigger(state, &step, &targets, chose_goon_character);

    let info = if role.as_deref() == Some("clockmaker") {
        super::clockmaker::info(state, actor.as_ref())
    } else if role.as_deref() == Some("mathematician") {
        super::mathematician::info(state, actor.as_ref())
    } else if role.as_deref() == Some("chambermaid") {
        super::chambermaid::info(state, actor.as_ref(), &targets)
    } else if role.as_deref() == Some("grandmother") {
        super::grandmother::info(state, actor.as_ref(), targets.first())
    } else if role.as_deref() == Some("towncrier") {
        super::towncrier::info(state, actor.as_ref())
    } else if role.as_deref() == Some("juggler") {
        actor
            .as_ref()
            .map(|actor| super::juggler::info(state, actor))
            .unwrap_or(super::information::Info::None)
    } else if role.as_deref() == Some("oracle") {
        super::oracle::info(state, actor.as_ref(), &registrations)
    } else if role.as_deref() == Some("sage") {
        // The pre-pair journal kept a free-text Sage answer; that answer is
        // accepted as written (Sage r3009, `INFO_PAIR` ruleset).
        if crate::rulesets::requires_info_pair(context.ruleset) {
            super::sage::info(state, actor.as_ref())
        } else {
            super::information::Info::None
        }
    } else if role.as_deref() == Some("flowergirl") {
        super::flowergirl::info(state, actor.as_ref())
    } else if role.as_deref() == Some("seamstress") {
        super::seamstress::info(state, actor.as_ref(), &targets, &registrations)
    } else {
        super::information::info_for_step(state, &step, &targets, &registrations)
    };
    // The Sage's pair is the host's answer; only a pair the current answer
    // allows may complete the step (Sage r3009).
    if role.as_deref() == Some("sage")
        && crate::rulesets::requires_info_pair(context.ruleset)
        && let Some(given) = given.as_ref()
        && let Err(reason) = super::sage::accept(&info, given)
    {
        return Err(StepProblem::Choice {
            choice: object(vec![
                ("kind", text_value("info")),
                ("options", Value::Array(info.options())),
                ("context", info.to_value()),
            ]),
            reason,
            error_code: Some("error.66"),
        });
    }
    let strict_pair = crate::rulesets::validates_one_of_two_answer(context.ruleset);
    if strict_pair
        && given.as_ref().is_some_and(|given| {
            model::string(given, "kind")
                .and_then(|value| value.to_utf8().ok())
                .as_deref()
                == Some("one-of-two")
                && !matches!(model::get(given, "zero"), Some(Value::Bool(true)))
                && !matches!(model::get(given, "pair"), Some(Value::Array(pair)) if pair.len() == 2)
        })
    {
        return Err(StepProblem::Choice {
            choice: object(vec![
                ("kind", text_value("info")),
                ("options", Value::Array(info.options())),
                ("context", info.to_value()),
            ]),
            reason: "Выберите один из предложенных вариантов.".to_string(),
            error_code: Some("error.66"),
        });
    }
    let edition_step = model::boolean(&step, "sv").unwrap_or(false)
        || model::boolean(&step, "bmr").unwrap_or(false);
    if !edition_step && info.needs_choice() {
        let accepted = given.as_ref().and_then(|given| {
            super::information::accept_given(&info, Some(given), strict_pair).ok()
        });
        if accepted.is_none() {
            let reason = if given.is_some() {
                "Выберите один из предложенных вариантов."
            } else {
                "Требуется решение ведущего."
            };
            return Err(StepProblem::Choice {
                choice: object(vec![
                    ("kind", text_value("info")),
                    ("options", Value::Array(info.options())),
                    ("context", info.to_value()),
                ]),
                reason: reason.to_string(),
                error_code: given.as_ref().map(|_| "error.66"),
            });
        }
    }

    let pending = None;
    let result = info.to_value();
    if let (Some(role), Some(actor)) = (role.as_deref(), actor.as_ref()) {
        match role {
            // An information step: the number is built above and writes no
            // state beyond the completed step itself.
            "chambermaid" => {}
            // The once-per-game flag is set when the answer resolves.
            "grandmother" => {
                if let Some(target) = targets.first() {
                    super::grandmother::remember(state, target);
                }
            }
            "seamstress" => {
                if super::seamstress::spent(state, actor) {
                    return Err(StepProblem::rejected(
                        "error.30",
                        "Способность уже использована.",
                    ));
                }
                model::mark_used(state, actor, "seamstress");
            }
            // "Once per game, at night, choose a good character: gain that
            // ability. If this character is in play, they are drunk"
            // (Philosopher r2421). The chosen ability is stored on the seat and
            // wakes later the same night; a self-choice makes the chooser
            // drunk and must not duplicate the completed step.
            "philosopher" => {
                // The Philosopher may decline; declining spends nothing.
                let Some(character) = character_given
                    .as_ref()
                    .and_then(|given| model::string(given, "character"))
                    .and_then(|value| value.to_utf8().ok())
                else {
                    update_step_fields(
                        state,
                        key,
                        vec![
                            ("note", text_value("Способность не использована.")),
                            ("noteKey", text_value("note.abilityUnused")),
                        ],
                    );
                    return Ok(night_queue(state)
                        .into_iter()
                        .find(|step| model::string_eq(step, "key", key))
                        .unwrap_or(Value::Null));
                };
                let outcome = match super::philosopher::resolve(
                    state,
                    actor,
                    &character,
                    crate::rulesets::keeps_philosopher_drunk(context.ruleset),
                ) {
                    Err(problem) => {
                        return Err(StepProblem::rejected(problem.error_code, problem.reason));
                    }
                    Ok(outcome) => outcome,
                };
                // A self-choice adds a drunk to the chooser, so the post-state
                // impairment check cannot judge whether the ability worked.
                update_step_fields(
                    state,
                    key,
                    vec![(
                        "abilityWorked",
                        Value::Bool(!matches!(outcome, super::philosopher::Outcome::Impaired)),
                    )],
                );
                if matches!(
                    outcome,
                    super::philosopher::Outcome::Held | super::philosopher::Outcome::Gained
                ) {
                    let after_order = model::number(&step, "order");
                    if let Some(borrowed) = borrowed_wake_step(
                        state,
                        model::night_number(state).max(1),
                        actor,
                        &character,
                        true,
                        after_order,
                    ) {
                        insert_queue_step(state, borrowed);
                    }
                }
            }
            // The fake attack has no effect. The choice is stored on the
            // Lunatic's seat and copied onto the real Demon's queued step;
            // the first night's Minion tips are not an attack and are not
            // reported (Lunatic r3112).
            "lunatic" => {
                if model::night_number(state) > 1 {
                    super::lunatic::record_choice(state, actor, &targets);
                    super::lunatic::report_to_demon(state, &targets);
                }
            }
            "poisoner" => {
                if !crate::effects::is_impaired(state, actor, crate::effects::state_at(state))
                    && let Some(target) = targets.first()
                {
                    add_effect(
                        state,
                        context,
                        "poison",
                        actor,
                        target,
                        "night",
                        model::night_number(state).max(1) + 1,
                        true,
                    );
                }
            }
            "sailor" => {
                let Some(target) = targets.first() else {
                    return Err(StepProblem::rejected("error.36", "Выберите цель."));
                };
                let Some(drunk) = drunk_id
                    .as_ref()
                    .filter(|id| *id == actor || *id == target)
                    .cloned()
                else {
                    return Err(StepProblem::Choice {
                        choice: object(vec![
                            ("kind", text_value("sailor-drunk")),
                            (
                                "options",
                                Value::Array(vec![
                                    Value::String(actor.clone()),
                                    Value::String(target.clone()),
                                ]),
                            ),
                        ]),
                        reason: "Выберите, кто пьян до заката: Моряк или цель.".to_string(),
                        error_code: None,
                    });
                };
                if !crate::effects::is_impaired(state, actor, crate::effects::state_at(state)) {
                    add_effect(
                        state,
                        context,
                        "drunk",
                        actor,
                        &drunk,
                        "night",
                        model::night_number(state).max(1) + 1,
                        true,
                    );
                }
            }
            "sweetheart" => {
                if let Some(target) = targets.first()
                    && !crate::effects::is_impaired(state, actor, crate::effects::state_at(state))
                {
                    super::sweetheart::mark_drunk(state, actor, target);
                }
            }
            // Barber r1757: the Demon swaps two characters. The alignments
            // stay with the seats, so the swap never moves a team.
            "barber" => {
                if targets.len() == 2 {
                    for target in &targets {
                        if model::player_role(state, target)
                            .as_deref()
                            .and_then(crate::registry::team_of)
                            == Some(crate::registry::Team::Demon)
                        {
                            return Err(StepProblem::rejected(
                                "error.53",
                                "Демон не может выбрать другого Демона.",
                            ));
                        }
                    }
                    let _ = super::barber::swap(state, &targets[0], &targets[1]);
                    if crate::rulesets::requeues_created_first_night(context.ruleset) {
                        let after_order = model::number(&step, "order").unwrap_or(0.0);
                        for target in &targets {
                            insert_created_first_night_step(state, target, after_order);
                        }
                    }
                }
            }
            "courtier" => {
                if model::used_flag(state, actor, "courtier") {
                    return Err(StepProblem::rejected(
                        "error.30",
                        "Способность уже использована.",
                    ));
                }
                // The Courtier may decline; declining spends nothing.
                if let Some(character) = character_given
                    .as_ref()
                    .and_then(|given| model::string(given, "character"))
                {
                    super::courtier::resolve(state, &step, actor, &character);
                }
            }
            "snakecharmer" => {
                let Some(target) = targets.first() else {
                    return Err(StepProblem::rejected("error.36", "Выберите цель."));
                };
                if !model::is_alive(state, target) {
                    return Err(StepProblem::rejected(
                        "error.55",
                        "Нельзя выбрать мёртвого игрока.",
                    ));
                }
                super::snakecharmer::resolve(state, actor, target);
                if crate::rulesets::requeues_created_first_night(context.ruleset) {
                    let after_order = model::number(&step, "order").unwrap_or(0.0);
                    insert_created_first_night_step(state, actor, after_order);
                    insert_created_first_night_step(state, target, after_order);
                }
            }
            // "They point at any player and at any Townsfolk or Outsider icon"
            // (Cerenovus r3048): the character is the host's answer, optional
            // and refused when it is not a good character of the script.
            "cerenovus" => {
                let character = character_answer(given.as_ref()).or_else(|| {
                    model::string(options, "roleId")
                        .or_else(|| model::string(options, "chosenRoleId"))
                        .and_then(|value| value.to_utf8().ok())
                });
                if let Some(character) = character {
                    let good = crate::registry::character(&character)
                        .is_some_and(|definition| definition.team.is_good())
                        && super::registration::character_in_script(state, &character);
                    if !good {
                        return Err(StepProblem::rejected(
                            "error.2",
                            "Выберите доброго персонажа из сценария.",
                        ));
                    }
                    if let Some(target) = targets.first() {
                        if super::cerenovus::resolve(state, actor, target, &character) {
                            let (note_key, note_text, note_vars) =
                                super::cerenovus::note(state, target, &character);
                            update_step_fields(
                                state,
                                key,
                                vec![
                                    ("note", text_value(&note_text)),
                                    ("noteKey", note_key.map_or(Value::Null, text_value)),
                                    ("noteVars", note_vars),
                                ],
                            );
                        } else if crate::rulesets::warns_impaired_cerenovus(context.ruleset) {
                            // A drunk or poisoned Cerenovus still ends the step:
                            // warn instead of silently falling through.
                            update_step_fields(
                                state,
                                key,
                                vec![
                                    (
                                        "note",
                                        text_value(
                                            "Способность не сработала: Цереновус отравлен или пьян.",
                                        ),
                                    ),
                                    ("noteKey", text_value("note.abilityFailed")),
                                    ("noteVars", Value::Null),
                                ],
                            );
                        }
                    }
                }
            }
            // "Each night, choose a player: if they nominate tomorrow, they
            // die" (Witch r2682). The curse is spent on the nomination.
            "witch" => {
                if let Some(target) = targets.first() {
                    super::witch::curse(state, actor, target);
                }
            }
            "assassin" => {
                if model::used_flag(state, actor, "assassin") {
                    return Err(StepProblem::rejected(
                        "error.29",
                        "Способность уже использована.",
                    ));
                }
                let Some(target) = targets.first() else {
                    return Err(StepProblem::rejected("error.36", "Выберите цель."));
                };
                if !model::is_alive(state, target) {
                    return Err(StepProblem::rejected("error.36", "Цель должна быть жива."));
                }
                model::mark_used(state, actor, "assassin");
                // The Goon's granted drunk is the Assassin's only impairment:
                // the printed attack still lands (Goon r2977).
                let suspended = if goon.as_ref().is_some_and(|trigger| trigger.sole_impairment) {
                    super::goon::suspend_grant(state, actor)
                } else {
                    Vec::new()
                };
                // TS resolves the Assassin as an ability death, not a Demon
                // attack: cause "ability" with the BMR flags.
                if !crate::effects::is_impaired(state, actor, crate::effects::state_at(state))
                    || goon.as_ref().is_some_and(|trigger| trigger.sole_impairment)
                {
                    let night = model::night_number(state).max(1);
                    super::death::kill_with(
                        state, context, target, "ability", "night", night, true,
                    );
                    model::with_state_object(state, |root| {
                        if let Some(deaths) = model::array_mut(root, "deaths")
                            && let Some(death) = deaths.last_mut()
                        {
                            model::set(death, "demon", Value::Bool(false));
                            model::set(death, "ability", text_value("assassin"));
                            model::set(death, "bmr", Value::Bool(true));
                            model::set(death, "bypassProtection", Value::Bool(true));
                        }
                    });
                }
                super::goon::restore_grant(state, &suspended);
            }
            "innkeeper" => {
                if targets.len() != 2 {
                    return Err(StepProblem::rejected("error.36", "Выберите двух игроков."));
                }
                if !crate::effects::is_impaired(state, actor, crate::effects::state_at(state)) {
                    for target in &targets {
                        add_effect(
                            state,
                            context,
                            "safe",
                            actor,
                            target,
                            "day",
                            model::night_number(state).max(1),
                            false,
                        );
                    }
                    if let Some(drunk) = drunk_id.as_ref().filter(|id| targets.contains(id)) {
                        add_effect(
                            state,
                            context,
                            "drunk",
                            actor,
                            drunk,
                            "night",
                            model::night_number(state).max(1) + 1,
                            true,
                        );
                    }
                }
            }
            "devilsadvocate" => {
                let Some(target) = targets.first() else {
                    return Err(StepProblem::rejected("error.36", "Выберите цель."));
                };
                if !model::is_alive(state, target) {
                    return Err(StepProblem::rejected("error.36", "Цель должна быть жива."));
                }
                let last = model::player(state, actor)
                    .and_then(|player| model::get(player, "used"))
                    .and_then(|used| model::get(used, "devilsadvocate"))
                    .and_then(|value| match value {
                        Value::String(text) => text.to_utf8().ok(),
                        _ => None,
                    });
                let target_text = target.to_utf8().ok();
                if last.as_ref() == target_text.as_ref() {
                    return Err(StepProblem::rejected(
                        "error.36",
                        "Нельзя выбрать того же игрока, что прошлой ночью.",
                    ));
                }
                model::with_player(state, actor, |player| {
                    if let Some(used) = model::field_mut(player, "used") {
                        model::set(used, "devilsadvocate", Value::String(target.clone()));
                    } else {
                        model::set(
                            player,
                            "used",
                            object(vec![("devilsadvocate", Value::String(target.clone()))]),
                        );
                    }
                });
                if !crate::effects::is_impaired(state, actor, crate::effects::state_at(state)) {
                    add_effect(
                        state,
                        context,
                        "survives-execution",
                        actor,
                        target,
                        "night",
                        model::night_number(state).max(1) + 1,
                        true,
                    );
                }
            }
            "exorcist" => {
                let Some(target) = targets.first().cloned() else {
                    return Err(StepProblem::rejected("error.39", "Выберите одну цель."));
                };
                if super::exorcist::previous_target(state, actor).as_ref() == Some(&target) {
                    return Err(StepProblem::rejected(
                        "error.50",
                        "Нельзя выбрать ту же цель, что в прошлую ночь.",
                    ));
                }
                super::exorcist::record(state, actor, &target);
                if !crate::effects::is_impaired(state, actor, crate::effects::state_at(state))
                    && super::exorcist::is_demon(state, &target)
                {
                    super::exorcist::block(state, actor, &target, context);
                }
            }
            // The Pit-Hag changes a player's character and alignment never
            // changes; a created Demon opens the arbitrary deaths (r2998).
            "pithag" => {
                let Some(target) = targets.first() else {
                    return Err(StepProblem::rejected("error.39", "Выберите одну цель."));
                };
                let Some(character) = character_given
                    .as_ref()
                    .and_then(|given| model::string(given, "character"))
                    .and_then(|value| value.to_utf8().ok())
                else {
                    return Err(StepProblem::rejected("error.39", "Выберите персонажа."));
                };
                // A recorded death needs a Demon, so reject a non-Demon answer
                // before the transformation touches the state.
                let demon_character = crate::registry::character(&character)
                    .is_some_and(|role| role.team == Team::Demon);
                if !death_ids.is_empty() && !demon_character {
                    return Err(StepProblem::rejected(
                        "error.51",
                        "Смерти этой ночью можно выбрать только если создан Демон.",
                    ));
                }
                let outcome = super::pithag::resolve(state, actor, target, &character);
                let Some(outcome) = outcome else {
                    return Err(StepProblem::rejected("error.31", "Персонаж не найден."));
                };
                let created_demon = matches!(
                    outcome,
                    super::pithag::Outcome::Changed {
                        created_demon: true
                    }
                );
                if !death_ids.is_empty() && !created_demon {
                    return Err(StepProblem::rejected(
                        "error.51",
                        "Смерти этой ночью можно выбрать только если создан Демон.",
                    ));
                }
                let changed = matches!(
                    outcome,
                    super::pithag::Outcome::Changed {
                        created_demon: false
                    }
                );
                if changed && crate::rulesets::requeues_created_first_night(context.ruleset) {
                    let after_order = model::number(&step, "order").unwrap_or(0.0);
                    insert_created_first_night_step(state, target, after_order);
                }
                if created_demon {
                    // A created Demon does not also take its normal wake; the
                    // arbitrary deaths are recorded on this step outcome.
                    suppress_queued_step(state, target, &character);
                    update_step_fields(state, key, vec![("canKill", Value::Bool(true))]);
                }
                let (note_key, note_text, note_vars) =
                    super::pithag::note(state, target, &character, outcome);
                update_step_fields(
                    state,
                    key,
                    vec![
                        ("note", text_value(&note_text)),
                        ("noteKey", note_key.map_or(Value::Null, text_value)),
                        ("noteVars", note_vars),
                    ],
                );
            }
            "monk" => {
                if !crate::effects::is_impaired(state, actor, crate::effects::state_at(state))
                    && let Some(target) = targets.first()
                {
                    add_effect(
                        state,
                        context,
                        "protected",
                        actor,
                        target,
                        "day",
                        model::night_number(state).max(1),
                        true,
                    );
                }
            }
            "butler" => {
                if let Some(target) = targets.first() {
                    model::with_player(state, actor, |player| {
                        model::set(player, "butlerMasterId", Value::String(target.clone()));
                    });
                    if !crate::effects::is_impaired(state, actor, crate::effects::state_at(state)) {
                        add_effect(
                            state,
                            context,
                            "butler",
                            actor,
                            target,
                            "night",
                            model::night_number(state).max(1) + 1,
                            false,
                        );
                    }
                }
            }
            "gossip" => {
                let Some(target) = targets.first() else {
                    return Err(StepProblem::rejected("error.36", "Выберите цель."));
                };
                let note = if super::gossip::resolve(state, context, actor, target) {
                    format!("Погиб: {}.", model::name_of(state, target))
                } else {
                    "Способность Сплетницы не сработала.".to_string()
                };
                update_step_fields(state, key, vec![("note", text_value(&note))]);
            }
            "godfather" => {
                if let Some(target) = targets.first() {
                    let note = match super::godfather::resolve(state, context, actor, target) {
                        super::godfather::Outcome::Killed => {
                            format!("Погиб: {}.", model::name_of(state, target))
                        }
                        super::godfather::Outcome::Impaired => {
                            "Способность не сработала: Крёстный Отец отравлен или пьян.".to_string()
                        }
                        super::godfather::Outcome::NoDeath => "Смертей нет.".to_string(),
                    };
                    update_step_fields(state, key, vec![("note", text_value(&note))]);
                }
            }
            "gambler" => {
                let character = character_given
                    .as_ref()
                    .and_then(|given| model::string(given, "character"))
                    .and_then(|value| value.to_utf8().ok());
                if let (Some(target), Some(character)) = (targets.first(), character)
                    && super::gambler::judge(state, actor, target, &character)
                        == super::gambler::Guess::Wrong
                {
                    let number = model::night_number(state).max(1);
                    super::death::kill(state, context, actor, "gambler", "night", number);
                }
            }
            // Tinker r1782: the step resolves to nothing (TypeScript role
            // module "no-effect"); the host marks the death on the outcome.
            "professor" => {
                if model::used_flag(state, actor, "professor") {
                    return Err(StepProblem::rejected(
                        "error.30",
                        "Способность уже использована.",
                    ));
                }
                let Some(target) = targets.first() else {
                    return Err(StepProblem::rejected("error.36", "Выберите цель."));
                };
                if model::is_alive(state, target) {
                    return Err(StepProblem::rejected(
                        "error.36",
                        "Цель должна быть мертва.",
                    ));
                }
                model::mark_used(state, actor, "professor");
                let after_order = model::get(&step, "order")
                    .and_then(|value| match value {
                        Value::Number(value) => Some(*value),
                        _ => None,
                    })
                    .unwrap_or(f64::INFINITY);
                let name = model::name_of(state, target);
                let note = match super::professor::resolve(state, actor, target, after_order) {
                    super::professor::Outcome::Resurrected => format!("Воскрешён: {name}."),
                    super::professor::Outcome::Impaired => {
                        "Способность не сработала: профессор отравлен или пьян.".to_string()
                    }
                    super::professor::Outcome::NotTownsfolk => {
                        format!("{name} не воскрешён: не Горожанин.")
                    }
                };
                update_step_fields(state, key, vec![("note", text_value(&note))]);
            }
            "shabaloth" => {
                let after_order = model::get(&step, "order")
                    .and_then(|value| match value {
                        Value::Number(value) => Some(*value),
                        _ => None,
                    })
                    .unwrap_or(f64::INFINITY);
                let goon_index = goon
                    .as_ref()
                    .filter(|trigger| trigger.sole_impairment)
                    .and_then(|_| {
                        targets.iter().position(|target| {
                            model::player_role(state, target).as_deref() == Some("goon")
                        })
                    });
                let suspended = if goon_index.is_some() {
                    super::goon::suspend_grant(state, actor)
                } else {
                    Vec::new()
                };
                let outcome = match super::shabaloth::resolve(
                    state,
                    context,
                    actor,
                    &targets,
                    resurrect.as_ref(),
                    after_order,
                    goon_index,
                ) {
                    Ok(outcome) => outcome,
                    Err(problem) => {
                        return Err(StepProblem::rejected(
                            problem.error_code(),
                            problem.reason(),
                        ));
                    }
                };
                let mut parts = Vec::new();
                if let Some(target) = outcome.resurrected.as_ref() {
                    parts.push(format!("Возвращён: {}.", model::name_of(state, target)));
                }
                if outcome.killed.is_empty() {
                    if !outcome.impaired {
                        parts.push("Смертей нет.".to_string());
                    }
                } else {
                    parts.push(format!(
                        "Погибли: {}.",
                        outcome
                            .killed
                            .iter()
                            .map(|target| model::name_of(state, target))
                            .collect::<Vec<_>>()
                            .join(", ")
                    ));
                }
                if outcome.impaired {
                    parts.insert(
                        0,
                        "Способность не сработала: Шабало отравлен или пьян.".to_string(),
                    );
                }
                super::goon::restore_grant(state, &suspended);
                update_step_fields(state, key, vec![("note", text_value(&parts.join(" ")))]);
            }
            "pukka" => {
                let Some(target) = targets.first().cloned() else {
                    return Err(StepProblem::rejected("error.39", "Выберите одну цель."));
                };
                let target_name = model::name_of(state, &target);
                let outcome = super::pukka::resolve(state, context, actor, &target);
                let (note, note_key, result) = match &outcome {
                    super::pukka::Outcome::Poisoned {
                        killed: Some(killed),
                    } => (
                        format!(
                            "Отравлен: {target_name}. Погиб: {}.",
                            model::name_of(state, killed)
                        ),
                        "note.bmr.pukka",
                        object(vec![
                            ("poisonedId", Value::String(target.clone())),
                            ("killedId", Value::String(killed.clone())),
                        ]),
                    ),
                    super::pukka::Outcome::Poisoned { killed: None } => (
                        format!("Отравлен: {target_name}."),
                        "note.bmr.pukka",
                        object(vec![
                            ("poisonedId", Value::String(target.clone())),
                            ("killedId", Value::Null),
                        ]),
                    ),
                    super::pukka::Outcome::Suspended => (
                        "Способность не сработала: Пукка отравлен или пьян. Яд на прежней цели приостановлен."
                            .to_string(),
                        "note.pukkaSuspended",
                        object(vec![
                            ("poisonedId", Value::Null),
                            ("suspended", Value::Bool(true)),
                        ]),
                    ),
                };
                update_step_fields(
                    state,
                    key,
                    vec![
                        ("note", text_value(&note)),
                        ("noteKey", text_value(note_key)),
                        ("noteVars", Value::Null),
                        ("result", result),
                    ],
                );
            }
            "moonchild" => {
                let note = match super::moonchild::resolve(state, context, actor) {
                    super::moonchild::Outcome::Killed => {
                        let target = super::moonchild::recorded_target(state, actor)
                            .map(|target| model::name_of(state, &target))
                            .unwrap_or_default();
                        format!("Погиб: {target}.")
                    }
                    super::moonchild::Outcome::NoChoice => {
                        "Публичный выбор не сделан: ничего не происходит.".to_string()
                    }
                    super::moonchild::Outcome::TargetEvil => {
                        "Выбранный игрок был злым: ничего не происходит.".to_string()
                    }
                    super::moonchild::Outcome::MoonchildEvil => {
                        "Дитя Луны было злым: ничего не происходит.".to_string()
                    }
                    super::moonchild::Outcome::TargetDead => {
                        "Выбранный игрок уже мёртв.".to_string()
                    }
                    super::moonchild::Outcome::Impaired => {
                        "Способность не сработала: Дитя Луны отравлено или пьяно.".to_string()
                    }
                };
                update_step_fields(state, key, vec![("note", text_value(&note))]);
            }
            "po" => {
                // The Lunatic report already written on the Demon step is the
                // host-facing note; TS keeps it instead of the Po prompt.
                let lunatic_report =
                    model::string_eq(&step, "noteKey", super::lunatic::REPORT_NOTE_KEY).then(
                        || {
                            (
                                model::get(&step, "note").cloned(),
                                model::get(&step, "noteVars").cloned(),
                            )
                        },
                    );
                // The Goon makes the Po drunk at the moment it is chosen, so
                // targets chosen before the Goon still die (Po r3104).
                let goon_index = goon
                    .as_ref()
                    .filter(|trigger| trigger.sole_impairment)
                    .and_then(|_| {
                        targets.iter().position(|target| {
                            model::player_role(state, target).as_deref() == Some("goon")
                        })
                    });
                let outcome = super::po::resolve(state, context, actor, &targets, goon_index);
                let (note, vars) = super::po::note(state, &targets, outcome);
                update_step_fields(
                    state,
                    key,
                    vec![
                        ("note", text_value(&note)),
                        ("noteKey", text_value(super::po::NOTE_KEY)),
                        ("noteVars", vars),
                    ],
                );
                if let Some((note, vars)) = lunatic_report {
                    update_step_fields(
                        state,
                        key,
                        vec![
                            ("note", note.unwrap_or(Value::Null)),
                            ("noteKey", text_value(super::lunatic::REPORT_NOTE_KEY)),
                            ("noteVars", vars.unwrap_or(Value::Null)),
                        ],
                    );
                }
            }
            "imp" => {
                if let Some(target) = targets.first() {
                    let (resolved, vigormortis) = if role == "vigormortis" {
                        let outcome = match super::vigormortis::resolve(
                            state,
                            context,
                            actor,
                            target,
                            redirect.as_ref(),
                            poison.as_ref(),
                            crate::rulesets::chooses_vigormortis_poison(context.ruleset),
                        ) {
                            Ok(outcome) => outcome,
                            Err(super::vigormortis::PoisonChoice::Needed(options)) => {
                                return Err(StepProblem::Choice {
                                    reason: "Выберите горожанина-соседа, который отравлен."
                                        .to_string(),
                                    error_code: None,
                                    choice: object(vec![
                                        ("kind", text_value("vigormortis-poison")),
                                        (
                                            "options",
                                            Value::Array(
                                                options
                                                    .iter()
                                                    .map(|id| Value::String(id.clone()))
                                                    .collect(),
                                            ),
                                        ),
                                    ]),
                                });
                            }
                            Err(super::vigormortis::PoisonChoice::Invalid) => {
                                return Err(StepProblem::rejected(
                                    "error.37",
                                    "Выберите одного из двух горожан-соседей погибшего миньона.",
                                ));
                            }
                        };
                        (outcome.attack.clone(), Some(outcome))
                    } else if role == "fanggu" {
                        (super::fanggu::resolve(state, context, actor, target), None)
                    } else {
                        (
                            super::death::resolve_attack(
                                state,
                                context,
                                actor,
                                target,
                                redirect.as_ref(),
                            ),
                            None,
                        )
                    };
                    let attack = match resolved {
                        super::death::Attack::NoDeath(reason) => {
                            let note = vigormortis.as_ref().map_or_else(
                                || reason.clone(),
                                |outcome| super::vigormortis::note_text(state, outcome),
                            );
                            let attack = object(vec![
                                ("noDeath", Value::Bool(true)),
                                ("reason", text_value(&reason)),
                            ]);
                            (attack, note, "prevented", None, None)
                        }
                        super::death::Attack::NeedsRedirect(options) => {
                            let reason = "Выберите, умирает Мэр, кто-то вместо него или никто.";
                            return Err(StepProblem::Choice {
                                choice: object(vec![
                                    ("kind", text_value("redirect")),
                                    ("options", Value::Array(options.clone())),
                                    (
                                        "context",
                                        object(vec![
                                            ("ok", Value::Bool(false)),
                                            ("needsRedirect", Value::Bool(true)),
                                            ("options", Value::Array(options)),
                                            ("errorCode", text_value("error.43")),
                                            ("error", text_value(reason)),
                                        ]),
                                    ),
                                ]),
                                reason: reason.to_string(),
                                error_code: Some("error.43"),
                            });
                        }
                        super::death::Attack::Death {
                            player_id,
                            death,
                            inheritance,
                            redirected,
                            was_demon,
                            living_before: _,
                        } => {
                            let (pending, inheritance_value) = match inheritance {
                                super::death::Inheritance::None => (
                                    None,
                                    if was_demon {
                                        object(vec![("inherited", Value::Bool(false))])
                                    } else {
                                        Value::Null
                                    },
                                ),
                                super::death::Inheritance::Inherited { heir, via } => (
                                    None,
                                    object(vec![
                                        ("inherited", Value::Bool(true)),
                                        ("playerId", Value::String(heir)),
                                        ("via", text_value(via)),
                                    ]),
                                ),
                                super::death::Inheritance::Pending(options) => {
                                    let pending = object(vec![
                                        ("kind", text_value("demon-inheritance")),
                                        ("options", Value::Array(options.clone())),
                                    ]);
                                    (
                                        Some(pending.clone()),
                                        object(vec![
                                            ("inherited", Value::Bool(false)),
                                            ("pendingInheritance", pending),
                                        ]),
                                    )
                                }
                            };
                            let name = model::name_of(state, &player_id);
                            let note = vigormortis.as_ref().map_or_else(
                                || format!("Погиб: {name}."),
                                |outcome| super::vigormortis::note_text(state, outcome),
                            );
                            let attack = object(vec![
                                ("noDeath", Value::Bool(false)),
                                ("deathId", Value::String(player_id)),
                                ("redirected", Value::Bool(redirected)),
                                ("wasDemon", Value::Bool(was_demon)),
                                ("inheritance", inheritance_value),
                                ("pendingInheritance", pending.clone().unwrap_or(Value::Null)),
                            ]);
                            (attack, note, "death", Some(death), pending)
                        }
                    };
                    let (attack, note, consequence, death, pending) = attack;
                    let completed = mark_step(state, context, key, &[], None, pending, false, None)
                        .ok_or_else(|| StepProblem::rejected("error.36", "Шаг не найден."))?;
                    let mut fields = vec![("result", attack.clone()), ("note", text_value(&note))];
                    if let Some(outcome) = &vigormortis {
                        fields.push(("noteKey", text_value(super::vigormortis::NOTE_KEY)));
                        fields.push(("noteVars", super::vigormortis::note_vars(state, outcome)));
                    } else if consequence == "death" {
                        let note_key = if role == "vortox" {
                            super::vortox::NOTE_KEY
                        } else {
                            "note.impKilled"
                        };
                        fields.push(("noteKey", text_value(note_key)));
                        let victim = death
                            .as_ref()
                            .and_then(|death| model::string(death, "playerId"))
                            .or_else(|| targets.first().cloned())
                            .unwrap_or_default();
                        fields.push((
                            "noteVars",
                            object(vec![(
                                "name",
                                Value::String(model::name_value(state, &victim)),
                            )]),
                        ));
                    }
                    update_step_fields(state, key, fields);
                    // The real Demon still learns the Lunatic's targets even
                    // when its own attack resolves or is prevented.
                    if let Some((note_key, report, vars)) = super::lunatic::demon_report(state) {
                        update_step_fields(
                            state,
                            key,
                            vec![
                                ("note", text_value(&format!("{report} {note}"))),
                                ("noteKey", text_value(note_key.unwrap_or("note.finished"))),
                                ("noteVars", vars),
                            ],
                        );
                    }
                    if let Some(redirect_id) = redirect.as_ref() {
                        let detail = if consequence == "prevented" {
                            note.clone()
                        } else if redirect_id.to_utf8().as_deref() == Ok("none") {
                            "Никто не погибает.".to_string()
                        } else {
                            format!("Погибает: {}", model::name_of(state, redirect_id))
                        };
                        let choice = object(vec![
                            (
                                "id",
                                text_value(&format!(
                                    "log-{}-{}",
                                    model::log_count(state) + 1,
                                    context.next_id_suffix(5)
                                )),
                            ),
                            ("at", Value::String(context.at.clone())),
                            (
                                "phase",
                                text_value(&format!("Ночь {}", model::night_number(state).max(1))),
                            ),
                            ("kind", text_value("choice")),
                            (
                                "title",
                                text_value(
                                    "Смертельная атака на Мэра: ведущий выбирает, кто умирает вместо него, или что не умирает никто.",
                                ),
                            ),
                            ("detail", text_value(&detail)),
                            ("playerId", Value::String(actor.clone())),
                            ("secret", Value::Bool(true)),
                            ("case", text_value("mayor-redirect")),
                        ]);
                        model::add_log(state, choice);
                    }
                    let mut log_fields = vec![
                        (
                            "id",
                            text_value(&format!(
                                "log-{}-{}",
                                model::log_count(state) + 1,
                                context.next_id_suffix(5)
                            )),
                        ),
                        ("at", Value::String(context.at.clone())),
                        (
                            "phase",
                            text_value(&format!("Ночь {}", model::night_number(state).max(1))),
                        ),
                        ("kind", text_value("night")),
                        (
                            "title",
                            text_value(if role == "zombuul" {
                                "Зомбул атакует"
                            } else if role == "fanggu" {
                                "Фань Гу атакует"
                            } else if role == "vortox" {
                                "Вортокс атакует"
                            } else if role == "vigormortis" {
                                "Вигормортис атакует"
                            } else if role == "nodashii" {
                                "Но Даши атакует"
                            } else {
                                "Имп атакует"
                            }),
                        ),
                        ("detail", text_value(&note)),
                        ("playerId", Value::Null),
                        ("secret", Value::Bool(true)),
                    ];
                    if consequence == "prevented" {
                        log_fields.push(("consequence", text_value("prevented")));
                    }
                    let log = object(log_fields);
                    model::add_log(state, log);
                    prune_dead_steps(state, context);
                    super::death::check_win(state, false, context);
                    let index = step_index(state, key)
                        .ok_or_else(|| StepProblem::rejected("error.36", "Шаг не найден."))?;
                    let _ = completed;
                    return Ok(night_queue(state)[index].clone());
                }
            }
            // Bad Moon Rising and Sects & Violets record the death through
            // recordBmrOutcome/recordSvOutcome after the step; the step itself
            // resolves to nothing.
            "zombuul" | "fanggu" | "vortox" | "vigormortis" | "nodashii" => {}
            _ => {}
        }
    }

    let registrations_value = match model::get(options, "registrations") {
        Some(value @ Value::Object(_)) => value.clone(),
        _ => Value::Object(Vec::new()),
    };
    // TS infoForStep dispatches BMR and S&V steps to their own information
    // builders; the completed step stores that object as `given` when the host
    // did not answer.
    let info_kind = model::string(&step, "infoKind")
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    let edition_info = if info_kind == "none" {
        None
    } else {
        let args = object(vec![
            (
                "targetIds",
                Value::Array(targets.iter().cloned().map(Value::String).collect()),
            ),
            ("given", given.clone().unwrap_or(Value::Null)),
            ("registrations", registrations_value.clone()),
        ]);
        if model::boolean(&step, "sv").unwrap_or(false) {
            Some(crate::query::sv_info_for_step(
                state,
                &step,
                &args,
                context.ruleset,
            ))
        } else if model::boolean(&step, "bmr").unwrap_or(false) {
            Some(crate::query::bmr_info_for_step(
                state,
                &step,
                &args,
                context.ruleset,
            ))
        } else {
            None
        }
    };
    if let Some(info_value) = &edition_info
        && given.is_none()
        && model::boolean(info_value, "needsChoice").unwrap_or(false)
    {
        return Err(StepProblem::Choice {
            reason: "Требуется решение ведущего.".to_string(),
            error_code: None,
            choice: object(vec![
                ("kind", text_value("info")),
                (
                    "options",
                    Value::Array(model::array(info_value, "options").to_vec()),
                ),
                ("context", info_value.clone()),
            ]),
        });
    }
    let accepted = if let Some(info_value) = edition_info {
        given.clone().or(Some(info_value))
    } else {
        match character_given {
            Some(given) => Some(given),
            None => given
                .as_ref()
                .and_then(|value| {
                    super::information::accept_given(
                        &info,
                        Some(value),
                        crate::rulesets::validates_one_of_two_answer(context.ruleset),
                    )
                    .ok()
                })
                .or_else(|| {
                    if info.needs_choice() || matches!(info, super::information::Info::None) {
                        None
                    } else {
                        Some(result.clone())
                    }
                }),
        }
    };
    let completed = mark_step(
        state,
        context,
        key,
        &targets,
        accepted.clone(),
        pending,
        true,
        Some(&registrations_value),
    );
    let mut completed =
        completed.ok_or_else(|| StepProblem::rejected("error.36", "Шаг не найден."))?;
    if model::string_eq(&completed, "roleId", "lunatic")
        && !targets.is_empty()
        && let Some(actor) = actor.as_ref()
    {
        model::with_player(state, actor, |player| {
            let mut used = model::get(player, "used")
                .cloned()
                .unwrap_or_else(|| Value::Object(Vec::new()));
            model::set(
                &mut used,
                "lunaticTargets",
                Value::Array(targets.iter().cloned().map(Value::String).collect()),
            );
            model::set(player, "used", used);
        });
    }
    if let Some(role) = model::string(&completed, "roleId").and_then(|value| value.to_utf8().ok()) {
        let impaired = actor.as_ref().is_some_and(|id| {
            crate::effects::is_impaired(state, id, crate::effects::state_at(state))
        });
        let target_name = targets
            .first()
            .map(|id| model::name_of(state, id))
            .unwrap_or_default();
        let target_value = targets
            .first()
            .map(|id| model::name_value(state, id))
            .unwrap_or_default();
        let (note_key, note_text, note_vars) = match role.as_str() {
            "poisoner" => (
                Some("note.poisoned"),
                format!("Отравлен: {target_name}."),
                object(vec![("name", Value::String(target_value.clone()))]),
            ),
            "monk" if !impaired => (
                Some("note.protected"),
                format!("Защищён этой ночью: {target_name}."),
                object(vec![("name", Value::String(target_value.clone()))]),
            ),
            "monk" => (
                Some("note.abilityFailed"),
                "Способность не сработала: игрок отравлен или пьян.".to_string(),
                Value::Null,
            ),
            "chambermaid" => {
                let mut count = f64::from(super::chambermaid::count(state, &targets));
                if let Some(given) = model::get(&completed, "given") {
                    let stored = match given {
                        Value::Number(value) => Some(*value),
                        _ => model::number(given, "value"),
                    };
                    if let Some(stored) = stored {
                        count = stored;
                    }
                }
                (
                    Some("note.chambermaid"),
                    format!("Проснулись этой ночью: {count}."),
                    object(vec![("count", Value::Number(count))]),
                )
            }
            "butler" if !targets.is_empty() => (
                Some("note.butlerMaster"),
                format!("Завтра голосует только вместе с: {target_name}."),
                object(vec![("name", Value::String(target_value.clone()))]),
            ),
            "lunatic" => super::lunatic::note(state, model::night_number(state).max(1), &targets),
            "imp" => match super::lunatic::demon_report(state) {
                Some((note_key, report, vars)) => {
                    (note_key, format!("{report} Погиб: {target_name}."), vars)
                }
                None => (
                    Some("note.impKilled"),
                    format!("Погиб: {target_name}."),
                    object(vec![("name", Value::String(target_value.clone()))]),
                ),
            },
            "shabaloth" => match super::lunatic::demon_report(state) {
                Some((note_key, report, vars)) => {
                    let note = model::string(&completed, "note")
                        .and_then(|value| value.to_utf8().ok())
                        .unwrap_or_else(|| "Шаг выполнен.".to_string());
                    (note_key, format!("{report} {note}"), vars)
                }
                None => (
                    Some("note.bmr.shabaloth"),
                    model::string(&completed, "note")
                        .and_then(|value| value.to_utf8().ok())
                        .unwrap_or_else(|| "Шаг выполнен.".to_string()),
                    Value::Null,
                ),
            },
            "po" if model::string_eq(&completed, "noteKey", super::lunatic::REPORT_NOTE_KEY) => (
                Some(super::lunatic::REPORT_NOTE_KEY),
                model::string(&completed, "note")
                    .and_then(|value| value.to_utf8().ok())
                    .unwrap_or_else(|| "Шаг выполнен.".to_string()),
                model::get(&completed, "noteVars")
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
            "po" => (
                Some(super::po::NOTE_KEY),
                model::string(&completed, "note")
                    .and_then(|value| value.to_utf8().ok())
                    .unwrap_or_else(|| "Шаг выполнен.".to_string()),
                model::get(&completed, "noteVars")
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
            // Every Demon learns the Lunatic's name and this night's targets,
            // even before the Demon's own ability resolves.
            other if super::lunatic::is_demon_role(other) && other != "pukka" => {
                super::lunatic::demon_report(state).unwrap_or_else(|| {
                    (
                        Some("note.finished"),
                        model::string(&completed, "note")
                            .and_then(|value| value.to_utf8().ok())
                            .unwrap_or_else(|| "Шаг выполнен.".to_string()),
                        Value::Null,
                    )
                })
            }
            "gossip" => (
                Some("note.bmr.gossip"),
                model::string(&completed, "note")
                    .and_then(|value| value.to_utf8().ok())
                    .unwrap_or_else(|| "Шаг выполнен.".to_string()),
                Value::Null,
            ),
            "godfather" if model::night_number(state) <= 1 => {
                let outsiders = super::godfather::outsiders_in_play(state);
                let labels = super::godfather::outsider_labels(state);
                (
                    Some("note.bmr.godfatherOutsiders"),
                    format!("Изгои в игре: {labels}."),
                    object(vec![("outsiders", text_value(&outsiders.join(", ")))]),
                )
            }
            "godfather" => (
                Some("note.bmr.godfather"),
                model::string(&completed, "note")
                    .and_then(|value| value.to_utf8().ok())
                    .unwrap_or_else(|| "Шаг выполнен.".to_string()),
                Value::Null,
            ),
            "grandmother" if !key.starts_with("n1-") => {
                let character = targets
                    .first()
                    .and_then(|target| model::player_role(state, target))
                    .unwrap_or_default();
                let label = crate::registry::character(&character)
                    .map_or(character.clone(), |character| character.name.to_string());
                (
                    Some("note.grandmother"),
                    format!("Внук: {target_name} — {label}."),
                    object(vec![
                        ("name", Value::String(target_value.clone())),
                        ("roleId", text_value(&character)),
                    ]),
                )
            }
            "clockmaker" => {
                super::clockmaker::note(state, model::get(&completed, "given"), impaired)
            }
            "mathematician" => {
                super::mathematician::note(state, model::get(&completed, "given"), impaired)
            }
            "dreamer" => match targets.first() {
                Some(target) => super::dreamer::note(state, target, impaired),
                None => (
                    Some(super::dreamer::NOTE_KEY),
                    "Сон: цель не выбрана.".to_string(),
                    Value::Null,
                ),
            },
            "oracle" => super::oracle::note(state, &completed, &registrations),
            "sage" => super::sage::note(state, &completed, impaired),
            "flowergirl" => super::flowergirl::note(state, impaired),
            "towncrier" => super::towncrier::note(state, impaired),
            "seamstress" => super::seamstress::note(
                state,
                &targets,
                model::get(&completed, "given"),
                impaired,
                &registrations,
            ),
            "exorcist" => {
                let result = match actor.as_ref() {
                    Some(actor) => super::exorcist::note(state, actor, targets.first(), impaired),
                    None => (
                        Some("note.bmr.exorcistMiss"),
                        "Цель не Демон: способность не сработала.".to_string(),
                        Value::Null,
                    ),
                };
                // TS leaves a non-Demon target on the default finished note.
                if result.0 == Some("note.bmr.exorcistMiss") {
                    (
                        Some("note.finished"),
                        "Шаг выполнен.".to_string(),
                        Value::Null,
                    )
                } else {
                    result
                }
            }
            "witch" => super::witch::note(state, targets.first(), impaired),
            "philosopher" => {
                let worked = model::boolean(&completed, "abilityWorked").unwrap_or(!impaired);
                let borrowed = actor
                    .as_ref()
                    .and_then(|actor| super::philosopher::borrowed(state, actor));
                let held = actor
                    .as_ref()
                    .and_then(|actor| super::philosopher::held(state, actor));
                let label = |character: &str| {
                    crate::registry::character(character)
                        .map_or(character.to_string(), |definition| {
                            definition.name.to_string()
                        })
                };
                match (borrowed, held) {
                    (Some(character), Some(drunk_character)) if worked => {
                        let holder = model::ordered(state)
                            .into_iter()
                            .find(|(_, player)| {
                                model::role_of(player).as_deref() == Some(drunk_character.as_str())
                            })
                            .map(|(id, _)| id);
                        let text = match &holder {
                            Some(holder) => format!(
                                "Философ получает способность: {}. {} пьян.",
                                label(&character),
                                model::name_of(state, holder)
                            ),
                            None => format!(
                                "Философ получает способность: {}. Владелец роли пьян.",
                                label(&character)
                            ),
                        };
                        let mut vars = object(vec![("role", text_value(&character))]);
                        if let Some(holder) = holder {
                            set(
                                &mut vars,
                                "drunk",
                                Value::String(model::name_value(state, &holder)),
                            );
                        }
                        (Some(super::philosopher::NOTE_KEY), text, vars)
                    }
                    (Some(character), _) if worked => (
                        Some(super::philosopher::NOTE_KEY),
                        format!("Философ получает способность: {}.", label(&character)),
                        object(vec![("role", text_value(&character))]),
                    ),
                    _ => (
                        Some("note.abilityFailed"),
                        "Способность не сработала: игрок отравлен или пьян.".to_string(),
                        Value::Null,
                    ),
                }
            }
            // The Pukka's branch above already chose the note and its key; the
            // suspended note is not the generic "finished" note.
            "pukka" => {
                let suspended = actor.as_ref().is_some_and(|actor| {
                    crate::effects::is_impaired(state, actor, crate::effects::state_at(state))
                });
                (
                    Some(if suspended {
                        "note.pukkaSuspended"
                    } else {
                        "note.bmr.pukka"
                    }),
                    model::string(&completed, "note")
                        .and_then(|value| value.to_utf8().ok())
                        .unwrap_or_else(|| "Шаг выполнен.".to_string()),
                    Value::Null,
                )
            }
            "pithag" => {
                let key =
                    model::string(&completed, "noteKey").and_then(|value| value.to_utf8().ok());
                let note_key = if key.as_deref() == Some(super::pithag::IN_PLAY_KEY) {
                    Some(super::pithag::IN_PLAY_KEY)
                } else if key.as_deref() == Some("note.abilityFailed") {
                    Some("note.abilityFailed")
                } else {
                    Some(super::pithag::NOTE_KEY)
                };
                (
                    note_key,
                    model::string(&completed, "note")
                        .and_then(|value| value.to_utf8().ok())
                        .unwrap_or_else(|| "Шаг выполнен.".to_string()),
                    model::get(&completed, "noteVars")
                        .cloned()
                        .unwrap_or(Value::Null),
                )
            }
            "cerenovus" => {
                let key =
                    model::string(&completed, "noteKey").and_then(|value| value.to_utf8().ok());
                let note_key = if key.as_deref() == Some(super::cerenovus::NOTE_KEY) {
                    Some(super::cerenovus::NOTE_KEY)
                } else if key.as_deref() == Some("note.abilityFailed") {
                    Some("note.abilityFailed")
                } else {
                    Some("note.finished")
                };
                (
                    note_key,
                    model::string(&completed, "note")
                        .and_then(|value| value.to_utf8().ok())
                        .unwrap_or_else(|| "Шаг выполнен.".to_string()),
                    model::get(&completed, "noteVars")
                        .cloned()
                        .unwrap_or(Value::Null),
                )
            }
            "juggler" => {
                if let Some(actor) = actor.as_ref() {
                    model::mark_used(state, actor, "juggler");
                }
                let total = actor
                    .as_ref()
                    .map_or(0, |actor| super::juggler::guesses(state, actor).len());
                let mut value = actor
                    .as_ref()
                    .map_or(0, |actor| super::juggler::correct(state, actor));
                if let Some(given) = model::get(&completed, "given") {
                    let stored = match given {
                        Value::Number(number) => Some(*number),
                        _ => model::number(given, "value"),
                    };
                    if let Some(stored) = stored {
                        value = stored.max(0.0) as u32;
                    }
                }
                (
                    Some(super::juggler::NOTE_KEY),
                    format!("Жонглёр угадал верно: {value} из {total}."),
                    object(vec![
                        ("value", Value::Number(f64::from(value))),
                        ("total", Value::Number(total as f64)),
                    ]),
                )
            }
            // The twins learn each other; the typed record keeps the two
            // players and their characters from the current ruleset on.
            "eviltwin" => {
                let (note_key, text, vars, shown) = super::eviltwin::note(state, actor.as_ref());
                if crate::rulesets::records_evil_twin_shown(context.ruleset)
                    && let Some(shown) = shown
                {
                    update_step_fields(state, key, vec![("given", shown)]);
                }
                (note_key, text, vars)
            }
            _ => (
                Some("note.finished"),
                model::string(&completed, "note")
                    .and_then(|value| value.to_utf8().ok())
                    .unwrap_or_else(|| "Шаг выполнен.".to_string()),
                Value::Null,
            ),
        };
        // TS `finishStep` keeps the ability's own note; only a supplied host
        // answer leaves the default `note.finished` on an information step.
        // Cerenovus and Pit-Hag write their note during completion, so their
        // own note survives a supplied target.
        let role_owned_note = matches!(
            role.as_str(),
            "philosopher" | "pithag" | "cerenovus" | "lunatic" | "po"
        );
        let (note_key, note_text, note_vars): (Option<String>, String, Value) =
            if info_kind != "none" && role_owned_note {
                (note_key.map(|key| key.to_string()), note_text, note_vars)
            } else if info_kind != "none" {
                // A supplied host answer lives in `given`; the step keeps the
                // default finished note. Reading the step's own note here would
                // reuse the information prompt as if the ability wrote it.
                (
                    Some("note.finished".to_string()),
                    "Шаг выполнен.".to_string(),
                    Value::Null,
                )
            } else {
                (note_key.map(|key| key.to_string()), note_text, note_vars)
            };
        let mut fields = vec![("note", text_value(&note_text))];
        if note_key.as_deref() == Some("note.finished") {
            fields.push(("impaired", Value::Bool(impaired)));
            fields.push((
                "noteKey",
                note_key.as_deref().map_or(Value::Null, text_value),
            ));
            fields.push(("noteVars", note_vars.clone()));
        } else {
            fields.push((
                "noteKey",
                note_key.as_deref().map_or(Value::Null, text_value),
            ));
            fields.push(("noteVars", note_vars.clone()));
            fields.push(("impaired", Value::Bool(impaired)));
        }
        update_step_fields(state, key, fields);
        night_log(
            state,
            context,
            roles::label_ru(&role),
            &note_text,
            &role,
            note_key.as_deref(),
            note_vars,
            actor.as_ref(),
            &targets,
            &info_kind,
            context.ruleset,
        );
    }
    if info.needs_choice() {
        let answer = accepted.as_ref().unwrap_or(&result);
        choice_log(
            state,
            context,
            actor.as_ref(),
            &super::information::describe_value(state, answer),
            matches!(
                info,
                super::information::Info::Number { impaired: true, .. }
                    | super::information::Info::YesNo { impaired: true, .. }
                    | super::information::Info::Prepared { impaired: true, .. }
                    | super::information::Info::Character { impaired: true, .. }
            ),
        );
    }
    prune_dead_steps(state, context);
    // TS records the supplied Dreamer/Sage pair after finishStep's prune, so
    // the skipped-step log comes first.
    if let (Some(role_id), Some(given_value)) = (role.as_deref(), given.as_ref())
        && matches!(role_id, "dreamer" | "sage")
        && crate::rulesets::requires_info_pair(context.ruleset)
    {
        let detail = model::array(given_value, "pair")
            .iter()
            .filter_map(|value| match value {
                Value::String(text) => text.to_utf8().ok(),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join(" / ");
        let phase = format!("Ночь {}", model::night_number(state).max(1));
        let count = model::log_count(state);
        model::add_log(
            state,
            object(vec![
                (
                    "id",
                    text_value(&format!("log-{}-{}", count + 1, context.next_id_suffix(5))),
                ),
                ("at", Value::String(context.at.clone())),
                ("phase", text_value(&phase)),
                ("kind", text_value("choice")),
                (
                    "title",
                    text_value(
                        "Ведущий показывает пару: содержимое ответа проверяется по официальному ограничению.",
                    ),
                ),
                ("detail", text_value(&detail)),
                (
                    "playerId",
                    actor
                        .as_ref()
                        .map_or(Value::Null, |id| Value::String(id.clone())),
                ),
                ("secret", Value::Bool(true)),
                ("case", text_value("information-pair")),
            ]),
        );
    }
    if let Some(index) = step_index(state, key) {
        completed = night_queue(state)[index].clone();
    }
    // A death or character change during the step can move or end the No
    // Dashii's poison (No Dashii r3158).
    super::nodashii::reconcile(state);
    super::death::check_win(state, false, context);
    Ok(completed)
}

/// Retires the queued wake of a character a role just created. The Pit-Hag's
/// new Demon is resolved through the arbitrary deaths instead of a Demon turn.
fn suppress_queued_step(state: &mut State, actor: &Wtf16, role_id: &str) {
    let keys: Vec<String> = night_queue(state)
        .iter()
        .filter(|step| {
            model::string(step, "actorId").as_ref() == Some(actor)
                && model::string_eq(step, "roleId", role_id)
                && !model::boolean(step, "done").unwrap_or(false)
                && !model::boolean(step, "skipped").unwrap_or(false)
        })
        .filter_map(|step| model::string(step, "key"))
        .filter_map(|key| key.to_utf8().ok())
        .collect();
    for key in keys {
        update_step_fields(state, &key, vec![("skipped", Value::Bool(true))]);
    }
}

pub(crate) fn update_step_fields(state: &mut State, key: &str, fields: Vec<(&str, Value)>) {
    model::with_state_object(state, |root| {
        if let Some(night) = model::field_mut(root, "night")
            && let Some(queue) = model::array_mut(night, "queue")
            && let Some(step) = queue
                .iter_mut()
                .find(|step| model::string_eq(step, "key", key))
        {
            for (name, value) in fields {
                model::set(step, name, value);
            }
        }
    });
}

#[allow(clippy::too_many_arguments)]
fn night_log(
    state: &mut State,
    context: &mut ExecutionContext,
    title: &str,
    detail: &str,
    role_id: &str,
    note_key: Option<&str>,
    note_vars: Value,
    actor: Option<&Wtf16>,
    targets: &[Wtf16],
    info_kind: &str,
    version: crate::rulesets::RulesetVersion,
) {
    let phase = format!("Ночь {}", model::night_number(state).max(1));
    let count = model::log_count(state);
    let names: Vec<String> = targets
        .iter()
        .map(|id| model::name_of(state, id))
        .filter(|name| !name.is_empty())
        .collect();
    let choice_fields = crate::rulesets::records_step_choice(version)
        && (info_kind == "none" || info_kind == "note")
        && !names.is_empty()
        && !names.iter().all(|name| detail.contains(name));
    let mut fields = vec![
        (
            "id",
            text_value(&format!("log-{}-{}", count + 1, context.next_id_suffix(5))),
        ),
        ("at", Value::String(context.at.clone())),
        ("phase", text_value(&phase)),
        ("kind", text_value("night")),
        ("title", text_value(title)),
        ("detail", text_value(detail)),
        ("playerId", Value::Null),
        ("secret", Value::Bool(true)),
    ];
    if choice_fields {
        fields.push((
            "actorId",
            actor.map_or(Value::Null, |id| Value::String(id.clone())),
        ));
        fields.push((
            "targetIds",
            Value::Array(targets.iter().cloned().map(Value::String).collect()),
        ));
    }
    fields.extend(vec![
        ("roleId", text_value(role_id)),
        ("phaseCode", text_value("night")),
        (
            "phaseNumber",
            Value::Number(f64::from(model::night_number(state).max(1))),
        ),
    ]);
    if let Some(note_key) = note_key {
        fields.push(("noteKey", text_value(note_key)));
        fields.push(("noteVars", note_vars));
    }
    model::add_log(state, object(fields));
}

fn choice_log(
    state: &mut State,
    context: &mut ExecutionContext,
    actor: Option<&Wtf16>,
    detail: &str,
    false_information: bool,
) {
    let phase = format!("Ночь {}", model::night_number(state).max(1));
    let count = model::log_count(state);
    let mut fields = vec![
        (
            "id",
            text_value(&format!("log-{}-{}", count + 1, context.next_id_suffix(5))),
        ),
        ("at", Value::String(context.at.clone())),
        ("phase", text_value(&phase)),
        ("kind", text_value("choice")),
        (
            "title",
            text_value(if false_information {
                "Способность даёт ложную информацию (Вортокс, отравление или опьянение): ведущий выбирает, что именно услышит игрок."
            } else {
                "Ответ зависит от того, как регистрируются Шпион или Отшельник: ведущий выбирает один из законных вариантов."
            }),
        ),
        ("detail", text_value(detail)),
        (
            "playerId",
            actor.map_or(Value::Null, |id| Value::String(id.clone())),
        ),
        ("secret", Value::Bool(true)),
        (
            "case",
            text_value(if false_information {
                "false-information"
            } else {
                "registration-ambiguity"
            }),
        ),
    ];
    if actor.is_none() {
        fields.retain(|(name, _)| *name != "playerId");
    }
    model::add_log(state, object(fields));
}

#[allow(clippy::too_many_arguments)]
fn mark_step(
    state: &mut State,
    context: &mut ExecutionContext,
    key: &str,
    targets: &[Wtf16],
    given: Option<Value>,
    pending: Option<Value>,
    default_note: bool,
    registrations: Option<&Value>,
) -> Option<Value> {
    let mut completed = None;
    model::with_state_object(state, |root| {
        let Some(night) = model::field_mut(root, "night") else {
            return;
        };
        let Some(queue) = model::array_mut(night, "queue") else {
            return;
        };
        let Some(step) = queue
            .iter_mut()
            .find(|step| model::string_eq(step, "key", key))
        else {
            return;
        };
        model::set(
            step,
            "targetIds",
            Value::Array(targets.iter().cloned().map(Value::String).collect()),
        );
        if let Some(registrations) = registrations {
            model::set(step, "registrations", registrations.clone());
        }
        model::set(step, "given", given.clone().unwrap_or(Value::Null));
        model::set(step, "pending", pending.clone().unwrap_or(Value::Null));
        model::set(step, "done", Value::Bool(true));
        model::set(step, "completedAt", Value::String(context.at.clone()));
        if default_note && matches!(model::get(step, "note"), None | Some(Value::Null)) {
            model::set(step, "note", text_value("Шаг выполнен."));
        }
        completed = Some(step.clone());
    });
    completed
}

/// Characters whose wake is triggered by a death, so the host may leave the
/// step unrecorded (TS `DEATH_TRIGGERED`).
pub(crate) const DEATH_TRIGGERED: [&str; 7] = [
    "ravenkeeper",
    "grandmother",
    "moonchild",
    "barber",
    "sweetheart",
    "sage",
    "klutz",
];

/// TS `canSkipStep`: optional, actorless, death-triggered and dead-actor steps
/// may be skipped; a living actor's mandatory wake may not.
pub(crate) fn step_skippable(state: &State, step: &Value) -> bool {
    if model::boolean(step, "done").unwrap_or(false)
        || model::boolean(step, "skipped").unwrap_or(false)
    {
        return false;
    }
    if model::boolean(step, "optional").unwrap_or(false) {
        return true;
    }
    let Some(actor_id) = model::string(step, "actorId") else {
        return true;
    };
    let role_id = model::string(step, "roleId")
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    if DEATH_TRIGGERED.contains(&role_id.as_str()) {
        return true;
    }
    !model::is_alive(state, &actor_id)
}

pub fn prune_dead_steps(state: &mut State, context: &mut ExecutionContext) {
    let death_triggered = DEATH_TRIGGERED;
    let candidates: Vec<(String, Option<String>, Wtf16)> = night_queue(state)
        .into_iter()
        .filter(|step| !model::boolean(step, "done").unwrap_or(false))
        .filter(|step| !model::boolean(step, "skipped").unwrap_or(false))
        .filter_map(|step| {
            let actor = model::string(&step, "actorId")?;
            let role = model::string(&step, "roleId").and_then(|value| value.to_utf8().ok());
            if role
                .as_deref()
                .is_some_and(|role| death_triggered.contains(&role))
            {
                return None;
            }
            if model::is_alive(state, &actor) {
                return None;
            }
            // A Minion killed by the Vigormortis keeps its ability, so its
            // wake is not pruned while the Vigormortis lives (r3015).
            if super::vigormortis::retains_ability(state, &actor) {
                return None;
            }
            let key = model::string(&step, "key")?.to_utf8().ok()?;
            Some((key, role, actor))
        })
        .collect();
    for (key, role, actor) in candidates {
        let name = model::name_of(state, &actor);
        update_step_fields(
            state,
            &key,
            vec![
                ("done", Value::Bool(true)),
                ("skipped", Value::Bool(true)),
                ("note", text_value("Игрок погиб до своего шага.")),
                ("noteKey", text_value("note.actorDied")),
                ("noteVars", Value::Null),
            ],
        );
        let label = role
            .as_deref()
            .map(super::roles::label_ru)
            .unwrap_or("система");
        let log = object(vec![
            (
                "id",
                text_value(&format!(
                    "log-{}-{}",
                    model::log_count(state) + 1,
                    context.next_id_suffix(5)
                )),
            ),
            ("at", Value::String(context.at.clone())),
            (
                "phase",
                text_value(&format!("Ночь {}", model::night_number(state).max(1))),
            ),
            ("kind", text_value("night")),
            ("title", text_value(&format!("Шаг пропущен: {label}"))),
            (
                "detail",
                text_value(&format!("{name} погиб до пробуждения.")),
            ),
            ("playerId", Value::Null),
            ("secret", Value::Bool(true)),
        ]);
        model::add_log(state, log);
    }
}

pub fn skip_step(
    state: &mut State,
    context: &mut ExecutionContext,
    key: &str,
    reason: &Wtf16,
    allow_living: bool,
) -> Result<Value, StepProblem> {
    let index = step_index(state, key)
        .ok_or_else(|| StepProblem::rejected("error.36", "Шаг не найден."))?;
    let step = night_queue(state)[index].clone();
    if model::boolean(&step, "done").unwrap_or(false) {
        return Err(StepProblem::rejected("error.46", "Шаг уже выполнен."));
    }
    // The Philosopher's choice is optional: an unspent Philosopher may skip
    // the step and keep the ability (Philosopher r2421). TS `canSkipStep` also
    // allows actorless, death-triggered and dead-actor steps.
    if !allow_living && !step_skippable(state, &step) {
        return Err(StepProblem::rejected(
            "error.80",
            "Обязательный шаг живого игрока нельзя пропустить.",
        ));
    }
    let reason = reason
        .to_utf8()
        .map(|text| Wtf16::from_utf8(text.trim()))
        .unwrap_or_else(|_| reason.clone());
    let has_reason = !reason.as_code_units().is_empty();
    let mut skipped = None;
    model::with_state_object(state, |root| {
        if let Some(queue) = model::get(root, "night").and_then(|night| model::get(night, "queue"))
        {
            let _ = queue;
        }
        if let Some(night) = model::field_mut(root, "night")
            && let Some(queue) = model::array_mut(night, "queue")
            && let Some(step) = queue
                .iter_mut()
                .find(|step| model::string_eq(step, "key", key))
        {
            model::set(step, "skipped", Value::Bool(true));
            model::set(step, "done", Value::Bool(true));
            model::set(
                step,
                "note",
                text_value(&format!(
                    "Пропущено{}",
                    if has_reason {
                        format!(": {}", reason.to_utf8().unwrap_or_default())
                    } else {
                        String::new()
                    }
                )),
            );
            model::set(
                step,
                "noteKey",
                text_value(if has_reason {
                    "note.skipped"
                } else {
                    "note.skippedNone"
                }),
            );
            model::set(
                step,
                "noteVars",
                if has_reason {
                    object(vec![("reason", Value::String(reason.clone()))])
                } else {
                    Value::Null
                },
            );
            skipped = Some(step.clone());
        }
    });
    let Some(step) = skipped else {
        return Err(StepProblem::rejected("error.36", "Шаг не найден."));
    };
    let label = model::string(&step, "roleId")
        .or_else(|| model::string(&step, "system"))
        .and_then(|value| value.to_utf8().ok())
        .unwrap_or_default();
    if model::string_eq(&step, "roleId", "mathematician") {
        state.set("abnormal", Value::Array(Vec::new()));
    }
    let detail = if has_reason {
        format!("{label}: {}", reason.to_utf8().unwrap_or_default())
    } else {
        label
    };
    let log = object(vec![
        (
            "id",
            text_value(&format!(
                "log-{}-{}",
                model::log_count(state) + 1,
                context.next_id_suffix(5)
            )),
        ),
        ("at", Value::String(context.at.clone())),
        (
            "phase",
            text_value(&format!("Ночь {}", model::night_number(state).max(1))),
        ),
        ("kind", text_value("night")),
        ("title", text_value("Шаг пропущен")),
        ("detail", text_value(&detail)),
        ("playerId", Value::Null),
        ("secret", Value::Bool(true)),
    ]);
    model::add_log(state, log);
    prune_dead_steps(state, context);
    super::death::check_win(state, false, context);
    Ok(step)
}

pub fn end_night(state: &mut State, context: &mut ExecutionContext) -> Result<(), StepProblem> {
    let pending = night_queue(state).into_iter().any(|step| {
        model::get(&step, "pending").is_some_and(|pending| {
            !matches!(pending, Value::Null)
                && model::string_eq(pending, "kind", "demon-inheritance")
        })
    });
    if pending {
        return Err(StepProblem::rejected(
            "error.45",
            "Сначала выберите наследника Демона.",
        ));
    }
    let unfinished = night_queue(state)
        .into_iter()
        .filter(|step| {
            !model::boolean(step, "done").unwrap_or(false)
                && !model::boolean(step, "skipped").unwrap_or(false)
        })
        .count();
    if unfinished > 0 {
        return Err(StepProblem::Rejected {
            error_code: "",
            reason: format!("Остались ночные шаги: {unfinished}."),
        });
    }
    if super::eviltwin::partner_missing(state) {
        return Err(StepProblem::rejected(
            "error.77",
            "Выберите партнёра Злого Близнеца: без него ночь не завершится.",
        ));
    }
    if let Some(mutant) = living_with_role(state, "mutant") {
        // The Mutant is mad about being an Outsider each day (Mutant r1755).
        super::mutant::mark_mad(state, &mutant);
    }
    let night = model::night_number(state).max(1);
    let morning: Vec<Value> = model::array(state.value(), "deaths")
        .iter()
        .filter(|death| {
            model::string_eq(death, "phase", "night")
                && model::integer(death, "number") == Some(night)
        })
        .map(|death| {
            object(vec![(
                "playerId",
                model::get(death, "playerId")
                    .cloned()
                    .unwrap_or(Value::Null),
            )])
        })
        .collect();
    model::set_text(state, "phase", "day");
    model::with_state_object(state, |root| {
        if let Some(day) = model::field_mut(root, "day") {
            model::set(day, "number", Value::Number(f64::from(night)));
            model::set(day, "morning", Value::Array(morning.clone()));
            model::set(day, "nominations", Value::Array(Vec::new()));
            model::set(day, "activeNominationId", Value::Null);
            model::set(day, "execution", Value::Null);
            model::set(day, "ended", Value::Bool(false));
            model::set(day, "open", Value::Bool(false));
        }
        // Mathematician r3153: the ABNORMAL reminders cover the window since
        // dawn, so every dawn closes them before the new day starts.
        model::set(root, "abnormal", Value::Array(Vec::new()));
    });
    super::mastermind::activate_extra_day(state, night);
    let detail = if morning.is_empty() {
        "Ночью никто не погиб.".to_string()
    } else {
        let names: Vec<String> = morning
            .iter()
            .filter_map(|death| model::get(death, "playerId"))
            .filter_map(|id| match id {
                Value::String(id) => Some(model::name_of(state, id)),
                _ => None,
            })
            .collect();
        format!("Погибли: {}.", names.join(", "))
    };
    add_setup_log(
        state,
        context,
        "phase",
        &format!("Утро {night}"),
        &detail,
        None,
        false,
    );
    super::death::check_win(state, false, context);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tb::setup::tests_support::{finish_night_queue, game, inputs, with_bluffs};
    use crate::tb::setup::{deal_game, setup_problems};

    fn dealt(count: u32, bag: &[&str]) -> State {
        let mut state = game(count, bag);
        with_bluffs(&mut state);
        let _ = setup_problems(&state);
        let mut context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        deal_game(&mut state, None, &mut context).unwrap();
        state
    }

    #[test]
    fn the_first_night_has_the_official_order() {
        let state = dealt(
            8,
            &[
                "washerwoman",
                "librarian",
                "investigator",
                "chef",
                "empath",
                "butler",
                "poisoner",
                "imp",
            ],
        );
        let queue = build_queue(&state);
        let roles: Vec<String> = queue
            .iter()
            .filter_map(|step| model::string(step, "roleId"))
            .filter_map(|value| value.to_utf8().ok())
            .collect();
        assert_eq!(
            roles,
            vec![
                "poisoner",
                "washerwoman",
                "librarian",
                "investigator",
                "chef",
                "empath",
                "butler"
            ]
        );
        let systems: Vec<String> = queue
            .iter()
            .filter_map(|step| model::string(step, "system"))
            .filter_map(|value| value.to_utf8().ok())
            .collect();
        assert_eq!(systems, vec!["minioninfo", "demoninfo"]);
        let _ = inputs();
    }

    #[test]
    fn a_five_player_game_has_no_minion_or_demon_info() {
        let state = dealt(5, &["washerwoman", "soldier", "virgin", "poisoner", "imp"]);
        let queue = build_queue(&state);
        assert!(queue.iter().all(|step| {
            model::string(step, "system")
                .and_then(|value| value.to_utf8().ok())
                .is_none()
        }));
    }

    fn started(count: u32, bag: &[&str]) -> (State, ExecutionContext) {
        let mut state = game(count, bag);
        with_bluffs(&mut state);
        let mut context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        crate::tb::setup::start_game(&mut state, None, true, &mut context).unwrap();
        (state, context)
    }

    fn key_of(state: &State, role_id: &str) -> String {
        night_queue(state)
            .iter()
            .find(|step| model::string_eq(step, "roleId", role_id))
            .and_then(|step| model::string(step, "key"))
            .and_then(|value| value.to_utf8().ok())
            .unwrap()
    }

    #[test]
    fn a_role_step_keeps_a_surrogate_name() {
        let mut state = dealt(
            7,
            &[
                "washerwoman",
                "chef",
                "empath",
                "soldier",
                "mayor",
                "spy",
                "imp",
            ],
        );
        let actor = model::actors(&state, "chef").first().cloned().unwrap();
        let name = Wtf16::from_code_units(vec![0xD800]);
        model::with_player(&mut state, &actor, |player| {
            model::set(player, "name", Value::String(name.clone()));
        });
        let step = build_queue(&state)
            .into_iter()
            .find(|step| model::string(step, "actorId").as_ref() == Some(&actor))
            .unwrap();
        assert_eq!(
            model::get(&step, "actorName").cloned(),
            Some(Value::String(name))
        );
    }

    #[test]
    fn the_poisoner_leaves_a_timed_poison() {
        let (mut state, mut context) = started(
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
        let target = model::order(&state)[0].clone();
        let options = object(vec![(
            "targetIds",
            Value::Array(vec![Value::String(target)]),
        )]);
        let key = key_of(&state, "poisoner");
        complete_step(&mut state, &mut context, &key, &options).unwrap();
        let effects = model::array(state.value(), "effects");
        assert_eq!(effects.len(), 1);
        assert!(model::string_eq(&effects[0], "kind", "poison"));
    }

    #[test]
    fn a_prepared_washerwoman_answer_is_recorded_without_a_host_choice() {
        let (mut state, mut context) = started(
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
        let key = key_of(&state, "washerwoman");
        let step =
            complete_step(&mut state, &mut context, &key, &Value::Object(Vec::new())).unwrap();
        assert!(model::boolean(&step, "done").unwrap());
        assert!(!matches!(
            model::get(&step, "given"),
            None | Some(Value::Null)
        ));
    }

    #[test]
    fn ending_the_night_moves_to_the_day_and_announces_night_deaths() {
        let (mut state, mut context) =
            started(5, &["soldier", "mayor", "virgin", "scarletwoman", "imp"]);
        let victim = model::order(&state)[0].clone();
        crate::tb::death::kill(&mut state, &mut context, &victim, "demon", "night", 1).unwrap();
        end_night(&mut state, &mut context).unwrap();
        assert_eq!(model::phase(&state), "day");
        let day = model::get(state.value(), "day").unwrap();
        assert_eq!(model::array(day, "morning").len(), 1);
    }

    #[test]
    fn the_monk_protects_a_player_from_the_imp() {
        let (mut state, mut context) = started(
            8,
            &[
                "washerwoman",
                "soldier",
                "virgin",
                "slayer",
                "monk",
                "butler",
                "poisoner",
                "imp",
            ],
        );
        finish_night_queue(&mut state);
        crate::tb::night::end_night(&mut state, &mut context).unwrap();
        crate::tb::day::end_day(&mut state, &mut context).unwrap();
        let soldier = model::actors(&state, "soldier")[0].clone();
        let options = object(vec![(
            "targetIds",
            Value::Array(vec![Value::String(soldier.clone())]),
        )]);
        let key = key_of(&state, "monk");
        complete_step(&mut state, &mut context, &key, &options).unwrap();
        let imp = model::actors(&state, "imp")[0].clone();
        match crate::tb::death::resolve_attack(&mut state, &mut context, &imp, &soldier, None) {
            crate::tb::death::Attack::NoDeath(_) => {}
            other => panic!("unexpected {other:?}"),
        }
        assert!(model::is_alive(&state, &soldier));
    }

    #[test]
    fn a_poisoned_monk_records_the_failed_ability_note() {
        let (mut state, mut context) = character_state("monk", "one-other");
        model::with_state_object(&mut state, |root| {
            model::push(root, "effects", gambler_effect("poison"));
        });
        let options = object(vec![(
            "targetIds",
            Value::Array(vec![Value::String(Wtf16::from_utf8("2"))]),
        )]);
        let key = key_of(&state, "monk");
        let step = complete_step(&mut state, &mut context, &key, &options).unwrap();
        assert_eq!(
            model::string(&step, "noteKey").and_then(|value| value.to_utf8().ok()),
            Some("note.abilityFailed".to_string())
        );
        assert_eq!(
            model::string(&step, "note").and_then(|value| value.to_utf8().ok()),
            Some("Способность не сработала: игрок отравлен или пьян.".to_string())
        );
        assert_eq!(model::boolean(&step, "impaired"), Some(true));
    }

    fn zombuul_night(day: u32, night: u32) -> (State, ExecutionContext) {
        let mut state = game(5, &["zombuul", "chef", "empath", "soldier", "mayor"]);
        let assign = |state: &mut State, id: &str, role: &str, team: &str| {
            model::with_player(state, &Wtf16::from_utf8(id), |player| {
                model::set(player, "roleId", text_value(role));
                model::set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "zombuul", "evil");
        assign(&mut state, "2", "chef", "good");
        assign(&mut state, "3", "empath", "good");
        assign(&mut state, "4", "soldier", "good");
        assign(&mut state, "5", "mayor", "good");
        model::with_state_object(&mut state, |root| {
            model::set(
                root,
                "script",
                object(vec![
                    ("id", text_value("bmr")),
                    ("name", text_value("Blood on the Clocktower")),
                    ("edition", text_value("bmr")),
                    (
                        "roles",
                        Value::Array(
                            ["zombuul", "chef", "empath", "soldier", "mayor"]
                                .iter()
                                .map(|role| text_value(role))
                                .collect(),
                        ),
                    ),
                ]),
            );
            model::set(
                root,
                "night",
                object(vec![
                    ("number", Value::Number(f64::from(night))),
                    ("queue", Value::Array(Vec::new())),
                ]),
            );
            model::set(
                root,
                "day",
                object(vec![
                    ("number", Value::Number(f64::from(day))),
                    ("morning", Value::Array(Vec::new())),
                    ("nominations", Value::Array(Vec::new())),
                    ("activeNominationId", Value::Null),
                    ("execution", Value::Null),
                    ("ended", Value::Bool(false)),
                    ("open", Value::Bool(true)),
                ]),
            );
            model::set(root, "deaths", Value::Array(Vec::new()));
            model::set(root, "executions", Value::Array(Vec::new()));
            model::set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "night");
        let context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        (state, context)
    }

    fn queue_has(state: &State, role_id: &str) -> bool {
        build_queue(state)
            .iter()
            .any(|step| model::string_eq(step, "roleId", role_id))
    }

    #[test]
    fn the_zombuul_wakes_only_after_a_day_without_deaths() {
        let (mut state, _) = zombuul_night(2, 2);
        let death = |registered: bool| {
            object(vec![
                ("id", text_value("death-1")),
                ("playerId", Value::String(Wtf16::from_utf8("1"))),
                ("roleId", text_value("zombuul")),
                ("cause", text_value("execution")),
                ("phase", text_value("day")),
                ("number", Value::Number(1.0)),
                ("registeredDead", Value::Bool(registered)),
            ])
        };
        assert!(queue_has(&state, "zombuul"));

        model::with_state_object(&mut state, |root| {
            model::set(root, "deaths", Value::Array(vec![death(false)]));
        });
        assert!(!queue_has(&state, "zombuul"));

        model::with_state_object(&mut state, |root| {
            model::set(root, "deaths", Value::Array(vec![death(true)]));
        });
        assert!(
            !queue_has(&state, "zombuul"),
            "a registered death is marked DIED TODAY and stops the wake"
        );
    }

    fn character_state(role_id: &str, mode: &str) -> (State, ExecutionContext) {
        let json = format!(
            r#"{{"v":4,"phase":"night","night":{{"number":2,"queue":[{{"key":"n2-1-{role_id}-1","kind":"role","roleId":"{role_id}","actorId":"1","order":1,"targetMode":"{mode}","infoKind":"none","targetIds":[],"given":null,"result":null,"note":null,"pending":null,"done":false,"skipped":false,"completedAt":null}}],"blocked":[],"woke":[]}},"players":{{"1":{{"id":"1","alive":true,"roleId":"{role_id}"}},"2":{{"id":"2","alive":true,"roleId":"imp"}},"3":{{"id":"3","alive":true,"roleId":"chef"}},"4":{{"id":"4","alive":true,"roleId":"soldier"}}}},"order":["1","2","3","4"],"script":{{"roles":["{role_id}","imp","chef","soldier"]}},"effects":[],"deaths":[],"log":[]}}"#
        );
        let state = State::parse(&json).unwrap();
        let context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
        (state, context)
    }

    fn given_character(character: &str) -> Value {
        object(vec![("character", text_value(character))])
    }

    #[test]
    fn a_one_character_step_stores_the_script_character() {
        let (mut state, mut context) = character_state("courtier", "one-character");
        let key = "n2-1-courtier-1";
        let options = object(vec![("given", given_character("chef"))]);
        let step = complete_step(&mut state, &mut context, key, &options).unwrap();
        assert!(model::boolean(&step, "done").unwrap());
        assert_eq!(
            model::get(&step, "given").and_then(|given| model::string(given, "character")),
            Some(Wtf16::from_utf8("chef"))
        );
    }

    #[test]
    fn a_character_outside_the_script_is_rejected() {
        let (mut state, mut context) = character_state("courtier", "one-character");
        let key = "n2-1-courtier-1";
        for character in ["poisoner", "not-a-role"] {
            let options = object(vec![("given", given_character(character))]);
            match complete_step(&mut state, &mut context, key, &options) {
                Err(StepProblem::Rejected { error_code, .. }) => {
                    assert!(matches!(error_code, "error.31" | "error.39"), "{character}");
                }
                other => panic!("unexpected {other:?}"),
            }
        }
        assert!(
            model::get(&night_queue(&state)[0], "done")
                .is_none_or(|done| !matches!(done, Value::Bool(true)))
        );
    }

    #[test]
    fn a_player_character_step_takes_a_player_and_a_character() {
        let (mut state, mut context) = character_state("gambler", "player-character");
        let key = "n2-1-gambler-1";
        let options = object(vec![
            (
                "targetIds",
                Value::Array(vec![Value::String(Wtf16::from_utf8("2"))]),
            ),
            ("given", given_character("imp")),
        ]);
        let step = complete_step(&mut state, &mut context, key, &options).unwrap();
        assert_eq!(
            model::get(&step, "given").and_then(|given| model::string(given, "character")),
            Some(Wtf16::from_utf8("imp"))
        );
        assert_eq!(
            model::array(&step, "targetIds").first(),
            Some(&Value::String(Wtf16::from_utf8("2")))
        );
    }

    #[test]
    fn a_player_character_step_without_a_player_is_rejected() {
        let (mut state, mut context) = character_state("gambler", "player-character");
        let options = object(vec![("given", given_character("imp"))]);
        match complete_step(&mut state, &mut context, "n2-1-gambler-1", &options) {
            Err(StepProblem::Rejected { error_code, .. }) => assert_eq!(error_code, "error.39"),
            other => panic!("unexpected {other:?}"),
        }
    }

    fn gambler_guess(
        state: &mut State,
        context: &mut ExecutionContext,
        target: &str,
        character: &str,
    ) -> Value {
        complete_step(
            state,
            context,
            "n2-1-gambler-1",
            &object(vec![
                (
                    "targetIds",
                    Value::Array(vec![Value::String(Wtf16::from_utf8(target))]),
                ),
                ("given", given_character(character)),
            ]),
        )
        .unwrap()
    }

    fn gambler_effect(kind: &str) -> Value {
        object(vec![
            ("id", text_value("eff-gambler")),
            ("kind", text_value(kind)),
            ("sourceId", text_value("2")),
            ("targetId", text_value("1")),
            (
                "start",
                object(vec![
                    ("phase", text_value("night")),
                    ("number", Value::Number(2.0)),
                ]),
            ),
            (
                "expires",
                object(vec![
                    ("phase", text_value("night")),
                    ("number", Value::Number(3.0)),
                ]),
            ),
            ("active", Value::Bool(true)),
        ])
    }

    #[test]
    fn a_correct_gambler_guess_keeps_the_gambler_alive() {
        let (mut state, mut context) = character_state("gambler", "player-character");
        let step = gambler_guess(&mut state, &mut context, "2", "imp");
        let actor = Wtf16::from_utf8("1");
        assert!(model::is_alive(&state, &actor));
        assert!(model::array(state.value(), "deaths").is_empty());
        assert!(model::boolean(&step, "done").unwrap());
        assert_eq!(
            model::string(&step, "noteKey").and_then(|value| value.to_utf8().ok()),
            Some("note.finished".to_string())
        );
    }

    #[test]
    fn a_wrong_gambler_guess_kills_the_gambler() {
        let (mut state, mut context) = character_state("gambler", "player-character");
        gambler_guess(&mut state, &mut context, "2", "chef");
        let actor = Wtf16::from_utf8("1");
        assert!(!model::is_alive(&state, &actor));
        let deaths = model::array(state.value(), "deaths");
        assert_eq!(deaths.len(), 1);
        assert_eq!(
            model::string(&deaths[0], "playerId").and_then(|value| value.to_utf8().ok()),
            Some("1".to_string())
        );
        assert_eq!(
            model::string(&deaths[0], "cause").and_then(|value| value.to_utf8().ok()),
            Some("gambler".to_string())
        );
        assert_eq!(model::integer(&deaths[0], "number"), Some(2));
        assert!(
            model::array(state.value(), "log")
                .iter()
                .any(|entry| model::boolean(entry, "secret").unwrap_or(false)
                    && model::string_eq(entry, "roleId", "gambler"))
        );
    }

    #[test]
    fn a_poisoned_or_drunk_gambler_does_not_die_on_a_wrong_guess() {
        for kind in ["poison", "drunk"] {
            let (mut state, mut context) = character_state("gambler", "player-character");
            model::with_state_object(&mut state, |root| {
                model::push(root, "effects", gambler_effect(kind));
            });
            gambler_guess(&mut state, &mut context, "2", "chef");
            assert!(
                model::is_alive(&state, &Wtf16::from_utf8("1")),
                "a {kind}ed Gambler has no ability"
            );
            assert!(model::array(state.value(), "deaths").is_empty());
        }
    }

    #[test]
    fn the_gambler_may_guess_a_dead_player() {
        let (mut state, mut context) = character_state("gambler", "player-character");
        model::with_player(&mut state, &Wtf16::from_utf8("2"), |player| {
            model::set(player, "alive", Value::Bool(false));
        });
        gambler_guess(&mut state, &mut context, "2", "imp");
        assert!(model::is_alive(&state, &Wtf16::from_utf8("1")));
        assert!(model::array(state.value(), "deaths").is_empty());

        let (mut state, mut context) = character_state("gambler", "player-character");
        model::with_player(&mut state, &Wtf16::from_utf8("2"), |player| {
            model::set(player, "alive", Value::Bool(false));
        });
        gambler_guess(&mut state, &mut context, "2", "chef");
        assert!(!model::is_alive(&state, &Wtf16::from_utf8("1")));
    }

    #[test]
    fn a_completed_ability_records_its_actor_in_the_wake_ledger() {
        let (mut state, mut context) = character_state("courtier", "one-character");
        complete_step(
            &mut state,
            &mut context,
            "n2-1-courtier-1",
            &object(vec![("given", given_character("chef"))]),
        )
        .unwrap();
        assert_eq!(woke_tonight(&state), vec![Wtf16::from_utf8("1")]);
    }

    #[test]
    fn repeated_queue_steps_for_one_actor_keep_one_wake() {
        let (mut state, _) = character_state("courtier", "one-character");
        model::with_state_object(&mut state, |root| {
            let night = model::field_mut(root, "night").unwrap();
            if let Some(queue) = model::array_mut(night, "queue")
                && let Some(first) = queue.first().cloned()
            {
                queue.push(first);
            }
        });
        assert_eq!(woke_tonight(&state), vec![Wtf16::from_utf8("1")]);
    }

    #[test]
    fn a_blocked_role_is_absent_from_the_queue() {
        let (mut state, _) = started(
            7,
            &[
                "washerwoman",
                "chef",
                "empath",
                "soldier",
                "mayor",
                "poisoner",
                "imp",
            ],
        );
        assert!(queue_has(&state, "chef"));
        block_step(&mut state, &Wtf16::from_utf8("chef"));
        assert!(!queue_has(&state, "chef"));
        assert!(queue_has(&state, "empath"));
        assert!(queue_has(&state, "poisoner"));
    }

    #[test]
    fn a_blocked_player_is_absent_from_the_queue() {
        let (mut state, _) = started(
            7,
            &[
                "washerwoman",
                "chef",
                "empath",
                "soldier",
                "mayor",
                "poisoner",
                "imp",
            ],
        );
        let chef = model::actors(&state, "chef")[0].clone();
        block_step(&mut state, &chef);
        assert!(!queue_has(&state, "chef"));
        assert!(queue_has(&state, "empath"));
    }

    #[test]
    fn a_failed_execution_of_a_dead_player_still_lets_the_zombuul_wake() {
        let (mut state, mut context) = zombuul_night(1, 2);
        model::set_text(&mut state, "phase", "day");
        model::with_player(&mut state, &Wtf16::from_utf8("3"), |player| {
            model::set(player, "alive", Value::Bool(false));
        });
        crate::tb::day::execute_by_decision(
            &mut state,
            &mut context,
            &Wtf16::from_utf8("3"),
            false,
        )
        .unwrap();
        assert!(
            model::array(state.value(), "deaths").is_empty(),
            "a corpse execution records no death"
        );
        assert!(queue_has(&state, "zombuul"));
    }

    #[test]
    fn the_zombuul_does_not_wake_on_the_first_night() {
        let (state, _) = zombuul_night(1, 1);
        assert!(!queue_has(&state, "zombuul"));
    }

    #[test]
    fn the_zombuul_attack_step_kills_its_target() {
        let (mut state, mut context) = zombuul_night(2, 2);
        crate::tb::night::start_night(&mut state, &mut context).unwrap();
        let step = crate::tb::night::night_queue(&state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "zombuul"))
            .expect("the Zombuul wakes at night 2");
        let key = model::string(&step, "key").unwrap().to_utf8().unwrap();
        let target = Wtf16::from_utf8("2");
        crate::tb::night::complete_step(
            &mut state,
            &mut context,
            &key,
            &object(vec![(
                "targetIds",
                Value::Array(vec![Value::String(target.clone())]),
            )]),
        )
        .unwrap();
        crate::tb::outcomes::record_bmr_outcome(
            &mut state,
            &mut context,
            &key,
            &object(vec![(
                "deathIds",
                Value::Array(vec![Value::String(target.clone())]),
            )]),
        )
        .unwrap();
        assert!(!model::is_alive(&state, &target));
        assert!(model::is_alive(&state, &Wtf16::from_utf8("1")));
        let deaths = model::array(state.value(), "deaths");
        assert_eq!(deaths.len(), 1);
        assert_eq!(
            model::string(&deaths[0], "playerId")
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("2")
        );
    }

    #[test]
    fn a_mixed_script_orders_the_queue_by_the_shared_nightsheet() {
        let json = r#"{"v":4,"phase":"night","night":{"number":1,"queue":[],"blocked":[],"woke":[]},"players":{"1":{"id":"1","seat":1,"name":"","roleId":"soldier","alive":true},"2":{"id":"2","seat":2,"name":"","roleId":"monk","alive":true},"3":{"id":"3","seat":3,"name":"","roleId":"sailor","alive":true},"4":{"id":"4","seat":4,"name":"","roleId":"courtier","alive":true},"5":{"id":"5","seat":5,"name":"","roleId":"clockmaker","alive":true},"6":{"id":"6","seat":6,"name":"","roleId":"poisoner","alive":true},"7":{"id":"7","seat":7,"name":"","roleId":"imp","alive":true}},"order":["1","2","3","4","5","6","7"],"script":{"id":"mixed","name":"Mixed","edition":"custom","source":"file","roles":["soldier","monk","sailor","courtier","clockmaker","poisoner","imp","ravenkeeper","oracle","tealady"]}}"#;
        let state = State::parse(json).unwrap();
        let queue = build_queue(&state);
        let ids: Vec<String> = queue
            .iter()
            .filter_map(|step| {
                model::string(step, "roleId")
                    .or_else(|| model::string(step, "system"))
                    .and_then(|value| value.to_utf8().ok())
            })
            .collect();
        assert_eq!(
            ids,
            [
                "minioninfo",
                "demoninfo",
                "sailor",
                "poisoner",
                "courtier",
                "clockmaker"
            ]
        );
    }

    #[test]
    fn the_gambler_may_guess_their_own_character() {
        let (mut state, mut context) = character_state("gambler", "player-character");
        gambler_guess(&mut state, &mut context, "1", "imp");
        assert!(!model::is_alive(&state, &Wtf16::from_utf8("1")));
    }
}
