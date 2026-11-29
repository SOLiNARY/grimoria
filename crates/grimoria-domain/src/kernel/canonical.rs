//! Domain canonical state used for seeds and equality.

use grimoria_wire::Value;

use crate::kernel::context::is_volatile;
use crate::state::{State, entries};

/// Removes volatile fields and serializes with the legacy TypeScript order.
pub fn canonical_state_json(state: &State) -> String {
    canonical_value(state).to_legacy_canonical()
}

/// Removes volatile fields and keeps the remaining object losslessly.
pub fn canonical_value(state: &State) -> Value {
    let Some(entries) = entries(state.value()) else {
        return Value::Object(Vec::new());
    };
    Value::Object(
        entries
            .iter()
            .filter(|(name, _)| {
                !name
                    .to_utf8()
                    .map(|name| is_volatile(&name))
                    .unwrap_or(false)
            })
            .cloned()
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn volatile_fields_are_excluded() {
        let state = State::parse(
            r#"{"notes":"x","log":[1],"journal":{},"applied":{},"createdAt":"a","phase":"day"}"#,
        )
        .unwrap();
        let json = canonical_state_json(&state);
        assert!(!json.contains("journal"));
        assert!(!json.contains("createdAt"));
        assert!(json.contains("notes"));
    }
}
