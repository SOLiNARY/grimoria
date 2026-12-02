import test from "node:test";
import assert from "node:assert/strict";
import { EngineError } from "./errors.ts";
import {
  ENGINE_TIMEOUT_MS,
  createEngineLifecycle,
  type EngineClock,
  type EngineLifecycleOptions,
  type LoadedEngine,
} from "./lifecycle.ts";
import type { EngineModule } from "./session.ts";

function fakeModule(overrides: Partial<EngineModule> = {}): EngineModule {
  return {
    wire_version: () => 1,
    handle_version: () => 1,
    handle_open: () => JSON.stringify({ ok: true, handle: 1 }),
    handle_export: () => JSON.stringify({ ok: true, state: {} }),
    handle_close: () => JSON.stringify({ ok: true, closed: true }),
    handle_apply: () =>
      JSON.stringify({ result: { status: "allowed", id: "c", type: "setNotes" } }),
    handle_preview: () => JSON.stringify({ status: "allowed", id: "c", type: "setNotes" }),
    handle_validate: () => JSON.stringify({ status: "allowed", id: "c", type: "setNotes" }),
    handle_query: () => JSON.stringify({ count: 0 }),
    ...overrides,
  };
}

interface Timer {
  at: number;
  run: () => void;
}

function fakeClock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map<number, Timer>();
  const clock: EngineClock & { advance(ms: number): void; pending(): number } = {
    now: () => now,
    setTimeout(callback, ms) {
      nextId += 1;
      timers.set(nextId, { at: now + ms, run: callback });
      return nextId;
    },
    clearTimeout(id) {
      if (typeof id === "number") timers.delete(id);
    },
    advance(ms) {
      now += ms;
      for (const [id, timer] of timers) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.run();
        }
      }
    },
    pending: () => timers.size,
  };
  return clock;
}

function options(
  clock: EngineClock,
  overrides: Partial<EngineLifecycleOptions> = {},
): EngineLifecycleOptions {
  return {
    load: () => ({ module: fakeModule(), assetHash: "asset-a" }),
    assetHash: "asset-a",
    wireVersion: 1,
    handleVersion: 1,
    clock,
    ...overrides,
  };
}

async function expectCode(
  run: () => Promise<unknown>,
  code: "engine-init-failed" | "engine-unavailable" | "engine-contract-violation",
) {
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof EngineError);
    assert.equal(error.code, code);
    return true;
  });
}

test("one load reaches ready once and every start returns the same engine", async () => {
  const clock = fakeClock();
  const module = fakeModule();
  let loads = 0;
  const lifecycle = createEngineLifecycle(
    options(clock, {
      load: () => {
        loads += 1;
        return { module, assetHash: "asset-a" };
      },
    }),
  );

  assert.equal(lifecycle.state(), "idle");
  const first = lifecycle.start();
  assert.equal(lifecycle.state(), "loading");
  const second = lifecycle.start();
  const third = lifecycle.start();

  assert.equal(await first, module);
  assert.equal(await second, module);
  assert.equal(await third, module);
  assert.equal(loads, 1);
  assert.equal(lifecycle.state(), "ready");
  assert.equal(clock.pending(), 0);
});

test("the default timeout is 5000 ms and a late resolve cannot install the engine", async () => {
  const clock = fakeClock();
  let loads = 0;
  const pending = Promise.withResolvers<LoadedEngine>();
  const module = fakeModule();
  const lifecycle = createEngineLifecycle(
    options(clock, {
      load: () => {
        loads += 1;
        return pending.promise;
      },
    }),
  );

  assert.equal(ENGINE_TIMEOUT_MS, 5000);
  const start = lifecycle.start();
  clock.advance(ENGINE_TIMEOUT_MS - 1);
  assert.equal(lifecycle.state(), "loading");
  clock.advance(1);

  await expectCode(() => start, "engine-init-failed");
  assert.equal(lifecycle.state(), "failed");
  assert.equal(clock.pending(), 0);

  pending.resolve({ module, assetHash: "asset-a" });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(lifecycle.state(), "failed");
  await expectCode(() => lifecycle.start(), "engine-unavailable");
  assert.equal(loads, 1);
});

test("a loader rejection fails initialization and is not retried", async () => {
  const clock = fakeClock();
  let loads = 0;
  const lifecycle = createEngineLifecycle(
    options(clock, {
      load: () => {
        loads += 1;
        return Promise.reject(new Error("network down"));
      },
    }),
  );

  await expectCode(() => lifecycle.start(), "engine-init-failed");
  assert.equal(lifecycle.state(), "failed");
  await expectCode(() => lifecycle.start(), "engine-unavailable");
  assert.equal(loads, 1);
});

test("a mismatched asset hash is a contract violation", async () => {
  const clock = fakeClock();
  const lifecycle = createEngineLifecycle(
    options(clock, {
      load: () => ({ module: fakeModule(), assetHash: "asset-b" }),
    }),
  );

  await expectCode(() => lifecycle.start(), "engine-contract-violation");
  assert.equal(lifecycle.state(), "failed");
});

test("a mismatched wire version is a contract violation", async () => {
  const clock = fakeClock();
  const lifecycle = createEngineLifecycle(
    options(clock, {
      load: () => ({ module: fakeModule({ wire_version: () => 2 }), assetHash: "asset-a" }),
    }),
  );

  await expectCode(() => lifecycle.start(), "engine-contract-violation");
});

test("a mismatched handle version is a contract violation", async () => {
  const clock = fakeClock();
  const lifecycle = createEngineLifecycle(
    options(clock, {
      load: () => ({ module: fakeModule({ handle_version: () => 2 }), assetHash: "asset-a" }),
    }),
  );

  await expectCode(() => lifecycle.start(), "engine-contract-violation");
});

test("a throwing version surface is a contract violation", async () => {
  const clock = fakeClock();
  const lifecycle = createEngineLifecycle(
    options(clock, {
      load: () => ({
        module: fakeModule({
          wire_version: () => {
            throw new Error("no exports");
          },
        }),
        assetHash: "asset-a",
      }),
    }),
  );

  await expectCode(() => lifecycle.start(), "engine-contract-violation");
});

test("a second start after failure reports unavailable without loading again", async () => {
  const clock = fakeClock();
  let loads = 0;
  const lifecycle = createEngineLifecycle(
    options(clock, {
      load: () => {
        loads += 1;
        throw new Error("synchronous failure");
      },
    }),
  );

  await expectCode(() => lifecycle.start(), "engine-init-failed");
  await expectCode(() => lifecycle.start(), "engine-unavailable");
  assert.equal(loads, 1);
});
