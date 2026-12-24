// Reconciliation application module. The domain records and the ReconciliationStore port stay
// in @nativia/passerelle-core; every storage adapter implements them there. This package owns
// the policy: matching, statement formats, reports, case orchestration and scheduling.
export {
  ReconciliationEngine,
  type CaseActionInput,
  type ImportStatementInput,
  type ImportStatementResult,
  type ListCasesOptions,
  type NotificationIngestResult,
  type ReconcileInput,
  type ReconcileResult,
  type ReconciliationEngineOptions,
} from './reconciliation-engine.js';
export {
  ReconciliationScheduler,
  type ReconciliationPass,
  type ReconciliationScheduleTarget,
  type ReconciliationSchedulerOptions,
  type SchedulerAttempt,
} from './reconciliation-scheduler.js';
export { canonicalJson, digestOf, sha256Hex } from './canonical.js';
export { normalizeReference, referenceSimilarity, levenshtein, phoneTail } from './references.js';
export { matchReconciliation, type FindingDraft, type MatchCandidate, type MatchingOptions, type MatchingOutcome } from './matcher.js';
export {
  listStatementFormats,
  isStatementFormat,
  parseStatement,
  parseStatementDate,
  parseMajorAmountToMinor,
  normalizeStatementEntry,
  StatementFormatError,
  type StatementFormatInfo,
  type StatementParseOptions,
} from './statement-formats.js';
export {
  buildReconciliationReport,
  reportDigest,
  verifyReconciliationReport,
  REPORT_INTEGRITY_ALGORITHM,
  REPORT_CANONICALIZATION,
  type BuildReconciliationReportInput,
} from './report.js';
