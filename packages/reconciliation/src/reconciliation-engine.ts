import {
  ApiError,
  caseRequiresAction,
  DEFAULT_ACCOUNT,
  emptyReconciliationSummary,
  FINAL_STATUSES,
  isCurrency,
  newId,
  OPERATORS,
  OPEN_STATUSES,
  RECONCILIATION_CASE_STATUSES,
  RECONCILIATION_CASE_TYPES,
  RECONCILIATION_SEVERITIES,
  RECONCILIATION_SEVERITY_RANK,
  silentLogger,
  type Announcement,
  type Currency,
  type EventPublisher,
  type EventType,
  type Logger,
  type Operator,
  type PasserelleEvent,
  type ReconciliationAuditEvent,
  type ReconciliationCase,
  type ReconciliationCaseFilter,
  type ReconciliationCaseStatus,
  type ReconciliationCaseType,
  type ReconciliationMatch,
  type ReconciliationNotification,
  type ReconciliationNotificationInput,
  type ReconciliationReport,
  type ReconciliationReportStatement,
  type ReconciliationResolution,
  type ReconciliationRun,
  type ReconciliationRunStatus,
  type ReconciliationRunTrigger,
  type ReconciliationSeverity,
  type ReconciliationStatement,
  type ReconciliationStatementWithEntries,
  type ReconciliationStore,
  type ReconciliationSummary,
  type ResolveCaseInput,
  type StatementEntry,
  type StatementEntryInput,
  type Transaction,
  type TransactionKind,
  type TransactionStatus,
  type Transition,
} from '@nativia/passerelle-core';
import { digestOf } from './canonical.js';
import { matchReconciliation, type FindingDraft } from './matcher.js';
import { buildReconciliationReport, verifyReconciliationReport } from './report.js';
import {
  isStatementFormat,
  listStatementFormats,
  normalizeStatementEntry,
  parseStatement,
  StatementFormatError,
  type StatementFormatInfo,
} from './statement-formats.js';

export interface ReconciliationEngineOptions {
  store: ReconciliationStore;
  logger?: Logger;
  /** Injected clock, for tests and deterministic reports. */
  now?: () => Date;
  /** Largest accepted difference between internal created_at and statement occurred_at. Default 24h. */
  dateToleranceMs?: number;
  /** Apply safe status corrections automatically. Default true. */
  autoResolve?: boolean;
  /** Refuse statements larger than this many entries. Default 20 000. */
  maxStatementEntries?: number;
  /** Delay before a failed scheduled run may be retried. Default 60s. */
  retryDelayMs?: number;
  /** Called for new/reopened critical or high cases that still need a person. */
  onAlert?: (c: ReconciliationCase) => void;
  /** Where status changes made by reconciliation go, like the main engine's publishers. */
  publishers?: EventPublisher[];
  onEvent?: (event: PasserelleEvent) => void;
}

export interface ImportStatementInput {
  operator: Operator;
  format?: string;
  file_name?: string | null;
  period_start: string;
  period_end: string;
  /** Raw statement text (CSV or JSON) parsed by the chosen format adapter. */
  content?: string;
  /** Already normalized entries (minor units). Mutually exclusive with `content`. */
  entries?: unknown[];
  metadata?: Record<string, string>;
  imported_by?: string;
  timezone?: string;
  default_currency?: Currency;
  amount_unit?: 'major' | 'minor';
}

export interface ImportStatementResult {
  statement: ReconciliationStatement;
  entries: StatementEntry[];
  replayed: boolean;
}

export interface NotificationIngestResult {
  notification: ReconciliationNotification;
  replayed: boolean;
}

export interface ReconcileInput {
  account?: string;
  operator: Operator;
  period_start: string;
  period_end: string;
  /** Restrict to these statements. Otherwise every statement overlapping the period is used. */
  statement_ids?: string[];
  trigger?: ReconciliationRunTrigger;
  /** Non-null: one run per account + key. A completed run is never executed again. */
  dedupe_key?: string | null;
  max_attempts?: number;
  lease_ms?: number;
  actor?: string;
  /** Override the engine-wide automatic resolution policy for this run. */
  auto_resolve?: boolean;
}

export interface ReconcileResult {
  run: ReconciliationRun;
  report: ReconciliationReport | null;
  /** false when an earlier completed run with the same dedupe key was returned as is. */
  claimed: boolean;
}

export interface CaseActionInput {
  actor?: string;
  note?: string;
}

export interface ListCasesOptions {
  operator?: Operator;
  status?: ReconciliationCaseStatus;
  severity?: ReconciliationSeverity;
  type?: ReconciliationCaseType;
  limit?: number;
}

const DEFAULT_LEASE_MS = 5 * 60_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const MAX_STATEMENT_ENTRIES = 20_000;
const MAX_NOTE_LENGTH = 4000;
const MAX_ACTOR_LENGTH = 200;

/**
 * Application service of reconciliation. It imports official statements, compares them with the
 * transaction store and the received payment notifications, opens one case per discrepancy,
 * applies the resolutions that are safe without a person, and seals a verifiable report.
 *
 * Every state change writes an immutable audit event. A resolution that moves a transaction uses
 * `ReconciliationStore.commitCase`: case status, transaction, transition, refund cache and audit
 * land in the same atomic step, so a crash cannot leave a resolved case without its fix.
 */
export class ReconciliationEngine {
  readonly store: ReconciliationStore;
  private readonly log: Logger;
  /** Webhook endpoints that must survive a crash: their deliveries are queued with the status change. */
  private readonly targets: readonly string[];

  constructor(private readonly options: ReconciliationEngineOptions) {
    this.store = options.store;
    this.log = options.logger ?? silentLogger;
    this.targets = [...new Set((options.publishers ?? []).flatMap((p) => p.targets ?? []))];
    for (const p of options.publishers ?? []) p.start?.(this.store, this.targets);
  }

  private get tolerance(): number {
    return this.options.dateToleranceMs ?? 86_400_000;
  }

  private now(): Date {
    return this.options.now ? this.options.now() : new Date();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  // -------------------------------------------------------------------------------------------
  // Statements and notifications

  listFormats(): StatementFormatInfo[] {
    return listStatementFormats();
  }

  async importStatement(account: string, input: ImportStatementInput): Promise<ImportStatementResult> {
    if (!input || typeof input !== 'object') throw new ApiError(400, 'invalid_request', 'Body must be a JSON object');
    const operator = requireOperator(input.operator, 'operator');
    const start = requirePeriod(input.period_start, 'period_start');
    const end = requirePeriod(input.period_end, 'period_end');
    if (start.ms >= end.ms) throw new ApiError(400, 'invalid_request', 'period_start must be before period_end', 'period_start');
    if ((input.content === undefined) === (input.entries === undefined))
      throw new ApiError(400, 'invalid_request', 'Send either `content` (raw statement) or `entries` (normalized entries)');
    if (input.entries !== undefined && !Array.isArray(input.entries))
      throw new ApiError(400, 'invalid_request', 'entries must be an array', 'entries');
    if (input.entries !== undefined && input.content !== undefined)
      throw new ApiError(400, 'invalid_request', 'Send either content or entries, not both');

    let format: string;
    let drafts: StatementEntryInput[];
    try {
      if (input.entries !== undefined) {
        format = 'normalized_json';
        drafts = input.entries.map((entry, index) => normalizeStatementEntry(entry, index + 1));
      } else {
        format = input.format ?? sniffFormat(input.content!);
        if (!isStatementFormat(format)) throw new StatementFormatError(`Unknown statement format "${format}". See GET /v1/reconciliation/formats.`);
        if (format === 'normalized_json')
          throw new StatementFormatError('normalized_json takes `entries`, not raw `content`.');
        drafts = parseStatement(format, input.content!, {
          ...(input.timezone ? { timezone: input.timezone } : {}),
          ...(input.default_currency ? { defaultCurrency: input.default_currency } : {}),
          ...(input.amount_unit ? { amountUnit: input.amount_unit } : {}),
        });
      }
    } catch (err) {
      if (err instanceof StatementFormatError) throw new ApiError(400, 'invalid_request', err.message, err.field ?? 'content');
      throw err;
    }

    const max = this.options.maxStatementEntries ?? MAX_STATEMENT_ENTRIES;
    if (drafts.length > max)
      throw new ApiError(400, 'invalid_request', `Statement has ${drafts.length} entries; the limit is ${max}`, 'content');

    const metadata = validateMetadata(input.metadata);
    const periodStart = new Date(start.ms).toISOString();
    const periodEnd = new Date(end.ms).toISOString();
    const digest = digestOf({
      operator,
      format,
      period_start: periodStart,
      period_end: periodEnd,
      entries: drafts.map((d) => ({
        kind: d.kind ?? 'payment',
        status: d.status,
        amount: d.amount,
        currency: d.currency,
        occurred_at: d.occurred_at,
        operator_reference: d.operator_reference ?? null,
        reference: d.reference ?? null,
        payment_reference: d.payment_reference ?? null,
        phone: d.phone ?? null,
        fee: d.fee ?? null,
        line: d.line ?? null,
        raw: d.raw ?? {},
      })),
    });

    const existing = await this.store.findStatementByDigest(account, digest);
    if (existing) {
      return { statement: existing, entries: await this.store.listStatementEntries(existing.id), replayed: true };
    }

    const nowIso = this.nowIso();
    const statement: ReconciliationStatement = {
      id: newId('stm'),
      object: 'reconciliation_statement',
      account_id: account,
      operator,
      format,
      file_name: input.file_name ?? null,
      period_start: periodStart,
      period_end: periodEnd,
      imported_at: nowIso,
      imported_by: input.imported_by ?? 'api',
      sha256: digest,
      entry_count: drafts.length,
      metadata,
    };
    const entries: StatementEntry[] = drafts.map((d, index) => ({
      id: newId('ste'),
      object: 'reconciliation_entry',
      statement_id: statement.id,
      account_id: account,
      operator,
      kind: d.kind ?? 'payment',
      status: d.status,
      amount: d.amount,
      currency: d.currency,
      occurred_at: d.occurred_at,
      operator_reference: d.operator_reference ?? null,
      reference: d.reference ?? null,
      payment_reference: d.payment_reference ?? null,
      phone: d.phone ?? null,
      fee: d.fee ?? null,
      line: d.line ?? index + 1,
      raw: d.raw ?? {},
    }));
    await this.store.saveStatement(statement, entries);
    await this.store.appendAudit(
      audit(nowIso, account, operator, statement.imported_by, 'statement.imported', `Imported ${entries.length} statement entries for ${operator} (${format})`, {
        statement_id: statement.id,
        details: {
          format,
          file_name: statement.file_name,
          period_start: periodStart,
          period_end: periodEnd,
          sha256: digest,
          entry_count: entries.length,
        },
      }),
    );
    this.log.info(`reconciliation statement ${statement.id} imported: ${entries.length} ${operator} entries`);
    return { statement, entries, replayed: false };
  }

  listStatements(account: string, filter: { operator?: Operator; limit?: number } = {}): Promise<ReconciliationStatement[]> {
    if (filter.operator !== undefined) requireOperator(filter.operator, 'operator');
    return this.store.listStatements(account, { ...(filter.operator ? { operator: filter.operator } : {}), limit: clampLimit(filter.limit, 50) });
  }

  async getStatement(account: string, id: string): Promise<ReconciliationStatementWithEntries> {
    const statement = await this.store.getStatement(account, id);
    if (!statement) throw new ApiError(404, 'not_found', `No reconciliation statement with id ${id}`);
    return { ...statement, entries: await this.store.listStatementEntries(id) };
  }

  async ingestNotification(account: string, input: ReconciliationNotificationInput): Promise<NotificationIngestResult> {
    if (!input || typeof input !== 'object') throw new ApiError(400, 'invalid_request', 'Body must be a JSON object');
    const operator = requireOperator(input.operator, 'operator');
    const amount = input.amount;
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0)
      throw new ApiError(400, 'invalid_request', 'amount must be a positive integer in the smallest currency unit', 'amount');
    if (typeof input.currency !== 'string' || !isCurrency(input.currency))
      throw new ApiError(400, 'invalid_request', 'currency must be an ISO 4217 code such as XAF', 'currency');
    if (!['pending', 'unconfirmed', 'succeeded', 'failed', 'expired'].includes(input.status))
      throw new ApiError(400, 'invalid_request', 'status is not a transaction status', 'status');
    const kind: TransactionKind = input.kind ?? 'payment';
    if (!['payment', 'payout', 'refund'].includes(kind)) throw new ApiError(400, 'invalid_request', 'kind is not a transaction kind', 'kind');
    const receivedAt = input.received_at === undefined ? this.now() : parseIso(input.received_at, 'received_at');
    const occurred = input.occurred_at === undefined ? receivedAt : parseIso(input.occurred_at, 'occurred_at');
    const source = optionalActor(input.source ?? 'api');
    const eventId = optionalText(input.event_id);
    const externalReference = optionalText(input.external_reference);
    const reference = optionalText(input.reference);
    const paymentReference = optionalText(input.payment_reference);
    const phone = optionalText(input.phone);
    const raw = isRecord(input.raw) ? input.raw : {};
    const received_at = receivedAt.toISOString();
    const occurred_at = occurred.toISOString();
    const dedupe_key = eventId
      ? `event:${source}:${eventId}`
      : digestOf({
          operator,
          kind,
          status: input.status,
          amount,
          currency: input.currency,
          external_reference: externalReference,
          reference,
          payment_reference: paymentReference,
          occurred_at,
        });
    const notification: ReconciliationNotification = {
      id: newId('ntf'),
      object: 'reconciliation_notification',
      account_id: account,
      operator,
      kind,
      status: input.status,
      amount,
      currency: input.currency,
      external_reference: externalReference,
      reference,
      payment_reference: paymentReference,
      phone,
      occurred_at,
      received_at,
      source,
      event_id: eventId,
      dedupe_key,
      raw,
    };
    const saved = await this.store.saveNotification(notification);
    if (!saved) {
      const existing = await this.store.getNotificationByDedupe(account, dedupe_key);
      if (existing) return { notification: existing, replayed: true };
      throw new Error('Notification dedupe conflict without an existing notification');
    }
    await this.store.appendAudit(
      audit(this.nowIso(), account, operator, source, 'notification.ingested', `Ingested ${input.status} ${kind} notification of ${amount} ${input.currency}`, {
        transaction_id: null,
        details: { notification_id: notification.id, external_reference: externalReference, event_id: eventId, occurred_at },
      }),
    );
    return { notification, replayed: false };
  }

  listNotifications(
    account: string,
    filter: { operator?: Operator; limit?: number } = {},
  ): Promise<ReconciliationNotification[]> {
    if (filter.operator !== undefined) requireOperator(filter.operator, 'operator');
    return this.store.listNotifications(account, { ...(filter.operator ? { operator: filter.operator } : {}), limit: clampLimit(filter.limit, 100) });
  }

  // -------------------------------------------------------------------------------------------
  // Runs

  async reconcile(input: ReconcileInput): Promise<ReconcileResult> {
    if (!input || typeof input !== 'object') throw new ApiError(400, 'invalid_request', 'Body must be a JSON object');
    const account = input.account ?? DEFAULT_ACCOUNT;
    const operator = requireOperator(input.operator, 'operator');
    const start = requirePeriod(input.period_start, 'period_start');
    const end = requirePeriod(input.period_end, 'period_end');
    if (start.ms >= end.ms) throw new ApiError(400, 'invalid_request', 'period_start must be before period_end', 'period_start');
    if (input.auto_resolve !== undefined && typeof input.auto_resolve !== 'boolean')
      throw new ApiError(400, 'invalid_request', 'auto_resolve must be a boolean', 'auto_resolve');
    if (input.statement_ids !== undefined) {
      if (!Array.isArray(input.statement_ids) || input.statement_ids.length === 0 || input.statement_ids.some((id) => typeof id !== 'string' || id.length === 0))
        throw new ApiError(400, 'invalid_request', 'statement_ids must be a non-empty array of statement ids', 'statement_ids');
    }
    const selected = await this.selectStatements(account, operator, start.ms, end.ms, input.statement_ids);
    if (selected.length === 0)
      throw new ApiError(
        400,
        'invalid_request',
        `No ${operator} statement overlaps this period. Import an official statement first.`,
        'period_start',
      );

    const trigger: ReconciliationRunTrigger = input.trigger ?? (input.dedupe_key ? 'scheduled' : 'manual');
    const now = this.now();
    const nowIso = now.toISOString();
    const leaseMs = clampInt(input.lease_ms ?? DEFAULT_LEASE_MS, 1, 86_400_000);
    const maxAttempts = clampInt(input.max_attempts ?? DEFAULT_MAX_ATTEMPTS, 1, 20);
    const run: ReconciliationRun = {
      id: newId('run'),
      object: 'reconciliation_run',
      account_id: account,
      operator,
      period_start: new Date(start.ms).toISOString(),
      period_end: new Date(end.ms).toISOString(),
      status: 'running',
      trigger,
      dedupe_key: input.dedupe_key ?? null,
      attempts: 1,
      max_attempts: maxAttempts,
      created_at: nowIso,
      started_at: nowIso,
      finished_at: null,
      lease_expires_at: new Date(now.getTime() + leaseMs).toISOString(),
      next_attempt_at: null,
      statement_ids: selected.map((s) => s.id),
      case_ids: [],
      report_id: null,
      report_hash: null,
      error: null,
      stats: emptyReconciliationSummary(),
      updated_at: nowIso,
    };
    const claim = await this.store.claimRun(run, now, leaseMs);
    if (!claim.claimed) {
      const report = claim.run.report_id ? await this.store.getReport(account, claim.run.report_id) : null;
      return { run: claim.run, report, claimed: false };
    }
    let current = claim.run;
    const actor = input.actor ? optionalActor(input.actor) : trigger === 'manual' ? 'api' : 'system:scheduler';
    await this.store.appendAudit(
      audit(this.nowIso(), account, operator, actor, 'run.started', `Reconciliation run started for ${operator} (${current.period_start} → ${current.period_end})`, {
        run_id: current.id,
        details: { attempt: current.attempts, trigger: current.trigger, period_start: current.period_start, period_end: current.period_end },
      }),
    );

    try {
      const statements = await this.loadStatements(account, operator, current.statement_ids);
      const entries = (await Promise.all(statements.map((s) => this.store.listStatementEntries(s.id)))).flat();
      const allTransactions = await this.store.listTransactionsForReconciliation({ account, operator });
      const notifications = (await this.store.listNotifications(account, { operator })).filter((n) =>
        inNotificationWindow(n, start.ms, end.ms, this.tolerance),
      );
      const inPeriodTransactions = allTransactions.filter((tx) => {
        const ms = Date.parse(tx.created_at);
        return ms >= start.ms && ms < end.ms;
      });
      const outcome = matchReconciliation({
        transactions: allTransactions,
        entries,
        notifications,
        dateToleranceMs: this.tolerance,
        periodStartMs: start.ms,
        periodEndMs: end.ms,
      });
      const at = this.nowIso();
      const matches: ReconciliationMatch[] = outcome.matches.map((m) => ({
        id: newId('mch'),
        object: 'reconciliation_match',
        run_id: current.id,
        account_id: account,
        operator,
        transaction_id: m.transaction.id,
        entry_id: m.entry.id,
        tier: m.tier,
        score: m.score,
        proof: m.proof,
        evidence: m.evidence,
        notification_ids: m.notification_ids,
        date_delta_ms: m.date_delta_ms,
        amount_delta: m.amount_delta,
        amount: m.transaction.amount,
        currency: m.transaction.currency,
        matched_at: at,
      }));
      await this.store.saveMatches(current.id, matches);

      const caseIds = new Set<string>();
      const alertCandidateIds = new Set<string>();
      const pendingAuto: { case_id: string; target: TransactionStatus }[] = [];
      for (const finding of outcome.findings) {
        const recorded = await this.recordFinding(account, operator, current.id, finding, at, alertCandidateIds);
        caseIds.add(recorded.id);
        if (finding.auto_target_status && (input.auto_resolve ?? this.options.autoResolve ?? true))
          pendingAuto.push({ case_id: recorded.id, target: finding.auto_target_status });
      }

      for (const pending of pendingAuto) await this.tryAutoResolve(account, operator, current.id, pending.case_id, pending.target, at);

      const finalCases = (await Promise.all([...caseIds].map((id) => this.store.getCase(account, id)))).filter(
        (c): c is ReconciliationCase => c !== null,
      );
      const alertCases: ReconciliationCase[] = [];
      for (const c of finalCases) {
        if (!alertCandidateIds.has(c.id) || !caseRequiresAction(c)) continue;
        await this.store.appendAudit(
          audit(at, account, operator, 'system:reconciliation', 'case.alerted', `Alert: ${c.severity} ${c.type} — ${c.summary}`, {
            case_id: c.id,
            run_id: current.id,
            transaction_id: c.transaction_id,
            details: { severity: c.severity, type: c.type, dedupe_key: c.dedupe_key },
          }),
        );
        alertCases.push(c);
      }
      const summary = summarize({
        statements,
        entries,
        inPeriodTransactions,
        notifications,
        matches,
        cases: finalCases,
      });
      const completedAt = this.nowIso();
      await this.store.appendAudit(
        audit(completedAt, account, operator, 'system:reconciliation', 'run.completed', `Run completed: ${summary.match_count} matches, ${summary.discrepancy_count} discrepancies, ${summary.requires_action_count} requiring action`, {
          run_id: current.id,
          details: summary as unknown as Record<string, unknown>,
        }),
      );
      const auditTrail = await this.store.listAudit(account, { run_id: current.id });
      const completedRun: ReconciliationRun = {
        ...current,
        case_ids: [...caseIds],
        stats: summary,
        updated_at: completedAt,
      };
      const report = buildReconciliationReport({
        run: completedRun,
        statements: statements.map(reportStatement),
        matches,
        cases: finalCases,
        auditTrail,
        summary,
        generatedAt: completedAt,
      });
      await this.store.saveReport(report);
      current = {
        ...completedRun,
        status: 'completed',
        finished_at: completedAt,
        lease_expires_at: null,
        next_attempt_at: null,
        error: null,
        report_id: report.id,
        report_hash: report.integrity.digest,
      };
      await this.store.saveRun(current);
      for (const c of alertCases) {
        try {
          this.options.onAlert?.(c);
        } catch (err) {
          this.log.warn(`reconciliation alert callback failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      this.log.info(`reconciliation run ${current.id} completed: ${summary.match_count} matches, ${summary.discrepancy_count} cases`);
      return { run: current, report, claimed: true };
    } catch (err) {
      const at = this.nowIso();
      const message = err instanceof Error ? err.message : String(err);
      const exhausted = current.attempts >= current.max_attempts;
      const failedRun: ReconciliationRun = {
        ...current,
        status: 'failed',
        finished_at: at,
        lease_expires_at: null,
        next_attempt_at: exhausted ? null : new Date(this.now().getTime() + (this.options.retryDelayMs ?? 60_000)).toISOString(),
        error: message,
        updated_at: at,
      };
      try {
        await this.store.saveRun(failedRun);
        await this.store.appendAudit(
          audit(at, account, operator, 'system:reconciliation', 'run.failed', `Run failed on attempt ${failedRun.attempts}/${failedRun.max_attempts}: ${message}`, {
            run_id: current.id,
            details: { error: message, attempt: failedRun.attempts, max_attempts: failedRun.max_attempts, retry_at: failedRun.next_attempt_at },
          }),
        );
      } catch (persistErr) {
        this.log.error(`could not persist failed reconciliation run ${current.id}: ${persistErr instanceof Error ? persistErr.message : String(persistErr)}`);
      }
      this.log.warn(`reconciliation run ${current.id} failed: ${message}`);
      return { run: failedRun, report: null, claimed: true };
    }
  }

  async listRuns(account: string, filter: { operator?: Operator; status?: ReconciliationRunStatus; limit?: number } = {}): Promise<ReconciliationRun[]> {
    if (filter.operator !== undefined) requireOperator(filter.operator, 'operator');
    if (filter.status !== undefined && !['running', 'completed', 'failed'].includes(filter.status))
      throw new ApiError(400, 'invalid_request', 'status must be running, completed or failed', 'status');
    const limit = clampLimit(filter.limit, 50);
    return this.store.listRuns(account, {
      ...(filter.operator ? { operator: filter.operator } : {}),
      ...(filter.status ? { status: filter.status } : {}),
      limit,
    });
  }

  async getRun(account: string, id: string): Promise<ReconciliationRun> {
    const run = await this.store.getRun(account, id);
    if (!run) throw new ApiError(404, 'not_found', `No reconciliation run with id ${id}`);
    return run;
  }

  // -------------------------------------------------------------------------------------------
  // Cases and reports

  listCases(account: string, filter: ListCasesOptions = {}): Promise<ReconciliationCase[]> {
    if (filter.operator !== undefined) requireOperator(filter.operator, 'operator');
    if (filter.status !== undefined && !RECONCILIATION_CASE_STATUSES.includes(filter.status))
      throw new ApiError(400, 'invalid_request', `status must be one of ${RECONCILIATION_CASE_STATUSES.join(', ')}`, 'status');
    if (filter.severity !== undefined && !RECONCILIATION_SEVERITIES.includes(filter.severity))
      throw new ApiError(400, 'invalid_request', `severity must be one of ${RECONCILIATION_SEVERITIES.join(', ')}`, 'severity');
    if (filter.type !== undefined && !RECONCILIATION_CASE_TYPES.includes(filter.type))
      throw new ApiError(400, 'invalid_request', 'Unknown case type', 'type');
    const storeFilter: ReconciliationCaseFilter = {
      ...(filter.operator ? { operator: filter.operator } : {}),
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.severity ? { severity: filter.severity } : {}),
      ...(filter.type ? { type: filter.type } : {}),
      limit: clampLimit(filter.limit, 100),
    };
    return this.store.listCases(account, storeFilter);
  }

  async getCase(account: string, id: string): Promise<ReconciliationCase> {
    const c = await this.store.getCase(account, id);
    if (!c) throw new ApiError(404, 'not_found', `No reconciliation case with id ${id}`);
    return c;
  }

  async listCaseAudit(account: string, caseId: string): Promise<ReconciliationAuditEvent[]> {
    await this.getCase(account, caseId);
    return this.store.listAudit(account, { case_id: caseId });
  }

  async listRunCases(account: string, runId: string): Promise<ReconciliationCase[]> {
    const run = await this.getRun(account, runId);
    const cases = await Promise.all(run.case_ids.map((id) => this.store.getCase(account, id)));
    return cases.filter((c): c is ReconciliationCase => c !== null);
  }

  async listRunMatches(account: string, runId: string): Promise<ReconciliationMatch[]> {
    await this.getRun(account, runId);
    return this.store.listMatches(runId);
  }

  async listRunAudit(account: string, runId: string): Promise<ReconciliationAuditEvent[]> {
    await this.getRun(account, runId);
    return this.store.listAudit(account, { run_id: runId });
  }

  /** Open or in-review critical/high cases, most severe first. These are the alerts to page on. */
  async listAlerts(account: string, filter: { operator?: Operator; limit?: number } = {}): Promise<ReconciliationCase[]> {
    if (filter.operator !== undefined) requireOperator(filter.operator, 'operator');
    const cases = await this.store.listCases(account, {
      ...(filter.operator ? { operator: filter.operator } : {}),
      limit: 10_000,
    });
    return cases
      .filter(caseRequiresAction)
      .sort(
        (a, b) =>
          RECONCILIATION_SEVERITY_RANK[b.severity] - RECONCILIATION_SEVERITY_RANK[a.severity] ||
          b.last_seen_at.localeCompare(a.last_seen_at) ||
          b.id.localeCompare(a.id),
      )
      .slice(0, clampLimit(filter.limit, 100));
  }

  async acknowledgeCase(account: string, id: string, input: CaseActionInput = {}): Promise<ReconciliationCase> {
    const c = await this.getCase(account, id);
    if (c.status === 'resolved' || c.status === 'dismissed')
      throw new ApiError(400, 'invalid_request', `This case is already ${c.status}`);
    if (c.status === 'in_review') return c;
    const at = this.nowIso();
    const actor = optionalActor(input.actor);
    const note = optionalNote(input.note);
    const next: ReconciliationCase = {
      ...c,
      status: 'in_review',
      revision: c.revision + 1,
      updated_at: at,
    };
    const ok = await this.store.commitCase({
      case: next,
      expected_revision: c.revision,
      audit: audit(at, account, c.operator, actor, 'case.acknowledged', `Case taken in review: ${c.type}`, {
        case_id: c.id,
        transaction_id: c.transaction_id,
        details: { note, previous_status: c.status },
      }),
    });
    if (!ok) throw new ApiError(409, 'invalid_request', 'This case changed while it was being acknowledged. Reload and retry.');
    return next;
  }

  async resolveCase(account: string, id: string, input: ResolveCaseInput = {}): Promise<ReconciliationCase> {
    const c = await this.getCase(account, id);
    if (c.status === 'resolved' || c.status === 'dismissed')
      throw new ApiError(400, 'invalid_request', `This case is already ${c.status}`);
    const at = this.nowIso();
    const actor = optionalActor(input.actor);
    const note = optionalNote(input.note ?? '');
    const apply = input.apply ?? 'none';
    if (apply !== 'none' && apply !== 'operator_status')
      throw new ApiError(400, 'invalid_request', 'apply must be "none" or "operator_status"', 'apply');

    let tx: Transaction | null = null;
    let nextTx: Transaction | null = null;
    let transition: Transition | null = null;
    let refundAdjustment: { payment_id: string; delta: number } | undefined;
    if (apply === 'operator_status') {
      if (!c.transaction_id || !c.observed_status)
        throw new ApiError(400, 'invalid_request', 'This case has no transaction and observed operator status to apply');
      if (!FINAL_STATUSES.includes(c.observed_status))
        throw new ApiError(400, 'invalid_request', `The observed status is ${c.observed_status}; only a final operator status can be applied`);
      tx = await this.store.get(c.transaction_id);
      if (!tx) throw new ApiError(404, 'not_found', `Transaction ${c.transaction_id} no longer exists`);
      if (tx.status !== c.observed_status) {
        nextTx = {
          ...tx,
          status: c.observed_status,
          failure_code: null,
          failure_message: null,
          next_action: null,
          updated_at: at,
        };
        transition = {
          id: newId('tr'),
          object: 'transition',
          transaction_id: tx.id,
          account_id: tx.account_id,
          from: tx.status,
          to: c.observed_status,
          source: 'manual',
          failure_code: null,
          created_at: at,
        };
        if (tx.object === 'refund' && tx.payment_id) {
          const delta = refundAdjustmentDelta(tx, tx.status, c.observed_status);
          if (delta !== 0) refundAdjustment = { payment_id: tx.payment_id, delta };
        }
      }
    }

    const appliedStatus = apply === 'operator_status' && c.observed_status ? c.observed_status : null;
    const resolution: ReconciliationResolution = {
      mode: 'manual',
      action: apply === 'operator_status' ? 'applied_operator_status' : 'confirmed',
      actor,
      note,
      at,
      transaction_status: appliedStatus,
    };
    const next: ReconciliationCase = {
      ...c,
      status: 'resolved',
      resolution,
      revision: c.revision + 1,
      updated_at: at,
    };
    const ok = await this.store.commitCase({
      case: next,
      expected_revision: c.revision,
      audit: audit(at, account, c.operator, actor, 'case.resolved', `Case resolved by ${actor}${input.apply === 'operator_status' ? ' (operator status applied)' : ''}: ${c.type}`, {
        case_id: c.id,
        transaction_id: c.transaction_id,
        details: { note, apply, previous_status: c.status, transaction_status: appliedStatus },
      }),
      ...(nextTx && tx && transition
        ? {
            transaction: {
              next: nextTx,
              expected_status: tx.status,
              transition,
              ...(refundAdjustment ? { refund_adjustment: refundAdjustment } : {}),
              ...(this.targets.length ? { announce: this.announcement(transition, nextTx) } : {}),
            },
          }
        : {}),
    });
    if (!ok)
      throw new ApiError(409, 'invalid_request', 'The case or its transaction changed while it was being resolved. Reload and retry.');
    if (nextTx && transition) this.emitTransaction(nextTx, transition, at);
    return next;
  }

  async dismissCase(account: string, id: string, input: CaseActionInput = {}): Promise<ReconciliationCase> {
    const c = await this.getCase(account, id);
    if (c.status === 'resolved' || c.status === 'dismissed')
      throw new ApiError(400, 'invalid_request', `This case is already ${c.status}`);
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (!note) throw new ApiError(400, 'invalid_request', 'A reason is required to dismiss a case', 'note');
    if (note.length > MAX_NOTE_LENGTH) throw new ApiError(400, 'invalid_request', `note must be at most ${MAX_NOTE_LENGTH} characters`, 'note');
    const at = this.nowIso();
    const actor = optionalActor(input.actor);
    const next: ReconciliationCase = {
      ...c,
      status: 'dismissed',
      revision: c.revision + 1,
      updated_at: at,
      resolution: { mode: 'dismissed', action: 'dismissed', actor, note, at, transaction_status: null },
    };
    const ok = await this.store.commitCase({
      case: next,
      expected_revision: c.revision,
      audit: audit(at, account, c.operator, actor, 'case.dismissed', `Case dismissed by ${actor}: ${note}`, {
        case_id: c.id,
        transaction_id: c.transaction_id,
        details: { note, previous_status: c.status },
      }),
    });
    if (!ok) throw new ApiError(409, 'invalid_request', 'This case changed while it was being dismissed. Reload and retry.');
    return next;
  }

  async listReports(account: string, filter: { operator?: Operator; limit?: number } = {}): Promise<ReconciliationReport[]> {
    if (filter.operator !== undefined) requireOperator(filter.operator, 'operator');
    return this.store.listReports(account, {
      ...(filter.operator ? { operator: filter.operator } : {}),
      limit: clampLimit(filter.limit, 50),
    });
  }

  async getReport(account: string, id: string): Promise<ReconciliationReport> {
    const r = await this.store.getReport(account, id);
    if (!r) throw new ApiError(404, 'not_found', `No reconciliation report with id ${id}`);
    return r;
  }

  async verifyReport(account: string, id: string): Promise<{ report_id: string; valid: boolean; expected: string; actual: string; algorithm: string; canonicalization: string }> {
    const report = await this.getReport(account, id);
    const check = verifyReconciliationReport(report);
    return {
      report_id: report.id,
      valid: check.valid,
      expected: check.expected,
      actual: check.actual,
      algorithm: report.integrity.algorithm,
      canonicalization: report.integrity.canonicalization,
    };
  }

  // -------------------------------------------------------------------------------------------

  private async selectStatements(
    account: string,
    operator: Operator,
    startMs: number,
    endMs: number,
    ids: string[] | undefined,
  ): Promise<ReconciliationStatement[]> {
    if (ids) {
      const unique = [...new Set(ids)];
      const found: ReconciliationStatement[] = [];
      for (const id of unique) {
        const s = await this.store.getStatement(account, id);
        if (!s) throw new ApiError(404, 'not_found', `No reconciliation statement with id ${id}`);
        if (s.operator !== operator) throw new ApiError(400, 'invalid_request', `Statement ${id} belongs to ${s.operator}, not ${operator}`, 'statement_ids');
        found.push(s);
      }
      return found;
    }
    const all = await this.store.listStatements(account, { operator, limit: 10_000 });
    return all.filter((s) => {
      const sStart = Date.parse(s.period_start);
      const sEnd = Date.parse(s.period_end);
      return sStart < endMs && sEnd > startMs;
    });
  }

  private async loadStatements(account: string, operator: Operator, ids: string[]): Promise<ReconciliationStatement[]> {
    const out: ReconciliationStatement[] = [];
    for (const id of ids) {
      const s = await this.store.getStatement(account, id);
      if (!s) throw new Error(`Statement ${id} disappeared before the run could read it`);
      if (s.operator !== operator) throw new Error(`Statement ${id} belongs to ${s.operator}, not ${operator}`);
      out.push(s);
    }
    return out;
  }

  private async recordFinding(
    account: string,
    operator: Operator,
    runId: string,
    finding: FindingDraft,
    at: string,
    alertCandidateIds: Set<string>,
  ): Promise<ReconciliationCase> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const existing = await this.store.getCaseByDedupe(account, finding.dedupe_key);
      if (!existing) {
        const c: ReconciliationCase = {
          id: newId('case'),
          object: 'reconciliation_case',
          account_id: account,
          operator,
          type: finding.type,
          severity: finding.severity,
          status: 'open',
          summary: finding.summary,
          transaction_id: finding.transaction_id,
          entry_id: finding.entry_id,
          notification_ids: [...new Set(finding.notification_ids)],
          run_id: runId,
          last_run_id: runId,
          first_seen_at: at,
          last_seen_at: at,
          occurrences: 1,
          dedupe_key: finding.dedupe_key,
          details: finding.details,
          expected_amount: finding.expected_amount,
          observed_amount: finding.observed_amount,
          currency: finding.currency,
          expected_status: finding.expected_status,
          observed_status: finding.observed_status,
          resolution: null,
          revision: 1,
          updated_at: at,
        };
        const insertAudit = audit(at, account, operator, 'system:reconciliation', 'case.detected', `Case detected: ${finding.summary}`, {
          case_id: c.id,
          run_id: runId,
          transaction_id: finding.transaction_id,
          details: { type: finding.type, severity: finding.severity, dedupe_key: finding.dedupe_key },
        });
        if (await this.store.insertCase(c, insertAudit)) {
          alertCandidateIds.add(c.id);
          return c;
        }
        continue; // another run inserted it: loop, read it, update it
      }

      const reopening = existing.status === 'resolved';
      const severityRaised = RECONCILIATION_SEVERITY_RANK[finding.severity] > RECONCILIATION_SEVERITY_RANK[existing.severity];
      const changed =
        existing.severity !== finding.severity ||
        existing.summary !== finding.summary ||
        existing.expected_amount !== finding.expected_amount ||
        existing.observed_amount !== finding.observed_amount ||
        existing.expected_status !== finding.expected_status ||
        existing.observed_status !== finding.observed_status ||
        existing.transaction_id !== finding.transaction_id ||
        existing.entry_id !== finding.entry_id;
      const next: ReconciliationCase = {
        ...existing,
        severity: finding.severity,
        summary: finding.summary,
        transaction_id: finding.transaction_id ?? existing.transaction_id,
        entry_id: finding.entry_id ?? existing.entry_id,
        notification_ids: [...new Set([...existing.notification_ids, ...finding.notification_ids])],
        last_run_id: runId,
        last_seen_at: at,
        occurrences: existing.occurrences + 1,
        details: finding.details,
        expected_amount: finding.expected_amount,
        observed_amount: finding.observed_amount,
        currency: finding.currency,
        expected_status: finding.expected_status,
        observed_status: finding.observed_status,
        ...(reopening ? { status: 'open' as const, resolution: null } : {}),
        revision: existing.revision + 1,
        updated_at: at,
      };
      const event = reopening
        ? audit(at, account, operator, 'system:reconciliation', 'case.reopened', `Case seen again and reopened: ${finding.summary}`, {
            case_id: existing.id,
            run_id: runId,
            transaction_id: finding.transaction_id,
            details: { previous_status: existing.status, previous_resolution: existing.resolution, severity: finding.severity },
          })
        : changed
          ? audit(at, account, operator, 'system:reconciliation', 'case.updated', `Case updated from a new reconciliation run: ${finding.summary}`, {
              case_id: existing.id,
              run_id: runId,
              transaction_id: finding.transaction_id,
              details: { previous_severity: existing.severity, severity: finding.severity, observations: next.occurrences },
            })
          : undefined;
      const ok = await this.store.commitCase({
        case: next,
        expected_revision: existing.revision,
        ...(event ? { audit: event } : {}),
      });
      if (ok) {
        if (reopening || severityRaised) alertCandidateIds.add(existing.id);
        return next;
      }
      // lost a concurrent update: re-read and try again
    }
    throw new Error(`Could not persist reconciliation case for ${finding.dedupe_key} after 4 attempts`);
  }

  private async tryAutoResolve(
    account: string,
    operator: Operator,
    runId: string,
    caseId: string,
    target: TransactionStatus,
    at: string,
  ): Promise<void> {
    const c = await this.store.getCase(account, caseId);
    if (!c || c.status === 'resolved' || c.status === 'dismissed' || !c.transaction_id) return;
    const tx = await this.store.get(c.transaction_id);
    if (!tx) return;
    const alreadyThere = tx.status === target;
    if (!alreadyThere && !OPEN_STATUSES.includes(tx.status)) return; // final statuses are only changed by a person

    let nextTx: Transaction | null = null;
    let transition: Transition | null = null;
    let refundAdjustment: { payment_id: string; delta: number } | undefined;
    if (!alreadyThere) {
      nextTx = { ...tx, status: target, failure_code: null, failure_message: null, next_action: null, updated_at: at };
      transition = {
        id: newId('tr'),
        object: 'transition',
        transaction_id: tx.id,
        account_id: tx.account_id,
        from: tx.status,
        to: target,
        source: 'reconciliation',
        failure_code: null,
        created_at: at,
      };
      if (tx.object === 'refund' && tx.payment_id) {
        const delta = refundAdjustmentDelta(tx, tx.status, target);
        if (delta !== 0) refundAdjustment = { payment_id: tx.payment_id, delta };
      }
    }
    const line = typeof c.details.statement_line === 'number' ? c.details.statement_line : null;
    const proof = {
      tier: typeof c.details.tier === 'string' ? c.details.tier : null,
      score: typeof c.details.score === 'number' ? c.details.score : null,
      evidence: Array.isArray(c.details.evidence) ? c.details.evidence : [],
      statement_id: typeof c.details.statement_id === 'string' ? c.details.statement_id : null,
      statement_line: line,
    };
    const resolution: ReconciliationResolution = {
      mode: 'automatic',
      action: alreadyThere ? 'confirmed_operator_status' : `set_${target}`,
      actor: 'system:reconciliation',
      note: `Official operator statement confirms ${target}${line !== null ? ` (line ${line})` : ''}`,
      at,
      transaction_status: target,
    };
    const nextCase: ReconciliationCase = {
      ...c,
      status: 'resolved',
      resolution,
      revision: c.revision + 1,
      updated_at: at,
    };
    const ok = await this.store.commitCase({
      case: nextCase,
      expected_revision: c.revision,
      audit: audit(at, account, operator, 'system:reconciliation', 'case.auto_resolved', alreadyThere
        ? `Case resolved automatically: transaction ${tx.id} already has the operator status ${target}`
        : `Case auto-resolved: ${tx.object} ${tx.id} moved from ${tx.status} to ${target} from the operator statement`, {
        case_id: c.id,
        run_id: runId,
        transaction_id: tx.id,
        details: {
          policy: 'official_operator_statement',
          entry_id: c.entry_id,
          previous_status: tx.status,
          target_status: target,
          automatic: true,
          proof,
        },
      }),
      ...(nextTx && transition
        ? {
            transaction: {
              next: nextTx,
              expected_status: tx.status,
              transition,
              ...(refundAdjustment ? { refund_adjustment: refundAdjustment } : {}),
              ...(this.targets.length ? { announce: this.announcement(transition, nextTx) } : {}),
            },
          }
        : {}),
    });
    if (!ok) {
      this.log.warn(`automatic resolution of case ${c.id} lost a concurrent update; it stays open`);
      return;
    }
    if (nextTx && transition) this.emitTransaction(nextTx, transition, at);
  }

  private emitTransaction(tx: Transaction, change: Transition, at: string): void {
    const event: PasserelleEvent = {
      id: eventId(change),
      object: 'event',
      type: eventType(tx),
      created_at: at,
      data: tx,
    };
    try {
      this.options.onEvent?.(event);
    } catch (err) {
      this.log.warn(`reconciliation event listener failed for ${tx.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
    // Publishers with targets were told through the deliveries committed with the status; only the
    // direct listener and target-free publishers are published in memory now.
    for (const publisher of (this.options.publishers ?? []).filter((p) => !p.targets?.length)) {
      try {
        publisher.publish(event);
      } catch (err) {
        this.log.warn(`publishing reconciliation event for ${tx.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** The webhook delivery to queue with a status change: one event id per transition, like the main engine. */
  private announcement(change: Transition, next: Transaction): Announcement {
    return { eventId: eventId(change), type: eventType(next), targets: this.targets };
  }
}

// ---------------------------------------------------------------------------------------------
// Pure helpers

/** One change of status, one event: whoever tells it, and whenever, its id is the same. */
function eventId(change: Transition): string {
  return change.id.replace(/^tr_/, 'evt_');
}

function eventType(tx: Transaction): EventType {
  return `${tx.object}.${tx.status}` as EventType;
}

function summarize(args: {
  statements: ReconciliationStatement[];
  entries: StatementEntry[];
  inPeriodTransactions: Transaction[];
  notifications: ReconciliationNotification[];
  matches: ReconciliationMatch[];
  cases: ReconciliationCase[];
}): ReconciliationSummary {
  const s = emptyReconciliationSummary();
  s.statement_count = args.statements.length;
  s.entry_count = args.entries.length;
  s.internal_transaction_count = args.inPeriodTransactions.length;
  s.notification_count = args.notifications.length;
  s.match_count = args.matches.length;
  s.discrepancy_count = args.cases.length;
  for (const c of args.cases) {
    s.by_severity[c.severity] += 1;
    s.by_type[c.type] = (s.by_type[c.type] ?? 0) + 1;
    if (c.resolution?.mode === 'automatic') s.auto_resolved_count += 1;
    if (c.status === 'open' || c.status === 'in_review') s.pending_case_count += 1;
    if (caseRequiresAction(c)) s.requires_action_count += 1;
  }
  for (const e of args.entries) s.statement_by_currency[e.currency] = (s.statement_by_currency[e.currency] ?? 0) + e.amount;
  for (const tx of args.inPeriodTransactions) s.internal_by_currency[tx.currency] = (s.internal_by_currency[tx.currency] ?? 0) + tx.amount;
  for (const m of args.matches) s.matched_by_currency[m.currency] = (s.matched_by_currency[m.currency] ?? 0) + m.amount;
  return s;
}

function reportStatement(s: ReconciliationStatement): ReconciliationReportStatement {
  return {
    id: s.id,
    format: s.format,
    file_name: s.file_name,
    period_start: s.period_start,
    period_end: s.period_end,
    sha256: s.sha256,
    entry_count: s.entry_count,
  };
}

function inNotificationWindow(n: ReconciliationNotification, startMs: number, endMs: number, tolerance: number): boolean {
  const occ = Date.parse(n.occurred_at);
  const rec = Date.parse(n.received_at);
  const lo = startMs - tolerance;
  const hi = endMs + tolerance;
  return (Number.isFinite(occ) && occ >= lo && occ <= hi) || (Number.isFinite(rec) && rec >= lo && rec <= hi);
}

function refundAdjustmentDelta(tx: Transaction, from: TransactionStatus, to: TransactionStatus): number {
  if (tx.object !== 'refund') return 0;
  const counted = (s: TransactionStatus) => s === 'pending' || s === 'unconfirmed' || s === 'succeeded';
  if (counted(from) === counted(to)) return 0;
  return counted(to) ? tx.amount : -tx.amount;
}

function audit(
  at: string,
  account: string,
  operator: Operator | null,
  actor: string,
  action: string,
  summary: string,
  extra: Partial<
    Pick<ReconciliationAuditEvent, 'case_id' | 'run_id' | 'transaction_id' | 'statement_id' | 'report_id' | 'details'>
  > = {},
): ReconciliationAuditEvent {
  return {
    id: newId('aud'),
    object: 'reconciliation_audit',
    account_id: account,
    operator,
    at,
    actor,
    action,
    summary,
    case_id: extra.case_id ?? null,
    run_id: extra.run_id ?? null,
    transaction_id: extra.transaction_id ?? null,
    statement_id: extra.statement_id ?? null,
    report_id: extra.report_id ?? null,
    details: extra.details ?? {},
  };
}

function requireOperator(value: unknown, field: string): Operator {
  if (typeof value !== 'string' || !OPERATORS.includes(value as Operator))
    throw new ApiError(400, 'invalid_request', `${field} must be one of ${OPERATORS.join(', ')}`, field);
  return value as Operator;
}

function parseIso(value: string, field: string): Date {
  if (typeof value !== 'string' || value.trim().length === 0) throw new ApiError(400, 'invalid_request', `${field} must be an ISO 8601 date`, field);
  let text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) text += 'T00:00:00.000Z';
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) throw new ApiError(400, 'invalid_request', `${field} must be an ISO 8601 date`, field);
  return new Date(ms);
}

function requirePeriod(value: string, field: string): { ms: number } {
  return { ms: parseIso(value, field).getTime() };
}

function sniffFormat(content: string): string {
  const t = content.trimStart();
  return t.startsWith('{') || t.startsWith('[') ? 'generic_json' : 'generic_csv';
}

function validateMetadata(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  if (!isRecord(value) || Object.values(value).some((v) => typeof v !== 'string'))
    throw new ApiError(400, 'invalid_request', 'metadata must be an object of strings', 'metadata');
  return { ...(value as Record<string, string>) };
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function optionalActor(value: unknown): string {
  const v = optionalText(value);
  if (!v) return 'api';
  return v.slice(0, MAX_ACTOR_LENGTH);
}

function optionalNote(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string') throw new ApiError(400, 'invalid_request', 'note must be a string', 'note');
  if (value.length > MAX_NOTE_LENGTH) throw new ApiError(400, 'invalid_request', `note must be at most ${MAX_NOTE_LENGTH} characters`, 'note');
  return value.trim();
}

function clampInt(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : min;
}

function clampLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(200, Math.max(1, Math.floor(value)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
