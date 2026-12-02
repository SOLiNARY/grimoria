// Loads the hashed engine asset described by `dist/engine/manifest.json`. The
// dependencies are injected, so this module holds no browser global: the entry
// wiring supplies `fetch`, the glue import, SHA-256 and the service-worker
// notification. Tests run it in Node without a DOM.
//
// Failure codes follow ADR 0006: load and transport failures are
// `engine-init-failed`; an invalid or mismatched contract is
// `engine-contract-violation`. There is no fallback and no partial module.

/// <reference lib="dom" />

import { EngineError } from "./errors.ts";
import type { LoadedEngine } from "./lifecycle.ts";
import type { EngineModule } from "./session.ts";

/** Version of the manifest shape this loader accepts. */
export const ENGINE_ASSET_CONTRACT_VERSION = 1;

const INIT_FAILED_MESSAGE = "The engine asset could not be loaded.";
const CONTRACT_MESSAGE = "The engine asset does not satisfy the contract.";
const MANIFEST_MESSAGE = "The engine asset manifest is malformed.";
const HASH_FORMAT_MESSAGE = "The engine asset hash is not a SHA-256 digest.";
const WIRE_MESSAGE = "The engine wire version does not match.";
const HANDLE_MESSAGE = "The engine handle version does not match.";
const GLUE_MESSAGE = "The engine glue module is malformed.";

export interface EngineAssetManifest {
  contractVersion: number;
  wireVersion: number;
  handleVersion: number;
  file: string;
  glue: string;
  assetHash: string;
}

export interface EngineAssetFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type EngineAssetFetch = (url: string) => Promise<EngineAssetFetchResponse>;

/** The wasm-bindgen web target exports an async initializer as its default. */
export interface EngineAssetInit {
  default?: (input: { module_or_path: Uint8Array }) => unknown;
}

/** The verified asset identity the service worker stores for later offline use. */
export interface EngineAssetCacheRequest {
  manifestUrl: string;
  assetUrl: string;
  glueUrl: string;
  hash: string;
}

export type EngineAssetCache = (request: EngineAssetCacheRequest) => Promise<unknown> | unknown;

export interface EngineAssetDependencies {
  fetch: EngineAssetFetch;
  import: (url: string) => Promise<unknown>;
  digest: (bytes: Uint8Array) => Promise<string> | string;
  cache?: EngineAssetCache;
}

export interface EngineAssetBuildResult {
  assetHash: string;
}

function contractViolation(message: string): EngineError {
  return new EngineError("engine-contract-violation", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ENGINE_EXPORTS = [
  "wire_version",
  "handle_version",
  "handle_open",
  "handle_export",
  "handle_close",
  "handle_apply",
  "handle_preview",
  "handle_validate",
  "handle_query",
] as const;

function isEngineModule(
  value: Record<string, unknown>,
): value is EngineModule & Record<string, unknown> {
  return ENGINE_EXPORTS.every((name) => typeof value[name] === "function");
}

function isVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parseManifest(value: unknown): EngineAssetManifest {
  if (!isRecord(value)) throw contractViolation(MANIFEST_MESSAGE);
  const { contractVersion, wireVersion, handleVersion, file, glue, assetHash } = value;
  if (contractVersion !== ENGINE_ASSET_CONTRACT_VERSION) {
    throw contractViolation(MANIFEST_MESSAGE);
  }
  if (!isVersion(wireVersion) || !isVersion(handleVersion)) {
    throw contractViolation(MANIFEST_MESSAGE);
  }
  if (typeof file !== "string" || file.length === 0) throw contractViolation(MANIFEST_MESSAGE);
  if (typeof glue !== "string" || glue.length === 0) throw contractViolation(MANIFEST_MESSAGE);
  if (typeof assetHash !== "string") throw contractViolation(HASH_FORMAT_MESSAGE);
  if (!/^[0-9a-f]{64}$/.test(assetHash)) throw contractViolation(HASH_FORMAT_MESSAGE);
  return { contractVersion, wireVersion, handleVersion, file, glue, assetHash };
}

function resolveUrl(base: string, reference: string): string {
  try {
    return new URL(reference, new URL(base)).href;
  } catch {
    throw contractViolation(MANIFEST_MESSAGE);
  }
}

async function loadManifest(
  url: string,
  fetchBytes: EngineAssetFetch,
): Promise<EngineAssetManifest> {
  let response: EngineAssetFetchResponse;
  try {
    response = await fetchBytes(url);
  } catch {
    throw new EngineError("engine-init-failed", INIT_FAILED_MESSAGE);
  }
  if (!response.ok) throw new EngineError("engine-init-failed", INIT_FAILED_MESSAGE);
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw contractViolation(MANIFEST_MESSAGE);
  }
  return parseManifest(value);
}

async function loadAssetBytes(url: string, fetchBytes: EngineAssetFetch): Promise<Uint8Array> {
  let response: EngineAssetFetchResponse;
  try {
    response = await fetchBytes(url);
  } catch {
    throw new EngineError("engine-init-failed", INIT_FAILED_MESSAGE);
  }
  if (!response.ok) throw new EngineError("engine-init-failed", INIT_FAILED_MESSAGE);
  try {
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new EngineError("engine-init-failed", INIT_FAILED_MESSAGE);
  }
}

function readVersion(module: Record<string, unknown>, name: string, message: string): number {
  const version = module[name];
  if (typeof version !== "function") throw contractViolation(message);
  let value: unknown;
  try {
    value = version();
  } catch {
    throw contractViolation(message);
  }
  if (!isVersion(value)) throw contractViolation(message);
  return value;
}

/**
 * Fetches the manifest and the hashed wasm asset, verifies the SHA-256, imports
 * the glue and checks the module versions. The result plugs into
 * `createEngineLifecycle`.
 */
export async function loadEngineAsset(
  manifestUrl: string,
  dependencies: EngineAssetDependencies,
): Promise<LoadedEngine> {
  const fetchBytes = dependencies.fetch;
  const importModule = dependencies.import;
  const digest = dependencies.digest;

  const manifest = await loadManifest(manifestUrl, fetchBytes);
  const assetUrl = resolveUrl(manifestUrl, manifest.file);
  const glueUrl = resolveUrl(manifestUrl, manifest.glue);

  const wasm = await loadAssetBytes(assetUrl, fetchBytes);
  let assetHash: string;
  try {
    assetHash = await digest(wasm);
  } catch {
    throw contractViolation(CONTRACT_MESSAGE);
  }
  if (assetHash !== manifest.assetHash) throw contractViolation(CONTRACT_MESSAGE);

  let namespace: unknown;
  try {
    namespace = await importModule(glueUrl);
  } catch {
    throw new EngineError("engine-init-failed", INIT_FAILED_MESSAGE);
  }
  if (!isRecord(namespace)) throw contractViolation(GLUE_MESSAGE);
  if (!isEngineModule(namespace)) throw contractViolation(GLUE_MESSAGE);

  const init = (namespace as EngineAssetInit).default;
  if (typeof init === "function") {
    try {
      await init({ module_or_path: wasm });
    } catch {
      throw new EngineError("engine-init-failed", INIT_FAILED_MESSAGE);
    }
  }

  const wireVersion = readVersion(namespace, "wire_version", WIRE_MESSAGE);
  if (wireVersion !== manifest.wireVersion) throw contractViolation(WIRE_MESSAGE);
  const handleVersion = readVersion(namespace, "handle_version", HANDLE_MESSAGE);
  if (handleVersion !== manifest.handleVersion) throw contractViolation(HANDLE_MESSAGE);

  if (dependencies.cache) {
    try {
      await dependencies.cache({ manifestUrl, assetUrl, glueUrl, hash: assetHash });
    } catch {
      // A cache failure never turns a verified load into a load failure.
    }
  }

  return { module: namespace, assetHash };
}
