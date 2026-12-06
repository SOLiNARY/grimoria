#!/usr/bin/env node
// One entry point for the project's three verification levels. It does not add
// checks: it runs the repository's own commands in an isolated run, keeps each
// log as proof, and copies the browser screenshots beside them before cleanup.
//
//   node .omp/skills/verify-grimoria/verify.ts doctor
//   node .omp/skills/verify-grimoria/verify.ts focused reference-reading step-action
//   node .omp/skills/verify-grimoria/verify.ts pr reveal-placards
//   node .omp/skills/verify-grimoria/verify.ts release
//
// GRIMORIA_EVIDENCE_DIR sets the proof root (default $TMPDIR/grimoria-verify).
// Every invocation writes one run directory there and never deletes it.
import { execFile, spawnSync } from "node:child_process";
import { copyFile, cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const scripts = join(root, "scripts");
const run = promisify(execFile);
const evidenceRoot = process.env.GRIMORIA_EVIDENCE_DIR || join(tmpdir(), "grimoria-verify");
const runId = new Date().toISOString().replace(/[:.]/g, "-") + "-" + process.pid.toString(36);
const runDir = join(evidenceRoot, runId);
// Children resolve tmpdir() from these, so a per-run value keeps the browser
// build, its screenshots and the scenario artifact out of a concurrent run's way.
const runTmp = join(runDir, "tmp");
const shotsDir = join(runTmp, "pocket-grimoire-check");

/**
 * Variables a shell can export to narrow a step or point it at a stale
 * artifact. Every child starts without them, so a hostile environment cannot
 * turn a release into one focused check or a shared build.
 */
const INHERITED_SELECTORS = [
  "PG_BROWSER_CHECK",
  "PG_SKIP_BUILD",
  "PG_SCENARIO_DIST",
  "BASE_PATH",
  "VERIFICATION_BASE_REF",
];

export interface TreeState {
  head: string;
  branch: string;
  dirty: boolean;
  status: string;
}

export type Proof = "exact-head" | "dirty-tree" | "unstable";

export interface PlannedStep {
  name: string;
  command: string;
  args: string[];
  mode: string;
  env: NodeJS.ProcessEnv;
}

export interface PlanContext {
  tmp: string;
  inherited: NodeJS.ProcessEnv;
  playwright: string | null;
  /** The commit the semantic gate compares removed coverage against. */
  base: string;
}

interface StepResult {
  name: string;
  command: string;
  mode: string;
  ms: number;
  ok: boolean;
  exitCode: number | null;
  log: string;
}

const results: StepResult[] = [];

// npm is a .cmd shim on Windows, which execFile cannot start without a shell.
// The CLI script beside node runs everywhere and keeps arguments unquoted.
const npmCli = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
const npmInvocation = existsSync(npmCli) ? [process.execPath, npmCli] : ["npm"];

/** The start or end state of the tree the run proves. */
export function readTree(): TreeState {
  const git = (args: string[]) =>
    spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();
  const status = git(["status", "--porcelain"]);
  return {
    head: git(["rev-parse", "HEAD"]),
    branch: git(["branch", "--show-current"]),
    dirty: status.length > 0,
    status,
  };
}

/**
 * A run proves the start commit only when HEAD and the tree stayed the same.
 * Uncommitted work can pass every check, but it is not exact-HEAD proof.
 */
export function proofOf(start: TreeState, end: TreeState): Proof {
  if (start.head !== end.head || start.status !== end.status) return "unstable";
  return start.dirty ? "dirty-tree" : "exact-head";
}

/** A child environment with no inherited selector and a private temp root. */
export function baseEnv(
  inherited: NodeJS.ProcessEnv,
  tmp: string,
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...inherited };
  for (const name of INHERITED_SELECTORS) delete env[name];
  env.TMPDIR = tmp;
  env.TEMP = tmp;
  env.TMP = tmp;
  return Object.assign(env, extra);
}

/**
 * The steps one level runs, with the environment and the browser mode each one
 * actually gets. Kept pure so the hostile-environment regression can read it.
 */
export function planSteps(level: string, wanted: string[], ctx: PlanContext): PlannedStep[] {
  const shared: NodeJS.ProcessEnv = { VERIFICATION_BASE_REF: ctx.base };
  if (ctx.playwright) shared.PLAYWRIGHT_MODULE = ctx.playwright;
  if (ctx.inherited.PG_SCENARIO_WORKERS)
    shared.PG_SCENARIO_WORKERS = ctx.inherited.PG_SCENARIO_WORKERS;
  const env = (extra: NodeJS.ProcessEnv = {}) =>
    baseEnv(ctx.inherited, ctx.tmp, { ...shared, ...extra });
  const npm = (script: string): PlannedStep => ({
    name: script.replace(/:/g, "-"),
    command: npmInvocation[0],
    args: [...npmInvocation.slice(1), "run", script],
    mode: "full",
    env: env(),
  });
  const local = (name: string, file: string, args: string[], mode = "full"): PlannedStep => ({
    name,
    command: process.execPath,
    args: [join(scripts, file), ...args],
    mode,
    env: env(),
  });
  const suite = (name: string, file: string): PlannedStep => ({
    name,
    command: process.execPath,
    args: ["--test", join(scripts, file)],
    mode: "full",
    env: env(),
  });
  const browser = (check: string | null): PlannedStep => ({
    name: check ? `browser-${check}` : "browser-full",
    command: process.execPath,
    args: [join(scripts, "browser-check.ts")],
    mode: check ? `focused:${check}` : "full",
    env: env(check ? { PG_BROWSER_CHECK: check } : {}),
  });

  if (level === "focused") return wanted.map((check) => browser(check));

  if (level === "pr") {
    return [
      npm("typecheck"),
      npm("lint"),
      npm("format:check"),
      npm("test"),
      suite("helper-tests", "verification/verify-grimoria.test.ts"),
      local("semantic-verified", "verification/gates.ts", ["--scope=verified"]),
      local("manifest-current", "verification/test-index.ts", ["--check"]),
      ...wanted.map((check) => browser(check)),
    ];
  }

  return [
    npm("verify"),
    suite("helper-tests", "verification/verify-grimoria.test.ts"),
    local("semantic-all", "verification/gates.ts", ["--scope=all"]),
    local("scenarios", "run-scenarios.ts", [], "self-built-artifact"),
    browser(null),
    local("version", "check-version.ts", []),
    npm("release:preflight"),
  ];
}

/** The commit the semantic gate compares against, from the branch's own base. */
function verificationBase(): string {
  for (const ref of ["origin/dev", "origin/main"]) {
    const result = spawnSync("git", ["merge-base", "HEAD", ref], { cwd: root, encoding: "utf8" });
    const base = result.status === 0 ? result.stdout.trim() : "";
    if (base) return base;
  }
  return "HEAD^";
}

/**
 * Resolves the Playwright ESM entry the harness imports. The harness turns
 * PLAYWRIGHT_MODULE into a file URL and destructures named exports, so it needs
 * the ESM entry: the package's CJS `index.js` has no `chromium` named export.
 */
function playwrightModule(): string | null {
  const declared = process.env.PLAYWRIGHT_MODULE;
  if (declared && existsSync(declared)) return declared;
  try {
    const require = createRequire(join(root, "scripts/browser-check.ts"));
    const cjs = require.resolve("playwright");
    const esm = join(dirname(cjs), "index.mjs");
    return existsSync(esm) ? esm : cjs;
  } catch {
    return null;
  }
}

export async function step(planned: PlannedStep): Promise<StepResult> {
  const started = Date.now();
  const shown = [planned.command, ...planned.args].map((part) =>
    /[\s"]/.test(part) ? JSON.stringify(part) : part,
  );
  const logPath = join(
    runDir,
    `${String(results.length + 1).padStart(2, "0")}-${planned.name}.log`,
  );
  let output = `$ ${shown.join(" ")}\nstarted ${new Date().toISOString()}\nmode ${planned.mode}\n\n`;
  let ok = true;
  let exitCode: number | null = 0;
  try {
    const { stdout, stderr } = await run(planned.command, planned.args, {
      cwd: root,
      timeout: 30 * 60 * 1000,
      maxBuffer: 64 * 1024 * 1024,
      env: planned.env,
    });
    output += stdout + (stderr ? `\n[stderr]\n${stderr}` : "");
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; code?: number | null };
    ok = false;
    exitCode = typeof failed.code === "number" ? failed.code : 1;
    output += (failed.stdout || "") + (failed.stderr ? `\n[stderr]\n${failed.stderr}` : "");
  }
  const result: StepResult = {
    name: planned.name,
    command: shown.join(" "),
    mode: planned.mode,
    ms: Date.now() - started,
    ok,
    exitCode,
    log: logPath,
  };
  await writeFile(logPath, output);
  results.push(result);
  console.log(
    `${ok ? "PASS" : "FAIL"} ${planned.name} (${result.ms} ms, ${planned.mode}) -> ${logPath}`,
  );
  return result;
}

/** Copies this run's screenshots beside its logs so cleanup cannot eat them. */
async function collectScreenshots(): Promise<void> {
  if (!existsSync(shotsDir)) return;
  const target = join(runDir, "screenshots");
  await mkdir(target, { recursive: true });
  for (const entry of await readdir(shotsDir)) {
    if (entry.endsWith(".png")) await copyFile(join(shotsDir, entry), join(target, entry));
  }
}

/**
 * Copies failure captures out of the temp tree. The scenario runner keeps its
 * failure screenshots inside TMPDIR on failure; that tree is deleted on success
 * only, but a failing run must still show its captures at a stable path.
 */
async function collectFailureCaptures(): Promise<string[]> {
  if (!existsSync(runTmp)) return [];
  const target = join(runDir, "captures");
  const saved: string[] = [];
  for (const entry of await readdir(runTmp)) {
    if (!entry.startsWith("pg-scenarios-")) continue;
    const source = join(runTmp, entry);
    await cp(source, join(target, entry), { recursive: true });
    saved.push(join(target, entry));
  }
  return saved;
}

async function finish(level: string, start: TreeState): Promise<number> {
  const end = readTree();
  const proof = proofOf(start, end);
  const failed = results.filter((result) => !result.ok);
  // A failing step's leftovers are evidence, so copy them out before cleanup.
  const captures = failed.length ? await collectFailureCaptures() : [];
  await writeFile(
    join(runDir, "evidence.json"),
    JSON.stringify(
      {
        level,
        run: runId,
        proof,
        start: { head: start.head, branch: start.branch, dirty: start.dirty },
        end: { head: end.head, dirty: end.dirty },
        finishedAt: new Date().toISOString(),
        results,
        failed: failed.map((result) => result.name),
        captures,
      },
      null,
      2,
    ) + "\n",
  );
  // Only a green run discards its temp tree. A failure keeps it at the recorded
  // path, and the copies above keep the images readable either way.
  if (!failed.length) await rm(runTmp, { recursive: true, force: true });
  console.log(`\n${results.length - failed.length}/${results.length} steps passed.`);
  console.log(`Evidence: ${runDir}`);
  console.log(
    `Proof: ${proof} at ${start.head.slice(0, 12)}${start.dirty ? " (dirty tree)" : " (clean tree)"}`,
  );
  if (failed.length) {
    console.log(`Failed: ${failed.map((result) => result.name).join(", ")}`);
    if (captures.length) console.log(`Failure captures: ${captures.join(", ")}`);
    return 1;
  }
  if (proof === "unstable") {
    console.log("HEAD or the worktree changed during the run; this run is not a proof.");
    return 1;
  }
  return 0;
}

function chromiumBuilds(): string[] {
  const bases = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "ms-playwright") : "",
    join(process.env.HOME || "", "Library", "Caches", "ms-playwright"),
    join(process.env.HOME || "", ".cache", "ms-playwright"),
  ].filter((path): path is string => Boolean(path));
  for (const cache of bases) {
    if (!existsSync(cache)) continue;
    const builds = readdirSync(cache).filter((entry) => entry.startsWith("chromium-"));
    if (builds.length) return builds.map((build) => join(cache, build));
  }
  return [];
}

async function doctor(): Promise<number> {
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const playwright = playwrightModule();
  const browsers = chromiumBuilds();
  const distIndex = join(root, "dist/index.html");
  const projectBase = existsSync(distIndex)
    ? readFileSync(distIndex, "utf8").includes("/pocket/")
    : false;

  const checks: Array<{ name: string; ok: boolean; detail: string; info?: true }> = [
    { name: "node >= 26", ok: nodeMajor >= 26, detail: `node ${process.versions.node}` },
    {
      name: "dependencies installed",
      ok: existsSync(join(root, "node_modules/vite")),
      detail: "node_modules/vite",
    },
    {
      name: "playwright resolvable",
      ok: playwright !== null,
      detail: playwright ?? "set PLAYWRIGHT_MODULE to an installed playwright/index.mjs",
    },
    {
      name: "chromium downloaded",
      ok: browsers.length > 0,
      detail: browsers.join(", ") || "no chromium-* in the Playwright cache",
    },
    {
      name: "dist is a project-subpath build",
      ok: projectBase,
      detail: projectBase
        ? "dist/index.html references /pocket/"
        : "absent or root-base; the runners build their own artifact, so this is informational",
      info: true,
    },
  ];

  for (const check of checks) {
    const verdict = check.ok ? "PASS" : check.info ? "INFO" : "FAIL";
    console.log(`${verdict} ${check.name}: ${check.detail}`);
  }
  const blocking = checks.filter((check) => !check.ok && !check.info);
  if (blocking.length) {
    console.log(`\nNot worth driving: ${blocking.map((check) => check.name).join(", ")}.`);
    return 1;
  }
  console.log("\nEnvironment healthy: the focused, PR and release levels can run.");
  return 0;
}

async function main(): Promise<number> {
  const [level = "doctor", ...wanted] = process.argv.slice(2).filter((a) => !a.startsWith("-"));

  if (level === "doctor") return doctor();
  if (level !== "focused" && level !== "pr" && level !== "release") {
    console.error(`Unknown level: ${level}. Use doctor, focused, pr or release.`);
    return 2;
  }
  if (level === "focused" && !wanted.length) {
    console.error("focused needs at least one browser check name; see SKILL.md.");
    return 2;
  }

  const start = readTree();
  await mkdir(runTmp, { recursive: true });
  const playwright = playwrightModule();
  if (!playwright) {
    console.error("Playwright is not resolvable. Run `doctor` and set PLAYWRIGHT_MODULE.");
    return 2;
  }
  const planned = planSteps(level, wanted, {
    tmp: runTmp,
    inherited: process.env,
    playwright,
    base: verificationBase(),
  });
  for (const one of planned) await step(one);
  await collectScreenshots();
  return finish(level, start);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    },
  );
}
