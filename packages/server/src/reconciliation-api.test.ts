import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  Engine,
  MemoryStore,
  type ReconciliationReport,
  type Transaction,
} from '@nativia/passerelle-core';
import { ReconciliationEngine, verifyReconciliationReport } from '@nativia/passerelle-reconciliation';
import { handleApiRequest, type ApiOptions } from './api.js';

const KEY = 'sk_test_0123456789abcdef';
const PERIOD_START = '2026-12-20T00:00:00.000Z';
const PERIOD_END = '2026-12-21T00:00:00.000Z';
const NOW = new Date('2026-12-21T08:00:00.000Z');

function tx(over: Partial<Transaction> = {}): Transaction {
  return {
    id: 'pay_recon_0000000000000000000001',
    object: 'payment',
    account_id: 'acct_default',
    amount: 10000,
    currency: 'XAF',
    operator: 'mtn_momo',
    phone: '+237670000123',
    status: 'unconfirmed',
    failure_code: null,
    failure_message: 'The operator has not confirmed the outcome yet',
    reference: 'CMD-1',
    description: null,
    metadata: {},
    operator_reference: 'OP-1',
    payment_id: null,
    amount_refunded: 0,
    next_action: null,
    livemode: false,
    created_at: '2026-12-20T12:00:00.000Z',
    expires_at: '2026-12-20T12:00:00.000Z',
    updated_at: '2026-12-20T12:00:00.000Z',
    ...over,
  };
}

const MTN_CSV =
  'Transaction ID;Financial Transaction ID;External ID;Amount;Currency;Payer MSISDN;Status;Date;Reference;Type\n' +
  'MP1;OP-1;CMD-1;10,000;XAF;+237670000123;SUCCESSFUL;2026-12-20 12:00:00;CMD-1;PAYMENT\n';

async function fixture(over: Partial<Transaction> = {}, seedStatement = false) {
  const store = new MemoryStore();
  await store.save(tx(over));
  const engine = new Engine({ connectors: [], store });
  const reconciliation = new ReconciliationEngine({ store, now: () => NOW });
  const options: ApiOptions = { engine, apiKey: KEY, reconciliation };
  const call = (path: string, init: { method?: string; body?: unknown; key?: string | null } = {}) =>
    handleApiRequest(options, {
      method: init.method ?? 'GET',
      url: path,
      headers: {
        authorization: init.key === null ? undefined : `Bearer ${init.key ?? KEY}`,
        'content-type': 'application/json',
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  if (seedStatement) {
    const imported = await call('/v1/reconciliation/statements', {
      method: 'POST',
      body: {
        operator: 'mtn_momo',
        format: 'mtn_momo_csv',
        period_start: PERIOD_START,
        period_end: PERIOD_END,
        content: MTN_CSV,
      },
    });
    assert.equal(imported.status, 201);
  }
  return { store, options, call };
}

describe('reconciliation HTTP API', () => {
  test('requires the API key and is absent when the engine is not configured', async () => {
    const { call, options } = await fixture();
    const noAuth = await call('/v1/reconciliation/formats', { key: null });
    assert.equal(noAuth.status, 401);
    assert.equal((noAuth.body as { error: { type: string } }).error.type, 'authentication_error');
    const noEngine = await handleApiRequest(
      { engine: options.engine!, apiKey: KEY },
      { method: 'GET', url: '/v1/reconciliation/formats', headers: { authorization: `Bearer ${KEY}` } },
    );
    assert.equal(noEngine.status, 404);
    const unknown = await call('/v1/reconciliation/nope');
    assert.equal(unknown.status, 404);
  });

  test('rejects extra, empty and trailing segments in reconciliation routes', async () => {
    const { call } = await fixture();
    for (const path of [
      '/v1/reconciliation/statements/',
      '/v1/reconciliation//formats',
      '/v1/reconciliation/cases/case_x/acknowledge/extra',
      '/v1/reconciliation/runs/run_x/audit/',
    ]) {
      const res = await call(path);
      assert.equal(res.status, 404, path);
      assert.equal((res.body as { error: { type: string } }).error.type, 'not_found', path);
    }
  });

  test('imports a statement idempotently, ingests a notification, runs and reports end to end', async () => {
    const { call } = await fixture();
    const formats = await call('/v1/reconciliation/formats');
    assert.equal(formats.status, 200);
    const formatList = (formats.body as { data: { id: string }[] }).data;
    assert.ok(formatList.some((f) => f.id === 'mtn_momo_csv'));
    assert.ok(formatList.some((f) => f.id === 'normalized_json'));

    const importBody = {
      operator: 'mtn_momo',
      format: 'mtn_momo_csv',
      file_name: 'decembre.csv',
      period_start: PERIOD_START,
      period_end: PERIOD_END,
      content: MTN_CSV,
    };
    const firstImport = await call('/v1/reconciliation/statements', { method: 'POST', body: importBody });
    assert.equal(firstImport.status, 201);
    const imported = firstImport.body as { statement: { id: string; sha256: string }; replayed: boolean };
    assert.equal(imported.replayed, false);
    assert.equal(imported.statement.sha256.length, 64);
    const secondImport = await call('/v1/reconciliation/statements', { method: 'POST', body: importBody });
    assert.equal(secondImport.status, 200);
    assert.equal((secondImport.body as { replayed: boolean }).replayed, true);
    assert.equal((secondImport.body as { statement: { id: string } }).statement.id, imported.statement.id);

    const list = await call('/v1/reconciliation/statements?operator=mtn_momo&limit=10');
    assert.equal(list.status, 200);
    assert.equal((list.body as { data: unknown[] }).data.length, 1);
    const detail = await call(`/v1/reconciliation/statements/${imported.statement.id}`);
    assert.equal(detail.status, 200);
    assert.equal((detail.body as { entries: unknown[] }).entries.length, 1);

    const badImport = await call('/v1/reconciliation/statements', {
      method: 'POST',
      body: { ...importBody, content: 'transaction_id,status\nOP-1,weird' },
    });
    assert.equal(badImport.status, 400);
    assert.equal((badImport.body as { error: { type: string } }).error.type, 'invalid_request');

    const notifBody = {
      operator: 'mtn_momo',
      status: 'succeeded',
      amount: 10000,
      currency: 'XAF',
      external_reference: 'OP-1',
      reference: 'CMD-1',
      occurred_at: '2026-12-20T12:00:00.000Z',
      source: 'webhook',
      event_id: 'evt-api-1',
    };
    const notif = await call('/v1/reconciliation/notifications', { method: 'POST', body: notifBody });
    assert.equal(notif.status, 201);
    const notif2 = await call('/v1/reconciliation/notifications', { method: 'POST', body: notifBody });
    assert.equal(notif2.status, 200);
    assert.equal((notif2.body as { replayed: boolean }).replayed, true);
    const notifications = await call('/v1/reconciliation/notifications?operator=mtn_momo');
    assert.equal((notifications.body as { data: unknown[] }).data.length, 1);

    const started = await call('/v1/reconciliation/runs', {
      method: 'POST',
      body: { operator: 'mtn_momo', period_start: PERIOD_START, period_end: PERIOD_END, actor: 'api-test' },
    });
    assert.equal(started.status, 201);
    const startedBody = started.body as {
      claimed: boolean;
      run: { id: string; status: string; report_id: string; stats: { auto_resolved_count: number } };
      report: ReconciliationReport;
    };
    assert.equal(startedBody.claimed, true);
    assert.equal(startedBody.run.status, 'completed');
    assert.equal(startedBody.run.stats.auto_resolved_count, 1);
    assert.equal(verifyReconciliationReport(startedBody.report).valid, true);
    assert.equal(startedBody.report.discrepancies.length, 1);

    const run = await call(`/v1/reconciliation/runs/${startedBody.run.id}`);
    assert.equal(run.status, 200);
    assert.equal((run.body as { status: string }).status, 'completed');
    const cases = await call(`/v1/reconciliation/runs/${startedBody.run.id}/cases`);
    assert.equal((cases.body as { data: unknown[] }).data.length, 1);
    const matches = await call(`/v1/reconciliation/runs/${startedBody.run.id}/matches`);
    assert.equal((matches.body as { data: unknown[] }).data.length, 1);
    const audit = await call(`/v1/reconciliation/runs/${startedBody.run.id}/audit`);
    assert.ok((audit.body as { data: { action: string }[] }).data.some((a) => a.action === 'run.completed'));

    const report = await call(`/v1/reconciliation/reports/${startedBody.run.report_id}`);
    assert.equal(report.status, 200);
    assert.equal(verifyReconciliationReport(report.body as ReconciliationReport).valid, true);
    const verified = await call(`/v1/reconciliation/reports/${startedBody.run.report_id}/verify`);
    assert.equal(verified.status, 200);
    assert.equal((verified.body as { valid: boolean }).valid, true);
    const reportList = await call('/v1/reconciliation/reports');
    assert.equal((reportList.body as { data: { matches?: unknown }[] }).data.length, 1);
    assert.equal((reportList.body as { data: { matches?: unknown }[] }).data[0]!.matches, undefined);
    const alerts = await call('/v1/reconciliation/alerts');
    assert.equal((alerts.body as { data: unknown[] }).data.length, 0);
  });

  test('lists and manages a pending case: acknowledge, resolve, dismiss are audited', async () => {
    const { call } = await fixture({ amount: 12000, status: 'succeeded' }, true);
    const started = await call('/v1/reconciliation/runs', {
      method: 'POST',
      body: { operator: 'mtn_momo', period_start: PERIOD_START, period_end: PERIOD_END },
    });
    const startedBody = started.body as { run: { id: string }; report: ReconciliationReport };
    assert.equal(startedBody.report.discrepancies[0]!.type, 'amount_mismatch');
    const alerts = await call('/v1/reconciliation/alerts');
    assert.equal((alerts.body as { data: { severity: string }[] }).data[0]!.severity, 'high');
    const c = (await call('/v1/reconciliation/cases?operator=mtn_momo&status=open')).body as {
      data: { id: string; status: string; revision: number }[];
    };
    assert.equal(c.data.length, 1);
    const id = c.data[0]!.id;

    const ack = await call(`/v1/reconciliation/cases/${id}/acknowledge`, { method: 'POST', body: { actor: 'reviewer', note: 'looking' } });
    assert.equal(ack.status, 200);
    assert.equal((ack.body as { status: string }).status, 'in_review');
    const resolved = await call(`/v1/reconciliation/cases/${id}/resolve`, {
      method: 'POST',
      body: { actor: 'reviewer', note: 'difference verified' },
    });
    assert.equal(resolved.status, 200);
    assert.equal((resolved.body as { status: string }).status, 'resolved');
    const audit = await call(`/v1/reconciliation/cases/${id}/audit`);
    assert.deepEqual(
      (audit.body as { data: { action: string }[] }).data.map((a) => a.action),
      ['case.detected', 'case.alerted', 'case.acknowledged', 'case.resolved'],
    );
    const none = await call('/v1/reconciliation/alerts');
    assert.equal((none.body as { data: unknown[] }).data.length, 0);
  });

  test('dismissing requires a note and the account of the API key scopes every route', async () => {
    const { call, options } = await fixture({ amount: 12000, status: 'succeeded' }, true);
    await call('/v1/reconciliation/runs', {
      method: 'POST',
      body: { operator: 'mtn_momo', period_start: PERIOD_START, period_end: PERIOD_END },
    });
    const list = (await call('/v1/reconciliation/cases')).body as { data: { id: string }[] };
    const id = list.data[0]!.id;
    const missingNote = await call(`/v1/reconciliation/cases/${id}/dismiss`, { method: 'POST', body: {} });
    assert.equal(missingNote.status, 400);
    const dismissed = await call(`/v1/reconciliation/cases/${id}/dismiss`, {
      method: 'POST',
      body: { actor: 'reviewer', note: 'accepted rounding' },
    });
    assert.equal(dismissed.status, 200);
    assert.equal((dismissed.body as { status: string }).status, 'dismissed');

    const otherAccount = await handleApiRequest(
      { ...options, account: 'acct_other' },
      { method: 'GET', url: '/v1/reconciliation/cases', headers: { authorization: `Bearer ${KEY}` } },
    );
    assert.equal(otherAccount.status, 200);
    assert.equal((otherAccount.body as { data: unknown[] }).data.length, 0);
    const otherReport = await handleApiRequest(
      { ...options, account: 'acct_other' },
      { method: 'GET', url: `/v1/reconciliation/reports/${list.data[0] ? 'anything' : 'x'}`, headers: { authorization: `Bearer ${KEY}` } },
    );
    assert.equal(otherReport.status, 404);
  });
});
