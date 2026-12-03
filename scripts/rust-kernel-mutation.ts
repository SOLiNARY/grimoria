import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

type Mutant = {
  name: string;
  test: string;
  from: string;
  to: string;
  replaceAll?: boolean;
  file?: string;
};

export const MUTANTS: Mutant[] = [
  {
    name: "incorrect fingerprint",
    test: "fingerprint_matches_the_legacy_canonical_bytes",
    from: `        (
            field_key("type"),
            Value::String(Wtf16::from_utf8(spec.name)),
        ),`,
    to: `        (
            field_key("type"),
            Value::String(Wtf16::from_utf8("corrupt")),
        ),`,
    replaceAll: true,
  },
  {
    name: "state mutation on rejection",
    test: "unsupported_state_rejects_without_mutating_the_state",
    from: `    if let Some(notes) = state.get("notes")
        && !matches!(notes, Value::Null | Value::String(_))
    {`,
    to: `    if let Some(notes) = state.get("notes")
        && false
        && !matches!(notes, Value::Null | Value::String(_))
    {`,
  },
  {
    name: "broken idempotency",
    test: "duplicate_commands_are_idempotent_and_do_not_duplicate_journal_entries",
    from: "if let Some(stored) = stored_command(state, &prepared.id) {",
    to: "if let Some(stored) = None::<Stored> {",
    replaceAll: true,
  },
  {
    name: "journal corruption",
    test: "duplicate_commands_are_idempotent_and_do_not_duplicate_journal_entries",
    from: `        ("type", string(prepared.type_name)),
        ("payload", prepared.payload.clone()),`,
    to: `        ("type", string("corrupt")),
        ("payload", prepared.payload.clone()),`,
  },
  {
    name: "non-deterministic replay",
    test: "journal_replay_is_deterministic_and_preserves_events",
    from: `    *state = current;
    response`,
    to: `    static REPLAY_INJECTION: std::sync::atomic::AtomicUsize =
        std::sync::atomic::AtomicUsize::new(0);
    let injected = REPLAY_INJECTION.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    current.set("kernelMutation", Value::Number(injected as f64));
    *state = current;
    response`,
  },
  {
    name: "incorrect event derivation",
    test: "events_come_from_the_isolated_draft",
    from: `("type", string("notes.changed")),`,
    to: `("type", string("notes.updated")),`,
  },
  {
    name: "effect suspension bypass",
    test: "effects::tests::a_later_poison_suspends_an_earlier_effect",
    file: "crates/grimoria-domain/src/effects.rs",
    from: `        if impaired.contains(&source_id) && !on_death_drunk && !effect.permanent {
            continue;
        }`,
    to: `        if impaired.contains(&source_id) && !on_death_drunk && !effect.permanent {
            // mutation: keep the suspended effect active
        }`,
  },
  {
    name: "permanent effect suspension",
    test: "effects::tests::a_permanent_effect_ignores_source_impairment",
    file: "crates/grimoria-domain/src/effects.rs",
    from: `    if effect.permanent {
        return true;
    }`,
    to: `    if effect.permanent {
        return false;
    }`,
  },
  {
    name: "cascade priority inversion",
    test: "effects::tests::cascade_order_and_cycle_match_the_shared_priorities",
    file: "crates/grimoria-domain/src/effects.rs",
    from: `            Self::Death => 10,`,
    to: `            Self::Death => 70,`,
  },
  {
    name: "missing start excluded from history",
    test: "effects::tests::missing_start_effects_are_earlier_history",
    file: "crates/grimoria-domain/src/effects.rs",
    from: `                    && other
                        .cycle()
                        .is_none_or(|cycle| cycle < effect.cycle().unwrap())`,
    to: `                    && other
                        .cycle()
                        .is_some_and(|cycle| cycle < effect.cycle().unwrap())`,
  },
  {
    name: "disconnected lifecycle",
    test: "command::tests::invalid_drafts_are_rejected_by_the_shared_lifecycle",
    file: "crates/grimoria-domain/src/command.rs",
    from: `    if let Err(failure) = lifecycle(state, &draft) {`,
    to: `    if let Err(failure) = Ok::<(), crate::lifecycle::LifecycleFailure>(()) {`,
  },
  {
    name: "invariant bypass",
    test: "command::tests::invalid_drafts_are_rejected_by_the_shared_lifecycle",
    file: "crates/grimoria-domain/src/lifecycle.rs",
    from: `    let errors = check_invariants(state);`,
    to: `    let errors = Vec::new();`,
  },
  {
    name: "lossy identity collision",
    test: "effects::tests::escaped_and_surrogate_identities_do_not_collide",
    file: "crates/grimoria-domain/src/effects.rs",
    from: `            Some(Value::String(id)) if !id.as_code_units().is_empty() => id.clone(),`,
    to: `            Some(Value::String(_)) => Wtf16::from_utf8("undefined"),`,
  },
  {
    name: "journal base bypass",
    test: "persistence::malformed_journal_records_reject_atomically",
    file: "crates/grimoria-domain/src/command.rs",
    from: `        && !matches!(base, Value::Null | Value::Object(_))`,
    to: `        && false`,
  },
  {
    name: "missing ledger key bypass",
    test: "persistence::ledger_keys_are_required_and_consistent",
    file: "crates/grimoria-domain/src/command.rs",
    from: `    if fingerprint.is_none() && identity.is_none() {`,
    to: `    if false && fingerprint.is_none() && identity.is_none() {`,
  },
  {
    name: "applied ledger boundary bypass",
    test: "persistence::applied_ledger_boundary_rejects_without_pruning",
    file: "crates/grimoria-domain/src/command.rs",
    from: `    if applied >= MAX_APPLIED_ENTRIES {`,
    to: `    if false && applied >= MAX_APPLIED_ENTRIES {`,
  },
  {
    name: "post-mutation state limit bypass",
    test: "persistence::final_state_limit_rejects_after_ledger_and_journal_append",
    file: "crates/grimoria-domain/src/command.rs",
    from: `    if json.len() > MAX_FINAL_STATE_BYTES {`,
    to: `    if json.len() > usize::MAX {`,
  },
  {
    name: "collation weight defect",
    test: "effects::tests::ascii_collation_is_pinned_and_outside_domain_fails_closed",
    file: "crates/grimoria-domain/src/effects.rs",
    from: `    Some(
        ASCII_ORDER
            .iter()
            .position(|candidate| *candidate == character)? as u16,
    )`,
    to: `    Some(0)`,
  },
  {
    name: "soldier protection bypass",
    test: "tb::death::tests::the_soldier_survives_a_demon_attack",
    file: "crates/grimoria-domain/src/tb/death.rs",
    from: `        if soldier_safe(state, target, state_at(state)) {
            return Attack::NoDeath("Солдат не может умереть от Демона.".to_string());
        }`,
    to: `        if false {
            return Attack::NoDeath("Солдат не может умереть от Демона.".to_string());
        }`,
  },
  {
    name: "virgin never triggers",
    test: "tb::day::tests::a_virgin_executes_a_townsfolk_nominator",
    file: "crates/grimoria-domain/src/tb/day.rs",
    from: `let virgin = model::player_role(state, nominee).as_deref() == Some("virgin")`,
    to: `let virgin = model::player_role(state, nominee).as_deref() == Some("saint")`,
  },
  {
    name: "execution threshold floor",
    test: "tb::day::tests::a_nomination_records_the_threshold",
    file: "crates/grimoria-domain/src/tb/day.rs",
    from: `    (living as u32).div_ceil(2)`,
    to: `    (living as u32) / 2 + 1`,
  },
  {
    name: "poison stored as drunk",
    test: "tb::night::tests::the_poisoner_leaves_a_timed_poison",
    file: "crates/grimoria-domain/src/tb/night.rs",
    from: `                        "poison",
                        actor,`,
    to: `                        "drunk",
                        actor,`,
  },
  {
    name: "demon registration lost",
    test: "tb::information::tests::the_fortune_teller_says_yes_for_the_imp",
    file: "crates/grimoria-domain/src/tb/registration.rs",
    from: `        .is_some_and(|character| character.team == Team::Demon)`,
    to: `        .is_some_and(|character| character.team == Team::Minion)`,
  },
  {
    name: "surrogate name lost",
    test: "tb::night::tests::a_role_step_keeps_a_surrogate_name",
    file: "crates/grimoria-domain/src/tb/night.rs",
    from: `            ("kind", text_value("role")),
            ("roleId", text_value(role_id)),
            ("actorId", Value::String(actor.clone())),
            ("actorName", Value::String(actor_name)),`,
    to: `            ("kind", text_value("role")),
            ("roleId", text_value(role_id)),
            ("actorId", Value::String(actor.clone())),
            ("actorName", text_value("")),`,
  },
  {
    name: "phase event renamed",
    test: "tb::events::tests::a_start_game_derives_phase_role_and_step_events",
    file: "crates/grimoria-domain/src/tb/events.rs",
    from: `            "phase.changed",`,
    to: `            "phase.updated",`,
  },
  {
    name: "scarlet threshold raised",
    test: "tb::death::tests::the_scarlet_woman_inherits_when_five_players_were_alive",
    file: "crates/grimoria-domain/src/tb/death.rs",
    from: `        && living_before >= 5`,
    to: `        && living_before >= 99`,
  },
  {
    name: "virgin trigger inverted",
    test: "tb::day::tests::a_virgin_executes_a_townsfolk_nominator",
    file: "crates/grimoria-domain/src/tb/day.rs",
    from: `        && registered_team(state, nominator, registrations) == Some("good")
        && !crate::effects::is_impaired(state, nominee, crate::effects::state_at(state));`,
    to: `        && registered_team(state, nominator, registrations) == Some("evil")
        && !crate::effects::is_impaired(state, nominee, crate::effects::state_at(state));`,
  },
  {
    name: "dead vote token ignored",
    test: "tb::day::tests::a_dead_vote_token_is_spent_only_once",
    file: "crates/grimoria-domain/src/tb/day.rs",
    from: `        if model::boolean(player, "voteToken").unwrap_or(false) {`,
    to: `        if true {`,
  },
  {
    name: "demon attack flag dropped",
    test: "tb::death::tests::a_demon_attack_records_its_source",
    file: "crates/grimoria-domain/src/tb/death.rs",
    from: `        if crate::rulesets::records_demon_attack_source(context.ruleset) {`,
    to: `        if false {`,
    replaceAll: true,
  },
  {
    name: "fool protection dropped",
    test: "tb::death::tests::the_fool_survives_once_then_dies",
    file: "crates/grimoria-domain/src/tb/death.rs",
    from: `    !matches!(used, Some(Value::Bool(true)))`,
    to: `    false`,
  },
  {
    name: "tea lady protection dropped",
    test: "tb::death::tests::the_tealady_protects_good_neighbours",
    file: "crates/grimoria-domain/src/tb/death.rs",
    from: `            && model::team_of_player(state, id).is_some_and(super::roles::Team::is_good)`,
    to: `            && false`,
  },
  {
    name: "assassin bypass ignored",
    test: "script::tests::the_assassin_bypasses_protection_once",
    file: "crates/grimoria-domain/src/tb/night.rs",
    from: `                            model::set(death, "bypassProtection", Value::Bool(true));`,
    to: `                            model::set(death, "bypassProtection", Value::Bool(false));`,
  },
  {
    name: "script patch discarded",
    test: "script::tests::a_script_definition_sets_and_runs_without_code_changes",
    file: "crates/grimoria-domain/src/tb/commands.rs",
    from: `    if let Some(script) = parsed_script {`,
    to: `    if let Some(script) = None::<crate::script::ScriptDefinition> {`,
  },
];

export type RunOutcome = {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error?: Error;
};

export type MutantStatus = "killed" | "survived" | "non-compiling" | "infrastructure-failed";

export function classify(
  outcome: RunOutcome,
  expectedTest: string,
): {
  status: MutantStatus;
  detail: string;
} {
  const output = `${outcome.stdout}\n${outcome.stderr}`;
  if (outcome.error || outcome.status === null || outcome.signal) {
    return {
      status: "infrastructure-failed",
      detail: outcome.error?.message ?? "cargo did not finish",
    };
  }
  if (/error\[E\d+\]|could not compile|error: expected|error: cannot find/i.test(output)) {
    return { status: "non-compiling", detail: "mutant did not compile" };
  }
  const name = expectedTest.replace(/^persistence::/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const line = new RegExp(`^test .*${name} \\.\\.\\. (ok|FAILED)$`, "m").exec(output);
  const failed = /test result: FAILED\.[^\n]*?\b(\d+) failed/.exec(output);
  const passed = /test result: ok\.\s*(\d+) passed/.exec(output);
  if (line?.[1] === "FAILED" && failed && Number(failed[1]) > 0) {
    return { status: "killed", detail: `${expectedTest} failed` };
  }
  if (line?.[1] === "ok" && passed && Number(passed[1]) === 1 && !failed) {
    return { status: "survived", detail: `${expectedTest} passed` };
  }
  if (!line) {
    return {
      status: "infrastructure-failed",
      detail: `expected test did not execute: ${expectedTest}`,
    };
  }
  return {
    status: "infrastructure-failed",
    detail: `expected test did not produce a clean verdict: ${expectedTest}`,
  };
}

function run(cwd: string, test?: string): RunOutcome {
  const integration = test?.startsWith("persistence::");
  const args = ["test", "--locked", "-p", "grimoria-domain"];
  if (integration) args.push("--test", "persistence");
  args.push("--");
  if (test) {
    const full = integration
      ? test.slice("persistence::".length)
      : test.includes("::")
        ? test
        : `command::tests::${test}`;
    args.push(full, "--exact");
  }
  const result = spawnSync("cargo", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, CARGO_TERM_COLOR: "never" },
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error || undefined,
  };
}

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "grimoria-kernel-mutation-"));
  cpSync(join(ROOT, "Cargo.toml"), join(dir, "Cargo.toml"));
  cpSync(join(ROOT, "Cargo.lock"), join(dir, "Cargo.lock"));
  cpSync(join(ROOT, "rust-toolchain.toml"), join(dir, "rust-toolchain.toml"));
  cpSync(join(ROOT, "crates"), join(dir, "crates"), { recursive: true });
  mkdirSync(join(dir, "docs/official"), { recursive: true });
  for (const name of ["roles.json", "jinxes.json"]) {
    cpSync(join(ROOT, "docs/official", name), join(dir, "docs/official", name));
  }
  mkdirSync(join(dir, "contracts"), { recursive: true });
  cpSync(join(ROOT, "contracts/engine-boundary.json"), join(dir, "contracts/engine-boundary.json"));
  mkdirSync(join(dir, "src/core/engine"), { recursive: true });
  cpSync(join(ROOT, "src/core/engine/fixtures"), join(dir, "src/core/engine/fixtures"), {
    recursive: true,
  });
  return dir;
}

export function verifyBaseline(dir: string): void {
  for (const mutant of MUTANTS) {
    const baseline = classify(run(dir, mutant.test), mutant.test);
    assert.equal(
      baseline.status,
      "survived",
      `${mutant.name}: baseline targeted test did not pass (${baseline.detail})`,
    );
  }
}

export function runMutationGate(): void {
  const dir = workspace();
  try {
    verifyBaseline(dir);
    const counts: Record<MutantStatus, number> = {
      killed: 0,
      survived: 0,
      "non-compiling": 0,
      "infrastructure-failed": 0,
    };
    for (const mutant of MUTANTS) {
      const path = join(dir, mutant.file ?? "crates/grimoria-domain/src/command.rs");
      const original = join(ROOT, mutant.file ?? "crates/grimoria-domain/src/command.rs");
      cpSync(original, path);
      const source = readFileSync(path, "utf8");
      const occurrences = source.split(mutant.from).length - 1;
      assert.ok(occurrences > 0, `${mutant.name}: mutation anchor missing`);
      assert.ok(
        mutant.replaceAll || occurrences === 1,
        `${mutant.name}: mutation anchor is ambiguous`,
      );
      writeFileSync(
        path,
        mutant.replaceAll
          ? source.replaceAll(mutant.from, mutant.to)
          : source.replace(mutant.from, mutant.to),
      );
      const outcome = classify(run(dir, mutant.test), mutant.test);
      counts[outcome.status] += 1;
      assert.equal(
        outcome.status,
        "killed",
        `${mutant.name}: expected killed, got ${outcome.status} (${outcome.detail})`,
      );
      console.log(`[KILLED] ${mutant.name}: ${outcome.detail}`);
    }
    console.log(
      `Rust kernel mutation gate: ${counts.killed}/${MUTANTS.length} killed; ` +
        `${counts.survived} survived, ${counts["non-compiling"]} non-compiling, ` +
        `${counts["infrastructure-failed"]} infrastructure-failed`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runMutationGate();
}
