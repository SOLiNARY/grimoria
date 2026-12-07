// The canonical supported-character registry. One record per character holds
// its identity, team, edition and support level; `SUPPORTED_ROLE_IDS` and every
// edition pool in `rules.ts` are derived from this table. A record makes a
// character supported, not implemented: `src/core/roles/` holds its handlers and
// `support.ts` holds the rules evidence.
//
// Records stay in model order: Trouble Brewing, Bad Moon Rising, then Sects &
// Violets, each grouped by team. That order is the script order and the
// compact bag order, so a new record belongs at its edition and team, not at
// the end.
export type CharacterTeam = "townsfolk" | "outsider" | "minion" | "demon";
export type CharacterEdition = "tb" | "bmr" | "snv";

// One classification for every supported character, derived from the audit
// table in `docs/rules-matrix.md`. `src/core/model/support.test.ts` recomputes the level
// from the matrix rows, so the code cannot claim more than the table proves.
//
// - verified: every matrix row is verified.
// - requires-storyteller-choice: at least one row is an official host choice or
//   implemented without an asserting test, so the Storyteller must resolve or
//   verify it; the app must not present it as automated.
// - unsupported: at least one row is not modeled at all.
export type SupportLevel = "verified" | "requires-storyteller-choice" | "unsupported";

export interface CharacterRecord {
  readonly team: CharacterTeam;
  readonly edition: CharacterEdition;
  readonly support: SupportLevel;
  readonly setup?: {
    readonly outsiderShift?: {
      readonly amount: number;
      readonly fromHost?: boolean;
      readonly onlyIfPositive?: boolean;
    };
  };
}

export const CHARACTERS = {
  washerwoman: { team: "townsfolk", edition: "tb", support: "verified" },
  librarian: { team: "townsfolk", edition: "tb", support: "verified" },
  investigator: { team: "townsfolk", edition: "tb", support: "verified" },
  chef: { team: "townsfolk", edition: "tb", support: "requires-storyteller-choice" },
  empath: { team: "townsfolk", edition: "tb", support: "requires-storyteller-choice" },
  fortuneteller: { team: "townsfolk", edition: "tb", support: "verified" },
  undertaker: { team: "townsfolk", edition: "tb", support: "verified" },
  monk: { team: "townsfolk", edition: "tb", support: "verified" },
  ravenkeeper: { team: "townsfolk", edition: "tb", support: "verified" },
  virgin: { team: "townsfolk", edition: "tb", support: "verified" },
  slayer: { team: "townsfolk", edition: "tb", support: "verified" },
  soldier: { team: "townsfolk", edition: "tb", support: "verified" },
  mayor: { team: "townsfolk", edition: "tb", support: "verified" },
  butler: { team: "outsider", edition: "tb", support: "verified" },
  drunk: { team: "outsider", edition: "tb", support: "verified" },
  recluse: { team: "outsider", edition: "tb", support: "verified" },
  saint: { team: "outsider", edition: "tb", support: "verified" },
  poisoner: { team: "minion", edition: "tb", support: "verified" },
  spy: { team: "minion", edition: "tb", support: "verified" },
  scarletwoman: { team: "minion", edition: "tb", support: "verified" },
  baron: {
    team: "minion",
    edition: "tb",
    support: "verified",
    setup: { outsiderShift: { amount: 2 } },
  },
  imp: { team: "demon", edition: "tb", support: "verified" },
  chambermaid: { team: "townsfolk", edition: "bmr", support: "requires-storyteller-choice" },
  courtier: { team: "townsfolk", edition: "bmr", support: "verified" },
  exorcist: { team: "townsfolk", edition: "bmr", support: "verified" },
  fool: { team: "townsfolk", edition: "bmr", support: "verified" },
  gambler: { team: "townsfolk", edition: "bmr", support: "verified" },
  gossip: { team: "townsfolk", edition: "bmr", support: "verified" },
  grandmother: { team: "townsfolk", edition: "bmr", support: "verified" },
  innkeeper: { team: "townsfolk", edition: "bmr", support: "verified" },
  minstrel: { team: "townsfolk", edition: "bmr", support: "verified" },
  pacifist: { team: "townsfolk", edition: "bmr", support: "requires-storyteller-choice" },
  professor: { team: "townsfolk", edition: "bmr", support: "verified" },
  sailor: { team: "townsfolk", edition: "bmr", support: "verified" },
  tealady: { team: "townsfolk", edition: "bmr", support: "verified" },
  goon: { team: "outsider", edition: "bmr", support: "verified" },
  lunatic: { team: "outsider", edition: "bmr", support: "verified" },
  moonchild: { team: "outsider", edition: "bmr", support: "verified" },
  tinker: { team: "outsider", edition: "bmr", support: "requires-storyteller-choice" },
  assassin: { team: "minion", edition: "bmr", support: "verified" },
  devilsadvocate: { team: "minion", edition: "bmr", support: "verified" },
  godfather: {
    team: "minion",
    edition: "bmr",
    support: "verified",
    setup: { outsiderShift: { amount: 1, fromHost: true } },
  },
  mastermind: { team: "minion", edition: "bmr", support: "verified" },
  po: { team: "demon", edition: "bmr", support: "verified" },
  pukka: { team: "demon", edition: "bmr", support: "requires-storyteller-choice" },
  shabaloth: { team: "demon", edition: "bmr", support: "verified" },
  zombuul: { team: "demon", edition: "bmr", support: "verified" },
  artist: { team: "townsfolk", edition: "snv", support: "requires-storyteller-choice" },
  clockmaker: { team: "townsfolk", edition: "snv", support: "verified" },
  dreamer: { team: "townsfolk", edition: "snv", support: "requires-storyteller-choice" },
  flowergirl: { team: "townsfolk", edition: "snv", support: "verified" },
  juggler: { team: "townsfolk", edition: "snv", support: "verified" },
  mathematician: { team: "townsfolk", edition: "snv", support: "requires-storyteller-choice" },
  oracle: { team: "townsfolk", edition: "snv", support: "verified" },
  philosopher: { team: "townsfolk", edition: "snv", support: "verified" },
  sage: { team: "townsfolk", edition: "snv", support: "verified" },
  savant: { team: "townsfolk", edition: "snv", support: "requires-storyteller-choice" },
  seamstress: { team: "townsfolk", edition: "snv", support: "verified" },
  snakecharmer: { team: "townsfolk", edition: "snv", support: "verified" },
  towncrier: { team: "townsfolk", edition: "snv", support: "verified" },
  barber: { team: "outsider", edition: "snv", support: "verified" },
  klutz: { team: "outsider", edition: "snv", support: "verified" },
  mutant: { team: "outsider", edition: "snv", support: "requires-storyteller-choice" },
  sweetheart: { team: "outsider", edition: "snv", support: "verified" },
  cerenovus: { team: "minion", edition: "snv", support: "requires-storyteller-choice" },
  eviltwin: { team: "minion", edition: "snv", support: "requires-storyteller-choice" },
  pithag: { team: "minion", edition: "snv", support: "verified" },
  witch: { team: "minion", edition: "snv", support: "verified" },
  fanggu: {
    team: "demon",
    edition: "snv",
    support: "verified",
    setup: { outsiderShift: { amount: 1 } },
  },
  nodashii: { team: "demon", edition: "snv", support: "verified" },
  vigormortis: {
    team: "demon",
    edition: "snv",
    support: "verified",
    setup: { outsiderShift: { amount: -1, onlyIfPositive: true } },
  },
  vortox: { team: "demon", edition: "snv", support: "requires-storyteller-choice" },
} as const satisfies Record<string, CharacterRecord>;

export type SupportedRoleId = keyof typeof CHARACTERS;

/** Every supported character id, in model order. */
export const SUPPORTED_ROLE_IDS = Object.keys(CHARACTERS) as readonly SupportedRoleId[];
