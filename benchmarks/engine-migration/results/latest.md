# Engine migration benchmark results

Generated: 2026-11-30T13:36:38.835Z

## Environment

```json
{
  "node": "v26.13.0",
  "platform": "win32",
  "arch": "x64",
  "cpu": "12th Gen Intel(R) Core(TM) i7-12700F",
  "rustc": "rustc 1.98.1 (48a229cea 2026-09-01)",
  "cargo": "cargo 1.98.1 (797e8a9bc 2026-08-05)",
  "browser": {
    "path": "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
  },
  "cpuCount": 20
}
```

## Command pipeline (median / p95)

| Operation | v0.14.0 TS | current TS | Rust/WASM | Rust / TS p95 |
| --- | ---: | ---: | ---: | ---: |
| prepare | 0.002 ms / 0.006 ms | 0.001 ms / 0.004 ms | 0.014 ms / 0.026 ms | 6.77× |
| validate | 0.047 ms / 0.108 ms | 0.037 ms / 0.065 ms | 0.146 ms / 0.193 ms | 2.98× |
| preview | 0.058 ms / 0.121 ms | 0.047 ms / 0.077 ms | 0.149 ms / 0.195 ms | 2.53× |
| apply | 0.454 ms / 1.068 ms | 0.361 ms / 0.664 ms | 1.660 ms / 2.734 ms | 4.11× |

## Serialization and effects (median / p95)

| Operation | v0.14.0 TS | current TS | Rust/WASM | Rust / TS p95 |
| --- | ---: | ---: | ---: | ---: |
| legacy canonical bytes | 0.658 ms / 1.277 ms | 0.539 ms / 0.888 ms | 1.453 ms / 1.756 ms | 1.98× |
| canonical state | 0.026 ms / 0.036 ms | 0.015 ms / 0.022 ms | 0.920 ms / 1.063 ms | 49.42× |
| effect graph (fixture) | 0.006 ms / 0.013 ms | 0.005 ms / 0.009 ms | 0.292 ms / 0.351 ms | 39.86× |
| effect graph (500 chain) | 10.5 ms / 15.8 ms | 7.951 ms / 10.1 ms | 8.228 ms / 8.812 ms | 0.87× |

WASM state roundtrip on the post-apply state (parse + wire serialization, no operation): 1.390 ms / 1.637 ms.

## Journal replay

| Entries | v0.14.0 TS | current TS | Rust/WASM | Rust / TS p95 | TS per entry | Rust per entry | Rust roundtrip |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 21.3 ms / 24.7 ms | 13.2 ms / 13.6 ms | 26.6 ms / 35.8 ms | 2.63× | 0.132 ms | 0.266 ms | 0.412 ms |
| 250 | 77.1 ms / 89.0 ms | 52.0 ms / 54.4 ms | 179.4 ms / 184.6 ms | 3.39× | 0.208 ms | 0.718 ms | 1.581 ms |
| 500 | 468.3 ms / 621.1 ms | 338.2 ms / 353.8 ms | 565.5 ms / 571.7 ms | 1.62× | 0.676 ms | 1.131 ms | 3.034 ms |
| 1000 | 1.69 s / 1.72 s | 1.26 s / 1.28 s | 2.01 s / 2.05 s | 1.60× | 1.258 ms | 2.010 ms | 5.850 ms |
| 2000 | 6.10 s / 6.10 s | 4.72 s / 4.72 s | 7.27 s / 7.27 s | 1.54× | 2.358 ms | 3.635 ms | 11.5 ms |
| 5000 | 38.00 s / 38.00 s | 29.27 s / 29.27 s | 48.61 s / 48.61 s | 1.66× | 5.854 ms | 9.722 ms | 33.6 ms |
| 10000 | 149.61 s / 149.61 s | 118.86 s / 118.86 s | 302.75 s / 302.75 s | 2.55× | 11.9 ms | 30.3 ms | 59.0 ms |

## Native Rust reference and WASM

Native Rust runs on parsed values. `Native + native parse/serialize` is a reference measurement, not an exact decomposition of WASM latency. The native binary and the WASM module use different allocators and runtimes, so the sum can exceed the measured WASM call. The gap is not attributable execution time.

| Operation | Native Rust (no JSON) | Native + native parse/serialize (reference) | WASM end-to-end | Gap (median, not execution time) |
| --- | ---: | ---: | ---: | ---: |
| prepare | 0.005 ms / 0.005 ms | 0.005 ms / 0.005 ms | 0.014 ms / 0.026 ms | — |
| apply | 1.600 ms / 1.853 ms | 3.782 ms | 1.660 ms / 2.734 ms | 0.000 ms |
| effect graph (fixture) | 0.034 ms / 0.034 ms | 0.375 ms | 0.292 ms / 0.351 ms | 0.000 ms |
| canonical state | 0.038 ms / 0.040 ms | 1.435 ms | 0.920 ms / 1.063 ms | 0.000 ms |
| replay 100 | 34.9 ms / 40.0 ms | 35.6 ms | 26.6 ms / 35.8 ms | 0.000 ms |
| replay 250 | 127.7 ms / 130.0 ms | 129.1 ms | 179.4 ms / 184.6 ms | 50.3 ms |
| replay 500 | 1.06 s / 1.13 s | 1.06 s | 565.5 ms / 571.7 ms | 0.000 ms |
| replay 1000 | 3.37 s / 3.52 s | 3.38 s | 2.01 s / 2.05 s | 0.000 ms |
| replay 2000 | 14.22 s / 14.22 s | 14.23 s | 7.27 s / 7.27 s | 0.000 ms |
| replay 5000 | 75.17 s / 75.17 s | 75.20 s | 48.61 s / 48.61 s | 0.000 ms |
| replay 10000 | 301.11 s / 301.11 s | 301.16 s | 302.75 s / 302.75 s | 1.60 s |

## Journal growth check

Input 10,000-entry state: journal entries 10000, applied entries 0, 2.72 MiB.
Replayed state: journal entries 1, applied entries 10000, 1.92 MiB.
Native clone: input 14.2 ms vs replayed 11.9 ms. Native roundtrip: input 48.2 ms vs replayed 70.7 ms.
TypeScript 10,000 shape: journal 1, applied 10000. Rust/WASM 10,000 shape: journal 1, applied 10000.

## WASM initialization and memory

| Metric | Value |
| --- | ---: |
| initial load | 1.507 ms |
| fresh load median / p95 | 0.453 ms / 0.620 ms |
| compile median / p95 | 0.065 ms / 0.073 ms |
| load + first call median / p95 | 0.466 ms / 0.634 ms |
| initial linear memory | 1.06 MiB |
| linear memory after apply | 2.31 MiB |
| linear memory after replay | 49.75 MiB |
| process RSS | 170.00 MiB |
| allocated after 10k replay | 49.75 MiB |
| RSS delta from before load (upper bound) | 78.65 MiB |
| fresh 10k journal parse allocated | 23.13 MiB |
| fresh 1k replay allocated | 6.00 MiB |
| live memory observable | no |

## Bundle and JS-only startup

Startup scope is `js-only`: the production build does not load the WASM kernel, so this does not measure WASM download, instantiation or initialization.

| Metric | v0.14.0 TS | current TS | Rust/WASM |
| --- | ---: | ---: | ---: |
| JS bundle brotli | 278.7 KiB | 279.0 KiB | — |
| WASM brotli | — | — | 124.1 KiB |
| glue brotli | — | — | 3.0 KiB |
| startup ready median / p95 | 101.1 ms / 126.9 ms | 59.2 ms / 98.7 ms | — |
| first contentful paint | 45.9 ms | 42.9 ms | — |

Parity checks:

- canonical legacy: true; canonical state: true
- effect graph fixture: true; chain: true
- replay: 100=true, 250=true, 500=true, 1000=true, 2000=true, 5000=true, 10000=true
