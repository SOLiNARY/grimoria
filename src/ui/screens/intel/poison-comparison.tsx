import type { PoisonCandidate, PoisonNight } from "../../../application/intel/poison-ranking.ts";
import type { IntelEntry, Notebook } from "../../../application/intel/model.ts";
import { useShellPorts } from "../../ports.ts";

interface ComparisonProps {
  book: Notebook;
  night: PoisonNight;
  actor: number;
  date: (entry: IntelEntry) => string;
  title: (entry: IntelEntry) => string;
  onEdit: (entry: IntelEntry) => void;
}

export function PoisonComparison({ book, night, actor, date, title, onEdit }: ComparisonProps) {
  const {
    strings: { t, uiLang },
  } = useShellPorts();
  const current = night.candidates.find((c) => c.actor === actor);
  if (!current) return null;
  const list = new Intl.ListFormat(uiLang(), { type: "conjunction" });
  const names = (actors: number[]) => list.format(actors.map((id) => book.seats[id]!));
  const reason = (candidate: PoisonCandidate) =>
    [
      t("intelPoisonBasis_" + candidate.basis),
      ...candidate.jointSources.map((group) => t("intelPoisonJoint", { names: names(group) })),
    ].join(" ");
  const alternatives = night.candidates
    .filter((c) => !night.leaders.includes(c.actor))
    .map((c) => c.actor);
  return (
    <aside
      data-intel-poison={night.round}
      data-poison-actor={actor}
      data-poison-leaders={night.leaders.join(",")}
      data-poison-candidates={night.candidates.map((c) => c.actor).join(",")}
      className="mt-2 rounded border border-intel-caution/50 bg-crypt px-3 py-2"
    >
      <b className="text-sm text-intel-caution">
        {t("intelPoisonLead", { who: book.seats[actor]!, round: night.round })}
      </b>
      {night.candidates.length > 1 && (
        <p className="mt-1 text-sm">
          {t(night.leaders.length > 1 ? "intelPoisonTie" : "intelPoisonBest", {
            names: names(night.leaders),
          })}
          {alternatives.length > 0 &&
            " " + t("intelPoisonAlternatives", { names: names(alternatives) })}
        </p>
      )}
      <p className="mt-1 text-xs text-muted">{reason(current)}</p>
      <details>
        <summary className="min-h-11 cursor-pointer py-3 text-xs text-accent-text underline">
          {t(
            night.candidates.length > 1 ? "intelPoisonCompareEvidence" : "intelPoisonShowEvidence",
          )}
        </summary>
        <ul className="grid gap-2">
          {night.candidates.map((candidate) => (
            <li key={candidate.actor} className="border-l-2 border-edge pl-2">
              <p className="text-sm">
                <b>{book.seats[candidate.actor]}</b>
                {" · "}
                {reason(candidate)}
              </p>
              {candidate.independent > 0 && (
                <p className="text-xs text-muted">
                  {t("intelPoisonIndependent", { count: candidate.independent })}
                </p>
              )}
              <ul className="grid">
                {candidate.evidenceIds.map((id) => {
                  const e = book.entries.find((item) => item.id === id);
                  return (
                    e && (
                      <li key={id}>
                        <button
                          type="button"
                          className="min-h-11 text-left text-xs break-words text-accent-text underline"
                          onClick={() => onEdit(e)}
                        >
                          {date(e)} · {title(e)} ·{" "}
                          {t(e.source === "observed" ? "intelObserved" : "intelReported")}
                        </button>
                      </li>
                    )
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-muted">{t("intelPoisonReason")}</p>
      </details>
    </aside>
  );
}
