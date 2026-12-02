// Resolves the stored `pg.engine` preference. The TypeScript engine stays the
// default and the only approved production engine until the selection gate is
// opened deliberately; there is no fallback from a denied selection.

import { EngineError } from "./errors.ts";

/**
 * Cutover gate. Both compatibility and every ADR budget must pass before this
 * becomes true; see `docs/audits/engine-hardening/register.md` WD-01.
 */
export const WASM_SELECTION_APPROVED = false;

export type EngineMode = "ts" | "wasm";

export const WASM_SELECTION_MESSAGE = "The WASM engine is not approved for production selection.";

export const UNKNOWN_SELECTION_MESSAGE = "Unknown engine selection.";

/** An absent preference means the TypeScript engine; any other value is checked exactly. */
export function resolveEngineMode(selection: string | null | undefined): EngineMode {
  if (selection === null || selection === undefined || selection === "ts") return "ts";
  if (selection === "wasm") {
    if (!WASM_SELECTION_APPROVED) {
      throw new EngineError("engine-unavailable", WASM_SELECTION_MESSAGE);
    }
    return "wasm";
  }
  throw new EngineError("engine-unavailable", UNKNOWN_SELECTION_MESSAGE);
}
