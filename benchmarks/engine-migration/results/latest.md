# Engine migration benchmark results

Generated: 2026-11-30T19:02:42.091Z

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
| prepare | 0.003 ms / 0.005 ms | 0.003 ms / 0.006 ms | 0.015 ms / 0.043 ms | 6.66× |
| validate | 0.045 ms / 0.146 ms | 0.047 ms / 0.154 ms | 0.224 ms / 0.472 ms | 3.06× |
| preview | 0.059 ms / 0.142 ms | 0.057 ms / 0.152 ms | 0.238 ms / 0.478 ms | 3.15× |
| apply | 0.471 ms / 0.890 ms | 0.542 ms / 1.493 ms | 2.011 ms / 3.711 ms | 2.49× |

## Serialization and effects (median / p95)

| Operation | v0.14.0 TS | current TS | Rust/WASM | Rust / TS p95 |
| --- | ---: | ---: | ---: | ---: |
| legacy canonical bytes | 0.669 ms / 1.136 ms | 0.788 ms / 1.528 ms | 1.656 ms / 2.172 ms | 1.42× |
| canonical state | 0.022 ms / 0.049 ms | 0.017 ms / 0.077 ms | 1.040 ms / 1.469 ms | 19.10× |
| effect graph (fixture) | 0.006 ms / 0.011 ms | 0.009 ms / 0.021 ms | 0.352 ms / 0.650 ms | 31.53× |
| effect graph (500 chain) | 9.585 ms / 12.9 ms | 11.1 ms / 15.8 ms | 18.8 ms / 20.4 ms | 1.29× |

WASM state roundtrip on the post-apply state (parse + wire serialization, no operation): 1.637 ms / 2.144 ms.

## Journal replay

| Entries | v0.14.0 TS | current TS | Rust/WASM | Rust / TS p95 | TS per entry | Rust per entry | Rust roundtrip |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 18.8 ms / 19.3 ms | 18.8 ms / 22.4 ms | 58.5 ms / 59.6 ms | 2.67× | 0.188 ms | 0.585 ms | 1.106 ms |
| 250 | 75.8 ms / 79.2 ms | 84.5 ms / 114.8 ms | 206.1 ms / 216.3 ms | 1.88× | 0.338 ms | 0.825 ms | 1.859 ms |
| 500 | 438.5 ms / 494.3 ms | 426.9 ms / 475.2 ms | 625.5 ms / 648.6 ms | 1.36× | 0.854 ms | 1.251 ms | 3.290 ms |
| 1000 | 1.55 s / 1.55 s | 1.52 s / 1.65 s | 2.12 s / 2.13 s | 1.29× | 1.520 ms | 2.125 ms | 6.721 ms |
| 2000 | 6.01 s / 6.01 s | 6.54 s / 6.54 s | 8.22 s / 8.22 s | 1.26× | 3.272 ms | 4.110 ms | 13.2 ms |
| 5000 | 38.15 s / 38.15 s | 37.18 s / 37.18 s | 57.10 s / 57.10 s | 1.54× | 7.435 ms | 11.4 ms | 32.4 ms |
| 10000 | 152.45 s / 152.45 s | 144.43 s / 144.43 s | 245.56 s / 245.56 s | 1.70× | 14.4 ms | 24.6 ms | 60.7 ms |

## Native Rust reference and WASM

Native Rust runs on parsed values. `Native + native parse/serialize` is a reference measurement, not an exact decomposition of WASM latency. The native binary and the WASM module use different allocators and runtimes, so the sum can exceed the measured WASM call. The gap is not attributable execution time.

| Operation | Native Rust (no JSON) | Native + native parse/serialize (reference) | WASM end-to-end | Gap (median, not execution time) |
| --- | ---: | ---: | ---: | ---: |
| prepare | 0.005 ms / 0.005 ms | 0.005 ms / 0.005 ms | 0.015 ms / 0.043 ms | — |
| apply | 2.019 ms / 3.221 ms | 4.714 ms | 2.011 ms / 3.711 ms | 0.000 ms |
| effect graph (fixture) | 0.032 ms / 0.043 ms | 0.422 ms | 0.352 ms / 0.650 ms | 0.000 ms |
| canonical state | 0.041 ms / 0.093 ms | 1.795 ms | 1.040 ms / 1.469 ms | 0.000 ms |
| replay 100 | 44.1 ms / 46.3 ms | 44.8 ms | 58.5 ms / 59.6 ms | 13.7 ms |
| replay 250 | 159.3 ms / 165.6 ms | 161.0 ms | 206.1 ms / 216.3 ms | 45.1 ms |
| replay 500 | 1.04 s / 1.08 s | 1.04 s | 625.5 ms / 648.6 ms | 0.000 ms |
| replay 1000 | 2.97 s / 3.39 s | 2.97 s | 2.12 s / 2.13 s | 0.000 ms |
| replay 2000 | 16.41 s / 16.41 s | 16.42 s | 8.22 s / 8.22 s | 0.000 ms |
| replay 5000 | 97.17 s / 97.17 s | 97.20 s | 57.10 s / 57.10 s | 0.000 ms |
| replay 10000 | 389.63 s / 389.63 s | 389.70 s | 245.56 s / 245.56 s | 0.000 ms |

## Journal growth check

Input 10,000-entry state: journal entries 10000, applied entries 0, 2.72 MiB.
Replayed state: journal entries 1, applied entries 10000, 1.92 MiB.
Native clone: input 18.5 ms vs replayed 16.1 ms. Native roundtrip: input 67.6 ms vs replayed 82.8 ms.
TypeScript 10,000 shape: journal 1, applied 10000. Rust/WASM 10,000 shape: journal 1, applied 10000.

## WASM initialization and memory

| Metric | Value |
| --- | ---: |
| initial load | 3.514 ms |
| fresh load median / p95 | 1.207 ms / 5.989 ms |
| compile median / p95 | 0.165 ms / 0.280 ms |
| load + first call median / p95 | 0.987 ms / 1.561 ms |
| initial linear memory | 1.06 MiB |
| linear memory after apply | 2.31 MiB |
| linear memory after replay | 50.63 MiB |
| process RSS | 176.10 MiB |
| allocated after 10k replay | 50.63 MiB |
| RSS delta from before load (upper bound) | 75.83 MiB |
| fresh 10k journal parse allocated | 23.13 MiB |
| fresh 1k replay allocated | 6.06 MiB |
| live memory observable | no |

## Bundle and JS-only startup

Startup scope is `js-only`: the production build does not load the WASM kernel, so this does not measure WASM download, instantiation or initialization.

| Metric | v0.14.0 TS | current TS | Rust/WASM |
| --- | ---: | ---: | ---: |
| JS bundle brotli | 278.7 KiB | 279.2 KiB | — |
| WASM brotli | — | — | 214.8 KiB |
| glue brotli | — | — | 3.0 KiB |
| startup ready median / p95 | 157.1 ms / 186.8 ms | 142.1 ms / 163.2 ms | — |
| first contentful paint | 75.4 ms | 66.5 ms | — |

Parity checks:

- canonical legacy: true; canonical state: true
- effect graph fixture: true; chain: true
- replay: 100=true, 250=true, 500=true, 1000=true, 2000=true, 5000=true, 10000=true
