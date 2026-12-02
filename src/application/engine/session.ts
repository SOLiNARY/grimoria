// Adapts the versioned session-handle exports to typed command results. The
// module interface is structural; nothing here imports wasm-bindgen. A broken
// response closes the handle, because the adapter cannot trust the session.

import type { CommandResult, GameState } from "../../core/model/types.ts";
import { EngineError } from "./errors.ts";

export const HANDLE_VERSION = 1;

const HANDLE_MESSAGE = "The engine handle version does not match.";
const CLOSED_MESSAGE = "The engine session is closed.";
const RESPONSE_MESSAGE = "The engine returned a malformed response.";
const CALL_MESSAGE = "The engine call failed.";

export interface EngineModule {
  wire_version(): number;
  handle_version(): number;
  handle_open(version: number, stateJson: string): string;
  handle_export(version: number, handle: bigint): string;
  handle_close(version: number, handle: bigint): string;
  handle_apply(version: number, handle: bigint, commandJson: string, inputsJson: string): string;
  handle_preview(version: number, handle: bigint, commandJson: string, inputsJson: string): string;
  handle_validate(version: number, handle: bigint, commandJson: string, inputsJson: string): string;
  handle_query(version: number, handle: bigint, name: string, argsJson: string): string;
}

export interface EngineSession {
  wireVersion(): number;
  handleVersion(): number;
  apply(commandJson: string, inputsJson: string): CommandResult;
  preview(commandJson: string, inputsJson: string): CommandResult;
  validate(commandJson: string, inputsJson: string): CommandResult;
  query(name: string, argsJson: string): unknown;
  exportState(): GameState;
  close(): boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function contractViolation(message: string): EngineError {
  return new EngineError("engine-contract-violation", message);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw contractViolation(RESPONSE_MESSAGE);
  }
}

function parseObject(text: string): Record<string, unknown> {
  const value = parseJson(text);
  if (!isRecord(value)) throw contractViolation(RESPONSE_MESSAGE);
  return value;
}

function responseFailure(record: Record<string, unknown>): never {
  const message =
    typeof record.error === "string" && record.error.length > 0 ? record.error : RESPONSE_MESSAGE;
  if (record.category === "handle-version") {
    throw new EngineError("handle-version", message);
  }
  throw contractViolation(message);
}

const STATUSES: readonly string[] = ["allowed", "rejected", "requires-storyteller-choice"];

function isGameState(value: unknown): value is GameState {
  return isRecord(value) && typeof value.v === "number";
}

function isCommandResult(value: unknown): value is CommandResult {
  if (!isRecord(value)) return false;
  const status = value.status;
  if (typeof status !== "string" || !STATUSES.includes(status)) {
    return false;
  }
  if (status === "rejected") return typeof value.reason === "string";
  if (status === "requires-storyteller-choice") {
    return isRecord(value.choice) && typeof value.reason === "string";
  }
  return typeof value.id === "string" && typeof value.type === "string";
}

/** Opens one session handle for `stateJson` and checks the handle ABI first. */
export function createSession(module: EngineModule, stateJson: string): EngineSession {
  let moduleVersion: unknown;
  try {
    moduleVersion = module.handle_version();
  } catch {
    throw contractViolation(CALL_MESSAGE);
  }
  if (moduleVersion !== HANDLE_VERSION) throw new EngineError("handle-version", HANDLE_MESSAGE);

  let openText: string;
  try {
    openText = module.handle_open(HANDLE_VERSION, stateJson);
  } catch {
    throw contractViolation(CALL_MESSAGE);
  }
  const opened = parseObject(openText);
  if (opened.ok === false) responseFailure(opened);
  if (opened.ok !== true) throw contractViolation(RESPONSE_MESSAGE);
  const rawHandle = opened.handle;
  if (typeof rawHandle !== "number" || !Number.isSafeInteger(rawHandle) || rawHandle <= 0) {
    throw contractViolation(RESPONSE_MESSAGE);
  }

  const handle = BigInt(rawHandle);
  let closed = false;

  function closeQuietly(): void {
    if (closed) return;
    closed = true;
    try {
      module.handle_close(HANDLE_VERSION, handle);
    } catch {
      // The contract is already broken; there is nothing safer to do.
    }
  }

  function guarded<T>(run: () => T): T {
    if (closed) throw new EngineError("engine-unavailable", CLOSED_MESSAGE);
    try {
      return run();
    } catch (error) {
      if (error instanceof EngineError) {
        if (error.code === "engine-contract-violation") closeQuietly();
        throw error;
      }
      closeQuietly();
      throw contractViolation(CALL_MESSAGE);
    }
  }

  function apply(commandJson: string, inputsJson: string): CommandResult {
    return guarded(() => {
      const record = parseObject(
        module.handle_apply(HANDLE_VERSION, handle, commandJson, inputsJson),
      );
      if (record.ok === false) responseFailure(record);
      if (!isCommandResult(record.result)) throw contractViolation(RESPONSE_MESSAGE);
      return record.result;
    });
  }

  function preview(commandJson: string, inputsJson: string): CommandResult {
    return guarded(() => {
      const record = parseObject(
        module.handle_preview(HANDLE_VERSION, handle, commandJson, inputsJson),
      );
      if (record.ok === false) responseFailure(record);
      if (!isCommandResult(record)) throw contractViolation(RESPONSE_MESSAGE);
      return record;
    });
  }

  function validate(commandJson: string, inputsJson: string): CommandResult {
    return guarded(() => {
      const record = parseObject(
        module.handle_validate(HANDLE_VERSION, handle, commandJson, inputsJson),
      );
      if (record.ok === false) responseFailure(record);
      if (!isCommandResult(record)) throw contractViolation(RESPONSE_MESSAGE);
      return record;
    });
  }

  function query(name: string, argsJson: string): unknown {
    return guarded(() => {
      const value = parseJson(module.handle_query(HANDLE_VERSION, handle, name, argsJson));
      if (isRecord(value) && value.ok === false) responseFailure(value);
      return value;
    });
  }

  function exportState(): GameState {
    return guarded(() => {
      const record = parseObject(module.handle_export(HANDLE_VERSION, handle));
      if (record.ok === false) responseFailure(record);
      if (record.ok !== true || !isGameState(record.state)) {
        throw contractViolation(RESPONSE_MESSAGE);
      }
      return record.state;
    });
  }

  function close(): boolean {
    if (closed) return false;
    const closedNow = guarded(() => {
      const record = parseObject(module.handle_close(HANDLE_VERSION, handle));
      if (record.ok === false) responseFailure(record);
      if (record.ok !== true || typeof record.closed !== "boolean") {
        throw contractViolation(RESPONSE_MESSAGE);
      }
      return record.closed;
    });
    closed = true;
    return closedNow;
  }

  return {
    wireVersion: () => module.wire_version(),
    handleVersion: () => module.handle_version(),
    apply,
    preview,
    validate,
    query,
    exportState,
    close,
  };
}
