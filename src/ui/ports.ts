// The UI layer talks to the application through ports. The composition root
// (`src/entry`) wires the concrete modules here; `src/ui` imports ports only.
import type { NotebookStorage } from "../application/intel/model.ts";
import { createContext, useContext } from "react";
import type { NotesDraft } from "./notes-draft.ts";
import type { GameSnapshot } from "../application/store/create-game-store.ts";
import type { RoleFacts } from "../application/reference/role-facts.ts";
import type { DispatchResult } from "../core/commands/result.ts";
import type {
  BagPatch,
  CommandInput,
  InfoRoleId,
  SetupInfoPatch,
} from "../core/commands/contracts.ts";
import type { NightStep, Role } from "../core/model/types.ts";

/** The five guidance blocks the night card shows for the current step. */
export interface Guidance {
  host?: string;
  player: string;
  grimoire: string;
  publicLine: string;
  check: string;
  /** True when `check` is a role-specific prompt, not the shared guide text. */
  roleCheck?: boolean;
}

export interface GameSource {
  subscribe(listener: () => void): () => void;
  getSnapshot(): GameSnapshot;
  /** The export envelope of the saved game, for the console backup dialog. */
  exportGame(notes?: string): string;
}

/** One typed engine event as the read-only preview surfaces it. */
export interface PreviewEvent {
  type: string;
  payload: Record<string, unknown>;
}

/** A delayed effect; only `resolve` marks a pending death. */
export interface PreviewEffect {
  kind?: string;
  targetId?: string | null;
  expires?: unknown;
  resolve?: unknown;
}

/** The attack result of a night step: a blocked death reports `noDeath`. */
export interface PreviewResult {
  noDeath?: boolean;
  reason?: string;
}

/**
 * The read-only slice of the engine preview the console renders. It stays
 * structural so the UI never value-imports the engine.
 */
export interface PreviewOutcome {
  status: "allowed" | "rejected" | "requires-storyteller-choice";
  /** The pinned identity and timestamp apply must reuse. */
  id?: string | null;
  at?: string | null;
  reason?: string;
  errorCode?: string | null;
  errors?: string[] | null;
  events?: PreviewEvent[];
  changes?: { deaths?: string[] } | null;
  future?: { delayedEffects?: PreviewEffect[] } | null;
  result?: PreviewResult | null;
}

export interface RouterPort {
  current(): string;
  path(name?: string): string;
  go(name?: string): void;
}

export interface LegacyScreen {
  mount(root: HTMLElement): (() => void) | undefined;
  unmount(): void;
}

/** A concrete bag the presets module produced: no validity flag, no errors. */
export interface PresetBag {
  roles: string[];
  bluffs: string[];
  drunkShownId: string | null;
  lunaticShownId: string | null;
  lunaticShownExplicit?: boolean;
  lunaticBluffs?: string[];
  godfatherOutsider: 1 | -1;
  evilTwinGoodId: string | null;
}

export interface PresetResult extends PresetBag {
  valid?: boolean;
}

export interface BagOptions {
  count: number;
  roles?: string[];
  pool?: string[];
  godfatherOutsider?: 1 | -1;
}

export interface BagHint {
  code: string;
  team?: string;
  missing?: number;
  extra?: number;
}

export interface BagMechanics {
  baron: boolean;
  godfather: boolean;
  fanggu: boolean;
  vigormortis: boolean;
  drunk: boolean;
  lunatic: boolean;
  evilTwin: boolean;
  vortox: boolean;
  poison: boolean;
  protection: string[];
  risk: number;
  information: number;
}

export interface CustomSuggestion extends PresetBag {
  key: string;
  labelKey: string;
  noteKey: string;
}

export interface CustomProblem {
  key: string;
  code: string;
}

export interface LibraryPool {
  id: string;
  name: string;
  roles: string[];
  updatedAt: string;
}

export interface LibraryBag {
  id: string;
  name: string;
  scriptId: string;
  pool: string[];
  roles: string[];
  bluffs: string[];
  drunkShownId: string | null;
  lunaticShownId: string | null;
  lunaticShownExplicit?: boolean;
  lunaticBluffs?: string[];
  godfatherOutsider: 1 | -1;
  evilTwinGoodId: string | null;
  updatedAt: string;
}

export interface BagLibrary {
  pools: LibraryPool[];
  bags: LibraryBag[];
}

export interface BagEntryInput {
  id?: string;
  name: string;
  scriptId: string;
  pool: string[];
  roles: string[];
  bluffs: string[];
  drunkShownId: string | null;
  lunaticShownId: string | null;
  lunaticShownExplicit?: boolean;
  lunaticBluffs?: string[];
  godfatherOutsider: 1 | -1;
  evilTwinGoodId: string | null;
}

export interface PoolEntryInput {
  id?: string;
  name: string;
  roles: string[];
}

export type LibraryRead =
  | { ok: true; library: BagLibrary }
  | { ok: false; library: BagLibrary; error: string };
export type LibraryParse = { ok: true; library: BagLibrary } | { ok: false; error: string };
export type LibraryEdit =
  | { type: "saveBag"; entry: BagEntryInput; expected?: LibraryBag }
  | { type: "savePool"; entry: PoolEntryInput; expected?: LibraryPool }
  | { type: "removeBag" | "removePool"; id: string }
  | { type: "replace"; library: BagLibrary; signal?: AbortSignal };

/** A failed undo or redo keeps the state; the code names the visible reason. */
export type HistoryOutcome =
  | { ok: true }
  | {
      ok: false;
      errorCode: "persist-failed" | "nothing-to-undo" | "nothing-to-redo" | "journal-dependency";
      error: string;
    };

export interface ShellPorts {
  readonly intel: { storage: NotebookStorage; newId(): string };
  readonly notes: NotesDraft;
  readonly router: RouterPort;
  readonly game: GameSource;
  readonly roles: {
    all(): Role[];
    byId(id: string): Role | null;
    image(role: Role | null | undefined): string;
  };
  readonly commands: {
    /** Dispatches any typed command; the console is the only caller today. */
    dispatch(command: CommandInput): DispatchResult;
    /** Runs the engine preview on the live state without mutating or saving. */
    preview(command: CommandInput): PreviewOutcome;
    claimSeat(playerId: string, name: string): DispatchResult;
    setOrder(order: string[]): DispatchResult;
    startNight(): DispatchResult;
    setHerring(playerId: string | null): DispatchResult;
    setSetupInfo(roleId: InfoRoleId, info: SetupInfoPatch): DispatchResult;
    normalizeSecrets(): DispatchResult;
    bagUpdate(patch: BagPatch): DispatchResult;
    dealGame(): DispatchResult;
  };
  readonly presets: {
    readonly labels: Record<string, string[]>;
    readonly notes: Record<string, string[]>;
    bag(scriptId: string, count: number, variant: number): PresetResult | null;
    repair(options: BagOptions): PresetResult | null;
    resize(options: BagOptions): string[];
    hints(options: BagOptions): BagHint[];
    mechanics(roles: string[]): BagMechanics;
    suggestions(
      count: number,
      pool: string[],
    ): { suggestions: CustomSuggestion[]; problems: Array<string | CustomProblem> };
  };
  readonly library: {
    normalize(value: unknown): BagLibrary;
    read(base?: BagLibrary): LibraryRead;
    edit(base: BagLibrary, change: LibraryEdit): Promise<LibraryRead & { id?: string }>;
    export(library: BagLibrary): string;
    parse(input: unknown): LibraryParse;
  };
  /** Undo and redo are store methods, not a `CommandInput`. */
  readonly history: {
    canUndo(): boolean;
    /** Why undo is off although the save carries commands, for the button hint. */
    undoBlockedReason(): "journal-dependency" | null;
    undo(): HistoryOutcome;
    canRedo(): boolean;
    redo(): HistoryOutcome;
  };
  readonly guidance: {
    for(step: NightStep): Guidance;
  };
  readonly strings: {
    t(key: string, vars?: Record<string, string | number>): string;
    /** Translates a fixed screen literal the legacy i18n dict knows. */
    text(value: string): string;
    uiLang(): string;
    teamText(team: string): string;
    roleCount(count: number): string;
  };
  readonly locale: {
    /** Loads the role catalog; rejects when the catalog cannot load. */
    load(code: string, signal?: AbortSignal): Promise<boolean>;
    /** Language of the loaded catalog. */
    current(): string;
    /** Applies the language to the document and the shared string table. */
    use(code: string): void;
    /** Legacy DOM translation for bridged screens; returns the stop function. */
    watch(element: Element, onChange: (code: string) => void): () => void;
    /** Switches language for a bridged screen and re-renders it. */
    change(code: string): Promise<void>;
  };
  readonly assets: { url(name: string): string };
  readonly prefs: { read(key: string): string | null; write(key: string, value: string): void };
  readonly legacy: { screens: Record<string, () => Promise<LegacyScreen>> };
  /** Engine facts for the Storyteller reference; null for an unsupported id. */
  readonly reference: { facts(id: string): RoleFacts | null };
}

const ShellContext = createContext<ShellPorts | null>(null);

export const ShellProvider = ShellContext.Provider;

export function useShellPorts(): ShellPorts {
  const ports = useContext(ShellContext);
  if (!ports) throw new Error("The UI shell has no ports.");
  return ports;
}
