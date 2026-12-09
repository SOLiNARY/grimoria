// verify-exempt: run by the verification workflow
import test from "node:test";
import assert from "node:assert/strict";
import { planSteps, proofOf } from "../../.omp/skills/verify-grimoria/verify.ts";

const HOSTILE: NodeJS.ProcessEnv = {
  PG_BROWSER_CHECK: "bluffs-card",
  PG_SKIP_BUILD: "1",
  PG_SCENARIO_DIST: "/stale/dist",
  BASE_PATH: "/pocket/",
  VERIFICATION_BASE_REF: "HEAD",
};
const context = {
  tmp: "/run/tmp",
  inherited: HOSTILE,
  playwright: "/playwright/index.mjs",
  base: "base-sha",
};

test("a release plan clears inherited selectors and keeps the full suite", () => {
  const steps = planSteps("release", [], context);
  const full = steps.find((step) => step.name === "browser-full");
  assert.ok(full, "the release level runs the full browser suite");
  assert.equal(full.mode, "full");
  assert.equal(full.env.PG_BROWSER_CHECK, undefined);
  assert.equal(full.env.PG_SKIP_BUILD, undefined);
  const scenarios = steps.find((step) => step.name === "scenarios");
  assert.ok(scenarios, "the release level runs the scenarios");
  assert.equal(scenarios.env.PG_SCENARIO_DIST, undefined);
  assert.equal(scenarios.env.BASE_PATH, undefined);
  assert.ok(!steps.some((step) => step.name.startsWith("scenario-build")));
  assert.ok(
    steps.some((step) => step.name === "helper-tests"),
    "the release level runs the helper self-tests",
  );
  const gate = steps.find((step) => step.name === "semantic-all");
  assert.equal(gate?.env.VERIFICATION_BASE_REF, "base-sha");
  for (const step of steps) assert.equal(step.env.TEMP, context.tmp);
});

test("each focused step sets only its own check and never a stale build", () => {
  const steps = planSteps("focused", ["reveal-placards", "step-action"], context);
  assert.deepEqual(
    steps.map((step) => step.env.PG_BROWSER_CHECK),
    ["reveal-placards", "step-action"],
  );
  assert.deepEqual(
    steps.map((step) => step.mode),
    ["focused:reveal-placards", "focused:step-action"],
  );
  for (const step of steps) assert.equal(step.env.PG_SKIP_BUILD, undefined);
});

test("the proof label separates an exact head, a dirty tree and a moved head", () => {
  const clean = { head: "a".repeat(40), branch: "dev", dirty: false, status: "" };
  assert.equal(proofOf(clean, clean), "exact-head");
  const dirty = { ...clean, dirty: true, status: " M src/ui/app.tsx" };
  assert.equal(proofOf(dirty, dirty), "dirty-tree");
  assert.equal(proofOf(clean, { ...clean, head: "b".repeat(40) }), "unstable");
  assert.equal(
    proofOf(dirty, { ...dirty, status: " M src/ui/app.tsx\n M src/ui/nav.tsx" }),
    "unstable",
  );
});
