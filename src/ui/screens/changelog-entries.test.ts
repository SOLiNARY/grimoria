import test from "node:test";
import assert from "node:assert/strict";
import { parseChangelog, splitIssueRefs } from "./changelog-entries.ts";

const SAMPLE = `# Changelog

Intro line that is not an entry.

## [Unreleased]

## [1.2.0] - 2026-12-01

### Changed

- Show the ability in the hint (#583).
- Guard the lookups (#570, #571).

## [1.1.0] - 2026-11-20

[1.2.0]: https://example.test/releases/tag/v1.2.0
`;

test("parseChangelog reads versions, dates, sections and items in file order", () => {
  const releases = parseChangelog(SAMPLE);
  assert.deepEqual(
    releases.map((release) => [release.version, release.date]),
    [
      ["Unreleased", null],
      ["1.2.0", "2026-12-01"],
      ["1.1.0", "2026-11-20"],
    ],
  );
  assert.deepEqual(releases[1]?.sections, [
    {
      title: "Changed",
      items: ["Show the ability in the hint (#583).", "Guard the lookups (#570, #571)."],
    },
  ]);
});

test("parseChangelog attaches each release link definition to its own version", () => {
  const releases = parseChangelog(SAMPLE);
  assert.equal(releases[1]?.url, "https://example.test/releases/tag/v1.2.0");
  assert.equal(releases[0]?.url, null);
});

test("splitIssueRefs lifts a trailing issue list out of the sentence", () => {
  assert.deepEqual(splitIssueRefs("Guard the lookups (#570, #571)."), {
    text: "Guard the lookups.",
    issues: [570, 571],
  });
  assert.deepEqual(splitIssueRefs("Show the ability in the hint (#583)."), {
    text: "Show the ability in the hint.",
    issues: [583],
  });
});

test("splitIssueRefs keeps a reference that sits inside the sentence", () => {
  const item = "Restore the engine (#535). The migration stays in git history.";
  assert.deepEqual(splitIssueRefs(item), { text: item, issues: [] });
});
