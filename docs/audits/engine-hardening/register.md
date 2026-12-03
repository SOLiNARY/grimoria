# Phase 5H engine hardening register

Status: plan accepted; Slices 1-3 implemented, with independent-review
corrections. Slice 4 (verification) and Slice 5 (release evidence) informed the
Phase 7-9 acceptance package. The register contains 95 finding rows; the summary
counts are derived from the tables.

- Baseline: `origin/dev` `e8b2209bd2b75304cd6d04c814b92a0a1e157f3e`.
- Change: `openspec/changes/rust-engine-hardening/`.
- ADR: `docs/adr/0007-engine-hardening.md`.
- Prioritized plan: `docs/audits/engine-hardening/plan.md`.
- Precedence matrix: `docs/audits/engine-hardening/precedence-matrix.md`.
- Baseline evidence: `docs/audits/engine-hardening/baseline.md`.
- Sources: BENCH, AUDIT, PGAME, ROLE, CONF, WASM Audit and WASM Design handoffs
  dated 2026-11-30.

## Legend

**Severity**: Critical, High, Medium, Low, Info. **Priority**: P1 = required for
5H; P2 = required or explicitly deferred with a test; P3 = owning later phase;
P4 = record only. **Disposition**: `fix-5h`, `verify-5h`, `defer-phase5`,
`defer-phase6`, `defer-phase7-8`, `owner-decision`, `no-action`.

**Evidence class**: A = pinned official-rule expectation; B = TypeScript parity;
C = Rust internal invariant, mutation or benchmark evidence. A and B are never
substituted for each other.

**Owner**: `kernel`, `persistence`, `security`, `performance`, `verification`,
`rules`, `integration`, `owner`.

## Workstream mapping

| Workstream | Register rows |
| --- | --- |
| 1. Shared command kernel | F-02, F-06, F-07, F-08, N-03, N-04, N-05, R1, R2, R5, R6, R7 |
| 2. Persistence and security | F-02, F-03, F-04, F-05, F-06, F-07, F-08, F-09, F-12, N-03, N-04, N-05, R1-R10, PGAME-M1 |
| 3. Performance | F-01, N-01, N-02, BENCH-01-BENCH-07 |
| 4. Verification | All corrected rows; CONF rows; ROLE and WASM Design gates are deferred |

## 5H schedule index

Every `fix-5h` and `verify-5h` row is listed here. The plan and
`openspec/changes/rust-engine-hardening/tasks.md` use the same IDs.

| Finding | Disposition | Slice | Plan task |
| --- | --- | --- | --- |
| F-01 | fix-5h | 3 | `plan.md` Slice 3; tasks 4.2-4.4 |
| F-02 | fix-5h | 2 | tasks 3.4 |
| F-03 | fix-5h | 2 | tasks 3.10 |
| F-04 | fix-5h | 2 | tasks 3.3 |
| F-05 | fix-5h | 2 | tasks 3.3 |
| F-06 | fix-5h | 2 | tasks 3.1 |
| F-07 | fix-5h | 2 | tasks 3.2 |
| F-08 | fix-5h | 2 | tasks 3.1 |
| F-09 | fix-5h | 2 | tasks 3.4 |
| F-12 | verify-5h | 2 | tasks 3.11 |
| N-01 | fix-5h | 3 | tasks 4.4 |
| N-02 | fix-5h | 3 | tasks 4.5 |
| N-04 | fix-5h | 1 | tasks 2.5, 3.5 |
| N-05 | fix-5h | 1 | tasks 2.5, 3.5 |
| R1 | fix-5h | 2 | tasks 3.2 |
| R2 | fix-5h | 2 | tasks 3.2 |
| R3 | fix-5h | 2 | tasks 3.6 |
| R4 | fix-5h | 2 | tasks 3.3 |
| R5 | fix-5h | 2 | tasks 3.6 |
| R6 | fix-5h | 2 | tasks 3.6 |
| R7 | fix-5h | 2 | tasks 3.7 |
| R8 | fix-5h | 2 | tasks 3.8 |
| R9 | verify-5h | 2 | tasks 3.6 |
| R10 | verify-5h | 2 | tasks 3.9 |
| BENCH-01 | fix-5h | 3 | tasks 4.8 |
| BENCH-02 | fix-5h | 3 | tasks 4.8 |
| BENCH-03 | fix-5h | 3 | tasks 4.8 |
| BENCH-04 | fix-5h | 3 | tasks 4.2, 4.8 |
| BENCH-05 | fix-5h | 3 | tasks 3.8, 4.8 |
| BENCH-06 | fix-5h | 3 | tasks 4.8 |
| BENCH-07 | fix-5h | 3 | tasks 4.7, 4.8 |
| CONF-CLASS | verify-5h | 4 | tasks 5.3, 5.8 |
| PGAME-M1 | fix-5h | 2 | tasks 3.12 |
| PGAME-M2 | verify-5h | 4 | tasks 5.8 |
| PGAME-M3 | fix-5h | 5 | tasks 6.3 |

## Deferred remediation destinations

| Group | Destination |
| --- | --- |
| H3, H4, M1, M11 | TB remediation (#217), with mixed-edition follow-up in #220 where applicable |
| H1, H2, H5, H6, M2, M6, M7, M8, M9, M10 | Cross-role or BMR/S&V remediation (#220), Phase 6 |
| M3, M4, M5, M12, M14 | S&V remediation (#220), Phase 6 |
| M13, M15 | Owner pinned-source decision; no silent change |
| L1-L5 | Documentation remediation (#223) |
| CONF-01, CONF-03, CONF-04, CONF-05, CONF-06 | Owning Phase 6 case; expected outcomes stay pinned |
| CONF-02 | Ambiguous alias of M15; owner decision |
| ROLE-R1-R18 | Phase 6 |
| WD-01-WD-06 | Phase 7/8 |

## Security register (WASM Audit)

| ID | Sev | Owner | Pri | Disposition | Regression test | Acceptance criterion |
| --- | --- | --- | --- | --- | --- | --- |
| F-01 | Medium | performance | P1 | fix-5h | `T-REPLAY-01` 1/1k/10k replay and adversarial journal | Replay uses one draft, per-command canonical pre-command state seeds, indexed ledger lookup and no per-entry full-state clone; 1,000 entries meet the ADR row; input state unchanged on failure |
| F-02 | Medium | kernel | P1 | fix-5h | `T-LIMIT-01` measured applied-ledger boundary | The immediate apply response parses under the same `Limits`; the measured boundary transition rejects before commit and leaves state unchanged |
| F-03 | Medium | security | P2 | fix-5h | `T-LIMIT-02` `u32::MAX` kernel exports | Every `kernel_*` count/length is clamped or returns a structured limit failure; no multi-GB allocation; test-only exports are not in the production `cdylib` |
| F-04 | Medium | persistence | P1 | fix-5h | `T-PROTO-01` wire and save vectors | Own-property checks and safe maps prevent prototype mutation; a prototype-named key is rejected only after released-save evidence; legitimate unknown fields stay preserved; canonical and wire identity agree |
| F-05 | Medium | kernel | P1 | fix-5h | `T-PROTO-02` command-id parity | Both engines use own-property lookup; an inherited name cannot satisfy idempotency; a rejection is enabled only after save evidence |
| F-06 | Low | persistence | P1 | fix-5h | `T-JOURNAL-01` non-object base | Apply rejects before mutation; replay rejects; no silent repair |
| F-07 | Low | persistence | P1 | fix-5h | `T-JOURNAL-02` missing/empty/non-hex identity | Type-only matching never returns idempotent; legacy fingerprint/identity acceptance remains until the released corpus proves removal safe |
| F-08 | Low | persistence | P1 | fix-5h | `T-JOURNAL-03` `[42, valid]` | The whole journal is rejected; the later command is not applied; state and journal are unchanged |
| F-09 | Low | security | P2 | fix-5h | `T-LIMIT-03` measured multi-input budget | One aggregate request budget selected from measured workloads; unsupported operations reject before parsing; output is bounded |
| F-10 | Low | security | P3 | defer-phase7-8 | `T-SUPPLY-01` CI action pins and advisory scan | Actions are SHA-pinned, Cargo uses `--locked`, and an advisory scan is recorded; no gate is weakened |
| F-11 | Info | security | P3 | defer-phase7-8 | `T-PRIVACY-01` projection negatives | Authorized 2026-12-01: public/player projections remain Phase 7; no `roleId`, `notes`, `journal.base`, poison/drunk id, protection id or Butler master in player-facing output; production stays on TypeScript |
| F-12 | Info | security | P2 | verify-5h | `T-PRIVACY-02` diagnostic policy test | Diagnostics carry paths and digests only; identifiers are bounded; `lifecycle_check` and `invariants_check` do not expose notes, roles or names |
| N-01 | Medium | performance | P1 | fix-5h | `T-EFFECT-01` 50/100/200/1,000 effects | One cached adjacency/topological pass; accepted effect count is bounded; p95 is linear or near-linear and meets the recorded budget |
| N-02 | Medium | performance | P1 | fix-5h | `T-CASCADE-01` 1k/10k/100k items | Heap or ordered-set ready queue with precomputed keys; no `remove(0)` or per-comparison `Vec` allocation; items are capped |
| N-03 | Low/Medium | kernel | P1 | owner-decision | `T-CYCLE-01` cyclic Soldier/Mayor/predicate | Authorized 2026-12-01: fail closed on invalid cyclic execution states with the existing approved error contract; diagnostics remain read-only. Implemented in Slice 1: validate, preview, apply and replay check the cycle precondition before stored-id idempotency and conflict; a command cannot repair a cycle. |
| N-04 | Low/Medium | kernel | P1 | fix-5h | `T-SURFACE-01` deferred/Pukka through every execution query | Implemented in Slice 1: execution queries reject the same unsupported state before effect resolution; diagnostics still report without executing |
| N-05 | Low | kernel | P1 | fix-5h | `T-SURFACE-02` `roleId: 42`, missing/duplicate effect id | Implemented in Slice 1: execution surfaces agree; field types are checked; non-object effects and missing, non-string, empty or duplicate effect ids reject before graph construction; `EffectRecord` no longer substitutes `"undefined"`; WTF-16 identities stay distinct |

## Persistence register (PGAME)

| ID | Sev | Owner | Pri | Disposition | Regression test | Acceptance criterion |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | High | persistence | P1 | fix-5h | `T-LEDGER-01` fingerprint/identity/neither matrix | Matching fingerprint/identity remains accepted; a no-key record is resolved only after released-save evidence; empty/non-hex records reject; the released corpus passes |
| R2 | High | persistence | P1 | fix-5h | `T-JOURNAL-04` missing version/timestamp/payload | Journal entries missing `rulesetVersion`, `at` or a non-null payload reject; no current rules or wall clock substitution |
| R3 | Medium | persistence | P2 | fix-5h | `T-LEGACY-01` corrupt v3 plus valid v2 | v3 is tried, v2 is used on failure, the failed key is reported, both keys remain |
| R4 | Medium | persistence | P1 | fix-5h | `T-PROTO-03` save/import prototype keys | Prototype keys are rejected at load/import; unknown ordinary fields stay data; save/export does not drop them silently |
| R5 | Medium | persistence | P1 | fix-5h | `T-RULESET-01` 15-version fixture | Every historical case carries a valid fingerprint or identity; 15/15 prepare and replay; no case is merged into one journal |
| R6 | Medium | persistence | P1 | fix-5h | `T-SURFACE-03` save-surface matrix | One save-surface validator; TS and Rust agree on notes, applied, journal, winner, roleId and deferred effects; deferred effects are a migration gap |
| R7 | Low | persistence | P1 | fix-5h | `T-REPLAY-02` R7 checklist | Journal integrity, ledger identity, fingerprint presence, idempotency and canonical state pass separately; fingerprint-to-identity normalization is documented |
| R8 | Low/Medium | persistence | P2 | fix-5h | `T-IMPORT-01` non-reproducing journal | Import replays or marks the journal non-reproducible; a directly edited notes state cannot import as valid |
| R9 | Low | persistence | P2 | verify-5h | `T-UTF16-01` legacy save and wire vectors | Lone surrogates, NUL, `café`, `😀`, `-0`, `1e21`, `2^53+1` and integer-key order round-trip exactly; duplicate keys/non-finite fail closed |
| R10 | Info | persistence | P2 | verify-5h | `T-STORE-01` atomic persistence suite | One write per allowed command; rejected/choice unchanged; write failure rolls back; cross-tab and backup limits stay documented |

## Performance register (BENCH)

Measured on the merged harness, Windows x64, i7-12700F, Node 26.13.0, Rust
1.98.1. All p95 values are the p95 of iterations within one run; they are not
multi-run confidence intervals. ADR 0006 budgets are unchanged and use ms, MB
and KB. Allocated linear memory is separate from retained memory.

| ID | Sev | Owner | Pri | Disposition | Regression test | Acceptance criterion |
| --- | --- | --- | --- | --- | --- | --- |
| BENCH-01 | High | performance | P1 | fix-5h | `T-BENCH-01` ADR apply p95 | Apply p95 <= 1.50 ms on the same host and workload |
| BENCH-02 | Medium | performance | P1 | fix-5h | `T-BENCH-02` ADR preview p95 | Preview p95 <= 0.15 ms |
| BENCH-03 | Medium | performance | P1 | fix-5h | `T-BENCH-03` ADR idempotent reuse | Idempotent reuse p95 <= 0.02 ms |
| BENCH-04 | High | performance | P1 | fix-5h | `T-BENCH-04` 1,000-entry replay | p95 <= 1,200 ms and <= 1.2 ms/entry |
| BENCH-05 | High | persistence | P1 | fix-5h | `T-BENCH-05` committed 18-entry legacy journal | Fails at entry `zero-3` (`claimSeat`, payload `{ "playerId": "1" }`, ruleset `tb-bmr-snv-2026-11-16`) with `Unknown or wrong field 'name' in claimSeat: expected string.`; TS p95 8.239 ms also fails 6.0; Rust row stays `UNVERIFIED`; fix without rewriting the fixture; no synthetic substitute |
| BENCH-06 | High | performance | P1 | fix-5h | `T-BENCH-06` allocated WASM linear memory | <= 16 MB after the largest accepted workload; allocated linear memory is separate from retained memory; the row stays failing and cutover stays blocked until met |
| BENCH-07 | Medium | performance | P1 | fix-5h | `T-BENCH-07` 10,000-entry replay | No ADR budget; report the actual result and do not replace the 1,000-entry budget with it |
| BENCH-08 | Info | performance | P4 | no-action | `T-BENCH-08` bundle and js-only startup | JS bundle 285.9 KB brotli, total bundle 509.0 KB, js-only startup p95 163.2 ms: within the ADR rows; WASM initialization remains `UNVERIFIED`; re-record, do not relax |

## Gameplay audit register (AUDIT, deferred)

These are confirmed rule-visible defects or documentation gaps. They are not
implemented in 5H. Each owning phase must add the pinned-source test and the
owner decision where recorded. A 5H diff that changes one of these outcomes is a
scope violation.

| ID | Sev | Owner | Pri | Disposition | Regression test | Acceptance criterion |
| --- | --- | --- | --- | --- | --- | --- |
| H1 | High | rules | P3 | defer-phase6 | `T-AUD-H1` Vortox false-information case | Pinned Vortox r3017 outcome; owning phase test; no 5H change |
| H2 | High | rules | P3 | defer-phase6 | `T-AUD-H2` five-player Evil Twin win | No winner while both twins live; pinned Evil Twin r3101 |
| H3 | High | rules | P3 | defer-phase5 | `T-AUD-H3` five-player evil Mayor | Evil Mayor's team wins; mixed-only caveat; pinned Mayor r2995; destination #217 (TB) with #220 for the mixed case |
| H4 | High | owner | P3 | owner-decision | `T-AUD-H4` mid-game herring change | Decide defect versus guarded correction; if correction, require reason, journal entry and disclosure; destination #217 (TB) |
| H5 | High | rules | P3 | defer-phase6 | `T-AUD-H5` Shabaloth/Goon regurgitation | Refuse regurgitation while Goon-drunk; pinned r1790/r2977 |
| H6 | High | rules | P3 | defer-phase6 | `T-AUD-H6` resurrected Grandmother | Resurrected Grandmother wakes; stale step is removed; pinned r1775/r2978 |
| M1 | Medium | rules | P3 | defer-phase5 | `T-AUD-M1` Spy/Recluse registration | Host registration choice is applied; pinned r3118/r3007; destination #217 (TB) with #220 for cross-edition paths |
| M2 | Medium | rules | P3 | defer-phase6 | `T-AUD-M2` Goon alignment and Monk drunk | Both outcomes match pinned Goon r2977 and `SYS-SCRIPTS-05` |
| M3 | Medium | rules | P3 | defer-phase6 | `T-AUD-M3` Artist second question | New instance has a fresh once-per-game ability; pinned Barber r1757 |
| M4 | Medium | rules | P3 | defer-phase6 | `T-AUD-M4` Savant third visit | One visit per holder per day; pinned Savant r2910 |
| M5 | Medium | rules | P3 | defer-phase6 | `T-AUD-M5` Juggler day-2 guess | Rejected after the first day; pinned Juggler r2401 |
| M6 | Medium | rules | P3 | defer-phase6 | `T-AUD-M6` Chambermaid declined wake | A declined wake counts as 1; pinned r2966 |
| M7 | Medium | rules | P3 | defer-phase6 | `T-AUD-M7` Professor-resurrected Washerwoman | The wake occurs; pinned r1775 |
| M8 | Medium | rules | P3 | defer-phase6 | `T-AUD-M8` Exorcist-chosen Zombuul | The Zombuul wakes; pinned r2973 |
| M9 | Medium | rules | P3 | defer-phase6 | `T-AUD-M9` "remains alive" narration | The narration matches the pinned protection wording |
| M10 | Medium | rules | P3 | defer-phase6 | `T-AUD-M10` Sweetheart Savant choices | Four legal choices and the effect are applied; pinned r2704 |
| M11 | Medium | rules | P3 | defer-phase5 | `T-AUD-M11` Mayor redirect | The host redirect is applied; pinned r2995; destination #217 (TB) |
| M12 | Medium | rules | P3 | defer-phase6 | `T-AUD-M12` Mathematician count | Two occurrences produce 2; pinned r3153 |
| M14 | Medium | rules | P3 | defer-phase6 | `T-AUD-M14` Klutz after post-death change | No trigger after death; pinned r1758 |
| M13 | Medium | owner | P3 | owner-decision | `T-AUD-M13` Vigormortis support-effect release | Pinned "otherwise loses their ability" versus the tested next-step delay; owner ruling required |
| M15 | Medium | owner | P3 | owner-decision | `T-AUD-M15` Assassin versus Zombuul first death | Pinned Assassin r1786 and Zombuul r3022 conflict; owner ruling required |
| L1 | Low | rules | P4 | defer-phase6 | `T-AUD-L1` rule-source citation | Composition table is attributed to a source that contains it, or the citation is corrected |
| L2 | Low | rules | P4 | defer-phase6 | `T-AUD-L2` night-order citation | Night order cites its actual pinned source, not the Trouble Brewing page |
| L3 | Low | rules | P4 | defer-phase6 | `T-AUD-L3` oldid drift | Courtier r2968 and Chambermaid r2966 are used consistently |
| L4 | Low | rules | P4 | defer-phase6 | `T-AUD-L4` jinx status | Matrix and source notes match the seven verified behaviors |
| L5 | Low | rules | P4 | defer-phase6 | `T-AUD-L5` Dreamer/Sage pair storage | The stale "not stored" sentence is corrected |

Coverage drift recorded by the audit (TB-SLAYER-01, TB-VIRGIN-01,
TB-SOLDIER-01, TB-DRUNK-01, TB-SAINT-01, BMR-FOOL-01, BMR-MINSTREL-01,
BMR-PUKKA-07, BMR-GOON-01, BMR-LUNATIC-01, BMR-SHABALOTH-01,
BMR-ASSASSIN-01, BMR-MASTERMIND-01, BMR-GODFATHER-01, SNV-SEAMSTRESS-01,
SNV-JUGGLER-01, SNV-MATHEMATICIAN-01, SNV-ORACLE-01, SNV-SNAKECHARMER-01,
SNV-EVILTWIN-02, SNV-NODASHII-01/02) belongs to the owning phase evidence
register, not to this hardening change.

## Independent conformance register (CONF)

| ID | Sev | Owner | Pri | Disposition | Regression test | Acceptance criterion |
| --- | --- | --- | --- | --- | --- | --- |
| CONF-01 | Medium | verification | P3 | defer-phase6 | `IC-REG-02` (alias M1) | Expected outcome unchanged; case stays a confirmed divergence until M1 is fixed |
| CONF-02 | Medium | owner | P3 | owner-decision | `IC-DR-11` (alias M15) | CONF published it as confirmed; AUDIT classifies the same behavior as ambiguous M15. It stays pending the owner's pinned-source decision and is not counted as a confirmed defect here. |
| CONF-03 | Medium | verification | P3 | defer-phase6 | `IC-DS-06` Mastermind extra day | The extra day continues; corpus expectation stays pinned |
| CONF-04 | Medium | verification | P3 | defer-phase6 | `IC-DS-07` Mastermind extra day | Same as CONF-03; the two cases are not merged |
| CONF-05 | Medium | verification | P3 | defer-phase6 | `IC-CH-BARB-01` Barber swap | The step accepts the two-target swap; expected outcome stays pinned |
| CONF-06 | Medium | verification | P3 | defer-phase6 | `IC-CH-MATH-01` (alias M12) | The seeded abnormal event reports 1; expected outcome stays pinned |
| CONF-CLASS | Info | verification | P2 | verify-5h | `fixtures/independent-conformance/run` | Published: 12 files, 145 cases, 217 steps, 95 rule ids, 72 roles; 62 pass, 6 confirmed, 13 unsupported, 8 ambiguous, 56 blocked. The 8 ambiguous stay separate from confirmed divergences. No case counts as a pass and no expected outcome is edited. |

## Phase 6 architecture risks (ROLE, deferred)

The Phase 4 effect graph, cascade, invariant checker and ruleset registry are
frozen inputs. Phase 6 may add typed fields and arms; it does not rebuild them.

| ID | Sev | Owner | Pri | Disposition | Regression test | Acceptance criterion |
| --- | --- | --- | --- | --- | --- | --- |
| ROLE-R1 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R1` engine-branch roles | Eight BMR/S&V roles move to typed capabilities before the Rust wave |
| ROLE-R2 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R2` effect parity | Poison/drunk, cycles, lifetime and cascade stay equal; deferred kinds are the residual risk |
| ROLE-R3 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R3` historical replay | 15 identities and predicates stay; application is completed by the owning phase |
| ROLE-R4 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R4` host choice | 17 host-choice rows have option/reason and negative tests |
| ROLE-R5 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R5` privacy | Lunatic, Evil Twin, Zombuul and bluffs pass projection tests |
| ROLE-R6 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R6` determinism | Seed, id and event order receive role-level vectors |
| ROLE-R7 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R7` wake requeue | One requeue algorithm; passed-slot tests |
| ROLE-R8 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R8` jinxes | Seven behavior tests, not registry entries only |
| ROLE-R9 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R9` performance | Per-wave measurement; static dispatch |
| ROLE-R10 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R10` state shape | Lossless state; typed views are read-only |
| ROLE-R11 | Medium | verification | P3 | defer-phase6 | `T-ROLE-R11` evidence separation | A and B evidence stay separate; no oracle fallacy |
| ROLE-R12 | Medium | integration | P3 | defer-phase6 | `T-ROLE-R12` interface freeze | Boundaries reconciled against the merged Phase 5 interfaces at `e8b2209`; no shared-file edit before that |
| ROLE-R13 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R13` snapshots | Event-time snapshots are written at the event and read-only afterward |
| ROLE-R14 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R14` once-per-game reset | Keyed ledgers and pinned tests after swap/resurrection |
| ROLE-R15 | Low | integration | P4 | no-action | `T-ROLE-R15` branch policy | Phase 5 is merged; Phase 6 integrates from merged dev, not the unmerged branch |
| ROLE-R16 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R16` team catalog | Lunatic, Tinker and Moonchild are Outsiders; a Rust catalog test asserts the pinned roster |
| ROLE-R17 | Medium | rules | P3 | defer-phase6 | `T-ROLE-R17` Pukka gate | The whole Pukka family is rejected until the resolver lands |
| ROLE-R18 | Medium | verification | P3 | defer-phase6 | `T-ROLE-R18` approved divergence | An approved divergence has an oracle-version record; no silent re-baseline |

## WASM integration gates (WASM Design, deferred)

| ID | Sev | Owner | Pri | Disposition | Regression test | Acceptance criterion |
| --- | --- | --- | --- | --- | --- | --- |
| WD-01 | High | integration | P3 | defer-phase7-8 | `T-WD-01` selection gate | `pg.engine=wasm` is the production default after the owner-approved cutover (`docs/adr/0006` Amendment 3, `docs/audits/engine-hardening/acceptance-phase7-9.md`); an unknown or failed selection throws with no silent fallback |
| WD-02 | High | integration | P3 | defer-phase7-8 | `T-WD-02` compatibility manifest | 47/47 commands, 72/72 roles, 172/172 rules, 15/15 rulesets, saves and projections complete before selection |
| WD-03 | Medium | integration | P3 | defer-phase7-8 | `T-WD-03` TS-only network capture | TS-only mode requests zero engine assets; WASM is fetched and cached only on selection |
| WD-04 | Medium | integration | P3 | defer-phase7-8 | `T-WD-04` loader lifecycle | Timeout, abort, late resolve and double install cannot create a store or install an engine |
| WD-05 | Medium | integration | P3 | defer-phase7-8 | `T-WD-05` full transaction equality | State, journal, applied, log, corrections, result and events compare; canonical state alone is insufficient |
| WD-06 | Medium | integration | P3 | defer-phase7-8 | `T-WD-06` diagnostics reuse | One safe-difference implementation; no state, name, role, note or dynamic key in output |

## Test plan index

| Test ID | Intended location |
| --- | --- |
| T-REPLAY-01, T-REPLAY-02 | `scripts/engine-hardening/replay.test.ts`, `benchmarks/engine-migration/` |
| T-LIMIT-01, T-LIMIT-02, T-LIMIT-03 | `scripts/engine-hardening/limits.test.ts`, `crates/grimoria-domain/src/command.rs` |
| T-PROTO-01, T-PROTO-02, T-PROTO-03 | `scripts/engine-hardening/prototype-keys.test.ts`, `scripts/wire-differential.test.ts` |
| T-JOURNAL-01..04, T-IMPORT-01, T-LEGACY-01 | `scripts/engine-hardening/journal-integrity.test.ts`, `fixtures/persistence/` |
| T-LEDGER-01, T-RULESET-01, T-SURFACE-03 | `scripts/engine-hardening/persistence.test.ts`, `fixtures/persistence/` |
| T-UTF16-01, T-STORE-01 | `scripts/wire-differential.test.ts`, `src/entry/store.test.ts` |
| T-SURFACE-01, T-SURFACE-02, T-CYCLE-01 | `scripts/engine-hardening/validator.test.ts`, `crates/grimoria-wasm/src/lib.rs` |
| T-EFFECT-01, T-CASCADE-01 | `benchmarks/engine-migration/`, `crates/grimoria-domain/src/effects.rs` |
| T-PRIVACY-01, T-PRIVACY-02 | `scripts/engine-hardening/privacy.test.ts`, `scripts/set-notes-diagnostics.test.ts` |
| T-BENCH-01..08 | `benchmarks/engine-migration/run-all.ts`, `docs/audits/engine-hardening/baseline.md` |
| T-WIN-01, T-WIN-02 | `scripts/wire-contract.test.ts`, `scripts/wire-differential.test.ts`, `scripts/archive-index.test.ts` |
| T-WASM-01 | wasm32 release job and the existing parity harnesses |
| T-REGISTER | `scripts/engine-hardening-register.ts`, `scripts/engine-hardening-register.test.ts` |
| T-SUPPLY-01 | `.github/workflows/ci.yml`, `scripts/check-cargo-graph.ts` |
| T-AUD-* | Owning phase tests; the audit probe is the reproduction, not a pass |
| T-ROLE-* | Phase 6 tests |
| T-WD-* | Phase 7/8 tests |

## Verification infrastructure (handoff maintenance items)

| ID | Sev | Owner | Pri | Disposition | Regression test | Acceptance criterion |
| --- | --- | --- | --- | --- | --- | --- |
| PGAME-M1 | Medium | verification | P1 | fix-5h | `T-WIN-01` wire contract and differential on Windows | Paths use `fileURLToPath(new URL("..", import.meta.url))`; `wire-contract` and `wire-differential` pass on this host without a duplicated drive prefix |
| PGAME-M2 | Low | verification | P2 | verify-5h | `T-WIN-02` archive symlink test | The symlink case runs in Linux CI; a Windows run that cannot create a symlink reports not run, never a pass |
| PGAME-M3 | Medium | verification | P1 | fix-5h | `T-WASM-01` release wasm32 parity | All persistence, wire, kernel and effect parity checks run against a `--release` wasm32 build before cutover; debug evidence stays labelled debug |

## CONF classification reconciliation

The original CONF package and the effective owner-review classification are
recorded separately. They are not merged.

| Classification source | Pass | Confirmed | Unsupported | Ambiguous | Blocked |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original CONF publication | 62 | 6 | 13 | 8 | 56 |
| Effective owner review | 62 | 5 | 13 | 8 | 56 |

The original six confirmed cases include `IC-DR-11` (alias M15). Effective
owner review keeps `IC-DR-11`/M15 pending the owner's pinned-source decision, so
the effective confirmed count is five plus one owner-decision row. The published
file count, case count and expected outcomes are unchanged.

## Slice 1 evidence (2026-12-01)

Scope: shared command kernel correctness only. No Slice 2, performance,
historical-save rejection, Phase 6 or production WASM change.

**Addressed findings:** N-03, N-04, N-05.

- **RED:** the WASM Audit measured `cyclic_impaired=false` and
  `soldier_safe=true` on the cyclic fixture; direct queries resolved the effect
  graph two or three times; `effect_graph` returned a graph for a deferred
  state instead of failing closed. The old `prepare` and `prepare_envelope`
  duplicated the envelope stages. Direct queries also reached graph construction
  with missing or duplicate effect identities, and `EffectRecord::from_value`
  substituted `"undefined"`.
- **GREEN:** `prepare` and `prepare_envelope` are two explicit policies over one
  implementation; structural, unsupported-semantics and invariant stages are
  separate; execution queries validate effect record shape and identity, resolve
  one graph and fail closed on a cycle; validate, preview, apply and replay check
  the cycle before stored-id idempotency or conflict; diagnostics remain
  read-only.
- **Existing coverage retained:** `prepare_policies_keep_their_own_order`,
  `set_notes_apply_keeps_payload_first`,
  `non_set_notes_apply_keeps_envelope_first`,
  `validate_keeps_conflict_before_payload_validation`,
  `diagnostic_inspection_separates_unsupported_execution_state`,
  `replay_preserves_each_commands_pre_state_seed`,
  `cyclic_effect_state_rejects_without_mutation`; WASM
  `execution_queries_reject_unsupported_state`,
  `queries_accept_a_structurally_valid_snapshot_without_catalog_invariants`,
  `diagnostics_still_inspect_unsupported_state`,
  `cyclic_execution_queries_fail_closed`,
  `rejected_apply_leaves_the_wire_state_unchanged`.
- **New assertions:** native
  `cyclic_state_rejects_stored_and_conflicting_commands_before_idempotency`,
  `a_command_that_would_clear_a_cycle_is_rejected_before_it_runs`,
  `diagnostics_still_inspect_a_cyclic_state`,
  `cyclic_replay_base_rejects_without_mutation`,
  `malformed_effect_identities_reject_queries_and_execution`,
  `effect_identity_validation_preserves_wtf16`,
  `effect_records_require_a_non_empty_string_identity`; WASM
  `malformed_effect_identities_reject_every_execution_query`,
  `cyclic_stored_commands_fail_closed_before_idempotency_and_conflict`,
  `diagnostics_still_inspect_cyclic_state`, plus the extended
  `cyclic_execution_queries_fail_closed` query matrix.
- **Atomicity coverage:** the generic kernel path covers every registered
  command through `run_draft`; explicit rejection and choice assertions cover
  the test command specs and `setNotes`. Exact post-state equality in the
  differential suites covers the `setNotes` cases and the TB envelope probes
  built on the `startGame` base. Not covered by this evidence: per-command
  rejection and choice fixtures for the remaining TB commands, and
  role-specific Storyteller-choice outcomes absent from the fixtures. Expanding
  that matrix belongs to the verification workstream; Slice 1 does not mark
  every registered command or choice outcome as proved.
- **Gate update:** `scripts/effects-differential.ts` now expects the approved
  `CYCLIC_EFFECT_DEPENDENCY` error for cyclic execution queries instead of the
  legacy false/null values. The check count is unchanged.
- **Commands:** `cargo test -p grimoria-domain` 99 passed;
  `cargo test --workspace --locked` 130 passed;
  `cargo test -p grimoria-wasm --target wasm32-unknown-unknown` 12 passed
  (8 command, 4 wire);
  `node scripts/effects-differential.ts` 9,366 checks passed;
  `node scripts/rust-kernel-mutation.ts` 25/25 killed;
  `cargo clippy --workspace --all-targets -- -D warnings` clean;
  `cargo fmt --all --check` clean.
- **Local differentials:** Slice 2 fixed PGAME-M1; `set-notes-differential`
  and `kernel-parity` now pass locally (52 and 120 checks).
- **Deferred:** F-02, F-06, F-07, F-08, R1, R2 and R7 moved to Slice 2. The
  18-entry journal failure was fixed in Slice 2 without rewriting the fixture.

## Slice 2 evidence (2026-12-01)

Scope: persistence and security only. No Slice 3 performance work, edition
migration or production cutover.

**Released-save corpus:** eight committed saves with exact git blob and release
provenance in `fixtures/persistence/released-saves.json`. Three are TB saves the
Rust slice replays; four BMR and one S&V save are recorded as out of scope, not
as Rust passes. Seven of the 15 ruleset identities have a committed released
save; eight are identity vectors without one. All 15 prepare and replay under
the shared kernel. The committed 18-entry journal replays unchanged.

**Historical divergences corrected:**

- `claimSeat` accepts the historical payload without `name` and keeps the
  existing player name.
- The passive Scarlet Woman no longer creates a phantom night step.
- The versioned demon-change step is appended for the historical night
  succession.
- An absent `jugglers` ledger remains absent through `setRoster`; adding an
  empty ledger changed the canonical pre-command state and every later seeded
  id.
- `skipStep` records the supplied `reason` as `note.skipped` with `noteVars`
  and clears the Mathematician's abnormal list.
- A sober zero answer keeps the minimal `{ kind, zero, text }` record rather
  than the impaired-answer shape.
- The three committed TB saves replay to the same canonical gameplay state,
  journal entry order and ledger identity envelope; `applied` may normalize the
  legacy fingerprint field to the current identity hash, as the TypeScript
  engine also does.

**Finding-to-test trace:**

| Finding | Evidence |
| --- | --- |
| F-02 | `persistence::applied_ledger_boundary_rejects_without_pruning`, `persistence::successful_response_parses_under_the_same_limits`, `persistence::final_state_limit_rejects_after_ledger_and_journal_append` |
| F-03 | `persistence::kernel_exports_reject_extreme_parameters`, WASM `kernel_exports_reject_extreme_parameters` |
| F-04 | `persistence::prototype_named_command_ids_are_own_data`, WASM `prototype_named_command_ids_are_own_ledger_data`, `create-game-store.test.ts::an imported own __proto__ key stays data and never changes the prototype`, `create-game-store.test.ts::replaceState keeps an own __proto__ key as data` |
| F-05 | `commands.test.ts::prototype-named command ids are own ledger data` |
| F-06 | `persistence::malformed_journal_records_reject_atomically` |
| F-07 | `persistence::ledger_keys_are_required_and_consistent` |
| F-08 | `persistence::a_malformed_journal_entry_rejects_the_whole_journal_and_the_later_command`, `persistence::malformed_journal_records_reject_atomically` |
| F-09 | `persistence::aggregate_request_limit_rejects_before_parsing` |
| F-12 | `persistence::diagnostics_do_not_expose_notes_roles_or_names` |
| N-04 | `persistence::unsupported_graph_identity_cannot_reuse_a_stored_command` |
| R1 | `persistence::ledger_keys_are_required_and_consistent` |
| R2 | `persistence::malformed_journal_records_reject_atomically` |
| R3 | `create-game-store.test.ts::a corrupt v3 save falls through to v2 and both originals remain` |
| R4 | `create-game-store.test.ts::an imported own __proto__ key stays data and never changes the prototype`, `create-game-store.test.ts::replaceState keeps an own __proto__ key as data` — own data, not rejection, per the authorized F-04 policy |
| R5 | `persistence::all_fifteen_ruleset_versions_prepare_and_replay`, `persistence-corpus.test.ts::the corpus covers all fifteen accepted ruleset identities` |
| R6 | `persistence-corpus.test.ts::every committed released save replays to its canonical state` |
| R7 | `persistence-corpus.test.ts::every committed released save replays to its canonical state` |
| R8 | `create-game-store.test.ts::an import whose journal does not reproduce its state is rejected`, `create-game-store.test.ts::an import whose journal has entries but no base is rejected` |
| R9 | `scripts/wire-differential.test.ts`, `scripts/wire-contract.test.ts` (existing) |
| R10 | `create-game-store.test.ts` write/rollback suite (existing) |
| PGAME-M1 | `scripts/set-notes-differential.ts`, `scripts/kernel-parity.ts`, `scripts/wire-wasm-parity.ts` use `fileURLToPath` |

**Unsupported and deferred:**

- Rust replay of four BMR and one S&V released save is out of scope; the TS
  corpus still replays them.
- Eight ruleset identities have no committed released save; they are identity
  vectors, not released-save evidence.
- R9 and R10 remain verification rows; no behaviour changed.
- No stricter released-save rejection is activated. The corpus found no
  released record without a fingerprint or identity.

**Commands:** `cargo test --workspace --locked` 146 passed;
`cargo test -p grimoria-domain --test persistence` 14 passed;
`cargo test -p grimoria-wasm --target wasm32-unknown-unknown` not run on this
host (no WASM runner); CI runs it;
`node --test src/core/engine/persistence-corpus.test.ts` 4 passed;
`npm test` 1,675 passed;
`scripts/set-notes-differential.ts` 52 checks;
`scripts/kernel-parity.ts` 120 checks;
`scripts/effects-differential.ts` 9,366 checks;
`scripts/rust-kernel-mutation.ts` 29/29 killed;
`cargo clippy --workspace --all-targets -- -D warnings` clean;
`cargo fmt --all --check` clean.

## Slice 2 review corrections (2026-12-02)

An independent read-only review rejected Slice 2 with three blocking findings.
All three are corrected on this branch; Slice 1 corrections were accepted.

1. **R8 import bypass (blocking).** The first correction ran only inside the
   store's `importGame`, so the import command and the startup load path still
   adopted a hand-edited state. The check now lives in `journalIntegrity`
   (`src/core/engine/import-integrity.ts`) and runs at every adoption boundary:
   the store import, the store load and fallback path (`parseSaved`) and the
   `importGame` command. A journal with entries and no base is rejected, and a
   journal that does not reproduce the state is rejected; a fresh game with
   `base: null, entries: []` still imports. Tests:
   `an import whose journal does not reproduce its state is rejected`,
   `an import whose journal has entries but no base is rejected`,
   `the import command rejects a non-reproducing journal`, and the load matrix
   cases for entries without a base and for a non-reproducing journal. The
   `sv-15-vortox` browser scenario now imports with `journal: {base: null,
   entries: []}` because it removes the last day from the export, which breaks
   reproduction by construction; the import command rebases the journal. The
   probed rule branch is unchanged.
2. **F-04/R4 prototype keys (blocking).** `placeJournal` and both
   `replaceContents` helpers copied keys with `Reflect.set`/`Object.assign`, so
   an own `__proto__` key became the state's prototype. State copies now use
   `setOwnProperty`, which defines an own data property. An own `__proto__`
   key stays data through import, `replaceState` and export. Tests:
   `create-game-store.test.ts::an imported own __proto__ key stays data and
   never changes the prototype`, `create-game-store.test.ts::replaceState keeps
   an own __proto__ key as data`. The F-04 policy is own data, not rejection,
   because no released save requires rejection.
3. **F-08 missing asserting test (blocking).** Added
   `persistence::a_malformed_journal_entry_rejects_the_whole_journal_and_the_later_command`
   for `T-JOURNAL-03` `[42, valid]`: the journal is rejected, the state is
   unchanged and the later command is not applied.

Non-blocking review findings and their disposition: the test-only `kernel_*`
exports stay in the `cdylib` because the parity harness calls them and the
clause is not a security boundary (documented, not waived silently); the
`import_save` parse-before-operation order matches the accepted TS contract and
is unchanged; `journal at` is format-checked only for presence, as in TS; R6/R7
named the canonical-state test and are now additionally covered by the Rust
fixture replay plus the CI differentials; the register test-plan index in the
original package named paths that do not exist and is superseded by the table
above.

**Commands:** `node --test src/application/store/create-game-store.test.ts` 82
passed; `cargo test -p grimoria-domain --test persistence` 15 passed;
`npm run typecheck`, `npm run lint` and `npm run format:check` clean.

## Second review corrections (2026-12-02)

The Slice 2-3 independent review accepted the Slice 3 code, F-04/R4 and F-08,
and rejected the R8 correction as scoped to the store API only. The correction
is now at the shared boundary (item 1 above). Remaining findings:

- N-1 accepted, not fixed: keeping an own `__proto__` key in `canonicalize`
  broke TypeScript/Rust legacy-canonical and fingerprint parity, so the
  historical drop is retained. A hand-added `__proto__` stays inert and is not
  detected by the journal-reproduction comparison; no rule reads it. Cross-engine
  identity parity takes precedence over detecting inert data.
- N-2 corrected: this register's Slice 3 budget verdict names the full failing
  set, not only `BENCH-04`.
- N-3 accepted: the response node-limit diagnostic may name a subtree count;
  accept/reject decisions are identical.
- N-4 clarified: `Value::check_limits` checks the structural limits; byte size
  is checked separately by the callers.
- N-5 fixed: the register and plan status headers are current.
- N-6 accepted: no explicit effect-count cap is added; the 6 MB draft, 8 MB
  final-state and 1,000,000-node wire limits are the enforced bounds.

## Slice 3 evidence (2026-12-02)

Scope: replay, effect graph and cascade only. No ruleset, wire, storage or
projection change.

**Implementation:**

- Replay keeps one mutable draft, indexes known command ids once and skips the
  linear ledger scan for a fresh id. A duplicate id still goes through the
  stored-command contract.
- Applied-ledger and journal records mutate the draft in place instead of
  cloning the growing collections per command. The base snapshot is cloned only
  when the journal base is missing.
- The final state and response limit checks no longer reparse serialized JSON.
  `Value::check_limits` walks the value with the same depth, node and
  collection order as the parser; it returns the node count and maximum depth
  the response check composes. The two response checks no longer clone the
  state into a synthetic envelope.
- The effect graph resolves the player index once per graph instead of once per
  probe and per creation check. `topological` builds one target-to-sources
  index instead of scanning the list per effect.
- `order_cascade` uses a binary heap with precomputed collation keys, and
  removes a settled node from its successor map instead of cloning the set. No
  `sort_by`, no `remove(0)` and no per-comparison allocation remain on the
  cascade path.

**Measured, Windows x64, native parsed values, one run per row:** the same
committed-shape synthetic `setNotes` journal, base `createGame(7)`, 1,000 input
entries.

| Workload | Before (this branch's parent) | After | Result |
| --- | ---: | ---: | --- |
| replay 1,000 (single run) | 8,355 ms | 4,356 ms | 1.92x faster; budget 1,200 ms still **FAIL** |
| replay 1,000 (back-to-back p95, loaded host) | 14,296 ms | 7,126 ms | 2.01x faster |
| effect chain 500 p95 | 20.42 ms | 11.62 ms | 1.76x faster |
| effect chain 1,000 p95 | not measured | 29.97 ms | first measurement |
| cascade 1,000-item chain | `sort_by`/`remove(0)` | heap | order regression test passes |

The recorded ADR baseline (2.97 s native, 2.13 s WASM) used a state file with a
different timestamp width, so it is not the comparison row. The comparison uses
the parent binary and the same input file.

**Replay working ledger (owner-approved, 2026-12-02):** replay keeps the applied
ledger and journal entries in an internal accumulator beside a lean gameplay
state, and materializes the external `Value` once at the end. Serialized length,
node count, depth and largest collection are accumulated per record, so every
intermediate and final limit decision matches the assembled state. The composed
length subtracts the state's actual applied and journal serialized lengths, so
an imported ledger counts once, and a reset replaces the lean journal with the
reset journal before the next command. A reset command's pre-commit draft check
measures the replaced draft alone, matching the per-command path that discards
the old ledger. A `resetHistory` command adopts the candidate state's applied
ledger before recording its own entry, exactly like the per-command path: a
colliding reset id replaces the adopted slot, and a later entry reusing a base
applied id that the reset dropped applies fresh. `newGame` and `importGame`
replay regressions assert the resulting `state.applied` and
`journal.base.applied` for all three cases, plus a reset over an 8,500-record
ledger.

| Workload | Before the split | After the split | Result |
| --- | ---: | ---: | --- |
| replay 1,000 (median / p95) | 4,940 / 5,037 ms | 346 / 359 ms | 14.3x; budget 1,200 ms **PASS** |
| replay 10,000 | did not complete in 600 s | 4,092 ms | near-linear |
| final state bytes | 209,983 | 209,983 | identical |
| journal / applied entries | 1 / 1,000 | 1 / 1,000 | identical |

The 10,000-entry row is reported for shape only; ADR 0006 has no budget for it
(`BENCH-07`). No budget value changed.

**Budget verdict (WASM measured locally, 2026-12-02):** `wasm-bindgen` 0.2.130
is installed, so the WASM rows were measured with
`benchmarks/engine-migration/measure.ts --wasm-only` and `adr.ts`. These rows
remain explicit blockers; no budget value was relaxed:

| Row | Measured | Budget | Status |
| --- | ---: | ---: | --- |
| BENCH-01 apply p95 | 5.668 ms WASM; 4.856 ms native; 3.976 ms TS | 1.50 ms | FAIL |
| BENCH-02 preview p95 | 0.347 ms WASM; 0.408 ms TS | 0.15 ms | FAIL |
| BENCH-03 idempotent reuse p95 | 0.597 ms WASM; 0.004 ms TS | 0.02 ms | FAIL |
| BENCH-04 replay 1,000 p95 | 263 ms WASM; 282 ms native | 1,200 ms | **PASS** |
| BENCH-05 legacy 18-entry journal | 14.19 ms WASM; 14.57 ms native; 6.78 ms TS | 6.0 ms | FAIL |
| BENCH-06 allocated WASM linear memory | 6.16 MB after the 1,000-entry replay | 16 MB | **PASS** |
| BENCH-07 replay 10,000 | 3,143 ms; 0.314 ms/entry; shape parity | no budget | reported |

The apply row uses the ADR workload state (112,695 bytes, 501 applied records);
the boundary round-trip dominates it. The legacy 18-entry journal replays
(`ok:true`, 18 applied records) but exceeds the budget in both engines; the TS
oracle is 6.78 ms.

**Remediation status:** `BENCH-04` and `BENCH-06` are met. `BENCH-01`-`BENCH-03`
share one blocker: each call validates, clones and serializes the full state. A
per-session cache keyed by the serialized state can remove the repeated
validation and cycle pass; the full-state response needs an ADR decision (state
handle or diff) before apply can meet 1.50 ms. `BENCH-05` needs the per-command
effect-graph cost cut; it is 2.4x over budget on a real 18-entry journal. A
prefix profile shows the cost is per command, not the replay ledger: `bagUpdate`
1.12 ms total, `claimSeat` increments 0.31-0.79 ms, `completeNightStep`
increments 0.47-2.06 ms, final 18-entry median 15.16 ms. No budget is relaxed
and no failing row is counted as passed. The 10,000-entry replay allocates
52.8 MB of WASM linear memory; it is reported under `BENCH-07` and is neither a
`BENCH-06` pass nor a fail.

**Commands:** `cargo test --workspace --locked` 159 passed (111 domain, 27
wire, 15 persistence, 6 conformance and wasm); `cargo clippy --workspace
--all-targets -- -D warnings` clean;
`cargo fmt --all --check` clean;
`node benchmarks/engine-migration/measure.ts --wasm-only --skip-large --wasm
<bindings> --native <engine-native-bench>` for apply, preview, replay and
memory; `node benchmarks/engine-migration/adr.ts --wasm <bindings> --native
<engine-native-bench>` for idempotent reuse and the legacy journal.

**Unsupported and deferred:** the browser startup rows and the retained JS-heap
row are unverified on this host; `node --expose-gc` is not the default. The
10,000-entry row is measured; its 52.8 MB WASM allocation is reported under
`BENCH-07`.

## Handle path evidence (native, 2026-12-02)

The session handle removes the full-state boundary round-trip. Measured on the
112,492-byte ADR workload (500 applied records) with `engine-native-bench`
`--op handle-*`, native parsed values, 300 iterations / 20 warm-up:

| Row | Stateless native | Handle native | Budget |
| --- | ---: | ---: | ---: |
| apply p95 | 4.856 ms | 0.710 ms | 1.50 ms **PASS** |
| preview p95 | 3.942 ms | 0.498 ms | 0.15 ms fail |
| idempotent reuse p95 | 0.128 ms | 0.138 ms | 0.02 ms fail |

The handle path meets the apply budget natively; preview and idempotent reuse
remain domain fast-path blockers. WASM handle rows (same workload, 1,000 samples, 100 warm-up, command JSON
precomputed outside the timed region, after the review fixes): apply p95
0.540 ms (budget 1.50, pass), preview p95 0.192 ms (0.15, fail; median 0.091),
idempotent reuse p95 0.0206 ms (0.02, fail; median 0.0116). The p95 tail is the
JS boundary response parse and minor GC; the Rust operation itself is under
budget. The preview and idempotent p95 rows remained above the original targets and
blocked the handle fast-path claim before the owner authorization below. Profiling rejects the JS-parse hypothesis: `JSON.parse`
of the 639-byte preview response costs 0.0011 ms while the preview call costs
0.069 ms without parsing; `Wtf16::to_utf8`, dlmalloc, the JSON writer and Vec
growth dominate. The transport is not the bottleneck. See ADR 0006 amendment 1
for the evidence and the options.

Revised release budgets (owner-authorized 2026-12-02, ADR 0006 Amendment 2):
apply p95 <= 1.50 ms, preview p95 <= 0.25 ms, idempotent reuse p95 <= 0.03 ms.
The original 0.15 ms and 0.02 ms targets remain non-blocking objectives. Every
historical row above keeps its original verdict. The final gate run
(`node benchmarks/engine-migration/measure.ts --wasm benchmarks/engine-migration/work/wasm-node/grimoria_wasm.js --wasm-only --command handle --iterations 1000 --warmup 100`,
Win64 x64, Node v26.13.0) gives medians apply 0.203 ms, preview 0.067 ms,
idempotent 0.0095 ms and p95 apply 0.278 ms, preview 0.090 ms, idempotent
0.0124 ms. All three pass the revised budgets. The p95 spread across runs
(0.090-0.192 ms preview) is host scheduling and GC.

Two independent reviews found blocking defects; the second review found that
the first fixes for validation and export were not effective. All are now fixed.
Validation runs on the opened original state, so malformed applied/journal
containers (`applied: []`, `journal: "x"`, non-array entries) reject as
`unsupported-state` like the stateless path. Export returns the opened original
byte-for-byte until the first commit, including states without a journal.
Reset commits normalize the lean and the first non-reset commit creates the
journal base; a rejected first commit restores the base. Preview and validate of
reset-history commands use the plain state-size rule. A rejected reset preserves
the known-id set, and an undone applied replace removes the id it inserted. Open
parse errors keep their category and the per-call aggregate request limit is
enforced. Regression tests cover export parity, malformed containers on apply, preview
and validate, the final-state limit rollback and the aggregate limit. The
rejected-reset known set and the reset preview rule are code-verified only. The
independent review confirmed all four blocking defects resolved with no
remaining blocking defect. Open: the handle budget rows run on the same
fresh-game workload as the stateless rows; a TS-glue differential script does
not exist, so the Rust wasm tests are the differential evidence.

## Disposition summary

| Disposition | Count | Meaning |
| --- | ---: | --- |
| fix-5h | 30 | Corrected or bounded in this change |
| verify-5h | 5 | Proven by an existing or new gate, no behaviour change |
| owner-decision | 5 | N-03, H4, M13, M15 and CONF-02 |
| defer-phase5 | 3 | H3, M1 and M11; TB remediation #217 |
| defer-phase6 | 42 | AUDIT, CONF and ROLE gameplay/architecture work |
| defer-phase7-8 | 8 | Projection, supply chain and WASM integration gates |
| no-action | 2 | BENCH-08 and ROLE-R15 |
| **Total** | **95** | Every finding row in this register |
