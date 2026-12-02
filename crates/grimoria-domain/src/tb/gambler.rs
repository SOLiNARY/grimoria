//! The Gambler: each night*, name a player and guess their character.
//!
//! A wrong guess kills the Gambler; a correct guess says nothing. Drunk or
//! poisoned, the ability does not happen at all.

use grimoria_wire::Wtf16;

use crate::effects::{is_impaired, state_at};
use crate::state::State;

use super::model;

/// What one completed guess means.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Guess {
    /// Drunk or poisoned: the ability has no effect.
    Suppressed,
    /// The named character is the seat's actual character.
    Correct,
    /// The guess is wrong and the Gambler dies.
    Wrong,
}

/// Judges a guess against the target's actual character, never against a
/// registration, a bluff or a shown mask.
pub fn judge(state: &State, actor: &Wtf16, target: &Wtf16, character: &str) -> Guess {
    if is_impaired(state, actor, state_at(state)) {
        return Guess::Suppressed;
    }
    match model::player_role(state, target) {
        Some(role) if role == character => Guess::Correct,
        _ => Guess::Wrong,
    }
}
