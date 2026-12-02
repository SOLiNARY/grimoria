// Engine lifecycle failures cross the adapter as one typed error with a fixed
// code set; callers switch on `code`, never on message text.

export type EngineErrorCode =
  | "engine-init-failed"
  | "engine-unavailable"
  | "engine-contract-violation"
  | "handle-version";

export class EngineError extends Error {
  readonly code: EngineErrorCode;

  constructor(code: EngineErrorCode, message: string) {
    super(message);
    this.name = "EngineError";
    this.code = code;
  }
}
