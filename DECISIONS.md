# DECISIONS.md

AGENTS.md is authoritative. If this file conflicts with it, AGENTS.md wins and this file is corrected in the same pull request.

## Purpose

This file records why a delivery-process choice was made and what it costs. It is never normative. Rules live in `AGENTS.md`; architecture decisions live in `docs/adr/`.

## Format

Each entry is a dated heading followed by exactly four bullets: `Date`, `Decision`, `Reason` and `Consequence`. Append new entries at the bottom. Do not rewrite an old entry; correct a later one with a new entry that supersedes it.

## 2026-11-23 - One model for every role

- Date: 2026-11-23
- Decision: All five roles run Command Code / DeepSeek V4.1 Flash.
- Reason: Issue #478 forbids a second provider; one model keeps cost and setup reproducible.
- Consequence: Role independence is procedural, not model-diverse. A shared blind spot is possible and must be caught by explicit checks.

## 2026-11-23 - Fixed split between the three documents

- Date: 2026-11-23
- Decision: `AGENTS.md` binds, `TEAM.md` assigns, `DECISIONS.md` records why.
- Reason: `AGENTS.md` already holds rules, commands and architecture; copying them drifts.
- Consequence: `TEAM.md` defines no command and keeps no architecture inventory. A conflict resolves to `AGENTS.md`.

## 2026-11-23 - Handoff order and one writer per worktree

- Date: 2026-11-23
- Decision: Work passes Orchestrator, Architect, Developer, QA, Reviewer, then a fix loop of at most three rounds through the Developer. One worktree per issue.
- Reason: One model and one worktree make concurrent writing unsafe and unverifiable.
- Consequence: Review and QA add latency but keep one diff and one HEAD for evidence.

## 2026-11-23 - Owner approval before any merge

- Date: 2026-11-23
- Decision: The Orchestrator reports green CI and waits. No auto-merge. `main` merges only on the owner's `merge PR #N`.
- Reason: The team keeps a human merge gate; for `main` it mirrors the owner's `merge PR #N` rule.
- Consequence: This team's self-imposed owner gate is stricter than the `AGENTS.md` permission to squash-merge a green `dev` PR; `AGENTS.md` itself is unchanged. Merges wait for a human message.

## 2026-11-23 - Commands are borrowed, not defined

- Date: 2026-11-23
- Decision: `TEAM.md` only assigns the `AGENTS.md` "Commands" block to roles.
- Reason: Duplicate command lists drift.
- Consequence: A new command goes into `AGENTS.md` first, and `TEAM.md` follows in the same PR.

## 2026-11-23 - Process decisions stay out of ADRs

- Date: 2026-11-23
- Decision: Architecture stays in `docs/adr/`; process and team choices go here.
- Reason: ADRs are contract-level and reviewed with engine changes.
- Consequence: A process decision that changes architecture also needs an ADR.

## 2026-11-23 - This change skips the OpenSpec change

- Date: 2026-11-23
- Decision: Issue #478 ships as a documentation-only change with no OpenSpec change.
- Reason: `AGENTS.md` Workflow step 1 permits it while the PR still names the issue.
- Consequence: The PR carries both issue lines, runs `node scripts/openspec-check.ts` and `openspec validate --changes --strict`, and changes no spec.

## 2026-11-28 - One instruction file and ADR-only architecture records

- Date: 2026-11-28
- Decision: remove `TEAM.md` and `docs/workflow.md`; the unique delivery rules return to `AGENTS.md`, and durable architecture decisions live in `docs/adr/` (`0005-runtime-boundaries.md` replaces `docs/architecture.md`).
- Reason: role tables and a second workflow document duplicated binding rules and drifted; one instruction file with scoped nested guides stays checkable.
- Consequence: no general-purpose process document carries rules; `package.json` is the command source, and the guidance map points every section at its canonical file.

## 2026-12-04 - OpenSpec retired for GitHub and executable evidence

- Date: 2026-12-04
- Decision: retire OpenSpec and its proposal/design/tasks gate. GitHub issues
  and pull requests carry the plan, evidence and review; `check-risk-tier.ts`
  continues to enforce the diff-derived risk, the issue line, the evidence and
  the R2 source/rule/test/RED-GREEN obligations. The OpenSpec archive is frozen
  at tag `openspec-archive-2026-12-04` and removed from the working tree.
- Reason: the mandatory package duplicated issue and test evidence, added a
  second source of truth and delayed delivery. Executable tests, the rule
  registry and the verification gates already protect behavior.
- Consequence: one instruction file without nested duplicates, fewer workflow
  documents, a `Specifications` job that runs the evidence check, and no
  replacement specification framework. Historical documents remain in git
  history and must not be recreated under another directory. R3 no longer binds
  a runtime path to a documentation package: the PR evidence, the verification
  gates and the independent review carry that obligation.

## 2026-12-05 - A loaded journal is undoable when it reproduces the save

- Date: 2026-12-05
- Decision: On load and reload, undo the journal that arrived with the save when replaying it rebuilds the saved state; keep the read-only floor when it does not, and surface a rejected undo or redo in the console banner.
- Reason: The journal and its base are persisted and replayable, so disabling undo after every reload contradicted the recorded history, and a silent rejection left the host without a reason.
- Consequence: A divergent, repaired or migrated journal still keeps undo off with a named reason; the existing canonical reproduction check gates load-time undo, and undo/redo return their outcome to the UI.

## 2026-12-06 - A first-dead Zombuul still counts for the execution threshold

- Date: 2026-12-06
- Decision: Keep the physically living count for the number of votes needed to execute (owner, #573). With four visibly alive players and a first-dead Zombuul, two votes do not qualify and three do. The Zombuul still registers dead for nomination and votes with its one dead vote token.
- Reason: [Zombuul r3263](https://wiki.bloodontheclocktower.com/index.php?title=Zombuul&oldid=3263) establishes the dead registration but does not separately specify this voting threshold; the chosen policy is recorded here and pinned by `BMR-ZOMBUUL-02`.
- Consequence: Existing behavior is preserved, and this decision does not change win conditions or other roles.
