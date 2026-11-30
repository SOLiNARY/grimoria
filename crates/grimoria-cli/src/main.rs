//! Native twin of the WASM dispatch boundary for the differential harness.

use std::io::Read;

use grimoria_conformance::dispatch_request;

fn main() {
    let mut input = String::new();
    if std::io::stdin().read_to_string(&mut input).is_err() {
        println!(
            "{{\"ok\":false,\"errorCode\":\"engine-contract-violation\",\"error\":\"stdin unreadable\"}}"
        );
        return;
    }
    println!("{}", dispatch_request(&input));
}
