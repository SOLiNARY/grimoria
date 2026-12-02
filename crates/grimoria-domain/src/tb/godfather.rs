//! The Godfather (`r2394`): first night learn the Outsiders in play; after an
//! Outsider dies during the day, choose a player to die that night.
//!
//! Pinned source: `docs/official/wiki/Godfather.r2394.wikitext`.
//! TypeScript reference: `src/core/roles/godfather/role.ts`.
//!
//! "You start knowing which Outsiders are in play. If 1 died today, choose a
//! player tonight: they die. [-1 or +1 Outsider]" A death at night never arms
//! the ability, and two Outsider deaths still allow only one kill.

use grimoria_wire::Wtf16;

use crate::kernel::ExecutionContext;
use crate::state::State;

use super::model;
use super::roles::Team;

/// The Godfather's printed role id.
pub const ROLE: &str = "godfather";

/// The seat holding the printed role, alive or dead.
pub fn holder(state: &State) -> Option<Wtf16> {
    model::ordered(state)
        .into_iter()
        .find(|(_, player)| model::role_of(player).as_deref() == Some(ROLE))
        .map(|(id, _)| id)
}

/// The living Godfather, or `None` when there is no Godfather in play.
pub fn living_holder(state: &State) -> Option<Wtf16> {
    holder(state).filter(|id| model::is_alive(state, id))
}

/// The setup direction recorded by the bag screen: `+1` adds an Outsider and
/// `-1` removes one. A missing record reads as the neutral `+1`.
pub fn setup_shift(state: &State) -> i32 {
    model::get(state.value(), "setup")
        .and_then(|setup| model::number(setup, "godfatherOutsider"))
        .map_or(1, |value| if value < 0.0 { -1 } else { 1 })
}

/// The Outsider shift the setup applies: the recorded direction while the
/// Godfather is in play, and nothing otherwise.
pub fn setup_outsider_shift(state: &State) -> i32 {
    // Before the deal the holder cannot be found by role; the bag and the
    // script are the setup-time source (Godfather r2394).
    if model::setup_roles(state)
        .iter()
        .any(|role| role == "godfather")
    {
        setup_shift(state)
    } else {
        0
    }
}

/// The Outsider character tokens in play, in seat order and deduplicated. The
/// Godfather learns the characters, never their seats.
pub fn outsiders_in_play(state: &State) -> Vec<String> {
    let mut outsiders = Vec::new();
    for id in model::living_ids(state) {
        let Some(role) = model::player_role(state, &id) else {
            continue;
        };
        if crate::registry::team_of(&role) == Some(Team::Outsider) && !outsiders.contains(&role) {
            outsiders.push(role);
        }
    }
    outsiders
}

/// The display names of the Outsiders in play, or an em dash when there are
/// none.
pub fn outsider_labels(state: &State) -> String {
    let labels: Vec<String> = outsiders_in_play(state)
        .iter()
        .map(|id| {
            crate::registry::character(id)
                .map_or_else(|| id.clone(), |character| character.name.to_string())
        })
        .collect();
    if labels.is_empty() {
        "—".to_string()
    } else {
        labels.join(", ")
    }
}

/// Whether the Godfather wakes on `night`: always on the first night, and on a
/// later night exactly when an Outsider died during the day before it.
pub fn wakes(state: &State, night: u32) -> bool {
    living_holder(state).is_some() && (night <= 1 || outsider_died_today(state, night))
}

/// Whether an Outsider died during the day before `night`. Any day death
/// counts, so an ability death such as the Tinker's arms the kill too.
pub fn outsider_died_today(state: &State, night: u32) -> bool {
    let Some(day) = night.checked_sub(1) else {
        return false;
    };
    model::array(state.value(), "deaths").iter().any(|death| {
        model::string_eq(death, "phase", "day")
            && model::integer(death, "number") == Some(day)
            && model::string(death, "roleId")
                .and_then(|role| role.to_utf8().ok())
                .and_then(|role| crate::registry::team_of(&role))
                == Some(Team::Outsider)
    })
}

/// One kill resolution.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Killed,
    Impaired,
    NoDeath,
}

/// Resolves the completed night choice. A drunk or poisoned Godfather kills
/// nobody; otherwise the chosen player takes one normal attack.
pub fn resolve(
    state: &mut State,
    context: &mut ExecutionContext,
    actor: &Wtf16,
    target: &Wtf16,
) -> Outcome {
    if crate::effects::is_impaired(state, actor, crate::effects::state_at(state)) {
        return Outcome::Impaired;
    }
    match super::death::kill(
        state,
        context,
        target,
        ROLE,
        "night",
        model::night_number(state).max(1),
    ) {
        Some(_) => Outcome::Killed,
        None => Outcome::NoDeath,
    }
}

#[cfg(test)]
mod tests {
    use grimoria_wire::Value;

    use super::*;
    use crate::tb::model::{self, object, set, text_value};
    use crate::tb::night::{StepProblem, complete_step, night_queue, start_night};
    use crate::tb::setup::tests_support::game;

    const ROLES: [&str; 5] = ["godfather", "tinker", "lunatic", "moonchild", "po"];

    fn id(raw: &str) -> Wtf16 {
        Wtf16::from_utf8(raw)
    }

    fn context(state: &State) -> ExecutionContext {
        ExecutionContext::new(
            id("cmd"),
            id("2026-12-02T00:00:00.000Z"),
            id(crate::command::RULESET_VERSION),
            &id("fp"),
            state,
        )
    }

    fn assign(state: &mut State, seat: &str, role: &str, team: &str) {
        model::with_player(state, &id(seat), |player| {
            set(player, "roleId", text_value(role));
            set(player, "team", text_value(team));
        });
    }

    fn night_state(night: u32, deaths: &[(&str, &str)]) -> (State, ExecutionContext) {
        let mut state = game(5, &ROLES);
        assign(&mut state, "1", "godfather", "evil");
        assign(&mut state, "2", "tinker", "good");
        assign(&mut state, "3", "lunatic", "good");
        assign(&mut state, "4", "moonchild", "good");
        assign(&mut state, "5", "po", "evil");
        let deaths: Vec<Value> = deaths
            .iter()
            .enumerate()
            .map(|(index, (role, phase))| {
                object(vec![
                    ("id", text_value(&format!("death-{index}"))),
                    ("playerId", text_value("2")),
                    ("roleId", text_value(role)),
                    (
                        "cause",
                        text_value(if *phase == "day" { "execution" } else { "po" }),
                    ),
                    ("phase", text_value(phase)),
                    ("number", Value::Number(1.0)),
                ])
            })
            .collect();
        model::with_state_object(&mut state, |root| {
            set(
                root,
                "script",
                object(vec![
                    ("id", text_value("bmr")),
                    ("name", text_value("Bad Moon Rising")),
                    ("edition", text_value("bmr")),
                    (
                        "roles",
                        Value::Array(ROLES.iter().map(|role| text_value(role)).collect()),
                    ),
                ]),
            );
            set(
                root,
                "night",
                object(vec![
                    ("number", Value::Number(f64::from(night))),
                    ("queue", Value::Array(Vec::new())),
                ]),
            );
            set(
                root,
                "day",
                object(vec![(
                    "number",
                    Value::Number(f64::from(night.saturating_sub(1))),
                )]),
            );
            set(root, "deaths", Value::Array(deaths));
            set(root, "executions", Value::Array(Vec::new()));
            set(root, "effects", Value::Array(Vec::new()));
        });
        model::set_text(&mut state, "phase", "night");
        let mut context = context(&state);
        start_night(&mut state, &mut context).unwrap();
        (state, context)
    }

    fn step(state: &State) -> Option<Value> {
        night_queue(state)
            .into_iter()
            .find(|step| model::string_eq(step, "roleId", ROLE))
    }

    fn complete(
        state: &mut State,
        context: &mut ExecutionContext,
        targets: &[&str],
    ) -> Result<Value, StepProblem> {
        let step = step(state).expect("the Godfather wakes");
        let key = model::string(&step, "key")
            .and_then(|key| key.to_utf8().ok())
            .expect("the step has a key");
        complete_step(
            state,
            context,
            &key,
            &object(vec![(
                "targetIds",
                Value::Array(targets.iter().map(|target| text_value(target)).collect()),
            )]),
        )
    }

    fn note(state: &Value, field: &str) -> String {
        model::string(state, field)
            .and_then(|value| value.to_utf8().ok())
            .unwrap_or_default()
    }

    fn add_poison(state: &mut State) {
        let effect = Value::parse(
            r#"{"id":"poison","kind":"poison","sourceId":"5","targetId":"1","start":{"phase":"night","number":1},"expires":{"phase":"night","number":3},"active":true}"#,
        )
        .unwrap();
        model::with_state_object(state, |root| model::push(root, "effects", effect));
    }

    #[test]
    fn the_first_night_lists_the_outsiders_in_play() {
        let (mut state, mut context) = night_state(1, &[]);
        let step = step(&state).expect("the Godfather wakes on the first night");
        assert_eq!(note(&step, "targetMode"), "none");

        let completed = complete(&mut state, &mut context, &[]).unwrap();
        assert_eq!(note(&completed, "noteKey"), "note.bmr.godfatherOutsiders");
        let vars = model::get(&completed, "noteVars").expect("the note carries the list");
        assert_eq!(note(vars, "outsiders"), "tinker, lunatic, moonchild");
        let text = note(&completed, "note");
        assert!(text.contains("Tinker"), "{text}");
        assert!(text.contains("Lunatic"), "{text}");
        assert!(text.contains("Moonchild"), "{text}");
    }

    #[test]
    fn the_godfather_wakes_only_after_an_outsider_died_today() {
        let (armed, _) = night_state(2, &[("tinker", "day")]);
        assert!(
            step(&armed).is_some(),
            "an Outsider execution arms the kill"
        );

        let (no_death, _) = night_state(2, &[]);
        assert!(step(&no_death).is_none());

        let (townsfolk, _) = night_state(2, &[("chef", "day")]);
        assert!(
            step(&townsfolk).is_none(),
            "a Townsfolk death does not arm it"
        );

        let (at_night, _) = night_state(2, &[("tinker", "night")]);
        assert!(
            step(&at_night).is_none(),
            "an Outsider death at night does not count"
        );
    }

    #[test]
    fn the_chosen_player_dies_that_night() {
        let (mut state, mut context) = night_state(2, &[("tinker", "day")]);
        let before = model::array(state.value(), "deaths").len();

        complete(&mut state, &mut context, &["3"]).unwrap();

        assert!(!model::is_alive(&state, &id("3")));
        let deaths = model::array(state.value(), "deaths");
        assert_eq!(deaths.len(), before + 1);
        let killed = deaths.last().expect("the night death is recorded");
        assert_eq!(note(killed, "cause"), "godfather");
        assert_eq!(model::integer(killed, "number"), Some(2));
    }

    #[test]
    fn only_one_player_dies() {
        let (mut state, mut context) = night_state(2, &[("tinker", "day")]);
        let before = model::array(state.value(), "deaths").len();

        match complete(&mut state, &mut context, &["3", "4"]) {
            Err(StepProblem::Rejected { error_code, .. }) => assert_eq!(error_code, "error.39"),
            other => panic!("expected a rejection, got {other:?}"),
        }
        assert_eq!(model::array(state.value(), "deaths").len(), before);
        assert!(model::is_alive(&state, &id("3")));

        complete(&mut state, &mut context, &["4"]).unwrap();
        assert!(!model::is_alive(&state, &id("4")));
        assert!(model::is_alive(&state, &id("3")));
    }

    #[test]
    fn an_impaired_godfather_kills_nobody() {
        let (mut state, mut context) = night_state(2, &[("tinker", "day")]);
        add_poison(&mut state);
        let before = model::array(state.value(), "deaths").len();

        let completed = complete(&mut state, &mut context, &["3"]).unwrap();

        assert!(model::is_alive(&state, &id("3")));
        assert_eq!(model::array(state.value(), "deaths").len(), before);
        assert_eq!(note(&completed, "noteKey"), "note.bmr.godfather");
    }

    #[test]
    fn the_setup_shift_is_recorded() {
        let mut state = crate::tb::setup::create_game(8, &id("2026-12-02T00:00:00.000Z"));
        assert_eq!(super::setup_shift(&state), 1);

        model::with_state_object(&mut state, |root| {
            if let Some(setup) = model::field_mut(root, "setup") {
                set(setup, "godfatherOutsider", Value::Number(-1.0));
            }
        });
        assert_eq!(super::setup_shift(&state), -1);

        let (mut in_play, _) = night_state(1, &[]);
        model::with_state_object(&mut in_play, |root| {
            if let Some(setup) = model::field_mut(root, "setup") {
                set(setup, "godfatherOutsider", Value::Number(-1.0));
            }
        });
        assert_eq!(super::setup_outsider_shift(&in_play), -1);

        let absent = game(5, &["tinker", "lunatic", "moonchild", "po", "chef"]);
        assert_eq!(super::setup_outsider_shift(&absent), 0);
    }
}
