// The private reveal surface. One ordered list of parts is shown to one
// recipient; a part whose role or player no longer resolves renders nothing,
// and no part reads game state other than the seat and role it names.
import { useState } from "react";
import { PLACARDS } from "../../../core/model/reveal.ts";
import type { PlacardId, PrivateReveal, RevealPart } from "../../../core/model/reveal.ts";
import type { Alignment, GameState } from "../../../core/model/types.ts";
import { orderedPlayers, playerById } from "../../../core/model/state.ts";
import { barberPromptProjection, tableProjection } from "../../../application/read-models/table.ts";
import { displayName, previewIdentity } from "./helpers.ts";
import { PlayerCardShell, RoleToken } from "./parts.tsx";
import type { ViewPorts } from "./parts.tsx";
import { ShellDialog } from "./dialog-shell.tsx";
import { FIELD_BOX, INLINE, MUTED } from "./styles.ts";
import type { TableView } from "./view.ts";

// A thumbs-up, flipped for evil; the alignment card is the one glyph the
// recipient reads at a glance.
const THUMB_UP = [
  "M7 10v12",
  "M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z",
];

export function RevealParts({
  reveal,
  state,
  ports,
  showRecipient = true,
}: {
  reveal: PrivateReveal;
  state: GameState;
  ports: ViewPorts;
  showRecipient?: boolean;
}) {
  const t = ports.strings.t;
  const recipient = reveal.recipientId ? playerById(state, reveal.recipientId) : null;
  return (
    <div className="grid justify-items-center gap-2" data-reveal-card>
      {showRecipient && recipient ? (
        <p className="m-0 text-[12px] text-ink-2" data-reveal-recipient>
          {t("reveal.recipient")}: {displayName(recipient, t)}
        </p>
      ) : null}
      {reveal.parts.map((part, index) => {
        if (part.kind === "placard") {
          return (
            <p
              key={index}
              className="m-0 font-role text-[22px] leading-tight"
              data-reveal-part="placard"
              data-reveal-placard={part.placard}
            >
              {t("reveal.placard." + part.placard)}
            </p>
          );
        }
        if (part.kind === "alignment") {
          const evil = part.alignment === "evil";
          return (
            <div
              key={index}
              className="grid justify-items-center gap-1"
              data-reveal-part="alignment"
              data-reveal-alignment={part.alignment}
            >
              <svg
                className={`size-16 ${evil ? "rotate-180" : ""}`}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {THUMB_UP.map((d) => (
                  <path key={d} d={d} />
                ))}
              </svg>
              <span className="text-[15px] font-semibold">{t(part.alignment)}</span>
            </div>
          );
        }
        if (part.kind === "role") {
          if (!ports.roles.byId(part.roleId)) return null;
          return (
            <span key={index} data-reveal-part="role">
              <RoleToken id={part.roleId} ports={ports} />
            </span>
          );
        }
        const player = playerById(state, part.playerId);
        if (!player) return null;
        return (
          <p key={index} className="m-0 text-[15px] leading-[1.4]" data-reveal-part="player">
            {t("seat")} {player.seat} · {displayName(player, t)}
          </p>
        );
      })}
    </div>
  );
}

export function RevealCard({ view }: { view: TableView }) {
  const { state, drafts, ports, actions } = view;
  const t = ports.strings.t;
  const reveal = drafts.reveal;
  if (!reveal || !reveal.parts.length) return null;
  return (
    <PlayerCardShell
      label={t("reveal.title")}
      closeLabel={t("hideCard")}
      onClose={actions.closeOverlay}
    >
      <RevealParts reveal={reveal} state={state} ports={ports} />
    </PlayerCardShell>
  );
}

export function BarberPromptCard({ view }: { view: TableView }) {
  const { state, drafts, ports, actions } = view;
  const t = ports.strings.t;
  const prompt = barberPromptProjection(state);
  const [choosing, setChoosing] = useState(false);
  const key = prompt ? `${state.createdAt}:${state.night.number}:${prompt.stepKey}` : "";
  const selected = (drafts.targets.get(key) || []).filter((id) =>
    prompt ? prompt.seats.some((player) => player.id === id) : false,
  );
  if (!prompt) return null;
  const payload = { key: prompt.stepKey, targetIds: selected };
  const preview = actions.preview({ type: "completeNightStep", payload });
  const ready = selected.length === 2 && preview.status === "allowed";
  const apply = () => {
    actions.run({
      type: "completeNightStep",
      payload,
      ...previewIdentity(preview),
    });
  };
  return (
    <PlayerCardShell
      label={t("barber.title")}
      closeLabel={t("hideCard")}
      onClose={actions.closeOverlay}
    >
      <RevealParts
        showRecipient={false}
        reveal={{
          recipientId: prompt.demonId,
          source: { kind: "step", stepKey: prompt.stepKey },
          parts: [
            { kind: "placard", placard: "selected-you" },
            { kind: "role", roleId: "barber" },
          ],
        }}
        state={state}
        ports={ports}
      />
      <p className="m-0 text-[14px] leading-[1.45]" data-barber-invite>
        {t("barber.invite")}
      </p>
      {choosing ? (
        <div className="grid w-full gap-2" data-barber-pick>
          <p className="m-0 text-[12px] text-ink-2">{t("barber.choose")}</p>
          <div className="grid grid-cols-2 gap-1.5">
            {prompt.seats.map((player) => {
              const on = selected.includes(player.id);
              return (
                <button
                  key={player.id}
                  className="btn min-h-11 min-w-0 !justify-start !px-2 text-[13px]"
                  type="button"
                  data-barber-seat={player.id}
                  aria-pressed={on}
                  data-on={on ? "true" : "false"}
                  onClick={() => {
                    const next = on
                      ? selected.filter((id) => id !== player.id)
                      : [...selected, player.id];
                    drafts.putTargets(key, next);
                  }}
                >
                  <span className="truncate">
                    {player.seat} · {displayName(player, t)}
                  </span>
                </button>
              );
            })}
          </div>
          <div className={INLINE}>
            <button
              className="btn btn--accent min-h-11"
              type="button"
              data-act="barber-apply"
              disabled={!ready}
              onClick={apply}
            >
              {t("barber.apply")}
            </button>
            <button
              className="btn min-h-11"
              type="button"
              data-act="barber-back"
              onClick={() => setChoosing(false)}
            >
              {t("back")}
            </button>
          </div>
        </div>
      ) : (
        <div className={`${INLINE} w-full`}>
          <button
            className="btn btn--accent min-h-11"
            type="button"
            data-act="barber-choose"
            onClick={() => setChoosing(true)}
          >
            {t("barber.chooseButton")}
          </button>
          <button
            className="btn min-h-11"
            type="button"
            data-act="barber-decline"
            onClick={() => actions.run({ type: "skipStep", payload: { key: prompt.stepKey } })}
          >
            {t("barber.decline")}
          </button>
        </div>
      )}
    </PlayerCardShell>
  );
}

export function RevealPicker({ view }: { view: TableView }) {
  const { state, ports, actions } = view;
  const t = ports.strings.t;
  const [placard, setPlacard] = useState<PlacardId | "">("");
  const [alignment, setAlignment] = useState<Alignment | "">("");
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [playerIds, setPlayerIds] = useState<string[]>([]);
  const [rolePick, setRolePick] = useState("");
  const [playerPick, setPlayerPick] = useState("");
  const [recipientId, setRecipientId] = useState(() => tableProjection(state).step?.actorId ?? "");

  const players = orderedPlayers(state);
  const roles = [...ports.roles.all()].sort((a, b) => a.name.localeCompare(b.name));

  // The placard and the alignment lead, then every character token and player
  // reference the host added, in the order the host added them.
  const parts: RevealPart[] = [];
  if (placard) parts.push({ kind: "placard", placard });
  if (alignment) parts.push({ kind: "alignment", alignment });
  for (const id of roleIds) parts.push({ kind: "role", roleId: id });
  for (const id of playerIds) parts.push({ kind: "player", playerId: id });

  return (
    <ShellDialog
      open
      onClose={actions.closeOverlay}
      title={t("reveal.title")}
      closeLabel={t("close")}
    >
      <div className="grid gap-2" data-reveal-picker>
        <label className={FIELD_BOX}>
          <span className="label">{t("reveal.placard")}</span>
          <select
            className="field min-h-11"
            data-reveal-placard
            value={placard}
            onChange={(event) => setPlacard(event.target.value as PlacardId | "")}
          >
            <option value="">—</option>
            {PLACARDS.map((id) => (
              <option key={id} value={id}>
                {t("reveal.placard." + id)}
              </option>
            ))}
          </select>
        </label>
        <div className={FIELD_BOX}>
          <span className="label">{t("reveal.role")}</span>
          <div className="grid grid-cols-[minmax(0,1fr)_44px] gap-2">
            <select
              className="field min-h-11"
              data-reveal-role
              aria-label={t("reveal.role")}
              value={rolePick}
              onChange={(event) => setRolePick(event.target.value)}
            >
              <option value="">—</option>
              {roles.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.name}
                </option>
              ))}
            </select>
            <button
              className="btn min-h-11 !justify-center !px-0"
              type="button"
              data-act="reveal-add-role"
              aria-label={t("reveal.role")}
              disabled={!rolePick}
              onClick={() => {
                setRoleIds((previous) => [...previous, rolePick]);
                setRolePick("");
              }}
            >
              +
            </button>
          </div>
          {roleIds.length ? (
            <ul className="m-0 grid list-none gap-1 p-0">
              {roleIds.map((id, index) => (
                <li
                  key={`${id}:${index}`}
                  className="flex min-h-11 items-center justify-between gap-2 rounded-sm border border-edge bg-crypt-3 px-2 text-[12px]"
                  data-reveal-pick-role={id}
                >
                  <span className="truncate">{ports.roles.byId(id)?.name ?? id}</span>
                  <button
                    className="btn min-h-11 min-w-11 !justify-center !px-2"
                    type="button"
                    data-act="reveal-remove-role"
                    aria-label={t("close")}
                    onClick={() =>
                      setRoleIds((previous) => previous.filter((_, position) => position !== index))
                    }
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className={FIELD_BOX}>
          <span className="label">{t("reveal.player")}</span>
          <div className="grid grid-cols-[minmax(0,1fr)_44px] gap-2">
            <select
              className="field min-h-11"
              data-reveal-player
              aria-label={t("reveal.player")}
              value={playerPick}
              onChange={(event) => setPlayerPick(event.target.value)}
            >
              <option value="">—</option>
              {players.map((player) => (
                <option key={player.id} value={player.id}>
                  {player.seat} · {displayName(player, t)}
                </option>
              ))}
            </select>
            <button
              className="btn min-h-11 !justify-center !px-0"
              type="button"
              data-act="reveal-add-player"
              aria-label={t("reveal.player")}
              disabled={!playerPick}
              onClick={() => {
                setPlayerIds((previous) => [...previous, playerPick]);
                setPlayerPick("");
              }}
            >
              +
            </button>
          </div>
          {playerIds.length ? (
            <ul className="m-0 grid list-none gap-1 p-0">
              {playerIds.map((id, index) => {
                const player = playerById(state, id);
                return (
                  <li
                    key={`${id}:${index}`}
                    className="flex min-h-11 items-center justify-between gap-2 rounded-sm border border-edge bg-crypt-3 px-2 text-[12px]"
                    data-reveal-pick-player={id}
                  >
                    <span className="truncate">
                      {player ? `${player.seat} · ${displayName(player, t)}` : id}
                    </span>
                    <button
                      className="btn min-h-11 min-w-11 !justify-center !px-2"
                      type="button"
                      data-act="reveal-remove-player"
                      aria-label={t("close")}
                      onClick={() =>
                        setPlayerIds((previous) =>
                          previous.filter((_, position) => position !== index),
                        )
                      }
                    >
                      ×
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
        <label className={FIELD_BOX}>
          <span className="label">{t("reveal.recipient")}</span>
          <select
            className="field min-h-11"
            data-reveal-recipient
            value={recipientId}
            onChange={(event) => setRecipientId(event.target.value)}
          >
            <option value="">—</option>
            {players.map((player) => (
              <option key={player.id} value={player.id}>
                {player.seat} · {displayName(player, t)}
              </option>
            ))}
          </select>
        </label>
        <label className={FIELD_BOX}>
          <span className="label">{t("reveal.alignment")}</span>
          <select
            className="field min-h-11"
            data-reveal-alignment
            value={alignment}
            onChange={(event) => setAlignment(event.target.value as Alignment | "")}
          >
            <option value="">—</option>
            <option value="good">{t("good")}</option>
            <option value="evil">{t("evil")}</option>
          </select>
        </label>
        <div className={`${INLINE} mt-1`}>
          <button
            className="btn btn--accent min-h-11"
            type="button"
            data-act="reveal-show"
            disabled={!parts.length}
            onClick={() =>
              actions.showReveal({
                recipientId: recipientId || null,
                source: { kind: "manual" },
                parts,
              })
            }
          >
            {t("reveal.show")}
          </button>
          {parts.length ? null : <span className={MUTED}>{t("reveal.empty")}</span>}
        </div>
      </div>
    </ShellDialog>
  );
}
