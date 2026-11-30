//! Native conformance runner.

pub mod fixture;

use grimoria_wire::{CONTRACT_VERSION, Value, WIRE_VERSION};

/// Suite identity used by fixture runs.
pub fn suite_identity() -> String {
    format!("grimoria-conformance@{CONTRACT_VERSION}")
}

/// Runs one wire operation from a JSON request on standard input.
///
/// The request shape is `{ operation, state, command, inputs }`, where the
/// three payloads are JSON strings. This is the native twin of the WASM
/// `dispatch` export, used by the differential harness.
pub fn dispatch_request(input: &str) -> String {
    let Ok(request) = Value::parse(input) else {
        return "{\"ok\":false,\"errorCode\":\"engine-contract-violation\",\"error\":\"request is not JSON\"}"
            .to_string();
    };
    let entries = match &request {
        Value::Object(entries) => entries,
        _ => {
            return "{\"ok\":false,\"errorCode\":\"engine-contract-violation\",\"error\":\"request is not an object\"}"
                .to_string();
        }
    };
    let text = |name: &str| {
        entries
            .iter()
            .find(|(key, _)| key.to_utf8().as_deref() == Ok(name))
            .and_then(|(_, value)| match value {
                Value::String(value) => value.to_utf8().ok(),
                _ => None,
            })
            .unwrap_or_default()
    };
    let operation = text("operation");
    let Some(operation) = grimoria_wire::Operation::parse(&operation) else {
        return "{\"ok\":false,\"errorCode\":\"engine-contract-violation\",\"error\":\"unknown operation\"}"
            .to_string();
    };
    grimoria_domain::command::dispatch(
        WIRE_VERSION,
        operation,
        &text("state"),
        &text("command"),
        &text("inputs"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_suite_identity_carries_the_contract_version() {
        assert_eq!(suite_identity(), "grimoria-conformance@1");
    }
}
