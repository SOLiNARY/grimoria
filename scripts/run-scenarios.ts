#!/usr/bin/env node
// Runs every full-game scenario in scripts/scenarios in one command. Each
// scenario seeds a dealt game, plays it through the real console and asserts
// the rule outcome, so a failure names the rule that regressed.
//
// The scenario kit drives the project-subpath build, so this runner builds it:
// one private artifact per run, so a concurrent check cannot swap its assets.
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { mapLimit, workerCount } from "./harness.ts";
import { SCENARIO_BASE_PATH } from "./base-path.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "scripts", "scenarios");
const only = process.argv.slice(2).filter((argument) => !argument.startsWith("-"));
const run = promisify(execFile);

const files = (await readdir(dir))
  .filter((name) => name.endsWith(".ts"))
  .filter((name) => !only.length || only.some((wanted) => name.includes(wanted)))
  .sort();

// A filter that matches nothing would pass 0/0 and prove no rule at all.
if (!files.length) {
  console.error(
    only.length
      ? `No scenario matches ${only.join(", ")}; nothing would run.`
      : "No scenario file found; nothing would run.",
  );
  process.exit(2);
}

interface Result {
  file: string;
  ms: number;
  ok: boolean;
  stderr: string;
  stdout: string;
}

function execute(file: string, shots: string, artifact: string): Promise<Result> {
  const { promise, resolve } = Promise.withResolvers<Result>();
  const started = Date.now();
  execFile(
    process.execPath,
    [join(dir, file)],
    {
      cwd: root,
      timeout: 240000,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, PG_SCENARIO_SHOTS: shots, PG_SCENARIO_DIST: artifact },
    },
    (error, stdout, stderr) => {
      resolve({
        file,
        ok: !error,
        ms: Date.now() - started,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      });
    },
  );
  return promise;
}

// PG_SCENARIO_DIST serves a prepared artifact instead of building one, which
// a repeated run reuses.
let artifacts: string | null = null;
let keepShots = false;
const workers = workerCount(process.env.PG_SCENARIO_WORKERS);
const shots = await mkdtemp(join(tmpdir(), "pg-scenarios-"));

try {
  if (!process.env.PG_SCENARIO_DIST) {
    artifacts = await mkdtemp(join(tmpdir(), "pg-scenarios-dist-"));
    const dist = join(artifacts, "dist");
    const env = { ...process.env, BASE_PATH: SCENARIO_BASE_PATH };
    await run(
      process.execPath,
      [join(root, "node_modules/vite/bin/vite.js"), "build", "--mode", "test", "--outDir", dist],
      { cwd: root, env },
    );
    // The fallback document is a build input for the worker's precache list,
    // so these run in order rather than in parallel.
    await run(process.execPath, [join(root, "scripts/build-fallback.ts"), "--root", dist], {
      cwd: root,
      env,
    });
    await run(
      process.execPath,
      [join(root, "scripts/build-offline.ts"), "--root", dist, "--out", join(dist, "sw.js")],
      { cwd: root, env },
    );
  }

  const artifact = resolve(process.env.PG_SCENARIO_DIST || join(artifacts!, "dist"));
  if (!existsSync(join(artifact, "index.html"))) {
    throw new Error(`the scenario artifact has no index.html: ${artifact}`);
  }
  console.log(
    `Scenarios: ${files.length}, workers: ${Math.min(workers, files.length) || 0}${process.env.PG_SCENARIO_WORKERS ? ` (PG_SCENARIO_WORKERS=${process.env.PG_SCENARIO_WORKERS})` : ""}, artifact: ${artifact}`,
  );

  const results = await mapLimit(files, workers, async (file) => {
    const result = await execute(file, shots, artifact);
    console.log(`${result.ok ? "PASS" : "FAIL"} ${result.file} (${result.ms} ms)`);
    if (!result.ok) {
      const detail = (result.stdout || result.stderr).split("\n").slice(0, 8).join("\n  ");
      console.log(`  ${detail}`);
    }
    return result;
  });

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} scenarios passed.`);
  if (failed.length) {
    keepShots = true;
    console.log(`Failed: ${failed.map((result) => result.file).join(", ")}`);
    console.log(`Failure captures: ${shots}`);
    process.exitCode = 1;
  }
} finally {
  if (!keepShots) await rm(shots, { recursive: true, force: true });
  if (artifacts) await rm(artifacts, { recursive: true, force: true });
}
