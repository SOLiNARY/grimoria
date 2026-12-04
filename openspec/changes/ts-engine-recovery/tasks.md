# Tasks

## 1. Restore the production engine

- [x] 1.1 Branch from `origin/dev` and restore the `origin/main` tree.
- [x] 1.2 Remove the Rust crates, toolchain pin, WASM adapter, loader, session handle, binary cache and engine selection.
- [x] 1.3 Remove the Rust build scripts, CI jobs and Pages engine-asset step.
- [x] 1.4 Keep one production engine and no game rule change.

## 2. Preserve independent improvements

- [x] 2.1 Port the own-property ledger hardening and its regression test.
- [x] 2.2 Port the released-save corpus without the migration-only fields.

## 3. Verification

- [x] 3.1 Replay every committed released save to its canonical state.
- [x] 3.2 Run `npm run verify` and the production, fallback and offline builds.
- [x] 3.3 Run the browser checks and the full-game scenarios.

## 4. Evidence

- RED: on `v0.14.0` code the new regression test fails; a prototype-named
  command id is not own ledger data.
- GREEN: the same test passes after the hardening, and
  `src/core/engine/persistence-corpus.test.ts` replays all eight released saves.
