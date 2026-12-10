// Stable public domain API. Implementation is organized by responsibility.
export {
  nightAt,
  executionThreshold,
  dayAt,
  currentAt,
  cycleOf,
  addLog,
  playerName,
  actorForRole,
  playersWithEffectiveRole,
  aliveNeighbors,
  allNeighbors,
} from "./context.ts";
export {
  effectActive,
  activeEffects,
  isImpaired,
  protectionFor,
  soldierSafe,
  mayorRedirects,
  butlerMaster,
  bmrDrunkEffect,
  bmrCannotDie,
} from "./effects.ts";
export type { InfoResult } from "./information.ts";
export {
  alignmentOf,
  registersAsDemon,
  registersAsTownsfolk,
  registersAsMinion,
  registersAsOutsider,
  chefCount,
  fortuneTellerYes,
  characterChoices,
  infoForStep,
} from "./information.ts";
export { jugglerRecordFor } from "../model/juggler.ts";
export { executionDeathForDay } from "../model/state.ts";
export {
  demonChangePending,
  buildNightQueue,
  insertStepByOrder,
  pruneDeadSteps,
  appendConditionalSteps,
  startNight,
  completeStep,
  endNight,
  skipStep,
  canSkipStep,
  currentStep,
  stepProgress,
  targetBounds,
} from "./night.ts";
export type { TargetBounds } from "./night.ts";
export { becomeDemon } from "./becoming.ts";
export {
  kill,
  resolveDemonDeath,
  chooseDemonHeir,
  attackBlockReason,
  attackNeedsRedirect,
  resolveAttack,
  evilTwinHolder,
  evilTwinPartnerMissing,
  checkWin,
  setWinner,
} from "./death.ts";
export {
  openNominations,
  nominate,
  recordVirginNomination,
  recoverClaim,
  recordVotes,
  setVoteCount,
  setDeadVoteUsed,
  cancelNomination,
  resetVotes,
  leader,
  execute,
  executeByDecision,
  applyMadnessPenalty,
  endDay,
  useSlayer,
  gossipStatement,
  jugglerGuess,
  jugglerCanGuess,
  reportJugglerGuesses,
  artistQuestion,
  savantVisit,
  savantTruthChoices,
  savantVisitedToday,
  moonchildChoice,
  pendingMoonchild,
  tinkerDeath,
  survivesExecutionAllowed,
} from "./day.ts";
export { setupErrors, secretsErrors, autoSecrets, dealGame, claimSeat } from "./setup.ts";
export { manualCorrection, bagSummary } from "./corrections.ts";
export {
  bmrInfoForStep,
  bmrKillableTargets,
  professorTargetLegal,
  recordBmrOutcome,
  resurrectPlayer,
} from "./bmr.ts";
export {
  abnormalCount,
  recordAbnormal,
  recordSvOutcome,
  recordKlutzChoice,
  klutzEntryContext,
  pendingDaySweetheart,
  buildSvNightQueue,
  replaceCharacter,
  vigormortisPoisonChoices,
  redirectedVigormortisPoisonChoices,
  svMayorRedirectNeeded,
  reconcileNoDashiiPoison,
  reconcileVigormortisPoison,
  reconcileMutantMadness,
  madnessEffects,
  activeMadness,
  madnessReviewsDue,
  MADNESS_PENALTIES,
  DEMON_ROLES,
} from "./sv.ts";
export {
  HOST_CHOICE_CASES,
  HOST_CHOICE_REASONS,
  caseForStep,
  describeGiven,
  describeRegistrations,
  givenIsLegal,
  legalRegistrations,
  recordHostChoice,
  registrationError,
} from "./host-choice.ts";
export type { HostChoiceCase } from "./host-choice.ts";
export { createRuntime, defaultRuntime, hashString } from "./runtime.ts";
export {
  RULESET_VERSION,
  SUPPORTED_RULESET_VERSIONS,
  COMMAND_STATUS,
  validateCommand,
  previewCommand,
  applyCommand,
  checkInvariants,
  canonicalState,
  startGame,
} from "./commands.ts";
export { replay } from "./replay.ts";
export type { ReplayResult } from "./replay.ts";
