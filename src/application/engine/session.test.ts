import test from "node:test";
import assert from "node:assert/strict";
import { EngineError } from "./errors.ts";
import { HANDLE_VERSION, createSession, type EngineModule } from "./session.ts";

const STATE = JSON.stringify({ v: 4, notes: "old" });

interface FakeState {
  module: EngineModule;
  calls: Array<{ operation: string; handle: bigint | null; args: unknown[] }>;
  closeAttempts: number;
  exportAttempts: number;
}

function fakeModule(overrides: Partial<EngineModule> = {}): FakeState {
  const calls: FakeState["calls"] = [];
  const state: FakeState = {
    calls,
    closeAttempts: 0,
    exportAttempts: 0,
    module: {
      wire_version: () => 1,
      handle_version: () => 1,
      handle_open: (...args) => {
        calls.push({ operation: "open", handle: null, args });
        return JSON.stringify({ ok: true, handle: 7 });
      },
      handle_export: (...args) => {
        state.exportAttempts += 1;
        calls.push({ operation: "export", handle: args[1], args });
        return JSON.stringify({ ok: true, state: { v: 4, notes: "old" } });
      },
      handle_close: (...args) => {
        state.closeAttempts += 1;
        calls.push({ operation: "close", handle: args[1], args });
        return JSON.stringify({ ok: true, closed: true });
      },
      handle_apply: (...args) => {
        calls.push({ operation: "apply", handle: args[1], args });
        return JSON.stringify({ result: { status: "allowed", id: "c1", type: "setNotes" } });
      },
      handle_preview: (...args) => {
        calls.push({ operation: "preview", handle: args[1], args });
        return JSON.stringify({ status: "rejected", reason: "no", errorCode: "command-payload" });
      },
      handle_validate: (...args) => {
        calls.push({ operation: "validate", handle: args[1], args });
        return JSON.stringify({ status: "allowed", id: "c1", type: "setNotes" });
      },
      handle_query: (...args) => {
        calls.push({ operation: "query", handle: args[1], args });
        return JSON.stringify({ living: 7 });
      },
      ...overrides,
    },
  };
  return state;
}

function codeOf(run: () => unknown) {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof EngineError);
    return true;
  });
}

function failureCode(run: () => unknown, code: string) {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof EngineError);
    assert.equal(error.code, code);
    return true;
  });
}

test("a session opens one handle and forwards apply with the checked version", () => {
  const fake = fakeModule();
  const session = createSession(fake.module, STATE);

  const result = session.apply('{"id":"c1"}', '{"timestamp":"2026-12-03T00:00:00.000Z"}');

  assert.deepEqual(result, { status: "allowed", id: "c1", type: "setNotes" });
  assert.equal(fake.calls[0]?.operation, "open");
  assert.deepEqual(fake.calls[0]?.args, [HANDLE_VERSION, STATE]);
  const apply = fake.calls[1];
  assert.equal(apply?.operation, "apply");
  assert.deepEqual(apply?.args, [
    HANDLE_VERSION,
    7n,
    '{"id":"c1"}',
    '{"timestamp":"2026-12-03T00:00:00.000Z"}',
  ]);
});

test("preview and validate forward the handle and keep their result status", () => {
  const fake = fakeModule();
  const session = createSession(fake.module, STATE);

  const preview = session.preview('{"id":"c1"}', "{}");
  const validated = session.validate('{"id":"c1"}', "{}");

  assert.equal(preview.status, "rejected");
  assert.equal(validated.status, "allowed");
  assert.deepEqual(fake.calls[1]?.args, [HANDLE_VERSION, 7n, '{"id":"c1"}', "{}"]);
  assert.deepEqual(fake.calls[2]?.args, [HANDLE_VERSION, 7n, '{"id":"c1"}', "{}"]);
});

test("a rejected apply returns the result without exporting or closing", () => {
  const fake = fakeModule({
    handle_apply: () =>
      JSON.stringify({
        result: {
          status: "rejected",
          id: "c1",
          type: "setNotes",
          reason: "no",
          errorCode: "command-payload",
        },
      }),
  });
  const session = createSession(fake.module, STATE);

  const result = session.apply("{}", "{}");

  assert.equal(result.status, "rejected");
  assert.equal(fake.exportAttempts, 0);
  assert.equal(fake.closeAttempts, 0);
});

test("export returns the state and close releases the handle once", () => {
  const fake = fakeModule();
  const session = createSession(fake.module, STATE);

  assert.deepEqual(session.exportState(), { v: 4, notes: "old" });
  assert.equal(session.close(), true);
  assert.equal(session.close(), false);
  assert.equal(fake.exportAttempts, 1);
  assert.equal(fake.closeAttempts, 1);
  assert.deepEqual(fake.calls.at(-1)?.args, [HANDLE_VERSION, 7n]);
});

test("query returns the projection for the open handle", () => {
  const fake = fakeModule();
  const session = createSession(fake.module, STATE);

  assert.deepEqual(session.query("livingCount", "{}"), { living: 7 });
  assert.deepEqual(fake.calls[1]?.args, [HANDLE_VERSION, 7n, "livingCount", "{}"]);
});

test("wireVersion and handleVersion report the loaded module values", () => {
  const fake = fakeModule({ wire_version: () => 3, handle_version: () => 1 });
  const session = createSession(fake.module, STATE);

  assert.equal(session.wireVersion(), 3);
  assert.equal(session.handleVersion(), 1);
});

test("a malformed apply response is a contract violation and closes the handle", () => {
  const fake = fakeModule({ handle_apply: () => "not json" });
  const session = createSession(fake.module, STATE);

  failureCode(() => session.apply("{}", "{}"), "engine-contract-violation");
  assert.equal(fake.closeAttempts, 1);
});

test("a response with an unknown status is a contract violation", () => {
  const fake = fakeModule({
    handle_preview: () => JSON.stringify({ status: "maybe", id: "c1", type: "setNotes" }),
  });
  const session = createSession(fake.module, STATE);

  failureCode(() => session.preview("{}", "{}"), "engine-contract-violation");
  assert.equal(fake.closeAttempts, 1);
});

test("a handle-version failure response keeps its stable code", () => {
  const fake = fakeModule({
    handle_apply: () =>
      JSON.stringify({
        ok: false,
        category: "handle-version",
        error: "Unsupported handle version.",
      }),
  });
  const session = createSession(fake.module, STATE);

  failureCode(() => session.apply("{}", "{}"), "handle-version");
  assert.equal(fake.closeAttempts, 0);
});

test("a mismatched module handle version fails before opening a handle", () => {
  const fake = fakeModule({ handle_version: () => 2 });

  failureCode(() => createSession(fake.module, STATE), "handle-version");
  assert.equal(fake.calls.length, 0);
  assert.equal(fake.closeAttempts, 0);
});

test("a malformed open response is a contract violation", () => {
  const fake = fakeModule({ handle_open: () => "{" });

  failureCode(() => createSession(fake.module, STATE), "engine-contract-violation");
  assert.equal(fake.closeAttempts, 0);
});

test("an open rejection maps to a contract violation", () => {
  const fake = fakeModule({
    handle_open: () =>
      JSON.stringify({ ok: false, category: "engine-contract-violation", error: "bad" }),
  });

  failureCode(() => createSession(fake.module, STATE), "engine-contract-violation");
  assert.equal(fake.closeAttempts, 0);
});

test("using a closed session reports engine-unavailable", () => {
  const fake = fakeModule();
  const session = createSession(fake.module, STATE);

  assert.equal(session.close(), true);
  failureCode(() => session.apply("{}", "{}"), "engine-unavailable");
});

test("a malformed query response is a contract violation", () => {
  const fake = fakeModule({ handle_query: () => "nope" });
  const session = createSession(fake.module, STATE);

  codeOf(() => session.query("livingCount", "{}"));
  assert.equal(fake.closeAttempts, 1);
});
