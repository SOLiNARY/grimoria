#!/usr/bin/env node
// Local entry for the findings gate. CI passes the pull request base in
// VERIFICATION_BASE_REF; here it defaults to the branch's own merge base so
// coverage removal is still compared. An unresolvable base fails the step
// instead of letting the gate run without a base.
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const GATES = join(ROOT, "scripts", "verification", "gates.ts");
const DEFAULT_REFS = ["origin/dev", "origin/main"];

function gitMergeBase(ref: string): string | null {
  try {
    const base = execFileSync("git", ["merge-base", "HEAD", ref], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return base || null;
  } catch {
    return null;
  }
}

export function resolveBase({
  env = process.env,
  mergeBase = gitMergeBase,
}: {
  env?: NodeJS.ProcessEnv;
  mergeBase?: (ref: string) => string | null;
} = {}): string {
  const declared = env.VERIFICATION_BASE_REF?.trim();
  if (declared) return declared;
  for (const ref of DEFAULT_REFS) {
    const base = mergeBase(ref);
    if (base) return base;
  }
  throw new Error(
    "cannot resolve a verification base ref: fetch origin, or set VERIFICATION_BASE_REF to a commit",
  );
}

function main(): void {
  let base: string;
  try {
    base = resolveBase();
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
    return;
  }
  console.log(`findings gate base: ${base}`);
  const result = spawnSync(process.execPath, [GATES, "--scope=findings"], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, VERIFICATION_BASE_REF: base },
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
    return;
  }
  process.exit(result.status ?? 1);
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) main();
