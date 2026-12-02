//! Shared post-command lifecycle checks.

use grimoria_wire::Wtf16;

use crate::effects::{
    CYCLIC_EFFECT_DEPENDENCY, GraphResult, UNSUPPORTED_EFFECT_IDENTITY, effect_graph, state_at,
};
use crate::invariants::check_invariants;
use crate::state::State;

pub const INVARIANT_VIOLATION: &str = "invariant-violation";
pub const INVARIANT_REASON: &str = "Нарушены инварианты состояния.";
pub const CYCLE_REASON: &str = "Циклическая зависимость эффектов.";
pub const UNSUPPORTED_REASON: &str = "Идентификатор эффекта вне поддерживаемого алфавита.";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LifecycleFailure {
    pub error_code: &'static str,
    pub reason: String,
    pub errors: Vec<Wtf16>,
}

/// Hook signature used by `CommandSpec`.
pub fn post_command_hook(_before: &State, after: &State) -> Result<(), LifecycleFailure> {
    post_command(after)
}

/// Runs the structural invariants without rebuilding the effect graph.
pub fn invariants_only(_before: &State, after: &State) -> Result<(), LifecycleFailure> {
    let errors = check_invariants(after);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(LifecycleFailure {
            error_code: INVARIANT_VIOLATION,
            reason: INVARIANT_REASON.to_string(),
            errors,
        })
    }
}

/// Runs effect resolution and structural invariants on the committed draft.
pub fn post_command(state: &State) -> Result<(), LifecycleFailure> {
    match effect_graph(state, state_at(state)) {
        GraphResult::Ok(_) => {}
        GraphResult::Cyclic { effect_ids } => {
            return Err(LifecycleFailure {
                error_code: CYCLIC_EFFECT_DEPENDENCY,
                reason: CYCLE_REASON.to_string(),
                errors: effect_ids,
            });
        }
        GraphResult::Unsupported { effect_id } => {
            return Err(LifecycleFailure {
                error_code: UNSUPPORTED_EFFECT_IDENTITY,
                reason: UNSUPPORTED_REASON.to_string(),
                errors: vec![effect_id],
            });
        }
    }
    let errors = check_invariants(state);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(LifecycleFailure {
            error_code: INVARIANT_VIOLATION,
            reason: INVARIANT_REASON.to_string(),
            errors,
        })
    }
}
