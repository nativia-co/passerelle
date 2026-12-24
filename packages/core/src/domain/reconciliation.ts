import type { Currency } from './money.js';
import type { Operator, TransactionKind, TransactionStatus } from './transaction.js';

/**
 * Reconciliation compares what Passerelle recorded with the official statements and payment
 * notifications of each operator. The model below is deliberately separate from a transaction:
 * a discrepancy is an observation with its own lifecycle, it never rewrites history.
 */

/** How urgently a discrepancy needs a person. `critical` means money or customer trust is at stake. */
export type ReconciliationSeverity = 'critical' | 'high' | 'medium' | 'low';

export const RECONCILIATION_SEVERITIES: readonly ReconciliationSeverity[] = ['critical', 'high', 'medium', 'low'];

export const RECONCILIATION_SEVERITY_RANK: Record<ReconciliationSeverity, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

/** A severity at or above `high` opens an alert and needs a person unless it was auto-resolved. */
export const REQUIRES_ACTION_SEVERITIES: readonly ReconciliationSeverity[] = ['critical', 'high'];

export type ReconciliationCaseType =
  /** The operator statement confirms a transaction Passerelle does not know. */
  | 'missing_in_passerelle'
  /** Passerelle has a transaction the operator statement does not contain. */
  | 'missing_in_statement'
  | 'amount_mismatch'
  | 'currency_mismatch'
  | 'date_mismatch'
  /** The two systems disagree on the outcome of a matched transaction. */
  | 'status_mismatch'
  /** The operator statement confirms a refund that Passerelle still shows as open. */
  | 'refund_not_processed'
  /** The operator statement contains a refund with no refund record in Passerelle. */
  | 'refund_not_recorded'
  /** A succeeded refund in Passerelle is absent from the operator statement. */
  | 'refund_missing_from_statement'
  /** A payment notification contradicts the official statement or the internal transaction. */
  | 'notification_conflict'
  /** A notification matches neither a statement entry nor an internal transaction. */
  | 'unmatched_notification'
  /** The same operator transaction appears several times in the statement. */
  | 'duplicate_statement_entry'
  /** Several internal transactions (or several statement entries) could match each other. */
  | 'ambiguous_match';

export const RECONCILIATION_CASE_TYPES: readonly ReconciliationCaseType[] = [
  'missing_in_passerelle',
  'missing_in_statement',
  'amount_mismatch',
  'currency_mismatch',
  'date_mismatch',
  'status_mismatch',
  'refund_not_processed',
  'refund_not_recorded',
  'refund_missing_from_statement',
  'notification_conflict',
  'unmatched_notification',
  'duplicate_statement_entry',
  'ambiguous_match',
];

/**
 * Lifecycle of a discrepancy:
 * - `open` was just detected or detected again;
 * - `in_review` is owned by a person;
 * - `resolved` was closed, automatically or by a person;
 * - `dismissed` is an accepted, explained difference: it is not reopened by later runs.
 */
export type ReconciliationCaseStatus = 'open' | 'in_review' | 'resolved' | 'dismissed';

export const RECONCILIATION_CASE_STATUSES: readonly ReconciliationCaseStatus[] = ['open', 'in_review', 'resolved', 'dismissed'];

/** What closed a case. `transaction_status` is set when the resolution changed the transaction. */
export interface ReconciliationResolution {
  mode: 'automatic' | 'manual' | 'dismissed';
  action: string;
  actor: string;
  note: string;
  at: string;
  transaction_status: TransactionStatus | null;
}

export interface ReconciliationCase {
  id: string;
  object: 'reconciliation_case';
  account_id: string;
  operator: Operator;
  type: ReconciliationCaseType;
  severity: ReconciliationSeverity;
  status: ReconciliationCaseStatus;
  /** One line a person can read without opening the details. */
  summary: string;
  transaction_id: string | null;
  entry_id: string | null;
  notification_ids: string[];
  /** The run that first detected this discrepancy. */
  run_id: string;
  last_run_id: string;
  first_seen_at: string;
  last_seen_at: string;
  /** How many runs observed this discrepancy. A dismissed case stays dismissed. */
  occurrences: number;
  /** Stable identity of the discrepancy across runs (unique per account). */
  dedupe_key: string;
  details: Record<string, unknown>;
  expected_amount: number | null;
  observed_amount: number | null;
  currency: Currency | null;
  expected_status: TransactionStatus | null;
  observed_status: TransactionStatus | null;
  resolution: ReconciliationResolution | null;
  /** Optimistic concurrency: increased on every write to the case. */
  revision: number;
  updated_at: string;
}

/** What a person (or the automatic policy) asks to do with a case. */
export interface ResolveCaseInput {
  actor?: string;
  note?: string;
  /**
   * `operator_status` writes the status observed in the official statement to the internal
   * transaction in the same atomic step as the case resolution. Default: no transaction change.
   */
  apply?: 'none' | 'operator_status';
}

export type ReconciliationMatchTier = 'exact' | 'normalized' | 'reference' | 'fuzzy' | 'contextual';

/** One accepted link between an internal transaction and a statement entry. */
export interface ReconciliationMatch {
  id: string;
  object: 'reconciliation_match';
  run_id: string;
  account_id: string;
  operator: Operator;
  transaction_id: string;
  entry_id: string;
  tier: ReconciliationMatchTier;
  /** 0 to 1. Auto-resolution requires a high-confidence, unambiguous match. */
  score: number;
  /**
   * `true` only when the match rests on an explicit identifier from the official statement
   * (operator reference after harmless normalization, merchant reference, or the Passerelle id).
   * Contextual, fuzzy and cross-reference matches are never a proof: they can never trigger an
   * automatic status change.
   */
  proof: boolean;
  evidence: string[];
  notification_ids: string[];
  date_delta_ms: number;
  /** statement amount minus internal amount, in minor units. */
  amount_delta: number;
  /** Internal amount, for the totals of the report. */
  amount: number;
  currency: Currency;
  matched_at: string;
}

/** One line of an official operator statement, normalized to Passerelle's model. */
export interface StatementEntry {
  id: string;
  object: 'reconciliation_entry';
  statement_id: string;
  account_id: string;
  operator: Operator;
  kind: TransactionKind;
  status: TransactionStatus;
  /** Passerelle's minor unit, like every amount in the API. */
  amount: number;
  currency: Currency;
  occurred_at: string;
  /** The operator's own transaction id (receipt, financial transaction id...). */
  operator_reference: string | null;
  /** The merchant reference (order id, invoice number...). */
  reference: string | null;
  /** On a refund: the reference of the payment it reverses. */
  payment_reference: string | null;
  phone: string | null;
  fee: number | null;
  /** 1-based line in the imported file. */
  line: number;
  /** The untouched source record, kept for audit. */
  raw: Record<string, unknown>;
}

/** Input shape accepted by statement parsers and by the normalized import format. */
export interface StatementEntryInput {
  kind?: TransactionKind;
  status: TransactionStatus;
  amount: number;
  currency: Currency;
  occurred_at: string;
  operator_reference?: string | null;
  reference?: string | null;
  payment_reference?: string | null;
  phone?: string | null;
  fee?: number | null;
  line?: number;
  raw?: Record<string, unknown>;
}

export interface ReconciliationStatement {
  id: string;
  object: 'reconciliation_statement';
  account_id: string;
  operator: Operator;
  /** Format adapter that produced the normalized entries, e.g. `mtn_momo_csv`. */
  format: string;
  file_name: string | null;
  period_start: string;
  period_end: string;
  imported_at: string;
  imported_by: string;
  /** SHA-256 of the normalized statement: importing the same file twice returns the first import. */
  sha256: string;
  entry_count: number;
  metadata: Record<string, string>;
}

export interface ReconciliationStatementWithEntries extends ReconciliationStatement {
  entries: StatementEntry[];
}

/** A payment notification received from an operator (API callback, relay...). */
export interface ReconciliationNotification {
  id: string;
  object: 'reconciliation_notification';
  account_id: string;
  operator: Operator;
  kind: TransactionKind;
  status: TransactionStatus;
  amount: number;
  currency: Currency;
  external_reference: string | null;
  reference: string | null;
  payment_reference: string | null;
  phone: string | null;
  occurred_at: string;
  received_at: string;
  source: string;
  event_id: string | null;
  /** Same account + same dedupe key = the same notification, delivered twice. */
  dedupe_key: string;
  raw: Record<string, unknown>;
}

export interface ReconciliationNotificationInput {
  operator: Operator;
  kind?: TransactionKind;
  status: TransactionStatus;
  amount: number;
  currency: Currency;
  external_reference?: string | null;
  reference?: string | null;
  payment_reference?: string | null;
  phone?: string | null;
  occurred_at?: string;
  received_at?: string;
  source?: string;
  event_id?: string | null;
  raw?: Record<string, unknown>;
}

export type ReconciliationRunStatus = 'running' | 'completed' | 'failed';
export type ReconciliationRunTrigger = 'manual' | 'scheduled' | 'retry';

/** Counts and totals of one run; the same shape is stored in the report. */
export interface ReconciliationSummary {
  statement_count: number;
  entry_count: number;
  /** Internal transactions of the period (all kinds). */
  internal_transaction_count: number;
  notification_count: number;
  match_count: number;
  discrepancy_count: number;
  auto_resolved_count: number;
  /** Cases still open or in review at the end of the run. */
  pending_case_count: number;
  /** Critical or high cases that still need a person. */
  requires_action_count: number;
  by_severity: Record<ReconciliationSeverity, number>;
  by_type: Record<string, number>;
  /** Amounts in minor units, per currency: never add XAF and KES together. */
  statement_by_currency: Record<string, number>;
  internal_by_currency: Record<string, number>;
  matched_by_currency: Record<string, number>;
}

export function emptyReconciliationSummary(): ReconciliationSummary {
  return {
    statement_count: 0,
    entry_count: 0,
    internal_transaction_count: 0,
    notification_count: 0,
    match_count: 0,
    discrepancy_count: 0,
    auto_resolved_count: 0,
    pending_case_count: 0,
    requires_action_count: 0,
    by_severity: { critical: 0, high: 0, medium: 0, low: 0 },
    by_type: {},
    statement_by_currency: {},
    internal_by_currency: {},
    matched_by_currency: {},
  };
}

export interface ReconciliationRun {
  id: string;
  object: 'reconciliation_run';
  account_id: string;
  operator: Operator;
  period_start: string;
  period_end: string;
  status: ReconciliationRunStatus;
  trigger: ReconciliationRunTrigger;
  /** Deterministic key of a scheduled run: one run per account + key, even across processes. */
  dedupe_key: string | null;
  attempts: number;
  max_attempts: number;
  created_at: string;
  started_at: string;
  finished_at: string | null;
  /** A running attempt owns the run until this instant; past it another worker may resume. */
  lease_expires_at: string | null;
  /** When a failed attempt may be retried. */
  next_attempt_at: string | null;
  statement_ids: string[];
  /** Every case observed by the run, including already resolved and dismissed ones. */
  case_ids: string[];
  report_id: string | null;
  report_hash: string | null;
  error: string | null;
  stats: ReconciliationSummary;
  updated_at: string;
}

/** Append-only line of the reconciliation audit trail. Never updated or deleted. */
export interface ReconciliationAuditEvent {
  id: string;
  object: 'reconciliation_audit';
  account_id: string;
  operator: Operator | null;
  at: string;
  actor: string;
  /** e.g. `statement.imported`, `run.started`, `case.auto_resolved`, `case.dismissed`. */
  action: string;
  summary: string;
  case_id: string | null;
  run_id: string | null;
  transaction_id: string | null;
  statement_id: string | null;
  report_id: string | null;
  details: Record<string, unknown>;
}

export interface ReconciliationReportStatement {
  id: string;
  format: string;
  file_name: string | null;
  period_start: string;
  period_end: string;
  sha256: string;
  entry_count: number;
}

/** A complete, self-verifying snapshot of one reconciliation run. */
export interface ReconciliationReport {
  id: string;
  object: 'reconciliation_report';
  account_id: string;
  operator: Operator;
  run_id: string;
  period_start: string;
  period_end: string;
  generated_at: string;
  summary: ReconciliationSummary;
  statements: ReconciliationReportStatement[];
  matches: ReconciliationMatch[];
  /** The cases as they stood when the run finished, including auto-resolved ones. */
  discrepancies: ReconciliationCase[];
  audit_trail: ReconciliationAuditEvent[];
  integrity: {
    algorithm: 'sha256';
    canonicalization: 'sorted-json-v1';
    /** SHA-256 of the report without this digest; see `verifyReconciliationReport`. */
    digest: string;
  };
}

/** A case that needs a person: open or in review, critical or high. */
export function caseRequiresAction(c: ReconciliationCase): boolean {
  return (c.status === 'open' || c.status === 'in_review') && REQUIRES_ACTION_SEVERITIES.includes(c.severity);
}
