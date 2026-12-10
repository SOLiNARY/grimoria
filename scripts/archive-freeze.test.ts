// verify-gate: run by npm run verify
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { PINS, freezeFailures } from "./archive-freeze.ts";

const EMPTY = { files: {}, tree: { entries: 0, sha256: "" } };

function repository(tagKind: "annotated" | "lightweight" = "annotated"): string {
  const root = mkdtempSync(join(tmpdir(), "pg-freeze-"));
  git(root, ["init", "--quiet"]);
  git(root, [
    "-c",
    "user.email=t@example.test",
    "-c",
    "user.name=t",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "init",
  ]);
  git(
    root,
    tagKind === "annotated"
      ? ["tag", "-a", PINS.tag, "-m", "frozen", "HEAD"]
      : ["tag", PINS.tag, "HEAD"],
  );
  return root;
}

function git(root: string, args: string[]): string {
  return execFileSync("git", ["-c", "user.email=t@example.test", "-c", "user.name=t", ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function head(root: string): string {
  return git(root, ["rev-parse", "HEAD"]).trim();
}

test("the real archive freeze resolves at the pinned commit and tag", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  assert.deepEqual(freezeFailures(root), []);
});

test("an unreachable commit and a tag moved to another commit fail", () => {
  const root = repository();
  try {
    assert.deepEqual(freezeFailures(root, { ...PINS, ...EMPTY, commit: "f".repeat(40) }), [
      `the pinned archive commit ${"f".repeat(40)} is not reachable`,
    ]);
    const pinned = head(root);
    git(root, ["commit", "--quiet", "--allow-empty", "-m", "later"]);
    git(root, ["tag", "-d", PINS.tag]);
    git(root, ["tag", "-a", PINS.tag, "-m", "frozen", "HEAD"]);
    const failures = freezeFailures(root, { ...PINS, ...EMPTY, commit: pinned });
    assert.ok(
      failures.some((failure) => failure.includes("points at")),
      failures.join("\n"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a lightweight tag fails because its target can move", () => {
  const root = repository("lightweight");
  try {
    const failures = freezeFailures(root, { ...PINS, ...EMPTY, commit: head(root) });
    assert.ok(
      failures.some((failure) => failure.includes("not annotated")),
      failures.join("\n"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a retrievable file whose digest changed fails", () => {
  const root = repository();
  try {
    writeFileSync(join(root, "pinned.json"), "{}\n");
    git(root, ["add", "pinned.json"]);
    git(root, ["commit", "--quiet", "-m", "content"]);
    git(root, ["tag", "-d", PINS.tag]);
    git(root, ["tag", "-a", PINS.tag, "-m", "frozen", "HEAD"]);
    const failures = freezeFailures(root, {
      ...PINS,
      commit: head(root),
      files: { "pinned.json": "0".repeat(64) },
      tree: { entries: 0, sha256: "" },
    });
    assert.ok(
      failures.some((failure) => failure.includes("pinned.json no longer matches its digest")),
      failures.join("\n"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing archived file or a changed file list fails", () => {
  const root = repository();
  try {
    const failures = freezeFailures(root, {
      ...PINS,
      commit: head(root),
      files: { "pinned.json": "0".repeat(64) },
      tree: { entries: 1, sha256: "1".repeat(64) },
    });
    assert.ok(
      failures.some((failure) => failure.includes("pinned.json is not retrievable")),
      failures.join("\n"),
    );
    assert.ok(
      failures.some((failure) => failure.includes("entries")),
      failures.join("\n"),
    );
    assert.ok(
      failures.some((failure) => failure.includes("file list changed")),
      failures.join("\n"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
