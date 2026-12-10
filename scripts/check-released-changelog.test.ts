// verify-gate: runs in npm run verify and the CI typecheck job
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compareRelease } from "./check-released-changelog.ts";

const RELEASE = "## [1.0.0] - 2026-12-01\n\n### Fixed\n\n- First fix (#1)\n- Second fix (#2)";
const TAGGED = "# Changelog\n\n## [Unreleased]\n\n" + RELEASE + "\n\n[Unreleased]: old-url\n";

test("unreleased entries, a new release, CRLF and the link footer can change independently", () => {
  const working = TAGGED.replace(
    "## [Unreleased]",
    "## [Unreleased]\n\n- Next fix\n\n## [1.1.0] - 2026-12-10\n\n- New release",
  )
    .replace("old-url", "new-url\n[1.1.0]: new-release-url")
    .replaceAll("\n", "\r\n");
  assert.equal(compareRelease("1.0.0", TAGGED, working), undefined);
});

test("a misplaced line identifies the frozen version and the offending entry", () => {
  const working = TAGGED.replace("- First fix", "- Later fix (#719)\n- First fix");
  assert.match(compareRelease("1.0.0", TAGGED, working) ?? "", /1\.0\.0[\s\S]*Later fix \(#719\)/);
});

test("edits to the date, entry order, spacing or last line change the released section", () => {
  for (const working of [
    TAGGED.replace("2026-12-01", "2026-12-02"),
    TAGGED.replace("- First fix (#1)\n- Second fix (#2)", "- Second fix (#2)\n- First fix (#1)"),
    TAGGED.replace("### Fixed\n\n", "### Fixed\n"),
    TAGGED.replace("\n- Second fix (#2)", ""),
  ]) {
    assert.ok(compareRelease("1.0.0", TAGGED, working));
  }
});

test("missing and duplicate working sections fail even if one copy matches the tag", () => {
  assert.match(compareRelease("1.0.0", TAGGED, "# Changelog") ?? "", /missing/i);
  assert.match(compareRelease("1.0.0", TAGGED, TAGGED + "\n" + RELEASE) ?? "", /duplicate/i);
});

test("the CLI checks local tags and distinguishes drift from missing history", (t) => {
  const root = mkdtempSync(join(tmpdir(), "grimoria-release-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  const check = (cwd = root) => {
    const script = fileURLToPath(new URL("./check-released-changelog.ts", import.meta.url));
    const run = spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
    return { code: run.status, log: run.stdout + run.stderr };
  };

  git("init", "-q");
  const changelog = join(root, "CHANGELOG.md");
  writeFileSync(changelog, TAGGED);
  git("add", "CHANGELOG.md");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "release",
  );
  git("tag", "archive");
  assert.equal(check().code, 2);
  assert.match(check().log, /not checked.*no local release tags/i);

  git("tag", "v1.0.0");
  assert.equal(check().code, 0);
  writeFileSync(changelog, TAGGED.replace("- First fix", "- Moved (#719)\n- First fix"));
  const drift = check();
  assert.equal(drift.code, 1);
  assert.match(drift.log, /1\.0\.0[\s\S]*Moved \(#719\)/);

  const shallow = join(root, "shallow");
  git("clone", "-q", "--depth=1", pathToFileURL(root).href, shallow);
  const incomplete = check(shallow);
  assert.equal(incomplete.code, 2);
  assert.match(incomplete.log, /not checked.*shallow/i);
});
