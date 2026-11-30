import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = resolve(new URL("..", import.meta.url).pathname);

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
  },
  {
    name: "state mutation on rejection",
    test: "unsupported_state_rejects_without_mutating_the_state",
    from: `fn apply_prepared(state: &mut State, prepared: &PreparedCommand) -> Value {
    if let Some(errors) = unsupported_state(state) {
        return unsupported(prepared, errors);
    }`,
    to: `fn apply_prepared(state: &mut State, prepared: &PreparedCommand) -> Value {
    if let Some(errors) = unsupported_state(state) {
        state.set_notes(&Wtf16::from_utf8("mutated"));
        return unsupported(prepared, errors);
    }`,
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
    from: `    place_journal(&mut current);
    *state = current;`,
    to: `    static REPLAY_INJECTION: std::sync::atomic::AtomicUsize =
        std::sync::atomic::AtomicUsize::new(0);
    let injected = REPLAY_INJECTION.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    current.set("kernelMutation", Value::Number(injected as f64));
    place_journal(&mut current);
    *state = current;`,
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
    test: "command::tests::cyclic_effect_state_rejects_without_mutation",
    file: "crates/grimoria-domain/src/command.rs",
    from: `    events: set_notes_events,
    lifecycle: crate::lifecycle::post_command_hook,`,
    to: `    events: set_notes_events,
    lifecycle: no_lifecycle,`,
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
    from: `            id: text(field(fields, "id")).unwrap_or_else(|| Wtf16::from_utf8("undefined")),`,
    to: `            id: Wtf16::from_utf8(
                &text(field(fields, "id"))
                    .and_then(|value| value.to_utf8().ok())
                    .unwrap_or_else(|| "undefined".to_string()),
            ),`,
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
  const name = expectedTest.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
  const args = ["test", "--locked", "-p", "grimoria-domain", "--"];
  if (test) {
    const full = test.includes("::") ? test : `command::tests::${test}`;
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
