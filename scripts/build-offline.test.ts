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
  const writes: { op: string; url: string; before: string[] }[] = [];
  const store = (name: string) => {
    const existing = stores.get(name);
    if (existing) return existing;
    const created = new Map<string, { bytes: Uint8Array; status: number }>();
    stores.set(name, created);
    return created;
  };
  const cache = (name: string): CacheStore => ({
    async put(request, response) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      // Record the cache state a concurrent reader could observe right before
      // this write, so a test can prove the manifest never names an asset that
      // is not beside it yet.
      writes.push({ op: "put", url: key(request), before: [...store(name).keys()] });
      store(name).set(key(request), { bytes, status: response.status });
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
      writes.push({ op: "delete", url: key(request), before: [...store(name).keys()] });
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
    TextDecoder,
  };
  vm.runInNewContext(source, context);
  return { handlers, stores, fetched, store, writes };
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

async function messageHarness(
  source: string,
  hash: string,
  network: Map<string, Uint8Array>,
  urls: { asset?: string; glue?: string } = {},
) {
  const run = harness(source, network);
  const replies: unknown[] = [];
  let pending: Promise<void> = Promise.resolve();
  const event = {
    data: {
      type: "cache-engine",
      manifestUrl: `${SCOPE}engine/manifest.json`,
      assetUrl: urls.asset ?? `${SCOPE}engine/grimoria.wasm`,
      glueUrl: urls.glue ?? `${SCOPE}engine/grimoria.js`,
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

test("a deploy is fetched, verified and stored as one set before the manifest is served", async () => {
  const root = await fixture();
  try {
    const source = await build(root);
    const first = new TextEncoder().encode("first-wasm");
    const firstHash = createHash("sha256").update(first).digest("hex");
    const manifestUrl = SCOPE + "engine/manifest.json";
    const network = new Map<string, Uint8Array>([
      [
        manifestUrl,
        new TextEncoder().encode(
          JSON.stringify({
            file: "grimoria-first.wasm",
            glue: "grimoria-first.js",
            assetHash: firstHash,
          }),
        ),
      ],
      [SCOPE + "engine/grimoria-first.wasm", first],
      [SCOPE + "engine/grimoria-first.js", new TextEncoder().encode("first-glue")],
    ]);
    const { handlers, store, writes } = await messageHarness(source, firstHash, network, {
      asset: SCOPE + "engine/grimoria-first.wasm",
      glue: SCOPE + "engine/grimoria-first.js",
    });
    writes.length = 0;

    // A deploy publishes a new manifest with a new hashed asset set.
    const second = new TextEncoder().encode("second-wasm");
    const secondHash = createHash("sha256").update(second).digest("hex");
    const secondManifest = new TextEncoder().encode(
      JSON.stringify({
        file: "grimoria-second.wasm",
        glue: "grimoria-second.js",
        assetHash: secondHash,
      }),
    );
    network.set(manifestUrl, secondManifest);
    network.set(SCOPE + "engine/grimoria-second.wasm", second);
    network.set(SCOPE + "engine/grimoria-second.js", new TextEncoder().encode("second-glue"));

    let response: Promise<Response> | undefined;
    const background: Promise<unknown>[] = [];
    handlers.get("fetch")!({
      request: new Request(manifestUrl),
      clientId: "",
      respondWith: (promise: Promise<Response>) => {
        response = promise;
      },
      waitUntil: (promise: Promise<unknown>) => {
        background.push(promise);
      },
    });
    const served = await response!;
    assert.equal(served.status, 200);
    // The boot keeps the cached manifest, so its own wasm is still present.
    assert.equal(
      new TextDecoder().decode(await served.arrayBuffer()),
      JSON.stringify({
        file: "grimoria-first.wasm",
        glue: "grimoria-first.js",
        assetHash: firstHash,
      }),
    );
    await Promise.all(background);

    // The manifest must be the last write of the set: writing it earlier
    // would expose a manifest whose wasm and glue are not stored yet. No prune
    // may run before the complete set exists.
    const engineWrites = writes.filter((write) => write.url.startsWith(SCOPE + "engine/"));
    const manifestWrites = engineWrites.filter((write) => write.url === manifestUrl);
    assert.ok(manifestWrites.length >= 1, "the refreshed manifest was never written");
    const lastPut = engineWrites.filter((write) => write.op === "put").at(-1);
    assert.equal(lastPut?.url, manifestUrl, "the manifest was not the last engine write");
    const firstManifest = engineWrites.findIndex((write) => write.url === manifestUrl);
    const prune = engineWrites.findIndex((write) => write.op === "delete");
    if (prune >= 0) {
      assert.ok(prune > firstManifest, "the engine cache was pruned before the new set was stored");
      // Nothing from the new set may be deleted by the prune.
      assert.ok(
        !engineWrites.slice(prune).some((write) => write.url.includes("second")),
        "the prune deleted part of the new set",
      );
    }
    // At the moment the manifest is written, its own assets are already there.
    assert.ok(
      manifestWrites[0]!.before.some((url) => url.endsWith("grimoria-second.wasm")),
      "the manifest was written before its wasm",
    );
    assert.ok(
      manifestWrites[0]!.before.some((url) => url.endsWith("grimoria-second.js")),
      "the manifest was written before its glue",
    );
    const engine = store("pg-engine:" + SCOPE);
    assert.deepEqual([...engine.keys()].sort(), [
      SCOPE + "engine/grimoria-second.js",
      SCOPE + "engine/grimoria-second.wasm",
      manifestUrl,
    ]);
    // The refreshed manifest names exactly the asset set beside it.
    assert.equal(
      new TextDecoder().decode(engine.get(manifestUrl)!.bytes),
      new TextDecoder().decode(secondManifest),
    );
    assert.deepEqual(engine.get(SCOPE + "engine/grimoria-second.wasm")!.bytes, second);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a failed deploy fetch keeps the previous engine set intact", async () => {
  const root = await fixture();
  try {
    const source = await build(root);
    const first = new TextEncoder().encode("first-wasm");
    const firstHash = createHash("sha256").update(first).digest("hex");
    const manifestUrl = SCOPE + "engine/manifest.json";
    const firstManifest = JSON.stringify({
      file: "grimoria-first.wasm",
      glue: "grimoria-first.js",
      assetHash: firstHash,
    });
    const network = new Map<string, Uint8Array>([
      [manifestUrl, new TextEncoder().encode(firstManifest)],
      [SCOPE + "engine/grimoria-first.wasm", first],
      [SCOPE + "engine/grimoria-first.js", new TextEncoder().encode("first-glue")],
    ]);
    const { handlers, store } = await messageHarness(source, firstHash, network, {
      asset: SCOPE + "engine/grimoria-first.wasm",
      glue: SCOPE + "engine/grimoria-first.js",
    });

    // The deployed manifest exists but its glue 404s.
    const second = new TextEncoder().encode("second-wasm");
    const secondHash = createHash("sha256").update(second).digest("hex");
    network.set(
      manifestUrl,
      new TextEncoder().encode(
        JSON.stringify({
          file: "grimoria-second.wasm",
          glue: "grimoria-second.js",
          assetHash: secondHash,
        }),
      ),
    );
    network.set(SCOPE + "engine/grimoria-second.wasm", second);

    let response: Promise<Response> | undefined;
    const background: Promise<unknown>[] = [];
    handlers.get("fetch")!({
      request: new Request(manifestUrl),
      clientId: "",
      respondWith: (promise: Promise<Response>) => {
        response = promise;
      },
      waitUntil: (promise: Promise<unknown>) => {
        background.push(promise);
      },
    });
    await response!;
    await Promise.all(background);

    const engine = store("pg-engine:" + SCOPE);
    assert.deepEqual([...engine.keys()].sort(), [
      SCOPE + "engine/grimoria-first.js",
      SCOPE + "engine/grimoria-first.wasm",
      manifestUrl,
    ]);
    assert.equal(new TextDecoder().decode(engine.get(manifestUrl)!.bytes), firstManifest);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an offline engine manifest falls back to the cached copy", async () => {
  const root = await fixture();
  try {
    const source = await build(root);
    const wasm = new TextEncoder().encode("wasm-bytes");
    const hash = createHash("sha256").update(wasm).digest("hex");
    const manifestUrl = `${SCOPE}engine/manifest.json`;
    const network = new Map<string, Uint8Array>([
      [manifestUrl, new TextEncoder().encode('{"file":"first.wasm"}')],
      [`${SCOPE}engine/grimoria.wasm`, wasm],
      [`${SCOPE}engine/grimoria.js`, new TextEncoder().encode("glue")],
    ]);
    const { handlers } = await messageHarness(source, hash, network);
    network.delete(manifestUrl);

    let response: Promise<Response> | undefined;
    handlers.get("fetch")!({
      request: new Request(manifestUrl),
      clientId: "",
      respondWith: (promise: Promise<Response>) => {
        response = promise;
      },
      waitUntil() {},
    });
    const served = await response!;
    assert.equal(served.status, 200);
    assert.equal(new TextDecoder().decode(await served.arrayBuffer()), '{"file":"first.wasm"}');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a new engine asset set retires the previous release from the cache", async () => {
  const root = await fixture();
  try {
    const source = await build(root);
    const first = new TextEncoder().encode("first-wasm");
    const second = new TextEncoder().encode("second-wasm");
    const firstHash = createHash("sha256").update(first).digest("hex");
    const secondHash = createHash("sha256").update(second).digest("hex");
    const network = new Map<string, Uint8Array>([
      [`${SCOPE}engine/manifest.json`, new TextEncoder().encode("{}")],
      [`${SCOPE}engine/grimoria.wasm`, first],
      [`${SCOPE}engine/grimoria.js`, new TextEncoder().encode("glue")],
    ]);
    const { handlers, store } = await messageHarness(source, firstHash, network);
    // A second release ships a new hashed file name, so the old one is stale.
    network.set(`${SCOPE}engine/grimoria-new.wasm`, second);
    network.set(`${SCOPE}engine/manifest.json`, new TextEncoder().encode('{"file":"new"}'));

    const reply: unknown[] = [];
    let pending: Promise<void> = Promise.resolve();
    handlers.get("message")!({
      data: {
        type: "cache-engine",
        manifestUrl: `${SCOPE}engine/manifest.json`,
        assetUrl: `${SCOPE}engine/grimoria-new.wasm`,
        glueUrl: `${SCOPE}engine/grimoria.js`,
        hash: secondHash,
      },
      ports: [{ postMessage: (value: unknown) => reply.push(value) }],
      waitUntil: (promise: Promise<void>) => {
        pending = promise;
      },
    });
    await pending;
    assert.equal(repliedOk(reply[0]), true);
    const engine = store(`pg-engine:${SCOPE}`);
    assert.deepEqual([...engine.keys()].sort(), [
      `${SCOPE}engine/grimoria-new.wasm`,
      `${SCOPE}engine/grimoria.js`,
      `${SCOPE}engine/manifest.json`,
    ]);
    assert.ok(
      ![...engine.keys()].some((url) => url.endsWith("grimoria.wasm")),
      "the retired asset stayed cached",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
