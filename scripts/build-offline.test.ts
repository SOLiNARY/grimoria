import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const SCRIPT = fileURLToPath(new URL("./build-offline.ts", import.meta.url));
const SCOPE = "https://example.test/app/";

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pg-offline-"));
  await mkdir(join(root, "assets"), { recursive: true });
  await mkdir(join(root, "engine"), { recursive: true });
  await writeFile(join(root, "index.html"), "<!doctype html>");
  await writeFile(join(root, "assets/app.js"), "app");
  await writeFile(join(root, "engine/manifest.json"), "{}");
  await writeFile(join(root, "engine/grimoria.wasm"), "wasm");
  await writeFile(join(root, "engine/grimoria.js"), "glue");
  return root;
}

async function build(root: string): Promise<string> {
  execFileSync(process.execPath, [SCRIPT, "--root", root, "--out", join(root, "sw.js")], {
    encoding: "utf8",
  });
  return readFile(join(root, "sw.js"), "utf8");
}

interface CacheStore {
  put(request: string | { url: string }, response: Response): Promise<void>;
  match(request: string | { url: string }): Promise<Response | undefined>;
  addAll(): Promise<void>;
  keys(): Promise<{ url: string }[]>;
  delete(request: string | { url: string }): Promise<boolean>;
}

function key(request: string | { url: string }): string {
  return typeof request === "string" ? request : request.url;
}

/** The reply crosses the vm realm, so narrow its shape instead of casting it. */
function repliedOk(value: unknown): boolean | undefined {
  if (typeof value !== "object" || value === null || !("ok" in value)) return undefined;
  return typeof value.ok === "boolean" ? value.ok : undefined;
}

function harness(source: string, network: Map<string, Uint8Array>) {
  const handlers = new Map<string, (event: Record<string, unknown>) => void>();
  const stores = new Map<string, Map<string, { bytes: Uint8Array; status: number }>>();
  const fetched: string[] = [];
  const store = (name: string) => {
    const existing = stores.get(name);
    if (existing) return existing;
    const created = new Map<string, { bytes: Uint8Array; status: number }>();
    stores.set(name, created);
    return created;
  };
  const cache = (name: string): CacheStore => ({
    async put(request, response) {
      store(name).set(key(request), {
        bytes: new Uint8Array(await response.arrayBuffer()),
        status: response.status,
      });
    },
    async match(request) {
      const hit = store(name).get(key(request));
      return hit ? new Response(hit.bytes.slice().buffer, { status: hit.status }) : undefined;
    },
    async addAll() {},
    async keys() {
      return [...store(name).keys()].map((url) => ({ url }));
    },
    async delete(request) {
      return store(name).delete(key(request));
    },
  });
  const context = {
    self: {
      location: { origin: new URL(SCOPE).origin },
      registration: { scope: SCOPE },
      clients: { matchAll: async () => [] },
      addEventListener: (type: string, handler: (event: never) => void) => {
        handlers.set(type, handler as (event: Record<string, unknown>) => void);
      },
    },
    caches: {
      open: async (name: string) => cache(name),
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
    },
    fetch: async (request: string | { url: string }) => {
      const url = key(request);
      fetched.push(url);
      const bytes = network.get(url);
      return bytes
        ? new Response(bytes.slice().buffer, { status: 200 })
        : new Response(null, { status: 404 });
    },
    crypto,
    Response,
    Request,
    URL,
  };
  vm.runInNewContext(source, context);
  return { handlers, stores, fetched, store };
}

test("the precache excludes every engine asset and keeps the shell", async () => {
  const root = await fixture();
  try {
    const source = await build(root);
    const match = source.match(/const ASSETS = (\[[\s\S]*?\]);/);
    assert.ok(match, "the generated worker declares ASSETS");
    const assets = JSON.parse(match[1]!) as string[];
    assert.ok(assets.includes("./"));
    assert.ok(assets.includes("assets/app.js"));
    assert.deepEqual(
      assets.filter((path) => path.startsWith("engine")),
      [],
    );
    assert.ok(source.includes('const ENGINE_CACHE = "pg-engine:" + SCOPE;'));
    assert.ok(source.includes('data.type === "cache-engine"'));
    assert.ok(source.includes("event.request.url.startsWith(ENGINE_PREFIX)"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function messageHarness(source: string, hash: string, network: Map<string, Uint8Array>) {
  const run = harness(source, network);
  const replies: unknown[] = [];
  let pending: Promise<void> = Promise.resolve();
  const event = {
    data: {
      type: "cache-engine",
      manifestUrl: `${SCOPE}engine/manifest.json`,
      assetUrl: `${SCOPE}engine/grimoria.wasm`,
      glueUrl: `${SCOPE}engine/grimoria.js`,
      hash,
    },
    ports: [{ postMessage: (value: unknown) => replies.push(value) }],
    waitUntil: (promise: Promise<void>) => {
      pending = promise;
    },
  };
  run.handlers.get("message")!(event);
  await pending;
  return { ...run, replies };
}

test("a verified hash fills the engine cache and replies success", async () => {
  const root = await fixture();
  try {
    const source = await build(root);
    const wasm = new TextEncoder().encode("wasm-bytes");
    const hash = createHash("sha256").update(wasm).digest("hex");
    const network = new Map<string, Uint8Array>([
      [`${SCOPE}engine/manifest.json`, new TextEncoder().encode("{}")],
      [`${SCOPE}engine/grimoria.wasm`, wasm],
      [`${SCOPE}engine/grimoria.js`, new TextEncoder().encode("glue")],
    ]);
    const { stores, replies } = await messageHarness(source, hash, network);

    assert.equal(repliedOk(replies[0]), true);
    const engine = stores.get(`pg-engine:${SCOPE}`);
    assert.ok(engine);
    assert.deepEqual([...engine.keys()].sort(), [
      `${SCOPE}engine/grimoria.js`,
      `${SCOPE}engine/grimoria.wasm`,
      `${SCOPE}engine/manifest.json`,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a mismatched hash replies failure and caches nothing", async () => {
  const root = await fixture();
  try {
    const source = await build(root);
    const network = new Map<string, Uint8Array>([
      [`${SCOPE}engine/manifest.json`, new TextEncoder().encode("{}")],
      [`${SCOPE}engine/grimoria.wasm`, new TextEncoder().encode("wasm-bytes")],
      [`${SCOPE}engine/grimoria.js`, new TextEncoder().encode("glue")],
    ]);
    const { stores, replies } = await messageHarness(source, "0".repeat(64), network);

    assert.equal(repliedOk(replies[0]), false);
    assert.equal(replies.length, 1);
    assert.equal(stores.get(`pg-engine:${SCOPE}`)?.size ?? 0, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a cached engine asset is served before the network", async () => {
  const root = await fixture();
  try {
    const source = await build(root);
    const wasm = new TextEncoder().encode("wasm-bytes");
    const hash = createHash("sha256").update(wasm).digest("hex");
    const network = new Map<string, Uint8Array>([
      [`${SCOPE}engine/manifest.json`, new TextEncoder().encode("{}")],
      [`${SCOPE}engine/grimoria.wasm`, wasm],
      [`${SCOPE}engine/grimoria.js`, new TextEncoder().encode("glue")],
    ]);
    const { handlers, store, fetched } = await messageHarness(source, hash, network);
    network.clear();
    fetched.length = 0;
    store(`pg-engine:${SCOPE}`);

    let response: Promise<Response> | undefined;
    handlers.get("fetch")!({
      request: new Request(`${SCOPE}engine/grimoria.wasm`),
      clientId: "",
      respondWith: (promise: Promise<Response>) => {
        response = promise;
      },
      waitUntil() {},
    });
    const served = await response!;
    assert.equal(served.status, 200);
    assert.equal(new TextDecoder().decode(await served.arrayBuffer()), "wasm-bytes");
    assert.deepEqual(fetched, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
