import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MemoryStore, newId, type Transaction } from '@nativia/passerelle-core';
import { ReconciliationEngine } from './reconciliation-engine.js';
import { ReconciliationScheduler } from './reconciliation-scheduler.js';

const ACCOUNT = 'acct_default';
const OPERATOR = 'mtn_momo' as const;
const NOW = new Date('2026-12-21T08:00:00.000Z');
const OCCURRED = '2026-12-20T12:00:00.000Z';

function world(retryDelayMs = 1000) {
  const clock = { now: new Date(NOW) };
  const store = new MemoryStore();
  const engine = new ReconciliationEngine({ store, now: () => clock.now, retryDelayMs });
  const scheduler = new ReconciliationScheduler({
    engine,
    targets: [{ operator: OPERATOR, lookback_days: 2, max_attempts: 2 }],
    now: () => clock.now,
    leaseMs: 10_000,
    intervalMs: 60_000,
  });
  return { clock, store, engine, scheduler };
}

function tx(): Transaction {
  return {
    id: newId('pay'),
    object: 'payment',
    account_id: ACCOUNT,
    amount: 10000,
    currency: 'XAF',
    operator: OPERATOR,
    phone: '+237670000123',
    status: 'pending',
    failure_code: null,
    failure_message: null,
    reference: 'CMD-1',
    description: null,
    metadata: {},
    operator_reference: 'OP-1',
    payment_id: null,
    amount_refunded: 0,
    next_action: null,
    livemode: false,
    created_at: OCCURRED,
    expires_at: OCCURRED,
    updated_at: OCCURRED,
  };
}

async function seed(engine: ReconciliationEngine, store: MemoryStore) {
  const t = tx();
  await store.save(t);
  await engine.importStatement(ACCOUNT, {
    operator: OPERATOR,
    period_start: '2026-12-20T00:00:00.000Z',
    period_end: '2026-12-21T00:00:00.000Z',
    entries: [
      {
        kind: 'payment',
        status: 'succeeded',
        amount: 10000,
        currency: 'XAF',
        occurred_at: OCCURRED,
        operator_reference: 'OP-1',
        reference: 'CMD-1',
        phone: '+237670000123',
      },
    ],
  });
  return t;
}

describe('ReconciliationScheduler', () => {
  test('reconciles a statement once, then skips it while nothing changes', async () => {
    const { engine, store, scheduler } = world();
    const t = await seed(engine, store);
    const first = await scheduler.runOnce();
    assert.equal(first.attempts.length, 1);
    assert.equal(first.attempts[0]!.claimed, true);
    assert.equal(first.attempts[0]!.trigger, 'scheduled');
    assert.equal(first.attempts[0]!.status, 'completed');
    assert.equal(first.completed, 1);
    assert.equal(first.failed, 0);
    assert.equal(first.errors.length, 0);
    assert.equal((await store.get(t.id))!.status, 'succeeded');
    const runs = await engine.listRuns(ACCOUNT);
    assert.equal(runs.length, 1);
    assert.equal(runs[0]!.trigger, 'scheduled');
    assert.ok(runs[0]!.dedupe_key?.startsWith('scheduled:mtn_momo:'));
    assert.equal(runs[0]!.attempts, 1);

    const second = await scheduler.runOnce();
    assert.equal(second.attempts.length, 1);
    assert.equal(second.attempts[0]!.claimed, false);
    assert.equal(second.completed, 0);
    assert.equal(second.skipped, 1);
    assert.equal((await engine.listRuns(ACCOUNT)).length, 1);
    assert.equal((await engine.listRuns(ACCOUNT))[0]!.status, 'completed');
  });

  test('a failed attempt is retried after its delay with the same run, then completes', async () => {
    const { engine, store, scheduler, clock } = world();
    const t = await seed(engine, store);
    const original = store.listStatementEntries.bind(store);
    let failures = 1;
    store.listStatementEntries = async (statementId: string) => {
      if (failures-- > 0) throw new Error('disk offline');
      return original(statementId);
    };

    const first = await scheduler.runOnce();
    assert.equal(first.failed, 1);
    assert.equal(first.attempts[0]!.status, 'failed');
    assert.match(first.attempts[0]!.error ?? '', /disk offline/);
    const afterFirst = (await engine.listRuns(ACCOUNT))[0]!;
    assert.equal(afterFirst.attempts, 1);
    assert.equal(afterFirst.status, 'failed');
    assert.ok(afterFirst.next_attempt_at);
    assert.equal((await store.get(t.id))!.status, 'pending');

    // Before the retry delay the scheduler does not touch it again.
    const tooEarly = await scheduler.runOnce();
    assert.equal(tooEarly.failed, 0);
    assert.equal((await engine.listRuns(ACCOUNT))[0]!.attempts, 1);

    clock.now = new Date(NOW.getTime() + 1500);
    const retried = await scheduler.runOnce();
    assert.equal(retried.completed, 1);
    assert.equal(retried.attempts[0]!.claimed, true);
    assert.equal(retried.attempts[0]!.trigger, 'scheduled');
    const after = await engine.listRuns(ACCOUNT);
    assert.equal(after.length, 1, 'same run, not a new one');
    assert.equal(after[0]!.attempts, 2);
    assert.equal(after[0]!.status, 'completed');
    assert.equal((await store.get(t.id))!.status, 'succeeded');
    assert.equal(after[0]!.dedupe_key !== null, true);
  });

  test('after max_attempts a failed run stays failed and is not retried forever', async () => {
    const { engine, store, scheduler, clock } = world();
    await seed(engine, store);
    store.listStatementEntries = async () => {
      throw new Error('statement storage unavailable');
    };
    await scheduler.runOnce();
    let run = (await engine.listRuns(ACCOUNT))[0]!;
    assert.equal(run.attempts, 1);
    clock.now = new Date(clock.now.getTime() + 1500);
    const second = await scheduler.runOnce();
    assert.equal(second.failed, 1);
    run = (await engine.listRuns(ACCOUNT))[0]!;
    assert.equal(run.attempts, 2);
    assert.equal(run.next_attempt_at, null, 'no next attempt after the last one');
    clock.now = new Date(clock.now.getTime() + 1500);
    const third = await scheduler.runOnce();
    assert.equal(third.failed, 0);
    assert.equal(third.completed, 0);
    assert.equal(third.skipped >= 1, true);
    assert.equal((await engine.listRuns(ACCOUNT))[0]!.attempts, 2);
    assert.equal((await engine.listRuns(ACCOUNT))[0]!.status, 'failed');
  });

  test('without a statement it does not create a useless run', async () => {
    const { engine, scheduler } = world();
    const pass = await scheduler.runOnce();
    assert.equal(pass.attempts.length, 0);
    assert.equal(pass.skipped, 1);
    assert.equal((await engine.listRuns(ACCOUNT)).length, 0);
  });
});
