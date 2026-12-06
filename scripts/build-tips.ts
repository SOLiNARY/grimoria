#!/usr/bin/env node
// Build the shipped per-role advice from the committed wiki snapshots.
// English comes from the `Tips & Tricks` and `Bluffing as the` sections;
// Russian is the reviewed translation in `docs/tips/ru.json`, which must keep
// the same shape. `docs/tips/mains.json` names the one tip each role leads
// with, as an index into the wiki order. Run:
//   npm run tips
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface TipItem {
  text: string;
  /** The wiki's nested bullets under this tip, in order. */
  subs?: string[];
}

export interface RoleTips {
  /** The one advice the page shows first; it is not repeated in `play`. */
  main: string;
  play: TipItem[];
  bluff: TipItem[];
}

/** The reviewed translation: wiki order plus its nested bullets, no pick yet. */
export type RoleSource = { play: TipItem[]; bluff: TipItem[] };

export type Tips = Record<string, RoleTips>;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WIKI = join(ROOT, "docs", "official", "wiki");
const RU = join(ROOT, "docs", "tips", "ru.json");
const MAINS = join(ROOT, "docs", "tips", "mains.json");
const OUT_EN = join(ROOT, "public", "assets", "data", "tips.json");
const OUT_RU = join(ROOT, "public", "assets", "data", "tips.ru.json");

/** Wiki page names that differ from the catalog id. */
const ALIAS: Record<string, string> = {
  "devil's_advocate": "devilsadvocate",
  evil_twin: "eviltwin",
  fang_gu: "fanggu",
  fortune_teller: "fortuneteller",
  no_dashii: "nodashii",
  "pit-hag": "pithag",
  scarlet_woman: "scarletwoman",
  snake_charmer: "snakecharmer",
  tea_lady: "tealady",
  town_crier: "towncrier",
};

/** Pages that carry rules but no role advice. */
const NOT_ROLES: Record<string, true> = {
  Bad_Moon_Rising: true,
  Glossary: true,
  Rules_Explanation: true,
  "Sects_&_Violets": true,
  Setup: true,
  States: true,
  Trouble_Brewing: true,
};

const PLAY = /==\s*Tips\s*&\s*Tricks\s*==(.*?)(?=\n== |$)/s;
const BLUFF = /==\s*Bluffing as the [^\n=]+==(.*?)(?=\n== |$)/s;

function plain(value: string): string {
  return value
    .replace(/\{\{Good\|([^}]+)\}\}/g, "$1")
    .replace(/\{\{Evil\|([^}]+)\}\}/g, "$1")
    .replace(/\{\{([^|}]+)\|[^}]+\}\}/g, "$1")
    .replace(/'''?/g, "")
    .replace(/\[\[[^|\]]*\|([^\]]+)\]\]/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** One section as the wiki nests it: a bullet owns the `**` bullets under it. */
function section(body: string | undefined): TipItem[] {
  if (!body) return [];
  const items: TipItem[] = [];
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("**")) {
      const parent = items.at(-1);
      if (parent) (parent.subs ??= []).push(plain(line.replace(/^\*+/, "")));
      continue;
    }
    if (!line.startsWith("*")) continue;
    const text = plain(line.replace(/^\*+/, ""));
    if (text.length > 10) items.push({ text });
  }
  return items;
}

function wikiTips(wiki: string): Record<string, RoleSource> {
  const tips: Record<string, RoleSource> = {};
  for (const file of readdirSync(wiki)) {
    if (!file.endsWith(".wikitext")) continue;
    const page = file.split(".")[0]!;
    if (NOT_ROLES[page]) continue;
    const text = readFileSync(join(wiki, file), "utf8");
    const play = section(PLAY.exec(text)?.[1]);
    if (play.length === 0) throw new Error(`${file} has no Tips & Tricks section`);
    tips[ALIAS[page.toLowerCase()] ?? page.toLowerCase()] = {
      play,
      bluff: section(BLUFF.exec(text)?.[1]),
    };
  }
  return tips;
}

/** Move the picked tip to `main`, keeping the wiki order of the rest. */
function withMain(source: Record<string, RoleSource>, mains: Record<string, number>): Tips {
  const tips: Tips = {};
  for (const [id, entry] of Object.entries(source)) {
    const index = mains[id] ?? 0;
    const chosen = entry.play[index];
    if (!chosen) throw new Error(`${id} has no tip ${index}`);
    tips[id] = {
      main: chosen.text,
      play: entry.play.filter((_, at) => at !== index),
      bluff: entry.bluff,
    };
  }
  return tips;
}

/** A translation must keep every role, tip and nested bullet of its source. */
function assertMirror(
  english: Record<string, RoleSource>,
  russian: Record<string, RoleSource>,
): void {
  if (Object.keys(english).sort().join() !== Object.keys(russian).sort().join())
    throw new Error("the Russian tips cover different roles");
  for (const [id, source] of Object.entries(english)) {
    const copy = russian[id]!;
    for (const kind of ["play", "bluff"] as const) {
      if (source[kind].length !== copy[kind].length)
        throw new Error(`${id} ${kind}: ${copy[kind].length} of ${source[kind].length}`);
      for (const [at, item] of source[kind].entries())
        if ((item.subs?.length ?? 0) !== (copy[kind][at]!.subs?.length ?? 0))
          throw new Error(`${id} ${kind}[${at}]: nested bullets differ`);
    }
  }
}

function main(): void {
  const mains = JSON.parse(readFileSync(MAINS, "utf8")) as Record<string, number>;
  const english = wikiTips(WIKI);
  const russian = JSON.parse(readFileSync(RU, "utf8")) as Record<string, RoleSource>;
  assertMirror(english, russian);
  const shipped = { en: withMain(english, mains), ru: withMain(russian, mains) };
  writeFileSync(OUT_EN, JSON.stringify({ roles: shipped.en }) + "\n");
  writeFileSync(OUT_RU, JSON.stringify({ roles: shipped.ru }) + "\n");
  const total = Object.values(shipped.en).reduce(
    (sum, entry) => sum + entry.play.length + 1 + entry.bluff.length,
    0,
  );
  console.log(`Tips: ${Object.keys(shipped.en).length} roles, ${total} entries`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
