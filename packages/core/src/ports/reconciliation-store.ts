import type { Operator } from '../domain/transaction.js';
import type {
  ReconciliationAuditEvent,
  ReconciliationCase,
  ReconciliationCaseStatus,
  ReconciliationCaseType,
  ReconciliationMatch,
  ReconciliationNotification,
  ReconciliationReport,
  ReconciliationRun,
  ReconciliationRunStatus,
  ReconciliationSeverity,
  ReconciliationStatement,
  StatementEntry,
} from '../domain/reconciliation.js';
import type { Transaction, TransactionStatus, Transition } from '../domain/transaction.js';
import type { Announcement, Store } from './store.js';

export interface ReconciliationTransactionQuery {
  account: string;
  operator: Operator;
}

export interface ReconciliationStatementFilter {
  operator?: Operator;
  limit?: number;
}

export interface ReconciliationNotificationFilter {
  operator?: Operator;
  limit?: number;
}

export interface ReconciliationRunFilter {
  operator?: Operator;
  status?: ReconciliationRunStatus;
  limit?: number;
}

export interface ReconciliationCaseFilter {
  operator?: Operator;
  status?: ReconciliationCaseStatus;
  severity?: ReconciliationSeverity;
  type?: ReconciliationCaseType;
  limit?: number;
}

export interface ReconciliationReportFilter {
  operator?: Operator;
  limit?: number;
}

export interface ReconciliationAuditFilter {
  case_id?: string;
  run_id?: string;
  transaction_id?: string;
  limit?: number;
}

/** A transaction change made by a case resolution, in the same atomic step as the case and audit. */
export interface ReconciliationTransactionCommit {
  next: Transaction;
  expected_status: TransactionStatus;
  transition: Transition;
  /**
   * A refund that becomes failed or expired gives its amount back to the payment (delta is
   * negative); a failed refund that becomes succeeded reserves it again (delta is positive).
   */
  refund_adjustment?: { payment_id: string; delta: number };
  /**
   * The webhook delivery to queue in the same atomic step as the status change, exactly as the
   * normal status path does (`saveIfStatus`). Its `eventId` is derived from the transition's id,
   * so the event is persisted and retried — not only published in memory.
   */
  announce?: Announcement;
}

/** Everything a case transition writes. Either all of it lands, or none of it. */
export interface ReconciliationCommit {
  case: ReconciliationCase;
  /** The revision the caller read; the write only applies if the stored case is still there. */
  expected_revision: number;
  audit?: ReconciliationAuditEvent;
  transaction?: ReconciliationTransactionCommit;
}

export interface ClaimRunResult {
  claimed: boolean;
  run: ReconciliationRun;
}

/**
 * Storage needed by the reconciliation engine. It extends the transaction `Store`, because a
 * resolution must change the transaction, append its transition, update the case and append the
 * audit event in one atomic step (`commitCase`), and because `claimRun` is what makes a periodic
 * reconciliation safe when several Passerelle processes share one database.
 *
 * MemoryStore, SqliteStore and PostgresStore implement this port.
 */
export interface ReconciliationStore extends Store {
  /** Every transaction of the account for one operator, all kinds and periods (matching finds late entries). */
  listTransactionsForReconciliation(query: ReconciliationTransactionQuery): Promise<Transaction[]>;

  /** Persists an immutable statement and its entries. */
  saveStatement(statement: ReconciliationStatement, entries: StatementEntry[]): Promise<void>;
  findStatementByDigest(account: string, sha256: string): Promise<ReconciliationStatement | null>;
  getStatement(account: string, id: string): Promise<ReconciliationStatement | null>;
  listStatements(account: string, filter?: ReconciliationStatementFilter): Promise<ReconciliationStatement[]>;
  listStatementEntries(statementId: string): Promise<StatementEntry[]>;
  getStatementEntry(id: string): Promise<StatementEntry | null>;

  /** Returns `false` when the same account already has a notification with this dedupe key. */
  saveNotification(notification: ReconciliationNotification): Promise<boolean>;
  getNotification(account: string, id: string): Promise<ReconciliationNotification | null>;
  getNotificationByDedupe(account: string, dedupeKey: string): Promise<ReconciliationNotification | null>;
  listNotifications(account: string, filter?: ReconciliationNotificationFilter): Promise<ReconciliationNotification[]>;

  /**
   * Atomically claims a run. A new dedupe key is inserted. For an existing key, a completed run is
   * never claimed again; a live lease is respected; an expired lease or a failed run under its
   * `max_attempts` is taken over with `attempts + 1`.
   */
  claimRun(run: ReconciliationRun, now: Date, leaseMs: number): Promise<ClaimRunResult>;
  saveRun(run: ReconciliationRun): Promise<void>;
  getRun(account: string, id: string): Promise<ReconciliationRun | null>;
  listRuns(account: string, filter?: ReconciliationRunFilter): Promise<ReconciliationRun[]>;

  /** Inserts a case unless its id or (account, dedupe_key) already exists. Optional audit is atomic. */
  insertCase(c: ReconciliationCase, audit?: ReconciliationAuditEvent): Promise<boolean>;
  getCase(account: string, id: string): Promise<ReconciliationCase | null>;
  getCaseByDedupe(account: string, dedupeKey: string): Promise<ReconciliationCase | null>;
  saveCase(c: ReconciliationCase): Promise<void>;
  listCases(account: string, filter?: ReconciliationCaseFilter): Promise<ReconciliationCase[]>;
  /** Replaces the matches of a run (used when a failed run is retried). */
  saveMatches(runId: string, matches: ReconciliationMatch[]): Promise<void>;
  listMatches(runId: string): Promise<ReconciliationMatch[]>;

  saveReport(report: ReconciliationReport): Promise<void>;
  getReport(account: string, id: string): Promise<ReconciliationReport | null>;
  listReports(account: string, filter?: ReconciliationReportFilter): Promise<ReconciliationReport[]>;

  appendAudit(event: ReconciliationAuditEvent): Promise<void>;
  listAudit(account: string, filter?: ReconciliationAuditFilter): Promise<ReconciliationAuditEvent[]>;

  /**
   * Compare-and-set on the case revision and (when present) on the transaction status. Writes the
   * case, optional transaction + transition, the optional webhook delivery for that transition,
   * optional refund cache adjustment and optional audit atomically. Returns `false` when any
   * precondition no longer holds: nothing is written.
   */
  commitCase(commit: ReconciliationCommit): Promise<boolean>;
}
