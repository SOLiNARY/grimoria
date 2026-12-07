import { useMemo, useRef, useState } from "react";
import { analyzeNotebook } from "../../../application/intel/analysis.ts";
import type { IntelEntry, Notebook, NotebookRead } from "../../../application/intel/model.ts";
import { useShellPorts } from "../../ports.ts";
import { LanguageSwitch } from "../../components/language-switch.tsx";
import { NotebookSetup } from "./setup.tsx";
import { PlayerDossier } from "./dossier.tsx";
import { IntelEditor } from "./editor.tsx";
import { TownSquare, seatStyle } from "./square.tsx";

function latest(book: Notebook | null) {
  return book?.entries.reduce((n, e) => Math.max(n, e.recordedRound ?? e.round), 1) ?? 1;
}
type PhonePane = "square" | "player";

function phoneTop() {
  if (window.matchMedia("(max-width: 719px)").matches)
    requestAnimationFrame(() => window.scrollTo(0, 0));
}

export function IntelScreen() {
  const {
    intel,
    strings: { t },
    router,
    assets,
    roles,
  } = useShellPorts();
  const [saved, setSaved] = useState<NotebookRead>(() => intel.storage.read());
  const book = saved.ok ? saved.notebook : null;
  const [seat, setSeat] = useState(book?.self ?? 0);
  const [round, setRound] = useState(() => latest(book));
  const [mode, setMode] = useState<"square" | "new" | "settings" | "entry">("square");
  const [pane, setPane] = useState<PhonePane>("square");
  const [edit, setEdit] = useState<IntelEntry | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmRepair, setConfirmRepair] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const dossier = useRef<HTMLDivElement>(null);
  const dated = useMemo(
    () =>
      book && {
        ...book,
        entries: book.entries.filter((e) => (e.recordedRound ?? e.round) <= round),
      },
    [book, round],
  );
  const analysis = useMemo(() => dated && analyzeNotebook(dated), [dated]);
  const competingNights = Object.values(analysis?.poisonNights ?? {})
    .filter((night) => night.candidates.length > 1)
    .sort((a, b) => b.round - a.round);
  function openPane(next: PhonePane) {
    setPane(next);
    if (!window.matchMedia("(max-width: 719px)").matches) return;
    requestAnimationFrame(() => {
      if (next === "player") dossier.current?.focus({ preventScroll: true });
      else
        document
          .querySelector<HTMLButtonElement>('[data-intel-seat="' + seat + '"]')
          ?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    });
  }
  function selectPoisonLead(actor: number, night: number) {
    setSeat(actor);
    setPane("player");
    const entry = dated?.entries.find(
      (e) => e.actor === actor && e.round === night && analysis?.poison[e.id]?.length,
    );
    if (entry) requestAnimationFrame(() => document.getElementById("intel-e-" + entry.id)?.focus());
  }
  function reload() {
    const result = intel.storage.read();
    setSaved(result);
    setPane("square");
    setMode("square");
    setEdit(null);
    setError("");
    setConfirmRepair(false);
    if (result.ok) {
      setSeat(result.notebook?.self ?? 0);
      setRound(latest(result.notebook));
    }
  }
  async function recover() {
    if (!confirmRepair) {
      setConfirmRepair(true);
      return;
    }
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    try {
      const result = await intel.storage.recover();
      setSaved(result);
      setError("");
      setConfirmRepair(false);
      if (result.ok) {
        setSeat(result.notebook?.self ?? 0);
        setRound(latest(result.notebook));
      }
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  async function persist(
    next: Notebook,
    activeSeat: number,
    activeRound: number,
    nextPane: PhonePane = "player",
  ) {
    if (!saved.ok || writing.current) return;
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await intel.storage.write(saved.revision, next);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSaved({ ok: true, notebook: next, revision: result.revision });
      setSeat(activeSeat);
      setRound(activeRound);
      setPane(nextPane);
      phoneTop();
      setEdit(null);
      setMode("square");
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  function openEntry(entry: IntelEntry | null) {
    setConfirmDelete(false);
    setError("");
    setEdit(entry);
    setMode("entry");
    phoneTop();
  }
  function writeEntry(fields: Omit<IntelEntry, "id">) {
    if (!book) return;
    const entry = { ...fields, id: edit?.id ?? intel.newId() };
    const entries = edit
      ? book.entries.map((e) => (e.id === edit.id ? entry : e))
      : [...book.entries, entry];
    void persist(
      { ...book, entries },
      entry.actor,
      Math.max(round, entry.recordedRound ?? entry.round),
    );
  }
  const fail = saved.ok ? error : saved.error;
  return (
    <div className="min-h-dvh bg-crypt text-text">
      <header className="flex flex-wrap items-center justify-between gap-x-3 border-b border-edge bg-crypt-2 px-4">
        <a
          className="inline-flex min-h-11 items-center gap-2 font-role text-lg tracking-wider uppercase"
          href={router.path("/")}
        >
          <img src={assets.url("favicon.svg")} alt="" className="size-7" />
          Grimoria
        </a>
        <LanguageSwitch />
      </header>
      <main
        className={
          "mx-auto max-w-5xl p-4 sm:p-6 " +
          (book && mode === "square"
            ? "max-[719px]:pb-[calc(5rem+env(safe-area-inset-bottom))]"
            : "")
        }
      >
        <p className="font-case text-xs tracking-wider text-muted uppercase">
          {t("sheetScenarioTb")} · {t("intelPrivate")}
        </p>
        <div className="mt-1 mb-4 flex flex-wrap items-center justify-between gap-3">
          <h1
            className={
              "font-role text-4xl sm:text-5xl " +
              (book && mode === "square" && pane === "player" ? "max-[719px]:sr-only" : "")
            }
          >
            {t("intelSquare")}
          </h1>
          {book && mode === "square" && (
            <nav
              aria-label={t("intelNav")}
              className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-[1fr_1fr_auto] items-stretch gap-1 border-t border-edge-2 bg-crypt-2 px-2 pt-2 pb-[calc(.5rem+env(safe-area-inset-bottom))] min-[720px]:static min-[720px]:flex min-[720px]:border-0 min-[720px]:bg-transparent min-[720px]:p-0"
            >
              {(["square", "player"] as const).map((view) => (
                <button
                  type="button"
                  key={view}
                  data-intel-pane={view}
                  aria-pressed={pane === view}
                  className={
                    "min-h-11 min-w-0 rounded px-1 text-sm font-medium min-[720px]:hidden " +
                    (pane === view
                      ? "bg-crypt-3 text-accent-text underline underline-offset-4"
                      : "text-muted")
                  }
                  onClick={() => openPane(view)}
                >
                  {t(view === "square" ? "intelPhoneSquare" : "intelPhonePlayer")}
                </button>
              ))}
              <button
                type="button"
                data-intel-add
                className="btn btn--accent min-h-11 px-3"
                onClick={() => openEntry(null)}
              >
                + <span className="min-[720px]:hidden">{t("intelPhoneAdd")}</span>
                <span className="max-[719px]:hidden">{t("intelAdd")}</span>
              </button>
            </nav>
          )}
        </div>
        {fail && (
          <div
            role="alert"
            className="mb-4 rounded border border-danger bg-danger-top p-3 text-danger-ink"
          >
            {t(
              fail === "stale"
                ? "intelStale"
                : fail === "invalid"
                  ? "intelInvalid"
                  : "intelSaveError",
            )}
            {(!saved.ok || fail === "stale") && (
              <button type="button" onClick={reload} className="btn ml-2">
                {t("intelReload")}
              </button>
            )}
            {!saved.ok && saved.error === "invalid" && (
              <button disabled={busy} type="button" className="btn" onClick={() => void recover()}>
                {t(confirmRepair ? "intelConfirmRecover" : "intelRecover")}
              </button>
            )}
          </div>
        )}
        <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
          {saved.ok && (!book || mode === "new" || mode === "settings") ? (
            <NotebookSetup
              previous={book ?? undefined}
              revise={mode === "settings"}
              onCancel={book ? () => setMode("square") : undefined}
              onSave={(next) =>
                void persist(next, next.self, mode === "settings" ? round : 1, "square")
              }
            />
          ) : book && mode === "entry" ? (
            <>
              <IntelEditor
                key={edit?.id ?? "new"}
                book={book}
                seat={seat}
                round={round}
                {...(edit ? { entry: edit } : {})}
                onCancel={() => {
                  setError("");
                  setMode("square");
                }}
                onSave={writeEntry}
              />
              {edit && (
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <button
                    className="btn text-danger"
                    type="button"
                    onClick={() =>
                      confirmDelete
                        ? void persist(
                            { ...book, entries: book.entries.filter((e) => e.id !== edit.id) },
                            seat,
                            round,
                          )
                        : setConfirmDelete(true)
                    }
                  >
                    {t(confirmDelete ? "intelDeleteConfirm" : "intelDelete")}
                  </button>
                  {confirmDelete && (
                    <button className="btn" type="button" onClick={() => setConfirmDelete(false)}>
                      {t("cancel")}
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            dated &&
            analysis && (
              <>
                <div
                  className={
                    "mb-4 flex flex-wrap items-center justify-between gap-x-4 border-y border-edge py-1 " +
                    (pane === "player" ? "max-[719px]:hidden" : "")
                  }
                >
                  <button
                    type="button"
                    className="min-h-11 text-sm text-muted"
                    onClick={() => setMode("settings")}
                  >
                    {t("intelToken")} ·{" "}
                    <strong className="text-accent-text underline">
                      {roles.byId(dated.token)?.name || t("intelUnrecorded")}
                    </strong>
                  </button>
                  <div className="flex flex-wrap items-center gap-1">
                    <label className="mr-2 text-sm text-muted" htmlFor="intel-round">
                      {t("intelThrough")}
                    </label>
                    <button
                      aria-label={t("intelPrev")}
                      type="button"
                      className="btn size-11"
                      disabled={round === 1}
                      onClick={() => setRound(round - 1)}
                    >
                      −
                    </button>
                    <input
                      id="intel-round"
                      key={round}
                      aria-label={t("intelThrough")}
                      className="field min-h-11 w-16 text-center"
                      type="number"
                      min="1"
                      step="1"
                      defaultValue={round}
                      onBlur={(e) => {
                        const n = e.currentTarget.valueAsNumber;
                        if (Number.isSafeInteger(n) && n > 0) setRound(n);
                        else e.currentTarget.value = String(round);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                      }}
                    />
                    <button
                      aria-label={t("intelNext")}
                      type="button"
                      className="btn size-11"
                      disabled={round === Number.MAX_SAFE_INTEGER}
                      onClick={() => setRound(round + 1)}
                    >
                      +
                    </button>
                  </div>
                </div>
                <div className="grid items-start gap-3 min-[720px]:grid-cols-[1fr_1.1fr]">
                  <div id="intel-seats" className={pane === "player" ? "max-[719px]:hidden" : ""}>
                    <TownSquare
                      book={dated}
                      seats={analysis.seats}
                      selected={seat}
                      onSelect={(next) => {
                        setSeat(next);
                        openPane("player");
                      }}
                    />
                    {competingNights.length > 0 && (
                      <section
                        className="mx-auto mb-2 max-w-md border-t border-edge py-2"
                        aria-labelledby="intel-poison-overview"
                      >
                        <h2 id="intel-poison-overview" className="font-role text-xl">
                          {t("intelPoisonOverview")}
                        </h2>
                        <ul>
                          {competingNights.map((night) => (
                            <li
                              key={night.round}
                              data-intel-night-leaders={night.round}
                              className="flex flex-wrap items-center gap-x-2 text-sm"
                            >
                              <span>
                                {t(
                                  night.leaders.length > 1
                                    ? "intelTiedTargets"
                                    : "intelLeadingTarget",
                                  { round: night.round },
                                )}
                              </span>
                              {night.leaders.map((actor) => (
                                <button
                                  type="button"
                                  key={actor}
                                  data-leader-seat={actor}
                                  className="min-h-11 min-w-11 max-w-full break-words text-left text-intel-caution underline"
                                  onClick={() => selectPoisonLead(actor, night.round)}
                                >
                                  {dated.seats[actor]}
                                </button>
                              ))}
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}
                    <details className="mx-auto max-w-md border-t border-edge">
                      <summary className="min-h-11 cursor-pointer py-3 text-sm text-muted">
                        {t("intelKey")}
                      </summary>
                      <ul className="grid gap-1.5 pb-3 text-sm">
                        {Object.values(seatStyle).map((s) => (
                          <li key={s.key} className={s.text}>
                            {s.icon} {t(s.key)} · {t(s.key + "Legend")}
                          </li>
                        ))}
                      </ul>
                    </details>
                  </div>
                  <div
                    className={"min-w-0 " + (pane === "square" ? "max-[719px]:hidden" : "")}
                    ref={dossier}
                    tabIndex={-1}
                  >
                    <p className="mb-2 text-sm text-muted min-[720px]:hidden">
                      {t("intelThrough")} {round}
                    </p>
                    <PlayerDossier
                      book={dated}
                      seat={seat}
                      analysis={analysis}
                      onEdit={openEntry}
                    />
                  </div>
                </div>
                <div
                  className={
                    "mt-5 border-t border-edge pt-3 " +
                    (pane === "player" ? "max-[719px]:hidden" : "")
                  }
                >
                  <button
                    className="btn"
                    type="button"
                    onClick={() => {
                      setError("");
                      setMode("new");
                      phoneTop();
                    }}
                  >
                    {t("intelNew")}
                  </button>
                </div>
              </>
            )
          )}
        </fieldset>
      </main>
    </div>
  );
}
