import test from "node:test";
import assert from "node:assert/strict";
import type { CommandResult, GameState } from "../../core/model/types.ts";
import { validatedFromUnknown } from "../../core/model/validated.ts";
import { EngineError } from "./errors.ts";
import { HANDLE_VERSION, type EngineModule } from "./session.ts";
import { createWasmEnginePort } from "./wasm-port.ts";

function gameState(value: Record<string, unknown>): GameState {
  const outcome = validatedFromUnknown(value, () => []);
  if (!outcome.ok) throw new Error("the test state is rejected");
  return outcome.state;
}

const STATE = { v: 4, notes: "old" } as GameState;

const ENTRY = {
  id: "c1",
  type: "setNotes",
  payload: { notes: "replayed" },
  at: "2026-11-11T12:00:00.000Z",
  rulesetVersion: "tb-bmr-snv-2026-11-24",
  fingerprint: "abc",
  undoable: true,
};

function journalState() {
  return gameState({
    v: 4,
    notes: "old",
    applied: {},
    journal: { base: { v: 4, notes: "base" }, entries: [ENTRY] },
  });
}

function fakeModule(overrides: Partial<EngineModule> = {}) {
  const calls: string[] = [];
  const opened: string[] = [];
  let state = STATE as GameState;
  let handle = 0;
  let closes = 0;
  const module: EngineModule = {
    wire_version: () => 1,
    handle_version: () => HANDLE_VERSION,
    handle_open(_version, stateJson) {
      opened.push(stateJson);
      state = JSON.parse(stateJson) as GameState;
      handle += 1;
      return JSON.stringify({ ok: true, handle });
    },
    handle_export() {
      calls.push("export");
      return JSON.stringify({ ok: true, state });
    },
    handle_close() {
      calls.push("close");
      closes += 1;
      return JSON.stringify({ ok: true, closed: true });
    },
    handle_apply(_version, _handle, commandJson) {
      calls.push("apply");
      const command = JSON.parse(commandJson) as { id: string; type: string };
      state = { ...state, notes: "applied" } as GameState;
      return JSON.stringify({ result: { status: "allowed", id: command.id, type: command.type } });
    },
    handle_preview(_version, _handle, commandJson) {
      calls.push("preview");
      const command = JSON.parse(commandJson) as { id: string; type: string };
      return JSON.stringify({
        status: "rejected",
        reason: "no",
        id: command.id,
        type: command.type,
      });
    },
    handle_validate(_version, _handle, commandJson) {
      calls.push("validate");
      const command = JSON.parse(commandJson) as { id: string; type: string };
      return JSON.stringify({ status: "allowed", id: command.id, type: command.type });
    },
    handle_query: () => JSON.stringify({}),
    ...overrides,
  };
  return { module, calls, opened, closes: () => closes };
}

function command() {
  return {
    id: "c1",
    type: "setNotes",
    payload: { notes: "new" },
    at: "2026-11-11T12:00:00.000Z",
    rulesetVersion: "tb-bmr-snv-2026-11-24",
  };
}

function failure(run: () => unknown): EngineError {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof EngineError);
    return error;
  }
  assert.fail("expected an EngineError");
}

test("apply opens a handle, applies, exports the state and closes", () => {
  const fake = fakeModule();
  const port = createWasmEnginePort(fake.module);

  const applied = port.apply(STATE, command());

  assert.equal(applied.result.status, "allowed");
  assert.equal(applied.state.notes, "applied");
  assert.deepEqual(fake.calls, ["apply", "export", "close"]);
  assert.equal(fake.closes(), 1);
});

test("apply maps a malformed response and still closes the handle", () => {
  const fake = fakeModule({ handle_apply: () => "not json" });
  const port = createWasmEnginePort(fake.module);

  const error = failure(() => port.apply(STATE, command()));

  assert.equal(error.code, "engine-contract-violation");
  assert.equal(fake.closes(), 1);
});

test("apply closes the handle when the exported state is malformed", () => {
  const fake = fakeModule({ handle_export: () => JSON.stringify({ ok: true, state: {} }) });
  const port = createWasmEnginePort(fake.module);

  const error = failure(() => port.apply(STATE, command()));

  assert.equal(error.code, "engine-contract-violation");
  assert.equal(fake.closes(), 1);
});

test("preview returns the module result without exporting or mutating the input", () => {
  const fake = fakeModule();
  const input = { ...STATE };
  const before = structuredClone(input);
  const port = createWasmEnginePort(fake.module);

  const result = port.preview(input, command());

  assert.equal(result.status, "rejected");
  assert.deepEqual(input, before);
  assert.deepEqual(fake.calls, ["preview", "close"]);
  assert.equal(fake.closes(), 1);
});

test("validate forwards the command and keeps the result status", () => {
  const fake = fakeModule();
  const port = createWasmEnginePort(fake.module);

  const result: CommandResult = port.validate(STATE, command());

  assert.equal(result.status, "allowed");
  assert.deepEqual(fake.calls, ["validate", "close"]);
  assert.equal(fake.closes(), 1);
});

test("replay applies every journal entry and returns the exported state", () => {
  const fake = fakeModule();
  const port = createWasmEnginePort(fake.module);

  const replayed = port.replay(journalState());

  assert.equal(replayed.result.ok, true);
  assert.equal(replayed.state.notes, "applied");
  const opened = JSON.parse(fake.opened[0] ?? "{}") as {
    journal?: { base?: { notes?: string }; entries?: unknown[] };
  };
  assert.equal(opened.journal?.base?.notes, "base");
  assert.deepEqual(opened.journal?.entries, []);
  assert.deepEqual(fake.calls, ["apply", "export", "close"]);
  assert.equal(fake.closes(), 1);
});

test("replay reports a journal dependency and closes when an entry is rejected", () => {
  const fake = fakeModule({
    handle_apply: () => JSON.stringify({ result: { status: "rejected", reason: "nope" } }),
  });
  const port = createWasmEnginePort(fake.module);

  const state = journalState();
  const replayed = port.replay(state);

  assert.equal(replayed.result.ok, false);
  if (replayed.result.ok) return;
  assert.equal(replayed.result.errorCode, "journal-dependency");
  assert.match(replayed.result.error, /nope/);
  assert.deepEqual(replayed.state, state);
  assert.equal(fake.closes(), 1);
});

test("replay without a base journal reports journal-invalid without opening a handle", () => {
  const fake = fakeModule();
  const port = createWasmEnginePort(fake.module);
  const state = gameState({ v: 4, journal: { base: null, entries: [] } });

  const replayed = port.replay(state);

  assert.equal(replayed.result.ok, false);
  assert.deepEqual(fake.calls, []);
  assert.equal(fake.closes(), 0);
});
