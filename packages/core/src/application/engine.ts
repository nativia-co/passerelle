import { createHash } from 'node:crypto';
import type { Connector, ConnectorRequest, ConnectorResult } from '../ports/connector.js';
import { ApiError, ConnectorError } from '../domain/errors.js';
import { newId } from '../domain/ids.js';
import { type Logger, silentLogger } from '../ports/logger.js';
import { detectOperator, normalizePhone } from '../domain/phone.js';
import { MemoryStore } from '../adapters/memory-store.js';
import type { Store } from '../ports/store.js';
import {
  type CreateRefundInput,
  type CreateTransactionInput,
  DEFAULT_ACCOUNT,
  FINAL_STATUSES,
  OPERATORS,
  type Operator,
  type PasserelleEvent,
  type Transaction,
  type TransactionKind,
  type TransactionStatus,
  type Transition,
  type TransitionSource,
} from '../domain/transaction.js';
import type { EventPublisher } from '../ports/event-publisher.js';

export interface EngineOptions {
  connectors: Connector[];
  store?: Store;
  /** Where final events are published, e.g. the signed webhook dispatcher. */
  publishers?: EventPublisher[];
  logger?: Logger;
  /** First status check after this delay, then grows by 1.5x up to `maxPollIntervalMs`. */
  pollIntervalMs?: number;
  maxPollIntervalMs?: number;
  /**
   * After this delay, the operator is asked one last time. If it confirms a final status, that is
   * the outcome; otherwise the transaction becomes `unconfirmed` (ADR 0014). Default: 5 minutes.
   */
  expireAfterMs?: number;
  /**
   * How long an `unconfirmed` transaction keeps being checked with the operator, after its
   * delay. Past it, the transaction stays `unconfirmed` until a manual refresh or reconciliation.
   * Default: 24 hours.
   */
  reconcileWindowMs?: number;
  /**
   * Retries when the operator is temporarily unavailable at creation. Default: 3.
   * Only for connectors that declare `idempotentInitiate`: retrying the others could charge twice.
   */
  initiateRetries?: number;
  initiateRetryDelayMs?: number;
  /**
   * When `initiate` got no answer and the operator does not know the transaction yet, how long
   * to keep asking before failing it with `operator_unavailable`. Default 30s.
   */
  unknownOutcomeGraceMs?: number;
}

export type EventListener = (event: PasserelleEvent) => void;

export interface CreateOptions {
  /** Same key and same request: the first transaction is returned, the operator is not called again. */
  idempotencyKey?: string;
  /** The merchant account making the request (ADR 0015). Default: `acct_default`. */
  account?: string;
}

export interface CreateResult {
  transaction: Transaction;
  /** `true` when an earlier request with the same Idempotency-Key created this transaction. */
  replayed: boolean;
}

/**
 * Application service (use cases) of the hexagon. It depends only on ports: connectors,
 * store, publishers and logger, so every adapter can be swapped without touching it.
 *
 * The orchestrator: validates requests, routes them to the right connector, follows each
 * transaction until a final status, and emits normalized events.
 */
export class Engine {
  readonly store: Store;
  private readonly connectors = new Map<Operator, Connector>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly listeners = new Set<EventListener>();
  private readonly log: Logger;

  private get expireAfterMs() {
    return this.options.expireAfterMs ?? 300_000;
  }

  constructor(private readonly options: EngineOptions) {
    for (const c of options.connectors) this.connectors.set(c.operator, c);
    this.store = options.store ?? new MemoryStore();
    this.log = options.logger ?? silentLogger;
  }

  listConnectors(): Connector[] {
    return [...this.connectors.values()];
  }

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async create(kind: TransactionKind, input: CreateTransactionInput, options: CreateOptions = {}): Promise<Transaction> {
    return (await this.execute(kind, input, options)).transaction;
  }

  /**
   * Creates a transaction exactly once per Idempotency-Key. The key is reserved in the store
   * before the operator is called, so 2 identical requests arriving together cannot both charge.
   */
  async execute(kind: TransactionKind, input: CreateTransactionInput, options: CreateOptions = {}): Promise<CreateResult> {
    const key = options.idempotencyKey;
    const account = options.account ?? DEFAULT_ACCOUNT;
    if (kind === 'refund') throw new ApiError(400, 'invalid_request', 'Create refunds with refund(paymentId), not execute()');
    if (key === undefined) return { transaction: await this.initiate(account, kind, input), replayed: false };
    return this.once(account, key, `${kind}:${JSON.stringify(input)}`, () => this.initiate(account, kind, input));
  }

  /**
   * Gives money back to the payer of a succeeded payment, in full or in part. The amount is
   * reserved on the payment before the operator is called, so concurrent refunds (even from
   * several processes sharing the store) can never return more than was paid.
   */
  async refund(paymentId: string, input: CreateRefundInput = {}, options: CreateOptions = {}): Promise<CreateResult> {
    const key = options.idempotencyKey;
    const account = options.account ?? DEFAULT_ACCOUNT;
    if (key === undefined) return { transaction: await this.initiateRefund(account, paymentId, input), replayed: false };
    return this.once(account, key, `refund:${paymentId}:${JSON.stringify(input)}`, () => this.initiateRefund(account, paymentId, input));
  }

  /** Refunds of a payment, newest first. With `account`, the payment must belong to it. */
  async listRefunds(paymentId: string, account?: string): Promise<Transaction[]> {
    await this.get(paymentId, account);
    return this.store.listRefunds(paymentId);
  }

  /** The history of a transaction, oldest first (ADR 0014). With `account`, it must belong to it. */
  async listTransitions(id: string, account?: string): Promise<Transition[]> {
    await this.get(id, account);
    return this.store.listTransitions(id);
  }

  /** Runs `create` at most once per Idempotency-Key, and replays its result afterwards. */
  private async once(account: string, key: string, request: string, create: () => Promise<Transaction>): Promise<CreateResult> {
    if (key.length === 0 || key.length > 255) throw new ApiError(400, 'invalid_request', 'Idempotency-Key must be 1 to 255 characters');
    const fingerprint = createHash('sha256').update(request).digest('hex');
    if (!(await this.store.reserveIdempotency(account, key, fingerprint))) {
      const existing = await this.store.getIdempotency(account, key);
      if (existing && existing.fingerprint !== fingerprint)
        throw new ApiError(409, 'idempotency_conflict', 'This Idempotency-Key was already used with a different request');
      if (!existing?.transactionId)
        throw new ApiError(409, 'idempotency_conflict', 'A request with this Idempotency-Key is still in progress. Retry in a moment.');
      return { transaction: await this.get(existing.transactionId, account), replayed: true };
    }
    try {
      const transaction = await create();
      await this.store.completeIdempotency(account, key, { fingerprint, transactionId: transaction.id });
      return { transaction, replayed: false };
    } catch (err) {
      await this.store.releaseIdempotency(account, key);
      throw err;
    }
  }

  /** Resumes the follow-up of open transactions, e.g. after a restart with a persistent store. */
  async resume(): Promise<number> {
    const open = await this.store.listOpen();
    for (const tx of open) this.schedulePoll(tx);
    return open.length;
  }

  private async initiate(account: string, kind: TransactionKind, input: CreateTransactionInput): Promise<Transaction> {
    const { connector, phone } = this.validate(kind, input);
    const now = new Date();
    const tx: Transaction = {
      id: newId(kind === 'payment' ? 'pay' : 'po'),
      object: kind,
      account_id: account,
      amount: input.amount,
      currency: input.currency,
      operator: connector.operator,
      phone,
      status: 'pending',
      failure_code: null,
      failure_message: null,
      reference: input.reference ?? null,
      description: input.description ?? null,
      metadata: input.metadata ?? {},
      operator_reference: null,
      payment_id: null,
      amount_refunded: 0,
      next_action: null,
      livemode: connector.livemode,
      created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + this.expireAfterMs).toISOString(),
      updated_at: now.toISOString(),
    };

    const result = await this.initiateWithRetry(connector, toRequest(tx));
    if (result) {
      tx.operator_reference = result.operatorReference;
      if (result.redirectUrl) tx.next_action = { type: 'redirect', url: result.redirectUrl };
    }
    await this.store.save(tx, transition(tx, null, 'api'));
    this.log.info(`${kind} ${tx.id} created: ${tx.amount} ${tx.currency} via ${connector.name}`);
    if (result) await this.apply(tx, result, 'operator');
    return this.follow(tx.id);
  }

  private async initiateRefund(account: string, paymentId: string, input: CreateRefundInput): Promise<Transaction> {
    if (!input || typeof input !== 'object') throw new ApiError(400, 'invalid_request', 'Body must be a JSON object');
    const payment = await this.get(paymentId, account);
    if (payment.object !== 'payment') throw new ApiError(404, 'not_found', `No payment with id ${paymentId}`);
    if (payment.status !== 'succeeded')
      throw new ApiError(400, 'invalid_request', `Only a succeeded payment can be refunded; this one is ${payment.status}`);
    const left = payment.amount - payment.amount_refunded;
    if (input.amount === undefined && left <= 0) throw new ApiError(400, 'invalid_request', 'This payment is already fully refunded');
    const amount = input.amount ?? left;
    if (!Number.isInteger(amount) || amount <= 0)
      throw new ApiError(400, 'invalid_request', 'amount must be a positive integer in the smallest currency unit', 'amount');
    if (input.reason !== undefined && typeof input.reason !== 'string')
      throw new ApiError(400, 'invalid_request', 'reason must be a string', 'reason');
    checkMetadata(input.metadata);
    const connector = this.connectors.get(payment.operator);
    if (!connector?.supportsRefunds)
      throw new ApiError(400, 'operator_not_supported', `${connector?.name ?? payment.operator} does not support refunds yet`, 'operator');
    if (!(await this.store.adjustRefunded(payment.id, amount)))
      throw new ApiError(400, 'invalid_request', `amount is more than what is left to refund (${left})`, 'amount');

    const now = new Date();
    const tx: Transaction = {
      id: newId('re'),
      object: 'refund',
      account_id: payment.account_id,
      amount,
      currency: payment.currency,
      operator: payment.operator,
      phone: payment.phone,
      status: 'pending',
      failure_code: null,
      failure_message: null,
      reference: payment.reference,
      description: input.reason ?? null,
      metadata: input.metadata ?? {},
      operator_reference: null,
      payment_id: payment.id,
      amount_refunded: 0,
      next_action: null,
      livemode: connector.livemode,
      created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + this.expireAfterMs).toISOString(),
      updated_at: now.toISOString(),
    };
    let result: ConnectorResult | null;
    try {
      result = await this.initiateWithRetry(connector, { ...toRequest(tx), paymentOperatorReference: payment.operator_reference ?? '' });
    } catch (err) {
      await this.store.adjustRefunded(payment.id, -amount);
      throw err;
    }
    if (result) tx.operator_reference = result.operatorReference;
    await this.store.save(tx, transition(tx, null, 'api'));
    this.log.info(`refund ${tx.id} of ${payment.id} created: ${tx.amount} ${tx.currency} via ${connector.name}`);
    if (result) await this.apply(tx, result, 'operator');
    return this.follow(tx.id);
  }

  /** Reads a transaction. With `account`, one that belongs to another account is not found. */
  async get(id: string, account?: string): Promise<Transaction> {
    const tx = await this.store.get(id);
    if (!tx || (account !== undefined && tx.account_id !== account)) throw new ApiError(404, 'not_found', `No transaction with id ${id}`);
    return tx;
  }

  list(kind: TransactionKind, limit = 20, account: string = DEFAULT_ACCOUNT): Promise<Transaction[]> {
    return this.store.list(account, kind, Math.min(Math.max(limit, 1), 100));
  }

  /**
   * Asks the operator for the latest status right now. Works on `unconfirmed` transactions too,
   * including after the reconciliation window, which is how a person settles one by hand.
   */
  async refresh(id: string, account?: string): Promise<Transaction> {
    const tx = await this.get(id, account);
    if (FINAL_STATUSES.includes(tx.status)) return tx;
    await this.check(tx, 'manual');
    return this.follow(id);
  }

  close() {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const p of this.options.publishers ?? []) p.close?.();
  }

  private validate(kind: TransactionKind, input: CreateTransactionInput) {
    if (!input || typeof input !== 'object') throw new ApiError(400, 'invalid_request', 'Body must be a JSON object');
    if (!Number.isInteger(input.amount) || input.amount <= 0)
      throw new ApiError(400, 'invalid_request', 'amount must be a positive integer in the smallest currency unit', 'amount');
    if (typeof input.currency !== 'string' || !/^[A-Z]{3}$/.test(input.currency))
      throw new ApiError(400, 'invalid_request', 'currency must be an ISO 4217 code such as XAF', 'currency');
    const phone = typeof input.phone === 'string' ? normalizePhone(input.phone) : null;
    if (!phone) throw new ApiError(400, 'invalid_request', 'phone must be in international format, e.g. +237670000000', 'phone');
    if (input.operator !== undefined && !OPERATORS.includes(input.operator))
      throw new ApiError(400, 'invalid_request', `operator must be one of ${OPERATORS.join(', ')}`, 'operator');
    checkMetadata(input.metadata);
    const operator = input.operator ?? detectOperator(phone);
    if (!operator)
      throw new ApiError(400, 'invalid_request', 'operator is required: it could not be guessed from the phone number', 'operator');
    const connector = this.connectors.get(operator);
    if (!connector) throw new ApiError(400, 'operator_not_supported', `No connector is configured for ${operator}`, 'operator');
    if (!connector.currencies.includes(input.currency))
      throw new ApiError(400, 'invalid_request', `${connector.name} does not accept ${input.currency}`, 'currency');
    if (kind === 'payout' && !connector.supportsPayouts)
      throw new ApiError(400, 'operator_not_supported', `${connector.name} does not support payouts yet`, 'operator');
    return { connector, phone };
  }

  /** One status check with the operator. Errors are logged: the next check will try again. */
  private async check(tx: Transaction, source: TransitionSource) {
    const connector = this.connectors.get(tx.operator);
    if (!connector) return;
    try {
      if (tx.operator_reference) await this.apply(tx, await connector.getStatus(toRequest(tx), tx.operator_reference), source);
      else await this.recover(tx, connector);
    } catch (err) {
      this.log.warn(`status check failed for ${tx.id}: ${err instanceof Error ? err.message : err}`);
    }
  }

  /** Returns the transaction as stored, and makes sure an open one is being followed. */
  private async follow(id: string): Promise<Transaction> {
    const tx = (await this.store.get(id))!;
    if (!FINAL_STATUSES.includes(tx.status) && !this.timers.has(id) && Date.now() < this.followUntil(tx)) this.schedulePoll(tx);
    return tx;
  }

  /** Past this time, an open transaction is no longer checked automatically. */
  private followUntil(tx: Transaction) {
    return Date.parse(tx.expires_at) + (this.options.reconcileWindowMs ?? 86_400_000);
  }

  /**
   * `initiate` got no answer, so we do not know whether the operator has the transaction.
   * If the connector can, asks it by our own id: found, the transaction goes on normally; still
   * unknown after a grace period, it fails with `operator_unavailable`. A connector that cannot
   * look a request up leaves the transaction open: at its delay it becomes `unconfirmed`.
   * Never reports a failure the operator may contradict.
   */
  private async recover(tx: Transaction, connector: Connector) {
    if (!connector.findByRequestId) return;
    const found = await connector.findByRequestId(toRequest(tx));
    if (found) {
      const known: Transaction = {
        ...tx,
        operator_reference: found.operatorReference,
        next_action: found.redirectUrl ? { type: 'redirect', url: found.redirectUrl } : tx.next_action,
        updated_at: new Date().toISOString(),
      };
      if (!(await this.store.saveIfStatus(known, tx.status))) return;
      this.log.info(`${tx.object} ${tx.id} found at ${connector.name} after a lost answer`);
      await this.apply(known, found, 'recovery');
      return;
    }
    if (Date.now() - Date.parse(tx.created_at) < (this.options.unknownOutcomeGraceMs ?? 30_000)) return;
    await this.apply(
      tx,
      {
        operatorReference: '',
        status: 'failed',
        failureCode: 'operator_unavailable',
        failureMessage: 'The operator never received the request',
      },
      'recovery',
    );
  }

  /** Calls `initiate`, retrying when that is safe. `null` means the answer was lost (see recover). */
  private async initiateWithRetry(connector: Connector, request: ConnectorRequest): Promise<ConnectorResult | null> {
    const retries = connector.idempotentInitiate ? (this.options.initiateRetries ?? 3) : 0;
    const baseDelay = this.options.initiateRetryDelayMs ?? 500;
    for (let attempt = 0; ; attempt++) {
      try {
        return await connector.initiate(request);
      } catch (err) {
        const retryable = err instanceof ConnectorError && err.retryable;
        if (!retryable || attempt >= retries) {
          const message = err instanceof Error ? err.message : String(err);
          if (err instanceof ConnectorError && err.maybeReceived) {
            // The operator may have the request: failing now could hide a debit (ADR 0014).
            this.log.warn(`${connector.name}: no answer (${message}), the outcome will be confirmed with the operator`);
            return null;
          }
          throw new ApiError(502, 'operator_error', `${connector.name}: ${message}`);
        }
        const delay = baseDelay * 2 ** attempt;
        this.log.warn(`${connector.name} unavailable (${(err as Error).message}), retry ${attempt + 1}/${retries} in ${delay}ms`);
        await sleep(delay);
      }
    }
  }

  /**
   * Moves a transaction to the final status the operator reported. The store's compare and set
   * guarantees one final event per transaction, even if a poll, a refresh and the timer race
   * each other, or several processes share the store. The transition is written in the same step.
   */
  private async apply(tx: Transaction, result: ConnectorResult, source: TransitionSource) {
    if (FINAL_STATUSES.includes(tx.status) || !FINAL_STATUSES.includes(result.status)) return;
    const next: Transaction = {
      ...tx,
      status: result.status,
      failure_code: result.failureCode ?? null,
      failure_message: result.failureMessage ?? null,
      next_action: null,
      updated_at: new Date().toISOString(),
    };
    if (!(await this.store.saveIfStatus(next, tx.status, transition(next, tx.status, source)))) return;
    this.clearPoll(tx.id);
    // A refund that did not go through gives its amount back to the payment.
    if (next.object === 'refund' && next.payment_id && next.status !== 'succeeded')
      await this.store.adjustRefunded(next.payment_id, -next.amount);
    this.log.info(`${next.object} ${next.id} ${tx.status} -> ${next.status}${next.failure_code ? ` (${next.failure_code})` : ''}`);
    this.emit(next);
  }

  /**
   * The delay passed and the operator has not confirmed a final status: the money may or may not
   * have moved. Says so (`unconfirmed`, one event) instead of guessing `expired` (ADR 0014).
   */
  private async markUnconfirmed(tx: Transaction) {
    const next: Transaction = {
      ...tx,
      status: 'unconfirmed',
      failure_code: null,
      failure_message: 'The operator has not confirmed the outcome yet',
      next_action: null,
      updated_at: new Date().toISOString(),
    };
    if (!(await this.store.saveIfStatus(next, 'pending', transition(next, 'pending', 'timer')))) return;
    this.log.warn(`${next.object} ${next.id} unconfirmed: the operator has not confirmed the outcome`);
    this.emit(next);
  }

  /**
   * Follows an open transaction: checks with the operator, slower and slower. At the delay, a
   * `pending` one gets a last check and becomes `unconfirmed` if still open. An `unconfirmed`
   * one keeps being checked until the reconciliation window closes.
   */
  private schedulePoll(tx: Transaction, interval = this.options.pollIntervalMs ?? 1_000) {
    if (this.timers.has(tx.id)) return;
    const expireAt = Date.parse(tx.expires_at);
    const maxInterval = this.options.maxPollIntervalMs ?? 30_000;
    const run = async () => {
      this.timers.delete(tx.id);
      const current = await this.store.get(tx.id);
      if (!current || FINAL_STATUSES.includes(current.status)) return;
      await this.check(current, current.status === 'pending' && Date.now() >= expireAt ? 'timer' : 'operator');
      let after = await this.store.get(tx.id);
      if (!after || FINAL_STATUSES.includes(after.status) || this.timers.has(tx.id)) return;
      if (after.status === 'pending' && Date.now() >= expireAt) {
        await this.markUnconfirmed(after);
        after = await this.store.get(tx.id);
        if (!after || FINAL_STATUSES.includes(after.status)) return;
      }
      if (Date.now() >= this.followUntil(after)) {
        this.log.warn(`${after.object} ${after.id} is still ${after.status}: reconcile it with the operator, then refresh it`);
        return;
      }
      interval = Math.min(interval * 1.5, maxInterval);
      this.schedulePollIn(after, after.status === 'unconfirmed' ? maxInterval : interval, run);
    };
    this.schedulePollIn(tx, tx.status === 'unconfirmed' ? maxInterval : interval, run);
  }

  private schedulePollIn(tx: Transaction, delay: number, run: () => Promise<void>) {
    // A pending transaction is checked right at its delay, so it never stays pending past it.
    const wait = tx.status === 'pending' ? Math.max(0, Math.min(delay, Date.parse(tx.expires_at) - Date.now())) : delay;
    const timer = setTimeout(() => void run().catch((e) => this.log.error(String(e))), wait);
    timer.unref?.(); // absent in browsers (the website playground runs the engine)
    this.timers.set(tx.id, timer);
  }

  private clearPoll(id: string) {
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
  }

  private emit(tx: Transaction) {
    const event: PasserelleEvent = {
      id: newId('evt'),
      object: 'event',
      type: `${tx.object}.${tx.status}` as PasserelleEvent['type'],
      created_at: new Date().toISOString(),
      data: tx,
    };
    for (const l of this.listeners) l(event);
    for (const p of this.options.publishers ?? []) p.publish(event);
  }
}

function transition(tx: Transaction, from: TransactionStatus | null, source: TransitionSource): Transition {
  return {
    id: newId('tr'),
    object: 'transition',
    transaction_id: tx.id,
    account_id: tx.account_id,
    from,
    to: tx.status,
    source,
    failure_code: tx.failure_code,
    created_at: tx.updated_at,
  };
}

function toRequest(tx: Transaction): ConnectorRequest {
  return { id: tx.id, kind: tx.object, amount: tx.amount, currency: tx.currency, phone: tx.phone, description: tx.description, reference: tx.reference };
}

function checkMetadata(m: unknown) {
  if (m === undefined) return;
  if (typeof m !== 'object' || m === null || Array.isArray(m) || Object.values(m).some((v) => typeof v !== 'string'))
    throw new ApiError(400, 'invalid_request', 'metadata must be an object of strings', 'metadata');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
