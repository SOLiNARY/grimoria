import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { checkRegisterText, checkRepository } from "./engine-hardening-register.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const register = readFileSync(join(ROOT, "docs/audits/engine-hardening/register.md"), "utf8");
const plan = readFileSync(join(ROOT, "docs/audits/engine-hardening/plan.md"), "utf8");
const tasks = readFileSync(join(ROOT, "openspec/changes/rust-engine-hardening/tasks.md"), "utf8");

test("the hardening register reconciles its 95 rows and schedule", () => {
  const check = checkRepository(ROOT);
  assert.deepEqual(check.failures, []);
  assert.equal(check.total, 95);
});

test("an empty required field fails the register check", () => {
  const broken = register.replace("`T-REPLAY-01` 1/1k/10k replay and adversarial journal", " ");
  const check = checkRegisterText(broken, plan, tasks);
  assert.ok(check.failures.some((failure) => failure.includes("F-01: empty test")));
});

test("a summary count drift fails the register check", () => {
  const broken = register.replace("| fix-5h | 30 |", "| fix-5h | 29 |");
  const check = checkRegisterText(broken, plan, tasks);
  assert.ok(check.failures.some((failure) => failure.includes("fix-5h=29, table=30")));
});

test("an unscheduled fix-5h finding fails the register check", () => {
  const broken = register.replace("| F-03 | fix-5h | 2 | tasks 3.10 |\n", "");
  const check = checkRegisterText(broken, plan, tasks);
  assert.ok(check.failures.some((failure) => failure.includes("F-03: no 5H schedule row")));
});

test("a duplicate finding id fails the register check", () => {
  const broken = register.replace(/^(\| F-03 \| Medium \|.*)$/m, "$1\n$1");
  const check = checkRegisterText(broken, plan, tasks);
  assert.ok(check.failures.some((failure) => failure.includes("F-03: duplicate finding id")));
});

test("a schedule disposition mismatch fails the register check", () => {
  const broken = register.replace("| F-03 | fix-5h | 2 |", "| F-03 | verify-5h | 2 |");
  const check = checkRegisterText(broken, plan, tasks);
  assert.ok(
    check.failures.some((failure) => failure.includes("F-03: schedule=verify-5h, table=fix-5h")),
  );
});

test("a missing task reference fails the register check", () => {
  const broken = register.replace(
    "| F-03 | fix-5h | 2 | tasks 3.10 |",
    "| F-03 | fix-5h | 2 | tasks 9.99 |",
  );
  const check = checkRegisterText(broken, plan, tasks);
  assert.ok(
    check.failures.some((failure) =>
      failure.includes("F-03: task reference names no existing task"),
    ),
  );
});
