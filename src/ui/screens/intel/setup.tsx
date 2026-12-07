import { useState } from "react";
import { correctNotebookSetup, type Notebook } from "../../../application/intel/model.ts";
import { useShellPorts } from "../../ports.ts";

export function NotebookSetup({
  previous,
  revise = false,
  onSave,
  onCancel,
}: {
  previous?: Notebook | undefined;
  revise?: boolean;
  onSave: (book: Notebook) => void;
  onCancel?: (() => void) | undefined;
}) {
  const {
    roles,
    strings: { t },
  } = useShellPorts();
  const [names, setNames] = useState(revise ? (previous?.seats.join("\n") ?? "") : "");
  const [self, setSelf] = useState(revise ? (previous?.self ?? 0) : 0);
  const [token, setToken] = useState(revise ? (previous?.token ?? "") : "");
  const seats = names
    .split(/\r?\n/)
    .map((name) => name.trim())
    .filter(Boolean);
  const valid =
    seats.length >= 5 &&
    seats.length <= 15 &&
    self < seats.length &&
    seats.every((name) => name.length <= 80) &&
    (!revise || seats.length === previous?.seats.length);
  const tokenRole = roles.byId(token);
  const correction = revise && previous ? correctNotebookSetup(previous, seats, self, token) : null;
  return (
    <form
      className="grid max-w-xl gap-5 rounded-lg border border-edge bg-crypt-2 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSave(correction?.notebook ?? { seats, self, token, entries: [] });
      }}
    >
      <div>
        <h2 className="font-role text-2xl">{t(revise ? "intelSettings" : "intelNew")}</h2>
        <p className="mt-1 text-sm text-muted">
          {t(revise ? "intelRenameHint" : previous ? "intelReplaceHint" : "intelPrivateHint")}
        </p>
      </div>
      <label className="grid gap-1.5">
        {t("intelClockwise")}
        <textarea
          data-intel-roster
          required
          rows={5}
          className="rounded border border-line-2 bg-field p-3 text-base"
          value={names}
          onChange={(e) => setNames(e.target.value)}
          aria-describedby="intel-seat-help"
        />
        <small id="intel-seat-help" className="text-muted">
          {t("intelSeatHelp", { count: seats.length })}
        </small>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5">
          {t("intelYourSeat")}
          <select
            className="min-h-11 w-full min-w-0 rounded border border-line-2 bg-field px-2 text-base"
            value={self}
            onChange={(e) => setSelf(Number(e.target.value))}
          >
            {seats.map((name, i) => (
              <option key={i} value={i}>
                {i + 1} · {name}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1.5">
          {t("intelToken")}
          <select
            data-intel-token
            className="min-h-11 w-full min-w-0 rounded border border-line-2 bg-field px-2 text-base"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          >
            <option value="">{t("intelUnrecorded")}</option>
            {roles
              .all()
              .filter((r) => r.edition === "tb" && r.team !== "traveller" && r.id !== "drunk")
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
          </select>
        </label>
      </div>
      {tokenRole && (
        <div className="flex items-center gap-3 text-sm text-muted">
          <img src={roles.image(tokenRole)} alt="" className="size-12 rounded-full bg-parchment" />
          <span>{tokenRole.ability}</span>
        </div>
      )}
      {correction && correction.reclassified.length > 0 && (
        <div aria-live="polite" className="rounded border border-intel-caution/50 p-3 text-sm">
          <p>{t("intelCorrectionSources")}</p>
          <details>
            <summary className="min-h-11 cursor-pointer py-3 text-accent-text">
              {t("intelCorrectionReview", { count: correction.reclassified.length })}
            </summary>
            <ul className="list-inside list-disc">
              {correction.reclassified.map((entry) => (
                <li key={entry.id}>
                  {t("night")} {entry.round} · {seats[entry.actor]} · {roles.byId(entry.role)?.name}
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
      <div className="sticky bottom-0 z-10 grid grid-cols-2 gap-2 border-t border-edge bg-crypt-2 pt-2 pb-[max(.5rem,env(safe-area-inset-bottom))] min-[720px]:static min-[720px]:flex min-[720px]:border-0 min-[720px]:p-0">
        <button
          data-intel-create
          className={"btn btn--accent " + (onCancel ? "" : "col-span-2")}
          disabled={!valid}
          type="submit"
        >
          {t(revise ? "save" : previous ? "intelReplace" : "intelCreate")}
        </button>
        {onCancel && (
          <button className="btn" type="button" onClick={onCancel}>
            {t("cancel")}
          </button>
        )}
      </div>
    </form>
  );
}
