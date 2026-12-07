// The session entry. Composition follows the reference poster: a full-bleed
// hero with the script's seals behind the display type, a status board, a
// full-width action bar, then the scripts, the opening night and the materials.
import { bagCounts, compositionFor, nightSequence } from "../../core/model/rules.ts";
import { livingPlayers, orderedPlayers } from "../../core/model/state.ts";
import type { Role } from "../../core/model/types.ts";
import { progressProjection, tableProjection } from "../../application/read-models/table.ts";
import { ArcaneAppBar } from "../components/arcane/index.ts";
import { useShellPorts } from "../ports.ts";
import { sheetPath } from "../sheet-route.ts";
import { useGame } from "../store/use-game.ts";
import { APP_VERSION } from "../version.ts";

const REFERENCE_LINKS = [
  ["reference", "referenceNav"],
  ["sheet", "roleSheet"],
  ["help", "help"],
] as const;

const PLAY_LINKS = [
  ["bag", "navBag"],
  ["table", "table"],
] as const;

const EDITIONS = [
  { id: "tb", name: "sheetScenarioTb", emblem: "imp" },
  { id: "bmr", name: "sheetScenarioBmr", emblem: "zombuul" },
  { id: "snv", name: "sheetScenarioSnv", emblem: "vortox" },
] as const;

const TEAMS = ["townsfolk", "outsider", "minion", "demon"] as const;
const TEAM_INK: Record<string, string> = {
  townsfolk: "text-townsfolk",
  outsider: "text-outsider",
  minion: "text-minion",
  demon: "text-demon",
};

const PAGE = "mx-auto w-full max-w-[1180px] px-5 min-[780px]:px-10";

export function HomeScreen() {
  const ports = useShellPorts();
  const { state } = useGame(ports.game);
  const { t, roleCount, teamText } = ports.strings;
  const resume = state.phase !== "setup";
  const players = orderedPlayers(state);
  const living = livingPlayers(state).length;
  const dead = players.length - living;
  const claimed = players.filter((player) => player.claimed).length;
  const threshold = tableProjection(state).threshold;
  const progress = progressProjection(state);
  const composition = bagCounts(state.setup.roles);
  const target =
    compositionFor(
      state.setup.count,
      state.setup.roles,
      state.setup.godfatherOutsider === -1 ? -1 : 1,
    ) ?? composition;
  const scriptName = state.script?.name ?? t("sheetScenarioTb");
  const phase =
    state.phase === "night"
      ? `${t("night")} ${state.night.number}`
      : state.phase === "day"
        ? `${t("day")} ${state.day.number}`
        : state.phase === "seat" || state.phase === "deal"
          ? t("seats")
          : state.phase === "over"
            ? t("gameOver")
            : t("setup");
  const scenarios = ports.roles.all().filter((role) => role.team !== "traveller");
  const edition =
    state.script?.edition === "bmr" || state.script?.edition === "snv"
      ? state.script.edition
      : "tb";
  const emblem = ports.roles.byId(EDITIONS.find((item) => item.id === edition)?.emblem ?? "imp");
  const cast = scenarios.filter((role) => role.edition === edition).length;
  const order = nightSequence(1, edition)
    .map((id) => ports.roles.byId(id))
    .filter((role): role is Role => role !== null);
  const share = (done: number, total: number) => (total > 0 ? Math.round((done / total) * 100) : 0);
  const rise = (index: number) => ({ animationDelay: `${index * 45}ms` });
  const action = resume
    ? t("newRound")
    : t(state.setup.roles.length ? "homeResumeSetup" : "homeStart");

  return (
    <>
      <ArcaneAppBar current="home" />
      <main className="relative isolate min-h-[calc(100dvh-3.5rem)] bg-crypt text-text">
        <section className="relative isolate overflow-hidden border-b border-edge">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(52%_64%_at_88%_22%,rgba(62,111,182,.2),transparent_68%)]"
          />

          {resume && (
            <a
              className="block border-b border-edge bg-crypt-2/70 transition-colors hover:bg-crypt-3"
              data-act="home-secondary"
              href={ports.router.path("table")}
            >
              <span className={`${PAGE} flex min-h-[52px] items-center gap-4`}>
                <span className="flex min-w-0 items-center gap-2.5 text-[14px] font-medium">
                  <span aria-hidden="true" className="size-1.5 shrink-0 bg-amber" />
                  <span className="truncate">
                    {t(state.phase === "over" ? "review" : "homeContinueCase")}
                  </span>
                </span>
                <span className="ml-auto hidden truncate text-[11.5px] tabular-nums text-muted min-[560px]:block">
                  {phase} · {scriptName} · {living} {t("alive")}
                </span>
                <span
                  aria-hidden="true"
                  className="font-pixel text-xl leading-none text-accent-text"
                >
                  →
                </span>
              </span>
            </a>
          )}

          <div className={`${PAGE} relative pt-8 pb-7 min-[900px]:pt-9 min-[900px]:pb-8`}>
            {emblem && (
              <img
                alt=""
                aria-hidden="true"
                className="pointer-events-none absolute top-2 right-0 -z-10 hidden h-[19rem] w-auto rotate-[-5deg] opacity-25 [filter:drop-shadow(0_24px_48px_rgba(0,0,0,.8))] [mask-image:linear-gradient(170deg,#000_45%,transparent_92%)] min-[900px]:block"
                src={ports.roles.image(emblem)}
              />
            )}
            <div className="relative min-w-0">
              <h1 className="px-print max-w-[16ch] font-pixel text-[clamp(44px,6.2vw,104px)] font-bold leading-[.86] text-balance uppercase">
                {t("homeTitle")}
              </h1>
              <p className="mt-5 max-w-[42ch] text-[15px] leading-[1.65] text-muted">
                {t("homeLead")}
              </p>
              <div className="mt-7 flex flex-col items-stretch">
                <a
                  className="group flex min-h-[62px] items-center justify-between gap-3 bg-amber px-6 text-[13px] font-semibold tracking-[.14em] uppercase text-btn-accent-text transition-colors hover:bg-amber-2"
                  data-act="home-start"
                  href={ports.router.path("bag")}
                >
                  <span className="flex-1 text-center">{action}</span>
                  <span
                    aria-hidden="true"
                    className="font-pixel text-lg leading-none transition-transform group-hover:translate-x-1.5"
                  >
                    →
                  </span>
                </a>
                {!resume && (
                  <a
                    className="mt-1 inline-flex min-h-11 items-center gap-2 py-2 text-[13px] font-medium text-muted underline-offset-4 hover:text-text hover:underline"
                    data-act="home-secondary"
                    href={ports.router.path("demo")}
                  >
                    {t("homeRunDemo")}
                    <span aria-hidden="true">→</span>
                  </a>
                )}
              </div>
              <dl className="mt-6 grid max-w-[460px] grid-cols-3 gap-4 border-t border-edge pt-3">
                {[
                  [cast, t("roles")],
                  [order.length, t("firstNight")],
                ].map(([value, label]) => (
                  <div key={label}>
                    <dd className="m-0 font-pixel text-[26px] font-bold leading-none tabular-nums text-text">
                      {value}
                    </dd>
                    <dt className="mt-1 text-[10px] leading-tight tracking-[.12em] uppercase text-muted">
                      {label}
                    </dt>
                  </div>
                ))}
                <div>
                  <dd className="m-0 font-pixel text-[26px] font-bold leading-none tabular-nums text-text">
                    5–15
                  </dd>
                  <dt className="mt-1 text-[10px] leading-tight tracking-[.12em] uppercase text-muted">
                    {t("players")}
                  </dt>
                </div>
              </dl>
            </div>
          </div>
        </section>

        <section aria-labelledby="home-scripts" className="border-b border-edge">
          <div className={`${PAGE} pt-8 pb-10`}>
            <h2
              id="home-scripts"
              className="font-pixel text-[clamp(26px,3.4vw,40px)] font-bold leading-none uppercase"
            >
              {t("scriptOfficial")}
            </h2>
            <div className="mt-4 grid gap-px bg-edge min-[720px]:grid-cols-3">
              {EDITIONS.map((item) => {
                const count = scenarios.filter((role) => role.edition === item.id).length;
                const role = ports.roles.byId(item.emblem);
                return (
                  <article key={item.id} className="bg-crypt">
                    <a
                      className="group flex h-full flex-col bg-crypt-2 no-underline transition-colors hover:bg-crypt-3 max-[719px]:flex-row max-[719px]:items-center"
                      href={ports.router.path(sheetPath(ports.locale.current(), item.id))}
                    >
                      <span
                        aria-hidden="true"
                        className="grid h-[112px] place-items-center border-b border-edge [background-image:radial-gradient(circle,var(--color-edge)_1px,transparent_1.5px)] [background-size:8px_8px] max-[719px]:h-auto max-[719px]:w-[112px] max-[719px]:shrink-0 max-[719px]:border-r max-[719px]:border-b-0"
                      >
                        {role && (
                          <img
                            alt=""
                            className="size-[80px] object-contain [filter:drop-shadow(0_10px_18px_rgba(0,0,0,.55))] transition-transform group-hover:-translate-y-1"
                            src={ports.roles.image(role)}
                          />
                        )}
                      </span>
                      <span className="flex flex-1 flex-col justify-between gap-4 p-4">
                        <span className="block font-pixel text-[24px] font-bold leading-none uppercase">
                          {t(item.name)}
                        </span>
                        <span className="flex items-center justify-between gap-3 text-[11px] tracking-[.06em] uppercase tabular-nums text-muted">
                          {item.id.toUpperCase()} · {count} {roleCount(count)}
                          <span
                            aria-hidden="true"
                            className="font-pixel text-base leading-none transition-transform group-hover:translate-x-1 group-hover:text-accent-text"
                          >
                            →
                          </span>
                        </span>
                      </span>
                    </a>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        <section aria-labelledby="home-now" className="border-b border-edge">
          <div className={`${PAGE} py-10`}>
            <div className="relative overflow-hidden border border-edge-2 bg-crypt-2">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_90%_at_70%_0%,rgba(62,111,182,.16),transparent_70%)]"
              />
              <div className="relative border-b border-edge px-5 py-4 min-[720px]:px-7">
                <h2
                  id="home-now"
                  className="m-0 font-pixel text-[clamp(26px,3.4vw,40px)] font-bold leading-none uppercase"
                >
                  {resume ? phase : t("setupTitle")}
                </h2>
                <p className="mt-1.5 text-[11px] tracking-[.12em] uppercase text-muted">
                  {scriptName}
                  {state.winner && (
                    <span className="ml-3 text-amber-ink">
                      {t(state.winner.team === "good" ? "winnerGood" : "winnerEvil")}
                    </span>
                  )}
                </p>
              </div>

              {resume ? (
                <dl className="m-0 grid grid-cols-3 divide-x divide-edge border-b border-edge">
                  {[
                    [living, t("alive"), "text-text"],
                    [dead, t("deadCount"), "text-muted"],
                    [threshold, t("threshold"), "text-accent-text"],
                  ].map(([value, label, ink]) => (
                    <div key={String(label)} className="px-4 py-5 min-[720px]:px-7">
                      <dd
                        className={`m-0 font-pixel text-[clamp(40px,5.4vw,68px)] font-bold leading-[.8] tabular-nums ${ink}`}
                      >
                        {value}
                      </dd>
                      <dt className="mt-2.5 text-[10.5px] leading-tight tracking-[.14em] uppercase text-muted">
                        {label}
                      </dt>
                    </div>
                  ))}
                </dl>
              ) : (
                <dl className="m-0 grid grid-cols-2 gap-px border-b border-edge bg-edge min-[640px]:grid-cols-4">
                  {TEAMS.map((team) => {
                    const need = target[team];
                    const picked = composition[team];
                    const wrong = state.setup.roles.length > 0 && picked !== need;
                    return (
                      <div key={team} className="bg-crypt-2 px-4 py-5 min-[720px]:px-7">
                        <dd
                          className={`m-0 text-[clamp(30px,3.6vw,44px)] font-semibold leading-none tabular-nums ${
                            wrong ? "text-danger" : TEAM_INK[team]
                          }`}
                        >
                          {picked}
                          <span className="ml-1 text-[15px] font-normal text-muted">/{need}</span>
                        </dd>
                        <dt className="mt-2 text-[10.5px] leading-tight tracking-[.06em] text-muted">
                          {t(team)}
                        </dt>
                      </div>
                    );
                  })}
                </dl>
              )}

              <div className="relative grid gap-4 border-b border-edge px-5 py-4 min-[720px]:grid-cols-2 min-[720px]:px-7">
                {resume ? (
                  <div className="min-[720px]:col-span-2">
                    <div className="flex items-baseline justify-between gap-3 text-[11.5px] text-muted">
                      <span>{t("currentStep")}</span>
                      <span className="text-[13px] font-semibold tabular-nums text-text">
                        {progress.total ? `${progress.done} / ${progress.total}` : "—"}
                      </span>
                    </div>
                    <span
                      className="mt-2 block h-1.5 overflow-hidden bg-crypt-3"
                      role="presentation"
                    >
                      <span
                        className="bar-fill block h-full bg-amber"
                        style={{ width: `${share(progress.done, progress.total)}%` }}
                      />
                    </span>
                  </div>
                ) : (
                  [
                    [t("ui.setupRoles"), state.setup.roles.length, state.setup.count],
                    [t("ui.setupNames"), claimed, players.length],
                  ].map(([label, done, total]) => (
                    <div key={String(label)} className="min-w-0">
                      <div className="flex items-baseline justify-between gap-3 text-[11.5px] text-muted">
                        <span className="truncate">{label}</span>
                        <span className="text-[13px] font-semibold tabular-nums text-text">
                          {done} / {total}
                        </span>
                      </div>
                      <span
                        className="mt-2 block h-1.5 overflow-hidden bg-crypt-3"
                        role="presentation"
                      >
                        <span
                          className="bar-fill block h-full bg-amber"
                          style={{ width: `${share(Number(done), Number(total))}%` }}
                        />
                      </span>
                    </div>
                  ))
                )}
              </div>

              <a
                className="group flex min-h-[62px] items-center justify-between gap-3 bg-amber px-5 text-[13px] font-semibold tracking-[.14em] uppercase text-btn-accent-text transition-colors hover:bg-amber-2 min-[720px]:px-7"
                href={ports.router.path(resume ? "table" : "bag")}
              >
                <span className="flex-1 text-center">{t(resume ? "table" : "navBag")}</span>
                <span
                  aria-hidden="true"
                  className="font-pixel text-lg leading-none transition-transform group-hover:translate-x-1.5"
                >
                  →
                </span>
              </a>
            </div>
          </div>
        </section>

        <section aria-labelledby="home-night" className="border-b border-edge">
          <div className={`${PAGE} pt-10 pb-10`}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h2
                id="home-night"
                className="font-pixel text-[clamp(26px,3.4vw,40px)] font-bold leading-none uppercase"
              >
                {t("firstNightList")}
              </h2>
              <span className="text-[11px] tracking-[.1em] uppercase tabular-nums text-muted">
                {scriptName} · {order.length}
              </span>
            </div>
            <ol className="mt-5 grid list-none grid-cols-1 gap-x-10 p-0 min-[620px]:grid-cols-2 min-[980px]:grid-cols-3">
              {order.map((role, index) => (
                <li
                  key={role.id}
                  className="rise flex items-center gap-3 border-b border-edge py-2.5"
                  style={rise(index % 9)}
                >
                  <span className="w-6 shrink-0 font-case text-[11px] tabular-nums leading-none text-muted">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <span
                    aria-hidden="true"
                    className="grid size-8 shrink-0 place-items-center rounded-full border border-edge-2 bg-label p-0.5"
                  >
                    <img
                      alt=""
                      className="size-full object-contain"
                      src={ports.roles.image(role)}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium leading-tight">
                      {role.name}
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-tight text-muted">
                      {teamText(role.team)}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="home-how" className="border-b border-edge">
          <div className={`${PAGE} pt-10 pb-10`}>
            <h2
              id="home-how"
              className="max-w-[22ch] font-pixel text-[clamp(26px,3.4vw,40px)] font-bold leading-none uppercase"
            >
              {t("homeHow")}
            </h2>
            <p className="mt-3 max-w-[54ch] text-[14px] leading-[1.7] text-muted">
              {t("homeSupportLead")}
            </p>
            <div className="mt-6 grid gap-6 min-[640px]:grid-cols-2 min-[640px]:divide-x min-[640px]:divide-edge">
              {(
                [
                  ["homeMemberTitle", "homeMemberLead"],
                  ["homeOffline", "homeOfflineLead"],
                ] as const
              ).map(([heading, body], index) => (
                <div key={heading} className={index === 0 ? "" : "min-[640px]:pl-6"}>
                  <h3 className="m-0 text-[11px] tracking-[.14em] uppercase text-brass">
                    {t(heading)}
                  </h3>
                  <p className="mt-2 max-w-[40ch] text-[13px] leading-[1.7] text-text">{t(body)}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <footer className={PAGE}>
          <div className="grid gap-8 py-9 min-[700px]:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <div className="min-w-0">
              <p className="m-0 max-w-[32ch] text-[13.5px] leading-relaxed text-text">
                {t("homeFormLead")}
              </p>
              <a
                className="mt-3 inline-flex min-h-11 items-center text-[11.5px] tabular-nums text-muted underline-offset-4 hover:text-text hover:underline"
                href={ports.router.path("changelog")}
              >
                Grimoria v{APP_VERSION}
              </a>
            </div>
            {(
              [
                ["homeResources", REFERENCE_LINKS],
                ["navGroupPlay", PLAY_LINKS],
              ] as const
            ).map(([heading, links]) => (
              <nav key={heading} aria-label={t(heading)}>
                <h2 className="m-0 text-[10px] tracking-[.16em] uppercase text-muted">
                  {t(heading)}
                </h2>
                <ul className="m-0 mt-2 flex list-none flex-col p-0">
                  {links.map(([route, label]) => (
                    <li key={route}>
                      <a
                        className="inline-flex min-h-11 items-center text-[13.5px] text-text underline-offset-4 hover:text-accent-text hover:underline"
                        href={ports.router.path(route)}
                      >
                        {t(label)}
                      </a>
                    </li>
                  ))}
                </ul>
              </nav>
            ))}
          </div>
          <div
            aria-hidden="true"
            className="relative mt-2 h-[clamp(44px,7.4vw,104px)] overflow-hidden"
          >
            <p className="absolute inset-x-0 top-0 m-0 select-none text-center font-pixel text-[clamp(60px,10.6vw,168px)] font-bold uppercase leading-[.78] text-text/[.07]">
              Grimoria
            </p>
          </div>
        </footer>
      </main>
    </>
  );
}
