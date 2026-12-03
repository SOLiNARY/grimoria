// The store's only view of an engine. The TypeScript implementation wraps the
// core command functions unchanged; a WASM implementation supplies the same
// operations from the versioned session surface. Nothing here selects or loads
// an engine, so the TypeScript port stays the default.

import type { Command, CommandResult, GameState } from "../../core/model/types.ts";
import type { ReplayResult } from "../../core/engine/index.ts";
import { applyCommand, previewCommand, replay, validateCommand } from "../../core/engine/index.ts";

export interface EngineApplyOutcome {
  result: CommandResult;
  /** The state after the command; the input state is never mutated. */
  state: GameState;
}

export interface EngineReplayOutcome {
  /** The core replay result, including its journal-invalid/dependency error. */
  result: ReplayResult;
  /** The replayed state on success, or the unchanged input state on failure. */
  state: GameState;
}

export interface EnginePort {
  apply(state: GameState, command: Command): EngineApplyOutcome;
  preview(state: GameState, command: Command): CommandResult;
  validate(state: GameState, command: Command): CommandResult;
  /** Replays `state.journal`; the rest of the state is only a carrier. */
  replay(state: GameState): EngineReplayOutcome;
}

/** The production engine. Every store operation keeps its current behavior. */
export const tsEnginePort: EnginePort = {
  apply(state, command) {
    const draft = { ...state };
    const result = applyCommand(draft, command);
    return { result, state: result.status === "allowed" ? draft : state };
  },

  preview(state, command) {
    return previewCommand(state, command);
  },

  validate(state, command) {
    return validateCommand(state, command);
  },

  replay(state) {
    const result = replay(state.journal);
    return { result, state: result.ok ? result.state : state };
  },
};
