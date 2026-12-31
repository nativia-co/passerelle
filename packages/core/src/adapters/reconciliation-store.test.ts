import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import type { Operator } from '../domain/transaction.js';
import { newId } from '../domain/ids.js';
import {
  emptyReconciliationSummary,
  type ReconciliationAuditEvent,
  type ReconciliationCase,
  type ReconciliationStatement,
  type StatementEntry,
} from '../domain/reconciliation.js';
import type { Transaction, Transition } from '../domain/transaction.js';
import type { ReconciliationCommit, ReconciliationStore } from '../ports/reconciliation-store.js';
import { MemoryStore } from './memory-store.js';
import { SqliteStore } from './sqlite-store.js';

const NOW = new Date('2026-12-21T08:00:00.000Z');
const NOW_ISO = NOW.toISOString();
const dir = mkdtempSync(join(tmpdir(), 'passerelle-recon-store-'));
const opened: SqliteStore[] = [];
after(() => {
  for (const s of opened) s.close();
  rmSync(dir, { recursive: true, force: true });
});

function tx(over: Partial<Transaction> = {}): Transaction {
  return {
    id: newId('pay'),
    object: 'payment',
    account_id: 'acct_default',
    amount: 10000,
    currency: 'XAF',
    operator: 'mtn_momo' as Operator,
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
    created_at: NOW_ISO,
    expires_at: NOW_ISO,
    updated_at: NOW_ISO,
    ...over,
  };
}

function audit(over: Partial<ReconciliationAuditEvent> = {}): ReconciliationAuditEvent {
  return {
    id: newId('aud'),
    object: 'reconciliation_audit',
    account_id: 'acct_default',
    operator: 'mtn_momo',
    at: NOW_ISO,
    actor: 'test',
    action: 'case.resolved',
    summary: 'test audit',
    case_id: null,
    run_id: null,
    transaction_id: null,
    statement_id: null,
    report_id: null,
    details: {},
    ...over,
  };
}

function kase(over: Partial<ReconciliationCase> = {}): ReconciliationCase {
  return {
    id: newId('case'),
    object: 'reconciliation_case',
    account_id: 'acct_default',
    operator: 'mtn_momo',
    type: 'amount_mismatch',
    severity: 'high',
    status: 'open',
    summary: 'Amount differs',
    transaction_id: null,
    entry_id: null,
    notification_ids: [],
    run_id: 'run_seed',
    last_run_id: 'run_seed',
    first_seen_at: NOW_ISO,
    last_seen_at: NOW_ISO,
    occurrences: 1,
    dedupe_key: `amount_mismatch|test:${newId('k')}`,
    details: {},
    expected_amount: 10000,
    observed_amount: 9000,
    currency: 'XAF',
    expected_status: null,
    observed_status: null,
    resolution: null,
    revision: 1,
    updated_at: NOW_ISO,
    ...over,
  };
}

function run(over: Record<string, unknown> = {}) {
  return {
    id: newId('run'),
    object: 'reconciliation_run' as const,
    account_id: 'acct_default',
    operator: 'mtn_momo' as Operator,
    period_start: '2026-12-20T00:00:00.000Z',
    period_end: '2026-12-21T00:00:00.000Z',
    status: 'running' as const,
    trigger: 'scheduled' as const,
    dedupe_key: 'scheduled:mtn_momo:test',
    attempts: 1,
    max_attempts: 2,
    created_at: NOW_ISO,
    started_at: NOW_ISO,
    finished_at: null,
    lease_expires_at: new Date(NOW.getTime() + 60_000).toISOString(),
    next_attempt_at: null,
    statement_ids: [],
    case_ids: [],
    report_id: null,
    report_hash: null,
    error: null,
    stats: emptyReconciliationSummary(),
    updated_at: NOW_ISO,
    ...over,
  };
}

function statement(id = newId('stm')): ReconciliationStatement {
  return {
    id,
    object: 'reconciliation_statement',
    account_id: 'acct_default',
    operator: 'mtn_momo',
    format: 'generic_csv',
    file_name: 'statement.csv',
    period_start: '2026-12-20T00:00:00.000Z',
    period_end: '2026-12-21T00:00:00.000Z',
    imported_at: NOW_ISO,
    imported_by: 'tester',
    sha256: 'a'.repeat(64),
    entry_count: 2,
    metadata: {},
  };
}

function entry(statementId: string, line: number): StatementEntry {
  return {
    id: newId('ste'),
    object: 'reconciliation_entry',
    statement_id: statementId,
    account_id: 'acct_default',
    operator: 'mtn_momo',
    kind: 'payment',
    status: 'succeeded',
    amount: 10000,
    currency: 'XAF',
    occurred_at: '2026-12-20T12:00:00.000Z',
    operator_reference: `OP-${line}`,
    reference: `CMD-${line}`,
    payment_reference: null,
    phone: '+237670000123',
    fee: null,
    line,
    raw: {},
  };
}

const stores: [string, () => ReconciliationStore, boolean][] = [
  ['MemoryStore', () => new MemoryStore(), false],
  [
    'SqliteStore',
    () => {
      const s = new SqliteStore(join(dir, `${newId('recon')}.db`));
      opened.push(s);
      return s;
    },
    true,
  ],
];

for (const [name, make] of stores) {
  describe(`${name} reconciliation contract`, () => {
    test('claims a dedupe-keyed run once, respects the lease and takes a stale attempt over', async () => {
      const s = make();
      const first = run();
      const claimed = await s.claimRun(first, NOW, 60_000);
      assert.equal(claimed.claimed, true);
      assert.equal(claimed.run.attempts, 1);
      const whileLive = await s.claimRun(run(), NOW, 60_000);
      assert.equal(whileLive.claimed, false);
      assert.equal(whileLive.run.id, first.id);

      const later = new Date(NOW.getTime() + 60_001);
      const taken = await s.claimRun(run(), later, 60_000);
      assert.equal(taken.claimed, true);
      assert.equal(taken.run.id, first.id);
      assert.equal(taken.run.attempts, 2);
      assert.equal((await s.listRuns('acct_default')).length, 1);

      await s.saveRun({ ...taken.run, status: 'completed', finished_at: later.toISOString() });
      const afterComplete = await s.claimRun(run(), new Date(later.getTime() + 86_400_000), 60_000);
      assert.equal(afterComplete.claimed, false);
      assert.equal(afterComplete.run.status, 'completed');
      assert.equal((await s.listRuns('acct_default')).length, 1);
    });

    test('retries a failed run only after its delay and not past max_attempts', async () => {
      const s = make();
      const r = run({ dedupe_key: 'failed-key' });
      assert.equal((await s.claimRun(r, NOW, 60_000)).claimed, true);
      await s.saveRun({
        ...r,
        status: 'failed',
        lease_expires_at: null,
        next_attempt_at: new Date(NOW.getTime() + 30_000).toISOString(),
        error: 'boom',
      });
      assert.equal((await s.claimRun(run({ dedupe_key: 'failed-key' }), NOW, 60_000)).claimed, false);
      const retried = await s.claimRun(run({ dedupe_key: 'failed-key' }), new Date(NOW.getTime() + 30_001), 60_000);
      assert.equal(retried.claimed, true);
      assert.equal(retried.run.attempts, 2);
      await s.saveRun({
        ...retried.run,
        status: 'failed',
        lease_expires_at: null,
        next_attempt_at: new Date(NOW.getTime() + 30_000).toISOString(),
      });
      const exhausted = await s.claimRun(run({ dedupe_key: 'failed-key' }), new Date(NOW.getTime() + 60_000), 60_000);
      assert.equal(exhausted.claimed, false, 'attempts reached max_attempts');
      assert.equal(exhausted.run.attempts, 2);
    });

    test('a statement and its entries stay immutable and readable by digest', async () => {
      const s = make();
      const st = statement();
      await s.saveStatement(st, [entry(st.id, 2), entry(st.id, 1)]);
      assert.deepEqual(await s.findStatementByDigest('acct_default', st.sha256), st);
      assert.equal(await s.findStatementByDigest('acct_other', st.sha256), null);
      assert.deepEqual((await s.listStatements('acct_default', { operator: 'mtn_momo' })).map((x) => x.id), [st.id]);
      assert.deepEqual(await s.listStatements('acct_default', { operator: 'wave' }), []);
      const entries = await s.listStatementEntries(st.id);
      assert.deepEqual(entries.map((e) => e.line), [1, 2]);
      assert.equal((await s.getStatementEntry(entries[0]!.id))!.reference, 'CMD-1');
      assert.equal(await s.getStatement('acct_other', st.id), null);
    });

    test('notifications deduplicate per account on their dedupe key', async () => {
      const s = make();
      const n = {
        id: newId('ntf'),
        object: 'reconciliation_notification' as const,
        account_id: 'acct_default',
        operator: 'mtn_momo' as Operator,
        kind: 'payment' as const,
        status: 'succeeded' as const,
        amount: 10000,
        currency: 'XAF' as const,
        external_reference: 'OP-1',
        reference: 'CMD-1',
        payment_reference: null,
        phone: '+237670000123',
        occurred_at: NOW_ISO,
        received_at: NOW_ISO,
        source: 'test',
        event_id: 'evt-1',
        dedupe_key: 'event:test:evt-1',
        raw: {},
      };
      assert.equal(await s.saveNotification(n), true);
      assert.equal(await s.saveNotification({ ...n, id: newId('ntf') }), false);
      assert.equal((await s.getNotificationByDedupe('acct_default', n.dedupe_key))!.id, n.id);
      assert.equal((await s.listNotifications('acct_default', { operator: 'mtn_momo' })).length, 1);
      assert.equal(await s.saveNotification({ ...n, id: newId('ntf'), account_id: 'acct_other' }), true);
    });

    test('insertCase enforces the dedupe key per account and commitCase is a compare-and-set', async () => {
      const s = make();
      const c = kase();
      const a = audit({ case_id: c.id });
      assert.equal(await s.insertCase(c, a), true);
      assert.equal(await s.insertCase({ ...c, id: newId('case') }), false, 'same account + dedupe key');
      assert.equal(await s.insertCase({ ...c, id: newId('case'), account_id: 'acct_other' }), true);
      assert.equal((await s.getCase('acct_default', c.id))!.dedupe_key, c.dedupe_key);
      assert.equal((await s.getCase('acct_other', c.id)), null);
      assert.equal((await s.listAudit('acct_default', { case_id: c.id })).length, 1);

      const t = tx();
      await s.save(t);
      const transition: Transition = {
        id: newId('tr'),
        object: 'transition',
        transaction_id: t.id,
        account_id: 'acct_default',
        from: 'pending',
        to: 'succeeded',
        source: 'reconciliation',
        failure_code: null,
        created_at: NOW_ISO,
      };
      const nextCase: ReconciliationCase = {
        ...c,
        status: 'resolved',
        revision: 2,
        updated_at: NOW_ISO,
        resolution: { mode: 'automatic', action: 'set_succeeded', actor: 'test', note: '', at: NOW_ISO, transaction_status: 'succeeded' },
      };
      const commitAudit = audit({ case_id: c.id, transaction_id: t.id });
      assert.equal(
        await s.commitCase({
          case: nextCase,
          expected_revision: 1,
          audit: commitAudit,
          transaction: { next: { ...t, status: 'succeeded' }, expected_status: 'pending', transition },
        }),
        true,
      );
      assert.equal((await s.get(t.id))!.status, 'succeeded');
      assert.equal((await s.listTransitions(t.id)).length, 1);
      assert.equal((await s.getCase('acct_default', c.id))!.status, 'resolved');
      assert.equal((await s.listAudit('acct_default', { case_id: c.id })).length, 2);

      // Stale revision: nothing is written.
      const stale: ReconciliationCommit = {
        case: { ...nextCase, summary: 'stale write' },
        expected_revision: 1,
        audit: audit({ case_id: c.id }),
        transaction: {
          next: { ...t, status: 'failed' as const },
          expected_status: 'pending',
          transition: { ...transition, id: newId('tr'), to: 'failed' as const },
        },
      };
      assert.equal(await s.commitCase(stale), false);
      assert.equal((await s.get(t.id))!.status, 'succeeded');
      assert.equal((await s.getCase('acct_default', c.id))!.summary, 'Amount differs');
      assert.equal((await s.listTransitions(t.id)).length, 1);

      // Expected transaction status no longer holds: the case write is rolled back too.
      const wrongStatus: ReconciliationCommit = {
        case: { ...nextCase, revision: 3, summary: 'should not land' },
        expected_revision: 2,
        audit: audit({ case_id: c.id }),
        transaction: {
          next: { ...t, status: 'failed' as const },
          expected_status: 'pending',
          transition: { ...transition, id: newId('tr'), to: 'failed' as const },
        },
      };
      assert.equal(await s.commitCase(wrongStatus), false);
      assert.equal((await s.getCase('acct_default', c.id))!.revision, 2);
      assert.equal((await s.get(t.id))!.status, 'succeeded');
    });

    test('an impossible refund adjustment rolls back the whole commit', async () => {
      const s = make();
      const payment = tx({ status: 'succeeded', amount: 10000, amount_refunded: 0 });
      const refund = tx({ id: newId('re'), object: 'refund', status: 'pending', amount: 1000, payment_id: payment.id });
      const c = kase();
      await s.save(payment);
      await s.save(refund);
      await s.insertCase(c);
      const transition: Transition = {
        id: newId('tr'),
        object: 'transition',
        transaction_id: refund.id,
        account_id: 'acct_default',
        from: 'pending',
        to: 'failed',
        source: 'reconciliation',
        failure_code: null,
        created_at: NOW_ISO,
      };
      const bad = await s.commitCase({
        case: { ...c, status: 'resolved', revision: 2 },
        expected_revision: 1,
        audit: audit({ case_id: c.id }),
        transaction: {
          next: { ...refund, status: 'failed' },
          expected_status: 'pending',
          transition,
          refund_adjustment: { payment_id: payment.id, delta: -1000 },
        },
      });
      assert.equal(bad, false);
      assert.equal((await s.get(refund.id))!.status, 'pending');
      assert.equal((await s.getCase('acct_default', c.id))!.status, 'open');
      assert.equal((await s.listTransitions(refund.id)).length, 0);
      assert.equal((await s.listAudit('acct_default', { case_id: c.id })).length, 0);

      await s.save({ ...payment, amount_refunded: 1000 });
      const good = await s.commitCase({
        case: { ...c, status: 'resolved', revision: 2 },
        expected_revision: 1,
        audit: audit({ case_id: c.id }),
        transaction: {
          next: { ...refund, status: 'failed' },
          expected_status: 'pending',
          transition,
          refund_adjustment: { payment_id: payment.id, delta: -1000 },
        },
      });
      assert.equal(good, true);
      assert.equal((await s.get(payment.id))!.amount_refunded, 0);
      assert.equal((await s.get(refund.id))!.status, 'failed');
    });

    test('lists transactions for reconciliation by account and operator only', async () => {
      const s = make();
      const a = tx();
      const b = tx({ operator: 'wave', account_id: 'acct_other' });
      const c = tx({ operator: 'orange_money' });
      await s.save(a);
      await s.save(b);
      await s.save(c);
      const list = await s.listTransactionsForReconciliation({ account: 'acct_default', operator: 'mtn_momo' });
      assert.deepEqual(list.map((x) => x.id), [a.id]);
    });
  });
}

describe('SqliteStore reconciliation audit is append-only', () => {
  test('UPDATE and DELETE are refused by triggers', async () => {
    const file = join(dir, 'audit-trigger.db');
    const store = new SqliteStore(file);
    await store.appendAudit(audit({ id: 'aud_fixed' }));
    store.close();
    const { DatabaseSync } = await import('node:sqlite');
    const raw = new DatabaseSync(file);
    assert.throws(() => raw.exec("UPDATE reconciliation_audit SET data = '{}'"), /append only/);
    assert.throws(() => raw.exec('DELETE FROM reconciliation_audit'), /append only/);
    assert.equal((raw.prepare('SELECT count(*) AS n FROM reconciliation_audit').get() as { n: number }).n, 1);
    raw.close();
  });
});
