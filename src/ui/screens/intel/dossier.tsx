import type { analyzeNotebook } from "../../../application/intel/analysis.ts";
import type { IntelEntry, Notebook } from "../../../application/intel/model.ts";
import { useShellPorts } from "../../ports.ts";
import { intelAbilityLabel, intelAnswerLabel } from "./editor.tsx";
import { seatStyle } from "./square.tsx";

type Analysis = ReturnType<typeof analyzeNotebook>;
export function PlayerDossier({
  book,
  seat,
  analysis,
  onEdit,
}: {
  book: Notebook;
  seat: number;
  analysis: Analysis;
  onEdit: (entry: IntelEntry) => void;
}) {
  const {
    roles,
    strings: { t },
  } = useShellPorts();
  const roleName = (id: string) => roles.byId(id)?.name ?? "";
  const { status, clues } = analysis.seats[seat]!;
  const tone = seatStyle[status];
  const ids = new Set(clues.flatMap((clue) => clue.ids));
  const entries = book.entries
    .filter((e) => e.actor === seat || e.targets.includes(seat) || ids.has(e.id))
    .toReversed()
    .sort((a, b) => (b.recordedRound ?? b.round) - (a.recordedRound ?? a.round));
  const role =
    seat === book.self
      ? book.token
      : entries.find((e) => e.actor === seat && (e.kind === "claim" || e.kind === "night"))?.role;
  const guess = entries.find((e) => e.kind === "guess" && e.actor === seat);
  const roleData = role ? roles.byId(role) : null;
  const date = (entry: IntelEntry) =>
    t(entry.kind === "night" || (entry.role === "dawn" && entry.kind === "day") ? "night" : "day") +
    " " +
    entry.round;
  function title(entry: IntelEntry) {
    const who = book.seats[entry.actor]!;
    if (entry.kind === "claim" || entry.kind === "guess")
      return t(entry.kind === "claim" ? "intelClaimsRole" : "intelGuessRole", {
        who,
        role: roleName(entry.role),
      });
    if (entry.kind === "note") return who + " · " + entry.note;
    const action = intelAbilityLabel(t, entry.role, roleName);
    const result = intelAnswerLabel(t, entry.result, roleName, entry.role);
    return [who + " · " + action, entry.targets.map((id) => book.seats[id]).join(" + "), result]
      .filter(Boolean)
      .join(" → ");
  }
  return (
    <section
      aria-live="polite"
      data-intel-dossier
      className="min-w-0 rounded-lg border border-edge bg-crypt-2 p-4 sm:p-5"
    >
      <small className="font-case text-xs uppercase tracking-wider text-muted">
        {t("intelSeatIndex", { seat: seat + 1 })} · {t("intelPlayerNotes")}
      </small>
      <div className="my-2 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-role text-3xl break-words">{book.seats[seat]}</h2>
          <p className="text-sm text-muted">
            {t(seat === book.self ? "intelToken" : "intelClaimed")} ·{" "}
            {roleData?.name || t("intelUnrecorded")}
          </p>
          {guess && (
            <p className="text-sm text-muted">
              {t("intelMyGuess")} · {roleName(guess.role)}
            </p>
          )}
        </div>
        {roleData && (
          <img
            src={roles.image(roleData)}
            alt=""
            className="size-12 shrink-0 rounded-full border border-edge-2 bg-parchment"
          />
        )}
      </div>
      <strong
        className={
          "inline-flex items-center gap-2 rounded border px-2 py-1 font-case text-xs " + tone.disc
        }
      >
        <span aria-hidden="true">{tone.icon}</span>
        {t(tone.key)}
      </strong>
      <h3 className="mt-5 font-role text-xl">{t("intelWhy")}</h3>
      {clues.length === 0 ? (
        <p className="mt-1 text-sm text-muted">{t("intelOpenWhy")}</p>
      ) : (
        <ul className="mt-2 grid gap-3">
          {clues.map((clue) => (
            <li key={clue.key + clue.ids.join(",")} className="border-l-2 border-edge-2 pl-3">
              <p className="text-sm">{t("intelClue_" + clue.key)}</p>
              <div className="flex flex-wrap items-center gap-x-2">
                {clue.ids.map((id) => {
                  const e = entries.find((item) => item.id === id);
                  return (
                    e && (
                      <a
                        key={id}
                        href={"#intel-e-" + id}
                        className="inline-flex min-h-11 items-center text-xs break-words text-accent-text underline"
                      >
                        {date(e)} · {book.seats[e.actor]} ·{" "}
                        {e.role ? intelAbilityLabel(t, e.role, roleName) : t("intelEntry")}
                      </a>
                    )
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      )}
      <h3 className="mt-5 border-t border-edge pt-4 font-role text-xl">{t("intelEvidence")}</h3>
      {entries.length === 0 && <p className="mt-1 text-sm text-muted">{t("intelEmptySeat")}</p>}
      <ul className="divide-y divide-edge">
        {entries.map((e) => (
          <li
            key={e.id}
            id={"intel-e-" + e.id}
            tabIndex={-1}
            className="scroll-mt-5 py-3 target:rounded target:outline-2 target:outline-accent-text"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <small className="font-case text-xs text-muted">
                  {date(e)} ·{" "}
                  {t(
                    e.kind === "guess"
                      ? "intelMyGuess"
                      : e.kind === "note"
                        ? "intelPersonal"
                        : e.source === "observed"
                          ? "intelObserved"
                          : "intelReported",
                  )}
                </small>
                <p className="break-words">{title(e)}</p>
                {e.recordedRound !== undefined && e.recordedRound !== e.round && (
                  <p className="text-xs text-muted">
                    {t("intelHeardOn", { round: e.recordedRound })}
                  </p>
                )}
                {e.kind !== "note" && e.note && (
                  <p className="text-sm break-words text-muted">{e.note}</p>
                )}
              </div>
              <button
                className="min-h-11 shrink-0 text-sm text-accent-text underline"
                type="button"
                onClick={() => onEdit(e)}
              >
                {t("intelEdit")}
              </button>
            </div>
            {analysis.poison[e.id]?.map((p) => (
              <div
                key={p.actor + "-" + p.round}
                data-intel-poison={p.round}
                className="mt-2 rounded border border-intel-caution/50 bg-crypt px-3 py-2"
              >
                <b className="text-sm text-intel-caution">
                  {t(p.independent > 1 ? "intelStrongerLead" : "intelPoisonLead", {
                    who: book.seats[p.actor]!,
                    round: p.round,
                  })}
                </b>
                <p className="text-xs text-muted">{t("intelPoisonReason")}</p>
                <div className="flex flex-wrap gap-x-2">
                  {p.clueIds
                    .filter((id) => id !== e.id)
                    .map((id) => {
                      const other = book.entries.find((item) => item.id === id);
                      return (
                        other && (
                          <button
                            type="button"
                            key={id}
                            className="min-h-11 text-left text-xs text-accent-text underline"
                            onClick={() => onEdit(other)}
                          >
                            {date(other)} · {title(other)}
                          </button>
                        )
                      );
                    })}
                </div>
              </div>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
