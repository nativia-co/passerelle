import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test, type TestContext } from 'node:test';
import { Engine } from '../application/engine.js';
import { newId } from '../domain/ids.js';
import type { Transaction, Transition } from '../domain/transaction.js';
import type { Connector } from '../ports/connector.js';
import { DELIVERY_LEASE_MS, type Store } from '../ports/store.js';
import { MemoryStore } from './memory-store.js';
import { SqliteStore } from './sqlite-store.js';

const dir = mkdtempSync(join(tmpdir(), 'passerelle-store-'));
// Windows refuses to delete a file that is still open: the contract's file stores are closed before the folder goes.
const opened: SqliteStore[] = [];
after(() => {
  for (const store of opened) store.close();
  rmSync(dir, { recursive: true, force: true });
});

function tx(over: Partial<Transaction> = {}): Transaction {
  const now = new Date().toISOString();
  return {
    id: newId('pay'),
    object: 'payment',
    account_id: 'acct_default',
    amount: 15000,
    currency: 'XAF',
    operator: 'mtn_momo',
    phone: '+237670000000',
    status: 'pending',
    failure_code: null,
    failure_message: null,
    reference: 'CMD-1042',
    description: null,
    metadata: { order: '1042' },
    operator_reference: null,
    payment_id: null,
    amount_refunded: 0,
    next_action: null,
    livemode: false,
    created_at: now,
    expires_at: now,
    updated_at: now,
    ...over,
  };
}

// Every store must pass the same contract, so the engine behaves the same whatever is plugged in.
const stores: [string, () => Store][] = [
  ['MemoryStore', () => new MemoryStore()],
  ['SqliteStore (:memory:)', () => new SqliteStore(':memory:')],
  [
    'SqliteStore (file)',
    () => {
      const store = new SqliteStore(join(dir, `${newId('db')}.db`));
      opened.push(store);
      return store;
    },
  ],
];

for (const [name, make] of stores) {
  describe(`${name} contract`, () => {
    test('saves, reads back and returns copies', async () => {
      const s = make();
      const t = tx();
      await s.save(t);
      const got = await s.get(t.id);
      assert.deepEqual(got, t);
      got!.metadata.order = 'changed';
      assert.equal((await s.get(t.id))!.metadata.order, '1042');
      assert.equal(await s.get('pay_missing'), null);
    });

    test('save replaces an existing transaction', async () => {
      const s = make();
      const t = tx();
      await s.save(t);
      await s.save({ ...t, status: 'failed', failure_code: 'timeout' });
      assert.equal((await s.get(t.id))!.failure_code, 'timeout');
      assert.equal((await s.listOpen()).length, 0);
    });

    test('saveIfStatus is a compare and set', async () => {
      const s = make();
      const t = tx();
      await s.save(t);
      assert.equal(await s.saveIfStatus({ ...t, status: 'succeeded' }, 'pending'), true);
      assert.equal(await s.saveIfStatus({ ...t, status: 'failed' }, 'pending'), false);
      assert.equal((await s.get(t.id))!.status, 'succeeded');
      assert.equal(await s.saveIfStatus(tx(), 'pending'), false, 'unknown id');
    });

    test('lists by kind, newest first, with a limit', async () => {
      const s = make();
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        const t = tx({ id: `pay_${String(i).padStart(26, '0')}` });
        ids.push(t.id);
        await s.save(t);
      }
      await s.save(tx({ id: 'po_00000000000000000000000001', object: 'payout' }));
      const list = await s.list('acct_default', 'payment', 3);
      assert.deepEqual(
        list.map((t) => t.id),
        ids.slice(2).reverse(),
      );
      assert.equal((await s.list('acct_default', 'payout', 10)).length, 1);
    });

    test('lists open transactions only: pending and unconfirmed', async () => {
      const s = make();
      const a = tx();
      const b = tx({ status: 'unconfirmed' });
      await s.save(a);
      await s.save(b);
      await s.save(tx({ status: 'succeeded' }));
      await s.save(tx({ status: 'expired' }));
      assert.deepEqual((await s.listOpen()).map((t) => t.id).sort(), [a.id, b.id].sort());
    });

    test('writes transitions with the status change, never when the compare and set loses', async () => {
      const s = make();
      const t = tx();
      await s.save(t, line(t, null, 'pending'));
      assert.equal(await s.saveIfStatus({ ...t, status: 'unconfirmed' }, 'pending', line(t, 'pending', 'unconfirmed')), true);
      assert.equal(await s.saveIfStatus({ ...t, status: 'failed' }, 'pending', line(t, 'pending', 'failed')), false);
      assert.equal(await s.saveIfStatus({ ...t, status: 'succeeded' }, 'unconfirmed', line(t, 'unconfirmed', 'succeeded')), true);
      assert.deepEqual(
        (await s.listTransitions(t.id)).map((x) => `${x.from}>${x.to}`),
        ['null>pending', 'pending>unconfirmed', 'unconfirmed>succeeded'],
      );
      assert.deepEqual(await s.listTransitions('pay_missing'), []);
    });

    test('accounts never see each other: lists and idempotency keys', async () => {
      const s = make();
      const mine = tx();
      const theirs = tx({ account_id: 'acct_other' });
      await s.save(mine);
      await s.save(theirs);
      assert.deepEqual((await s.list('acct_default', 'payment', 10)).map((t) => t.id), [mine.id]);
      assert.deepEqual((await s.list('acct_other', 'payment', 10)).map((t) => t.id), [theirs.id]);
      assert.equal(await s.saveSending(tx(), { key: 'order-1', fingerprint: 'f' }), 'saved');
      assert.equal(await s.saveSending(tx({ account_id: 'acct_other' }), { key: 'order-1', fingerprint: 'g' }), 'saved', 'same key');
      assert.equal(await s.getIdempotency('acct_third', 'order-1'), null);
    });

    test('a request being sent holds its key, and only listSending shows it', async () => {
      const s = make();
      const t = tx();
      const claim = { key: 'k1', fingerprint: 'f1' };
      assert.equal(await s.saveSending(t, claim), 'saved');
      assert.equal(await s.saveSending(tx(), claim), 'key_used');
      assert.deepEqual(await s.getIdempotency('acct_default', 'k1'), { fingerprint: 'f1', transactionId: t.id });
      assert.deepEqual(await s.listSending(), [t], 'the second request left nothing behind');
      assert.deepEqual(await s.listSending(t.id), [t]);
      assert.deepEqual(await s.listSending('pay_missing'), []);
      assert.equal(await s.get(t.id), null);
      assert.deepEqual(await s.list('acct_default', 'payment', 10), []);
      assert.deepEqual(await s.listOpen(), []);

      assert.equal(await s.touchSending(t.id, '2027-01-01T00:00:00.000Z'), true);
      assert.equal((await s.listSending(t.id))[0]!.updated_at, '2027-01-01T00:00:00.000Z');

      assert.equal(await s.saveIfStatus(t, 'sending', line(t, null, 'pending')), true);
      assert.deepEqual(await s.get(t.id), t);
      assert.equal((await s.listTransitions(t.id)).length, 1);
      assert.deepEqual(await s.listSending(), []);
      assert.equal(await s.saveIfStatus(t, 'sending'), false, 'visible once');
      assert.equal(await s.touchSending(t.id, t.updated_at), false);
      assert.equal(await s.discardSending(t, 'k1'), false, 'a visible transaction is never deleted');
      assert.ok(await s.get(t.id));
      assert.ok(await s.getIdempotency('acct_default', 'k1'));
    });

    test('a refused request leaves nothing and frees its key', async () => {
      const s = make();
      const t = tx();
      const claim = { key: 'k2', fingerprint: 'f2' };
      await s.saveSending(t, claim);
      assert.equal(await s.discardSending(t, 'k2'), true);
      assert.deepEqual(await s.listSending(), []);
      assert.equal(await s.get(t.id), null);
      assert.equal(await s.getIdempotency('acct_default', 'k2'), null);
      assert.equal(await s.saveSending(tx(), claim), 'saved');
    });

    test('a refund holds its amount on the payment until it fails or is refused', async () => {
      const s = make();
      const payment = tx({ status: 'succeeded', amount: 1000 });
      await s.save(payment);
      const refund = (amount: number, payment_id = payment.id) => tx({ id: newId('re'), object: 'refund', payment_id, amount });
      const refunded = async () => (await s.get(payment.id))!.amount_refunded;

      const paid = refund(400);
      assert.equal(await s.saveSending(paid), 'saved');
      assert.equal(await refunded(), 400);
      assert.equal(await s.saveSending(refund(601), { key: 'r', fingerprint: 'f' }), 'amount_unavailable');
      assert.equal(await refunded(), 400);
      assert.equal(await s.getIdempotency('acct_default', 'r'), null, 'the key stays free');
      assert.deepEqual(await s.listRefunds(payment.id), [], 'not visible while being sent');
      await s.saveIfStatus(paid, 'sending');
      await s.saveIfStatus({ ...paid, status: 'succeeded' }, 'pending');
      assert.equal(await refunded(), 400);

      const refused = refund(600);
      await s.saveSending(refused);
      assert.equal(await refunded(), 1000);
      await s.discardSending(refused);
      assert.equal(await refunded(), 400);

      const failed = refund(600);
      await s.saveSending(failed);
      await s.saveIfStatus(failed, 'sending');
      assert.equal(await s.saveIfStatus({ ...failed, status: 'failed' }, 'pending'), true);
      assert.equal(await s.saveIfStatus({ ...failed, status: 'failed' }, 'pending'), false);
      assert.equal(await refunded(), 400, 'given back once');

      const open = tx({ amount: 1000 });
      await s.save(open);
      assert.equal(await s.saveSending(refund(1, open.id)), 'amount_unavailable', 'only a succeeded payment');
    });

    test('queues an event for each target with the change of status, or not at all', async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      const s = make();
      const p = tx();
      await s.save(p);
      const paid = { ...p, status: 'succeeded' as const };
      const announce = { eventId: 'evt_1', type: 'payment.succeeded' as const, targets: ['a', 'b'] };
      assert.equal(await s.saveIfStatus(paid, 'pending', line(p, 'pending', 'succeeded'), announce), true);
      assert.equal(await s.saveIfStatus(paid, 'pending', line(p, 'pending', 'succeeded'), { ...announce, eventId: 'evt_2' }), false);

      assert.deepEqual(await s.takeDeliveries('a', 10), [], 'whoever wrote it sends it first');
      t.mock.timers.tick(DELIVERY_LEASE_MS);
      for (const target of ['a', 'b']) {
        const delivery = { eventId: 'evt_1', target, transactionId: p.id, type: 'payment.succeeded' as const, attempt: 2 };
        assert.deepEqual((await s.takeDeliveries(target, 10)).map((d) => ({ delivery: { ...d.delivery }, tx: d.tx })), [{ delivery, tx: paid }]);
        assert.deepEqual(await s.takeDeliveries(target, 10), [], 'one server at a time');
      }
    });

    /** Three events that wait, and a way to take what is due. */
    const queued = async (t: TestContext) => {
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      const s = make();
      for (const eventId of ['evt_1', 'evt_2', 'evt_3']) {
        const p = tx();
        await s.save(p);
        await s.saveIfStatus({ ...p, status: 'succeeded' }, 'pending', undefined, { eventId, type: 'payment.succeeded', targets: ['a'] });
        t.mock.timers.tick(1);
      }
      const take = async (limit = 10) =>
        (await s.takeDeliveries('a', limit)).map((d) => d.delivery).sort((x, y) => x.eventId.localeCompare(y.eventId));
      return { s, take, pass: (ms: number) => t.mock.timers.tick(ms) };
    };
    const ids = (list: { eventId: string }[]) => list.map((d) => d.eventId);

    test('tries again when asked, forgets what was accepted, and keeps what was given up', async (t) => {
      const { s, take, pass } = await queued(t);
      pass(DELIVERY_LEASE_MS);
      const [first, second] = await take(2);
      assert.deepEqual(ids([first!, second!]), ['evt_1', 'evt_2'], 'the oldest first');
      const [third] = await take();
      await s.endDelivery(first!, null);
      await s.endDelivery(second!, Infinity);
      await s.endDelivery(third!, 49_999.5); // delays need not be whole numbers
      pass(49_999);
      assert.deepEqual(await take(), []);
      pass(1);
      const [again] = await take();
      assert.deepEqual([again!.eventId, again!.attempt], ['evt_3', 3]);

      await s.endDelivery(again!, 60_000);
      t.mock.timers.setTime(Date.now() - 7 * 86_400_000);
      assert.deepEqual(ids(await take()), ['evt_3'], 'a clock set back does not hold it');
      pass(365 * 86_400_000);
      assert.deepEqual(ids(await take()), ['evt_3'], 'given up for good');
      assert.deepEqual([await s.countOtherDeliveries([]), await s.countOtherDeliveries(['a']), await s.countOtherDeliveries(['b', 'c'])], [1, 0, 1], 'without the one given up');
    });

    test('once another server took an event, only its acceptance counts', async (t) => {
      const { s, take, pass } = await queued(t);
      pass(DELIVERY_LEASE_MS);
      const old = await take();
      pass(DELIVERY_LEASE_MS);
      assert.equal((await take()).length, 3);
      await s.endDelivery(old[0]!, null);
      await s.endDelivery(old[1]!, Infinity);
      await s.endDelivery(old[2]!, 600_000);
      pass(DELIVERY_LEASE_MS);
      assert.deepEqual(ids(await take()), ['evt_2', 'evt_3']);
    });
  });
}

function line(t: Transaction, from: Transition['from'], to: Transition['to']): Transition {
  return {
    id: newId('tr'),
    object: 'transition',
    transaction_id: t.id,
    account_id: t.account_id,
    from,
    to,
    source: 'operator',
    failure_code: null,
    created_at: new Date().toISOString(),
  };
}

describe('SqliteStore on disk', () => {
  test('migrates a file written by the first version, keeping its data', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const file = join(dir, 'v0.db');
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE transactions (id TEXT PRIMARY KEY, object TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL) STRICT;
      CREATE INDEX transactions_object_id ON transactions (object, id DESC);
      CREATE INDEX transactions_pending ON transactions (status) WHERE status = 'pending';
      CREATE TABLE idempotency_keys (key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, transaction_id TEXT NOT NULL) STRICT;
    `);
    const { account_id: _, ...v0 } = tx();
    old.prepare('INSERT INTO transactions VALUES (?, ?, ?, ?)').run(v0.id, 'payment', 'pending', JSON.stringify(v0));
    old.prepare('INSERT INTO idempotency_keys VALUES (?, ?, ?)').run('CMD-1', 'f', v0.id);
    old.close();

    const store = new SqliteStore(file);
    assert.equal(store.schemaVersion, 3);
    assert.deepEqual(await store.listStatements('acct_default'), []);
    assert.equal((await store.get(v0.id))!.account_id, 'acct_default');
    assert.deepEqual((await store.list('acct_default', 'payment', 10)).map((t) => t.id), [v0.id]);
    assert.deepEqual(await store.getIdempotency('acct_default', 'CMD-1'), { fingerprint: 'f', transactionId: v0.id });
    assert.equal((await store.listOpen()).length, 1);
    store.close();
    const again = new SqliteStore(file);
    assert.equal(again.schemaVersion, 3, 'opening twice migrates once');
    again.close();
  });

  test('a file already at schema version 2 receives the reconciliation tables', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const file = join(dir, 'v2.db');
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE transactions (
        id TEXT PRIMARY KEY,
        object TEXT NOT NULL,
        status TEXT NOT NULL,
        account_id TEXT NOT NULL DEFAULT 'acct_default',
        data TEXT NOT NULL
      ) STRICT;
      PRAGMA user_version = 2;
    `);
    old.close();

    const store = new SqliteStore(file);
    assert.equal(store.schemaVersion, 3);
    assert.deepEqual(await store.listStatements('acct_default'), []);
    store.close();
  });

  test('transitions cannot be changed or deleted, even with SQL', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const file = join(dir, 'append-only.db');
    const store = new SqliteStore(file);
    const t = tx();
    await store.save(t, line(t, null, 'pending'));
    store.close();
    const raw = new DatabaseSync(file);
    assert.throws(() => raw.exec("UPDATE transitions SET data = '{}'"), /append only/);
    assert.throws(() => raw.exec('DELETE FROM transitions'), /append only/);
    raw.close();
  });

  test('keeps transactions and keys across a restart', async () => {
    const file = join(dir, 'restart.db');
    const first = new SqliteStore(file);
    const t = tx();
    await first.saveSending(t, { key: 'CMD-1042', fingerprint: 'f' });
    await first.saveIfStatus(t, 'sending');
    first.close();

    const second = new SqliteStore(file);
    assert.deepEqual(await second.get(t.id), t);
    assert.deepEqual(await second.getIdempotency('acct_default', 'CMD-1042'), { fingerprint: 'f', transactionId: t.id });
    assert.equal((await second.listOpen()).length, 1);
    second.close();
  });

  test('two processes sharing the file: one reservation, one final status', async () => {
    const file = join(dir, 'shared.db');
    const a = new SqliteStore(file);
    const b = new SqliteStore(file);
    const t = tx();
    await a.save(t);
    const claim = { key: 'same', fingerprint: 'f' };
    const reserved = await Promise.all([a.saveSending(tx(), claim), b.saveSending(tx(), claim)]);
    assert.deepEqual(reserved.sort(), ['key_used', 'saved']);
    const moved = await Promise.all([
      a.saveIfStatus({ ...t, status: 'succeeded' }, 'pending'),
      b.saveIfStatus({ ...t, status: 'failed' }, 'pending'),
    ]);
    assert.equal(moved.filter(Boolean).length, 1);
    a.close();
    b.close();
  });

  test('the engine resumes pending payments after a restart', async () => {
    const file = join(dir, 'engine.db');
    const pending: Connector = {
      name: 'test',
      operator: 'mtn_momo',
      livemode: false,
      currencies: ['XAF'],
      supportsPayouts: false,
      async initiate() {
        return { operatorReference: 'op_1', status: 'pending' };
      },
      async getStatus() {
        return { operatorReference: 'op_1', status: 'pending' };
      },
    };
    const store = new SqliteStore(file);
    const engine = new Engine({ connectors: [pending], store });
    const created = await engine.create('payment', { amount: 500, currency: 'XAF', phone: '+237670000000' }, { idempotencyKey: 'k' });
    engine.close();
    store.close();

    const reopened = new SqliteStore(file);
    const again = new Engine({ connectors: [pending], store: reopened });
    assert.equal(await again.resume(), 1);
    assert.equal((await again.get(created.id)).status, 'pending');
    again.close();
    reopened.close();
  });
});
