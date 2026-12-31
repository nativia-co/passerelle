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
import { givesBack, OPEN_STATUSES, type Transaction, type TransactionStatus, type Transition } from '../domain/transaction.js';
import { DELIVERY_LEASE_MS, DELIVERY_TOO_FAR_MS, type Announcement, type Delivery, type IdempotencyClaim, type IdempotencyRecord, type SendingOutcome } from '../ports/store.js';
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

/** Default storage: everything in memory. Fine for development and tests, lost on restart. */
export class MemoryStore implements ReconciliationStore {
  private readonly txs = new Map<string, Transaction>();
  private readonly sending = new Map<string, Transaction>();
  private readonly transitions = new Map<string, Transition[]>();
  private readonly idem = new Map<string, IdempotencyRecord>();
  private readonly statements = new Map<string, ReconciliationStatement>();
  private readonly entries = new Map<string, StatementEntry>();
  private readonly notifications = new Map<string, ReconciliationNotification>();
  private readonly runs = new Map<string, ReconciliationRun>();
  private readonly cases = new Map<string, ReconciliationCase>();
  private readonly matches = new Map<string, ReconciliationMatch[]>();
  private readonly reports = new Map<string, ReconciliationReport>();
  private readonly audits: ReconciliationAuditEvent[] = [];
  private readonly deliveries = new Map<string, Delivery & { nextAt: number }>();

  async save(tx: Transaction, transition?: Transition) {
    this.txs.set(tx.id, structuredClone(tx));
    if (transition) this.append(transition);
  }
  async saveIfStatus(tx: Transaction, expected: TransactionStatus | 'sending', transition?: Transition, announce?: Announcement) {
    if (expected === 'sending' ? !this.sending.delete(tx.id) : this.txs.get(tx.id)?.status !== expected) return false;
    this.txs.set(tx.id, structuredClone(tx));
    if (transition) this.append(transition);
    if (givesBack(tx)) this.adjust(tx.payment_id, -tx.amount);
    if (announce) {
      const { eventId, type, targets } = announce;
      const nextAt = Date.now() + DELIVERY_LEASE_MS;
      for (const target of targets) this.deliveries.set(`${eventId} ${target}`, { eventId, target, transactionId: tx.id, type, attempt: 1, nextAt });
    }
    return true;
  }
  async takeDeliveries(target: string, limit: number) {
    const now = Date.now();
    const isDue = (at: number) => at <= now || (at > now + DELIVERY_TOO_FAR_MS && at !== Infinity);
    const due = [...this.deliveries.values()].filter((d) => d.target === target && isDue(d.nextAt)).sort((a, b) => a.nextAt - b.nextAt);
    return due.slice(0, limit).map((d) => {
      d.nextAt = now + DELIVERY_LEASE_MS;
      d.attempt++;
      const tx = this.txs.get(d.transactionId);
      const { nextAt: _, ...delivery } = d;
      return { delivery, tx: tx ? structuredClone(tx) : null };
    });
  }
  async endDelivery(d: Delivery, retryInMs: number | null) {
    const key = `${d.eventId} ${d.target}`;
    const waiting = this.deliveries.get(key);
    if (retryInMs === null) this.deliveries.delete(key);
    else if (waiting?.attempt === d.attempt) waiting.nextAt = Date.now() + retryInMs;
  }
  async countOtherDeliveries(targets: readonly string[]) {
    return [...this.deliveries.values()].filter((d) => d.nextAt !== Infinity && !targets.includes(d.target)).length;
  }
  async saveSending(tx: Transaction, claim?: IdempotencyClaim): Promise<SendingOutcome> {
    if (claim && this.idem.has(idemKey(tx.account_id, claim.key))) return 'key_used';
    if (tx.object === 'refund' && !this.adjust(tx.payment_id, tx.amount)) return 'amount_unavailable';
    if (claim) this.idem.set(idemKey(tx.account_id, claim.key), { fingerprint: claim.fingerprint, transactionId: tx.id });
    this.sending.set(tx.id, structuredClone(tx));
    return 'saved';
  }
  async touchSending(id: string, updatedAt: string) {
    const tx = this.sending.get(id);
    if (tx) tx.updated_at = updatedAt;
    return !!tx;
  }
  async discardSending(tx: Transaction, key?: string) {
    if (!this.sending.delete(tx.id)) return false;
    if (key !== undefined) this.idem.delete(idemKey(tx.account_id, key));
    if (tx.object === 'refund') this.adjust(tx.payment_id, -tx.amount);
    return true;
  }
  async listSending(id?: string) {
    return [...this.sending.values()].filter((t) => id === undefined || t.id === id).map((t) => structuredClone(t));
  }
  async get(id: string) {
    const tx = this.txs.get(id);
    return tx ? structuredClone(tx) : null;
  }
  async list(account: string, kind: Transaction['object'], limit: number) {
    return [...this.txs.values()]
      .filter((t) => t.account_id === account && t.object === kind)
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, limit)
      .map((t) => structuredClone(t));
  }
  async listOpen() {
    return [...this.txs.values()].filter((t) => OPEN_STATUSES.includes(t.status)).map((t) => structuredClone(t));
  }
  async listTransitions(transactionId: string) {
    return (this.transitions.get(transactionId) ?? []).map((t) => ({ ...t }));
  }
  async getIdempotency(account: string, key: string) {
    const r = this.idem.get(idemKey(account, key));
    return r ? { ...r } : null;
  }
  async listRefunds(paymentId: string) {
    return [...this.txs.values()]
      .filter((t) => t.object === 'refund' && t.payment_id === paymentId)
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .map((t) => structuredClone(t));
  }

  private adjust(paymentId: string | null, delta: number) {
    const p = this.txs.get(paymentId ?? '');
    if (!p || p.object !== 'payment' || p.status !== 'succeeded') return false;
    const next = (p.amount_refunded ?? 0) + delta;
    if (next < 0 || next > p.amount) return false;
    p.amount_refunded = next;
    return true;
  }

  // ---------------------------------------------------------------- reconciliation

  async listTransactionsForReconciliation(query: ReconciliationTransactionQuery): Promise<Transaction[]> {
    return [...this.txs.values()]
      .filter((t) => t.account_id === query.account && t.operator === query.operator)
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .map((t) => structuredClone(t));
  }

  async saveStatement(statement: ReconciliationStatement, entries: StatementEntry[]): Promise<void> {
    this.statements.set(statement.id, structuredClone(statement));
    for (const [id, existing] of this.entries) if (existing.statement_id === statement.id) this.entries.delete(id);
    for (const entry of entries) this.entries.set(entry.id, structuredClone(entry));
  }

  async findStatementByDigest(account: string, sha256: string): Promise<ReconciliationStatement | null> {
    const found = [...this.statements.values()].find((s) => s.account_id === account && s.sha256 === sha256);
    return found ? structuredClone(found) : null;
  }

  async getStatement(account: string, id: string): Promise<ReconciliationStatement | null> {
    const s = this.statements.get(id);
    return s && s.account_id === account ? structuredClone(s) : null;
  }

  async listStatements(account: string, filter: ReconciliationStatementFilter = {}): Promise<ReconciliationStatement[]> {
    return [...this.statements.values()]
      .filter((s) => s.account_id === account && (!filter.operator || s.operator === filter.operator))
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, filter.limit)
      .map((s) => structuredClone(s));
  }

  async listStatementEntries(statementId: string): Promise<StatementEntry[]> {
    return [...this.entries.values()]
      .filter((e) => e.statement_id === statementId)
      .sort((a, b) => a.line - b.line || a.id.localeCompare(b.id))
      .map((e) => structuredClone(e));
  }

  async getStatementEntry(id: string): Promise<StatementEntry | null> {
    const e = this.entries.get(id);
    return e ? structuredClone(e) : null;
  }

  async saveNotification(notification: ReconciliationNotification): Promise<boolean> {
    if (this.notifications.has(notification.id)) return false;
    for (const n of this.notifications.values())
      if (n.account_id === notification.account_id && n.dedupe_key === notification.dedupe_key) return false;
    this.notifications.set(notification.id, structuredClone(notification));
    return true;
  }

  async getNotification(account: string, id: string): Promise<ReconciliationNotification | null> {
    const n = this.notifications.get(id);
    return n && n.account_id === account ? structuredClone(n) : null;
  }

  async getNotificationByDedupe(account: string, dedupeKey: string): Promise<ReconciliationNotification | null> {
    const found = [...this.notifications.values()].find((n) => n.account_id === account && n.dedupe_key === dedupeKey);
    return found ? structuredClone(found) : null;
  }

  async listNotifications(account: string, filter: ReconciliationNotificationFilter = {}): Promise<ReconciliationNotification[]> {
    return [...this.notifications.values()]
      .filter((n) => n.account_id === account && (!filter.operator || n.operator === filter.operator))
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, filter.limit)
      .map((n) => structuredClone(n));
  }

  async claimRun(run: ReconciliationRun, now: Date, leaseMs: number): Promise<ClaimRunResult> {
    if (run.dedupe_key) {
      const existing = [...this.runs.values()].find(
        (r) => r.account_id === run.account_id && r.dedupe_key === run.dedupe_key,
      );
      if (existing) {
        if (existing.status === 'completed') return { claimed: false, run: structuredClone(existing) };
        const nowMs = now.getTime();
        if (existing.attempts >= existing.max_attempts) return { claimed: false, run: structuredClone(existing) };
        if (existing.status === 'running' && existing.lease_expires_at && Date.parse(existing.lease_expires_at) > nowMs)
          return { claimed: false, run: structuredClone(existing) };
        if (existing.status === 'failed' && existing.next_attempt_at && Date.parse(existing.next_attempt_at) > nowMs)
          return { claimed: false, run: structuredClone(existing) };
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
        this.runs.set(next.id, structuredClone(next));
        return { claimed: true, run: structuredClone(next) };
      }
    }
    this.runs.set(run.id, structuredClone(run));
    return { claimed: true, run: structuredClone(run) };
  }

  async saveRun(run: ReconciliationRun): Promise<void> {
    this.runs.set(run.id, structuredClone(run));
  }

  async getRun(account: string, id: string): Promise<ReconciliationRun | null> {
    const r = this.runs.get(id);
    return r && r.account_id === account ? structuredClone(r) : null;
  }

  async listRuns(account: string, filter: ReconciliationRunFilter = {}): Promise<ReconciliationRun[]> {
    return [...this.runs.values()]
      .filter(
        (r) =>
          r.account_id === account &&
          (!filter.operator || r.operator === filter.operator) &&
          (!filter.status || r.status === filter.status),
      )
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, filter.limit)
      .map((r) => structuredClone(r));
  }

  async insertCase(c: ReconciliationCase, audit?: ReconciliationAuditEvent): Promise<boolean> {
    if (this.cases.has(c.id)) return false;
    for (const existing of this.cases.values())
      if (existing.account_id === c.account_id && existing.dedupe_key === c.dedupe_key) return false;
    this.cases.set(c.id, structuredClone(c));
    if (audit) this.audits.push(structuredClone(audit));
    return true;
  }

  async getCase(account: string, id: string): Promise<ReconciliationCase | null> {
    const c = this.cases.get(id);
    return c && c.account_id === account ? structuredClone(c) : null;
  }

  async getCaseByDedupe(account: string, dedupeKey: string): Promise<ReconciliationCase | null> {
    const found = [...this.cases.values()].find((c) => c.account_id === account && c.dedupe_key === dedupeKey);
    return found ? structuredClone(found) : null;
  }

  async saveCase(c: ReconciliationCase): Promise<void> {
    this.cases.set(c.id, structuredClone(c));
  }

  async listCases(account: string, filter: ReconciliationCaseFilter = {}): Promise<ReconciliationCase[]> {
    return [...this.cases.values()]
      .filter(
        (c) =>
          c.account_id === account &&
          (!filter.operator || c.operator === filter.operator) &&
          (!filter.status || c.status === filter.status) &&
          (!filter.severity || c.severity === filter.severity) &&
          (!filter.type || c.type === filter.type),
      )
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, filter.limit)
      .map((c) => structuredClone(c));
  }

  async saveMatches(runId: string, matches: ReconciliationMatch[]): Promise<void> {
    this.matches.set(runId, structuredClone(matches));
  }

  async listMatches(runId: string): Promise<ReconciliationMatch[]> {
    return structuredClone(this.matches.get(runId) ?? []);
  }

  async saveReport(report: ReconciliationReport): Promise<void> {
    this.reports.set(report.id, structuredClone(report));
  }

  async getReport(account: string, id: string): Promise<ReconciliationReport | null> {
    const r = this.reports.get(id);
    return r && r.account_id === account ? structuredClone(r) : null;
  }

  async listReports(account: string, filter: ReconciliationReportFilter = {}): Promise<ReconciliationReport[]> {
    return [...this.reports.values()]
      .filter((r) => r.account_id === account && (!filter.operator || r.operator === filter.operator))
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, filter.limit)
      .map((r) => structuredClone(r));
  }

  async appendAudit(event: ReconciliationAuditEvent): Promise<void> {
    this.audits.push(structuredClone(event));
  }

  async listAudit(account: string, filter: ReconciliationAuditFilter = {}): Promise<ReconciliationAuditEvent[]> {
    const list = this.audits.filter(
      (a) =>
        a.account_id === account &&
        (!filter.case_id || a.case_id === filter.case_id) &&
        (!filter.run_id || a.run_id === filter.run_id) &&
        (!filter.transaction_id || a.transaction_id === filter.transaction_id),
    );
    return (filter.limit ? list.slice(-filter.limit) : list).map((a) => structuredClone(a));
  }

  async commitCase(commit: ReconciliationCommit): Promise<boolean> {
    const existing = this.cases.get(commit.case.id);
    if (!existing || existing.account_id !== commit.case.account_id) return false;
    if (existing.revision !== commit.expected_revision) return false;

    let payment: Transaction | null = null;
    const txc = commit.transaction;
    if (txc) {
      const current = this.txs.get(txc.next.id);
      if (!current || current.status !== txc.expected_status) return false;
      if (txc.refund_adjustment) {
        const p = this.txs.get(txc.refund_adjustment.payment_id);
        if (p?.object !== 'payment' || p.status !== 'succeeded') return false;
        const nextRefunded = (p.amount_refunded ?? 0) + txc.refund_adjustment.delta;
        if (nextRefunded < 0 || nextRefunded > p.amount) return false;
        payment = p;
      }
    }

    this.cases.set(commit.case.id, structuredClone(commit.case));
    if (txc) {
      this.txs.set(txc.next.id, structuredClone(txc.next));
      this.append(txc.transition);
      if (txc.announce) {
        const { eventId, type, targets } = txc.announce;
        const nextAt = Date.now() + DELIVERY_LEASE_MS;
        for (const target of targets)
          this.deliveries.set(`${eventId} ${target}`, { eventId, target, transactionId: txc.next.id, type, attempt: 1, nextAt });
      }
      if (payment && txc.refund_adjustment)
        payment.amount_refunded = (payment.amount_refunded ?? 0) + txc.refund_adjustment.delta;
    }
    if (commit.audit) this.audits.push(structuredClone(commit.audit));
    return true;
  }

  private append(t: Transition) {
    const list = this.transitions.get(t.transaction_id) ?? [];
    list.push({ ...t });
    this.transitions.set(t.transaction_id, list);
  }
}

/** A JSON pair cannot collide, whatever characters the account or the key contain. */
const idemKey = (account: string, key: string) => JSON.stringify([account, key]);
