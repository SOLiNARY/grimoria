# Design

## Baseline recovery, not a revert chain

`origin/main` (`de6a17a`, tag `v0.14.0`) is the last released TypeScript tree.
The tree just before the migration (`447f692`) is content-identical to it, so
the 25 migration commits changed content by adding the Rust crates, the WASM
adapter and their documentation, plus four TypeScript changes: the own-property
hardening, the released-save corpus, imported-journal rejection and frozen
script definitions. Reverting each commit would replay 25 conflict-prone
patches; restoring the released tree produces the same bytes in one commit.

The recovery branch keeps `origin/dev` as its parent and replaces the tree with
the `origin/main` tree. `dev` then equals the released engine plus the two
preserved improvements below, so the next release has no unknown delta.

## Preserved improvements

- **Own-property ledger.** Command ids such as `__proto__` used to write through
  the prototype instead of the ledger. `setOwnProperty` and `copyOwnProperties`
  define own data properties, and the apply ledger uses `defineProperty`.
  `Object.hasOwn` gates ledger reads. A regression test applies four
  prototype-named ids twice each.
- **Released-save corpus.** `fixtures/persistence/` pins every released save by
  git blob and proves that each one replays to its canonical state and that the
  corpus covers every accepted ruleset version. It is TypeScript-only and
  independent of the migration.

The corpus manifest drops the migration-only `rustReplay` field and the
2026-12-02 frozen-definition ruleset, which this tree does not have.

## Excluded behavior changes

- `importGame` journal-integrity rejection and the corrupt-v3-to-v2 fallback:
  both would change imported or loaded behavior that the released engine
  accepts. They belong to issue #572.
- Frozen `scriptDefinition` persistence: it adds a ruleset version and a state
  field, which the deferred architecture issue owns.

## Risk and rollback

The diff touches engine, store, entry and CI paths, so the risk policy computes
R3. The rollback is symmetric: `archive/rust-wasm-migration` (`350b8ad6`) holds
the full migration tree, and `dev` history keeps every commit.
