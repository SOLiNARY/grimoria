//! The Exorcist: "Each night*, choose a player (different to last night):
//! the Demon, if chosen, learns who you are then doesn't wake tonight"
//! (r2973).
//!
//! The choice is recorded on the acting seat so the next night can reject a
//! repeat, whether or not the ability worked. A working choice that lands on
//! the Demon blocks that seat for the rest of the night: the queued Demon step
//! stays in the queue but cannot complete, and its note names the Exorcist.
//! Every other night step, including the Demon's other resolves, is untouched.

use grimoria_wire::{Value, Wtf16};

use crate::state::State;

use super::model::{self, object, text_value};

const TARGET_FIELD: &str = "exorcistTarget";
const TARGET_NIGHT_FIELD: &str = "exorcistTargetNight";

pub const BLOCKED_NOTE_KEY: &str = "note.exorcistBlocked";

/// The seat the actor chose on the immediately preceding night, if any.
///
/// A missed night, a death or a role change leaves an older record behind, and
/// an older record does not restrict tonight's choice.
pub fn previous_target(state: &State, actor: &Wtf16) -> Option<Wtf16> {
    let used = model::player(state, actor).and_then(|player| model::get(player, "used"))?;
    let night = model::integer(used, TARGET_NIGHT_FIELD)?;
    if night + 1 != model::night_number(state) {
        return None;
    }
    model::string(used, TARGET_FIELD)
}

/// Whether the chosen seat's character is a Demon.
pub fn is_demon(state: &State, target: &Wtf16) -> bool {
    model::player_role(state, target)
        .and_then(|role| crate::registry::character(&role).map(|character| character.team))
        == Some(crate::registry::Team::Demon)
}

/// Writes this night's choice on the acting seat. It is written before the
/// ability is checked, so a drunk or poisoned Exorcist still bars a repeat.
pub fn record(state: &mut State, actor: &Wtf16, target: &Wtf16) {
    let night = model::night_number(state);
    model::with_player(state, actor, |player| {
        let mut used = model::get(player, "used")
            .cloned()
            .unwrap_or(Value::Object(Vec::new()));
        model::set(&mut used, TARGET_FIELD, Value::String(target.clone()));
        model::set(
            &mut used,
            TARGET_NIGHT_FIELD,
            Value::Number(f64::from(night)),
        );
        model::set(player, "used", used);
    });
}

/// Keeps the chosen Demon from waking tonight and names the Exorcist on the
/// Demon's queued step. The step is not closed: `complete_step` refuses it,
/// and the host closes the night through the blocked-step skip.
pub fn block(
    state: &mut State,
    exorcist: &Wtf16,
    demon: &Wtf16,
    context: &mut crate::kernel::ExecutionContext,
) {
    let role = model::player_role(state, demon);
    let step = super::night::night_queue(state).into_iter().find(|step| {
        model::string_eq(step, "kind", "role")
            && role
                .as_ref()
                .is_some_and(|role| model::string_eq(step, "roleId", role))
            && !model::boolean(step, "done").unwrap_or(false)
    });
    if let Some(step) = step
        && let Some(key) = model::string(&step, "key").and_then(|key| key.to_utf8().ok())
    {
        let name = model::name_of(state, exorcist);
        let mut fields = vec![
            (
                "note",
                text_value(&format!(
                    "Экзорцист ({name}) выбрал Демона. Демон узнаёт Экзорциста и не просыпается."
                )),
            ),
            ("noteKey", text_value(BLOCKED_NOTE_KEY)),
            (
                "noteVars",
                object(vec![(
                    "name",
                    Value::String(model::name_value(state, exorcist)),
                )]),
            ),
        ];
        if role.as_deref() == Some("shabaloth") {
            fields.push(("canKill", Value::Bool(false)));
            fields.push(("canResurrect", Value::Bool(true)));
            fields.push(("blocked", Value::Bool(true)));
            fields.push(("targetMode", text_value("none")));
            fields.push(("minTargets", Value::Number(0.0)));
            fields.push(("maxTargets", Value::Number(0.0)));
        } else {
            fields.push(("done", Value::Bool(true)));
            fields.push(("skipped", Value::Bool(true)));
        }
        super::night::update_step_fields(state, &key, fields);
    }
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
            ("kind", text_value("night")),
            ("title", text_value("Экзорцист выбрал Демона")),
            (
                "detail",
                text_value(&format!(
                    "{} узнаёт Экзорциста и не действует этой ночью.",
                    model::name_of(state, demon)
                )),
            ),
            ("playerId", Value::Null),
            ("secret", Value::Bool(true)),
        ]),
    );
}

/// The note the host reads on the Exorcist's own step.
pub fn note(
    _state: &State,
    _actor: &Wtf16,
    _target: Option<&Wtf16>,
    impaired: bool,
) -> (Option<&'static str>, String, Value) {
    if impaired {
        return (
            Some("note.abilityFailed"),
            "Способность не сработала: игрок отравлен или пьян.".to_string(),
            Value::Null,
        );
    }
    // The Exorcist's own step keeps the default finished note; the block note
    // belongs to the Demon's queued step (TS rol.ts block-demon effect).
    (
        Some("note.finished"),
        "Шаг выполнен.".to_string(),
        Value::Null,
    )
}

#[cfg(test)]
mod tests {
    use crate::kernel::ExecutionContext;
    use crate::tb::night::{StepProblem, build_queue, complete_step, night_queue};

    use super::*;

    fn exorcist_night(night: u32) -> (State, ExecutionContext) {
        let json = format!(
            r#"{{"v":4,"phase":"night","night":{{"number":{night},"queue":[],"blocked":[],"woke":[]}},"players":{{"1":{{"id":"1","name":"Ада","alive":true,"roleId":"exorcist","team":"good"}},"2":{{"id":"2","name":"Борис","alive":true,"roleId":"imp","team":"evil"}},"3":{{"id":"3","name":"Вера","alive":true,"roleId":"chef","team":"good"}},"4":{{"id":"4","name":"Глеб","alive":true,"roleId":"mayor","team":"good"}}}},"order":["1","2","3","4"],"script":{{"roles":["exorcist","imp","chef","mayor"]}},"effects":[],"deaths":[],"log":[]}}"#
        );
        let mut state = State::parse(&json).unwrap();
        let queue = build_queue(&state);
        model::with_state_object(&mut state, |root| {
            let night = model::field_mut(root, "night").unwrap();
            model::set(night, "queue", Value::Array(queue));
        });
        let context = ExecutionContext::new(
            Wtf16::from_utf8("cmd"),
            Wtf16::from_utf8("2026-11-30T00:00:00.000Z"),
            Wtf16::from_utf8(crate::command::RULESET_VERSION),
            &Wtf16::from_utf8("fp"),
            &state,
        );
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

    fn choose(state: &mut State, context: &mut ExecutionContext, role: &str, target: &str) {
        let step = step_for(state, role);
        let options = object(vec![(
            "targetIds",
            Value::Array(vec![Value::String(Wtf16::from_utf8(target))]),
        )]);
        complete_step(state, context, &key_of(&step), &options).expect("the step completes");
    }

    fn target_step(
        state: &mut State,
        context: &mut ExecutionContext,
        target: &str,
    ) -> Result<Value, StepProblem> {
        let step = step_for(state, "imp");
        let options = object(vec![(
            "targetIds",
            Value::Array(vec![Value::String(Wtf16::from_utf8(target))]),
        )]);
        complete_step(state, context, &key_of(&step), &options)
    }

    #[test]
    fn a_demon_target_learns_the_exorcist_and_does_not_wake() {
        let (mut state, mut context) = exorcist_night(2);
        choose(&mut state, &mut context, "exorcist", "2");

        let demon = step_for(&state, "imp");
        assert!(
            model::boolean(&demon, "done").unwrap_or(false),
            "the blocked Demon step is closed"
        );
        assert!(
            model::boolean(&demon, "skipped").unwrap_or(false),
            "the blocked Demon step is skipped"
        );
        assert_eq!(
            model::string(&demon, "noteKey").and_then(|key| key.to_utf8().ok()),
            Some(BLOCKED_NOTE_KEY.to_string())
        );
        assert_eq!(
            model::get(&demon, "noteVars").and_then(|vars| model::string(vars, "name")),
            Some(Wtf16::from_utf8("Ада")),
            "the Demon is told who the Exorcist is"
        );
        assert_eq!(
            model::string(&implemented_exorcist_step(&state), "noteKey")
                .and_then(|key| key.to_utf8().ok()),
            Some("note.finished".to_string())
        );
    }

    fn implemented_exorcist_step(state: &State) -> Value {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", "exorcist"))
            .expect("the Exorcist has a step")
    }

    #[test]
    fn a_blocked_demon_step_cannot_complete() {
        let (mut state, mut context) = exorcist_night(2);
        choose(&mut state, &mut context, "exorcist", "2");

        let demon = step_for(&state, "imp");
        let key = key_of(&demon);
        let options = object(vec![(
            "targetIds",
            Value::Array(vec![Value::String(Wtf16::from_utf8("3"))]),
        )]);
        match complete_step(&mut state, &mut context, &key, &options) {
            Err(StepProblem::Rejected { error_code, .. }) => assert_eq!(error_code, "error.46"),
            other => panic!("a blocked step completed: {other:?}"),
        }
        assert!(model::boolean(&step_for(&state, "imp"), "done").unwrap_or(false));
        assert!(model::is_alive(&state, &Wtf16::from_utf8("3")));
    }

    #[test]
    fn the_same_target_is_rejected_the_next_night() {
        let (mut state, mut context) = exorcist_night(2);
        choose(&mut state, &mut context, "exorcist", "2");

        model::with_state_object(&mut state, |root| {
            let night = model::field_mut(root, "night").unwrap();
            model::set(night, "number", Value::Number(3.0));
            model::set(night, "queue", Value::Array(Vec::new()));
            model::set(night, "blocked", Value::Array(Vec::new()));
        });
        let queue = build_queue(&state);
        model::with_state_object(&mut state, |root| {
            let night = model::field_mut(root, "night").unwrap();
            model::set(night, "queue", Value::Array(queue.into_iter().collect()));
        });

        let step = step_for(&state, "exorcist");
        let repeated = object(vec![(
            "targetIds",
            Value::Array(vec![Value::String(Wtf16::from_utf8("2"))]),
        )]);
        match complete_step(&mut state, &mut context, &key_of(&step), &repeated) {
            Err(StepProblem::Rejected { error_code, .. }) => assert_eq!(error_code, "error.50"),
            other => panic!("the repeated target was accepted: {other:?}"),
        }
        choose(&mut state, &mut context, "exorcist", "3");
    }

    #[test]
    fn a_non_demon_target_leaves_the_demon_awake() {
        let (mut state, mut context) = exorcist_night(2);
        choose(&mut state, &mut context, "exorcist", "3");

        let blocked = model::get(state.value(), "night")
            .map(|night| model::string_ids(model::array(night, "blocked")))
            .unwrap_or_default();
        assert!(!blocked.contains(&Wtf16::from_utf8("2")));
        assert_eq!(
            model::string(&implemented_exorcist_step(&state), "noteKey")
                .and_then(|key| key.to_utf8().ok()),
            Some("note.finished".to_string())
        );
        let completed = target_step(&mut state, &mut context, "3").expect("the Demon wakes");
        assert!(model::boolean(&completed, "done").unwrap_or(false));
    }
}
