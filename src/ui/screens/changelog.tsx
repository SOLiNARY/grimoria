// The version history: the repository changelog rendered as a readable page.
// Vite inlines the file at bundle time, so the page works offline.
import { useEffect } from "react";
import { ArcaneAppBar } from "../components/arcane/index.ts";
import { useShellPorts } from "../ports.ts";
import { APP_VERSION } from "../version.ts";
import {
  type ChangelogRelease,
  type ChangelogSection,
  parseChangelog,
  splitIssueRefs,
} from "./changelog-entries.ts";

// `moduleDetection: force` turns Vite's global ImportMeta augmentation into a
// module augmentation, so this file names the one API it calls.
interface RawGlob {
  (
    pattern: string | string[],
    options: { query: "?raw"; import: "default"; eager: true },
  ): Record<string, string>;
}

const CHANGELOG =
  (import.meta as ImportMeta & { glob: RawGlob }).glob("/CHANGELOG.md", {
    query: "?raw",
    import: "default",
    eager: true,
  })["/CHANGELOG.md"] ?? "";

const SECTION_KEYS: Record<string, string> = {
  Added: "changelogAdded",
  Changed: "changelogChanged",
  Fixed: "changelogFixed",
  Removed: "changelogRemoved",
};

const ISSUE_URL = "https://github.com/hose1021/grimoria/issues/";

const RELEASES = parseChangelog(CHANGELOG);

const anchor = (release: ChangelogRelease) =>
  `release-${release.version === "Unreleased" ? "unreleased" : release.version}`;

function Inline({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g);
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length > 1) {
          return (
            <code
              key={index}
              className="rounded-[3px] border border-edge bg-crypt-3 px-1 py-px font-mono text-[12.5px]"
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        if (part.startsWith("**") && part.endsWith("**")) {
          return (
            <strong key={index} className="font-semibold text-text">
              {part.slice(2, -2)}
            </strong>
          );
        }
        const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
        if (link?.[1] && link[2]) {
          return (
            <a
              key={index}
              className="text-accent-text underline decoration-edge-2 underline-offset-2 hover:decoration-current"
              href={link[2]}
              target="_blank"
              rel="noreferrer"
            >
              {link[1]}
            </a>
          );
        }
        return <span key={index}>{part}</span>;
      })}
    </>
  );
}

function Section({
  section,
  label,
  issueLabel,
}: {
  section: ChangelogSection;
  label: string;
  issueLabel: (issue: number) => string;
}) {
  return (
    <section className="mt-7 first:mt-0">
      <h3 className="mb-3 flex items-center gap-2 font-mono text-[10px] tracking-[.14em] uppercase text-brass">
        <span aria-hidden="true" className="h-px w-5 bg-edge-2" />
        {label}
      </h3>
      <ul className="m-0 list-none space-y-2.5 p-0">
        {section.items.map((item) => {
          const entry = splitIssueRefs(item);
          return (
            <li key={item} className="text-[14.5px] leading-[1.62] text-muted">
              <Inline text={entry.text} />
              {entry.issues.length ? (
                <span className="ml-1.5 inline-flex flex-wrap gap-1.5 align-baseline">
                  {entry.issues.map((issue) => (
                    <a
                      key={issue}
                      aria-label={issueLabel(issue)}
                      className="inline-flex min-h-[22px] items-center rounded-[3px] border border-edge px-1.5 font-mono text-[10.5px] tabular-nums text-muted transition-colors hover:border-edge-2 hover:text-text"
                      href={`${ISSUE_URL}${issue}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      #{issue}
                    </a>
                  ))}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function ChangelogScreen() {
  // On a direct Pages visit, the lazy route mounts after the browser has
  // already tried to find the fragment in the empty shell.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id.startsWith("release-")) document.getElementById(id)?.scrollIntoView();
  }, []);
  const ports = useShellPorts();
  const t = ports.strings.t;
  const current = RELEASES.find((release) => release.version === APP_VERSION);
  return (
    <>
      <ArcaneAppBar current="changelog" />
      <main className="min-h-[calc(100dvh-3.5rem)] bg-crypt text-text">
        <header className="relative overflow-hidden border-b border-edge">
          <div
            aria-hidden="true"
            className="px-dots pointer-events-none absolute inset-x-0 top-0 h-64 text-amber opacity-30 [mask-image:linear-gradient(150deg,#000,transparent_75%)]"
          />
          <div className="relative mx-auto max-w-[1120px] px-5 pt-10 pb-8 min-[780px]:px-10 min-[780px]:pt-16 min-[780px]:pb-12">
            <p className="font-mono text-[11px] tracking-[.22em] uppercase text-brass">
              {t("changelog")}
            </p>
            <h1 className="mt-4 max-w-[18ch] font-pixel text-[clamp(44px,7vw,84px)] leading-[.9] font-bold uppercase text-balance">
              {t("changelogTitle")}
            </h1>
            <p className="mt-5 max-w-[58ch] text-[15px] leading-relaxed text-muted">
              {t("changelogLead")}
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-3 text-[13px]">
              <a
                className="inline-flex min-h-11 items-center gap-1.5 text-accent-text underline decoration-edge-2 underline-offset-4 hover:decoration-current"
                href="https://github.com/hose1021/grimoria/releases"
                target="_blank"
                rel="noreferrer"
              >
                {t("changelogReleases")}
                <span aria-hidden="true">↗</span>
              </a>
              {current?.url ? (
                <a
                  className="inline-flex min-h-11 items-center gap-1.5 text-muted underline decoration-edge-2 underline-offset-4 hover:text-text"
                  href={current.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("changelogReleaseNotes")}
                  <span aria-hidden="true">↗</span>
                </a>
              ) : null}
            </div>
          </div>
        </header>

        <div className="mx-auto max-w-[1120px] px-5 pb-16 min-[780px]:px-10">
          <nav
            aria-label={t("changelogIndex")}
            className="flex flex-wrap gap-1.5 border-b border-edge py-4"
          >
            {RELEASES.map((release) => (
              <a
                key={release.version}
                className="rounded-[3px] border border-edge px-2 py-1 font-mono text-[11px] tabular-nums text-muted transition-colors hover:border-edge-2 hover:text-text"
                href={`#${anchor(release)}`}
              >
                {release.version === "Unreleased"
                  ? t("changelogUnreleased")
                  : `v${release.version}`}
              </a>
            ))}
          </nav>

          <div className="mt-2">
            {RELEASES.map((release) => (
              <article
                key={release.version}
                id={anchor(release)}
                className="grid scroll-mt-20 gap-2 border-b border-edge py-10 last:border-b-0 min-[940px]:grid-cols-[120px_minmax(0,1fr)] min-[940px]:gap-10"
              >
                <header className="min-w-0 min-[940px]:sticky min-[940px]:top-24 min-[940px]:self-start min-[940px]:pt-1">
                  {release.date ? (
                    <time
                      className="block font-mono text-[11.5px] leading-[1.5] text-muted"
                      dateTime={release.date}
                    >
                      {release.date}
                    </time>
                  ) : null}
                </header>

                <div className="min-w-0">
                  <h2 className="flex flex-wrap items-baseline gap-x-3 gap-y-1 font-pixel text-[clamp(26px,3.4vw,38px)] leading-[1.02] font-bold uppercase">
                    {release.version === "Unreleased"
                      ? t("changelogUnreleased")
                      : `v${release.version}`}
                    {release.version === APP_VERSION ? (
                      <span className="rounded-[3px] border border-amber-dim bg-accent-dim px-1.5 py-0.5 font-mono text-[10px] font-normal tracking-[.08em] text-amber-ink">
                        {t("changelogCurrent")}
                      </span>
                    ) : null}
                  </h2>

                  <div className="mt-5">
                    {release.sections.map((section) => {
                      const key = SECTION_KEYS[section.title];
                      return (
                        <Section
                          key={section.title}
                          section={section}
                          label={key ? t(key) : section.title}
                          issueLabel={(issue) => t("changelogIssue", { number: issue })}
                        />
                      );
                    })}
                  </div>
                </div>
              </article>
            ))}
          </div>

          <p className="border-t border-edge pt-5 font-mono text-[11px] leading-[1.6] text-muted">
            {t("changelogSourceNote")}
          </p>
        </div>
      </main>
    </>
  );
}
