//! The Lunatic (`r3112`, Bad Moon Rising).
//!
//! Pinned source: `docs/official/wiki/Lunatic.r3112.wikitext`.
//! TypeScript reference: `src/core/roles/lunatic/role.ts`.
//!
//! "You think you are a Demon, but you are not. The Demon knows who you are &
//! who you choose at night." The Lunatic wakes as the Demon it was shown
//! (`setup.lunaticShownId`), picks the same targets, and nothing happens. The
//! real Demon learns the Lunatic's name and each night's targets. The first
//! night the Lunatic is shown the right number of Minion pointers (any players)
//! and three bluffs (any good characters, including ones in play).

use grimoria_wire::{Value, Wtf16};

use crate::registry::{Edition, Team};
use crate::state::State;

use super::model::{self, object, text_value};

pub const FIRST_NOTE_KEY: &str = "note.bmr.lunaticFirst";
pub const REPORT_NOTE_KEY: &str = "note.bmr.lunaticReport";
pub const NO_TARGET_NOTE_KEY: &str = "note.bmr.lunaticReportNoTarget";
pub const CHOICE_NOTE_KEY: &str = "note.bmr.lunatic";

/// The Demon the Lunatic believes they are. Setup validates it; a missing mask
/// (legacy save) leaves `None`, and the step keeps the generic one-target shape.
pub fn shown_demon(state: &State) -> Option<String> {
    model::get(state.value(), "setup")
        .and_then(|setup| model::string(setup, "lunaticShownId"))
        .and_then(|value| value.to_utf8().ok())
}

/// The living Lunatic, if any.
pub fn living(state: &State) -> Option<Wtf16> {
    model::first_actor(state, "lunatic")
}

pub fn is_demon_role(role_id: &str) -> bool {
    crate::registry::character(role_id).is_some_and(|character| character.team == Team::Demon)
}

fn minion_count(state: &State) -> u32 {
    model::living_ids(state)
        .iter()
        .filter(|id| {
            model::player_role(state, id)
                .as_deref()
                .and_then(crate::registry::character)
                .is_some_and(|character| character.team == Team::Minion)
        })
        .count() as u32
}

/// Whether the shown Zombuul keeps the Lunatic asleep on this night: the
/// Zombuul does not wake after a day with a death.
pub fn skips_wake(state: &State, night: u32) -> bool {
    if shown_demon(state).as_deref() != Some("zombuul") || night <= 1 {
        return false;
    }
    let day = night - 1;
    model::array(state.value(), "deaths").iter().any(|death| {
        model::string_eq(death, "phase", "day") && model::integer(death, "number") == Some(day)
    })
}

fn setup_list(state: &State, field: &str) -> Vec<String> {
    model::get(state.value(), "setup")
        .map(|setup| model::strings(model::array(setup, field).to_vec()))
        .unwrap_or_default()
}

/// The three bluffs shown to the Lunatic. A host choice wins; otherwise the
/// Demon's bluffs are reused. With none at all (5–6 players deal no bluffs)
/// three good characters from the script are picked, absent ones first.
pub fn bluffs(state: &State) -> Vec<String> {
    let separate = setup_list(state, "lunaticBluffs");
    if !separate.is_empty() {
        return separate;
    }
    let demon = model::strings(model::array(state.value(), "bluffs").to_vec());
    if !demon.is_empty() {
        return demon;
    }
    let setup_bluffs = setup_list(state, "bluffs");
    if !setup_bluffs.is_empty() {
        return setup_bluffs;
    }
    let in_play = setup_list(state, "roles");
    let script = model::script_roles(state);
    let pool: Vec<String> = if script.is_empty() {
        crate::registry::all()
            .iter()
            .filter(|character| {
                character.edition == Edition::Bmr
                    && matches!(character.team, Team::Townsfolk | Team::Outsider)
            })
            .map(|character| character.id.to_string())
            .collect()
    } else {
        script
            .into_iter()
            .filter(|id| {
                crate::registry::character(id).is_some_and(|character| {
                    matches!(character.team, Team::Townsfolk | Team::Outsider)
                })
            })
            .collect()
    };
    let absent: Vec<String> = pool
        .iter()
        .filter(|id| !in_play.contains(id))
        .cloned()
        .collect();
    let source = if absent.len() >= 3 { absent } else { pool };
    source.into_iter().take(3).collect()
}

fn role_label(role_id: &str) -> String {
    crate::registry::character(role_id)
        .map(|character| character.name.to_string())
        .unwrap_or_else(|| role_id.to_string())
}

/// The first-night note: the number of false Minion pointers and three bluffs.
pub fn first_night_note(state: &State) -> (String, Value) {
    let minions = minion_count(state);
    let bluffs = bluffs(state);
    let labels: Vec<String> = bluffs.iter().map(|id| role_label(id)).collect();
    let text = format!(
        "Покажите Безумцу {minions} указаний на Приспешников и 3 добрые роли (они могут быть и в игре): {}.",
        if labels.is_empty() {
            "—".to_string()
        } else {
            labels.join(", ")
        }
    );
    (
        text,
        object(vec![
            ("minions", Value::Number(f64::from(minions))),
            (
                "bluffs",
                Value::Array(bluffs.iter().map(|id| text_value(id)).collect()),
            ),
        ]),
    )
}

/// The step shape for the current night.
pub fn configure_step(state: &State, night: u32, step: &mut Value) {
    if night == 1 {
        let minions = f64::from(minion_count(state));
        model::set(step, "targetMode", text_value("one-any"));
        model::set(step, "minTargets", Value::Number(minions));
        model::set(step, "maxTargets", Value::Number(minions));
        let (text, vars) = first_night_note(state);
        model::set(step, "note", text_value(&text));
        model::set(step, "noteKey", text_value(FIRST_NOTE_KEY));
        model::set(step, "noteVars", vars);
        return;
    }
    let mode = match shown_demon(state).as_deref() {
        Some("shabaloth") => "two",
        Some("po") => "po",
        _ => "one-any",
    };
    let (min, max) = match mode {
        "two" => (2.0, 2.0),
        "po" => (0.0, 1.0),
        _ => (1.0, 1.0),
    };
    model::set(step, "targetMode", text_value(mode));
    model::set(step, "minTargets", Value::Number(min));
    model::set(step, "maxTargets", Value::Number(max));
    model::set(
        step,
        "note",
        text_value(
            "Безумец выбирает игрока, как если бы был Демоном. Никто не умирает; сообщите настоящему Демону.",
        ),
    );
    model::set(step, "noteKey", text_value(CHOICE_NOTE_KEY));
}

/// The number of targets the printed step accepts. Steps written before the
/// bounds existed accept exactly one.
pub fn bounds(step: &Value) -> (usize, usize) {
    let min = model::number(step, "minTargets")
        .map(|value| value.max(0.0) as usize)
        .unwrap_or(1);
    let max = model::number(step, "maxTargets")
        .map(|value| value.max(0.0) as usize)
        .unwrap_or(min.max(1));
    (min, max.max(min))
}

fn display_name(state: &State, id: &Wtf16) -> String {
    let name = model::name_of(state, id);
    if name.is_empty() {
        id.to_utf8().unwrap_or_default()
    } else {
        name
    }
}

/// Remembers this night's fake attack on the Lunatic's seat. It is spent
/// nothing: no death, no effect, but the real Demon is told the targets.
pub fn record_choice(state: &mut State, actor: &Wtf16, targets: &[Wtf16]) {
    let night = model::night_number(state);
    let array = Value::Array(targets.iter().cloned().map(Value::String).collect());
    model::with_player(state, actor, |player| {
        let mut used = model::get(player, "used")
            .cloned()
            .unwrap_or_else(|| Value::Object(Vec::new()));
        model::set(&mut used, "lunaticTargets", array);
        model::set(
            &mut used,
            "lunaticTarget",
            targets.first().cloned().map_or(Value::Null, Value::String),
        );
        model::set(
            &mut used,
            "lunaticTargetNight",
            Value::Number(f64::from(night)),
        );
        model::set(player, "used", used);
    });
}

fn chosen_tonight(state: &State) -> Vec<Wtf16> {
    let Some(lunatic) = living(state) else {
        return Vec::new();
    };
    let Some(used) = model::player(state, &lunatic).and_then(|player| model::get(player, "used"))
    else {
        return Vec::new();
    };
    if model::integer(used, "lunaticTargetNight") != Some(model::night_number(state)) {
        return Vec::new();
    }
    let stored = model::array(used, "lunaticTargets");
    if !stored.is_empty() {
        return model::string_ids(stored);
    }
    model::string(used, "lunaticTarget").into_iter().collect()
}

fn report_note(state: &State, targets: &[Wtf16]) -> (Option<&'static str>, String, Value) {
    let lunatic = living(state);
    let name = lunatic
        .as_ref()
        .map(|id| display_name(state, id))
        .unwrap_or_default();
    if targets.is_empty() {
        return (
            Some(NO_TARGET_NOTE_KEY),
            format!("Безумец: {name}. Сообщите это Демону."),
            object(vec![("name", text_value(&name))]),
        );
    }
    let chosen = targets
        .iter()
        .map(|id| display_name(state, id))
        .collect::<Vec<_>>()
        .join(", ");
    (
        Some(REPORT_NOTE_KEY),
        format!("Безумец: {name}; выбрал {chosen}. Сообщите это Демону."),
        object(vec![
            ("name", text_value(&name)),
            ("target", text_value(&chosen)),
        ]),
    )
}

/// What the real Demon is told: the Lunatic's name and this night's targets.
pub fn demon_report(state: &State) -> Option<(Option<&'static str>, String, Value)> {
    living(state)?;
    let targets = chosen_tonight(state);
    Some(report_note(state, &targets))
}

/// Writes the report onto a queued Demon step. The report lives there so the
/// host reads it before the Demon acts, even when the Demon is blocked.
pub fn annotate_demon_step(state: &State, step: &mut Value) {
    let Some((key, text, vars)) = demon_report(state) else {
        return;
    };
    model::set(step, "note", text_value(&text));
    model::set(step, "noteKey", text_value(key.unwrap_or("note.finished")));
    model::set(step, "noteVars", vars);
}

/// Copies the Lunatic's finished choice onto the real Demon's queued step.
pub fn report_to_demon(state: &mut State, targets: &[Wtf16]) {
    let Some(step) = super::night::night_queue(state).into_iter().find(|step| {
        model::string(step, "kind")
            .and_then(|value| value.to_utf8().ok())
            .as_deref()
            == Some("role")
            && model::string(step, "roleId")
                .and_then(|value| value.to_utf8().ok())
                .is_some_and(|role| is_demon_role(&role))
            && !model::boolean(step, "done").unwrap_or(false)
            && !model::boolean(step, "skipped").unwrap_or(false)
    }) else {
        return;
    };
    let Some(key) = model::string(&step, "key").and_then(|key| key.to_utf8().ok()) else {
        return;
    };
    let (note_key, text, vars) = report_note(state, targets);
    super::night::update_step_fields(
        state,
        &key,
        vec![
            ("note", text_value(&text)),
            ("noteKey", note_key.map_or(Value::Null, text_value)),
            ("noteVars", vars),
        ],
    );
}

/// The note on the Lunatic's own completed step.
pub fn note(state: &State, night: u32, targets: &[Wtf16]) -> (Option<&'static str>, String, Value) {
    if night == 1 {
        let (text, vars) = first_night_note(state);
        return (Some(FIRST_NOTE_KEY), text, vars);
    }
    report_note(state, targets)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernel::ExecutionContext;
    use crate::tb::night::{StepProblem, complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;

    const NAMES: [&str; 8] = ["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8"];

    fn context(state: &State) -> ExecutionContext {
        ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            state,
        )
    }

    /// A Bad Moon Rising night with a Lunatic, a real Demon and enough seats
    /// for the first-night Demon information.
    fn bmr_night(night: u32, size: usize) -> (State, ExecutionContext) {
        let roles: [&str; 8] = [
            "lunatic", "imp", "poisoner", "chef", "empath", "soldier", "mayor", "monk",
        ];
        let roles = &roles[..size];
        let mut state = game(size as u32, roles);
        for (index, role) in roles.iter().enumerate() {
            let id = Wtf16::from_utf8(&(index + 1).to_string());
            let team = if matches!(*role, "imp" | "poisoner") {
                "evil"
            } else {
                "good"
            };
            model::with_player(&mut state, &id, |player| {
                model::set(player, "roleId", text_value(role));
                model::set(player, "team", text_value(team));
                model::set(player, "name", text_value(NAMES[index]));
            });
        }
        model::with_state_object(&mut state, |root| {
            model::set(
                root,
                "script",
                object(vec![
                    ("id", text_value("bmr")),
                    ("name", text_value("Bad Moon Rising")),
                    ("edition", text_value("bmr")),
                    (
                        "roles",
                        Value::Array(roles.iter().map(|role| text_value(role)).collect()),
                    ),
                ]),
            );
            model::set(
                root,
                "night",
                object(vec![
                    ("number", Value::Number(f64::from(night))),
                    ("queue", Value::Array(Vec::new())),
                    ("currentIndex", Value::Number(0.0)),
                    ("demonChanged", Value::Bool(false)),
                ]),
            );
            model::set(root, "deaths", Value::Array(Vec::new()));
            model::set(root, "executions", Value::Array(Vec::new()));
            model::set(root, "effects", Value::Array(Vec::new()));
            model::set(root, "log", Value::Array(Vec::new()));
            if let Some(setup) = model::field_mut(root, "setup") {
                model::set(setup, "lunaticShownId", text_value("po"));
                model::set(
                    setup,
                    "roles",
                    Value::Array(roles.iter().map(|role| text_value(role)).collect()),
                );
            }
        });
        model::set_text(&mut state, "phase", "night");
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn step_for(state: &State, role_id: &str) -> Value {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", role_id))
            .expect("the role has a step tonight")
    }

    fn key_of(step: &Value) -> String {
        model::string(step, "key")
            .and_then(|key| key.to_utf8().ok())
            .unwrap()
    }

    fn choose(
        state: &mut State,
        context: &mut ExecutionContext,
        role: &str,
        targets: &[&str],
    ) -> Result<Value, StepProblem> {
        let step = step_for(state, role);
        let options = object(vec![(
            "targetIds",
            Value::Array(targets.iter().map(|id| text_value(id)).collect()),
        )]);
        complete_step(state, context, &key_of(&step), &options)
    }

    #[test]
    fn the_fake_attack_never_kills() {
        let (mut state, mut context) = bmr_night(2, 6);
        let completed = choose(&mut state, &mut context, "lunatic", &["3"]).unwrap();

        assert!(model::is_alive(&state, &Wtf16::from_utf8("3")));
        assert!(model::array(state.value(), "deaths").is_empty());
        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some(REPORT_NOTE_KEY.to_string())
        );
        let lunatic = model::player(&state, &Wtf16::from_utf8("1"))
            .and_then(|player| model::get(player, "used"))
            .expect("the Lunatic records its choice");
        assert_eq!(
            model::string_ids(model::array(lunatic, "lunaticTargets")),
            vec![Wtf16::from_utf8("3")]
        );
    }

    #[test]
    fn the_real_demon_learns_the_lunatic_and_its_target() {
        let (mut state, mut context) = bmr_night(2, 6);
        choose(&mut state, &mut context, "lunatic", &["3"]).unwrap();

        let demon = step_for(&state, "imp");
        assert_eq!(
            model::string(&demon, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some(REPORT_NOTE_KEY.to_string())
        );
        let vars = model::get(&demon, "noteVars").expect("the note carries the names");
        assert_eq!(
            model::string(vars, "name").and_then(|value| value.to_utf8().ok()),
            Some("P1".to_string())
        );
        assert_eq!(
            model::string(vars, "target").and_then(|value| value.to_utf8().ok()),
            Some("P3".to_string())
        );
    }

    #[test]
    fn the_first_night_shows_false_minions_and_bluffs() {
        let (mut state, mut context) = bmr_night(1, 8);
        let step = step_for(&state, "lunatic");
        assert_eq!(
            model::string(&step, "targetMode").and_then(|value| value.to_utf8().ok()),
            Some("one-any".to_string())
        );
        let (min, max) = bounds(&step);
        assert_eq!((min, max), (1, 1), "one Minion is in play");
        assert_eq!(
            model::string(&step, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some(FIRST_NOTE_KEY.to_string())
        );
        let vars = model::get(&step, "noteVars").expect("the first-night note has vars");
        assert_eq!(model::number(vars, "minions"), Some(1.0));
        let bluffs = model::strings(model::array(vars, "bluffs").to_vec());
        assert_eq!(bluffs.len(), 3, "the Lunatic always learns three bluffs");
        assert!(bluffs.iter().all(|id| {
            crate::registry::character(id)
                .is_some_and(|character| matches!(character.team, Team::Townsfolk | Team::Outsider))
        }));

        let completed = choose(&mut state, &mut context, "lunatic", &["4"]).unwrap();
        assert!(model::array(state.value(), "deaths").is_empty());
        assert_eq!(
            model::string(&completed, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some(FIRST_NOTE_KEY.to_string())
        );
        let used = model::player(&state, &Wtf16::from_utf8("1"))
            .and_then(|player| model::get(player, "used"));
        assert!(
            used.and_then(|used| model::get(used, "lunaticTarget"))
                .is_none(),
            "a first-night Minion tip is not an attack"
        );
        assert_eq!(
            model::array(&completed, "targetIds").first(),
            Some(&Value::String(Wtf16::from_utf8("4")))
        );
    }

    #[test]
    fn the_first_night_demon_info_names_the_lunatic() {
        let (mut state, mut context) = bmr_night(1, 8);
        let demoninfo = night_queue(&state)
            .into_iter()
            .find(|step| model::string_eq(step, "system", "demoninfo"))
            .expect("the first night has Demon information");
        assert_eq!(
            model::string(&demoninfo, "lunaticId").and_then(|value| value.to_utf8().ok()),
            Some("1".to_string())
        );
        let completed = complete_step(
            &mut state,
            &mut context,
            &key_of(&demoninfo),
            &object(vec![]),
        )
        .expect("the Demon information completes");
        let given = model::get(&completed, "given").expect("the step stores what was shown");
        assert_eq!(
            model::string(given, "lunaticId").and_then(|value| value.to_utf8().ok()),
            Some("1".to_string())
        );
    }

    #[test]
    fn the_lunatic_is_not_a_demon_for_win_checks() {
        let (mut state, mut context) = bmr_night(2, 6);
        assert!(
            crate::tb::death::check_win(&mut state, false, &mut context).is_none(),
            "the living Lunatic does not make the good team lose"
        );

        model::with_player(&mut state, &Wtf16::from_utf8("2"), |player| {
            model::set(player, "alive", Value::Bool(false));
        });
        let winner = crate::tb::death::check_win(&mut state, false, &mut context)
            .expect("a dead Demon ends the game");
        assert_eq!(
            model::string(&winner, "team").and_then(|value| value.to_utf8().ok()),
            Some("good".to_string())
        );
        assert_eq!(
            model::string(&winner, "reason").and_then(|value| value.to_utf8().ok()),
            Some("demon-dead".to_string())
        );
    }
}
