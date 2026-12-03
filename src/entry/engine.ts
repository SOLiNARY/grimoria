// Resolves the stored `pg.engine` preference to the one approved port. The
// WASM adapter is deliberately not imported or loaded here, so a denied
// selection throws instead of falling back to a different engine.

import { resolveEngineMode } from "../application/engine/mode.ts";
import { tsEnginePort } from "../application/engine/port.ts";
import type { EnginePort } from "../application/engine/port.ts";

/** Absent or `ts` keeps the TypeScript engine; `wasm` is still unavailable. */
export function selectEngine(selection: string | null | undefined): EnginePort {
  resolveEngineMode(selection);
  return tsEnginePort;
}
