# Operation-specific validation precedence

Derived from the accepted Phase 2, Phase 3 and Phase 5 contracts. This is not a
universal order. Each operation keeps its own accepted precedence.

## Stages

| Code | Stage |
| --- | --- |
| S1 | command object and type lookup |
| S2 | command id shape |
| S3 | payload object shape |
| S4 | payload domain fields |
| S5 | timestamp shape and normalization |
| S6 | ruleset identity support |
| U | unsupported-domain-state |
| K | cyclic-effect-execution-state |
| I | stored-id match, conflict or idempotent reuse |
| E | execution (spec apply) |
| L | lifecycle and invariants |
| C | commit, applied ledger and journal |

Structural validation is S1-S6. Unsupported-domain-state is U. Cyclic
effect-execution state is K. Diagnostic inspection is a read-only path that
reports structural or invariant problems without executing or committing.
Execution preconditions are U + K + E + L.

A cyclic state fails closed at K before stored-id idempotency or conflict. A
command cannot repair a cycle; diagnostics still report the cycle without
mutating the state.

## Matrix

| Operation | Order | Notes |
| --- | --- | --- |
| `prepare` (Rust) / `prepareCommand` (TS) | S1 -> S3 -> S4 -> S2 -> S5 -> S6 | No state, no idempotency. This is the historical `setNotes` prepare contract and the TypeScript prepare contract. |
| `prepare_envelope` (Rust internal) | S2 -> S1 -> S3 -> S6 -> S5 | No payload domain validation. Used by validate, preview and apply for non-`setNotes` commands. |
| `validate` | S2 -> S1 -> S3 -> S6 -> S5 -> U -> K -> I -> S4 -> U -> K -> I -> E -> L | The stored-id check follows the cycle precondition and precedes payload domain validation. The prepared path repeats U, K and I before execution; keep the accepted behavior and cover it by test. |
| `preview` | S2 -> S1 -> S3 -> S6 -> S5 -> U -> K -> I -> S4 -> U -> K -> I -> E -> L -> events/changes/future | Same precedence as validate. Preview is isolated. |
| `apply` non-`setNotes` | S2 -> S1 -> S3 -> S6 -> S5 -> U -> K -> I -> S4 -> U -> K -> I -> E -> L -> C | The current prepared path repeats U, K and I. A repeated malformed payload must remain a conflict, not a payload error. |
| `apply` `setNotes` | S1 -> S3 -> S4 -> S2 -> S5 -> S6 -> U -> K -> I -> E -> L -> C | Payload domain fields precede id, timestamp and version because the historical `setNotes` path calls `prepare`, not `prepare_envelope`. This difference is intentional and tested. |
| `replay` | state parse -> journal shape -> base shape -> entries shape -> U(base) -> K(base) -> per-entry spec lookup -> per-entry command path -> allowed required -> idempotent prohibited -> events | Each entry goes through the command path above. Each entry's execution seed uses its own canonical pre-command state. There is no whole-replay hash. |
| `lifecycle_check` / `invariants_check` | state parse -> structural inspection -> invariant/cycle report | Diagnostic inspection. It reports; it does not require execution preconditions and never mutates. |
| `effect_graph`, `effect_active`, `active_effects`, `is_impaired`, `soldier_safe`, `mayor_redirects`, `butler_master`, `protection_for` | state parse -> structural validation -> U -> one graph resolution | Execution queries. A cyclic or deferred state fails closed with the approved error contract. |
| `canonical_state` / `canonical_bytes` | state parse -> canonical serialization | Preserves unknown fields and WTF-16 units; no domain execution. |
| `import_save` / `export_save` | save structural validation -> migration (import) -> domain validation | No execution. Stricter validation is enabled only after the released-save corpus passes. |

## Invariants that must not change

1. `prepare` keeps the TypeScript order: type, payload shape, payload fields,
   id, timestamp, ruleset identity. The historical `setNotes` rejection strings
   stay exact.
2. `apply` for `setNotes` keeps payload-first precedence; other commands keep
   envelope-first precedence.
3. `validate` and `preview` keeps id/conflict before payload domain validation.
4. Every rejection and Storyteller choice leaves state, journal, applied, log
   and corrections byte-identical.
5. `replay` requires every entry to be allowed and not idempotent; it never
   silently skips or repairs an entry.
6. Direct queries do not commit.
7. The Phase 5 envelope regressions stay: changed payload -> `command-id-conflict`,
   unknown type -> `command-unknown`, invalid timestamp -> `command-at`,
   unsupported version -> `ruleset-version-unsupported`, invalid payload type ->
   `command-payload`.
8. A cyclic execution state fails closed at K before stored-id idempotency or
   conflict. A command cannot repair a cycle. Diagnostics report the cycle
   without mutating the state.
9. Structural validation rejects a non-object effect, a missing, non-string or
   empty effect id, and a duplicate effect id before graph construction.

## Shared implementation policy

One implementation MAY own all stages. It SHALL select an explicit policy per
operation and per command, for example:

```text
policy = { envelope: "id-first" | "type-first", payload: "before-id" | "after-id",
           state: "before-payload" | "after-payload", diagnostic: true | false }
```

The policy is data, not a branch scattered per command. A policy change needs a
compatibility test and must not alter an accepted result for a released command.
