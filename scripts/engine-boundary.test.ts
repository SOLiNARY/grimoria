// verify-gate: run by npm run verify
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const boundary = JSON.parse(readFileSync(resolve(ROOT, "contracts/engine-boundary.json"), "utf8"));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") || entry.name.endsWith(".tsx") ? [path] : [];
  });
}

test("no second engine remains in the source or the build", () => {
  assert.equal(existsSync(resolve(ROOT, "Cargo.toml")), false);
  assert.equal(existsSync(resolve(ROOT, "rust-toolchain.toml")), false);
  const scripts = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")).scripts as Record<
    string,
    string
  >;
  for (const [name, command] of Object.entries(scripts)) {
    assert.doesNotMatch(name, /cargo|wasm|engine/i, name);
    assert.doesNotMatch(
      command,
      /\bcargo\b|\bwasm\b|engine:build|build-engine-asset|engine-asset/i,
      name,
    );
  }
  const hits = sourceFiles(resolve(ROOT, "src")).filter((path) =>
    /pg\.engine|WebAssembly|engine-asset/.test(readFileSync(path, "utf8")),
  );
  assert.deepEqual(hits, [], "source still selects or loads a second engine");
});

test("the engine boundary names only source files that exist", () => {
  assert.equal(boundary.schemaVersion, 1);
  const paths = Object.values(boundary.boundary) as string[];
  assert.ok(paths.length >= 8);
  for (const path of paths) assert.ok(existsSync(resolve(ROOT, path)), path);
});

test("the boundary records its invariants and the conformance pilot status", () => {
  assert.ok(boundary.invariants.length >= 4);
  assert.ok(["ready", "blocked"].includes(boundary.conformancePilot.status));
  if (boundary.conformancePilot.status === "blocked")
    assert.ok(boundary.conformancePilot.reason.length > 40);
  if (boundary.conformancePilot.status === "ready")
    assert.ok(existsSync(resolve(ROOT, boundary.conformancePilot.fixture)));
});
