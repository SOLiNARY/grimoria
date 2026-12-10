// The repository changelog as structured data. The page renders this shape, so
// parsing stays out of the JSX and is testable without a DOM.
export interface ChangelogSection {
  title: string;
  items: string[];
}

export interface ChangelogRelease {
  version: string;
  date: string | null;
  url: string | null;
  sections: ChangelogSection[];
}

/** One entry's prose and the issue numbers its trailing `(#1, #2)` names. */
export interface ChangelogEntry {
  text: string;
  issues: number[];
}

const RELEASE = /^##\s+\[?([^\]\s]+)\]?(?:\s+-\s+(\d{4}-\d{2}-\d{2}))?\s*$/;
const SECTION = /^###\s+(.+)$/;
const ITEM = /^-\s+(.+)$/;
const LINK_DEFINITION = /^\[([^\]]+)\]:\s+(\S+)\s*$/;
const ISSUE_LIST = /^(.*?)\s*\(((?:#\d+)(?:,\s*#\d+)*)\)(\.?)$/;

export function parseChangelog(markdown: string): ChangelogRelease[] {
  const releases: ChangelogRelease[] = [];
  const urls = new Map<string, string>();
  let release: ChangelogRelease | null = null;
  let section: ChangelogSection | null = null;
  for (const line of markdown.split("\n")) {
    const definition = LINK_DEFINITION.exec(line);
    if (definition?.[1] && definition[2]) {
      urls.set(definition[1], definition[2]);
      continue;
    }
    const heading = RELEASE.exec(line);
    if (heading?.[1]) {
      release = { version: heading[1], date: heading[2] ?? null, url: null, sections: [] };
      releases.push(release);
      section = null;
      continue;
    }
    if (!release) continue;
    const group = SECTION.exec(line);
    if (group?.[1]) {
      section = { title: group[1].trim(), items: [] };
      release.sections.push(section);
      continue;
    }
    const item = ITEM.exec(line);
    if (item?.[1] && section) section.items.push(item[1].trim());
  }
  for (const entry of releases) entry.url = urls.get(entry.version) ?? null;
  return releases;
}

export function splitIssueRefs(item: string): ChangelogEntry {
  const match = ISSUE_LIST.exec(item);
  if (!match?.[1] || !match[2]) return { text: item, issues: [] };
  return {
    text: match[1] + (match[3] ?? ""),
    issues: [...match[2].matchAll(/#(\d+)/g)].map((ref) => Number(ref[1])),
  };
}
