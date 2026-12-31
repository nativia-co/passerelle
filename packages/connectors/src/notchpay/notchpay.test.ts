import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Engine, silentLogger } from '@nativia/passerelle-core';
import type { ConnectorError, ConnectorRequest } from '@nativia/passerelle-core';
import { CONNECTOR_REGISTRY } from '../registry.generated.js';
import { NotchPayConnector, failureCode, notchPayConnectors, notchPayReference } from './index.js';

type Handler = (init: RequestInit, url: URL) => Response;

function mockFetch(routes: Record<string, Handler>) {
  const calls: { url: URL; init: RequestInit; body: any }[] = [];
  const fn = (async (raw: string, init: RequestInit) => {
    const url = new URL(raw);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, init, body });
    const key = `${init.method} ${url.pathname}${url.search}`;
    // A key ending with `/` or `?` matches as a prefix, any other key exactly: `POST /payments` is the
    // create call, `POST /payments/` the process call.
    const route = Object.entries(routes).find(([k]) => (k.endsWith('/') || k.endsWith('?') ? key.startsWith(k) : key === k));
    if (!route) throw new Error(`unexpected ${key}`);
    return route[1](init, url);
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const req = (over: Partial<ConnectorRequest> = {}): ConnectorRequest => ({
  id: 'pay_01JTEST',
  kind: 'payment',
  amount: 2500,
  currency: 'XAF',
  phone: '+237670000000',
  description: 'Order 42',
  reference: 'order-42',
  ...over,
});

const config = { publicKey: 'pk_test_abc', country: 'CM' };
// Shapes seen in Notch Pay's test mode (2026-12-28): its own reference `trx.…`, ours as `trxref`.
const created = (reference = 'trx.abc') =>
  Response.json(
    {
      status: 'Accepted',
      message: 'Payment initialized',
      code: 201,
      transaction: { reference, trxref: 'pay_01JTEST', merchant_reference: 'pay_01JTEST', amount: 2500, currency: 'XAF', status: 'pending' },
      authorization_url: 'https://pay.notchpay.co/trx.abc',
    },
    { status: 201 },
  );
const processed = (status = 'processing', reference = 'trx.abc') =>
  Response.json({ status: 'Accepted', message: 'Payment is being processed', code: 202, transaction: { reference, trxref: 'pay_01JTEST', status } }, { status: 202 });
const retrieved = (tx: Record<string, unknown>) =>
  Response.json(
    { status: 'OK', message: 'Transaction retrieved', code: 200, transaction: { reference: 'trx.abc', trxref: 'pay_01JTEST', amount: 2500, currency: 'XAF', ...tx } },
    { status: 200 },
  );
const notFound = () => Response.json({ code: 404, status: 'Not Found', message: 'Payment Not Found' }, { status: 404 });
const timeout = () => {
  throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
};

describe('Notch Pay connector (aggregator, mobile money)', () => {
  it('creates the payment under our reference, then processes it by Notch Pay\'s reference on the MTN channel', async () => {
    const { fn, calls } = mockFetch({ 'POST /payments': () => created(), 'POST /payments/': () => processed() });
    const c = new NotchPayConnector({ ...config, operator: 'mtn_momo', fetch: fn });
    assert.equal(c.operator, 'mtn_momo');
    assert.deepEqual(c.currencies, ['XAF']);
    assert.equal(c.livemode, false, 'a pk_test_ key is the test mode');
    assert.equal(new NotchPayConnector({ ...config, operator: 'mtn_momo', publicKey: 'pk_test.abc' }).livemode, false, 'a pk_test. key is the test mode');
    assert.equal(new NotchPayConnector({ ...config, operator: 'mtn_momo', publicKey: 'pk.abc' }).livemode, true, 'any other key is live');
    assert.equal(c.name, 'mtn_momo via Notch Pay (CM)');
    const r = await c.initiate(req());
    assert.deepEqual(r, { operatorReference: 'trx.abc', status: 'pending' }, 'no redirectUrl: the customer never gets Notch Pay\'s page');
    assert.equal(calls.length, 2);
    const [create, process] = calls;
    assert.equal(create!.url.pathname, '/payments');
    assert.equal((create!.init.headers as Record<string, string>).Authorization, 'pk_test_abc');
    assert.deepEqual(create!.body, { amount: 2500, currency: 'XAF', phone: '+237670000000', reference: 'pay_01JTEST', description: 'Order 42' });
    assert.equal(process!.init.method, 'POST');
    assert.equal(process!.url.pathname, '/payments/trx.abc', 'Notch Pay answers 404 to our reference');
    assert.deepEqual(process!.body, { channel: 'cm.mtn', data: { phone: '+237670000000' } });
  });

  it('uses the Orange channel, and a live key is live', async () => {
    const { fn, calls } = mockFetch({ 'POST /payments': () => created(), 'POST /payments/': () => processed() });
    const c = new NotchPayConnector({ publicKey: 'pk_live_abc', country: 'cm', operator: 'orange_money', fetch: fn });
    assert.equal(c.livemode, true);
    await c.initiate(req({ phone: '+237690000000' }));
    assert.deepEqual(calls[1]!.body, { channel: 'cm.orange', data: { phone: '+237690000000' } });
  });

  it('refuses an operator or country the registry does not list', () => {
    assert.throws(() => new NotchPayConnector({ ...config, operator: 'wave' }), /does not carry wave in CM/);
    assert.throws(() => new NotchPayConnector({ ...config, country: 'SN', operator: 'orange_money' }), /does not carry orange_money in SN/);
  });

  it('builds one connector per registry operator, and one per requested operator', () => {
    assert.deepEqual(
      notchPayConnectors({ ...config }).map((c) => c.operator),
      ['mtn_momo', 'orange_money'],
    );
    assert.deepEqual(
      notchPayConnectors({ ...config, operators: ['orange_money'] }).map((c) => c.operator),
      ['orange_money'],
    );
    assert.throws(() => notchPayConnectors({ ...config, country: 'GH' }), /no operator for GH/);
  });

  it('every route of the registry builds a connector', () => {
    const manifest = CONNECTOR_REGISTRY.find((c) => c.id === 'notchpay');
    assert.equal(manifest?.status, 'experimental');
    for (const route of manifest?.routes ?? []) {
      for (const operator of route.operators) {
        const c = new NotchPayConnector({ ...config, country: route.country!, operator });
        assert.deepEqual(c.currencies, [route.currency]);
      }
    }
  });

  it('derives the reference sent at creation from our id in a fixed way', () => {
    assert.equal(notchPayReference('pay_01JTEST'), 'pay_01JTEST');
    assert.equal(notchPayReference('pay_01J.x=y'), 'pay_01J-x-y');
    assert.match(notchPayReference('pay_01J ü/é'), /^[A-Za-z0-9_-]+$/);
  });

  it('maps every status, checking the amount and currency before success', async () => {
    let answer: Response = retrieved({ status: 'complete' });
    const { fn, calls } = mockFetch({ 'GET /payments/': () => answer });
    const c = new NotchPayConnector({ ...config, operator: 'mtn_momo', fetch: fn });
    assert.deepEqual(await c.getStatus(req(), 'trx.abc'), { operatorReference: 'trx.abc', status: 'succeeded' });
    assert.equal(calls[0]!.url.pathname, '/payments/trx.abc', 'read by Notch Pay\'s reference');

    answer = retrieved({ status: 'complete', amount: 3000 });
    assert.equal((await c.getStatus(req(), 'trx.abc'))?.status, 'succeeded', 'a higher amount still succeeds');

    answer = retrieved({ status: 'complete', amount: '2500' });
    assert.equal((await c.getStatus(req(), 'trx.abc'))?.status, 'succeeded', 'an amount written as a string is read');

    answer = retrieved({ status: 'complete', amount: 2000 });
    const short = await c.getStatus(req(), 'trx.abc');
    assert.equal(short?.status, 'failed', 'a lower amount is not a payment');
    assert.equal(short?.failureCode, 'operator_error');
    assert.match(short?.failureMessage ?? '', /2000 XAF, expected 2500 XAF/);

    answer = retrieved({ status: 'complete', amount: undefined });
    assert.equal((await c.getStatus(req(), 'trx.abc'))?.status, 'failed', 'a missing amount is not a payment');

    answer = retrieved({ status: 'complete', currency: 'XOF' });
    assert.equal((await c.getStatus(req(), 'trx.abc'))?.status, 'failed', 'a different currency is not a payment');

    answer = retrieved({ status: 'failed', reason: 'Insufficient funds' });
    assert.deepEqual(await c.getStatus(req(), 'trx.abc'), {
      operatorReference: 'trx.abc',
      status: 'failed',
      failureCode: 'insufficient_funds',
      failureMessage: 'Insufficient funds',
    });

    answer = retrieved({ status: 'failed' });
    assert.deepEqual(await c.getStatus(req(), 'trx.abc'), { operatorReference: 'trx.abc', status: 'failed', failureCode: 'operator_error', failureMessage: 'Payment failed' });

    answer = retrieved({ status: 'canceled' });
    assert.equal((await c.getStatus(req(), 'trx.abc'))?.failureCode, 'rejected_by_user');

    answer = retrieved({ status: 'expired' });
    assert.equal((await c.getStatus(req(), 'trx.abc'))?.failureCode, 'timeout');

    for (const status of ['pending', 'processing', 'brand-new-status', undefined]) {
      answer = retrieved({ status });
      assert.deepEqual(await c.getStatus(req(), 'trx.abc'), { operatorReference: 'trx.abc', status: 'pending' }, String(status));
    }
  });

  it('reads a payment named `payment` instead of `transaction`', async () => {
    const { fn } = mockFetch({
      'GET /payments/': () => Response.json({ code: 200, payment: { reference: 'trx.abc', status: 'complete', amount: 2500, currency: 'XAF' } }),
    });
    const c = new NotchPayConnector({ ...config, operator: 'mtn_momo', fetch: fn });
    assert.deepEqual(await c.getStatus(req(), 'trx.abc'), { operatorReference: 'trx.abc', status: 'succeeded' });
  });

  it('keeps the payment pending when the answer to process is lost or refused with a 403', async () => {
    let processAnswer: () => Response = timeout;
    const { fn } = mockFetch({ 'POST /payments': () => created(), 'POST /payments/': () => processAnswer(), 'GET /payments/': () => retrieved({ status: 'processing' }) });
    const c = new NotchPayConnector({ ...config, operator: 'mtn_momo', fetch: fn });
    assert.equal((c as { idempotentInitiate?: boolean }).idempotentInitiate, undefined, 'the engine never retries a payment');
    assert.equal((c as { findByRequestId?: unknown }).findByRequestId, undefined, 'Notch Pay cannot find a payment by our reference');
    assert.deepEqual(await c.initiate(req()), { operatorReference: 'trx.abc', status: 'pending' }, 'a timeout on process: the lookup decides');
    processAnswer = () => new Response('busy', { status: 502 });
    assert.deepEqual(await c.initiate(req()), { operatorReference: 'trx.abc', status: 'pending' }, 'a 5xx on process: the lookup decides');
    assert.deepEqual(await c.getStatus(req(), 'trx.abc'), { operatorReference: 'trx.abc', status: 'pending' });
  });

  it('after a 403 on process, reads the payment once to tell a payment already processing from a key without permission', async () => {
    const forbidden = () => Response.json({ code: 403, message: 'You are not authorized to perform this action' }, { status: 403 });
    let lookup: () => Response = () => retrieved({ status: 'processing' });
    const { fn, calls } = mockFetch({ 'POST /payments': () => created(), 'POST /payments/': forbidden, 'GET /payments/': () => lookup() });
    const c = new NotchPayConnector({ ...config, operator: 'mtn_momo', fetch: fn });

    assert.deepEqual(await c.initiate(req()), { operatorReference: 'trx.abc', status: 'pending' }, 'processing: already on its way');
    assert.equal(calls.filter((call) => call.init.method === 'GET').length, 1, 'one lookup, no more');

    lookup = () => retrieved({ status: 'pending' });
    await assert.rejects(c.initiate(req()), (e: ConnectorError) => !e.retryable && !e.maybeReceived && /403/.test(e.message), 'still pending: nothing was processed');

    lookup = () => retrieved({ status: 'complete' });
    assert.deepEqual(await c.initiate(req()), { operatorReference: 'trx.abc', status: 'pending' }, 'another status: the lookup decides later');

    lookup = () => new Response('busy', { status: 503 });
    assert.deepEqual(await c.initiate(req()), { operatorReference: 'trx.abc', status: 'pending' }, 'a failed lookup: keep pending');

    lookup = timeout;
    assert.deepEqual(await c.initiate(req()), { operatorReference: 'trx.abc', status: 'pending' }, 'a lost lookup: keep pending');
  });

  it('never treats an error on create as a lost answer, except the 409, and never processes after it', async () => {
    let createAnswer: () => Response = () => created();
    const { fn, calls } = mockFetch({ 'POST /payments': () => createAnswer(), 'POST /payments/': () => processed() });
    const c = new NotchPayConnector({ ...config, operator: 'mtn_momo', fetch: fn });

    createAnswer = timeout;
    await assert.rejects(c.initiate(req()), (e: ConnectorError) => e.retryable && !e.maybeReceived, 'a timeout on create prompted nobody');

    createAnswer = () => new Response('busy', { status: 503 });
    await assert.rejects(c.initiate(req()), (e: ConnectorError) => e.retryable && !e.maybeReceived);

    createAnswer = () => Response.json({ code: 422, message: 'Validation failed', errors: { amount: ['Amount must be at least 100'] } }, { status: 422 });
    await assert.rejects(c.initiate(req()), (e: ConnectorError) => !e.retryable && !e.maybeReceived && /422/.test(e.message));

    createAnswer = () => Response.json({ code: 201, transaction: { status: 'pending' } }, { status: 201 });
    await assert.rejects(c.initiate(req()), (e: ConnectorError) => !e.retryable && !e.maybeReceived && /no payment reference/.test(e.message), 'no reference: nothing to process');

    createAnswer = () => Response.json({ code: 409, status: 'Conflict', message: 'A payment with this reference already exists' }, { status: 409 });
    await assert.rejects(c.initiate(req()), (e: ConnectorError) => !e.retryable && e.maybeReceived && /409/.test(e.message));

    assert.equal(calls.filter((x) => x.url.pathname !== '/payments').length, 0, 'the process step was never called');
  });

  it('treats a 429 or another 4xx on process as not processed, and reads an immediate failure', async () => {
    let answer: Response = new Response('slow down', { status: 429 });
    const { fn } = mockFetch({ 'POST /payments': () => created(), 'POST /payments/': () => answer });
    const c = new NotchPayConnector({ ...config, operator: 'mtn_momo', fetch: fn });
    await assert.rejects(c.initiate(req()), (e: ConnectorError) => e.retryable && !e.maybeReceived, 'a 429 was not processed');
    answer = Response.json({ code: 422, message: 'Validation failed', errors: { 'data.phone': ['Phone number is required'] } }, { status: 422 });
    await assert.rejects(c.initiate(req()), (e: ConnectorError) => !e.retryable && !e.maybeReceived);
    answer = new Response('not json', { status: 202 });
    assert.deepEqual(await c.initiate(req()), { operatorReference: 'trx.abc', status: 'pending' }, 'accepted with an unreadable body: the lookup decides');
    answer = processed('failed');
    assert.equal((await c.initiate(req())).status, 'failed', 'a payment failed at once is failed');
  });

  it('never turns a lookup error into a failure: 5xx retryable, 404 and 401 reported', async () => {
    let answer: Response = new Response('busy', { status: 500 });
    const { fn } = mockFetch({ 'GET /payments/': () => answer });
    const c = new NotchPayConnector({ ...config, operator: 'mtn_momo', fetch: fn });
    await assert.rejects(c.getStatus(req(), 'trx.abc'), (e: ConnectorError) => e.retryable && !e.maybeReceived);
    answer = notFound();
    await assert.rejects(c.getStatus(req(), 'trx.abc'), (e: ConnectorError) => /404/.test(e.message));
    answer = Response.json({ code: 401, message: 'Invalid API key' }, { status: 401 });
    await assert.rejects(c.getStatus(req(), 'trx.abc'), (e: ConnectorError) => !e.retryable && /401/.test(e.message));
  });

  it('maps failure reasons to failure codes and keeps unknown ones as operator_error', () => {
    assert.equal(failureCode('Insufficient balance'), 'insufficient_funds');
    assert.equal(failureCode('Transaction canceled by the customer'), 'rejected_by_user');
    assert.equal(failureCode('Request timed out'), 'timeout');
    assert.equal(failureCode('Something new'), 'operator_error');
    assert.equal(failureCode(undefined), 'operator_error');
  });

  it('refuses payouts and refunds for now', async () => {
    const c = new NotchPayConnector({ ...config, operator: 'mtn_momo', fetch: mockFetch({}).fn });
    assert.equal(c.supportsPayouts, false);
    await assert.rejects(c.initiate(req({ kind: 'payout' })), /payout is not supported/);
    await assert.rejects(c.initiate(req({ kind: 'refund' })), /refund is not supported/);
  });

  it('runs end to end in the engine: pending, then succeeded', async () => {
    let polls = 0;
    const { fn } = mockFetch({
      'POST /payments': () => created('trx.e2e'),
      'POST /payments/trx.e2e': () => processed('processing', 'trx.e2e'),
      'GET /payments/trx.e2e': () => {
        polls++;
        return polls < 2
          ? retrieved({ reference: 'trx.e2e', status: 'processing' })
          : retrieved({ reference: 'trx.e2e', status: 'complete', amount: 2500, currency: 'XAF' });
      },
    });
    const engine = new Engine({
      connectors: notchPayConnectors({ ...config, fetch: fn }),
      logger: silentLogger,
      pollIntervalMs: 5,
      maxPollIntervalMs: 10,
    });
    const { transaction } = await engine.execute('payment', { amount: 2500, currency: 'XAF', phone: '+237690000000', operator: 'orange_money' });
    assert.equal(transaction.status, 'pending');
    const deadline = Date.now() + 2000;
    let tx = transaction;
    while (tx.status === 'pending' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
      tx = await engine.get(transaction.id);
    }
    engine.close();
    assert.equal(tx.status, 'succeeded');
    assert.equal(tx.operator_reference, 'trx.e2e');
  });
});
