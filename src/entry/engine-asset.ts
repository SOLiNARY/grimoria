// Browser wiring for the hashed engine asset: the manifest base, network fetch,
// SHA-256, the glue module import and the service-worker cache notification.
// The application loader owns only the pure verification flow.
import type { LoadedEngine } from "../application/engine/lifecycle.ts";
import { loadEngineAsset, type EngineAssetCacheRequest } from "../application/engine/loader.ts";
import { assetUrl } from "../infrastructure/platform/asset-url.ts";

const CACHE_MESSAGE = "cache-engine";

function hex(bytes: ArrayBuffer): string {
  let text = "";
  for (const byte of new Uint8Array(bytes)) text += byte.toString(16).padStart(2, "0");
  return text;
}

async function digest(bytes: Uint8Array): Promise<string> {
  // Fetched asset bytes are ArrayBuffer-backed; the DOM type does not say so.
  return hex(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
}

/**
 * Asks an active service worker to store the verified asset. A missing,
 * unregistered or throwing worker only loses offline reuse; the already
 * verified load must not fail for it.
 */
async function cacheEngine(request: EngineAssetCacheRequest): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const worker = registration?.active;
    if (!worker) return;
    const channel = new MessageChannel();
    worker.postMessage({ type: CACHE_MESSAGE, ...request }, [channel.port2]);
  } catch {
    // Best effort only.
  }
}

/** Loads the selected engine with the browser's fetch, digest and cache. */
export function loadEngineInBrowser(
  manifestUrl = new URL(assetUrl("engine/manifest.json"), document.baseURI).href,
): Promise<LoadedEngine> {
  return loadEngineAsset(manifestUrl, {
    fetch: (url) => fetch(url),
    import: (url) => import(/* @vite-ignore */ url),
    digest,
    cache: cacheEngine,
  });
}
