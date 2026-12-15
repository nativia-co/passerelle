import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { Engine } from '../application/engine.js';
import { newId } from '../domain/ids.js';
import type { Transaction, Transition } from '../domain/transaction.js';
import type { Connector } from '../ports/connector.js';
import type { Store } from '../ports/store.js';
import { MemoryStore } from './memory-store.js';
import { SqliteStore } from './sqlite-store.js';

const dir = mkdtempSync(join(tmpdir(), 'passerelle-store-'));
after(() => rmSync(dir, { recursive: true, force: true }));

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
  ['SqliteStore (file)', () => new SqliteStore(join(dir, `${newId('db')}.db`))],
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
      assert.equal(await s.reserveIdempotency('acct_default', 'order-1', 'f'), true);
      assert.equal(await s.reserveIdempotency('acct_other', 'order-1', 'g'), true, 'same key, other account');
      assert.equal(await s.getIdempotency('acct_third', 'order-1'), null);
    });

    test('idempotency keys: reserve once, complete, release', async () => {
      const s = make();
      assert.equal(await s.reserveIdempotency('acct_default', 'k1', 'f1'), true);
      assert.equal(await s.reserveIdempotency('acct_default', 'k1', 'f1'), false);
      assert.deepEqual(await s.getIdempotency('acct_default', 'k1'), { fingerprint: 'f1', transactionId: '' });
      await s.completeIdempotency('acct_default', 'k1', { fingerprint: 'f1', transactionId: 'pay_1' });
      assert.deepEqual(await s.getIdempotency('acct_default', 'k1'), { fingerprint: 'f1', transactionId: 'pay_1' });
      assert.equal(await s.reserveIdempotency('acct_default', 'k2', 'f2'), true);
      await s.releaseIdempotency('acct_default', 'k2');
      assert.equal(await s.getIdempotency('acct_default', 'k2'), null);
      assert.equal(await s.reserveIdempotency('acct_default', 'k2', 'f2'), true);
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
    assert.equal(store.schemaVersion, 1);
    assert.equal((await store.get(v0.id))!.account_id, 'acct_default');
    assert.deepEqual((await store.list('acct_default', 'payment', 10)).map((t) => t.id), [v0.id]);
    assert.deepEqual(await store.getIdempotency('acct_default', 'CMD-1'), { fingerprint: 'f', transactionId: v0.id });
    assert.equal((await store.listOpen()).length, 1);
    store.close();
    const again = new SqliteStore(file);
    assert.equal(again.schemaVersion, 1, 'opening twice migrates once');
    again.close();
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
    await first.save(t);
    await first.reserveIdempotency('acct_default', 'CMD-1042', 'f');
    await first.completeIdempotency('acct_default', 'CMD-1042', { fingerprint: 'f', transactionId: t.id });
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
    const reserved = await Promise.all([a.reserveIdempotency('acct_default', 'same', 'f'), b.reserveIdempotency('acct_default', 'same', 'f')]);
    assert.deepEqual(reserved.sort(), [false, true]);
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
