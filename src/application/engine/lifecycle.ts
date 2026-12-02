// One engine load per page: idle -> loading -> ready | failed. The loader, the
// expected asset and versions, and the clock are injected so the state machine
// is deterministic and the application layer owns no browser timing.

import { EngineError } from "./errors.ts";
import type { EngineModule } from "./session.ts";

export const ENGINE_TIMEOUT_MS = 5000;

const INIT_FAILED_MESSAGE = "The engine could not be initialized.";
const UNAVAILABLE_MESSAGE = "The engine is unavailable after a failed initialization.";
const CONTRACT_MESSAGE = "The engine contract is not satisfied.";
const HASH_MESSAGE = "The engine asset hash does not match.";
const WIRE_MESSAGE = "The engine wire version does not match.";
const HANDLE_MESSAGE = "The engine handle version does not match.";

export type EngineLifecycleState = "idle" | "loading" | "ready" | "failed";

export interface EngineClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

export interface LoadedEngine {
  module: EngineModule;
  assetHash: string;
}

export interface EngineLifecycleOptions {
  load(): LoadedEngine | Promise<LoadedEngine>;
  assetHash: string;
  wireVersion: number;
  handleVersion: number;
  clock: EngineClock;
  timeoutMs?: number;
}

export interface EngineLifecycle {
  state(): EngineLifecycleState;
  start(): Promise<EngineModule>;
}

export function createEngineLifecycle(options: EngineLifecycleOptions): EngineLifecycle {
  const timeoutMs = options.timeoutMs ?? ENGINE_TIMEOUT_MS;
  let state: EngineLifecycleState = "idle";
  let engine: EngineModule | null = null;
  let pending: Promise<EngineModule> | null = null;

  function inspect(source: LoadedEngine): EngineError | null {
    if (source.assetHash !== options.assetHash) {
      return new EngineError("engine-contract-violation", HASH_MESSAGE);
    }
    if (source.module.wire_version() !== options.wireVersion) {
      return new EngineError("engine-contract-violation", WIRE_MESSAGE);
    }
    if (source.module.handle_version() !== options.handleVersion) {
      return new EngineError("engine-contract-violation", HANDLE_MESSAGE);
    }
    return null;
  }

  function load(): Promise<EngineModule> {
    const startedAt = options.clock.now();
    const { promise, resolve, reject } = Promise.withResolvers<EngineModule>();
    let settled = false;
    let timerActive = false;
    let timer: unknown;

    const settle = (): boolean => {
      if (settled) return false;
      settled = true;
      if (timerActive) {
        options.clock.clearTimeout(timer);
        timerActive = false;
      }
      return true;
    };

    const fail = (error: EngineError): void => {
      if (!settle()) return;
      state = "failed";
      reject(error);
    };

    timer = options.clock.setTimeout(() => {
      const elapsed = options.clock.now() - startedAt;
      fail(
        new EngineError(
          "engine-init-failed",
          `${INIT_FAILED_MESSAGE} Timed out after ${elapsed} ms.`,
        ),
      );
    }, timeoutMs);
    timerActive = true;

    let source: LoadedEngine | Promise<LoadedEngine>;
    try {
      source = options.load();
    } catch {
      fail(new EngineError("engine-init-failed", INIT_FAILED_MESSAGE));
      return promise;
    }

    const ready = (loaded: LoadedEngine): void => {
      if (settled) return;
      const problem = inspect(loaded);
      if (problem) {
        fail(problem);
        return;
      }
      if (!settle()) return;
      state = "ready";
      engine = loaded.module;
      resolve(loaded.module);
    };

    Promise.resolve(source).then(
      (loaded) => {
        try {
          ready(loaded);
        } catch {
          fail(new EngineError("engine-contract-violation", CONTRACT_MESSAGE));
        }
      },
      () => fail(new EngineError("engine-init-failed", INIT_FAILED_MESSAGE)),
    );

    return promise;
  }

  function start(): Promise<EngineModule> {
    if (state === "ready" && engine !== null) return Promise.resolve(engine);
    if (state === "failed") {
      return Promise.reject(new EngineError("engine-unavailable", UNAVAILABLE_MESSAGE));
    }
    if (pending !== null) return pending;
    state = "loading";
    pending = load();
    return pending;
  }

  return {
    state: () => state,
    start,
  };
}
