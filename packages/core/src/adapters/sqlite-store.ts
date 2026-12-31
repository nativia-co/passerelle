import { DatabaseSync } from 'node:sqlite';
import {
  emptyReconciliationSummary,
  type ReconciliationAuditEvent,
  type ReconciliationCase,
  type ReconciliationMatch,
  type ReconciliationNotification,
  type ReconciliationReport,
  type ReconciliationRun,
  type ReconciliationStatement,
  type StatementEntry,
} from '../domain/reconciliation.js';
import { DEFAULT_ACCOUNT, givesBack, type Transaction, type TransactionStatus, type Transition } from '../domain/transaction.js';
import { DELIVERY_LEASE_MS, DELIVERY_TOO_FAR_MS, type Announcement, type Delivery, type IdempotencyClaim, type SendingOutcome, type Store } from '../ports/store.js';
import type {
  ClaimRunResult,
  ReconciliationAuditFilter,
  ReconciliationCaseFilter,
  ReconciliationCommit,
  ReconciliationNotificationFilter,
  ReconciliationReportFilter,
  ReconciliationRunFilter,
  ReconciliationStatementFilter,
  ReconciliationStore,
  ReconciliationTransactionQuery,
} from '../ports/reconciliation-store.js';

/** Schema version written in `PRAGMA user_version`. Each step of `MIGRATIONS` moves it up by one. */
const SCHEMA_VERSION = 3;

export interface SqliteStoreOptions {
  /** How long a write waits for another process holding the lock, in milliseconds. Default 5000. */
  busyTimeoutMs?: number;
}

/**
 * Storage in one SQLite file, with Node's built in `node:sqlite` (no dependency).
 *
 * Ideal for a single server or a few processes on the same machine: the file survives
 * restarts, and each method is atomic, so two processes sharing the file still charge once and never emit two final events. Use `:memory:` for tests.
 *
 * Older files are migrated in place when opened (see `MIGRATIONS`).
 */
export class SqliteStore implements Store, ReconciliationStore {
  private readonly db: DatabaseSync;

  constructor(path: string, options: SqliteStoreOptions = {}) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout = ${Math.max(0, Math.floor(options.busyTimeoutMs ?? 5000))};
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL; -- in WAL mode, NORMAL can lose the last commits in a power cut
    `);
    this.migrate();
  }

  async save(tx: Transaction, transition?: Transition) {
    this.atomic(() => {
      this.db
        .prepare(
          `INSERT INTO transactions (id, object, status, account_id, data) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET object = excluded.object, status = excluded.status,
             account_id = excluded.account_id, data = excluded.data`,
        )
        .run(tx.id, tx.object, tx.status, tx.account_id, JSON.stringify(tx));
      if (transition) this.append(transition);
      return true;
    });
  }

  async saveIfStatus(tx: Transaction, expected: TransactionStatus | 'sending', transition?: Transition, announce?: Announcement) {
    return this.atomic(() => {
      const r = this.db
        .prepare('UPDATE transactions SET status = ?, data = ? WHERE id = ? AND status = ?')
        .run(tx.status, JSON.stringify(tx), tx.id, expected);
      if (Number(r.changes) !== 1) return false;
      if (transition) this.append(transition);
      if (givesBack(tx)) this.adjust(tx.payment_id, -tx.amount);
      for (const target of announce?.targets ?? [])
        this.db
          .prepare('INSERT INTO deliveries (event_id, target, transaction_id, type, attempt, next_at) VALUES (?, ?, ?, ?, 1, ?)')
          .run(announce!.eventId, target, tx.id, announce!.type, Date.now() + DELIVERY_LEASE_MS);
      return true;
    });
  }

  // Reads first: a write waits for the lock of another process, and blocks this one, even with nothing to change.
  async takeDeliveries(target: string, limit: number) {
    const now = Date.now();
    // Two reads of the index: one with OR would go through all the deliveries that wait.
    const some = (when: string) => `SELECT rowid AS id, next_at FROM deliveries WHERE target = ? AND next_at ${when}`;
    const due = `SELECT id FROM (${some('<= ?')} UNION ALL ${some('> ?')} ORDER BY next_at LIMIT ?)`;
    const which = [target, now, target, now + DELIVERY_TOO_FAR_MS, limit];
    if (!this.db.prepare(due).get(...which)) return [];
    const rows = this.db
      .prepare(
        `UPDATE deliveries SET next_at = ?, attempt = attempt + 1 WHERE rowid IN (${due})
         RETURNING event_id AS eventId, target, transaction_id AS transactionId, type, attempt`,
      )
      .all(now + DELIVERY_LEASE_MS, ...which) as unknown as Delivery[];
    return Promise.all(rows.map(async (delivery) => ({ delivery, tx: await this.get(delivery.transactionId) })));
  }

  async endDelivery(d: Delivery, retryInMs: number | null) {
    const which = 'WHERE event_id = ? AND target = ?';
    if (retryInMs === null) this.db.prepare(`DELETE FROM deliveries ${which}`).run(d.eventId, d.target);
    else
      this.db
        .prepare(`UPDATE deliveries SET next_at = ? ${which} AND attempt = ?`)
        .run(retryInMs === Infinity ? null : Math.ceil(Date.now() + retryInMs), d.eventId, d.target, d.attempt);
  }

  async countOtherDeliveries(targets: readonly string[]) {
    const { n } = this.db.prepare('SELECT count(*) AS n FROM deliveries WHERE next_at IS NOT NULL AND target NOT IN (SELECT value FROM json_each(?))').get(JSON.stringify(targets)) as { n: number };
    return n;
  }

  async saveSending(tx: Transaction, claim?: IdempotencyClaim): Promise<SendingOutcome> {
    let outcome: SendingOutcome = 'saved';
    this.atomic(() => {
      if (claim) {
        const r = this.db
          .prepare(
            `INSERT INTO idempotency_keys (account_id, key, fingerprint, transaction_id) VALUES (?, ?, ?, ?)
             ON CONFLICT (account_id, key) DO NOTHING`,
          )
          .run(tx.account_id, claim.key, claim.fingerprint, tx.id);
        if (Number(r.changes) !== 1) {
          outcome = 'key_used';
          return false;
        }
      }
      if (tx.object === 'refund' && !this.adjust(tx.payment_id, tx.amount)) {
        outcome = 'amount_unavailable';
        return false;
      }
      this.db
        .prepare("INSERT INTO transactions (id, object, status, account_id, data) VALUES (?, ?, 'sending', ?, ?)")
        .run(tx.id, tx.object, tx.account_id, JSON.stringify(tx));
      return true;
    });
    return outcome;
  }

  async touchSending(id: string, updatedAt: string) {
    const r = this.db
      .prepare("UPDATE transactions SET data = json_set(data, '$.updated_at', ?) WHERE id = ? AND status = 'sending'")
      .run(updatedAt, id);
    return Number(r.changes) === 1;
  }

  async discardSending(tx: Transaction, key?: string) {
    return this.atomic(() => {
      const r = this.db.prepare("DELETE FROM transactions WHERE id = ? AND status = 'sending'").run(tx.id);
      if (Number(r.changes) !== 1) return false;
      if (key !== undefined) this.db.prepare('DELETE FROM idempotency_keys WHERE account_id = ? AND key = ?').run(tx.account_id, key);
      if (tx.object === 'refund') this.adjust(tx.payment_id, -tx.amount);
      return true;
    });
  }

  // ponytail: without `id`, reads the whole table (up to 1 s for 500,000 rows). The engine spaces these reads out; add an index if they get slow.
  async listSending(id?: string) {
    const sql = "SELECT data FROM transactions WHERE status = 'sending'";
    const rows = (id === undefined ? this.db.prepare(sql).all() : this.db.prepare(`${sql} AND id = ?`).all(id)) as { data: string }[];
    return rows.map((r) => parse(r.data));
  }

  async get(id: string) {
    const row = this.db.prepare("SELECT data FROM transactions WHERE id = ? AND status <> 'sending'").get(id) as { data: string } | undefined;
    return row ? parse(row.data) : null;
  }

  async list(account: string, kind: Transaction['object'], limit: number) {
    const rows = this.db
      .prepare("SELECT data FROM transactions WHERE account_id = ? AND object = ? AND status <> 'sending' ORDER BY id DESC LIMIT ?")
      .all(account, kind, limit) as { data: string }[];
    return rows.map((r) => parse(r.data));
  }

  async listOpen() {
    const rows = this.db.prepare("SELECT data FROM transactions WHERE status IN ('pending', 'unconfirmed')").all() as { data: string }[];
    return rows.map((r) => parse(r.data));
  }

  async listTransitions(transactionId: string) {
    const rows = this.db.prepare('SELECT data FROM transitions WHERE transaction_id = ? ORDER BY seq').all(transactionId) as {
      data: string;
    }[];
    return rows.map((r) => JSON.parse(r.data) as Transition);
  }

  async getIdempotency(account: string, key: string) {
    const row = this.db
      .prepare('SELECT fingerprint, transaction_id FROM idempotency_keys WHERE account_id = ? AND key = ?')
      .get(account, key) as { fingerprint: string; transaction_id: string } | undefined;
    return row ? { fingerprint: row.fingerprint, transactionId: row.transaction_id } : null;
  }

  /** Moves a payment's `amount_refunded`, only if it stays between 0 and the payment amount. */
  private adjust(paymentId: string | null, delta: number) {
    const r = this.db
      .prepare(
        `UPDATE transactions
         SET data = json_set(data, '$.amount_refunded', coalesce(json_extract(data, '$.amount_refunded'), 0) + ?)
         WHERE id = ? AND object = 'payment' AND status = 'succeeded'
           AND coalesce(json_extract(data, '$.amount_refunded'), 0) + ? BETWEEN 0 AND json_extract(data, '$.amount')`,
      )
      .run(delta, paymentId, delta);
    return Number(r.changes) === 1;
  }

  async listRefunds(paymentId: string) {
    const rows = this.db
      .prepare("SELECT data FROM transactions WHERE object = 'refund' AND json_extract(data, '$.payment_id') = ? AND status <> 'sending' ORDER BY id DESC")
      .all(paymentId) as { data: string }[];
    return rows.map((r) => parse(r.data));
  }

  // ---------------------------------------------------------------- reconciliation

  async listTransactionsForReconciliation(query: ReconciliationTransactionQuery): Promise<Transaction[]> {
    const rows = this.db
      .prepare("SELECT data FROM transactions WHERE account_id = ? AND json_extract(data, '$.operator') = ? ORDER BY id DESC")
      .all(query.account, query.operator) as { data: string }[];
    return rows.map((r) => parse(r.data));
  }

  async saveStatement(statement: ReconciliationStatement, entries: StatementEntry[]): Promise<void> {
    this.atomic(() => {
      this.db
        .prepare(
          `INSERT INTO reconciliation_statements (id, account_id, operator, sha256, data) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET account_id = excluded.account_id, operator = excluded.operator,
             sha256 = excluded.sha256, data = excluded.data`,
        )
        .run(statement.id, statement.account_id, statement.operator, statement.sha256, JSON.stringify(statement));
      this.db.prepare('DELETE FROM reconciliation_entries WHERE statement_id = ?').run(statement.id);
      const insert = this.db.prepare(
        'INSERT INTO reconciliation_entries (id, statement_id, account_id, operator, data) VALUES (?, ?, ?, ?, ?)',
      );
      for (const entry of entries)
        insert.run(entry.id, entry.statement_id, entry.account_id, entry.operator, JSON.stringify(entry));
      return true;
    });
  }

  async findStatementByDigest(account: string, sha256: string): Promise<ReconciliationStatement | null> {
    const row = this.db
      .prepare('SELECT data FROM reconciliation_statements WHERE account_id = ? AND sha256 = ? ORDER BY id DESC LIMIT 1')
      .get(account, sha256) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as ReconciliationStatement) : null;
  }

  async getStatement(account: string, id: string): Promise<ReconciliationStatement | null> {
    const row = this.db
      .prepare('SELECT data FROM reconciliation_statements WHERE account_id = ? AND id = ?')
      .get(account, id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as ReconciliationStatement) : null;
  }

  async listStatements(account: string, filter: ReconciliationStatementFilter = {}): Promise<ReconciliationStatement[]> {
    const where = ['account_id = ?'];
    const params: (string | number)[] = [account];
    if (filter.operator) {
      where.push('operator = ?');
      params.push(filter.operator);
    }
    let sql = `SELECT data FROM reconciliation_statements WHERE ${where.join(' AND ')} ORDER BY id DESC`;
    if (filter.limit !== undefined) {
      sql += ' LIMIT ?';
      params.push(filter.limit);
    }
    const rows = this.db.prepare(sql).all(...params) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as ReconciliationStatement);
  }

  async listStatementEntries(statementId: string): Promise<StatementEntry[]> {
    const rows = this.db
      .prepare("SELECT data FROM reconciliation_entries WHERE statement_id = ? ORDER BY CAST(json_extract(data, '$.line') AS INTEGER), id")
      .all(statementId) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as StatementEntry);
  }

  async getStatementEntry(id: string): Promise<StatementEntry | null> {
    const row = this.db.prepare('SELECT data FROM reconciliation_entries WHERE id = ?').get(id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as StatementEntry) : null;
  }

  async saveNotification(notification: ReconciliationNotification): Promise<boolean> {
    const r = this.db
      .prepare(
        `INSERT INTO reconciliation_notifications (id, account_id, operator, dedupe_key, data) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (account_id, dedupe_key) DO NOTHING`,
      )
      .run(notification.id, notification.account_id, notification.operator, notification.dedupe_key, JSON.stringify(notification));
    return Number(r.changes) === 1;
  }

  async getNotification(account: string, id: string): Promise<ReconciliationNotification | null> {
    const row = this.db
      .prepare('SELECT data FROM reconciliation_notifications WHERE account_id = ? AND id = ?')
      .get(account, id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as ReconciliationNotification) : null;
  }

  async getNotificationByDedupe(account: string, dedupeKey: string): Promise<ReconciliationNotification | null> {
    const row = this.db
      .prepare('SELECT data FROM reconciliation_notifications WHERE account_id = ? AND dedupe_key = ?')
      .get(account, dedupeKey) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as ReconciliationNotification) : null;
  }

  async listNotifications(account: string, filter: ReconciliationNotificationFilter = {}): Promise<ReconciliationNotification[]> {
    const where = ['account_id = ?'];
    const params: (string | number)[] = [account];
    if (filter.operator) {
      where.push('operator = ?');
      params.push(filter.operator);
    }
    let sql = `SELECT data FROM reconciliation_notifications WHERE ${where.join(' AND ')} ORDER BY id DESC`;
    if (filter.limit !== undefined) {
      sql += ' LIMIT ?';
      params.push(filter.limit);
    }
    const rows = this.db.prepare(sql).all(...params) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as ReconciliationNotification);
  }

  async claimRun(run: ReconciliationRun, now: Date, leaseMs: number): Promise<ClaimRunResult> {
    let result: ClaimRunResult = { claimed: false, run };
    this.atomic(() => {
      if (run.dedupe_key) {
        const row = this.db
          .prepare('SELECT data FROM reconciliation_runs WHERE account_id = ? AND dedupe_key = ?')
          .get(run.account_id, run.dedupe_key) as { data: string } | undefined;
        if (row) {
          const existing = JSON.parse(row.data) as ReconciliationRun;
          if (existing.status === 'completed') {
            result = { claimed: false, run: existing };
            return true;
          }
          const nowMs = now.getTime();
          if (existing.attempts >= existing.max_attempts) {
            result = { claimed: false, run: existing };
            return true;
          }
          if (
            (existing.status === 'running' && existing.lease_expires_at && Date.parse(existing.lease_expires_at) > nowMs) ||
            (existing.status === 'failed' && existing.next_attempt_at && Date.parse(existing.next_attempt_at) > nowMs)
          ) {
            result = { claimed: false, run: existing };
            return true;
          }
          const next: ReconciliationRun = {
            ...run,
            id: existing.id,
            created_at: existing.created_at,
            attempts: existing.attempts + 1,
            status: 'running',
            started_at: now.toISOString(),
            finished_at: null,
            lease_expires_at: new Date(nowMs + leaseMs).toISOString(),
            next_attempt_at: null,
            error: null,
            case_ids: [],
            report_id: null,
            report_hash: null,
            stats: emptyReconciliationSummary(),
            updated_at: now.toISOString(),
          };
          this.db
            .prepare('UPDATE reconciliation_runs SET status = ?, data = ? WHERE id = ?')
            .run(next.status, JSON.stringify(next), next.id);
          result = { claimed: true, run: next };
          return true;
        }
      }
      this.db
        .prepare(
          'INSERT INTO reconciliation_runs (id, account_id, operator, dedupe_key, status, data) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(run.id, run.account_id, run.operator, run.dedupe_key, run.status, JSON.stringify(run));
      result = { claimed: true, run };
      return true;
    });
    return result;
  }

  async saveRun(run: ReconciliationRun): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO reconciliation_runs (id, account_id, operator, dedupe_key, status, data) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET account_id = excluded.account_id, operator = excluded.operator,
           dedupe_key = excluded.dedupe_key, status = excluded.status, data = excluded.data`,
      )
      .run(run.id, run.account_id, run.operator, run.dedupe_key, run.status, JSON.stringify(run));
  }

  async getRun(account: string, id: string): Promise<ReconciliationRun | null> {
    const row = this.db
      .prepare('SELECT data FROM reconciliation_runs WHERE account_id = ? AND id = ?')
      .get(account, id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as ReconciliationRun) : null;
  }

  async listRuns(account: string, filter: ReconciliationRunFilter = {}): Promise<ReconciliationRun[]> {
    const where = ['account_id = ?'];
    const params: (string | number)[] = [account];
    if (filter.operator) {
      where.push('operator = ?');
      params.push(filter.operator);
    }
    if (filter.status) {
      where.push('status = ?');
      params.push(filter.status);
    }
    let sql = `SELECT data FROM reconciliation_runs WHERE ${where.join(' AND ')} ORDER BY id DESC`;
    if (filter.limit !== undefined) {
      sql += ' LIMIT ?';
      params.push(filter.limit);
    }
    const rows = this.db.prepare(sql).all(...params) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as ReconciliationRun);
  }

  async insertCase(c: ReconciliationCase, audit?: ReconciliationAuditEvent): Promise<boolean> {
    let inserted = false;
    this.atomic(() => {
      const existing = this.db
        .prepare('SELECT id FROM reconciliation_cases WHERE id = ? OR (account_id = ? AND dedupe_key = ?) LIMIT 1')
        .get(c.id, c.account_id, c.dedupe_key) as { id: string } | undefined;
      if (existing) {
        inserted = false;
        return true;
      }
      this.db
        .prepare(
          'INSERT INTO reconciliation_cases (id, account_id, operator, dedupe_key, status, data) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(c.id, c.account_id, c.operator, c.dedupe_key, c.status, JSON.stringify(c));
      if (audit) this.insertAudit(audit);
      inserted = true;
      return true;
    });
    return inserted;
  }

  async getCase(account: string, id: string): Promise<ReconciliationCase | null> {
    const row = this.db
      .prepare('SELECT data FROM reconciliation_cases WHERE account_id = ? AND id = ?')
      .get(account, id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as ReconciliationCase) : null;
  }

  async getCaseByDedupe(account: string, dedupeKey: string): Promise<ReconciliationCase | null> {
    const row = this.db
      .prepare('SELECT data FROM reconciliation_cases WHERE account_id = ? AND dedupe_key = ?')
      .get(account, dedupeKey) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as ReconciliationCase) : null;
  }

  async saveCase(c: ReconciliationCase): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO reconciliation_cases (id, account_id, operator, dedupe_key, status, data) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET account_id = excluded.account_id, operator = excluded.operator,
           dedupe_key = excluded.dedupe_key, status = excluded.status, data = excluded.data`,
      )
      .run(c.id, c.account_id, c.operator, c.dedupe_key, c.status, JSON.stringify(c));
  }

  async listCases(account: string, filter: ReconciliationCaseFilter = {}): Promise<ReconciliationCase[]> {
    const where = ['account_id = ?'];
    const params: (string | number)[] = [account];
    if (filter.operator) {
      where.push('operator = ?');
      params.push(filter.operator);
    }
    if (filter.status) {
      where.push('status = ?');
      params.push(filter.status);
    }
    if (filter.severity) {
      where.push("json_extract(data, '$.severity') = ?");
      params.push(filter.severity);
    }
    if (filter.type) {
      where.push("json_extract(data, '$.type') = ?");
      params.push(filter.type);
    }
    let sql = `SELECT data FROM reconciliation_cases WHERE ${where.join(' AND ')} ORDER BY id DESC`;
    if (filter.limit !== undefined) {
      sql += ' LIMIT ?';
      params.push(filter.limit);
    }
    const rows = this.db.prepare(sql).all(...params) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as ReconciliationCase);
  }

  async saveMatches(runId: string, matches: ReconciliationMatch[]): Promise<void> {
    this.atomic(() => {
      this.db.prepare('DELETE FROM reconciliation_matches WHERE run_id = ?').run(runId);
      const insert = this.db.prepare('INSERT INTO reconciliation_matches (run_id, position, data) VALUES (?, ?, ?)');
      for (let i = 0; i < matches.length; i++) insert.run(runId, i, JSON.stringify(matches[i]!));
      return true;
    });
  }

  async listMatches(runId: string): Promise<ReconciliationMatch[]> {
    const rows = this.db
      .prepare('SELECT data FROM reconciliation_matches WHERE run_id = ? ORDER BY position')
      .all(runId) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as ReconciliationMatch);
  }

  async saveReport(report: ReconciliationReport): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO reconciliation_reports (id, account_id, operator, data) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET account_id = excluded.account_id, operator = excluded.operator, data = excluded.data`,
      )
      .run(report.id, report.account_id, report.operator, JSON.stringify(report));
  }

  async getReport(account: string, id: string): Promise<ReconciliationReport | null> {
    const row = this.db
      .prepare('SELECT data FROM reconciliation_reports WHERE account_id = ? AND id = ?')
      .get(account, id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as ReconciliationReport) : null;
  }

  async listReports(account: string, filter: ReconciliationReportFilter = {}): Promise<ReconciliationReport[]> {
    const where = ['account_id = ?'];
    const params: (string | number)[] = [account];
    if (filter.operator) {
      where.push('operator = ?');
      params.push(filter.operator);
    }
    let sql = `SELECT data FROM reconciliation_reports WHERE ${where.join(' AND ')} ORDER BY id DESC`;
    if (filter.limit !== undefined) {
      sql += ' LIMIT ?';
      params.push(filter.limit);
    }
    const rows = this.db.prepare(sql).all(...params) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as ReconciliationReport);
  }

  async appendAudit(event: ReconciliationAuditEvent): Promise<void> {
    this.insertAudit(event);
  }

  async listAudit(account: string, filter: ReconciliationAuditFilter = {}): Promise<ReconciliationAuditEvent[]> {
    const where = ['account_id = ?'];
    const params: (string | number)[] = [account];
    if (filter.case_id) {
      where.push("json_extract(data, '$.case_id') = ?");
      params.push(filter.case_id);
    }
    if (filter.run_id) {
      where.push("json_extract(data, '$.run_id') = ?");
      params.push(filter.run_id);
    }
    if (filter.transaction_id) {
      where.push("json_extract(data, '$.transaction_id') = ?");
      params.push(filter.transaction_id);
    }
    const sql = `SELECT data FROM reconciliation_audit WHERE ${where.join(' AND ')} ORDER BY seq`;
    const list = (this.db.prepare(sql).all(...params) as { data: string }[]).map(
      (r) => JSON.parse(r.data) as ReconciliationAuditEvent,
    );
    return filter.limit !== undefined ? list.slice(-filter.limit) : list;
  }

  async commitCase(commit: ReconciliationCommit): Promise<boolean> {
    return this.atomic(() => {
      const caseRow = this.db
        .prepare('SELECT data FROM reconciliation_cases WHERE id = ? AND account_id = ?')
        .get(commit.case.id, commit.case.account_id) as { data: string } | undefined;
      if (!caseRow) return false;
      const existing = JSON.parse(caseRow.data) as ReconciliationCase;
      if (existing.revision !== commit.expected_revision) return false;

      if (commit.transaction) {
        const { next, expected_status, transition, refund_adjustment } = commit.transaction;
        const txRow = this.db.prepare('SELECT status FROM transactions WHERE id = ?').get(next.id) as
          | { status: string }
          | undefined;
        if (!txRow || txRow.status !== expected_status) return false;
        if (refund_adjustment) {
          const payRow = this.db.prepare('SELECT data FROM transactions WHERE id = ?').get(refund_adjustment.payment_id) as
            | { data: string }
            | undefined;
          if (!payRow) return false;
          const payment = parse(payRow.data);
          if (payment.object !== 'payment' || payment.status !== 'succeeded') return false;
          const nextRefunded = (payment.amount_refunded ?? 0) + refund_adjustment.delta;
          if (nextRefunded < 0 || nextRefunded > payment.amount) return false;
          const adjusted = this.db
            .prepare(
              `UPDATE transactions SET data = json_set(data, '$.amount_refunded', ?)
               WHERE id = ? AND object = 'payment' AND status = 'succeeded'`,
            )
            .run(nextRefunded, refund_adjustment.payment_id);
          if (Number(adjusted.changes) !== 1) return false;
        }
        const updatedTx = this.db
          .prepare('UPDATE transactions SET status = ?, data = ? WHERE id = ? AND status = ?')
          .run(next.status, JSON.stringify(next), next.id, expected_status);
        if (Number(updatedTx.changes) !== 1) return false;
        this.append(transition);
        const insert = this.db.prepare(
          'INSERT INTO deliveries (event_id, target, transaction_id, type, attempt, next_at) VALUES (?, ?, ?, ?, 1, ?)',
        );
        for (const target of commit.transaction.announce?.targets ?? [])
          insert.run(commit.transaction.announce!.eventId, target, next.id, commit.transaction.announce!.type, Date.now() + DELIVERY_LEASE_MS);
      }

      const updatedCase = this.db
        .prepare("UPDATE reconciliation_cases SET status = ?, data = ? WHERE id = ? AND json_extract(data, '$.revision') = ?")
        .run(commit.case.status, JSON.stringify(commit.case), commit.case.id, commit.expected_revision);
      if (Number(updatedCase.changes) !== 1) return false;
      if (commit.audit) this.insertAudit(commit.audit);
      return true;
    });
  }

  /** The schema version of the open file. */
  get schemaVersion(): number {
    return (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  }

  /** Closes the file. The store cannot be used afterwards. */
  close() {
    if (this.db.isOpen) this.db.close();
  }

  private append(t: Transition) {
    this.db.prepare('INSERT INTO transitions (id, transaction_id, data) VALUES (?, ?, ?)').run(t.id, t.transaction_id, JSON.stringify(t));
  }

  private insertAudit(event: ReconciliationAuditEvent) {
    this.db
      .prepare('INSERT INTO reconciliation_audit (id, account_id, data) VALUES (?, ?, ?)')
      .run(event.id, event.account_id, JSON.stringify(event));
  }

  /** Runs `fn` in one write transaction: other processes wait, and nothing is written unless it returns `true`. */
  private atomic(fn: () => boolean): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const ok = fn();
      this.db.exec(ok ? 'COMMIT' : 'ROLLBACK');
      return ok;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** Brings the file to `SCHEMA_VERSION`. Safe when several processes open the same file at once. */
  private migrate() {
    if (this.schemaVersion >= SCHEMA_VERSION) return;
    this.atomic(() => {
      for (let v = this.schemaVersion; v < SCHEMA_VERSION; v++) {
        this.db.exec(MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
      }
      return true;
    });
  }
}

/**
 * `MIGRATIONS[n]` moves a file from version n to n + 1. Never edit a released step: add one.
 * Step 0 creates the original tables if they are missing, so new and old files take the same path.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    object TEXT NOT NULL,
    status TEXT NOT NULL,
    data TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS idempotency_keys (
    key TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    transaction_id TEXT NOT NULL
  ) STRICT;

  -- ADR 0015: every record belongs to an account.
  ALTER TABLE transactions ADD COLUMN account_id TEXT NOT NULL DEFAULT '${DEFAULT_ACCOUNT}';
  UPDATE transactions SET data = json_set(data, '$.account_id', account_id) WHERE json_extract(data, '$.account_id') IS NULL;
  DROP INDEX IF EXISTS transactions_object_id;
  CREATE INDEX transactions_account_object_id ON transactions (account_id, object, id DESC);
  CREATE INDEX IF NOT EXISTS transactions_refunds ON transactions (json_extract(data, '$.payment_id'), id DESC) WHERE object = 'refund';

  CREATE TABLE idempotency_keys_v1 (
    account_id TEXT NOT NULL,
    key TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    transaction_id TEXT NOT NULL,
    PRIMARY KEY (account_id, key)
  ) STRICT;
  INSERT INTO idempotency_keys_v1 (account_id, key, fingerprint, transaction_id)
    SELECT '${DEFAULT_ACCOUNT}', key, fingerprint, transaction_id FROM idempotency_keys;
  DROP TABLE idempotency_keys;
  ALTER TABLE idempotency_keys_v1 RENAME TO idempotency_keys;

  -- ADR 0014: open transactions include unconfirmed ones, and every status change is logged.
  DROP INDEX IF EXISTS transactions_pending;
  CREATE INDEX transactions_open ON transactions (status) WHERE status IN ('pending', 'unconfirmed');
  CREATE TABLE transitions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    transaction_id TEXT NOT NULL,
    data TEXT NOT NULL
  ) STRICT;
  CREATE INDEX transitions_transaction ON transitions (transaction_id, seq);
  CREATE TRIGGER transitions_append_only_update BEFORE UPDATE ON transitions BEGIN SELECT RAISE(ABORT, 'transitions are append only'); END;
  CREATE TRIGGER transitions_append_only_delete BEFORE DELETE ON transitions BEGIN SELECT RAISE(ABORT, 'transitions are append only'); END;
  `,
  `
  CREATE TABLE deliveries (
    event_id TEXT NOT NULL,
    target TEXT NOT NULL,
    transaction_id TEXT NOT NULL,
    type TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    next_at INTEGER,
    PRIMARY KEY (event_id, target)
  ) STRICT;
  CREATE INDEX deliveries_due ON deliveries (target, next_at) WHERE next_at IS NOT NULL;
  `,
  `
  -- Reconciliation: statements, notifications, runs, cases, matches, reports and an append-only audit trail.
  CREATE INDEX IF NOT EXISTS transactions_account_operator ON transactions (account_id, json_extract(data, '$.operator'));

  CREATE TABLE reconciliation_statements (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    operator TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    data TEXT NOT NULL
  ) STRICT;
  CREATE INDEX reconciliation_statements_account ON reconciliation_statements (account_id, operator, id DESC);
  CREATE INDEX reconciliation_statements_digest ON reconciliation_statements (account_id, sha256);

  CREATE TABLE reconciliation_entries (
    id TEXT PRIMARY KEY,
    statement_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    operator TEXT NOT NULL,
    data TEXT NOT NULL
  ) STRICT;
  CREATE INDEX reconciliation_entries_statement ON reconciliation_entries (statement_id, id);

  CREATE TABLE reconciliation_notifications (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    operator TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    data TEXT NOT NULL,
    UNIQUE (account_id, dedupe_key)
  ) STRICT;
  CREATE INDEX reconciliation_notifications_account ON reconciliation_notifications (account_id, operator, id DESC);

  CREATE TABLE reconciliation_runs (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    operator TEXT NOT NULL,
    dedupe_key TEXT,
    status TEXT NOT NULL,
    data TEXT NOT NULL
  ) STRICT;
  CREATE UNIQUE INDEX reconciliation_runs_dedupe ON reconciliation_runs (account_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
  CREATE INDEX reconciliation_runs_account ON reconciliation_runs (account_id, operator, id DESC);

  CREATE TABLE reconciliation_cases (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    operator TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    status TEXT NOT NULL,
    data TEXT NOT NULL,
    UNIQUE (account_id, dedupe_key)
  ) STRICT;
  CREATE INDEX reconciliation_cases_account ON reconciliation_cases (account_id, status, id DESC);
  CREATE INDEX reconciliation_cases_dedupe ON reconciliation_cases (account_id, dedupe_key);

  CREATE TABLE reconciliation_matches (
    run_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (run_id, position)
  ) STRICT;

  CREATE TABLE reconciliation_reports (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    operator TEXT NOT NULL,
    data TEXT NOT NULL
  ) STRICT;
  CREATE INDEX reconciliation_reports_account ON reconciliation_reports (account_id, operator, id DESC);

  CREATE TABLE reconciliation_audit (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    account_id TEXT NOT NULL,
    data TEXT NOT NULL
  ) STRICT;
  CREATE INDEX reconciliation_audit_account ON reconciliation_audit (account_id, seq);
  CREATE TRIGGER reconciliation_audit_no_update BEFORE UPDATE ON reconciliation_audit BEGIN SELECT RAISE(ABORT, 'reconciliation audit is append only'); END;
  CREATE TRIGGER reconciliation_audit_no_delete BEFORE DELETE ON reconciliation_audit BEGIN SELECT RAISE(ABORT, 'reconciliation audit is append only'); END;
  `,
];

/** Rows written by older versions lack newer fields: fill them in. */
function parse(data: string): Transaction {
  const tx = JSON.parse(data) as Partial<Transaction>;
  return {
    ...tx,
    account_id: tx.account_id ?? DEFAULT_ACCOUNT,
    payment_id: tx.payment_id ?? null,
    amount_refunded: tx.amount_refunded ?? 0,
  } as Transaction;
}
