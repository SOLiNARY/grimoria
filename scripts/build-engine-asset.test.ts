import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WASM_BINDGEN_VERSION,
  WASM_TARGET,
  buildEngineAsset,
  type CommandResult,
  type CommandRunner,
} from "./build-engine-asset.ts";

const FINAL_WASM = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 9, 9]);

interface Fixture {
  root: string;
  run: CommandRunner;
  commands: string[][];
}

async function fixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "engine-asset-"));
  await mkdir(join(root, "crates/grimoria-wire/src"), { recursive: true });
  await writeFile(
    join(root, "crates/grimoria-wire/src/dto.rs"),
    "pub const WIRE_VERSION: u32 = 1;\n",
  );
  await writeFile(
    join(root, "crates/grimoria-wire/src/lib.rs"),
    'pub const HANDLE_VERSION: u32 = 1;\npub const CONTRACT_VERSION: &str = "1";\n',
  );

  const commands: string[][] = [];
  const run: CommandRunner = (command, args): CommandResult => {
    commands.push([command, ...args]);
    if (command === "cargo" && args[0] === "--version") {
      return { status: 0, stdout: "cargo 1.98.1\n", stderr: "" };
    }
    if (command === "rustup" && args[0] === "target") {
      return { status: 0, stdout: `${WASM_TARGET}\n`, stderr: "" };
    }
    if (command === "wasm-bindgen" && args[0] === "--version") {
      return { status: 0, stdout: `wasm-bindgen ${WASM_BINDGEN_VERSION}\n`, stderr: "" };
    }
    if (command === "cargo" && args[0] === "build") {
      const release = join(root, "target", WASM_TARGET, "release");
      mkdirSync(release, { recursive: true });
      writeFileSync(join(release, "grimoria_wasm.wasm"), FINAL_WASM);
      return { status: 0, stdout: "built\n", stderr: "" };
    }
    if (command === "wasm-bindgen") {
      const outDir = args[args.indexOf("--out-dir") + 1]!;
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "grimoria-wasm_bg.wasm"), FINAL_WASM);
      writeFileSync(
        join(outDir, "grimoria-wasm.js"),
        "export default async function init(input) { return input; }\n" +
          "const url = new URL('grimoria-wasm_bg.wasm', import.meta.url);\n",
      );
      return { status: 0, stdout: "", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: `unexpected ${command} ${args.join(" ")}` };
  };
  return { root, run, commands };
}

test("the build emits a hashed asset, glue and a manifest of the pinned versions", async () => {
  const { root, run, commands } = await fixture();
  try {
    const outDir = join(root, "dist/engine");
    const result = await buildEngineAsset({ root, outDir, run });

    const expectedHash = createHash("sha256").update(FINAL_WASM).digest("hex");
    assert.equal(result.assetHash, expectedHash);
    assert.equal(result.file, `grimoria-wasm-${expectedHash.slice(0, 16)}.wasm`);

    const wasm = await readFile(join(outDir, result.file));
    assert.deepEqual([...wasm], [...FINAL_WASM]);

    const glue = await readFile(join(outDir, result.glue), "utf8");
    assert.ok(glue.includes(result.file));
    assert.ok(!glue.includes("grimoria-wasm_bg.wasm"));

    const manifest = JSON.parse(await readFile(join(outDir, "manifest.json"), "utf8"));
    assert.deepEqual(manifest, {
      contractVersion: 1,
      wireVersion: 1,
      handleVersion: 1,
      file: result.file,
      glue: result.glue,
      assetHash: expectedHash,
    });

    const build = commands.find((command) => command[0] === "cargo" && command[1] === "build");
    assert.ok(build);
    assert.ok(build.includes("--release"));
    assert.ok(build.includes(WASM_TARGET));
    assert.ok(build.includes("grimoria-wasm"));
    const bindgen = commands.find(
      (command) => command[0] === "wasm-bindgen" && command[1] === "--target",
    );
    assert.ok(bindgen);
    assert.ok(bindgen.includes("web"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a missing wasm32 target fails explicitly", async () => {
  const { root, run } = await fixture();
  try {
    const withoutTarget: CommandRunner = (command, args) =>
      command === "rustup" && args[0] === "target"
        ? { status: 0, stdout: "x86_64-pc-windows-msvc\n", stderr: "" }
        : run(command, args);
    await assert.rejects(
      buildEngineAsset({ root, outDir: join(root, "dist/engine"), run: withoutTarget }),
      new RegExp(WASM_TARGET),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a missing wasm-bindgen fails explicitly", async () => {
  const { root, run } = await fixture();
  try {
    const withoutBindgen: CommandRunner = (command, args) =>
      command === "wasm-bindgen"
        ? { status: 1, stdout: "", stderr: "not found" }
        : run(command, args);
    await assert.rejects(
      buildEngineAsset({ root, outDir: join(root, "dist/engine"), run: withoutBindgen }),
      /wasm-bindgen/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a mismatched wasm-bindgen version fails explicitly", async () => {
  const { root, run } = await fixture();
  try {
    const wrongVersion: CommandRunner = (command, args) =>
      command === "wasm-bindgen" && args[0] === "--version"
        ? { status: 0, stdout: "wasm-bindgen 0.2.129\n", stderr: "" }
        : run(command, args);
    await assert.rejects(
      buildEngineAsset({ root, outDir: join(root, "dist/engine"), run: wrongVersion }),
      new RegExp(WASM_BINDGEN_VERSION.replaceAll(".", "\\.")),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
