// The WASM implementation of the store's engine port. Correctness over speed:
// every operation opens one handle from the supplied state, performs the one
// session call, exports the resulting state when the operation commits, and
// closes the handle. Failures cross the boundary as EngineError; there is no
// fallback to the TypeScript engine and no partially applied state.

import type { Command, CommandResult, DomainEvent, GameState } from "../../core/model/types.ts";
import type { ReplayResult } from "../../core/engine/index.ts";
import type { EngineApplyOutcome, EnginePort, EngineReplayOutcome } from "./port.ts";
import { createSession, type EngineModule, type EngineSession } from "./session.ts";

const JOURNAL_INVALID = "Журнал не содержит базового состояния: воспроизведение невозможно.";

function inputsJson(id: string, at: string): string {
  return JSON.stringify({ timestamp: at, seed: id, id });
}

function timestampOf(command: Command): string {
  if (typeof command.at === "number") return new Date(command.at).toISOString();
  return command.at ?? "";
}

function withSession<T>(
  module: EngineModule,
  state: GameState,
  run: (session: EngineSession) => T,
): T {
  const session = createSession(module, JSON.stringify(state));
  try {
    return run(session);
  } finally {
    session.close();
  }
}

function replayFailure(
  errorCode: "journal-invalid" | "journal-dependency",
  error: string,
  entryId: string | null,
): ReplayResult {
  return { ok: false, errorCode, error, entryId, errors: null };
}

function dependencyFailure(id: string, reason: string): ReplayResult {
  return replayFailure(
    "journal-dependency",
    "Запись журнала «" + id + "» не воспроизводится: " + reason,
    id,
  );
}

function reasonOf(result: CommandResult): string {
  if (result.status === "rejected") return result.reason;
  return result.status === "requires-storyteller-choice"
    ? result.reason
    : "команда не воспроизводится";
}

/** Builds a port over one loaded module; the module is never loaded here. */
export function createWasmEnginePort(module: EngineModule): EnginePort {
  function apply(state: GameState, command: Command): EngineApplyOutcome {
    return withSession(module, state, (session) => {
      const result = session.apply(
        JSON.stringify(command),
        inputsJson(command.id, timestampOf(command)),
      );
      if (result.status !== "allowed") return { result, state };
      return { result, state: session.exportState() };
    });
  }

  function preview(state: GameState, command: Command): CommandResult {
    return withSession(module, state, (session) =>
      session.preview(JSON.stringify(command), inputsJson(command.id, timestampOf(command))),
    );
  }

  function validate(state: GameState, command: Command): CommandResult {
    return withSession(module, state, (session) =>
      session.validate(JSON.stringify(command), inputsJson(command.id, timestampOf(command))),
    );
  }

  function replayOutcome(state: GameState): EngineReplayOutcome {
    const journal = state.journal;
    if (!journal || !journal.base || !Array.isArray(journal.entries)) {
      return { result: replayFailure("journal-invalid", JOURNAL_INVALID, null), state };
    }
    // The TS replay starts from a base whose journal points back at it, so the
    // exported history keeps a replayable base instead of null.
    const base = journal.base;
    return withSession(module, { ...base, journal: { base, entries: [] } }, (session) => {
      const events: DomainEvent[] = [];
      for (const entry of journal.entries) {
        const result = session.apply(
          JSON.stringify({
            id: entry.id,
            type: entry.type,
            payload: entry.payload ?? {},
            at: entry.at,
            rulesetVersion: entry.rulesetVersion,
          }),
          inputsJson(entry.id, entry.at),
        );
        if (result.status !== "allowed") {
          return { result: dependencyFailure(entry.id, reasonOf(result)), state };
        }
        if (result.idempotent) {
          return {
            result: replayFailure(
              "journal-dependency",
              "Запись журнала «" + entry.id + "» уже была применена в базовом состоянии.",
              entry.id,
            ),
            state,
          };
        }
        events.push(...(result.events ?? []));
      }
      const replayed = session.exportState();
      return { result: { ok: true, state: replayed, events } as ReplayResult, state: replayed };
    });
  }

  return { apply, preview, validate, replay: replayOutcome };
}
