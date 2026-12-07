import { useState, type FormEvent } from "react";
import {
  DAY_INTEL,
  INTEL_NOTE_LIMIT,
  NIGHT_INTEL,
  isLegacyRavenkeeperRead,
  type IntelEntry,
  type Notebook,
} from "../../../application/intel/model.ts";
import { useShellPorts } from "../../ports.ts";

type Translate = (key: string) => string;
type Option = { value: string; label: string };

const KINDS: Record<IntelEntry["kind"], string> = {
  claim: "intelKindClaim",
  night: "intelKindNight",
  day: "intelKindDay",
  guess: "intelKindGuess",
  note: "intelKindNote",
};

const ANSWERS: Record<string, string> = {
  yes: "yes",
  no: "no",
  zero: "intelNoOutsiders",
  died: "intelDied",
  survived: "intelSurvived",
  executed: "intelImmediateExecution",
  nothing: "intelNothing",
  goodWin: "intelGoodWon",
  evilWin: "intelEvilWon",
  continued: "intelContinued",
  voted: "intelVoted",
  abstained: "intelAbstained",
};

export function intelAnswerLabel(
  t: Translate,
  result: string,
  roleLabel: (id: string) => string,
  ability?: string,
): string {
  if (ability === "execution" && result === "goodWin") return t("intelExecutedGoodWin");
  const key = ANSWERS[result];
  if (key) return t(key);
  return /^\d+$/.test(result) ? result : roleLabel(result);
}

export function intelAbilityLabel(
  t: Translate,
  role: string,
  roleLabel: (id: string) => string,
): string {
  if (role === "dawn") return t("intelDawnDeath");
  if (role === "execution") return t("execution");
  return roleLabel(role);
}

const DAY_ACTOR: Record<string, string> = {
  virgin: "intelNominee",
  slayer: "intelShooter",
  execution: "intelExecutedPlayer",
  dawn: "intelDeadPlayer",
  saint: "intelDiedByExecution",
  mayor: "intelMayorCandidate",
  butler: "intelVoter",
};

const FIELD = "field min-h-11 w-full min-w-0 text-[16px]";
const LABEL = "grid min-w-0 content-start gap-1 text-[13px] text-muted";

function Choice({
  label,
  value,
  options,
  change,
  placeholder,
  name,
}: {
  label: string;
  value: string;
  options: Option[];
  change: (value: string) => void;
  placeholder?: string;
  name: string;
}) {
  return (
    <label className={LABEL}>
      <span>{label}</span>
      <select
        name={name}
        className={FIELD}
        value={value}
        onChange={(e) => change(e.currentTarget.value)}
      >
        {placeholder && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

interface EditorProps {
  book: Notebook;
  seat: number;
  round: number;
  entry?: IntelEntry;
  onSave: (entry: Omit<IntelEntry, "id">) => void;
  onCancel: () => void;
}

export function IntelEditor({ book, seat, round, entry, onSave, onCancel }: EditorProps) {
  const { strings, roles } = useShellPorts();
  const t = strings.t;
  const [kind, setKind] = useState<IntelEntry["kind"]>(
    entry?.kind ?? (seat === book.self && NIGHT_INTEL[book.token] ? "night" : "claim"),
  );
  const [actor, setActor] = useState(entry?.actor ?? seat);
  const [period, setPeriod] = useState(String(entry?.round ?? round));
  const [learned, setLearned] = useState(String(entry?.recordedRound ?? entry?.round ?? round));
  const [role, setRole] = useState(entry?.role ?? (kind === "night" ? book.token : ""));
  const [targetA, setTargetA] = useState(String(entry?.targets[0] ?? ""));
  const [targetB, setTargetB] = useState(String(entry?.targets[1] ?? ""));
  const [result, setResult] = useState(entry?.result ?? "");
  const [source, setSource] = useState<IntelEntry["source"]>(
    entry?.source ?? (kind === "night" && actor === book.self ? "observed" : "reported"),
  );
  const [note, setNote] = useState(entry?.note ?? "");
  const [error, setError] = useState("");
  const roleLabel = (id: string) => roles.byId(id)?.name ?? "";
  const catalog = roles
    .all()
    .filter((r) => r.edition === "tb" && r.team !== "traveller")
    .sort((a, b) => a.name.localeCompare(b.name, strings.uiLang()));
  const roleOptions = catalog.map((r) => ({ value: r.id, label: r.name }));
  const seatOptions = book.seats.map((label, id) => ({
    value: String(id),
    label: id + 1 + " · " + label,
  }));
  const night = kind === "night" ? NIGHT_INTEL[role] : undefined;
  const isDay = kind === "day";
  const isResult = kind === "night" || isDay;
  const reported =
    kind === "claim" ||
    (kind === "night" && (actor !== book.self || source === "reported")) ||
    (isDay && source === "reported");
  const canInherit = book.token === "recluse" || roles.byId(book.token)?.team === "minion";
  const ownNightRole = (id: string) =>
    !book.token || id === book.token || (canInherit && id === "imp" && Number(period) > 1);
  const abilityOptions = isDay
    ? Object.keys(DAY_INTEL).map((id) => ({
        value: id,
        label: intelAbilityLabel(t, id, roleLabel),
      }))
    : roleOptions.filter(
        (o) => kind !== "night" || (NIGHT_INTEL[o.value] && (reported || ownNightRole(o.value))),
      );
  const targets = isDay
    ? ["virgin", "slayer", "butler"].includes(role)
      ? "one"
      : "none"
    : (night?.targets ?? "none");
  const showTargets = targets !== "none" && !(role === "librarian" && result === "zero");
  const pair = targets === "pair" || targets === "neighbours";
  const allowedTargets = seatOptions.filter(
    (o) => !(night?.excludeActor || (isDay && role === "butler")) || Number(o.value) !== actor,
  );
  const resultOptions: Option[] = [];
  if (isDay) {
    for (const value of DAY_INTEL[role] ?? [])
      resultOptions.push({ value, label: intelAnswerLabel(t, value, roleLabel, role) });
  } else if (night?.answer === "number") {
    const high = role === "empath" ? 2 : book.seats.length;
    for (let value = 0; value <= high; value++)
      resultOptions.push({ value: String(value), label: String(value) });
  } else if (night?.answer === "yesNo") {
    resultOptions.push({ value: "yes", label: t("yes") }, { value: "no", label: t("no") });
  } else if (night && night.answer !== "none") {
    if (role === "librarian") resultOptions.push({ value: "zero", label: t("intelNoOutsiders") });
    for (const r of catalog)
      if (night.answer === "role" || r.team === night.answer)
        resultOptions.push({ value: r.id, label: r.name });
  }

  function changePeriod(value: string) {
    setPeriod(value);
    const n = Number(value);
    if (Number.isSafeInteger(n) && n > Number(learned)) setLearned(value);
  }
  function resetAbility(id: string) {
    setRole(id);
    setTargetA("");
    setTargetB("");
    setResult("");
    setError("");
  }
  function changeKind(value: string) {
    if (
      value !== "night" &&
      value !== "day" &&
      value !== "claim" &&
      value !== "guess" &&
      value !== "note"
    )
      return;
    setKind(value);
    resetAbility(
      value === "night" && actor === book.self && NIGHT_INTEL[book.token] ? book.token : "",
    );
    setSource(value === "night" && actor === book.self && !entry ? "observed" : "reported");
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const n = Number(period);
    if (!Number.isSafeInteger(n) || n < 1) return setError("intelRoundInvalid");
    const recordedRound = reported ? Number(learned) : n;
    if (!Number.isSafeInteger(recordedRound) || recordedRound < n)
      return setError("intelLearnedRoundInvalid");
    if (kind !== "note" && !abilityOptions.some((o) => o.value === role))
      return setError("intelChooseRole");
    if (night?.timing === "first" && n !== 1) return setError("intelFirstNight");
    if (night?.timing === "later" && n === 1) return setError("intelLaterNight");
    if (resultOptions.length && !resultOptions.some((o) => o.value === result))
      return setError("intelChooseAnswer");
    const required = targets !== "neighbours" || targetA !== "" || targetB !== "";
    const selected: number[] = [];
    if (showTargets && required) {
      if (!allowedTargets.some((o) => o.value === targetA)) return setError("intelChoosePlayers");
      selected.push(Number(targetA));
      if (pair) {
        if (targetA === targetB || !allowedTargets.some((o) => o.value === targetB))
          return setError("intelChoosePair");
        selected.push(Number(targetB));
      }
    }
    if (kind === "note" && !note.trim()) return setError("intelWriteNote");
    const witnessed =
      kind === "night"
        ? actor === book.self && source === "observed"
        : kind === "day"
          ? source === "observed"
          : kind !== "claim";
    onSave({
      kind,
      actor,
      round: n,
      ...(recordedRound === n ? {} : { recordedRound }),
      role: kind === "note" ? "" : role,
      targets: selected,
      result: resultOptions.length ? result : "",
      note: note.trim(),
      source: witnessed ? "observed" : "reported",
    });
  }
  const choose = t("intelSelect");
  const actorLabel =
    kind === "night"
      ? "intelAbilityUser"
      : isDay
        ? (DAY_ACTOR[role] ?? "player")
        : kind === "claim"
          ? "intelClaimant"
          : "intelAboutPlayer";
  const firstLabel =
    isDay && role === "virgin"
      ? "intelNominator"
      : isDay && role === "butler"
        ? "intelMaster"
        : role === "undertaker"
          ? "intelExecutedPlayer"
          : targets === "neighbours"
            ? "intelNeighbourA"
            : pair
              ? "intelFirstPlayer"
              : "target";
  return (
    <form
      onSubmit={submit}
      data-intel-editor
      className="grid gap-4 rounded-md border border-edge bg-crypt-2 p-4"
    >
      <h2 className="m-0 font-role text-[23px] text-text">
        {t(entry ? "intelEditEntry" : "intelNewEntry")}
      </h2>
      {entry && isLegacyRavenkeeperRead(entry) && (
        <p className="text-sm text-intel-caution">{t("intelClue_legacyRavenkeeper")}</p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Choice
          label={t("intelEntryType")}
          name="kind"
          value={kind}
          change={changeKind}
          options={Object.entries(KINDS).map(([value, key]) => ({ value, label: t(key) }))}
        />
        <label className={LABEL}>
          <span>
            {t(
              kind === "night"
                ? "intelAbilityNight"
                : isDay && role === "dawn"
                  ? "intelDawnRound"
                  : "intelDayNumber",
            )}
          </span>
          <input
            name="round"
            className={FIELD}
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={period}
            onChange={(e) => changePeriod(e.currentTarget.value)}
          />
        </label>
        <Choice
          label={t(actorLabel)}
          name="actor"
          value={String(actor)}
          options={seatOptions}
          change={(v) => {
            const next = Number(v);
            setActor(next);
            if (kind === "night") {
              setSource(next === book.self && !entry ? "observed" : "reported");
              resetAbility(next === book.self && NIGHT_INTEL[book.token] ? book.token : "");
            } else {
              setTargetA("");
              setTargetB("");
            }
          }}
        />
        {kind !== "note" && (
          <Choice
            label={t(
              isDay
                ? "intelDayAbility"
                : kind === "night"
                  ? "intelNightAbility"
                  : kind === "guess"
                    ? "intelSuspectedRole"
                    : "intelClaimedRole",
            )}
            name="role"
            value={role}
            placeholder={choose}
            options={abilityOptions}
            change={resetAbility}
          />
        )}
        {isResult && role && resultOptions.length > 0 && (
          <Choice
            label={t(isDay ? "intelOutcome" : "intelAnswer")}
            name="result"
            value={result}
            placeholder={choose}
            options={resultOptions}
            change={setResult}
          />
        )}
        {showTargets && (
          <>
            <Choice
              label={t(firstLabel)}
              name="targetA"
              value={targetA}
              placeholder={targets === "neighbours" ? t("intelUnknown") : choose}
              options={allowedTargets}
              change={setTargetA}
            />
            {pair && (
              <Choice
                label={t(targets === "neighbours" ? "intelNeighbourB" : "intelSecondPlayer")}
                name="targetB"
                value={targetB}
                placeholder={targets === "neighbours" ? t("intelUnknown") : choose}
                options={allowedTargets.filter((o) => o.value !== targetA)}
                change={setTargetB}
              />
            )}
          </>
        )}
        {(isDay || (kind === "night" && actor === book.self)) && (
          <Choice
            label={t("intelEvidenceSource")}
            name="source"
            value={source}
            change={(v) => {
              setSource(v === "observed" ? "observed" : "reported");
              if (kind === "night" && v === "observed" && !ownNightRole(role)) resetAbility("");
            }}
            options={[
              { value: "reported", label: t(isDay ? "intelHeardAbout" : "intelReported") },
              { value: "observed", label: t(isDay ? "intelSawAtTable" : "intelObserved") },
            ]}
          />
        )}
      </div>
      {reported && (
        <label className={LABEL}>
          <span>{t("intelLearnedRound")}</span>
          <input
            className={FIELD}
            type="number"
            name="recordedRound"
            inputMode="numeric"
            min={Math.max(1, Number(period) || 1)}
            step={1}
            value={learned}
            onChange={(e) => setLearned(e.currentTarget.value)}
          />
        </label>
      )}
      {kind === "night" && (
        <p className="m-0 text-[13px] text-muted">
          {t(reported ? "intelNightReportHint" : "intelFirsthandNight")}
        </p>
      )}
      {isDay && role === "virgin" && (
        <p className="m-0 text-[13px] text-muted">{t("intelFirstNomOnly")}</p>
      )}
      {isDay && role === "mayor" && (
        <p className="m-0 text-[13px] text-muted">{t("intelMayorCondition")}</p>
      )}
      <label className={LABEL}>
        <span>{t(kind === "note" ? "notes" : "intelOptionalNotes")}</span>
        <textarea
          name="note"
          className={FIELD + " resize-y"}
          rows={2}
          maxLength={INTEL_NOTE_LIMIT}
          value={note}
          onChange={(e) => setNote(e.currentTarget.value)}
        />
      </label>
      {error && (
        <p role="alert" className="m-0 text-[13px] text-danger">
          {t(error)}
        </p>
      )}
      <div className="sticky bottom-0 z-10 grid grid-cols-2 gap-2 border-t border-edge bg-crypt-2 pt-2 pb-[max(.5rem,env(safe-area-inset-bottom))] min-[720px]:static min-[720px]:flex min-[720px]:border-0 min-[720px]:p-0">
        <button type="submit" className="btn btn--accent min-h-11">
          {t("save")}
        </button>
        <button type="button" className="btn min-h-11" onClick={onCancel}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}
