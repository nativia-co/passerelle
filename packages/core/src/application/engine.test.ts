import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ConnectorError } from '../domain/errors.js';
import type { PasserelleEvent } from '../domain/transaction.js';
import type { Connector } from '../ports/connector.js';
import { Engine } from './engine.js';

/** An operator that may have received the request but never answered, and cannot be asked by our id. */
function silentOperator(): Connector & { calls: number } {
  return {
    calls: 0,
    name: 'silent',
    operator: 'mtn_momo',
    livemode: false,
    currencies: ['XAF'],
    supportsPayouts: false,
    async initiate() {
      this.calls++;
      throw new ConnectorError('socket hang up', false, undefined, true);
    },
    async getStatus() {
      throw new Error('no reference yet');
    },
  };
}

describe('Engine, lost answers (ADR 0014)', () => {
  test('a request the operator may have received is kept, then reported unconfirmed, never failed', async () => {
    const op = silentOperator();
    const engine = new Engine({ connectors: [op], expireAfterMs: 30, pollIntervalMs: 5, maxPollIntervalMs: 10 });
    const events: PasserelleEvent[] = [];
    engine.onEvent((e) => events.push(e));
    const { transaction, replayed } = await engine.execute(
      'payment',
      { amount: 500, currency: 'XAF', phone: '+237670000000' },
      { idempotencyKey: 'order-7' },
    );
    assert.equal(transaction.status, 'pending');
    assert.equal(replayed, false);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal((await engine.get(transaction.id)).status, 'unconfirmed');
    assert.deepEqual(
      events.map((e) => e.type),
      ['payment.unconfirmed'],
    );

    // Retrying with the same key returns the same transaction: the operator is not asked to charge again.
    const again = await engine.execute('payment', { amount: 500, currency: 'XAF', phone: '+237670000000' }, { idempotencyKey: 'order-7' });
    assert.equal(again.transaction.id, transaction.id);
    assert.equal(op.calls, 1);
    engine.close();
  });
});
