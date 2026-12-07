// Presentational pieces shared by the console cards.
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { GameState, Player } from "../../../core/model/types.ts";
import { seatProjection } from "../../../application/read-models/table.ts";
import type { PreviewOutcome } from "../../ports.ts";
import type { ShellPorts } from "../../ports.ts";
import { consequencesOf, displayName, rejectionOf, rejectionText, targetNames } from "./helpers.ts";
import {
  ALERT,
  ALERT_BAD,
  CHIP,
  CHIPS,
  MUTED,
  PANEL_HEAD,
  TOKEN,
  TOKEN_BUTTON,
  TOKEN_IMG,
  TOKEN_MINI,
  TOKEN_MINI_IMG,
  TOKEN_MINI_NAME,
  TOKEN_NAME,
} from "./styles.ts";

export type ViewPorts = ShellPorts;

/**
 * The privacy surface: a full-screen card that covers the console, names the
 * audience and puts the close control under focus when it mounts.
 */
export function PlayerCardShell({
  label,
  children,
  closeLabel,
  onClose,
}: {
  label: string;
  children: ReactNode;
  closeLabel: string;
  onClose(): void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, []);
  return (
    <div
      className="fixed inset-0 z-[200] grid min-h-dvh place-items-center overflow-y-auto bg-crypt p-5"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      data-player-card
    >
      <div className="grid w-[min(400px,100%)] justify-items-center gap-3 rounded-lg bg-card-parchment p-6 text-center text-card-ink shadow-deep">
        {children}
      </div>
      <button
        ref={closeRef}
        className="btn min-h-11 min-w-[180px] !justify-center border-edge-2 bg-crypt-2 text-parchment"
        type="button"
        data-act="hide-card"
        onClick={onClose}
      >
        {closeLabel}
      </button>
    </div>
  );
}

/** Shows the engine preview as the six separated consequence states. */
export function ConsequenceList({
  outcome,
  targets,
  state,
  ports,
  suppressRejection,
  rejectionCopy,
}: {
  outcome: PreviewOutcome | null;
  targets: string[];
  state: GameState;
  ports: ViewPorts;
  /** Hides a rejection that only restates an incomplete target selection. */
  suppressRejection?: boolean;
  /** A command-specific sentence that replaces the generic `error.N` copy. */
  rejectionCopy?: string | undefined;
}) {
  const t = ports.strings.t;
  const lines = consequencesOf(outcome, targets).slice(0, 4);
  const rejection = rejectionOf(outcome);
  const reason = rejectionCopy || rejectionText(rejection, t);
  return (
    <div className="grid gap-0.5" data-preview>
      <span className="text-[11px] font-semibold uppercase tracking-[.14em] text-muted">
        {t("ui.consequences")}
      </span>
      {rejection ? (
        suppressRejection ? (
          <p className={`${MUTED} m-0 text-[12px] leading-tight`} data-preview-reason>
            {reason}
          </p>
        ) : (
          <p
            className={`${ALERT} ${ALERT_BAD} m-0 px-1.5 py-1 text-[12px] leading-tight`}
            data-preview-reason
          >
            {reason}
          </p>
        )
      ) : null}
      {lines.length ? (
        <ul className="m-0 grid list-none gap-0.5 p-0 text-[12px] leading-tight">
          {lines.map((line) => (
            <li key={line.kind} className={MUTED} data-consequence={line.kind}>
              <b>{t("ui.consequence." + line.kind)}</b>
              {line.playerIds.length ? ": " + targetNames(line.playerIds, state, t) : ""}
            </li>
          ))}
        </ul>
      ) : rejection ? null : (
        <p className={`${MUTED} !text-[12px]`}>{t("ui.previewEmpty")}</p>
      )}
    </div>
  );
}

export function RoleToken({
  id,
  ports,
  mini = false,
  onOpen,
}: {
  id: string;
  ports: ViewPorts;
  mini?: boolean;
  onOpen?: () => void;
}) {
  const role = ports.roles.byId(id);
  if (!role) return null;
  const content = (
    <>
      <img className={mini ? TOKEN_MINI_IMG : TOKEN_IMG} src={ports.roles.image(role)} alt="" />
      <b className={mini ? TOKEN_MINI_NAME : TOKEN_NAME}>{role.name}</b>
    </>
  );
  const classes = mini ? `${TOKEN_MINI}` : `${TOKEN}${onOpen ? ` ${TOKEN_BUTTON}` : ""}`;
  if (!onOpen) {
    return (
      <span className={classes} data-role-token={id}>
        {content}
      </span>
    );
  }
  return (
    <button className={classes} type="button" data-role-card={id} onClick={onOpen}>
      {content}
    </button>
  );
}

export function EffectBadges({
  state,
  player,
  ports,
}: {
  state: GameState;
  player: Player;
  ports: ViewPorts;
}) {
  const t = ports.strings.t;
  const seat = seatProjection(state, player.id);
  const badges: string[] = [];
  if (player.roleId === "drunk") badges.push(t("ui.drunk"));
  if (player.roleId !== "drunk" && seat.impaired) badges.push(t("ui.poisoned"));
  if (seat.protected) badges.push(t("ui.protected"));
  const master = seat.butlerMasterId;
  if (master) badges.push(t("ui.master") + displayName(state.players[master], t));
  if (state.setup.herringId === player.id || state.herringId === player.id) {
    badges.push(t("ui.herring"));
  }
  for (const reminder of player.reminders || []) badges.push(reminder);
  const used = Object.keys(player.used || {});
  if (used.length) badges.push(t("ui.used") + used.join(", "));
  if (!badges.length) return null;
  return (
    <span className={CHIPS}>
      {badges.map((badge) => (
        <span key={badge} className={CHIP}>
          {badge}
        </span>
      ))}
    </span>
  );
}

export function PanelHead({ label, note }: { label: string; note?: ReactNode }) {
  return (
    <div className={PANEL_HEAD}>
      <span className="label">{label}</span>
      {note === undefined ? null : <span className={MUTED}>{note}</span>}
    </div>
  );
}

export function Warn({
  title,
  children,
  bad = false,
  className = "",
}: {
  title: ReactNode;
  children?: ReactNode;
  bad?: boolean;
  className?: string;
}) {
  return (
    <div className={`${ALERT}${bad ? ` ${ALERT_BAD}` : ""}${className ? ` ${className}` : ""}`}>
      <b>{title}</b>
      {children}
    </div>
  );
}
