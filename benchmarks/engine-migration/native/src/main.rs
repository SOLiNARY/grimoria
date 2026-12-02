//! Native Rust measurements for the shared engine kernel.
//!
//! This binary calls the domain directly with parsed values. It never parses
//! JSON inside a measured operation, so its timings exclude the WASM wire
//! boundary. It is benchmark-only and is not part of the production workspace.

use std::env;
use std::fs;
use std::hint::black_box;
use std::time::Instant;

use grimoria_domain::command;
use grimoria_domain::effects;
use grimoria_domain::kernel::canonical_state_json;
use grimoria_domain::{Inputs, State};
use grimoria_wire::Value;

#[derive(Clone, Copy)]
struct Stats {
    iterations: usize,
    median: f64,
    p95: f64,
    mean: f64,
    min: f64,
    max: f64,
}

fn stats(mut values: Vec<f64>) -> Stats {
    values.sort_by(f64::total_cmp);
    Stats {
        iterations: values.len(),
        median: values[values.len() / 2],
        p95: values[(values.len() * 95 / 100).min(values.len() - 1)],
        mean: values.iter().sum::<f64>() / values.len() as f64,
        min: values[0],
        max: values[values.len() - 1],
    }
}

fn elapsed_ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

fn print_stats(op: &str, stats: Stats, extra: &str) {
    println!(
        "{{\"op\":\"{op}\",\"iterations\":{},\"medianMs\":{:.6},\"p95Ms\":{:.6},\"meanMs\":{:.6},\"minMs\":{:.6},\"maxMs\":{:.6}{extra}}}",
        stats.iterations, stats.median, stats.p95, stats.mean, stats.min, stats.max
    );
}

fn argument(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|value| value == name)
        .and_then(|index| args.get(index + 1).cloned())
}

fn read_optional(path: Option<String>) -> Option<String> {
    path.map(|path| fs::read_to_string(path).expect("read benchmark input"))
}

fn object_field<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    match value {
        Value::Object(entries) => entries
            .iter()
            .find(|(name, _)| name.to_utf8().as_deref() == Ok(key))
            .map(|(_, value)| value),
        _ => None,
    }
}

fn array_len(value: Option<&Value>) -> usize {
    match value {
        Some(Value::Array(values)) => values.len(),
        _ => 0,
    }
}

fn object_len(value: Option<&Value>) -> usize {
    match value {
        Some(Value::Object(values)) => values.len(),
        _ => 0,
    }
}

fn state_shape(state: &State) -> (usize, usize) {
    let journal = state
        .get("journal")
        .and_then(|value| object_field(value, "entries"))
        .map_or(0, |value| array_len(Some(value)));
    let applied = state.get("applied").map_or(0, |value| object_len(Some(value)));
    (journal, applied)
}

fn time_parse(state_json: &str, iterations: usize, warmup: usize) -> Stats {
    for _ in 0..warmup {
        black_box(State::parse(state_json).expect("parse state"));
    }
    let mut values = Vec::with_capacity(iterations);
    for _ in 0..iterations {
        let start = Instant::now();
        black_box(State::parse(state_json).expect("parse state"));
        values.push(elapsed_ms(start));
    }
    stats(values)
}

fn time_clone(state: &State, iterations: usize, warmup: usize) -> Stats {
    for _ in 0..warmup {
        black_box(state.clone());
    }
    let mut values = Vec::with_capacity(iterations);
    for _ in 0..iterations {
        let start = Instant::now();
        black_box(state.clone());
        values.push(elapsed_ms(start));
    }
    stats(values)
}

fn time_roundtrip(state_json: &str, iterations: usize, warmup: usize) -> Stats {
    for _ in 0..warmup {
        black_box(State::parse(state_json).expect("parse state").to_json());
    }
    let mut values = Vec::with_capacity(iterations);
    for _ in 0..iterations {
        let start = Instant::now();
        black_box(State::parse(state_json).expect("parse state").to_json());
        values.push(elapsed_ms(start));
    }
    stats(values)
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let op = argument(&args, "--op").expect("--op is required");
    let iterations = argument(&args, "--iterations")
        .map_or(100, |value| value.parse().expect("iterations"));
    let warmup = argument(&args, "--warmup")
        .map_or(20, |value| value.parse().expect("warmup"));
    let state_json = read_optional(argument(&args, "--state"));
    let command_json = read_optional(argument(&args, "--command"));
    let inputs_json = read_optional(argument(&args, "--inputs"));

    if op.starts_with("handle-") {
        let source = state_json.as_deref().expect("--state");
        let command_source = command_json.as_deref().expect("--command");
        let inputs_source = inputs_json.as_deref().expect("--inputs");
        let mut table = command::HandleTable::new();
        let open = |table: &mut command::HandleTable| -> u64 {
            let response = table.open(command::HANDLE_VERSION, source);
            let value = Value::parse(&response).expect("open response parses");
            match object_field(&value, "handle") {
                Some(Value::Number(handle)) => *handle as u64,
                _ => panic!("open response has no handle"),
            }
        };
        match op.as_str() {
            "handle-apply" => {
                for _ in 0..warmup {
                    let handle = open(&mut table);
                    black_box(table.apply(
                        command::HANDLE_VERSION,
                        handle,
                        command_source,
                        inputs_source,
                    ));
                    black_box(table.close(command::HANDLE_VERSION, handle));
                }
                let mut values = Vec::with_capacity(iterations);
                for _ in 0..iterations {
                    let handle = open(&mut table);
                    let start = Instant::now();
                    black_box(table.apply(
                        command::HANDLE_VERSION,
                        handle,
                        command_source,
                        inputs_source,
                    ));
                    values.push(elapsed_ms(start));
                    black_box(table.close(command::HANDLE_VERSION, handle));
                }
                print_stats(&op, stats(values), &format!(",\"stateBytes\":{}", source.len()));
            }
            "handle-preview" => {
                let handle = open(&mut table);
                for _ in 0..warmup {
                    black_box(table.preview(
                        command::HANDLE_VERSION,
                        handle,
                        command_source,
                        inputs_source,
                    ));
                }
                let mut values = Vec::with_capacity(iterations);
                for _ in 0..iterations {
                    let start = Instant::now();
                    black_box(table.preview(
                        command::HANDLE_VERSION,
                        handle,
                        command_source,
                        inputs_source,
                    ));
                    values.push(elapsed_ms(start));
                }
                black_box(table.close(command::HANDLE_VERSION, handle));
                print_stats(&op, stats(values), &format!(",\"stateBytes\":{}", source.len()));
            }
            "handle-idempotent" => {
                let handle = open(&mut table);
                black_box(table.apply(
                    command::HANDLE_VERSION,
                    handle,
                    command_source,
                    inputs_source,
                ));
                for _ in 0..warmup {
                    black_box(table.apply(
                        command::HANDLE_VERSION,
                        handle,
                        command_source,
                        inputs_source,
                    ));
                }
                let mut values = Vec::with_capacity(iterations);
                for _ in 0..iterations {
                    let start = Instant::now();
                    black_box(table.apply(
                        command::HANDLE_VERSION,
                        handle,
                        command_source,
                        inputs_source,
                    ));
                    values.push(elapsed_ms(start));
                }
                black_box(table.close(command::HANDLE_VERSION, handle));
                print_stats(&op, stats(values), &format!(",\"stateBytes\":{}", source.len()));
            }
            _ => unreachable!("known handle operation"),
        }
        return;
    }

    if op == "shape" {
        let state = State::parse(state_json.as_deref().expect("--state")).expect("parse state");
        let (journal, applied) = state_shape(&state);
        println!(
            "{{\"op\":\"shape\",\"stateBytes\":{},\"journalEntries\":{},\"appliedEntries\":{}}}",
            state_json.as_deref().expect("--state").len(),
            journal,
            applied
        );
        return;
    }

    if op == "parse" || op == "roundtrip" {
        let source = state_json.as_deref().expect("--state");
        let stats = if op == "parse" {
            time_parse(source, iterations, warmup)
        } else {
            time_roundtrip(source, iterations, warmup)
        };
        print_stats(&op, stats, &format!(",\"stateBytes\":{}", source.len()));
        return;
    }

    let state = state_json
        .as_deref()
        .map(|json| State::parse(json).expect("parse state"));

    if op == "clone" {
        let state = state.as_ref().expect("--state");
        print_stats(
            &op,
            time_clone(state, iterations, warmup),
            &format!(",\"stateBytes\":{}", state_json.as_deref().unwrap().len()),
        );
        return;
    }

    if op == "prepare" {
        let command_value = Value::parse(command_json.as_deref().expect("--command"))
            .expect("parse command");
        let inputs = Inputs::parse(inputs_json.as_deref().expect("--inputs"))
            .expect("parse inputs");
        for _ in 0..warmup {
            black_box(command::prepare(&command_value, &inputs).expect("prepare"));
        }
        let mut values = Vec::with_capacity(iterations);
        for _ in 0..iterations {
            let start = Instant::now();
            black_box(command::prepare(&command_value, &inputs).expect("prepare"));
            values.push(elapsed_ms(start));
        }
        print_stats(&op, stats(values), "");
        return;
    }

    let state = state.as_ref().expect("--state is required for this operation");

    if op == "validate" || op == "preview" {
        let command_value =
            Value::parse(command_json.as_deref().expect("--command")).expect("parse command");
        let inputs =
            Inputs::parse(inputs_json.as_deref().expect("--inputs")).expect("parse inputs");
        let validate = op == "validate";
        let run = |state: &State| {
            if validate {
                black_box(command::validate(state, &command_value, &inputs));
            } else {
                black_box(command::preview(state, &command_value, &inputs));
            }
        };
        for _ in 0..warmup {
            run(state);
        }
        let mut values = Vec::with_capacity(iterations);
        for _ in 0..iterations {
            let start = Instant::now();
            run(state);
            values.push(elapsed_ms(start));
        }
        print_stats(&op, stats(values), "");
        return;
    }

    if op == "apply" {
        let command_value =
            Value::parse(command_json.as_deref().expect("--command")).expect("parse command");
        let inputs =
            Inputs::parse(inputs_json.as_deref().expect("--inputs")).expect("parse inputs");
        for _ in 0..warmup {
            let mut draft = state.clone();
            black_box(command::apply(&mut draft, &command_value, &inputs));
        }
        let mut values = Vec::with_capacity(iterations);
        let mut final_state = state.clone();
        for _ in 0..iterations {
            let mut draft = state.clone();
            let start = Instant::now();
            black_box(command::apply(&mut draft, &command_value, &inputs));
            values.push(elapsed_ms(start));
            final_state = draft;
        }
        let (journal, applied) = state_shape(&final_state);
        print_stats(
            &op,
            stats(values),
            &format!(
                ",\"journalEntries\":{},\"appliedEntries\":{},\"stateBytes\":{}",
                journal,
                applied,
                final_state.to_json().len()
            ),
        );
        return;
    }

    if op == "replay" {
        let input_json = state_json.as_deref().expect("--state");
        let (input_journal, input_applied) = state_shape(state);
        let input_clone = time_clone(state, 3, 0);
        let input_roundtrip = time_roundtrip(input_json, 3, 0);
        for _ in 0..warmup {
            let mut draft = state.clone();
            black_box(command::replay(&mut draft));
        }
        let mut values = Vec::with_capacity(iterations);
        let mut final_state = state.clone();
        let mut last_result = Value::Null;
        for _ in 0..iterations {
            let mut draft = state.clone();
            let start = Instant::now();
            last_result = command::replay(&mut draft);
            values.push(elapsed_ms(start));
            final_state = draft;
        }
        let (journal, applied) = state_shape(&final_state);
        let final_json = final_state.to_json();
        let final_clone = time_clone(&final_state, 3, 0);
        let final_roundtrip = time_roundtrip(&final_json, 3, 0);
        let ok = matches!(object_field(&last_result, "ok"), Some(Value::Bool(true)));
        let error_code = object_field(&last_result, "errorCode")
            .and_then(|value| match value {
                Value::String(text) => text.to_utf8().ok(),
                _ => None,
            })
            .map_or_else(|| "null".to_string(), |code| format!("\"{code}\""));
        print_stats(
            &op,
            stats(values),
            &format!(
                ",\"ok\":{},\"errorCode\":{},\"inputJournalEntries\":{},\"inputAppliedEntries\":{},\"inputStateBytes\":{},\"inputCloneMs\":{:.6},\"inputRoundtripMs\":{:.6},\"journalEntries\":{},\"appliedEntries\":{},\"stateBytes\":{},\"finalCloneMs\":{:.6},\"finalRoundtripMs\":{:.6}",
                ok,
                error_code,
                input_journal,
                input_applied,
                input_json.len(),
                input_clone.median,
                input_roundtrip.median,
                journal,
                applied,
                final_json.len(),
                final_clone.median,
                final_roundtrip.median
            ),
        );
        return;
    }

    if op == "effect" {
        let at = effects::state_at(state);
        for _ in 0..warmup {
            black_box(effects::effect_graph(state, at));
        }
        let mut values = Vec::with_capacity(iterations);
        for _ in 0..iterations {
            let start = Instant::now();
            black_box(effects::effect_graph(state, at));
            values.push(elapsed_ms(start));
        }
        print_stats(&op, stats(values), "");
        return;
    }

    if op == "canonical" {
        for _ in 0..warmup {
            black_box(canonical_state_json(state));
        }
        let mut values = Vec::with_capacity(iterations);
        for _ in 0..iterations {
            let start = Instant::now();
            black_box(canonical_state_json(state));
            values.push(elapsed_ms(start));
        }
        print_stats(&op, stats(values), "");
        return;
    }

    panic!("unknown --op {op}");
}
