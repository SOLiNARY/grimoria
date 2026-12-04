// The canonical supported-character registry. One record per character holds
// its identity, team and edition; `SUPPORTED_ROLE_IDS` and every edition pool
// in `rules.ts` are derived from this table. A record makes a character
// supported, not implemented: `src/core/roles/` holds its handlers and
// `support.ts` holds the rules evidence.
//
// Records stay in model order: Trouble Brewing, Bad Moon Rising, then Sects &
// Violets, each grouped by team. That order is the script order and the
// compact bag order, so a new record belongs at its edition and team, not at
// the end.
export type CharacterTeam = "townsfolk" | "outsider" | "minion" | "demon";
export type CharacterEdition = "tb" | "bmr" | "snv";

export interface CharacterRecord {
  readonly team: CharacterTeam;
  readonly edition: CharacterEdition;
}

export const CHARACTERS = {
  washerwoman: { team: "townsfolk", edition: "tb" },
  librarian: { team: "townsfolk", edition: "tb" },
  investigator: { team: "townsfolk", edition: "tb" },
  chef: { team: "townsfolk", edition: "tb" },
  empath: { team: "townsfolk", edition: "tb" },
  fortuneteller: { team: "townsfolk", edition: "tb" },
  undertaker: { team: "townsfolk", edition: "tb" },
  monk: { team: "townsfolk", edition: "tb" },
  ravenkeeper: { team: "townsfolk", edition: "tb" },
  virgin: { team: "townsfolk", edition: "tb" },
  slayer: { team: "townsfolk", edition: "tb" },
  soldier: { team: "townsfolk", edition: "tb" },
  mayor: { team: "townsfolk", edition: "tb" },
  butler: { team: "outsider", edition: "tb" },
  drunk: { team: "outsider", edition: "tb" },
  recluse: { team: "outsider", edition: "tb" },
  saint: { team: "outsider", edition: "tb" },
  poisoner: { team: "minion", edition: "tb" },
  spy: { team: "minion", edition: "tb" },
  scarletwoman: { team: "minion", edition: "tb" },
  baron: { team: "minion", edition: "tb" },
  imp: { team: "demon", edition: "tb" },
  chambermaid: { team: "townsfolk", edition: "bmr" },
  courtier: { team: "townsfolk", edition: "bmr" },
  exorcist: { team: "townsfolk", edition: "bmr" },
  fool: { team: "townsfolk", edition: "bmr" },
  gambler: { team: "townsfolk", edition: "bmr" },
  gossip: { team: "townsfolk", edition: "bmr" },
  grandmother: { team: "townsfolk", edition: "bmr" },
  innkeeper: { team: "townsfolk", edition: "bmr" },
  minstrel: { team: "townsfolk", edition: "bmr" },
  pacifist: { team: "townsfolk", edition: "bmr" },
  professor: { team: "townsfolk", edition: "bmr" },
  sailor: { team: "townsfolk", edition: "bmr" },
  tealady: { team: "townsfolk", edition: "bmr" },
  goon: { team: "outsider", edition: "bmr" },
  lunatic: { team: "outsider", edition: "bmr" },
  moonchild: { team: "outsider", edition: "bmr" },
  tinker: { team: "outsider", edition: "bmr" },
  assassin: { team: "minion", edition: "bmr" },
  devilsadvocate: { team: "minion", edition: "bmr" },
  godfather: { team: "minion", edition: "bmr" },
  mastermind: { team: "minion", edition: "bmr" },
  po: { team: "demon", edition: "bmr" },
  pukka: { team: "demon", edition: "bmr" },
  shabaloth: { team: "demon", edition: "bmr" },
  zombuul: { team: "demon", edition: "bmr" },
  artist: { team: "townsfolk", edition: "snv" },
  clockmaker: { team: "townsfolk", edition: "snv" },
  dreamer: { team: "townsfolk", edition: "snv" },
  flowergirl: { team: "townsfolk", edition: "snv" },
  juggler: { team: "townsfolk", edition: "snv" },
  mathematician: { team: "townsfolk", edition: "snv" },
  oracle: { team: "townsfolk", edition: "snv" },
  philosopher: { team: "townsfolk", edition: "snv" },
  sage: { team: "townsfolk", edition: "snv" },
  savant: { team: "townsfolk", edition: "snv" },
  seamstress: { team: "townsfolk", edition: "snv" },
  snakecharmer: { team: "townsfolk", edition: "snv" },
  towncrier: { team: "townsfolk", edition: "snv" },
  barber: { team: "outsider", edition: "snv" },
  klutz: { team: "outsider", edition: "snv" },
  mutant: { team: "outsider", edition: "snv" },
  sweetheart: { team: "outsider", edition: "snv" },
  cerenovus: { team: "minion", edition: "snv" },
  eviltwin: { team: "minion", edition: "snv" },
  pithag: { team: "minion", edition: "snv" },
  witch: { team: "minion", edition: "snv" },
  fanggu: { team: "demon", edition: "snv" },
  nodashii: { team: "demon", edition: "snv" },
  vigormortis: { team: "demon", edition: "snv" },
  vortox: { team: "demon", edition: "snv" },
} as const satisfies Record<string, CharacterRecord>;

export type SupportedRoleId = keyof typeof CHARACTERS;

/** Every supported character id, in model order. */
export const SUPPORTED_ROLE_IDS = Object.keys(CHARACTERS) as readonly SupportedRoleId[];
