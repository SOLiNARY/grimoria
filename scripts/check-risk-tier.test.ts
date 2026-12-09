// verify-gate: run by npm run verify
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkRisk, classify } from "./check-risk-tier.ts";
import { parseChangedFiles } from "./changed-files.ts";

test("the diff decides the tier from its highest-risk path", () => {
  assert.equal(classify(["docs/rules-sources.md"]), "R3");
  assert.equal(classify(["docs/official/roles.json"]), "R3");
  assert.equal(classify(["package.json"]), "R3");
  assert.equal(classify(["AGENTS.md"]), "R3");
  assert.equal(classify(["scripts/check-acceptance.ts"]), "R3");
  assert.equal(classify(["scripts/sync-rules-matrix.ts"]), "R3");
  assert.equal(classify(["src/application/store/create-game-store.ts"]), "R3");
  assert.equal(classify(["scripts/rule-traceability.ts"]), "R3");
  assert.equal(classify(["fixtures/conformance/engine-contract.json"]), "R3");
  assert.equal(classify(["scripts/check-types-policy.ts"]), "R3");
  assert.equal(classify(["src/infrastructure/storage/local-game-storage.ts"]), "R3");
  assert.equal(classify(["docs/x.md"]), "R0");
  assert.equal(classify(["README.md"]), "R0");
  assert.equal(classify(["tsconfig.app.json"]), "R3");
  assert.equal(classify(["new/unknown.bin"]), "R3");
  assert.equal(classify(["src/unknown/file.ts"]), "R3");
  assert.equal(classify(["docs/x.md", "new/unknown.bin"]), "R3");
  assert.equal(classify(["src/ui/shell.tsx", "new/unknown.bin"]), "R3");
  assert.equal(classify(["src/core/roles/sailor/role.ts", "new/unknown.bin"]), "R3");
  assert.equal(classify(["src/ui/shell.tsx"]), "R1");
  assert.equal(classify(["src/core/roles/sailor/role.ts"]), "R2");
  assert.equal(
    classify(["src/core/roles/sailor/rule.md"]),
    "R3",
    "a role dossier is rule metadata, not gameplay code",
  );
  assert.equal(classify(["src/core/engine/commands.ts"]), "R3");
  assert.equal(
    classify(["src/application/ports/index.ts"]),
    "R3",
    "an adapter port is a transaction boundary, not a UI refactor",
  );
  assert.equal(classify(["scripts/verification/gates.ts"]), "R3");
  assert.equal(
    classify(["src/application/AGENTS.md"]),
    "R0",
    "a nested AGENTS.md is scoped documentation",
  );
});

const body = (risk: string, extra = "- `npm run verify` pass.") =>
  `Issue: #519\nRisk: ${risk}\nEvidence:\n${extra}`;

test("a declared tier below the diff, a missing issue, risk or evidence fails", () => {
  assert.equal(checkRisk(body("R3"), ["src/core/engine/commands.ts"]).ok, true);
  assert.equal(checkRisk(body("R0"), ["src/core/engine/commands.ts"]).ok, false);
  assert.equal(checkRisk(body("R1"), ["src/core/roles/sailor/role.ts"]).ok, false);
  assert.equal(checkRisk(body("R1"), ["src/ui/shell.tsx"]).ok, true);
  assert.equal(checkRisk(body("R0"), ["docs/x.md"]).ok, true);
  assert.equal(checkRisk("Risk: R0\nEvidence:\n", ["docs/x.md"]).ok, false);
  assert.equal(checkRisk("Issue: #519\nEvidence:\n", ["docs/x.md"]).ok, false);
  assert.equal(checkRisk("Issue: #519\nRisk: R0\n", ["docs/x.md"]).ok, false);
  assert.equal(checkRisk("Issue: #519\nRisk: R0\nEvidence:\n", ["docs/x.md"]).ok, false);
});

test("each tier needs the evidence its risk implies", () => {
  assert.equal(checkRisk(body("R1", "- changed a button"), ["src/ui/shell.tsx"]).ok, false);
  assert.equal(checkRisk(body("R1", "- `npm test` passes"), ["src/ui/shell.tsx"]).ok, true);
  assert.equal(
    checkRisk(body("R2", "- fixed BMR-SAILOR-01"), ["src/core/roles/sailor/role.ts"]).ok,
    false,
    "R2 needs the asserting test file",
  );
  assert.equal(
    checkRisk(body("R2", "- BMR-SAILOR-01 covered by src/core/roles/sailor/role.test.ts"), [
      "src/core/roles/sailor/role.ts",
    ]).ok,
    false,
    "R2 needs pinned source, revision and RED/GREEN evidence",
  );
  assert.equal(
    checkRisk(body("R3", ""), ["src/core/engine/commands.ts"]).ok,
    false,
    "R3 needs a concrete evidence bullet",
  );
});

test("R2 rejects a body without pinned sources, revision or RED/GREEN", () => {
  assert.equal(
    checkRisk(body("R2", "- TB-MONK-01 test.test.ts"), ["src/core/roles/monk/role.ts"]).ok,
    false,
  );
  const complete = body(
    "R2",
    "- TB-MONK-01 [Monk r3124](https://wiki.bloodontheclocktower.com/index.php?title=Monk&oldid=3124) covered by src/core/roles/monk/role.test.ts\n- RED: the assert failed before the fix.\n- GREEN: the assert passes.",
  );
  const paths = ["src/core/roles/monk/role.ts"];
  assert.equal(checkRisk(complete, paths).ok, true);
  assert.equal(
    checkRisk(complete.replace("wiki.bloodontheclocktower.com", "example.org"), paths).ok,
    false,
  );
  assert.equal(
    checkRisk(complete.replace("the assert failed before the fix.", ""), paths).ok,
    false,
  );
});

test("a mixed gameplay and R3 diff keeps the gameplay evidence", () => {
  const body = "Issue: #519\nRisk: R3\nEvidence:\n- `npm run verify` passes.\n";
  const paths = ["src/core/roles/sailor/role.ts", "src/core/engine/commands.ts"];
  const result = checkRisk(body, paths);
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((error) => error.includes("R2 needs a stable rule identifier")),
    "an R3 label does not waive the gameplay evidence",
  );
  assert.ok(result.errors.some((error) => error.includes("R2 needs RED evidence")));
});

test("public seat and secret screens require privacy review", () => {
  for (const path of ["seat.tsx", "seat-projection.ts", "secrets.tsx", "secrets-options.ts"]) {
    assert.equal(classify([`src/ui/screens/${path}`]), "R3");
  }
});

test("a Verification section is the evidence when no Evidence line exists", () => {
  const r1 = "Issue: #519\nRisk: R1\n## Verification\n- `npm test` passes.\n";
  assert.equal(checkRisk(r1, ["src/ui/shell.tsx"]).ok, true);
  const r0 = "Issue: #519\nRisk: R0\n## Verification\n";
  assert.equal(
    checkRisk(r0, ["docs/x.md"]).ok,
    false,
    "an empty Verification section is no evidence",
  );
});

test("cited evidence must resolve to a real test file and a registry rule", () => {
  const context = {
    exists: (path: string) =>
      path === "src/core/roles/sailor/role.test.ts" || path === "src/core/engine/commands.test.ts",
    knownRule: (id: string) => id === "BMR-SAILOR-01",
    assertingFile: (id: string, file: string) =>
      id === "BMR-SAILOR-01" && file === "src/core/roles/sailor/role.test.ts",
  };
  const r2 =
    "Issue: #519\nRisk: R2\nEvidence:\n- BMR-SAILOR-01 [Sailor r1768](https://wiki.bloodontheclocktower.com/index.php?title=Sailor&oldid=1768) covered by src/core/roles/sailor/role.test.ts\n- RED: failed.\n- GREEN: passes.\n";
  const paths = ["src/core/roles/sailor/role.ts"];
  assert.equal(checkRisk(r2, paths, context).ok, true);
  assert.ok(
    checkRisk(
      r2.replace("src/core/roles/sailor/role.test.ts", "src/none.test.ts"),
      paths,
      context,
    ).errors.some((error) => error.includes("does not exist")),
  );
  assert.ok(
    checkRisk(
      r2.replace("src/core/roles/sailor/role.test.ts", "src/core/engine/commands.test.ts"),
      paths,
      context,
    ).errors.some((error) => error.includes("no asserting test file")),
    "an existing but unrelated test file does not prove the rule",
  );
  assert.ok(
    checkRisk(r2.replace("BMR-SAILOR-01", "TB-FAKE-99"), paths, context).errors.some((error) =>
      error.includes("no rule the registry holds"),
    ),
  );
  const r1 = "Issue: #519\nRisk: R1\nEvidence:\n- src/none.test.ts\n";
  assert.ok(
    checkRisk(r1, ["src/ui/shell.tsx"], context).errors.some((error) =>
      error.includes("does not exist"),
    ),
  );
});

test("a proven release metadata diff is R0 without extra artifacts", () => {
  const paths = ["VERSION", "package.json", "CHANGELOG.md", "RELEASE_STATE.md"];
  const release = body("R0", "- `node scripts/check-version.ts` passed.");
  assert.equal(checkRisk(release, paths).ok, false, "the file names alone keep the package tier");
  assert.equal(checkRisk(release, paths, { releaseMetadataOnly: true }).ok, true);
  assert.equal(checkRisk(body("R3"), paths, { releaseMetadataOnly: true }).ok, true);
});

test("a changed-file list may be NUL or newline separated", () => {
  assert.deepEqual(parseChangedFiles("a.ts\nb.ts\n"), ["a.ts", "b.ts"]);
  assert.deepEqual(parseChangedFiles("a.ts\0b.ts\0"), ["a.ts", "b.ts"]);
  assert.deepEqual(parseChangedFiles('src/has"quote.ts\0'), ['src/has"quote.ts']);
  assert.deepEqual(parseChangedFiles(""), []);
});

test("the shipped pull request template satisfies the R0 evidence check", () => {
  const template = readFileSync(
    new URL("../.github/pull_request_template.md", import.meta.url),
    "utf8",
  );
  const body = template.replace("Issue: #N", "Issue: #551").replace(/^Risk:$/m, "Risk: R0");
  const result = checkRisk(body, ["docs/x.md"]);
  assert.equal(result.ok, true, result.errors.join("\n"));
});
