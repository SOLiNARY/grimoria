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

function post(worker: ServiceWorker, request: EngineAssetCacheRequest): void {
  try {
    const channel = new MessageChannel();
    worker.postMessage({ type: CACHE_MESSAGE, ...request }, [channel.port2]);
  } catch {
    // A lost cache message only loses offline reuse.
  }
}

/**
 * Asks the active service worker to store the verified asset. The store loads
 * the engine before `prepareOffline` registers the worker, so a cold visit has
 * no registration yet; the request then waits in the background for
 * `ready` instead of delaying the boot. A missing or throwing worker only
 * loses offline reuse; the already verified load must not fail for it.
 */
async function cacheEngine(request: EngineAssetCacheRequest): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  const active = registration?.active;
  if (active) {
    post(active, request);
    return;
  }
  void navigator.serviceWorker.ready.then(
    (ready) => {
      const worker = ready.active;
      if (worker) post(worker, request);
    },
    () => {
      // No worker will ever activate here; nothing is cached.
    },
  );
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
