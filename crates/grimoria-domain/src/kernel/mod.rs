//! Reusable kernel primitives shared by every command.

pub mod canonical;
pub mod context;

pub use canonical::canonical_state_json;
pub use context::{ExecutionContext, SeededRandom, execution_seed, id_suffix_from, legacy_hash};
