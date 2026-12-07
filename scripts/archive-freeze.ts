#!/usr/bin/env node
// Fail-closed check of the frozen OpenSpec archive (#551).
//
// The archive no longer lives in the working tree. Its bytes stay retrievable
// from this immutable commit, so the history check reads git objects instead of
// files: a missing commit, a moved tag, a changed digest or a changed file list
// fails instead of passing silently. Run:
//   npm run release:preflight
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The reviewed commit that carries the retired archive, and its digests. */
export interface Pins {
  commit: string;
  tag: string;
  files: Record<string, string>;
  tree: { entries: number; sha256: string };
}

export const PINS: Pins = {
  commit: "d16657a9eff7d2f91a112b5ee45f63b2b3399dea",
  tag: "openspec-archive-2026-12-04",
  files: {
    "docs/audits/openspec-archive-index.json":
      "d2b379604e54f33efe91fc85216590a949ba01233623869cde7591f23d207005",
    "docs/audits/openspec-archive-baseline.json":
      "5461e6321b5d6f7c3d7b64f491d845ddf40c52fb057096e634a69a87b5e21c8e",
    "fixtures/conformance/archive-origins.json":
      "1cd691e17bb6954d807530fedb3ab309ed6c48a765e9a731c7088a91f7016907",
  },
  /** `git ls-tree -r <commit> openspec`, the whole retired tree. */
  tree: {
    entries: 917,
    sha256: "03a2ae8c9371901f30fca9cd69bc01c18aa399e756f55cdb9e28f897776d0173",
  },
};

function git(root: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function freezeFailures(root: string, pins: Pins = PINS): string[] {
  const failures: string[] = [];
  if (git(root, ["rev-parse", "--verify", `${pins.commit}^{commit}`]) === null) {
    return [`the pinned archive commit ${pins.commit} is not reachable`];
  }
  const tagObject = git(root, ["cat-file", "-t", `refs/tags/${pins.tag}`]);
  if (tagObject === null) failures.push(`the tag ${pins.tag} is missing`);
  else if (tagObject.trim() !== "tag")
    failures.push(`the tag ${pins.tag} is not annotated; its target can move`);
  const tagTarget = git(root, ["rev-list", "-n", "1", `refs/tags/${pins.tag}`]);
  if (tagTarget !== null && tagTarget.trim() !== pins.commit)
    failures.push(`the tag ${pins.tag} points at ${tagTarget.trim()}, not ${pins.commit}`);

  for (const [path, digest] of Object.entries(pins.files)) {
    const text = git(root, ["show", `${pins.commit}:${path}`]);
    if (text === null) failures.push(`${path} is not retrievable at ${pins.commit}`);
    else if (sha256(text) !== digest) failures.push(`${path} no longer matches its digest`);
  }

  const tree = git(root, ["ls-tree", "-r", pins.commit, "openspec"]);
  if (tree === null) failures.push(`the openspec tree is not retrievable at ${pins.commit}`);
  else {
    const entries = tree.split("\n").filter(Boolean).length;
    if (entries !== pins.tree.entries)
      failures.push(`the archive holds ${entries} entries, not ${pins.tree.entries}`);
    if (sha256(tree) !== pins.tree.sha256) failures.push("the archive file list changed");
  }
  return failures;
}

function main(): void {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const failures = freezeFailures(root);
  if (failures.length) {
    for (const failure of failures) console.error(failure);
    console.error(`Archive freeze check failed: ${failures.length} problem(s).`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `Archive freeze check passed: ${PINS.tree.entries} files at ${PINS.commit} via ${PINS.tag}.`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
