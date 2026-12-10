// verify-exempt: run by the CI lint job
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkCiWorkflow,
  checkForbiddenCommands,
  checkForbiddenFiles,
  checkForbiddenPackages,
  checkScriptExtensions,
  checkTestWiring,
  checkToolchain,
} from "./check-toolchain.ts";
import { resolveGateTests } from "./run-gate-tests.ts";

/** Repository-relative test paths under scripts/, for the wiring guard. */
function scriptTestFiles(directory: string, prefix = "scripts"): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relative = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) return scriptTestFiles(join(directory, entry.name), relative);
    return entry.name.endsWith(".test.ts") ? [relative] : [];
  });
}

const CI_WORKFLOW = "- run: npm run lint\n- run: npm run format:check\n";

const CLEAN = {
  dependencies: {},
  devDependencies: { oxfmt: "0.78.0", oxlint: "1.93.0" },
  scripts: {
    lint: "oxlint js src scripts vite.config.ts",
    format: "oxfmt js src scripts vite.config.ts package.json",
    "format:check": "oxfmt --check js src scripts vite.config.ts package.json",
  },
  entries: [".gitattributes", ".oxfmtrc.json", ".oxlintrc.json", "package.json"],
  scriptFiles: ["base-path.ts", "scenarios/tb-8-day-powers.ts", "check-toolchain.test.ts"],
  workflows: ["- run: node --test scripts/check-toolchain.test.ts\n"],
  ciWorkflow: CI_WORKFLOW,
};

test("the toolchain check accepts the oxlint and oxfmt tree", () => {
  assert.deepEqual(checkToolchain(CLEAN), []);
});

test("a formatter in dependencies is reported", () => {
  const problems = checkToolchain({ ...CLEAN, dependencies: { prettier: "3.6.2" } });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /dependencies declares "prettier"/);
});

test("a linter in devDependencies is reported", () => {
  const problems = checkToolchain({
    ...CLEAN,
    devDependencies: { ...CLEAN.devDependencies, eslint: "9.39.1" },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /devDependencies declares "eslint"/);
});

test("a scoped formatter plugin is reported", () => {
  const problems = checkForbiddenPackages({ devDependencies: { "@prettier/plugin-xml": "3.4.2" } });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /@prettier\/plugin-xml/);
});

test("a format script that still calls prettier is reported", () => {
  const problems = checkForbiddenCommands({ format: "prettier --write ." });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /scripts\.format runs/);
});

test("a lint script that still calls eslint is reported", () => {
  const problems = checkForbiddenCommands({ lint: "npx eslint js src" });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /scripts\.lint runs/);
});

for (const name of [
  ".prettierrc",
  ".prettierrc.json",
  ".prettierignore",
  ".eslintrc",
  ".eslintrc.cjs",
  "eslint.config.js",
  ".eslintignore",
]) {
  test(`the toolchain check rejects ${name}`, () => {
    const problems = checkForbiddenFiles([...CLEAN.entries, name]);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /repository root contains/);
  });
}

test("the toolchain check keeps the Oxc config files", () => {
  assert.deepEqual(checkForbiddenFiles([".oxlintrc.json", ".oxfmtrc.json", ".gitattributes"]), []);
});

test("a workflow without the pull request gates is reported", () => {
  const problems = checkCiWorkflow("name: CI\njobs: {}\n");
  assert.equal(problems.length, 2);
  assert.match(problems[0], /does not run "npm run lint"/);
  assert.match(problems[1], /does not run "npm run format:check"/);
});

test("a workflow with both gates is accepted", () => {
  assert.deepEqual(checkCiWorkflow(CI_WORKFLOW), []);
});

for (const name of ["browser-check.mjs", "serve.js", "legacy.cjs", "check.jsx"]) {
  test(`the toolchain check rejects scripts/${name}`, () => {
    const problems = checkToolchain({
      ...CLEAN,
      scriptFiles: [...CLEAN.scriptFiles, name],
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], new RegExp(`scripts/${name.replace(/\./g, "\\.")}`));
    assert.match(problems[0], /must be TypeScript/);
  });
}

test("the toolchain check keeps TypeScript scripts and their declaration files", () => {
  assert.deepEqual(checkScriptExtensions(["a.ts", "page-globals.d.ts", "scenarios/b.ts"]), []);
});

const GATE_SOURCE = 'run(["--test", "scripts/verification/findings.test.ts"]);';

test("a scripts test named by no runner is reported", () => {
  const problems = checkTestWiring({
    testFiles: ["scripts/harness.test.ts"],
    runners: ["node --test src/**/*.test.ts"],
    gateRunner: GATE_SOURCE,
  });
  assert.deepEqual(problems, [
    "scripts/harness.test.ts is not run by any package script or workflow",
  ]);
});

test("a scripts test named by a package script or a workflow passes", () => {
  assert.deepEqual(
    checkTestWiring({
      testFiles: ["scripts/harness.test.ts", "scripts/rule-traceability.test.ts"],
      runners: [
        "node --test scripts/harness.test.ts",
        "- run: node --test scripts/rule-traceability.test.ts\n",
      ],
      gateRunner: GATE_SOURCE,
    }),
    [],
  );
});

test("an allowlisted findings test passes only while a gate still names it", () => {
  assert.deepEqual(
    checkTestWiring({
      testFiles: ["scripts/verification/findings.test.ts"],
      runners: [],
      gateRunner: GATE_SOURCE,
    }),
    [],
  );
  assert.deepEqual(
    checkTestWiring({ testFiles: ["scripts/verification/findings.test.ts"], gateRunner: "" }),
    [
      "scripts/verification/findings.test.ts is allowlisted as an indirect gate test but no gate names it",
    ],
  );
});

test("this repository names a runner for every test file under scripts", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  const workflowDir = join(root, ".github", "workflows");
  assert.deepEqual(
    checkTestWiring({
      testFiles: scriptTestFiles(join(root, "scripts")),
      runners: [
        ...Object.values(pkg.scripts),
        ...readdirSync(workflowDir).map((name) => readFileSync(join(workflowDir, name), "utf8")),
        ...resolveGateTests().gate,
      ],
      gateRunner: readFileSync(join(root, "scripts", "verification", "gates.ts"), "utf8"),
    }),
    [],
  );
});

test("a gate test resolved by the marker runner counts as wired", () => {
  const problems = checkToolchain({
    ...CLEAN,
    ciWorkflow: CI_WORKFLOW,
    scriptFiles: ["marker.test.ts"],
    gateTests: ["scripts/marker.test.ts"],
  });
  assert.deepEqual(problems, []);
});
