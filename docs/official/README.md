# Official sources

Snapshots of the official Blood on the Clocktower data and rule text used by
`docs/rules-matrix.md`. Every file in this directory has one entry in
`manifest.json` with its source URL, retrieval date, introducing commit and
SHA-256. Run `node scripts/check-official.ts` after any change here; it fails on
a missing file, a changed byte or an unlisted file.

## Snapshots

| File              | Source                                                    | Retrieved  | Commit    |
| ----------------- | --------------------------------------------------------- | ---------- | --------- |
| `roles.json`      | <https://release.botc.app/resources/data/roles.json>      | 2026-11-03 | `43d2128` |
| `nightsheet.json` | <https://release.botc.app/resources/data/nightsheet.json> | 2026-11-03 | `43d2128` |
| `jinxes.json`     | <https://release.botc.app/resources/data/jinxes.json>     | 2026-11-11 | `69bb3ba` |

`roles.json` is a bare array of all 181 official characters; the supported
ruleset uses 72 of them. `nightsheet.json` holds the first-night and other-night
order. `jinxes.json` keeps its own `source` and `committed` fields, which agree
with the manifest.

The matrix, not this directory, pins the wiki revisions: every rule claim links
to a permanent `oldid` revision. `docs/official/manifest.json` records each
pinned (title, revision) pair, and `docs/official/wiki/` holds the fetched
wikitext. Each pin names the latest revision of its page; when the revision
changes the rule text, update the rule claim and its test in the same change.

## Wiki revisions

- `node scripts/fetch-official.ts` reads the pins from `docs/rules-matrix.md`,
  fetches each revision from the MediaWiki API and writes
  `docs/official/wiki/<Title>.r<revid>.wikitext`. A second run changes nothing
  when the fetched text is unchanged.
- `node scripts/fetch-official.ts --check` lists every page whose latest
  revision is newer than its pin, writes nothing and exits 1 on drift. It never
  updates a pin.
- `node scripts/check-official.ts` fails when a pinned revision has no manifest
  entry, and verifies every present snapshot against its hash.
- Every refresh writes committed entries. A `localOnly` marker or a missing
  snapshot fails `node scripts/check-official.ts`.
- `node scripts/build-official-roles.ts` writes `docs/reference/`: one markdown
  file per supported role, one per scenario, and an index. It reads only
  `docs/official/`, never the network. `--check` fails on a missing, stale or
  extra file and on a section that is empty or still contains wiki markup.
  `npm run verify` runs `--check`, and `docs/reference/` is committed.

## Licensing

The owner approved committing the pinned wiki text on 2026-12-06. The exact
revisions behind every rule claim are committed under `docs/official/wiki/` and
carry no `localOnly` marker, so a fresh clone can verify a rule without network
access. The generated digest is committed under `docs/reference/`.

## Refresh procedure

1. Download the file from its source URL and replace the snapshot byte for byte.
2. Update the entry in `manifest.json`: `retrieved`, the new `commit` once known,
   and `sha256` (for example `node -e "…createHash('sha256')…"`).
3. Run `node scripts/check-official.ts` and state the result in the change.
4. If the data feeds an engine table, review that table in the same change; the
   snapshot is the engine data, not a reference copy.
