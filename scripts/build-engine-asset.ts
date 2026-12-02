// Produces the production engine asset for `dist/engine`: a release
// `wasm32-unknown-unknown` build of `grimoria-wasm`, web-target wasm-bindgen
// glue and a manifest carrying the SHA-256 and contract versions.
//
// This is deliberately outside `npm run verify` and the Vite build: the JS CI
// job has no Rust toolchain and the TypeScript-only app must not request the
// asset. The toolchain is checked explicitly so a missing target or binding
// generator fails with a readable message instead of a cargo or exec error.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const WASM_TARGET = "wasm32-unknown-unknown";
export const WASM_BINDGEN_VERSION = "0.2.130";

const CRATE = "grimoria-wasm";
const OUT_NAME = "grimoria-wasm";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WIRE_SOURCE = "crates/grimoria-wire/src/dto.rs";
const CONTRACT_SOURCE = "crates/grimoria-wire/src/lib.rs";

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: { cwd?: string },
) => CommandResult;

export interface BuildEngineAssetOptions {
  root?: string;
  outDir?: string;
  run?: CommandRunner;
}

export interface BuildEngineAssetResult {
  assetHash: string;
  file: string;
  glue: string;
  assetBytes: number;
}

const defaultRun: CommandRunner = (command, args, options = {}) => {
  const result = spawnSync(command, args, { cwd: options.cwd, encoding: "utf8" });
  const stderr = result.stderr ?? "";
  const detail = result.error ? `${stderr}${result.error.message}` : stderr;
  return { status: result.status, stdout: result.stdout ?? "", stderr: detail };
};

function failure(command: string, args: string[], result: CommandResult): never {
  const detail = (result.stderr || result.stdout || `exit ${result.status}`).trim().slice(-2000);
  throw new Error(`${command} ${args.join(" ")} failed: ${detail}`);
}

function ensureToolchain(root: string, run: CommandRunner): void {
  const cargo = run("cargo", ["--version"], { cwd: root });
  if (cargo.status !== 0) throw new Error("cargo is required to build the engine asset.");

  const rustupArgs = ["target", "list", "--installed"];
  const targets = run("rustup", rustupArgs, { cwd: root });
  if (targets.status !== 0) {
    throw new Error(`Cannot verify the Rust target ${WASM_TARGET}: rustup is not available.`);
  }
  const installed = targets.stdout.split(/\r?\n/).map((line) => line.trim());
  if (!installed.includes(WASM_TARGET)) {
    throw new Error(
      `The Rust target ${WASM_TARGET} is not installed; run: rustup target add ${WASM_TARGET}`,
    );
  }

  const bindgenArgs = ["--version"];
  const bindgen = run("wasm-bindgen", bindgenArgs, { cwd: root });
  if (bindgen.status !== 0) {
    throw new Error(`wasm-bindgen ${WASM_BINDGEN_VERSION} is required to build the engine asset.`);
  }
  const version = `${bindgen.stdout}${bindgen.stderr}`.match(/wasm-bindgen\s+(\d+\.\d+\.\d+)/)?.[1];
  if (version !== WASM_BINDGEN_VERSION) {
    throw new Error(
      `wasm-bindgen ${WASM_BINDGEN_VERSION} is required, found ${version ?? "an unknown version"}.`,
    );
  }
}

async function readVersion(
  root: string,
  relative: string,
  pattern: RegExp,
  label: string,
): Promise<number> {
  const text = await readFile(join(root, relative), "utf8");
  const value = text.match(pattern)?.[1];
  if (value === undefined) throw new Error(`Cannot read ${label} from ${relative}.`);
  return Number(value);
}

async function removeStale(outDir: string): Promise<void> {
  const names = await readdir(outDir).catch(() => [] as string[]);
  for (const name of names) {
    if (/^grimoria-wasm-.*\.(?:wasm|js)$/.test(name)) await unlink(join(outDir, name));
  }
}

/**
 * Builds the asset into `outDir` (default `dist/engine`) and returns the
 * manifest identity. `run` and `root` are injectable so the unit test can use
 * a cargo/wasm-bindgen shim without the real toolchain.
 */
export async function buildEngineAsset(
  options: BuildEngineAssetOptions = {},
): Promise<BuildEngineAssetResult> {
  const root = options.root ?? ROOT;
  const outDir = options.outDir ?? resolve(root, "dist/engine");
  const run = options.run ?? defaultRun;

  ensureToolchain(root, run);

  const cargoArgs = [
    "build",
    "--release",
    "--target",
    WASM_TARGET,
    "--package",
    CRATE,
    "--locked",
    "--offline",
  ];
  const build = run("cargo", cargoArgs, { cwd: root });
  if (build.status !== 0) failure("cargo", cargoArgs, build);

  const compiled = join(root, "target", WASM_TARGET, "release", "grimoria_wasm.wasm");
  const bindings = await mkdtemp(join(tmpdir(), "grimoria-wasm-"));
  try {
    const bindgenArgs = [
      "--target",
      "web",
      "--out-dir",
      bindings,
      "--out-name",
      OUT_NAME,
      compiled,
    ];
    const generated = run("wasm-bindgen", bindgenArgs, { cwd: root });
    if (generated.status !== 0) failure("wasm-bindgen", bindgenArgs, generated);

    const wasm = await readFile(join(bindings, `${OUT_NAME}_bg.wasm`));
    const assetHash = createHash("sha256").update(wasm).digest("hex");
    const prefix = `${OUT_NAME}-${assetHash.slice(0, 16)}`;
    const file = `${prefix}.wasm`;
    const glueName = `${prefix}.js`;
    const glue = (await readFile(join(bindings, `${OUT_NAME}.js`), "utf8")).replaceAll(
      `${OUT_NAME}_bg.wasm`,
      file,
    );

    const wireVersion = await readVersion(
      root,
      WIRE_SOURCE,
      /pub const WIRE_VERSION: u32 = (\d+);/,
      "WIRE_VERSION",
    );
    const handleVersion = await readVersion(
      root,
      CONTRACT_SOURCE,
      /pub const HANDLE_VERSION: u32 = (\d+);/,
      "HANDLE_VERSION",
    );
    const contractVersion = await readVersion(
      root,
      CONTRACT_SOURCE,
      /pub const CONTRACT_VERSION: &str = "(\d+)";/,
      "CONTRACT_VERSION",
    );

    await mkdir(outDir, { recursive: true });
    await removeStale(outDir);
    await writeFile(join(outDir, file), wasm);
    await writeFile(join(outDir, glueName), glue);
    await writeFile(
      join(outDir, "manifest.json"),
      `${JSON.stringify(
        { contractVersion, wireVersion, handleVersion, file, glue: glueName, assetHash },
        null,
        2,
      )}\n`,
    );

    console.log(
      `Engine asset ${file}: ${wasm.length} B, sha256 ${assetHash}, ` +
        `wire ${wireVersion}, handle ${handleVersion}, contract ${contractVersion}.`,
    );
    return { assetHash, file, glue: glueName, assetBytes: wasm.length };
  } finally {
    await rm(bindings, { recursive: true, force: true });
  }
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  await buildEngineAsset().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
