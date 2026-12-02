//! Deterministic rules domain. Phase 2 implements only the `setNotes` slice.

pub mod catalog;
pub mod command;
pub mod effects;
pub mod invariants;
pub mod jinx;
pub mod kernel;
pub mod lifecycle;
pub mod projection;
pub mod query;
pub mod registry;
pub mod rulesets;
pub mod save;
pub mod script;
pub mod state;
pub mod tb;

/// Stable domain identity used by the conformance skeleton.
pub fn domain_identity() -> &'static str {
    "grimoria-domain/phase2"
}

pub use command::{Inputs, PreparedCommand, apply, prepare, preview, replay, validate};
pub use state::State;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_domain_slice_is_identified() {
        assert_eq!(domain_identity(), "grimoria-domain/phase2");
    }
}
