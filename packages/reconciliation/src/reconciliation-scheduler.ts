import {
  DEFAULT_ACCOUNT,
  silentLogger,
  type Logger,
  type Operator,
  type ReconciliationRun,
} from '@nativia/passerelle-core';
import { digestOf } from './canonical.js';
import type { ReconciliationEngine } from './reconciliation-engine.js';

export interface ReconciliationScheduleTarget {
  /** Merchant account. Default `acct_default`. */
  account?: string;
  operator: Operator;
  /** Statements whose period overlaps the last N days are scheduled. Default 31 (a month of statements). */
  lookback_days?: number;
  /** Maximum attempts per statement set before a run stays failed. Default 5. */
  max_attempts?: number;
}

export interface ReconciliationSchedulerOptions {
  engine: ReconciliationEngine;
  targets: ReconciliationScheduleTarget[];
  /** Delay between two passes. Default 60 000 ms. */
  intervalMs?: number;
  /** How long a claimed run is owned by one worker. Default 5 minutes. */
  leaseMs?: number;
  logger?: Logger;
  now?: () => Date;
  /** Called after every pass. */
  onPass?: (pass: ReconciliationPass) => void;
}

export interface SchedulerAttempt {
  run_id: string;
  account_id: string;
  operator: Operator;
  trigger: 'scheduled' | 'retry';
  /** false when a live lease, a completed run or an exhausted retry budget refused the claim. */
  claimed: boolean;
  status: ReconciliationRun['status'];
  report_id: string | null;
  error: string | null;
}

export interface ReconciliationPass {
  started_at: string;
  finished_at: string;
  attempts: SchedulerAttempt[];
  completed: number;
  failed: number;
  skipped: number;
  errors: string[];
}

/**
 * Periodic driver of reconciliation. It is deliberately thin: all the state lives in the
 * reconciliation store, so the scheduler is safe to run in several Passerelle processes.
 *
 * Each target selects the operator statements overlapping the last `lookback_days` days. The
 * set of statement ids is hashed into a dedupe key: the same set is reconciled once, a new
 * statement changes the key and triggers a new run. `engine.reconcile` atomically claims the
 * run, respects a live lease and retries a failed attempt only after its delay and under
 * `max_attempts`. Stale running runs and due failed runs are picked up even when no new
 * statement arrived.
 */
export class ReconciliationScheduler {
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<ReconciliationPass> | undefined;
  private stopped = false;
  private readonly log: Logger;

  constructor(private readonly options: ReconciliationSchedulerOptions) {
    this.log = options.logger ?? silentLogger;
  }

  private now(): Date {
    return this.options.now ? this.options.now() : new Date();
  }

  /** Starts the interval timer and runs a first pass immediately. */
  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      if (this.stopped) return;
      void this.runOnce().catch((err) => this.log.error(`reconciliation scheduler pass failed: ${messageOf(err)}`));
    }, this.options.intervalMs ?? 60_000);
    this.timer.unref?.();
    void this.runOnce().catch((err) => this.log.error(`reconciliation scheduler pass failed: ${messageOf(err)}`));
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Runs one pass. Concurrent calls share the pass already in flight. */
  runOnce(): Promise<ReconciliationPass> {
    if (this.inFlight) return this.inFlight;
    const pass = this.execute().then((result) => {
      try {
        this.options.onPass?.(result);
      } catch (err) {
        this.log.warn(`reconciliation scheduler onPass callback failed: ${messageOf(err)}`);
      }
      return result;
    });
    this.inFlight = pass.finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async execute(): Promise<ReconciliationPass> {
    const started = this.now();
    const pass: ReconciliationPass = {
      started_at: started.toISOString(),
      finished_at: started.toISOString(),
      attempts: [],
      completed: 0,
      failed: 0,
      skipped: 0,
      errors: [],
    };
    const attemptedRunIds = new Set<string>();
    const leaseMs = this.options.leaseMs ?? 5 * 60_000;

    // 1. For every target, reconcile the current statement set (the dedupe key makes this idempotent).
    for (const target of this.options.targets) {
      const account = target.account ?? DEFAULT_ACCOUNT;
      try {
        const nowMs = this.now().getTime();
        const dayEnd = Date.UTC(
          new Date(nowMs).getUTCFullYear(),
          new Date(nowMs).getUTCMonth(),
          new Date(nowMs).getUTCDate(),
        );
        const dayStart = dayEnd - (target.lookback_days ?? 31) * 86_400_000;
        const statements = (await this.options.engine.listStatements(account, { operator: target.operator, limit: 200 })).filter(
          (s) => Date.parse(s.period_start) < dayEnd && Date.parse(s.period_end) > dayStart,
        );
        if (statements.length === 0) {
          pass.skipped++;
          continue;
        }
        const ids = statements.map((s) => s.id).sort();
        const dedupeKey = `scheduled:${target.operator}:${digestOf(ids).slice(0, 32)}`;
        const periodStart = Math.min(...statements.map((s) => Date.parse(s.period_start)));
        const periodEnd = Math.max(...statements.map((s) => Date.parse(s.period_end)));
        const result = await this.options.engine.reconcile({
          account,
          operator: target.operator,
          period_start: new Date(periodStart).toISOString(),
          period_end: new Date(periodEnd).toISOString(),
          statement_ids: ids,
          trigger: 'scheduled',
          dedupe_key: dedupeKey,
          max_attempts: target.max_attempts ?? 5,
          lease_ms: leaseMs,
          actor: 'system:scheduler',
        });
        this.recordAttempt(pass, attemptedRunIds, account, target.operator, 'scheduled', result);
      } catch (err) {
        const text = `${account}/${target.operator}: ${messageOf(err)}`;
        pass.errors.push(text);
        this.log.warn(`reconciliation scheduler target skipped: ${text}`);
      }
    }

    // 2. Pick up due failed runs and runs whose worker died (expired lease).
    for (const target of this.options.targets) {
      const account = target.account ?? DEFAULT_ACCOUNT;
      try {
        const nowMs = this.now().getTime();
        const candidates = [
          ...(await this.options.engine.listRuns(account, { operator: target.operator, status: 'failed', limit: 100 })),
          ...(await this.options.engine.listRuns(account, { operator: target.operator, status: 'running', limit: 100 })),
        ];
        for (const run of candidates) {
          if (!run.dedupe_key || attemptedRunIds.has(run.id) || run.attempts >= run.max_attempts) continue;
          const due =
            run.status === 'failed'
              ? run.next_attempt_at === null || Date.parse(run.next_attempt_at) <= nowMs
              : run.lease_expires_at === null || Date.parse(run.lease_expires_at) <= nowMs;
          if (!due) continue;
          const result = await this.options.engine.reconcile({
            account,
            operator: run.operator,
            period_start: run.period_start,
            period_end: run.period_end,
            statement_ids: run.statement_ids,
            trigger: 'retry',
            dedupe_key: run.dedupe_key,
            max_attempts: run.max_attempts,
            lease_ms: leaseMs,
            actor: 'system:scheduler',
          });
          this.recordAttempt(pass, attemptedRunIds, account, run.operator, 'retry', result);
        }
      } catch (err) {
        const text = `${account}/${target.operator} retries: ${messageOf(err)}`;
        pass.errors.push(text);
        this.log.warn(`reconciliation scheduler retry scan failed: ${text}`);
      }
    }

    pass.finished_at = this.now().toISOString();
    return pass;
  }

  private recordAttempt(
    pass: ReconciliationPass,
    attempted: Set<string>,
    account: string,
    operator: Operator,
    trigger: 'scheduled' | 'retry',
    result: { run: ReconciliationRun; claimed: boolean },
  ): void {
    pass.attempts.push({
      run_id: result.run.id,
      account_id: account,
      operator,
      trigger,
      claimed: result.claimed,
      status: result.run.status,
      report_id: result.run.report_id,
      error: result.run.error,
    });
    if (result.claimed) {
      attempted.add(result.run.id);
      if (result.run.status === 'completed') pass.completed++;
      else if (result.run.status === 'failed') pass.failed++;
    } else {
      pass.skipped++;
    }
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
