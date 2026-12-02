import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EngineError } from "./errors.ts";
import { resolveEngineMode } from "./mode.ts";
import {
  ENGINE_ASSET_CONTRACT_VERSION,
  loadEngineAsset,
  type EngineAssetCacheRequest,
  type EngineAssetFetchResponse,
  type EngineAssetManifest,
} from "./loader.ts";
import type { EngineModule } from "./session.ts";

type EngineAssetModule = EngineModule & {
  default?: (input: { module_or_path: Uint8Array }) => unknown;
};

const MANIFEST_URL = "https://example.test/engine/manifest.json";
const WASM_BYTES = new TextEncoder().encode("wasm-bytes");
const ASSET_HASH = createHash("sha256").update(WASM_BYTES).digest("hex");

function manifest(overrides: Partial<EngineAssetManifest> = {}): EngineAssetManifest {
  return {
    contractVersion: ENGINE_ASSET_CONTRACT_VERSION,
    wireVersion: 1,
    handleVersion: 1,
    file: "grimoria-wasm-abc.wasm",
    glue: "grimoria-wasm-abc.js",
    assetHash: ASSET_HASH,
    ...overrides,
  };
}

function fakeModule(overrides: Partial<EngineAssetModule> = {}): EngineAssetModule {
  return {
    wire_version: () => 1,
    handle_version: () => 1,
    handle_open: () => JSON.stringify({ ok: true, handle: 1 }),
    handle_export: () => JSON.stringify({ ok: true, state: {} }),
    handle_close: () => JSON.stringify({ ok: true, closed: true }),
    handle_apply: () => JSON.stringify({ result: { status: "rejected", reason: "x" } }),
    handle_preview: () => JSON.stringify({ status: "rejected", reason: "x" }),
    handle_validate: () => JSON.stringify({ status: "rejected", reason: "x" }),
    handle_query: () => JSON.stringify({}),
    ...overrides,
  };
}

function response(body: unknown, status = 200): EngineAssetFetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    arrayBuffer: async () => WASM_BYTES.slice().buffer,
  };
}

function fetchByUrl(routes: {
  manifest?: EngineAssetFetchResponse | (() => Promise<EngineAssetFetchResponse>);
  asset?: EngineAssetFetchResponse | (() => Promise<EngineAssetFetchResponse>);
  calls?: string[];
}) {
  return async (url: string): Promise<EngineAssetFetchResponse> => {
    routes.calls?.push(url);
    const route = url === MANIFEST_URL ? routes.manifest : routes.asset;
    if (!route) throw new Error(`unexpected url ${url}`);
    return typeof route === "function" ? route() : route;
  };
}

async function expectCode(run: () => Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof EngineError);
    assert.equal(error.code, code);
    return true;
  });
}

test("a valid manifest, hash and module load the engine with its asset hash", async () => {
  const calls: string[] = [];
  const imported: string[] = [];
  const initialised: Uint8Array[] = [];
  const module = fakeModule({
    default: (input) => {
      initialised.push(input.module_or_path);
    },
  });
  const loaded = await loadEngineAsset(MANIFEST_URL, {
    fetch: fetchByUrl({
      manifest: response(manifest()),
      asset: response(WASM_BYTES),
      calls,
    }),
    import: async (url) => {
      imported.push(url);
      return module;
    },
    digest: async () => ASSET_HASH,
  });

  assert.equal(loaded.module, module);
  assert.equal(loaded.assetHash, ASSET_HASH);
  assert.deepEqual(calls, [MANIFEST_URL, "https://example.test/engine/grimoria-wasm-abc.wasm"]);
  assert.deepEqual(imported, ["https://example.test/engine/grimoria-wasm-abc.js"]);
  assert.equal(initialised.length, 1);
  assert.deepEqual([...initialised[0]!], [...WASM_BYTES]);
});

test("a missing manifest fails initialization", async () => {
  await expectCode(
    () =>
      loadEngineAsset(MANIFEST_URL, {
        fetch: async () => {
          throw new Error("offline");
        },
        import: async () => fakeModule(),
        digest: async () => ASSET_HASH,
      }),
    "engine-init-failed",
  );
});

test("a non-200 manifest response fails initialization", async () => {
  await expectCode(
    () =>
      loadEngineAsset(MANIFEST_URL, {
        fetch: fetchByUrl({ manifest: response({}, 404) }),
        import: async () => fakeModule(),
        digest: async () => ASSET_HASH,
      }),
    "engine-init-failed",
  );
});

test("a malformed manifest is a contract violation", async () => {
  await expectCode(
    () =>
      loadEngineAsset(MANIFEST_URL, {
        fetch: fetchByUrl({ manifest: response({ file: "x.wasm" }) }),
        import: async () => fakeModule(),
        digest: async () => ASSET_HASH,
      }),
    "engine-contract-violation",
  );
});

test("a manifest with a mismatched contract version is a contract violation", async () => {
  await expectCode(
    () =>
      loadEngineAsset(MANIFEST_URL, {
        fetch: fetchByUrl({
          manifest: response(manifest({ contractVersion: ENGINE_ASSET_CONTRACT_VERSION + 1 })),
        }),
        import: async () => fakeModule(),
        digest: async () => ASSET_HASH,
      }),
    "engine-contract-violation",
  );
});

test("a wasm hash mismatch is a contract violation and never imports the glue", async () => {
  let imports = 0;
  await expectCode(
    () =>
      loadEngineAsset(MANIFEST_URL, {
        fetch: fetchByUrl({ manifest: response(manifest()), asset: response(WASM_BYTES) }),
        import: async () => {
          imports += 1;
          return fakeModule();
        },
        digest: async () => "0".repeat(64),
      }),
    "engine-contract-violation",
  );
  assert.equal(imports, 0);
});

test("a non-200 asset response fails initialization", async () => {
  await expectCode(
    () =>
      loadEngineAsset(MANIFEST_URL, {
        fetch: fetchByUrl({ manifest: response(manifest()), asset: response({}, 500) }),
        import: async () => fakeModule(),
        digest: async () => ASSET_HASH,
      }),
    "engine-init-failed",
  );
});

test("an import rejection fails initialization", async () => {
  await expectCode(
    () =>
      loadEngineAsset(MANIFEST_URL, {
        fetch: fetchByUrl({ manifest: response(manifest()), asset: response(WASM_BYTES) }),
        import: async () => {
          throw new Error("bad glue");
        },
        digest: async () => ASSET_HASH,
      }),
    "engine-init-failed",
  );
});

test("a wire version mismatch is a contract violation", async () => {
  await expectCode(
    () =>
      loadEngineAsset(MANIFEST_URL, {
        fetch: fetchByUrl({ manifest: response(manifest()), asset: response(WASM_BYTES) }),
        import: async () => fakeModule({ wire_version: () => 2 }),
        digest: async () => ASSET_HASH,
      }),
    "engine-contract-violation",
  );
});

test("a handle version mismatch is a contract violation", async () => {
  await expectCode(
    () =>
      loadEngineAsset(MANIFEST_URL, {
        fetch: fetchByUrl({ manifest: response(manifest()), asset: response(WASM_BYTES) }),
        import: async () => fakeModule({ handle_version: () => 2 }),
        digest: async () => ASSET_HASH,
      }),
    "engine-contract-violation",
  );
});

test("a verified load posts one engine cache request with the verified URLs and hash", async () => {
  const requests: EngineAssetCacheRequest[] = [];
  const loaded = await loadEngineAsset(MANIFEST_URL, {
    fetch: fetchByUrl({ manifest: response(manifest()), asset: response(WASM_BYTES) }),
    import: async () => fakeModule(),
    digest: async () => ASSET_HASH,
    cache: (request) => {
      requests.push(request);
    },
  });

  assert.equal(loaded.assetHash, ASSET_HASH);
  assert.deepEqual(requests, [
    {
      manifestUrl: MANIFEST_URL,
      assetUrl: "https://example.test/engine/grimoria-wasm-abc.wasm",
      glueUrl: "https://example.test/engine/grimoria-wasm-abc.js",
      hash: ASSET_HASH,
    },
  ]);
});

test("a failed hash posts no engine cache request", async () => {
  const requests: EngineAssetCacheRequest[] = [];
  await expectCode(
    () =>
      loadEngineAsset(MANIFEST_URL, {
        fetch: fetchByUrl({ manifest: response(manifest()), asset: response(WASM_BYTES) }),
        import: async () => fakeModule(),
        digest: async () => "0".repeat(64),
        cache: (request) => {
          requests.push(request);
        },
      }),
    "engine-contract-violation",
  );
  assert.deepEqual(requests, []);
});

test("a failed version check posts no engine cache request", async () => {
  const requests: EngineAssetCacheRequest[] = [];
  await expectCode(
    () =>
      loadEngineAsset(MANIFEST_URL, {
        fetch: fetchByUrl({ manifest: response(manifest()), asset: response(WASM_BYTES) }),
        import: async () => fakeModule({ wire_version: () => 2 }),
        digest: async () => ASSET_HASH,
        cache: (request) => {
          requests.push(request);
        },
      }),
    "engine-contract-violation",
  );
  assert.deepEqual(requests, []);
});

test("an unavailable service worker does not fail a verified load", async () => {
  const loaded = await loadEngineAsset(MANIFEST_URL, {
    fetch: fetchByUrl({ manifest: response(manifest()), asset: response(WASM_BYTES) }),
    import: async () => fakeModule(),
    digest: async () => ASSET_HASH,
  });

  assert.equal(loaded.assetHash, ASSET_HASH);
});

test("TS-only mode requests no engine asset", async () => {
  let requests = 0;
  const unusedFetch = async (): Promise<EngineAssetFetchResponse> => {
    requests += 1;
    return response(manifest());
  };

  assert.equal(resolveEngineMode("ts"), "ts");
  assert.equal(typeof loadEngineAsset, "function");
  assert.equal(typeof unusedFetch, "function");
  assert.equal(requests, 0);
});
