import assert from "node:assert/strict";
import { test } from "node:test";

import { MUTANTS, classify, type RunOutcome } from "./rust-kernel-mutation.ts";

const TARGET = "command::tests::target";

function outcome(partial: Partial<RunOutcome>): RunOutcome {
  return { status: 0, signal: null, stdout: "", stderr: "", ...partial };
}

test("a compilation failure is not counted as a killed mutant", () => {
  const result = classify(
    outcome({
      status: 101,
      stderr: "error[E0425]: cannot find value `missing` in this scope",
    }),
    TARGET,
  );
  assert.equal(result.status, "non-compiling");
});

test("only the exact expected test failing counts as killed", () => {
  const result = classify(
    outcome({
      status: 101,
      stdout: [
        `test ${TARGET} ... FAILED`,
        "",
        "test result: FAILED. 0 passed; 1 failed; 0 ignored",
      ].join("\n"),
    }),
    TARGET,
  );
  assert.equal(result.status, "killed");
});

test("an unrelated failure cannot count as killed", () => {
  const result = classify(
    outcome({
      status: 101,
      stdout: [
        `test ${TARGET} ... ok`,
        "test command::tests::other ... FAILED",
        "",
        "test result: FAILED. 1 passed; 1 failed; 0 ignored",
      ].join("\n"),
    }),
    TARGET,
  );
  assert.equal(result.status, "infrastructure-failed");
});

test("a green targeted test is a survivor", () => {
  const result = classify(
    outcome({
      stdout: [`test ${TARGET} ... ok`, "test result: ok. 1 passed; 0 failed"].join("\n"),
    }),
    TARGET,
  );
  assert.equal(result.status, "survived");
});

test("a missing test execution is an infrastructure failure", () => {
  const result = classify(
    outcome({ stdout: "test result: ok. 0 passed; 0 failed; 20 filtered out" }),
    TARGET,
  );
  assert.equal(result.status, "infrastructure-failed");
});

test("a different test executing is an infrastructure failure", () => {
  const result = classify(
    outcome({
      stdout: ["test command::tests::other ... ok", "test result: ok. 1 passed"].join("\n"),
    }),
    TARGET,
  );
  assert.equal(result.status, "infrastructure-failed");
});

test("a process or spawn failure is an infrastructure failure", () => {
  assert.equal(
    classify(outcome({ status: null, error: new Error("spawn cargo ENOENT") }), TARGET).status,
    "infrastructure-failed",
  );
  assert.equal(
    classify(outcome({ status: 101, signal: "SIGKILL" }), TARGET).status,
    "infrastructure-failed",
  );
});

test("every mutation anchor is present and unambiguous", () => {
  for (const mutant of MUTANTS) {
    assert.ok(mutant.from.length > 20, `${mutant.name}: anchor is too short`);
  }
  assert.equal(new Set(MUTANTS.map((mutant) => mutant.name)).size, MUTANTS.length);
});
