// The storyteller console. Route-level screen: reads the published game
// through one subscription, keeps every transient draft in `useTableDrafts`,
// and dispatches through the shell ports only. The composition is one host
// table: the app bar, a scrollable stage and a fixed action dock.
import { useCallback, useEffect, useRef, useState } from "react";
import type { DispatchResult } from "../../../core/commands/result.ts";
import {
  barberPromptProjection,
  tableProjection,
  targetBounds,
} from "../../../application/read-models/table.ts";
import { playerById } from "../../../core/model/state.ts";
import { useShellPorts } from "../../ports.ts";
import type { PreviewOutcome, ShellPorts } from "../../ports.ts";
import { useGame } from "../../store/use-game.ts";
import { MainCard } from "./cards.tsx";
import { Overlays } from "./dialogs.tsx";
import { correctionContext, privateContext } from "./handoff.ts";
import type { PrivateOverlay } from "./handoff.ts";
import { useTableDrafts } from "./drafts.ts";
import { TableDock } from "./dock.tsx";
import { ArcaneAppBar } from "../../components/arcane/index.ts";
import { TableRing } from "./ring.tsx";
import {
  executionDraftKey,
  nextSelection,
  overlayOutlivesWin,
  rejectionOf,
  rejectionOfHistory,
  rejectionText,
} from "./helpers.ts";
import type { Rejection } from "./helpers.ts";
import { readStepDraft } from "./step-draft.ts";
import type { TableActions, TableView } from "./view.ts";
import { ALERT, ALERT_BAD, HOST } from "./styles.ts";

export function TableScreen() {
  const ports = useShellPorts();
  const snapshot = useGame(ports.game);
  const state = snapshot.state;
  const [guidedPreference] = useState(() => ports.prefs.read("pg.guided") === "true");
  // Read the recovery record once, for the step that is current at mount: a
  // reload mid-night reopens it with the host's untouched choices.
  const [restoredDraft] = useState(() => {
    const step = tableProjection(state).step;
    return step
      ? readStepDraft(ports.prefs.read, `${state.createdAt}:${state.night.number}:${step.key}`)
      : null;
  });
  const drafts = useTableDrafts(guidedPreference, restoredDraft);
  const [handoff, setHandoff] = useState<{
    key: string | null;
    context: string | null;
    state: typeof state;
  } | null>(null);
  const [rejection, setRejection] = useState<Rejection | null>(null);
  const [dismissedDawn, setDismissedDawn] = useState<Set<string>>(() => new Set());
  const returnFocus = useRef<HTMLElement | null>(null);
  const hadOverlay = useRef(false);

  // An import, a fresh game, a new day or a phase change must not reuse the
  // previous execution target or its survival flag. The key moves with the
  // day and the phase, so a target chosen yesterday can never execute today.
  const dayKey = executionDraftKey(state);
  useEffect(() => {
    drafts.setExecuteTarget("");
    drafts.setExecuteSurvives(false);
  }, [state.createdAt, dayKey, drafts.setExecuteTarget, drafts.setExecuteSurvives]);

  const resetOverlay = drafts.closeOverlay;
  const closeOverlay = useCallback(() => {
    setHandoff(null);
    resetOverlay();
  }, [resetOverlay]);
  const overlay = drafts.overlay;
  const isHandoff =
    overlay === "player" ||
    overlay === "info" ||
    overlay === "grimoire" ||
    overlay === "reveal" ||
    overlay === "bluffs" ||
    overlay === "barberPrompt";
  // Replace the private view before React commits replacement content. Once
  // covered, even restoring the original game cannot reopen it on the device.
  if (
    isHandoff &&
    (!handoff?.context || handoff.context !== privateContext(state, overlay, handoff.key))
  ) {
    drafts.setOverlay("covered");
    setHandoff(null);
  }
  if (overlay === "correction" && drafts.correction?.context !== correctionContext(state)) {
    closeOverlay();
  }
  useEffect(() => {
    if (!drafts.overlay) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeOverlay();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drafts.overlay, closeOverlay]);

  // A win ends the game behind the console; the dialog open at that moment
  // would cover the over panel. Close it once, on the transition, so the host
  // can still open the roster and the menu afterwards. Export and import keep
  // their content.
  const closedOnWin = useRef(false);
  useEffect(() => {
    if (!state.winner) {
      closedOnWin.current = false;
      return;
    }
    if (closedOnWin.current) return;
    closedOnWin.current = true;
    if (drafts.overlay && !overlayOutlivesWin(drafts.overlay)) closeOverlay();
  }, [state.winner, drafts.overlay, closeOverlay]);

  // A privacy surface hides the console but keeps it mounted, so the trigger
  // stays reachable; a trigger inside a closed dialog is replaced by the dock.
  useEffect(() => {
    if (drafts.overlay) {
      hadOverlay.current = true;
      return;
    }
    if (!hadOverlay.current) return;
    hadOverlay.current = false;
    const target = returnFocus.current;
    const frame = requestAnimationFrame(() => {
      if (target?.isConnected) target.focus();
      else
        document.querySelector<HTMLElement>('[data-act="roster"], [data-act="show-info"]')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [drafts.overlay]);

  const run = useCallback(
    (command: Parameters<ShellPorts["commands"]["dispatch"]>[0]): DispatchResult => {
      const result = ports.commands.dispatch(command);
      const rejection = rejectionOf(result);
      // `error.66` is an illegal answer in a step, but in a madness review the
      // same code means the review condition changed; give each its own copy.
      setRejection(
        rejection?.code === "error.66" && command.type === "madnessPenalty"
          ? { text: ports.strings.t("ui.madnessTransitionBlock"), code: null }
          : rejection,
      );
      return result;
    },
    [ports],
  );

  const preview = useCallback(
    (command: Parameters<ShellPorts["commands"]["preview"]>[0]): PreviewOutcome =>
      ports.commands.preview(command),
    [ports],
  );

  const captureFocus = () => {
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  };

  const openHandoff = (kind: PrivateOverlay, key: string | null) => {
    captureFocus();
    // The store keeps the top-level state object across publications. Keep the
    // handed-out contents fixed while an unrelated save updates that object.
    setHandoff({ key, context: privateContext(state, kind, key), state: structuredClone(state) });
    drafts.setOverlay(kind);
  };

  const openCorrection = (playerId: string, kind: "alive" | "twin" = "alive") => {
    const player = playerById(state, playerId);
    captureFocus();
    drafts.setCorrection({
      context: correctionContext(state),
      playerId,
      kind,
      value: kind === "twin" ? "" : player && player.alive ? "dead" : "alive",
      reason: "",
    });
    drafts.setOverlay("correction");
  };

  const actions: TableActions = {
    run,
    preview,
    rejection,
    dismissRejection: () => setRejection(null),
    undo: () => {
      const result = ports.history.undo();
      if (!result.ok) {
        setRejection(rejectionOfHistory(result));
        return;
      }
      closeOverlay();
    },
    redo: () => {
      const result = ports.history.redo();
      if (!result.ok) {
        setRejection(rejectionOfHistory(result));
        return;
      }
      closeOverlay();
    },
    closeOverlay,
    closeRole: () => {
      drafts.setOverlay(drafts.roleCardBack);
      drafts.setRoleCardBack(null);
      drafts.setRoleCardId(null);
    },
    openRole: (id) => {
      captureFocus();
      drafts.setRoleCardBack(drafts.overlay);
      drafts.setRoleCardId(id);
      drafts.setOverlay("role");
    },
    openPlayerCard: (id) => {
      drafts.setPlayerCardId(id);
      openHandoff("player", id);
    },
    openInfo: (key) => {
      drafts.setInfoKey(key);
      openHandoff("info", key);
    },
    closeInfo: () => {
      setHandoff(null);
      drafts.setInfoKey(null);
      drafts.setOverlay("step");
    },
    openCorrection,
    selectSeat: (playerId) => {
      if (state.phase === "day") {
        // The seat opens the player sheet; the dock stays the one execution
        // control and reads the target chosen there.
        captureFocus();
        drafts.setPlayerCardId(playerId);
        drafts.setOverlay("playerSheet");
        return;
      }
      const projection = tableProjection(state);
      // While the host owes the Demon's heir, no later step takes a target.
      const step = projection.pendingDemonChange ? null : projection.step;
      if (state.phase !== "night" || !step || step.targetMode === "none") {
        openCorrection(playerId);
        return;
      }
      const key = `${state.createdAt}:${state.night.number}:${step.key}`;
      const list = drafts.targets.get(key) || [];
      const before = list[0];
      const next = nextSelection(list, playerId, targetBounds(step).max);
      drafts.putTargets(key, next);
      // A new set of targets answers a new question: every answer tuned to the
      // old choice, including its wording, goes with it.
      drafts.dropGiven(key);
      drafts.dropRegistrations(key);
      // A new victim drops the stored redirect. The Mayor's fate is the
      // Storyteller's choice, so a seat tap never answers it (Mayor r3261).
      if (before !== next[0]) {
        drafts.dropRedirect(key);
        drafts.putBmrPoison(key, null);
      }
    },
    openGrimoire: () => {
      openHandoff("grimoire", tableProjection(state).step?.key ?? null);
    },
    openBluffs: () => {
      openHandoff("bluffs", null);
    },
    openReveal: () => {
      captureFocus();
      drafts.setOverlay("revealPick");
    },
    openBarberPrompt: () => {
      const prompt = barberPromptProjection(state);
      if (!prompt) return;
      openHandoff("barberPrompt", prompt.stepKey);
    },
    showReveal: (reveal) => {
      drafts.setReveal(reveal);
      openHandoff("reveal", null);
    },
    openExport: () => {
      captureFocus();
      try {
        drafts.setExportText(ports.game.exportGame(ports.notes.read()));
        drafts.setOverlay("export");
      } catch (error) {
        closeOverlay();
        setRejection({ code: null, text: error instanceof Error ? error.message : String(error) });
      }
    },
    openImport: () => {
      captureFocus();
      drafts.setOverlay("import");
    },
    toggleGuided: (open) => {
      drafts.setGuided(open);
      ports.prefs.write("pg.guided", String(open));
    },
    startTimer: () => drafts.setTimerEnd(Date.now() + 5 * 60 * 1000),
    stopTimer: () => drafts.setTimerEnd(null),
    armNew: () => {
      if (!drafts.armedNew) {
        drafts.setArmedNew(true);
        window.alert(ports.strings.t("ui.newConfirm"));
        return;
      }
      actions.startNewGame();
    },
    startNewGame: () => {
      const result = run({ type: "newGame", payload: { count: 8 } });
      if (result.status !== "allowed") {
        drafts.setArmedNew(false);
        return;
      }
      drafts.setArmedNew(false);
      ports.router.go("/bag");
    },
    applyImport: () => {
      if (!window.confirm(ports.strings.t("ui.importConfirm"))) return;
      const result = ports.commands.dispatch({
        type: "importGame",
        payload: { text: drafts.importText },
      });
      if (result.status !== "allowed") {
        setRejection(rejectionOf(result) ?? { text: ports.strings.t("importError"), code: null });
        return;
      }
      setRejection(null);
      closeOverlay();
    },
    download: () => {
      const blob = new Blob([drafts.exportText], { type: "application/json" });
      const anchor = document.createElement("a");
      anchor.href = URL.createObjectURL(blob);
      anchor.download = "grimoria-tb.json";
      anchor.click();
      URL.revokeObjectURL(anchor.href);
    },
  };

  const view: TableView = { state, viewVersion: snapshot.viewVersion, ports, drafts, actions };
  const t = ports.strings.t;
  const privacy = isHandoff || overlay === "covered";
  const rejectionWarning = rejection ? (
    <div className={`${ALERT} ${ALERT_BAD}`} role="alert" data-rejection>
      <b>{t("ui.rejectedTitle")}</b>
      <p className="my-1">{rejectionText(rejection, t) || t("setupErrors")}</p>
      <button
        className="btn"
        type="button"
        data-act="dismiss-rejection"
        onClick={actions.dismissRejection}
      >
        {t("ui.dismiss")}
      </button>
    </div>
  ) : null;
  return (
    <div className="flex h-dvh min-h-0 flex-col">
      <div hidden={privacy} className="flex min-h-0 flex-1 flex-col">
        <ArcaneAppBar current="table" />
        <div className={`host ${HOST} flex min-h-0 flex-1 flex-col`} data-console="table">
          {rejectionWarning}
          <main
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-12 pt-8"
            data-table-stage
            aria-label={t("table")}
          >
            {state.phase === "day" || state.phase === "night" ? (
              <TableRing
                view={view}
                dismissedDawn={dismissedDawn}
                onDismissDawn={(key) => setDismissedDawn((previous) => new Set(previous).add(key))}
              />
            ) : state.phase === "over" ? (
              <div className="mx-auto mt-2 grid w-full max-w-[900px] gap-2">
                <MainCard view={view} />
              </div>
            ) : (
              <div className="mx-auto flex min-h-full w-full max-w-[1100px] flex-col gap-3 py-3 min-[620px]:justify-center">
                <MainCard view={view} />
              </div>
            )}
          </main>
          <TableDock view={view} />
        </div>
      </div>
      <Overlays view={isHandoff && handoff ? { ...view, state: handoff.state } : view} />
    </div>
  );
}
