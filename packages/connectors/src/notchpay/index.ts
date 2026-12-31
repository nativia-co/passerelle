import type { Connector, ConnectorRequest, ConnectorResult, Currency, FailureCode, Operator } from '@nativia/passerelle-core';
import { ConnectorError, toMajorString } from '@nativia/passerelle-core';
import { send, unexpected } from '../http.js';
import { type ConnectorRoute, connectorManifest } from '../registry.generated.js';

/**
 * Notch Pay mobile money (create a payment, then process it on a mobile money channel; status by
 * Notch Pay's own reference). Status: experimental. Mobile money only: no cards, no payouts, no refunds.
 *
 * Notch Pay is an aggregator: one account reaches several operators. Passerelle routes by operator, so
 * you create one connector per operator with `notchPayConnectors()`. Countries and operators come from
 * design/connectors/connectors.json. See docs/connectors/writing-an-aggregator-connector.md.
 */
export interface NotchPayConfig {
  /** Public key from the Notch Pay Business suite: `pk_test.…` (or `pk_test_…`) for the test mode, any other key for live. */
  publicKey: string;
  /** The operator this connector carries, e.g. `mtn_momo`. */
  operator: Operator;
  /** ISO 3166 alpha-2 country of your Notch Pay account, e.g. `CM`. */
  country: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** Notch Pay's mobile money `channel` for each operator the registry lists. */
const CHANNEL: Record<string, Partial<Record<Operator, string>>> = {
  CM: { mtn_momo: 'cm.mtn', orange_money: 'cm.orange' },
};

/**
 * The reference sent to Notch Pay when creating, derived from our id in a fixed way: letters, digits,
 * `_` and `-` only, every other character becomes `-`. Our ids (`pay_01J...`) pass unchanged. Notch Pay
 * stores it as `trxref` and answers with its own reference, used for every later call.
 */
export function notchPayReference(requestId: string): string {
  return requestId.replace(/[^A-Za-z0-9_-]/g, '-');
}

/** What Notch Pay may write about a failed payment, mapped to a FailureCode. */
const FAILURES: [RegExp, FailureCode][] = [
  [/insufficient|not enough|low balance/i, 'insufficient_funds'],
  [/cancel|declin|reject|denied|refused/i, 'rejected_by_user'],
  [/timeout|timed out|expired|no response/i, 'timeout'],
  [/limit|exceed/i, 'limit_exceeded'],
  [/invalid|not registered|unknown subscriber|not found/i, 'invalid_account'],
  [/unavailable|try again later|service down/i, 'operator_unavailable'],
];

export function failureCode(reason: string | undefined): FailureCode {
  if (!reason) return 'operator_error';
  return FAILURES.find(([re]) => re.test(reason))?.[1] ?? 'operator_error';
}

interface NpTransaction {
  /** Notch Pay's own reference (`trx.…`). Ours comes back as `trxref` and `merchant_reference`. */
  reference?: string;
  status?: string;
  amount?: number | string;
  currency?: string;
  reason?: string;
  message?: string;
  status_reason?: string;
}

/** Notch Pay's pages name the payment `transaction` in some answers and `payment` in others. */
interface NpEnvelope {
  code?: number;
  message?: string;
  transaction?: NpTransaction | null;
  payment?: NpTransaction | null;
}

const txOf = (body: NpEnvelope | null): NpTransaction | undefined => body?.transaction ?? body?.payment ?? undefined;

/** The route of the registry that carries `operator` in `country`, or an error that lists what exists. */
export function notchPayRoute(operator: Operator, country: string): ConnectorRoute & { country: string; currency: Currency } {
  const routes = connectorManifest('notchpay')?.routes ?? [];
  const route = routes.find((r) => r.country === country.toUpperCase() && r.operators.includes(operator));
  if (!route?.country || !route.currency) {
    const known = routes.map((r) => `${r.country}: ${r.operators.join(', ')}`).join('; ');
    throw new Error(`Notch Pay does not carry ${operator} in ${country} in Passerelle's registry (${known})`);
  }
  return route as ConnectorRoute & { country: string; currency: Currency };
}

export class NotchPayConnector implements Connector {
  readonly operator: Operator;
  readonly name: string;
  readonly livemode: boolean;
  readonly currencies: readonly Currency[];
  readonly supportsPayouts = false;
  // No `idempotentInitiate`: Notch Pay refuses a second payment with the same reference (409), not a
  // second prompt. The engine never retries a failed initiation.
  private readonly channel: string;
  private readonly baseUrl: string;
  private readonly http: typeof fetch;

  constructor(private readonly config: NotchPayConfig) {
    const route = notchPayRoute(config.operator, config.country);
    const channel = CHANNEL[route.country]?.[config.operator];
    if (!channel) throw new Error(`Notch Pay: no mobile money channel for ${config.operator} in ${route.country}`);
    this.operator = config.operator;
    this.channel = channel;
    this.currencies = [route.currency];
    // Notch Pay test keys start `pk_test.`; `pk_test_` is accepted too.
    this.livemode = !/^pk[._]test[._]/i.test(config.publicKey);
    this.name = `${config.operator} via Notch Pay (${route.country})`;
    this.baseUrl = (config.baseUrl ?? 'https://api.notchpay.co').replace(/\/$/, '');
    this.http = config.fetch ?? fetch;
  }

  async initiate(request: ConnectorRequest): Promise<ConnectorResult> {
    if (request.kind !== 'payment') throw new ConnectorError(`Notch Pay connector: ${request.kind} is not supported yet`, false);
    const theirs = await this.create(request, notchPayReference(request.id));
    return this.process(request, theirs);
  }

  /**
   * Step 1: creates the payment under our reference and returns Notch Pay's own reference
   * (`trx.…`), the only one its other routes accept: by our reference they answer 404, and its list
   * neither shows nor searches our reference. Nothing reaches the customer yet, so no error here is
   * a lost answer, a timeout included, except the 409: a payment with our reference already exists,
   * and it may have been processed.
   */
  private async create(request: ConnectorRequest, reference: string): Promise<string> {
    let res: Response;
    try {
      res = await send(this.http, `${this.baseUrl}/payments`, {
        method: 'POST',
        headers: { ...this.headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // XAF has no minor unit: request.amount is already whole francs.
          amount: request.amount,
          currency: request.currency,
          phone: request.phone,
          reference,
          description: request.description ?? request.reference ?? `Payment ${reference}`,
        }),
      });
    } catch (err) {
      const e = err as ConnectorError;
      throw new ConnectorError(`Notch Pay create: ${e.message}`, e.retryable, err, false);
    }
    if (res.status === 409) {
      const text = await res.text().catch(() => '');
      throw new ConnectorError(`Notch Pay already has a payment with this reference (409): ${text.slice(0, 200)}`, false, undefined, true);
    }
    if (!res.ok) throw await unexpected('Notch Pay', res, 'create');
    // The answer also carries Notch Pay's own payment page (`authorization_url`). It is never given to
    // the customer: the documentation does not say whether a failed payment can be paid again there.
    const theirs = txOf((await res.json().catch(() => null)) as NpEnvelope | null)?.reference;
    // Without it the payment cannot be processed nor followed; nobody was prompted yet.
    if (!theirs) throw new ConnectorError('Notch Pay create: the answer has no payment reference', false, undefined, false);
    return theirs;
  }

  /**
   * Step 2: sends the prompt to the customer's phone, by Notch Pay's reference. When its answer is
   * lost (a timeout, a 5xx), the payment exists under a reference we know: it stays pending and the
   * status lookup decides. A 403 has two meanings: a payment already being processed, or a key
   * without the needed permission (Notch Pay's error reference). One lookup tells them apart (see
   * `afterForbidden`). A 429 or another 4xx means it was not processed.
   */
  private async process(request: ConnectorRequest, theirs: string): Promise<ConnectorResult> {
    let res: Response;
    try {
      res = await send(this.http, `${this.baseUrl}/payments/${encodeURIComponent(theirs)}`, {
        method: 'POST',
        headers: { ...this.headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: this.channel, data: { phone: request.phone } }),
      });
    } catch {
      return { operatorReference: theirs, status: 'pending' };
    }
    if (res.status >= 500) return { operatorReference: theirs, status: 'pending' };
    if (res.status === 403) return this.afterForbidden(theirs, res);
    if (!res.ok) throw await unexpected('Notch Pay', res, 'process');
    // Accepted: the prompt is on its way. An unreadable body changes nothing, the status lookup decides.
    const tx = txOf((await res.json().catch(() => null)) as NpEnvelope | null);
    if (tx?.status && this.isFailed(tx.status)) return this.failed(theirs, tx);
    return { operatorReference: theirs, status: 'pending' };
  }

  /**
   * A 403 on process: reads the payment once. Still `pending` means nothing was processed, most likely
   * a key without the permission, so it is reported like any other 4xx and the merchant sees why.
   * Any other status (`processing` in test mode while the prompt is out), or a lookup that fails,
   * keeps the payment pending and the status lookup decides.
   */
  private async afterForbidden(theirs: string, forbidden: Response): Promise<ConnectorResult> {
    let status: string | undefined;
    try {
      const res = await send(this.http, `${this.baseUrl}/payments/${encodeURIComponent(theirs)}`, {
        method: 'GET',
        headers: this.headers(),
      });
      if (res.ok) status = txOf((await res.json().catch(() => null)) as NpEnvelope | null)?.status;
    } catch {
      // The lookup failed: nothing tells the two meanings apart, so the payment stays pending.
    }
    if (status === 'pending') throw await unexpected('Notch Pay', forbidden, 'process');
    return { operatorReference: theirs, status: 'pending' };
  }

  /** Reads the payment by Notch Pay's reference, the `operatorReference` that `initiate` returned. */
  async getStatus(request: ConnectorRequest, operatorReference: string): Promise<ConnectorResult> {
    const res = await send(this.http, `${this.baseUrl}/payments/${encodeURIComponent(operatorReference)}`, {
      method: 'GET',
      headers: this.headers(),
    });
    // An error, a 404 included for a reference Notch Pay gave us, is never a failure (ADR 0014): the
    // engine logs it and asks again at its next check.
    if (!res.ok) throw await unexpected('Notch Pay', res, 'status');
    const tx = txOf((await res.json().catch(() => null)) as NpEnvelope | null);
    if (!tx) return { operatorReference, status: 'pending' };
    return this.map(request, operatorReference, tx);
  }

  // No `findByRequestId`: Notch Pay finds a payment only by its own reference, which a lost answer to
  // `create` never gave us. That loss is harmless: nobody was prompted (see `create`).

  private map(request: ConnectorRequest, operatorReference: string, tx: NpTransaction): ConnectorResult {
    if (tx.status === 'complete') return this.checkAmount(request, operatorReference, tx);
    if (tx.status && this.isFailed(tx.status)) return this.failed(operatorReference, tx);
    // `pending`, `processing`, or anything new: never guess a failure (ADR 0014).
    return { operatorReference, status: 'pending' };
  }

  private isFailed(status: string): boolean {
    return status === 'failed' || status === 'canceled' || status === 'expired';
  }

  /**
   * Check the currency and the amount before reporting success: a mismatch is not a payment. A higher
   * amount still succeeds, a lower or missing one does not.
   */
  private checkAmount(request: ConnectorRequest, operatorReference: string, tx: NpTransaction): ConnectorResult {
    const amount = typeof tx.amount === 'string' && tx.amount.trim() !== '' ? Number(tx.amount) : tx.amount;
    if (tx.currency !== request.currency || typeof amount !== 'number' || !Number.isFinite(amount) || amount < request.amount) {
      const paid =
        typeof amount === 'number' && Number.isFinite(amount)
          ? `${toMajorString(amount, tx.currency ?? request.currency)} ${tx.currency ?? 'no currency'}`
          : 'no amount';
      return {
        operatorReference,
        status: 'failed',
        failureCode: 'operator_error',
        failureMessage: `Notch Pay reports ${paid}, expected ${toMajorString(request.amount, request.currency)} ${request.currency}`,
      };
    }
    return { operatorReference, status: 'succeeded' };
  }

  private failed(operatorReference: string, tx: NpTransaction): ConnectorResult {
    const reason = tx.reason ?? tx.status_reason ?? tx.message;
    const code: FailureCode = reason
      ? failureCode(reason)
      : tx.status === 'canceled'
        ? 'rejected_by_user'
        : tx.status === 'expired'
          ? 'timeout'
          : 'operator_error';
    return { operatorReference, status: 'failed', failureCode: code, failureMessage: reason ?? `Payment ${tx.status}` };
  }

  private headers() {
    return { Authorization: this.config.publicKey, Accept: 'application/json' };
  }
}

/**
 * One connector per operator, sharing one Notch Pay account. Without `operators`, every operator the
 * registry lists for the country.
 */
export function notchPayConnectors(config: Omit<NotchPayConfig, 'operator'> & { operators?: readonly Operator[] }): NotchPayConnector[] {
  const { operators, ...shared } = config;
  const country = shared.country.toUpperCase();
  const list =
    operators ?? (connectorManifest('notchpay')?.routes ?? []).filter((r) => r.country === country).flatMap((r) => r.operators);
  if (!list.length) throw new Error(`Notch Pay: no operator for ${country} in Passerelle's registry`);
  return list.map((operator) => new NotchPayConnector({ ...shared, operator }));
}
