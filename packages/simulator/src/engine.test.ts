import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { Engine, PasserelleEvent } from '@nativia/passerelle-core';
import type { ApiError } from '@nativia/passerelle-core';
import { ScenarioWebhookPublisher } from './duplicate-publisher.js';
import type { SimulatedNetwork } from './simulator.js';
import { fastEngine, final, waitForEvent } from './testing.js';

let engine: Engine;
afterEach(() => engine?.close());

const pay = (phone: string, extra = {}) => engine.create('payment', { amount: 500, currency: 'XAF', phone, ...extra });

describe('engine with the simulator', () => {
  it('collects a payment and detects the Cameroonian operator from the number', async () => {
    ({ engine } = fastEngine());
    const tx = await pay('+237 6 70 00 00 00');
    assert.equal(tx.status, 'pending');
    assert.equal(tx.operator, 'mtn_momo');
    assert.equal(tx.phone, '+237670000000');
    assert.equal(tx.livemode, false);
    assert.match(tx.id, /^pay_/);
    const done = await final(engine, tx);
    assert.equal(done.status, 'succeeded');
    assert.equal((await engine.get(tx.id)).status, 'succeeded');
  });

  it('detects Orange Money Cameroon', async () => {
    ({ engine } = fastEngine());
    assert.equal((await pay('+237690000000')).operator, 'orange_money');
    assert.equal((await pay('+237655000000')).operator, 'orange_money');
    assert.equal((await pay('+237680000000')).operator, 'mtn_momo');
  });

  for (const [suffix, status, code] of [
    ['0001', 'failed', 'insufficient_funds'],
    ['0002', 'failed', 'rejected_by_user'],
    ['0003', 'expired', 'timeout'],
    ['0007', 'failed', 'limit_exceeded'],
  ] as const) {
    it(`scenario ${suffix} ends ${status} (${code})`, async () => {
      ({ engine } = fastEngine());
      const done = await final(engine, await pay(`+23767000${suffix}`));
      assert.equal(done.status, status);
      assert.equal(done.failure_code, code);
    });
  }

  it('fails at once for an invalid account', async () => {
    ({ engine } = fastEngine());
    const tx = await pay('+237670000006');
    assert.equal(tx.status, 'failed');
    assert.equal(tx.failure_code, 'invalid_account');
  });

  it('retries when the operator is flaky', async () => {
    ({ engine } = fastEngine());
    const done = await final(engine, await pay('+237670000004'));
    assert.equal(done.status, 'succeeded');
  });

  it('gives up with operator_error when retries are exhausted', async () => {
    ({ engine } = fastEngine({ initiateRetries: 1 }));
    await assert.rejects(pay('+237670000004'), (e: ApiError) => e.status === 502 && e.type === 'operator_error');
  });

  it('publishes the duplicate webhook scenario twice, with the same event id', async () => {
    const seen: string[] = [];
    const spy = { publish: (e: PasserelleEvent) => seen.push(e.id) };
    ({ engine } = fastEngine({ publishers: [new ScenarioWebhookPublisher(spy, 50)] }));
    await final(engine, await pay('+237670000005'));
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(seen.length, 2);
    assert.equal(seen[0], seen[1], 'same event id, so receivers can deduplicate');
  });

  it('keeps a payment whose answer was lost, finds it by id and completes it', async () => {
    ({ engine } = fastEngine());
    const tx = await pay('+237670000010');
    assert.equal(tx.status, 'pending', 'not reported as failed: the operator may have it');
    assert.equal(tx.operator_reference, null);
    const done = await final(engine, tx);
    assert.equal(done.status, 'succeeded');
    assert.match(done.operator_reference ?? '', /^sim_/);
  });

  it('fails with operator_unavailable when the operator never got the lost request', async () => {
    const { engine: e, network } = fastEngine({ unknownOutcomeGraceMs: 40 });
    engine = e;
    const tx = await pay('+237670000010');
    network.byRequestId.clear(); // as if the request had never arrived
    const done = await final(engine, tx);
    assert.equal(done.status, 'failed');
    assert.equal(done.failure_code, 'operator_unavailable');
  });

  it('answers 502 when the operator cannot be reached at all', async () => {
    ({ engine } = fastEngine());
    await assert.rejects(pay('+237670000011'), (e: ApiError) => e.status === 502 && e.type === 'operator_error');
  });

  it('keeps polling through a status API outage', async () => {
    ({ engine } = fastEngine());
    const done = await final(engine, await pay('+237670000012'));
    assert.equal(done.status, 'succeeded');
  });

  it('publishes the late webhook scenario after the status changed', async () => {
    const seen: number[] = [];
    const spy = { publish: () => seen.push(Date.now()) };
    ({ engine } = fastEngine({ publishers: [new ScenarioWebhookPublisher(spy, 50, 100)] }));
    const done = await final(engine, await pay('+237670000013'));
    assert.equal(done.status, 'succeeded');
    assert.equal(seen.length, 0, 'not yet');
    await new Promise((r) => setTimeout(r, 160));
    assert.equal(seen.length, 1);
  });

  it('emits exactly one final event when refresh and polling race', async () => {
    ({ engine } = fastEngine());
    const tx = await pay('+237670000000');
    const ids: string[] = [];
    engine.onEvent((e) => e.data.id === tx.id && ids.push(e.id));
    await new Promise((r) => setTimeout(r, 40));
    await Promise.all([engine.refresh(tx.id), engine.refresh(tx.id), engine.refresh(tx.id)]);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(ids.length, 1);
  });

  it('calls the operator once for concurrent requests with the same Idempotency-Key', async () => {
    ({ engine } = fastEngine());
    const input = { amount: 500, currency: 'XAF' as const, phone: '+237670000009' };
    const results = await Promise.allSettled([
      engine.execute('payment', input, { idempotencyKey: 'order-1' }),
      engine.execute('payment', input, { idempotencyKey: 'order-1' }),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    assert.equal(ok.length, 1, 'the second one is refused while the first is in flight');
    const replay = await engine.execute('payment', input, { idempotencyKey: 'order-1' });
    assert.equal(replay.replayed, true);
    assert.equal(replay.transaction.id, (ok[0] as PromiseFulfilledResult<{ transaction: { id: string } }>).value.transaction.id);
    await assert.rejects(engine.execute('payment', { ...input, amount: 600 }, { idempotencyKey: 'order-1' }), (e: ApiError) => e.status === 409);
  });

  it('sets expires_at from expireAfterMs', async () => {
    ({ engine } = fastEngine({ expireAfterMs: 60_000 }));
    const tx = await pay('+237670000009');
    assert.equal(Date.parse(tx.expires_at) - Date.parse(tx.created_at), 60_000);
  });

  it('waits for a manual decision', async () => {
    const { engine: e, network } = fastEngine();
    engine = e;
    const tx = await pay('+237670000009');
    await new Promise((r) => setTimeout(r, 60));
    assert.equal((await engine.get(tx.id)).status, 'pending');
    assert.ok(network.resolve((await engine.get(tx.id)).operator_reference!, 'succeeded'));
    assert.equal((await engine.refresh(tx.id)).status, 'succeeded');
  });

  it('never guesses "expired": an unanswered payment becomes unconfirmed, then follows the operator (ADR 0014)', async () => {
    let network: SimulatedNetwork;
    ({ engine, network } = fastEngine({ expireAfterMs: 50 }));
    const tx = await pay('+237670000009');
    const unconfirmed = await waitForEvent(engine, tx.id);
    assert.equal(unconfirmed.type, 'payment.unconfirmed');
    assert.equal(unconfirmed.data.status, 'unconfirmed');
    assert.equal(unconfirmed.data.failure_code, null);

    // The customer approves late on their phone: the money moved, Passerelle says so.
    const settled = final(engine, tx);
    network.resolve(unconfirmed.data.operator_reference!, 'succeeded');
    assert.equal((await settled).status, 'succeeded');
    assert.deepEqual(
      (await engine.listTransitions(tx.id)).map((t) => `${t.from ?? 'new'}>${t.to} (${t.source})`),
      ['new>pending (api)', 'pending>unconfirmed (timer)', 'unconfirmed>succeeded (operator)'],
    );
  });

  it('expires when the operator itself confirms the timeout', async () => {
    ({ engine } = fastEngine());
    const done = await final(engine, await pay('+237670000003'));
    assert.equal(done.status, 'expired');
    assert.equal(done.failure_code, 'timeout');
    assert.deepEqual(
      (await engine.listTransitions(done.id)).map((t) => t.to),
      ['pending', 'expired'],
    );
  });

  it('stops checking an unconfirmed transaction after the reconciliation window, and a refresh settles it', async () => {
    let network: SimulatedNetwork;
    ({ engine, network } = fastEngine({ expireAfterMs: 20, reconcileWindowMs: 30 }));
    const tx = await pay('+237670000009');
    const unconfirmed = (await waitForEvent(engine, tx.id)).data;
    await new Promise((r) => setTimeout(r, 120));
    network.resolve(unconfirmed.operator_reference!, 'failed');
    await new Promise((r) => setTimeout(r, 60));
    assert.equal((await engine.get(tx.id)).status, 'unconfirmed', 'no automatic check after the window');
    const refreshed = await engine.refresh(tx.id);
    assert.equal(refreshed.status, 'failed');
    assert.equal((await engine.listTransitions(tx.id)).at(-1)!.source, 'manual');
  });

  it('keeps accounts apart (ADR 0015)', async () => {
    ({ engine } = fastEngine());
    const mine = await engine.execute('payment', { amount: 500, currency: 'XAF', phone: '+237670000000' }, { idempotencyKey: 'order-1' });
    const theirs = await engine.execute(
      'payment',
      { amount: 500, currency: 'XAF', phone: '+237670000000' },
      { idempotencyKey: 'order-1', account: 'acct_other' },
    );
    assert.equal(mine.transaction.account_id, 'acct_default');
    assert.equal(theirs.transaction.account_id, 'acct_other');
    assert.equal(theirs.replayed, false, 'the same key in another account is another request');
    await assert.rejects(engine.get(theirs.transaction.id, 'acct_default'), /No transaction/);
    assert.deepEqual((await engine.list('payment', 10, 'acct_other')).map((t) => t.id), [theirs.transaction.id]);
  });

  it('sends payouts', async () => {
    ({ engine } = fastEngine());
    const tx = await engine.create('payout', { amount: 2000, currency: 'KES', phone: '+254700000000', operator: 'mpesa' });
    assert.match(tx.id, /^po_/);
    assert.equal((await final(engine, tx)).status, 'succeeded');
  });

  it('validates input', async () => {
    ({ engine } = fastEngine());
    const bad = async (input: object, param: string) =>
      assert.rejects(engine.create('payment', input as never), (e: ApiError) => e.status === 400 && e.param === param);
    await bad({ amount: 0, currency: 'XAF', phone: '+237670000000' }, 'amount');
    await bad({ amount: 10.5, currency: 'XAF', phone: '+237670000000' }, 'amount');
    await bad({ amount: 10, currency: 'fcfa', phone: '+237670000000' }, 'currency');
    await bad({ amount: 10, currency: 'XAF', phone: '670000000' }, 'phone');
    await bad({ amount: 10, currency: 'XAF', phone: '+221770000000' }, 'operator');
    await bad({ amount: 10, currency: 'XAF', phone: '+237670000000', operator: 'paypal' }, 'operator');
    await bad({ amount: 10, currency: 'XAF', phone: '+237670000000', metadata: { n: 1 } }, 'metadata');
  });

  it('refuses operators without a connector', async () => {
    const { engine: e, network } = fastEngine();
    e.close();
    const { Engine } = await import('@nativia/passerelle-core');
    engine = new Engine({ connectors: [network.connector('mtn_momo')] });
    await assert.rejects(pay('+237690000000'), (e: ApiError) => e.type === 'operator_not_supported');
  });
});
