# Tasks

## 1. Inventory and contracts

- [x] 1.1 Inventory the TypeScript effect, cascade, lifecycle, invariant and version code.
- [x] 1.2 Map every mechanism to an oracle path and canonical rule id.
- [x] 1.3 Correct stale `command-invariants` documentation.
- [x] 1.4 Define scope boundaries and acceptance criteria.

## 2. Effects

- [x] 2.1 Add lossless typed effect records.
- [x] 2.2 Add start, expiry, permanent, on-death and suspension semantics.
- [x] 2.3 Add poison/drunk dependency resolution.
- [x] 2.4 Add deterministic topological order and cycle rejection.
- [x] 2.5 Add source/target validity.
- [x] 2.6 Add shared protection and impairment predicates.

## 3. Cascade and lifecycle

- [x] 3.1 Add deterministic cascade ordering with cycle rejection.
- [x] 3.2 Add the shared post-command lifecycle hook over an isolated draft.
- [x] 3.3 Add invariant validation with atomic rejection.

## 4. Historical rulesets

- [x] 4.1 Add all 15 runtime rule-set identities.
- [x] 4.2 Add every version predicate and differential vectors.

## 5. Verification

- [x] 5.1 Native Rust tests for every effect state and cycle.
- [x] 5.2 TypeScript/Rust/WASM effect and cascade differential.
- [x] 5.3 Seeded cross-effect sequences and preview/apply/replay equivalence.
- [x] 5.4 Targeted Rust mutation probes.
- [x] 5.5 `npm run verify`, strict OpenSpec and baseline parity.

## 6. Review hardening

- [x] 6.1 Connect post-command lifecycle checks to `run_draft`; keep Pukka rejection.
- [x] 6.2 Treat missing effect starts as negative infinity in creation history.
- [x] 6.3 Reproduce TypeScript collation and temporal probe insertion order.
- [x] 6.4 Use one invariant implementation with the supported role catalog and oracle ordering.
- [x] 6.5 Return structured effect-cycle and invariant lifecycle failures.
- [x] 6.6 Expose and compare every effect predicate through WASM.
- [x] 6.7 Preserve lone-surrogate effect, player, source, target and cascade identities.
- [x] 6.8 Use one construction-safe 15-version ruleset registry.
- [x] 6.9 Exercise supported effects, cycles and seeded command sequences through preview, apply and replay.
- [x] 6.10 Add missing-start, disconnected-lifecycle and invariant-bypass mutation probes.

## 7. Focused hardening

- [x] 7.1 Use Wtf16 identities directly; removed escaped identity encoding.
- [x] 7.2 Preserve UTF-16 invariant and lifecycle errors through complete command responses.
- [x] 7.3 Pin printable-ASCII collation to Node en-US; fail closed outside the domain.
- [x] 7.11 Exhaustively compare all 9,025 printable-ASCII pairs with `Intl.Collator("en-US")`.
- [x] 7.4 Reject deferred Vigormortis retention before mutation.
- [x] 7.5 Exercise real temporal transitions, expiry, suspension and resumption.
- [x] 7.6 Remove raw invariant logging and add identifier privacy coverage.
- [x] 7.7 Add identity-collision and collation mutation probes.
- [x] 7.8 Keep predicate APIs on `Wtf16`; encode identities as JSON at the WASM boundary.
- [x] 7.9 Reject deferred-effect states in validate, preview, apply and replay.
- [x] 7.10 Replay a test-only journaled temporal transition over an externally changed snapshot.

## Evidence

- RED: deferred semantics reached mutation, predicates accepted UTF-8 identifiers, and collation approximated Node outside a pinned domain.
- GREEN: `cargo test --workspace` 77/77; effect differential 9,366 checks; Rust mutation gate 14/14 killed.
- Rule r1039: `effects::tests::a_later_poison_suspends_an_earlier_effect`.
- Rule r2977: `effects::tests::a_permanent_effect_ignores_source_impairment`.
- Rule r3168: `effects::tests::missing_start_effects_are_earlier_history`.
- SYS-LIFECYCLE-02: `rulesets::tests::legacy_thresholds_match_the_oracle` and all 15 version vectors.
- Phase 2 differential remains 52 checks with supported poison semantics.
- No production command beyond `setNotes`; Pukka and Vigormortis retention remain rejected/deferred.
