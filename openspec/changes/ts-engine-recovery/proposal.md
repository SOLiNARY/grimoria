# Proposal

Issue: #535

## Why

The Rust/WASM migration replaced the shipped TypeScript engine with a second
runtime: a content-addressed WASM asset, a loader, a session handle, dual-engine
selection, Rust build jobs and an unmerged 0.15.0 release candidate. The owner
discontinued the migration on 2026-12-04 and made TypeScript the sole production
engine. The release candidate is cancelled; its evidence stays in git history.

## What Changes

- Restore the released `v0.14.0` TypeScript tree as the `dev` content baseline.
- Remove the Rust crates, the WASM adapter, loader, session handle and binary
  cache, the engine selection, the Rust build scripts and the Rust CI jobs.
- Keep two improvements found during the migration: the own-property command
  ledger hardening and the released-save replay corpus.
- Keep one production engine, one storage format and one rule implementation.
  No save migration and no game rule change.

## Out of Scope

- OpenSpec removal and CI simplification (Phase 2 after this change is accepted).
- Engine architecture (character and jinx registries, script-agnostic engine).
- Frozen script-definition persistence and import journal-integrity rejection:
  both change persisted or imported behavior and need their own issue.
