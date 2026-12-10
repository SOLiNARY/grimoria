#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const NUMBER = "(?:0|[1-9]\\d*)";
const PRE_ID = `(?:${NUMBER}|[\\da-zA-Z-]*[a-zA-Z-][\\da-zA-Z-]*)`;
const CORE = `${NUMBER}\\.${NUMBER}\\.${NUMBER}`;
const SEMVER = new RegExp(
  `^${CORE}(?:-${PRE_ID}(?:\\.${PRE_ID})*)?(?:\\+[\\da-zA-Z-]+(?:\\.[\\da-zA-Z-]+)*)?$`,
);

function releaseSections(markdown: string): Map<string, string[][]> {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  // Keep a Changelog puts the shared version links after the oldest release.
  while (lines.length && /^(?:\[(?:Unreleased|\d[^\]]*)\]:[ \t]+\S.*)?$/.test(lines.at(-1)!)) {
    lines.pop();
  }

  const releases = new Map<string, string[][]>();
  let section: string[] | undefined;
  for (const line of lines) {
    const version = /^## \[([^\]]+)\]/.exec(line)?.[1];
    if (version === "Unreleased") section = undefined;
    if (version && SEMVER.test(version)) {
      section = [];
      const copies = releases.get(version) ?? [];
      copies.push(section);
      releases.set(version, copies);
    }
    section?.push(line);
  }
  for (const copies of releases.values()) {
    for (const body of copies) {
      while (body.at(-1) === "") body.pop();
    }
  }
  return releases;
}

export function compareRelease(
  version: string,
  tagged: string,
  working: string,
): string | undefined {
  const expected = releaseSections(tagged).get(version);
  if (expected?.length !== 1) {
    throw new Error(
      "v" + version + ": tagged CHANGELOG.md must contain one matching release section",
    );
  }
  const actual = releaseSections(working).get(version);
  if (!actual) return version + ": missing release section in CHANGELOG.md";
  if (actual.length !== 1) return version + ": duplicate release section in CHANGELOG.md";

  const before = expected[0];
  const after = actual[0];
  for (let index = 0; index < Math.max(before.length, after.length); index++) {
    if (before[index] !== after[index]) {
      return [
        `${version} differs at section line ${index + 1}`,
        `  tag:     ${before[index] ?? "<end of section>"}`,
        `  working: ${after[index] ?? "<end of section>"}`,
      ].join("\n");
    }
  }
}

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function main(): void {
  if (git("rev-parse", "--is-shallow-repository").trim() === "true") {
    throw new Error("shallow repository");
  }
  const tags = git("tag", "--list", "v*")
    .trim()
    .split(/\r?\n/)
    .filter((tag) => SEMVER.test(tag.slice(1)));
  if (tags.length === 0) throw new Error("no local release tags");

  const working = readFileSync("CHANGELOG.md", "utf8");
  const unchecked = [...releaseSections(working).keys()].filter((v) => !tags.includes("v" + v));
  if (unchecked.length) console.log("Not checked (no local tag): " + unchecked.join(", "));

  for (const tag of tags) {
    const tagged = git("show", "refs/tags/" + tag + ":CHANGELOG.md");
    const problem = compareRelease(tag.slice(1), tagged, working);
    if (problem) {
      console.error(problem);
      process.exitCode = 1;
    }
  }
  if (!process.exitCode)
    console.log(`Released changelog matches ${tags.length} local release tags.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main();
  } catch (error) {
    console.error(
      "Released changelog not checked: " + (error instanceof Error ? error.message : String(error)),
    );
    process.exitCode = 2;
  }
}
