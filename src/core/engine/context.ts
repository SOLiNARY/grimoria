import type { DeadAt, GameState, LogEntry, NightStep, Player, RoleId } from "../model/types.ts";

type LogInput = {
  kind?: string;
  title?: string;
  detail?: string;
  playerId?: string | null;
  secret?: boolean;
  consequence?: "death" | "prevented" | "revived";
  /** The host-choice case this line records, when the line is a choice. */
  case?: string;
  /** The acting player of a night step, when the line records one. */
  actorId?: string | null;
  /** The players the step chose, in the host's order. */
  targetIds?: string[];
};

// Trouble Brewing domain: context. No DOM or persistence.

import {
  effectiveRoleId,
  livingPlayers,
  nowIso,
  orderedPlayers,
  seatName,
} from "../model/state.ts";

import { idSuffix } from "../model/ports.ts";
import type { CommandExecutionContext } from "../model/ports.ts";
import type { RevealStepKind } from "../model/reveal.ts";
import { revealPartsFor } from "../model/reveal.ts";
import { freezesRevealParts, showsReturnedGodfatherCard } from "./command-versions.ts";

export function nightAt(state: GameState): DeadAt {
  return { phase: "night", number: Math.max(1, state.night.number || 1) };
}

export function stepKey(
  state: GameState,
  sequenceIndex: number,
  roleId: string | null,
  actorId: string | null,
): string {
  return ["n" + nightAt(state).number, sequenceIndex, roleId || "system", actorId || "all"].join(
    "-",
  );
}

/** Builds a rule-driven private reveal step without inserting it. */
export function revealStep(
  state: GameState,
  kind: RevealStepKind,
  player: Player,
  order: number,
  targetIds: readonly string[] = [],
  version?: string,
): NightStep {
  const step: NightStep = {
    key: stepKey(state, order, kind, player.id),
    kind: "system",
    system: kind,
    roleId: null,
    actorId: player.id,
    actorName: player.name,
    actorAlive: player.alive,
    actorIds: [],
    order,
    targetMode: "none",
    infoKind: "none",
    targetIds: targetIds.map(String),
    given: null,
    result: null,
    note: null,
    pending: null,
    done: false,
    skipped: false,
    completedAt: null,
  };
  // The card is frozen here, at the moment its source resolved, so a later
  // correction cannot rewrite what the recipient was shown. A journal recorded
  // before this field existed must replay without it.
  if (freezesRevealParts(version)) {
    const parts = revealPartsFor(state, step, player, showsReturnedGodfatherCard(version));
    if (parts) step.revealParts = parts;
  }
  return step;
}

/** Adds a rule-driven private reveal step that shows the player a handoff. */
export function insertRevealStep(
  state: GameState,
  kind: RevealStepKind,
  player: Player,
  order: number,
  targetIds: readonly string[] = [],
  version?: string,
): NightStep {
  const step = revealStep(state, kind, player, order, targetIds, version);
  insertStepInto(state.night.queue, step);
  return step;
}

export function executionThreshold(livingCount: number): number {
  return Math.ceil(Math.max(0, Number(livingCount) || 0) / 2);
}

export function dayAt(state: GameState): DeadAt {
  return {
    phase: "day",
    number: Math.max(1, state.day.number || state.night.number || 1),
  };
}

export function currentAt(state: GameState): DeadAt {
  return state.phase === "day" ? dayAt(state) : nightAt(state);
}

export function cycleOf(at: DeadAt): number {
  return at.phase === "night" ? at.number * 2 - 1 : at.number * 2;
}

export function addLog(
  state: GameState,
  entry: LogInput,
  ports: CommandExecutionContext,
): LogEntry {
  const phase =
    state.phase === "day"
      ? "День " + dayAt(state).number
      : state.phase === "night"
        ? "Ночь " + nightAt(state).number
        : state.phase === "over"
          ? "Итог"
          : "Подготовка";
  const item: LogEntry = {
    id: "log-" + (state.log.length + 1) + "-" + idSuffix(ports, 5),
    at: nowIso(ports),
    phase,
    kind: entry.kind || "game",
    title: entry.title || "",
    detail: entry.detail || "",
    playerId: entry.playerId || null,
    secret: Boolean(entry.secret),
  };
  if (entry.consequence) item.consequence = entry.consequence;
  if (entry.case) item.case = entry.case;
  if (entry.actorId !== undefined) item.actorId = entry.actorId;
  if (entry.targetIds) item.targetIds = entry.targetIds.slice();
  state.log.push(item);
  return item;
}

export function playerName(state: GameState, id: string): string {
  return seatName(state, id);
}

// Queue insertion shared by the night builder and the S&V replacement path.
export function insertStepInto(queue: NightStep[], step: NightStep) {
  const at = queue.findIndex((candidate) => (candidate.order || 0) > (step.order || 0));
  if (at === -1) queue.push(step);
  else queue.splice(at, 0, step);
}

/** Sets the console key and the persisted fallback for one step note. */
export function setStepNote(
  step: NightStep,
  key: string,
  vars: Record<string, string | number> | null,
  fallback: string,
): void {
  step.noteKey = key;
  step.noteVars = vars;
  step.note = fallback;
}

export function actorForRole(
  state: GameState,
  roleId: RoleId,
  includeDead: boolean = false,
): Player | null {
  return (
    orderedPlayers(state).find((p) => {
      if (!includeDead && !p.alive) return false;
      return effectiveRoleId(p) === roleId;
    }) || null
  );
}

export function playersWithEffectiveRole(state: GameState, roleId: RoleId): Player[] {
  return orderedPlayers(state).filter((p) => effectiveRoleId(p) === roleId);
}

export function aliveNeighbors(state: GameState, id: string): string[] {
  const ids = state.order;
  const at = ids.indexOf(String(id));
  if (at === -1) return [];
  const alive = new Set(livingPlayers(state).map((p) => p.id));
  const found: string[] = [];
  for (const dir of [-1, 1]) {
    for (let step = 1; step < ids.length; step += 1) {
      const index = (at + dir * step + ids.length) % ids.length;
      const candidate = String(ids[index]);
      if (candidate === String(id)) continue;
      if (alive.has(candidate)) {
        found.push(candidate);
        break;
      }
    }
  }
  return found.filter((value, index) => found.indexOf(value) === index);
}

export function allNeighbors(state: GameState, id: string): string[] {
  const ids = state.order;
  const at = ids.indexOf(String(id));
  if (at === -1 || ids.length < 2) return [];
  return [String(ids[(at - 1 + ids.length) % ids.length]), String(ids[(at + 1) % ids.length])];
}

// ---------------------------------------------------------------------------
// Effects
