import type { Engine, HttpRoute, Transaction } from '@nativia/passerelle-core';
import type { ReconciliationEngine } from '@nativia/passerelle-reconciliation';
import { ApiError, DEFAULT_ACCOUNT } from '@nativia/passerelle-core';
import type { CreateRefundInput, CreateTransactionInput, TransactionKind } from '@nativia/passerelle-core';
import { handleReconciliationApi } from './reconciliation-api.js';

/**
 * The HTTP API without any transport: a request in, a response out. The Node server wraps it,
 * and the website's playground runs the very same code in the browser.
 */
export interface ApiOptions {
  engine: Engine;
  /** Secret API key expected in `Authorization: Bearer <key>`. */
  apiKey: string;
  /** The account this key belongs to (ADR 0015). Every request is scoped to it. Default `acct_default`. */
  account?: string;
  /** Extra endpoints contributed by other packages, e.g. the simulator controls in dev. */
  routes?: HttpRoute[];
  /** The reconciliation engine, when this deployment supports reconciliation. */
  reconciliation?: ReconciliationEngine;
}

export interface ApiRequest {
  method: string;
  /** Path and query, e.g. `/v1/payments?limit=5`. */
  url: string;
  /** Lower case header names. */
  headers: Record<string, string | undefined>;
  /** Raw body, or `undefined` for none. */
  body?: string;
}

export interface ApiResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

/** Raw statements can be a few thousand lines; other endpoints are far below this. */
export const MAX_BODY = 4 * 1024 * 1024;

/** Answers an API request. Never throws: errors become their JSON response. */
export async function handleApiRequest(o: ApiOptions, req: ApiRequest): Promise<ApiResponse> {
  const headers: Record<string, string> = {};
  try {
    const r = await route(o, req, headers);
    return { status: r.status, headers, body: r.body };
  } catch (err) {
    const apiErr = err instanceof ApiError ? err : new ApiError(500, 'operator_error', 'Internal error');
    if (!(err instanceof ApiError)) console.error(err);
    return { status: apiErr.status, headers: {}, body: apiErr.toJSON() };
  }
}

async function route(o: ApiOptions, req: ApiRequest, out: Record<string, string>): Promise<{ status: number; body: unknown }> {
  const url = new URL(req.url || '/', 'http://localhost');
  const path = url.pathname;
  const method = req.method.toUpperCase();
  const json = () => parseJson(req.body ?? '');
  const account = o.account ?? DEFAULT_ACCOUNT;

  if (path === '/health') return { status: 200, body: { status: 'ok' } };
  if (!path.startsWith('/v1/')) throw new ApiError(404, 'not_found', `No route for ${method} ${path}`);

  const parts = path.split('/').slice(2); // after "/v1"
  // Built-in routes have one to three segments, none empty: extra segments or a trailing slash match none of them.
  const [resource, id, action] = parts.length <= 3 && !parts.includes('') ? parts : [];

  // Customer facing: what a checkout page may show, without the secret key.
  if (resource === 'checkout' && method === 'GET' && id && !action) return { status: 200, body: publicView(await o.engine.get(id)) };

  for (const r of o.routes ?? []) {
    const params = match(r.path, path);
    if (!params || r.method !== method) continue;
    if (!r.public) authenticate(req, o.apiKey);
    const res = await r.handle({ params, query: url.searchParams, body: method === 'POST' ? json() : undefined });
    return { status: res.status, body: res.body };
  }

  authenticate(req, o.apiKey);

  if (parts[0] === 'reconciliation') {
    const segments = parts.slice(1);
    // Reconciliation routes go up to /<head>/<id>/<action>. Extra, empty or trailing
    // segments must not fall into a shorter route (same rule as the rest of the API).
    if (segments.length > 3 || segments.includes('')) {
      throw new ApiError(404, 'not_found', `No route for ${method} ${path}`);
    }
    if (!o.reconciliation) throw new ApiError(404, 'not_found', 'Reconciliation is not configured on this server');
    return handleReconciliationApi(o.reconciliation, account, method, segments, url, json);
  }

  if (resource === 'operators' && method === 'GET' && !id) {
    return {
      status: 200,
      body: {
        object: 'list',
        data: o.engine.listConnectors().map((c) => ({
          operator: c.operator,
          name: c.name,
          livemode: c.livemode,
          currencies: c.currencies,
          payouts: c.supportsPayouts,
          refunds: c.supportsRefunds ?? false,
        })),
      },
    };
  }

  const key = req.headers['idempotency-key'];
  const options = key === undefined ? { account } : { account, idempotencyKey: key };
  const created = (r: { transaction: Transaction; replayed: boolean }) => {
    if (r.replayed) out['idempotent-replayed'] = 'true';
    return { status: r.replayed ? 200 : 201, body: r.transaction };
  };

  if (resource === 'payments' && id && action === 'refunds') {
    if (method === 'POST') {
      const input = json() as CreateRefundInput;
      return created(await o.engine.refund(id, input ?? {}, options));
    }
    if (method === 'GET') {
      await expectKind(o, account, id, 'payment');
      return { status: 200, body: { object: 'list', data: await o.engine.listRefunds(id, account) } };
    }
  }

  if (resource === 'payments' || resource === 'payouts' || resource === 'refunds') {
    const kind: TransactionKind = resource === 'payments' ? 'payment' : resource === 'payouts' ? 'payout' : 'refund';
    if (method === 'POST' && !id && kind !== 'refund') {
      const input = json() as CreateTransactionInput;
      return created(await o.engine.execute(kind, input, options));
    }
    if (method === 'GET' && !id) {
      const limit = Number(url.searchParams.get('limit') ?? 20);
      return { status: 200, body: { object: 'list', data: await o.engine.list(kind, Number.isFinite(limit) ? limit : 20, account) } };
    }
    if (method === 'GET' && id && !action) return { status: 200, body: await expectKind(o, account, id, kind) };
    if (method === 'GET' && id && action === 'transitions') {
      await expectKind(o, account, id, kind);
      return { status: 200, body: { object: 'list', data: await o.engine.listTransitions(id, account) } };
    }
    if (method === 'POST' && id && action === 'refresh') {
      await expectKind(o, account, id, kind);
      return { status: 200, body: await o.engine.refresh(id, account) };
    }
  }

  throw new ApiError(404, 'not_found', `No route for ${method} ${path}`);
}

/** The subset of a transaction a customer may see: no metadata, no operator reference, a masked number. */
export function publicView(tx: Transaction) {
  return {
    id: tx.id,
    object: 'checkout',
    amount: tx.amount,
    currency: tx.currency,
    operator: tx.operator,
    phone: maskPhone(tx.phone),
    reference: tx.reference,
    description: tx.description,
    status: tx.status,
    failure_code: tx.failure_code,
    next_action: tx.next_action,
    livemode: tx.livemode,
    expires_at: tx.expires_at,
  };
}

/** "+237670000000" -> "+237 6•• ••• •00". Enough for customers to recognize their number. */
export function maskPhone(phone: string): string {
  const m = /^(\+\d{3})(\d)(\d+)(\d{2})$/.exec(phone);
  return m ? `${m[1]} ${m[2]}${'•'.repeat(m[3]!.length)}${m[4]}` : '•••';
}

function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/');
  const b = path.split('/');
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.startsWith(':')) params[a[i]!.slice(1)] = decodeURIComponent(b[i]!);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

async function expectKind(o: ApiOptions, account: string, id: string, kind: TransactionKind) {
  const tx = await o.engine.get(id, account);
  if (tx.object !== kind) throw new ApiError(404, 'not_found', `No ${kind} with id ${id}`);
  return tx;
}

function authenticate(req: ApiRequest, apiKey: string) {
  const given = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (!constantTimeEqual(given, apiKey))
    throw new ApiError(401, 'authentication_error', 'Missing or invalid API key. Send "Authorization: Bearer <key>".');
}

/** Compares without stopping at the first difference, so timing does not reveal the key. */
function constantTimeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < y.length; i++) diff |= (x[i % Math.max(x.length, 1)] ?? 0) ^ y[i]!;
  return diff === 0;
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    throw new ApiError(400, 'invalid_request', 'Body is not valid JSON');
  }
}
