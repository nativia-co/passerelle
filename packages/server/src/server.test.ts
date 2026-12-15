import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import type { Engine } from '@nativia/passerelle-core';
import { verifySignature } from '@nativia/passerelle-core';
import { WebhookDispatcher } from './webhook-dispatcher.js';
import { createPasserelleServer } from './server.js';
import { simulatorRoutes } from '@nativia/passerelle-simulator';
import { fastEngine, listen } from '@nativia/passerelle-simulator/testing';

const KEY = 'sk_test_0123456789abcdef';
let base: string;
let server: Server;
let receiver: Server;
let engine: Engine;
const received: { body: string; signature: string }[] = [];
let failFirst = true;

before(async () => {
  receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (failFirst) {
        failFirst = false;
        res.writeHead(500).end();
        return;
      }
      received.push({ body, signature: String(req.headers['passerelle-signature']) });
      res.writeHead(200).end();
    });
  });
  const hookUrl = await listen(receiver);
  const webhooks = new WebhookDispatcher({ endpoints: [{ url: `${hookUrl}/hooks`, secret: 'whsec_x' }], retryDelaysMs: [20, 20] });
  const fe = fastEngine({ publishers: [webhooks] });
  engine = fe.engine;
  server = createPasserelleServer({
    engine,
    apiKey: KEY,
    routes: simulatorRoutes({ network: fe.network, engine, webhookLog: () => ({ deliveries: webhooks.deliveries, endpoints: webhooks.endpoints.map((e) => e.url) }) }),
    ui: {
      html: '<html><!--passerelle-config--><body>Passerelle</body></html>',
      checkoutHtml: '<html><!--passerelle-config--><body>Checkout</body></html>',
      assets: { '/app.js': { type: 'text/javascript', body: 'ok' } },
    },
  });
  base = await listen(server);
});

after(() => {
  engine.close();
  server.close();
  receiver.close();
});

const call = (path: string, init: RequestInit & { key?: string | null } = {}) =>
  fetch(base + path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init.key === null ? {} : { authorization: `Bearer ${init.key ?? KEY}` }),
      ...(init.headers as Record<string, string>),
    },
  });

describe('HTTP API', () => {
  it('answers /health without auth', async () => {
    assert.equal((await call('/health', { key: null })).status, 200);
  });

  it('requires the API key', async () => {
    assert.equal((await call('/v1/payments', { key: null })).status, 401);
    const res = await call('/v1/payments', { key: 'nope' });
    assert.equal(res.status, 401);
    assert.equal(((await res.json()) as { error: { type: string } }).error.type, 'authentication_error');
  });

  it('creates, reads and lists a payment, then delivers a signed webhook after a retry', async () => {
    const res = await call('/v1/payments', { method: 'POST', body: JSON.stringify({ amount: 1500, currency: 'XAF', phone: '+237690000000', reference: 'order-42' }) });
    assert.equal(res.status, 201);
    const tx = (await res.json()) as { id: string; operator: string; reference: string };
    assert.equal(tx.operator, 'orange_money');
    assert.equal(tx.reference, 'order-42');
    assert.equal((await call(`/v1/payments/${tx.id}`)).status, 200);
    assert.equal((await call(`/v1/payouts/${tx.id}`)).status, 404);
    const list = (await (await call('/v1/payments')).json()) as { data: { id: string }[] };
    assert.ok(list.data.some((t) => t.id === tx.id));

    for (let i = 0; i < 100 && !received.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(received.length, 1, 'delivered once after the first 500');
    const { body, signature } = received[0]!;
    assert.ok(verifySignature(body, signature, 'whsec_x'));
    const event = JSON.parse(body);
    assert.equal(event.type, 'payment.succeeded');
    assert.equal(event.data.id, tx.id);
  });

  it('replays idempotent requests and rejects conflicting ones', async () => {
    const body = JSON.stringify({ amount: 700, currency: 'XAF', phone: '+237670000000' });
    const headers = { 'idempotency-key': 'order-7' };
    const a = await call('/v1/payments', { method: 'POST', body, headers });
    const b = await call('/v1/payments', { method: 'POST', body, headers });
    assert.equal(((await a.json()) as { id: string }).id, ((await b.json()) as { id: string }).id);
    assert.equal(b.headers.get('idempotent-replayed'), 'true');
    const c = await call('/v1/payments', { method: 'POST', body: body.replace('700', '800'), headers });
    assert.equal(c.status, 409);
  });

  it('returns clear validation errors', async () => {
    const res = await call('/v1/payments', { method: 'POST', body: JSON.stringify({ amount: -1, currency: 'XAF', phone: '+237670000000' }) });
    assert.equal(res.status, 400);
    assert.deepEqual(((await res.json()) as { error: { param: string } }).error.param, 'amount');
    assert.equal((await call('/v1/payments', { method: 'POST', body: '{oops' })).status, 400);
  });

  it('lets you approve a manual simulator payment', async () => {
    const res = await call('/v1/payments', { method: 'POST', body: JSON.stringify({ amount: 100, currency: 'XAF', phone: '+237670000009' }) });
    const tx = (await res.json()) as { id: string };
    const ok = await call(`/v1/simulator/transactions/${tx.id}/approve`, { method: 'POST' });
    assert.equal(((await ok.json()) as { status: string }).status, 'succeeded');
  });

  it('lists operators and scenarios', async () => {
    const ops = (await (await call('/v1/operators')).json()) as { data: unknown[] };
    assert.equal(ops.data.length, 6);
    const sc = (await (await call('/v1/simulator/scenarios')).json()) as { data: unknown[] };
    assert.equal(sc.data.length, 14);
  });

  it('serves the dashboard app with its runtime config', async () => {
    const res = await call('/', { key: null });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /window.__PASSERELLE__=\{"apiKey":"sk_test_0123456789abcdef"\}/);
    assert.equal(await (await call('/app.js', { key: null })).text(), 'ok');
  });

  it('never gives the API key to the customer checkout page', async () => {
    const res = await call('/checkout/pay_x', { key: null });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.doesNotMatch(html, /sk_test/);
    assert.doesNotMatch(html, /__PASSERELLE__/);
  });

  it('shows customers a public view of a payment, with a masked number', async () => {
    const created = await call('/v1/payments', {
      method: 'POST',
      body: JSON.stringify({ amount: 100, currency: 'XAF', phone: '+237670000009', metadata: { internal: 'secret' } }),
    });
    const tx = (await created.json()) as { id: string };
    const res = await call(`/v1/checkout/${tx.id}`, { key: null });
    assert.equal(res.status, 200);
    const view = (await res.json()) as Record<string, unknown>;
    assert.equal(view.phone, '+237 6••••••09');
    assert.equal(view.metadata, undefined);
    assert.equal(view.operator_reference, undefined);
    const ok = await call(`/v1/simulator/checkout/${tx.id}/approve`, { method: 'POST', key: null });
    assert.deepEqual(await ok.json(), { status: 'succeeded' });
  });
});

describe('simulated redirect checkout', () => {
  it('gives Wave payments a checkout page that confirms the payment', async () => {
    const { SimulatedNetwork } = await import('@nativia/passerelle-simulator');
    const { Engine } = await import('@nativia/passerelle-core');
    const network = new SimulatedNetwork({ confirmDelayMs: 60_000 });
    const e = new Engine({ connectors: [network.connector('wave')], pollIntervalMs: 10 });
    const srv = createPasserelleServer({ engine: e, apiKey: KEY, routes: simulatorRoutes({ network, engine: e }) });
    const url = await listen(srv);
    network.options.publicUrl = url;
    try {
      const res = await fetch(`${url}/v1/payments`, {
        method: 'POST',
        headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ amount: 1000, currency: 'XOF', phone: '+221770000000', operator: 'wave' }),
      });
      const tx = (await res.json()) as { id: string; next_action: { url: string } };
      assert.equal(tx.next_action.url, `${url}/checkout/${tx.id}`);
      const ok = await fetch(`${url}/v1/simulator/transactions/${tx.id}/approve`, { method: 'POST', headers: { authorization: `Bearer ${KEY}` } });
      const done = (await ok.json()) as { status: string; next_action: unknown };
      assert.equal(done.status, 'succeeded');
      assert.equal(done.next_action, null);
    } finally {
      e.close();
      srv.close();
    }
  });
});

describe('Refunds over HTTP', () => {
  it('refunds a payment in part, lists its refunds and reads one', async () => {
    const created = (await (
      await call('/v1/payments', { method: 'POST', body: JSON.stringify({ amount: 3000, currency: 'XAF', phone: '+237670000000' }) })
    ).json()) as { id: string };
    for (let i = 0; i < 100 && (await engine.get(created.id)).status === 'pending'; i++) await new Promise((r) => setTimeout(r, 10));

    const res = await call(`/v1/payments/${created.id}/refunds`, {
      method: 'POST',
      headers: { 'idempotency-key': 'refund-http-1' },
      body: JSON.stringify({ amount: 1000, reason: 'Late delivery' }),
    });
    assert.equal(res.status, 201);
    const refund = (await res.json()) as { id: string; object: string; payment_id: string; amount: number };
    assert.equal(refund.object, 'refund');
    assert.equal(refund.payment_id, created.id);

    const replay = await call(`/v1/payments/${created.id}/refunds`, {
      method: 'POST',
      headers: { 'idempotency-key': 'refund-http-1' },
      body: JSON.stringify({ amount: 1000, reason: 'Late delivery' }),
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.headers.get('idempotent-replayed'), 'true');

    const list = (await (await call(`/v1/payments/${created.id}/refunds`)).json()) as { data: { id: string }[] };
    assert.deepEqual(
      list.data.map((r) => r.id),
      [refund.id],
    );
    assert.equal(((await (await call(`/v1/refunds/${refund.id}`)).json()) as { id: string }).id, refund.id);
    assert.equal((await call(`/v1/payments/${refund.id}`)).status, 404);
    assert.equal((await call('/v1/refunds', { method: 'POST', body: '{}' })).status, 404);

    const payment = (await (await call(`/v1/payments/${created.id}`)).json()) as { amount_refunded: number };
    assert.equal(payment.amount_refunded, 1000);
    const tooMuch = await call(`/v1/payments/${created.id}/refunds`, { method: 'POST', body: JSON.stringify({ amount: 5000 }) });
    assert.equal(tooMuch.status, 400);
  });
});

describe('accounts and history (ADR 0014, 0015)', () => {
  it('lists the transitions of a payment and scopes every route to the key account', async () => {
    const { handleApiRequest } = await import('./api.js');
    const { engine: shared } = fastEngine();
    const as = (account: string) => (method: string, url: string, body?: unknown) =>
      handleApiRequest(
        { engine: shared, apiKey: KEY, account },
        { method, url, headers: { authorization: `Bearer ${KEY}` }, body: body === undefined ? undefined : JSON.stringify(body) },
      );
    const a = as('acct_a');
    const b = as('acct_b');
    const created = await a('POST', '/v1/payments', { amount: 500, currency: 'XAF', phone: '+237670000000' });
    const tx = created.body as { id: string; account_id: string };
    assert.equal(tx.account_id, 'acct_a');

    const history = await a('GET', `/v1/payments/${tx.id}/transitions`);
    assert.equal(history.status, 200);
    const lines = (history.body as { data: { from: string | null; to: string; source: string }[] }).data;
    assert.deepEqual(lines[0], { ...lines[0], from: null, to: 'pending', source: 'api' });

    assert.equal((await b('GET', `/v1/payments/${tx.id}`)).status, 404);
    assert.equal((await b('GET', `/v1/payments/${tx.id}/transitions`)).status, 404);
    assert.equal((await b('POST', `/v1/payments/${tx.id}/refresh`)).status, 404);
    assert.deepEqual((await b('GET', '/v1/payments')).body, { object: 'list', data: [] });
    shared.close();
  });
});
