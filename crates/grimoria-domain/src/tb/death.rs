//! Trouble Brewing death, Demon succession and win resolution.

use grimoria_wire::{Value, Wtf16};

use crate::effects::{is_impaired, mayor_redirects, protection_for, soldier_safe, state_at};
use crate::kernel::ExecutionContext;
use crate::state::State;

use super::model::{self, object, set, text_value};

#[derive(Clone, Debug)]
pub enum Attack {
    NoDeath(String),
    NeedsRedirect(Vec<Value>),
    Death {
        player_id: Wtf16,
        death: Value,
        inheritance: Inheritance,
        redirected: bool,
        was_demon: bool,
        living_before: usize,
    },
}

#[derive(Clone, Debug)]
pub enum Inheritance {
    None,
    Inherited { heir: Wtf16, via: &'static str },
    Pending(Vec<Value>),
}

pub fn kill(
    state: &mut State,
    context: &mut ExecutionContext,
    player_id: &Wtf16,
    cause: &str,
    phase: &str,
    number: u32,
) -> Option<Value> {
    kill_with(state, context, player_id, cause, phase, number, false)
}

pub fn kill_with(
    state: &mut State,
    context: &mut ExecutionContext,
    player_id: &Wtf16,
    cause: &str,
    phase: &str,
    number: u32,
    bypass: bool,
) -> Option<Value> {
    let player = model::player(state, player_id)?.clone();
    if !model::boolean(&player, "alive").unwrap_or(false) {
        return None;
    }
    if cause == "execution" && !bypass && devil_advocate_protects(state, player_id, state_at(state))
    {
        log_prevented(state, context, player_id, cause, "devilsadvocate");
        return None;
    }
    if !bypass && sailor_safe(state, player_id, state_at(state)) {
        log_prevented(state, context, player_id, cause, "sailor");
        return None;
    }
    if !bypass && tealady_protects(state, player_id, state_at(state)) {
        log_prevented(state, context, player_id, cause, "tea-lady");
        return None;
    }
    if !bypass && innkeeper_safe(state, player_id, state_at(state)) {
        log_prevented(state, context, player_id, cause, "innkeeper");
        return None;
    }
    if !bypass && fool_survives(state, player_id, state_at(state)) {
        model::with_player(state, player_id, |player| {
            if let Some(used) = model::field_mut(player, "used") {
                model::set(used, "fool", Value::Bool(true));
            } else {
                model::set(player, "used", object(vec![("fool", Value::Bool(true))]));
            }
        });
        log_prevented(state, context, player_id, cause, "fool");
        return None;
    }
    let living_before = model::living_ids(state).len();
    let impaired = is_impaired(state, player_id, state_at(state));
    let role_id = model::role_of(&player);
    let registered_dead = model::boolean(&player, "registeredDead").unwrap_or(false);
    let zombuul_registers_death =
        role_id.as_deref() == Some("zombuul") && !impaired && !registered_dead;
    let mut death = object(vec![
        (
            "id",
            text_value(&format!(
                "death-{}-{}",
                model::array(state.value(), "deaths").len() + 1,
                context.next_id_suffix(4)
            )),
        ),
        ("playerId", Value::String(player_id.clone())),
        (
            "roleId",
            role_id
                .clone()
                .map_or(Value::Null, |role| text_value(&role)),
        ),
        ("cause", text_value(cause)),
        ("phase", text_value(phase)),
        ("number", Value::Number(f64::from(number))),
        ("at", Value::String(context.at.clone())),
        ("impaired", Value::Bool(impaired)),
        ("livingBefore", Value::Number(living_before as f64)),
    ]);
    if zombuul_registers_death {
        set(&mut death, "registeredDead", Value::Bool(true));
    }
    model::with_player(state, player_id, |player| {
        if zombuul_registers_death {
            set(player, "registeredDead", Value::Bool(true));
        } else {
            set(player, "alive", Value::Bool(false));
        }
        set(
            player,
            "deadAt",
            object(vec![
                ("phase", text_value(phase)),
                ("number", Value::Number(f64::from(number))),
                ("cause", text_value(cause)),
            ]),
        );
        set(player, "voteToken", Value::Bool(true));
    });
    model::with_state_object(state, |root| model::push(root, "deaths", death.clone()));
    if !zombuul_registers_death
        && phase == "night"
        && let Some(role @ ("ravenkeeper" | "sweetheart")) = role_id.as_deref()
    {
        super::night::insert_death_step(state, role, player_id);
    }
    // Barber r1757: a sober death tonight queues the Demon's swap. A death
    // during the day is picked up by the next night's queue.
    if !zombuul_registers_death && phase == "night" {
        super::barber::on_death(state, player_id);
    }
    // Klutz r1758: the death is the trigger. The public choice is recorded as
    // soon as the player learns of it and completes this step.
    if !zombuul_registers_death && role_id.as_deref() == Some("klutz") {
        super::night::insert_death_step(state, "klutz", player_id);
    }
    // "If the Demon kills you, you learn that it is 1 of 2 players" (Sage
    // r3009). Only the Demon's own attack carries this cause; execution and
    // other ability deaths never wake the Sage.
    if !zombuul_registers_death
        && phase == "night"
        && cause == "demon"
        && model::effective_role(&player).as_deref() == Some("sage")
    {
        super::sage::on_demon_kill(state, player_id);
    }
    let role_label = role_id
        .as_deref()
        .map(super::roles::label_ru)
        .unwrap_or("—");
    super::setup::add_setup_log(
        state,
        context,
        "death",
        &format!("{} погибает", model::name_of(state, player_id)),
        &format!("Причина: {cause}. Роль: {role_label}."),
        Some(player_id),
        true,
    );
    model::with_state_object(state, |root| {
        if let Some(Value::Array(log)) = model::field_mut(root, "log")
            && let Some(latest) = log.last_mut()
        {
            model::set(latest, "consequence", text_value("death"));
        }
    });
    Some(death)
}

/// Appends the TS kill-option fields to a recorded death and to the stored
/// record, preserving the reference engine's field order.
/// Records the shared "death prevented" log line and its consequence.
pub(crate) fn log_prevented(
    state: &mut State,
    context: &mut ExecutionContext,
    player_id: &Wtf16,
    cause: &str,
    protection: &str,
) {
    let name = model::name_of(state, player_id);
    super::setup::add_setup_log(
        state,
        context,
        "death",
        &format!("{name}: смерть предотвращена"),
        &format!("Причина: {cause}. Защита: {protection}."),
        Some(player_id),
        true,
    );
    model::with_state_object(state, |root| {
        if let Some(Value::Array(log)) = model::field_mut(root, "log")
            && let Some(latest) = log.last_mut()
        {
            set(latest, "consequence", text_value("prevented"));
        }
    });
}

pub fn annotate_death(state: &mut State, death: &mut Value, fields: &[(&str, Value)]) {
    for (name, value) in fields {
        model::set(death, name, value.clone());
    }
    let id = model::string(death, "id").unwrap_or_default();
    model::with_state_object(state, |root| {
        if let Some(Value::Array(deaths)) = model::field_mut(root, "deaths")
            && let Some(stored) = deaths
                .iter_mut()
                .find(|stored| model::string(stored, "id").as_ref() == Some(&id))
        {
            for (name, value) in fields {
                model::set(stored, name, value.clone());
            }
        }
    });
}

/// A death the Storyteller announces without the player actually dying: the
/// Zombuul's first death.
pub fn is_registered_death(death: &Value) -> bool {
    model::boolean(death, "registeredDead").unwrap_or(false)
}

/// The Vigormortis marker: this dead Minion keeps its ability.
pub fn retains_ability(death: &Value) -> bool {
    model::boolean(death, "retainAbility").unwrap_or(false)
}

/// Marks the player's latest death as retaining its ability. Returns whether a
/// death record was found.
pub fn mark_ability_retained(state: &mut State, player_id: &Wtf16) -> bool {
    let mut found = false;
    model::with_state_object(state, |root| {
        let position = match model::get(root, "deaths") {
            Some(Value::Array(deaths)) => deaths
                .iter()
                .rposition(|death| model::string(death, "playerId").as_ref() == Some(player_id)),
            _ => None,
        };
        let Some(position) = position else {
            return;
        };
        if let Some(Value::Array(deaths)) = model::field_mut(root, "deaths")
            && let Some(death) = deaths.get_mut(position)
        {
            model::set(death, "retainAbility", Value::Bool(true));
            found = true;
        }
    });
    found
}

/// Clears a player's ability-use state so the ability may be used again:
/// every `used` flag and every impairment effect targeting the player.
pub fn reset_ability(state: &mut State, player: &Wtf16) {
    // Professor r1775 and Shabaloth r1790 restore the once-per-game abilities
    // only; impairment and last-target memory stay untouched.
    const RESTORED: &[&str] = &[
        "professor",
        "assassin",
        "courtier",
        "fool",
        "zombuul",
        "moonchildTarget",
        "moonchildTargetEvil",
        "moonchildResolved",
    ];
    model::with_player(state, player, |player| {
        if let Some(used) = model::field_mut(player, "used")
            && let Value::Object(entries) = used
        {
            entries.retain(|(key, _)| {
                let name = key.to_utf8().unwrap_or_default();
                !RESTORED.contains(&name.as_str())
            });
        }
    });
}

/// Brings a dead (or registered-dead) player back to life. Death records stay
/// in history; only the player's current state and ability use are reset.
pub fn resurrect(state: &mut State, player: &Wtf16) -> bool {
    let Some(target) = model::player(state, player) else {
        return false;
    };
    let alive = model::boolean(target, "alive").unwrap_or(false);
    let registered_dead = model::boolean(target, "registeredDead").unwrap_or(false);
    if alive && !registered_dead {
        return false;
    }
    model::with_player(state, player, |target| {
        model::set(target, "alive", Value::Bool(true));
        model::set(target, "registeredDead", Value::Bool(false));
        model::set(target, "deadAt", Value::Null);
        model::set(target, "voteToken", Value::Bool(true));
    });
    reset_ability(state, player);
    true
}

fn minions(state: &State) -> Vec<Wtf16> {
    model::living_ids(state)
        .into_iter()
        .filter(|id| {
            model::player_role(state, id)
                .as_deref()
                .and_then(super::roles::team_of)
                == Some(super::roles::Team::Minion)
        })
        .collect()
}

pub fn become_demon(
    state: &mut State,
    heir: &Wtf16,
    role: &str,
    via: &str,
    context: &mut ExecutionContext,
) {
    let previous = model::player_role(state, heir);
    let name = model::name_of(state, heir);
    model::with_player(state, heir, |player| {
        set(
            player,
            "changedFrom",
            previous.map_or(Value::Null, |role| text_value(&role)),
        );
        set(player, "roleId", text_value(role));
        set(player, "shownRoleId", text_value(role));
        set(player, "team", text_value("evil"));
        let has_demon = model::array(player, "reminders")
            .iter()
            .any(|value| matches!(value, Value::String(text) if text.to_utf8().as_deref() == Ok("Демон")));
        if !has_demon {
            model::push(player, "reminders", text_value("Демон"));
        }
    });
    let pending: Vec<String> = super::night::night_queue(state)
        .into_iter()
        .filter(|step| !model::boolean(step, "done").unwrap_or(false))
        .filter(|step| !model::boolean(step, "skipped").unwrap_or(false))
        .filter(|step| model::string(step, "actorId").as_ref() == Some(heir))
        .filter(|step| {
            model::string(step, "roleId")
                .and_then(|value| value.to_utf8().ok())
                .is_some_and(|current| current != role)
        })
        .filter_map(|step| model::string(&step, "key").and_then(|value| value.to_utf8().ok()))
        .collect();
    for key in pending {
        super::night::update_step_fields(
            state,
            &key,
            vec![
                ("done", Value::Bool(true)),
                ("skipped", Value::Bool(true)),
                (
                    "note",
                    text_value("Роль изменилась до шага: теперь это Демон."),
                ),
                ("noteKey", text_value("note.roleChangedDemon")),
            ],
        );
    }
    model::with_state_object(state, |root| {
        if let Some(effects) = model::field_mut(root, "effects").and_then(|value| match value {
            Value::Array(items) => Some(items),
            _ => None,
        }) {
            for effect in effects.iter_mut() {
                if model::string(effect, "sourceId").as_ref() == Some(heir) {
                    model::set(effect, "active", Value::Bool(false));
                }
            }
        }
        if let Some(night) = model::field_mut(root, "night") {
            set(night, "demonChanged", Value::Bool(true));
        }
    });
    let detail = if via == "scarletwoman" {
        "Алая женщина становится Демоном. Порог живых соблюдён."
    } else {
        "Приспешник получает роль Демона после самоубийства Чёрта."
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
            text_value(&match model::phase(state).as_str() {
                "night" => format!("Ночь {}", model::night_number(state).max(1)),
                _ => format!("День {}", model::day_number(state).max(1)),
            }),
        ),
        ("kind", text_value("role-change")),
        ("title", text_value(&format!("Новый Демон: {name}"))),
        ("detail", text_value(detail)),
        ("playerId", Value::String(heir.clone())),
        ("secret", Value::Bool(true)),
    ]);
    model::add_log(state, log);
}
pub fn resolve_demon_death(
    state: &mut State,
    context: &mut ExecutionContext,
    victim: &Wtf16,
    cause: &str,
    living_before: usize,
) -> Inheritance {
    if model::player_role(state, victim).as_deref() == Some("zombuul") {
        return Inheritance::None;
    }
    let scarlet = model::living_ids(state).into_iter().find(|id| {
        model::player_role(state, id).as_deref() == Some("scarletwoman")
            && !is_impaired(state, id, state_at(state))
    });
    if let Some(scarlet) = scarlet
        && living_before >= 5
    {
        become_demon(state, &scarlet, "imp", "scarletwoman", context);
        if model::phase(state) == "night" {
            super::night::insert_demon_change_night(state, context);
        }
        return Inheritance::Inherited {
            heir: scarlet,
            via: "scarletwoman",
        };
    }
    if cause == "imp-self-kill" {
        let alive = minions(state);
        match alive.len() {
            0 => {}
            1 => {
                become_demon(state, &alive[0], "imp", "imp", context);
                if model::phase(state) == "night" {
                    super::night::insert_demon_change_night(state, context);
                }
                return Inheritance::Inherited {
                    heir: alive[0].clone(),
                    via: "imp",
                };
            }
            _ => {
                return Inheritance::Pending(
                    alive
                        .iter()
                        .map(|id| {
                            object(vec![
                                ("id", Value::String(id.clone())),
                                ("name", text_value(&model::name_of(state, id))),
                                (
                                    "roleId",
                                    model::player_role(state, id)
                                        .map_or(Value::Null, |role| text_value(&role)),
                                ),
                            ])
                        })
                        .collect(),
                );
            }
        }
    }
    let _ = victim;
    Inheritance::None
}

fn fool_survives(state: &State, target: &Wtf16, at: crate::effects::DeadAt) -> bool {
    if model::player_role(state, target).as_deref() != Some("fool") {
        return false;
    }
    if is_impaired(state, target, at) {
        return false;
    }
    let used = model::player(state, target)
        .and_then(|player| model::get(player, "used"))
        .and_then(|used| model::get(used, "fool"));
    !matches!(used, Some(Value::Bool(true)))
}

fn sailor_safe(state: &State, target: &Wtf16, at: crate::effects::DeadAt) -> bool {
    model::player_role(state, target).as_deref() == Some("sailor")
        && !is_impaired(state, target, at)
}

fn devil_advocate_protects(state: &State, target: &Wtf16, at: crate::effects::DeadAt) -> bool {
    crate::effects::active_effects(state, Some("survives-execution"), at)
        .iter()
        .any(|effect| effect.target_id.as_ref() == Some(target))
}

fn innkeeper_safe(state: &State, target: &Wtf16, at: crate::effects::DeadAt) -> bool {
    crate::effects::active_effects(state, Some("safe"), at)
        .iter()
        .any(|effect| effect.target_id.as_ref() == Some(target))
}

fn tealady_protects(state: &State, target: &Wtf16, at: crate::effects::DeadAt) -> bool {
    let Some(tealady) = model::living_ids(state).into_iter().find(|id| {
        model::player_role(state, id).as_deref() == Some("tealady") && !is_impaired(state, id, at)
    }) else {
        return false;
    };
    let neighbours = crate::tb::registration::alive_neighbors(state, &tealady);
    if !neighbours.iter().any(|id| id == target) {
        return false;
    }
    neighbours.iter().all(|id| {
        crate::tb::registration::registers_alive(state, id)
            && model::team_of_player(state, id).is_some_and(super::roles::Team::is_good)
    })
}

/// Whether a Demon's attack on this player is prevented before any death is
/// recorded. The Fool is handled separately because surviving spends its
/// once-per-game marker.
pub fn attack_prevented(state: &State, target: &Wtf16, at: crate::effects::DeadAt) -> bool {
    protection_for(state, target, at).is_some()
        || soldier_safe(state, target, at)
        || sailor_safe(state, target, at)
        || tealady_protects(state, target, at)
        || innkeeper_safe(state, target, at)
}

/// Resolves one Demon attack, including the Mayor redirect choice.
pub fn resolve_attack(
    state: &mut State,
    context: &mut ExecutionContext,
    attacker: &Wtf16,
    target: &Wtf16,
    redirect: Option<&Wtf16>,
) -> Attack {
    resolve_attack_with(state, context, attacker, target, redirect, false)
}

pub fn resolve_attack_with(
    state: &mut State,
    context: &mut ExecutionContext,
    attacker: &Wtf16,
    target: &Wtf16,
    redirect: Option<&Wtf16>,
    bypass: bool,
) -> Attack {
    if is_impaired(state, attacker, state_at(state)) {
        return Attack::NoDeath("Демон отравлен или пьян: смерти нет.".to_string());
    }
    if !model::is_alive(state, target) {
        return Attack::NoDeath("Игрок уже мёртв: повторной смерти нет.".to_string());
    }
    if !bypass {
        if protection_for(state, target, state_at(state)).is_some() {
            return Attack::NoDeath("Цель защищена Монахом.".to_string());
        }
        if soldier_safe(state, target, state_at(state)) {
            return Attack::NoDeath("Солдат не может умереть от Демона.".to_string());
        }
        if sailor_safe(state, target, state_at(state)) {
            return Attack::NoDeath("Моряк не может умереть.".to_string());
        }
        if tealady_protects(state, target, state_at(state)) {
            return Attack::NoDeath("Сосед Чайной Леди не может умереть.".to_string());
        }
        if innkeeper_safe(state, target, state_at(state)) {
            return Attack::NoDeath("Гостинник защитил цель.".to_string());
        }
        if fool_survives(state, target, state_at(state)) {
            model::with_player(state, target, |player| {
                if let Some(used) = model::field_mut(player, "used") {
                    model::set(used, "fool", Value::Bool(true));
                } else {
                    model::set(player, "used", object(vec![("fool", Value::Bool(true))]));
                }
            });
            return Attack::NoDeath("Шут выживает в первый раз.".to_string());
        }
    }
    if mayor_redirects(state, target, state_at(state)) && redirect.is_none() {
        return Attack::NeedsRedirect(
            model::ordered(state)
                .into_iter()
                .filter(|(id, _)| id != target)
                .map(|(id, player)| {
                    object(vec![
                        ("id", Value::String(id)),
                        (
                            "name",
                            Value::String(model::string(&player, "name").unwrap_or_default()),
                        ),
                        (
                            "alive",
                            Value::Bool(model::boolean(&player, "alive").unwrap_or(false)),
                        ),
                    ])
                })
                .collect(),
        );
    }
    let mut victim = target.clone();
    let mut redirected = false;
    let mut self_kill = victim == *attacker;
    if mayor_redirects(state, target, state_at(state))
        && let Some(redirect) = redirect
        && redirect.to_utf8().as_deref() != Ok("none")
    {
        let Some(player) = model::player(state, redirect) else {
            return Attack::NoDeath("Перенаправление отменено.".to_string());
        };
        if !model::boolean(player, "alive").unwrap_or(false) {
            return Attack::NoDeath(
                "Перенаправленная цель уже мертва: дополнительной смерти нет.".to_string(),
            );
        }
        if protection_for(state, redirect, state_at(state)).is_some()
            || soldier_safe(state, redirect, state_at(state))
        {
            return Attack::NoDeath("Перенаправленная смерть предотвращена защитой.".to_string());
        }
        victim = redirect.clone();
        redirected = true;
        self_kill = false;
    }
    let player = model::player(state, &victim).cloned();
    let was_demon = player
        .as_ref()
        .and_then(model::role_of)
        .as_deref()
        .and_then(super::roles::team_of)
        == Some(super::roles::Team::Demon);
    let living_before = model::living_ids(state).len();
    let cause = if self_kill && model::player_role(state, attacker).as_deref() == Some("imp") {
        "imp-self-kill"
    } else {
        "demon"
    };
    let Some(mut death) = kill_with(
        state,
        context,
        &victim,
        cause,
        "night",
        model::night_number(state).max(1),
        bypass,
    ) else {
        return Attack::NoDeath("Смерти нет.".to_string());
    };
    if crate::rulesets::records_attack_source(context.ruleset) {
        model::set(&mut death, "attackerId", Value::String(attacker.clone()));
        if crate::rulesets::records_demon_attack_source(context.ruleset) {
            model::set(&mut death, "demon", Value::Bool(true));
        }
        model::with_state_object(state, |root| {
            if let Some(Value::Array(deaths)) = model::field_mut(root, "deaths")
                && let Some(latest) = deaths.last_mut()
            {
                model::set(latest, "attackerId", Value::String(attacker.clone()));
                if crate::rulesets::records_demon_attack_source(context.ruleset) {
                    model::set(latest, "demon", Value::Bool(true));
                }
            }
        });
    }
    // "If the Demon kills them, you die too" (Grandmother r2978). Only the
    // Demon's own attack, and only when the victim is the stored grandchild.
    super::grandmother::on_demon_kill(state, context, attacker, &victim);
    let inheritance = if was_demon && !is_registered_death(&death) {
        resolve_demon_death(state, context, &victim, cause, living_before)
    } else {
        Inheritance::None
    };
    Attack::Death {
        player_id: victim,
        death,
        inheritance,
        redirected,
        was_demon,
        living_before,
    }
}

/// Stores a pending heir choice on the step that caused the self-kill.
pub fn store_pending_inheritance(step: &mut Value, options: Vec<Value>) {
    set(
        step,
        "pending",
        object(vec![
            ("kind", text_value("demon-inheritance")),
            ("options", Value::Array(options)),
        ]),
    );
}

pub fn check_win_guard(state: &State) -> bool {
    super::night::night_queue(state).iter().any(|step| {
        model::get(step, "pending").is_some_and(|pending| {
            !matches!(pending, Value::Null)
                && model::string_eq(pending, "kind", "demon-inheritance")
        })
    })
}

pub fn check_win(
    state: &mut State,
    end_of_day: bool,
    context: &mut ExecutionContext,
) -> Option<Value> {
    if model::get(state.value(), "winner").is_some_and(|winner| !matches!(winner, Value::Null)) {
        return model::get(state.value(), "winner").cloned();
    }
    // Klutz r1758: "When you learn that you died, publicly choose 1 alive
    // player: if they are evil, your team loses." The recorded choice ends the
    // game immediately and overrides the usual Demon and two-alive checks.
    if let Some(team) = super::klutz::loss(state) {
        return Some(set_winner(state, team, "klutz", context));
    }
    if check_win_guard(state) {
        return None;
    }
    // Mastermind r2993 suspends every win until the extra day resolves.
    if super::mastermind::active(state) {
        return None;
    }
    // Evil Twin r3101: "If the good player is executed, evil wins." The
    // execution is resolved before its death, so the pair is read first; an
    // execution of an already dead player still names its target.
    let executed = model::get(state.value(), "day")
        .and_then(|day| model::get(day, "execution"))
        .filter(|execution| model::string_eq(execution, "cause", "execution"))
        .and_then(|execution| model::string(execution, "playerId"));
    if let Some(executed) = executed
        && super::eviltwin::good_twin_executed(state, &executed)
    {
        return Some(set_winner(state, "evil", "evil-twin", context));
    }
    let phase = model::phase(state);
    let at = state_at(state);
    let living = model::living_ids(state);
    if let Some(death) = array_last(state, "deaths")
        && model::string_eq(&death, "cause", "execution")
        && model::string_eq(&death, "roleId", "saint")
        && !model::boolean(&death, "impaired").unwrap_or(false)
    {
        let evil = model::player_role(
            state,
            &model::string(&death, "playerId").unwrap_or_default(),
        )
        .as_deref()
        .and_then(super::roles::team_of)
        .is_some_and(|team| {
            team == super::roles::Team::Minion || team == super::roles::Team::Demon
        });
        return Some(set_winner(
            state,
            if evil { "good" } else { "evil" },
            "saint",
            context,
        ));
    }
    // Vortox r3017: "Each day, if no-one is executed, evil wins." An execution
    // that was survived still counts, and a dead or impaired Vortox says
    // nothing.
    if end_of_day && phase == "day" && !has_execution_today(state) && super::vortox::alive(state) {
        return Some(set_winner(state, super::vortox::WINNER, "vortox", context));
    }
    if end_of_day && phase == "day" && !has_execution_today(state) && living.len() == 3 {
        let mayor = living.iter().any(|id| mayor_redirects(state, id, at));
        if mayor {
            return Some(set_winner(state, "good", "mayor", context));
        }
    }
    // A real Demon execution with a living Mastermind continues the game.
    if super::mastermind::arm(state, context) {
        return None;
    }
    let demon_alive = living.iter().any(|id| {
        model::player_role(state, id)
            .as_deref()
            .and_then(super::roles::team_of)
            == Some(super::roles::Team::Demon)
    });
    if !demon_alive {
        // Evil Twin r3101: "Good can't win if you both live." The separate
        // two-alive evil win is not suspended.
        if super::eviltwin::blocks_good_win(state) {
            if living.len() <= 2 {
                return Some(set_winner(state, "evil", "two-alive", context));
            }
            return None;
        }
        return Some(set_winner(state, "good", "demon-dead", context));
    }
    if living.len() <= 2 {
        return Some(set_winner(state, "evil", "two-alive", context));
    }
    None
}

fn has_execution_today(state: &State) -> bool {
    model::get(state.value(), "day")
        .and_then(|day| model::get(day, "execution"))
        .is_some_and(|execution| {
            !matches!(execution, Value::Null) && model::string_eq(execution, "cause", "execution")
        })
}

fn array_last(state: &State, field: &str) -> Option<Value> {
    model::array(state.value(), field).last().cloned()
}

pub fn set_winner(
    state: &mut State,
    team: &str,
    reason: &str,
    context: &mut ExecutionContext,
) -> Value {
    let title = if team == "good" {
        "Победа добра"
    } else {
        "Победа зла"
    };
    let detail = match reason {
        "demon-dead" => "Демон мёртв, и никто не унаследовал его роль.",
        "saint" => "Святой казнён, и его способность действовала.",
        "mayor" => "Мэр жив, в городе ровно три игрока и казни не было.",
        "two-alive" => "В живых осталось двое.",
        "vortox" => "День закончился без казни, а Вортокс жив.",
        "mastermind" => "Кукловод продлил игру на один день.",
        "mastermind-no-execution" => {
            "Кукловод продлил игру, но в дополнительный день никого не казнили."
        }
        "klutz" => "Растяпа публично выбрал злого игрока, и его команда проигрывает.",
        "evil-twin" => "Казнён добрый Близнец, и зло побеждает.",
        _ => "",
    };
    let winner = object(vec![
        ("team", text_value(team)),
        ("reason", text_value(reason)),
        ("title", text_value(title)),
        ("detail", text_value(detail)),
        ("at", Value::String(context.at.clone())),
    ]);
    state.set("winner", winner.clone());
    model::set_text(state, "phase", "over");
    model::set_bool(state, "reviewOpen", false);
    super::setup::add_setup_log(state, context, "winner", title, detail, None, false);
    winner
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tb::setup::deal_game;
    use crate::tb::setup::tests_support::{game, with_bluffs};

    fn dealt(count: u32, bag: &[&str]) -> State {
        let mut state = game(count, bag);
        with_bluffs(&mut state);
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

    fn find_role(state: &State, role_id: &str) -> Wtf16 {
        model::actors(state, role_id).first().cloned().unwrap()
    }

    fn context(state: &State) -> ExecutionContext {
        ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            state,
        )
    }

    #[test]
    fn the_retain_ability_marker_round_trips_on_the_latest_death() {
        let mut state = State::parse(
            r#"{"v":4,"deaths":[{"id":"killed-minion","playerId":"2","retainAbility":true},{"id":"killed-town","playerId":"3"}]}"#,
        )
        .unwrap();
        let (minion, town) = (Wtf16::from_utf8("2"), Wtf16::from_utf8("3"));
        let latest = model::array(state.value(), "deaths")[0].clone();
        assert!(retains_ability(&latest));
        assert!(!retains_ability(&model::array(state.value(), "deaths")[1]));

        assert!(mark_ability_retained(&mut state, &town));
        assert!(retains_ability(&model::array(state.value(), "deaths")[1]));
        assert!(mark_ability_retained(&mut state, &minion));
        assert!(!mark_ability_retained(
            &mut state,
            &Wtf16::from_utf8("no-death")
        ));
    }

    #[test]
    fn an_imp_attack_kills_an_unprotected_player() {
        let mut state = dealt(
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
        let imp = find_role(&state, "imp");
        let target = model::order(&state)
            .into_iter()
            .find(|id| id != &imp)
            .unwrap();
        let mut context = context(&state);
        model::with_state_object(&mut state, |root| {
            if let Some(night) = model::field_mut(root, "night") {
                model::set(night, "number", Value::Number(2.0));
            }
        });
        model::set_text(&mut state, "phase", "night");
        match resolve_attack(&mut state, &mut context, &imp, &target, None) {
            Attack::Death { player_id, .. } => assert_eq!(player_id, target),
            other => panic!("unexpected {other:?}"),
        }
        assert!(!model::is_alive(&state, &target));
    }

    #[test]
    fn the_fool_survives_once_then_dies() {
        use crate::command::Inputs;
        use grimoria_wire::Wtf16;

        let mut state =
            crate::tb::setup::create_game(7, &Wtf16::from_utf8("2026-11-28T00:00:00.000Z"));
        let bag = Value::parse(
            r#"{"id":"fool-1","type":"bagUpdate","payload":{"patch":{"script":{"id":"fool-mixed","name":"Fool","edition":"custom","source":"file","roles":["chef","empath","soldier","monk","fool","poisoner","imp","washerwoman","librarian","investigator"]},"count":7,"resetRoster":true,"roles":["chef","empath","soldier","monk","fool","poisoner","imp"],"bluffs":["washerwoman","librarian","investigator"]}}}"#,
        )
        .unwrap();
        let inputs = |id: &str| {
            Inputs::parse(&format!(
                r#"{{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"{id}"}}"#
            ))
            .unwrap()
        };
        let response = crate::apply(&mut state, &bag, &inputs("fool-1"));
        assert_eq!(
            model::string(&response, "status")
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("allowed"),
            "{}",
            response.to_wire()
        );
        let start = Value::parse(r#"{"id":"fool-2","type":"startGame","payload":{}}"#).unwrap();
        let response = crate::apply(&mut state, &start, &inputs("fool-2"));
        assert_eq!(
            model::string(&response, "status")
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("allowed"),
            "{}",
            response.to_wire()
        );
        let imp = find_role(&state, "imp");
        let fool = find_role(&state, "fool");
        let mut context = context(&state);
        match resolve_attack(&mut state, &mut context, &imp, &fool, None) {
            Attack::NoDeath(_) => {}
            other => panic!("unexpected {other:?}"),
        }
        assert!(model::is_alive(&state, &fool));
        model::with_state_object(&mut state, |root| {
            if let Some(night) = model::field_mut(root, "night") {
                model::set(night, "number", Value::Number(2.0));
            }
        });
        model::set_text(&mut state, "phase", "night");
        match resolve_attack(&mut state, &mut context, &imp, &fool, None) {
            Attack::Death { player_id, .. } => assert_eq!(player_id, fool),
            other => panic!("unexpected {other:?}"),
        }
        assert!(!model::is_alive(&state, &fool));
    }

    #[test]
    fn the_fool_survives_an_execution_once() {
        use crate::command::Inputs;
        use grimoria_wire::Wtf16;

        let mut state =
            crate::tb::setup::create_game(7, &Wtf16::from_utf8("2026-11-28T00:00:00.000Z"));
        let bag = Value::parse(
            r#"{"id":"fool-x1","type":"bagUpdate","payload":{"patch":{"script":{"id":"fool-mixed-x","name":"Fool","edition":"custom","source":"file","roles":["chef","empath","soldier","monk","fool","poisoner","imp","washerwoman","librarian","investigator"]},"count":7,"resetRoster":true,"roles":["chef","empath","soldier","monk","fool","poisoner","imp"],"bluffs":["washerwoman","librarian","investigator"]}}}"#,
        )
        .unwrap();
        let inputs = |id: &str| {
            Inputs::parse(&format!(
                r#"{{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"{id}"}}"#
            ))
            .unwrap()
        };
        let _ = crate::apply(&mut state, &bag, &inputs("fool-x1"));
        let start = Value::parse(r#"{"id":"fool-x2","type":"startGame","payload":{}}"#).unwrap();
        let _ = crate::apply(&mut state, &start, &inputs("fool-x2"));
        let fool = find_role(&state, "fool");
        let mut context = context(&state);
        assert!(kill(&mut state, &mut context, &fool, "execution", "day", 1).is_none());
        assert!(model::is_alive(&state, &fool));
        assert!(kill(&mut state, &mut context, &fool, "execution", "day", 1).is_some());
        assert!(!model::is_alive(&state, &fool));
    }

    #[test]
    fn the_sailor_cannot_die() {
        use crate::command::Inputs;
        use grimoria_wire::Wtf16;

        let mut state =
            crate::tb::setup::create_game(7, &Wtf16::from_utf8("2026-11-28T00:00:00.000Z"));
        let bag = Value::parse(
            r#"{"id":"sailor-1","type":"bagUpdate","payload":{"patch":{"script":{"id":"sailor-mixed","name":"Sailor","edition":"custom","source":"file","roles":["chef","empath","soldier","monk","sailor","poisoner","imp","washerwoman","librarian","investigator"]},"count":7,"resetRoster":true,"roles":["chef","empath","soldier","monk","sailor","poisoner","imp"],"bluffs":["washerwoman","librarian","investigator"]}}}"#,
        )
        .unwrap();
        let inputs = |id: &str| {
            Inputs::parse(&format!(
                r#"{{"timestamp":"2026-11-28T00:00:00.000Z","seed":"seed","id":"{id}"}}"#
            ))
            .unwrap()
        };
        let _ = crate::apply(&mut state, &bag, &inputs("sailor-1"));
        let start = Value::parse(r#"{"id":"sailor-2","type":"startGame","payload":{}}"#).unwrap();
        let _ = crate::apply(&mut state, &start, &inputs("sailor-2"));
        let imp = find_role(&state, "imp");
        let sailor = find_role(&state, "sailor");
        let mut context = context(&state);
        assert!(matches!(
            resolve_attack(&mut state, &mut context, &imp, &sailor, None),
            Attack::NoDeath(_)
        ));
        assert!(model::is_alive(&state, &sailor));
        assert!(matches!(
            resolve_attack(&mut state, &mut context, &imp, &sailor, None),
            Attack::NoDeath(_)
        ));
        assert!(model::is_alive(&state, &sailor));
        assert!(kill(&mut state, &mut context, &sailor, "execution", "day", 1).is_none());
        assert!(model::is_alive(&state, &sailor));
    }

    #[test]
    fn the_tealady_protects_good_neighbours() {
        use crate::tb::setup::tests_support::game;

        let mut state = game(5, &["tealady", "chef", "imp", "empath", "soldier"]);
        let assign = |state: &mut State, id: &str, role: &str, team: &str| {
            model::with_player(state, &Wtf16::from_utf8(id), |player| {
                model::set(player, "roleId", text_value(role));
                model::set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "tealady", "good");
        assign(&mut state, "2", "chef", "good");
        assign(&mut state, "3", "imp", "evil");
        assign(&mut state, "4", "empath", "good");
        assign(&mut state, "5", "soldier", "good");
        let target = Wtf16::from_utf8("2");
        let imp = Wtf16::from_utf8("3");
        let mut context = context(&state);
        assert!(matches!(
            resolve_attack(&mut state, &mut context, &imp, &target, None),
            Attack::NoDeath(_)
        ));
        assert!(model::is_alive(&state, &target));
        assert!(kill(&mut state, &mut context, &target, "execution", "day", 1).is_none());
        assert!(model::is_alive(&state, &target));
    }

    #[test]
    fn the_assassin_bypasses_the_sailor() {
        use crate::tb::setup::tests_support::game;

        let mut state = game(5, &["sailor", "chef", "assassin", "empath", "soldier"]);
        let assign = |state: &mut State, id: &str, role: &str, team: &str| {
            model::with_player(state, &Wtf16::from_utf8(id), |player| {
                model::set(player, "roleId", text_value(role));
                model::set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "sailor", "good");
        assign(&mut state, "2", "chef", "good");
        assign(&mut state, "3", "assassin", "evil");
        assign(&mut state, "4", "empath", "good");
        assign(&mut state, "5", "soldier", "good");
        let assassin = Wtf16::from_utf8("3");
        let sailor = Wtf16::from_utf8("1");
        let mut context = context(&state);
        assert!(matches!(
            resolve_attack_with(&mut state, &mut context, &assassin, &sailor, None, true),
            Attack::Death { .. }
        ));
        assert!(!model::is_alive(&state, &sailor));
    }

    #[test]
    fn the_assassin_bypasses_the_tealady_protection() {
        use crate::tb::setup::tests_support::game;

        let mut state = game(5, &["tealady", "chef", "assassin", "empath", "soldier"]);
        let assign = |state: &mut State, id: &str, role: &str, team: &str| {
            model::with_player(state, &Wtf16::from_utf8(id), |player| {
                model::set(player, "roleId", text_value(role));
                model::set(player, "team", text_value(team));
            });
        };
        assign(&mut state, "1", "tealady", "good");
        assign(&mut state, "2", "chef", "good");
        assign(&mut state, "3", "assassin", "evil");
        assign(&mut state, "4", "empath", "good");
        assign(&mut state, "5", "soldier", "good");
        let assassin = Wtf16::from_utf8("3");
        let target = Wtf16::from_utf8("2");
        let mut context = context(&state);
        assert!(matches!(
            resolve_attack(&mut state, &mut context, &assassin, &target, None),
            Attack::NoDeath(_)
        ));
        assert!(model::is_alive(&state, &target));
        assert!(matches!(
            resolve_attack_with(&mut state, &mut context, &assassin, &target, None, true),
            Attack::Death { .. }
        ));
        assert!(!model::is_alive(&state, &target));
    }

    #[test]
    fn the_soldier_survives_a_demon_attack() {
        let mut state = dealt(
            8,
            &[
                "washerwoman",
                "librarian",
                "investigator",
                "chef",
                "soldier",
                "butler",
                "poisoner",
                "imp",
            ],
        );
        let imp = find_role(&state, "imp");
        let soldier = find_role(&state, "soldier");
        let mut context = context(&state);
        match resolve_attack(&mut state, &mut context, &imp, &soldier, None) {
            Attack::NoDeath(_) => {}
            other => panic!("unexpected {other:?}"),
        }
        assert!(model::is_alive(&state, &soldier));
    }

    #[test]
    fn a_dead_demon_ends_the_game() {
        let mut state = dealt(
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
        let imp = find_role(&state, "imp");
        model::with_player(&mut state, &imp, |player| {
            model::set(player, "alive", Value::Bool(false));
        });
        let mut context = context(&state);
        let winner = check_win(&mut state, false, &mut context).unwrap();
        assert_eq!(
            model::string(&winner, "team")
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("good")
        );
    }

    #[test]
    fn a_demon_attack_records_its_source() {
        let mut state = dealt(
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
        let imp = find_role(&state, "imp");
        let target = model::order(&state)
            .into_iter()
            .find(|id| id != &imp)
            .unwrap();
        let mut context = context(&state);
        model::with_state_object(&mut state, |root| {
            if let Some(night) = model::field_mut(root, "night") {
                model::set(night, "number", Value::Number(2.0));
            }
        });
        model::set_text(&mut state, "phase", "night");
        match resolve_attack(&mut state, &mut context, &imp, &target, None) {
            Attack::Death { .. } => {}
            other => panic!("unexpected {other:?}"),
        }
        let death = model::array(state.value(), "deaths")
            .last()
            .cloned()
            .unwrap();
        assert_eq!(model::string(&death, "attackerId").as_ref(), Some(&imp));
        assert_eq!(model::boolean(&death, "demon"), Some(true));
    }

    #[test]
    fn a_mayor_kept_alive_by_the_host_dies_at_night() {
        // Mayor r2995: the host may let the Mayor die instead of redirecting.
        let mut state = dealt(
            8,
            &[
                "washerwoman",
                "soldier",
                "virgin",
                "slayer",
                "mayor",
                "butler",
                "poisoner",
                "imp",
            ],
        );
        let imp = find_role(&state, "imp");
        let mayor = find_role(&state, "mayor");
        model::set_text(&mut state, "phase", "night");
        let mut context = context(&state);
        let chosen = Wtf16::from_utf8("none");
        let attack = resolve_attack(&mut state, &mut context, &imp, &mayor, Some(&chosen));
        match attack {
            Attack::Death { player_id, .. } => assert_eq!(player_id, mayor),
            other => panic!("unexpected {other:?}"),
        }
        assert!(!model::is_alive(&state, &mayor));
        assert_eq!(model::array(state.value(), "deaths").len(), 1);
    }

    #[test]
    fn the_scarlet_woman_inherits_when_five_players_were_alive() {
        let mut state = dealt(
            8,
            &[
                "washerwoman",
                "soldier",
                "virgin",
                "slayer",
                "mayor",
                "butler",
                "scarletwoman",
                "imp",
            ],
        );
        let imp = find_role(&state, "imp");
        let scarlet = find_role(&state, "scarletwoman");
        let living_before = model::living_ids(&state).len();
        let mut context = context(&state);
        model::with_player(&mut state, &imp, |player| {
            model::set(player, "alive", Value::Bool(false));
        });
        let inheritance =
            resolve_demon_death(&mut state, &mut context, &imp, "demon", living_before);
        match inheritance {
            Inheritance::Inherited { heir, via } => {
                assert_eq!(heir, scarlet);
                assert_eq!(via, "scarletwoman");
            }
            other => panic!("unexpected {other:?}"),
        }
        assert_eq!(model::player_role(&state, &scarlet).as_deref(), Some("imp"));
    }

    fn resurrection_state() -> State {
        State::parse(
            r#"{"v":4,"phase":"night","night":{"number":2},"players":{"1":{"id":"1","roleId":"imp","alive":false,"used":{"imp":true,"fool":true},"deadAt":{"phase":"night","number":1}},"2":{"id":"2","roleId":"chef","alive":true}},"order":["1","2"],"effects":[{"id":"e1","kind":"poison","sourceId":"2","targetId":"1","start":{"phase":"night","number":1},"active":true},{"id":"e2","kind":"poison","sourceId":"1","targetId":"2","start":{"phase":"night","number":1},"active":true}],"deaths":[{"id":"d1","playerId":"1","roleId":"imp"}]}"#,
        )
        .unwrap()
    }

    #[test]
    fn resurrect_restores_the_once_per_game_abilities_only() {
        let mut state = resurrection_state();
        let imp = Wtf16::from_utf8("1");
        assert!(resurrect(&mut state, &imp));
        assert!(model::is_alive(&state, &imp));
        let player = model::player(&state, &imp).unwrap();
        assert_eq!(model::boolean(player, "registeredDead"), Some(false));
        assert_eq!(model::get(player, "deadAt"), Some(&Value::Null));
        let used = model::get(player, "used").expect("used");
        assert_eq!(model::boolean(used, "imp"), Some(true));
        assert_eq!(model::get(used, "fool"), None);
        let effects = model::array(state.value(), "effects");
        assert_eq!(model::boolean(&effects[0], "active"), Some(true));
        assert_eq!(model::boolean(&effects[1], "active"), Some(true));
        assert_eq!(model::array(state.value(), "deaths").len(), 1);
        assert!(
            !resurrect(&mut state, &imp),
            "an alive player is not resurrected again"
        );
    }

    #[test]
    fn resurrect_clears_a_registered_death() {
        let mut state = resurrection_state();
        let imp = Wtf16::from_utf8("1");
        model::with_player(&mut state, &imp, |player| {
            model::set(player, "alive", Value::Bool(true));
            model::set(player, "registeredDead", Value::Bool(true));
        });
        assert!(resurrect(&mut state, &imp));
        assert!(model::is_alive(&state, &imp));
        assert_eq!(
            model::player(&state, &imp).and_then(|player| model::boolean(player, "registeredDead")),
            Some(false)
        );
    }

    #[test]
    fn resurrect_ignores_an_unknown_player() {
        let mut state = resurrection_state();
        assert!(!resurrect(&mut state, &Wtf16::from_utf8("9")));
    }

    fn zombuul_state() -> State {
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
            model::set(root, "night", object(vec![("number", Value::Number(2.0))]));
            model::set(root, "deaths", Value::Array(Vec::new()));
            model::set(root, "executions", Value::Array(Vec::new()));
            model::set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "night");
        state
    }

    fn is_registered_dead(state: &State, id: &Wtf16) -> bool {
        model::player(state, id)
            .and_then(|player| model::boolean(player, "registeredDead"))
            .unwrap_or(false)
    }

    #[test]
    fn the_first_zombuul_death_from_an_attack_is_only_registered() {
        let mut state = zombuul_state();
        let zombuul = Wtf16::from_utf8("1");
        let mut context = context(&state);
        let attack = resolve_attack(&mut state, &mut context, &zombuul, &zombuul, None);
        assert!(matches!(attack, Attack::Death { .. }), "{attack:?}");
        assert!(model::is_alive(&state, &zombuul));
        assert!(is_registered_dead(&state, &zombuul));
        let deaths = model::array(state.value(), "deaths");
        assert_eq!(deaths.len(), 1);
        assert!(is_registered_death(&deaths[0]));
    }

    #[test]
    fn the_first_zombuul_execution_is_only_registered() {
        let mut state = zombuul_state();
        let zombuul = Wtf16::from_utf8("1");
        let mut context = context(&state);
        let death = kill(&mut state, &mut context, &zombuul, "execution", "day", 1);
        assert!(death.as_ref().is_some_and(is_registered_death));
        assert!(model::is_alive(&state, &zombuul));
        assert!(is_registered_dead(&state, &zombuul));
        assert_eq!(model::array(state.value(), "deaths").len(), 1);
    }

    #[test]
    fn the_second_zombuul_death_is_real_and_good_wins() {
        let mut state = zombuul_state();
        let zombuul = Wtf16::from_utf8("1");
        let mut context = context(&state);
        assert!(
            kill(&mut state, &mut context, &zombuul, "execution", "day", 1)
                .as_ref()
                .is_some_and(is_registered_death)
        );
        let second = kill(&mut state, &mut context, &zombuul, "execution", "day", 2);
        assert!(
            second
                .as_ref()
                .is_some_and(|death| !is_registered_death(death))
        );
        assert!(!model::is_alive(&state, &zombuul));
        let winner = check_win(&mut state, false, &mut context).unwrap();
        assert_eq!(
            model::string(&winner, "team")
                .and_then(|value| value.to_utf8().ok())
                .as_deref(),
            Some("good")
        );
    }

    #[test]
    fn the_assassin_does_not_bypass_the_zombuul_replacement() {
        let mut state = zombuul_state();
        let zombuul = Wtf16::from_utf8("1");
        let assassin = Wtf16::from_utf8("2");
        let mut context = context(&state);
        let attack = resolve_attack_with(&mut state, &mut context, &assassin, &zombuul, None, true);
        assert!(matches!(attack, Attack::Death { .. }), "{attack:?}");
        assert!(model::is_alive(&state, &zombuul));
        assert!(is_registered_dead(&state, &zombuul));
    }

    #[test]
    fn an_impaired_zombuul_dies_for_real() {
        for kind in ["poison", "drunk"] {
            let mut state = zombuul_state();
            let zombuul = Wtf16::from_utf8("1");
            let source = Wtf16::from_utf8("2");
            let effect = object(vec![
                ("id", text_value("eff-1")),
                ("kind", text_value(kind)),
                ("sourceId", Value::String(source)),
                ("targetId", Value::String(zombuul.clone())),
                (
                    "start",
                    object(vec![
                        ("phase", text_value("night")),
                        ("number", Value::Number(1.0)),
                    ]),
                ),
                ("active", Value::Bool(true)),
            ]);
            model::with_state_object(&mut state, |root| {
                model::set(root, "effects", Value::Array(vec![effect]));
            });
            let mut context = context(&state);
            let death = kill(&mut state, &mut context, &zombuul, "execution", "day", 1);
            assert!(
                death
                    .as_ref()
                    .is_some_and(|death| !is_registered_death(death)),
                "a {kind} Zombuul dies for real"
            );
            assert!(!model::is_alive(&state, &zombuul));
            let winner = check_win(&mut state, false, &mut context).unwrap();
            assert_eq!(
                model::string(&winner, "team")
                    .and_then(|value| value.to_utf8().ok())
                    .as_deref(),
                Some("good")
            );
        }
    }
}
