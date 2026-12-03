# Phase 7-9 acceptance package

Date: 2026-12-03. Epic: [#535](https://github.com/hose1021/grimoria/issues/535).

Status: **not cut over**. TypeScript remains the production engine and
`pg.engine=wasm` stays denied. This package records the merged surface, the
verification evidence and the open blockers for the owner decision.

## Merged surface

| PR | Slice | Evidence |
| --- | --- | --- |
| #552 | 47/47 command discriminants, 22 read-model queries, 4 projections, `pg.game.v4` save envelope, adapter session | command differential 22/22, query differential 88/88, projection/save parity 6/6 |
| #557 | setup/catalog helpers, ability predicates, role labels | catalog differential 323/323 |
| #558 | hashed WASM build, hash/version-verified loader, cache-on-selection offline | 24 asset/loader/offline tests; JS-only precache has zero engine entries |
| #556, #560 | store routed through an injectable `EnginePort`; TS default; type-policy fix | 136 store/engine/dispatch tests; policy check green |
| #561 | generated conformance and rollback drill | 10,000 steps, 0 divergence; 8 seeds, 4 save crossings |
| #562 | handle replay parity, redundant-copy removal | replay parity true; export kernel 2x faster; memory -36% |
| #563, #564 | browser dual-run and boot-graph isolation | Chromium 120 steps byte-equal; TS-only page 0 engine requests |

## Acceptance matrix

| Criterion | Result |
| --- | --- |
| 72/72 characters in Rust | PASS (previous phases; exercised by the 10k stream) |
| 47/47 command discriminants | PASS |
| 127 boundary symbols accounted | PASS for runtime surfaces; UI lookups (`roleModule`) remain TypeScript |
| 22/22 read-model queries | PASS, byte parity |
| 108 core error codes preserved | PASS (boundary contract test) |
| Historical rulesets supported | PASS (16 versions) |
| 0 divergence over 10,000 steps | PASS |
| Structural, canonical, wire parity | PASS |
| Projections byte-equal, no secrets | PASS |
| Save/journal compatibility and rollback | PASS (save crossings, replay parity) |
| Browser dual-run | PASS locally; CI browser job has no Rust toolchain, so the check is not a CI gate |
| No silent TypeScript fallback | PASS (`wasm` selection denied) |
| Performance budgets | **FAIL — cutover blocker** |

## Performance budgets (Intel i7-12700F, Node 26.13.0)

| Metric | Result | Budget | Verdict |
| --- | ---: | ---: | --- |
| apply setNotes, handle p95 | 0.335 ms | 1.50 | PASS |
| preview, handle p95 | 0.169 ms | 0.25 | PASS |
| idempotent reuse, handle p95 | 0.031 ms | 0.03 | FAIL (median 0.010) |
| export, kernel p95 | 0.492 ms | 0.70 total | PASS kernel; total p95 0.754 |
| import p95 | 6.56 ms | 1.50 | FAIL |
| retained / 100 states | 53.13 MB | 20.77 MB | FAIL |
| linear / 100 handles | 53.02 MB | 16 MB | FAIL |
| WASM brotli | 424 KB | 250 KB | FAIL |
| per-entry replay p95 | 23.8 ms | 6.0 | FAIL |

The remaining costs are the applied-ledger `Value` tree (~526 KB per handle),
per-entry validation, save validation on import, and the binary size. Meeting
them needs a compact/interned ledger and a size architecture, not another clone
removal.

## Rollback

The selection is denied in production, so rollback is the default state. The
drill proves a `pg.game.v4` save can cross engines mid-game and both
continuations equal a single-engine baseline. No schema change is introduced;
the retained v0.14.0 tag remains the rollback target.

## Open blockers

1. Performance budgets above, or an owner decision to revise them.
2. Cutover authorization for enabling `pg.engine=wasm` and the release PR.
3. The browser dual-run is local evidence only until the browser CI job gains
   the Rust/wasm-bindgen toolchain.

OpenSpec: `rust-wasm-engine-migration` tasks 6.1-6.4, 7.1-7.4, 8.1 and 8.3 are
complete; 8.2 (budgets) remains open, and 8.4 is prepared by this package and
awaits owner acceptance.
