import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  ApiError,
  MemoryStore,
  newId,
  type PasserelleEvent,
  type ReconciliationCase,
  type StatementEntryInput,
  type Transaction,
} from '@nativia/passerelle-core';
import { verifyReconciliationReport } from './report.js';
import { ReconciliationEngine, type ReconciliationEngineOptions } from './reconciliation-engine.js';

const ACCOUNT = 'acct_default';
const OPERATOR = 'mtn_momo' as const;
const PERIOD_START = '2026-12-20T00:00:00.000Z';
const PERIOD_END = '2026-12-21T00:00:00.000Z';
const OCCURRED = '2026-12-20T12:00:00.000Z';
const NOW = new Date('2026-12-21T08:00:00.000Z');

function tx(over: Partial<Transaction> = {}): Transaction {
  return {
    id: newId('pay'),
    object: 'payment',
    account_id: ACCOUNT,
    amount: 10000,
    currency: 'XAF',
    operator: OPERATOR,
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
    created_at: OCCURRED,
    expires_at: OCCURRED,
    updated_at: OCCURRED,
    ...over,
  };
}

function entry(over: Partial<StatementEntryInput> = {}): StatementEntryInput {
  return {
    kind: 'payment',
    status: 'succeeded',
    amount: 10000,
    currency: 'XAF',
    occurred_at: OCCURRED,
    operator_reference: 'OP-1',
    reference: 'CMD-1',
    phone: '+237670000123',
    ...over,
  };
}

function setup(options: Partial<ReconciliationEngineOptions> = {}) {
  const store = new MemoryStore();
  const events: PasserelleEvent[] = [];
  const alerts: ReconciliationCase[] = [];
  const engine = new ReconciliationEngine({
    store,
    now: () => NOW,
    onEvent: (e) => events.push(e),
    onAlert: (c) => alerts.push(c),
    ...options,
  });
  return { store, engine, events, alerts };
}

async function importEntries(engine: ReconciliationEngine, entries: StatementEntryInput[]) {
  return engine.importStatement(ACCOUNT, {
    operator: OPERATOR,
    period_start: PERIOD_START,
    period_end: PERIOD_END,
    entries,
  });
}

function run(engine: ReconciliationEngine, over: Record<string, unknown> = {}) {
  return engine.reconcile({
    account: ACCOUNT,
    operator: OPERATOR,
    period_start: PERIOD_START,
    period_end: PERIOD_END,
    ...over,
  });
}

describe('ReconciliationEngine: matching and resolution', () => {
  test('a pending payment confirmed by an agreeing statement is moved to succeeded, traced and reported', async () => {
    const { store, engine, events, alerts } = setup();
    const t = tx({ status: 'unconfirmed', operator_reference: 'OP-9001', reference: 'CMD-1042' });
    await store.save(t);
    const notification = await engine.ingestNotification(ACCOUNT, {
      operator: OPERATOR,
      status: 'succeeded',
      amount: 10000,
      currency: 'XAF',
      external_reference: 'op-9001',
      reference: 'CMD-1042',
      occurred_at: OCCURRED,
      received_at: OCCURRED,
      source: 'webhook',
      event_id: 'evt-1',
    });
    assert.equal(notification.replayed, false);
    const replay = await engine.ingestNotification(ACCOUNT, {
      operator: OPERATOR,
      status: 'succeeded',
      amount: 10000,
      currency: 'XAF',
      external_reference: 'op-9001',
      reference: 'CMD-1042',
      occurred_at: OCCURRED,
      received_at: OCCURRED,
      source: 'webhook',
      event_id: 'evt-1',
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.notification.id, notification.notification.id);
    assert.equal((await engine.listNotifications(ACCOUNT)).length, 1);

    // "op-9001" against "OP-9001": case and punctuation differences are normalized.
    await importEntries(engine, [entry({ operator_reference: 'op-9001', reference: 'cmd 1042' })]);

    const result = await run(engine);
    assert.equal(result.claimed, true);
    assert.equal(result.run.status, 'completed');
    assert.equal(result.run.stats.match_count, 1);
    assert.equal(result.run.stats.entry_count, 1);
    assert.equal(result.run.stats.internal_transaction_count, 1);
    assert.equal(result.run.stats.notification_count, 1);
    assert.equal(result.run.stats.auto_resolved_count, 1);
    assert.equal(result.run.stats.requires_action_count, 0);
    assert.equal(result.run.stats.by_type.status_mismatch, 1);

    const after = (await store.get(t.id))!;
    assert.equal(after.status, 'succeeded');
    assert.equal(after.failure_message, null);
    assert.equal(after.next_action, null);
    const transitions = await store.listTransitions(t.id);
    assert.equal(transitions.length, 1);
    assert.equal(transitions[0]!.from, 'unconfirmed');
    assert.equal(transitions[0]!.to, 'succeeded');
    assert.equal(transitions[0]!.source, 'reconciliation');

    const cases = await engine.listCases(ACCOUNT);
    assert.equal(cases.length, 1);
    assert.equal(cases[0]!.type, 'status_mismatch');
    assert.equal(cases[0]!.severity, 'high');
    assert.equal(cases[0]!.status, 'resolved');
    assert.equal(cases[0]!.resolution?.mode, 'automatic');
    assert.equal(cases[0]!.resolution?.transaction_status, 'succeeded');
    assert.equal(cases[0]!.occurrences, 1);

    assert.equal(events.length, 1);
    assert.equal(events[0]!.type, 'payment.succeeded');
    assert.equal(events[0]!.data.id, t.id);
    assert.equal(alerts.length, 0, 'an auto-resolved case is not an alert');

    const report = result.report!;
    assert.equal(verifyReconciliationReport(report).valid, true);
    assert.equal(result.run.report_hash, report.integrity.digest);
    assert.equal(report.matches.length, 1);
    assert.equal(report.matches[0]!.tier, 'normalized');
    assert.equal(report.matches[0]!.proof, true);
    assert.ok(report.matches[0]!.evidence.some((e) => /normalization/.test(e)));
    assert.deepEqual(report.matches[0]!.notification_ids, [notification.notification.id]);
    assert.equal(report.discrepancies[0]!.status, 'resolved');
    assert.equal(report.statements[0]!.entry_count, 1);
    assert.equal(report.statements[0]!.sha256.length, 64);

    const actions = report.audit_trail.map((a) => a.action);
    assert.ok(actions.includes('run.started'));
    assert.ok(actions.includes('case.detected'));
    assert.ok(actions.includes('case.auto_resolved'));
    assert.ok(actions.includes('run.completed'));
    assert.ok(report.audit_trail.some((a) => a.action === 'case.auto_resolved' && a.details.target_status === 'succeeded'));
    const autoAudit = report.audit_trail.find((a) => a.action === 'case.auto_resolved');
    assert.ok(autoAudit);
    assert.equal((autoAudit.details.proof as { tier: string }).tier, 'normalized');
  });

  test('an amount mismatch stays open, raises an alert and never guesses a status', async () => {
    const { store, engine, events, alerts } = setup();
    const t = tx({ status: 'succeeded' });
    await store.save(t);
    await importEntries(engine, [entry({ amount: 9000 })]);
    const result = await run(engine);
    assert.equal(result.run.status, 'completed');
    const cases = await engine.listCases(ACCOUNT);
    assert.equal(cases.length, 1);
    const c = cases[0]!;
    assert.equal(c.type, 'amount_mismatch');
    assert.equal(c.severity, 'high');
    assert.equal(c.status, 'open');
    assert.equal(c.expected_amount, 10000);
    assert.equal(c.observed_amount, 9000);
    assert.equal(c.currency, 'XAF');
    assert.equal(c.resolution, null);
    assert.equal((await store.get(t.id))!.status, 'succeeded');
    assert.equal(events.length, 0);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0]!.id, c.id);
    assert.equal(result.run.stats.by_type.amount_mismatch, 1);
    assert.equal(result.run.stats.requires_action_count, 1);
    assert.equal(result.run.stats.pending_case_count, 1);
    assert.equal((await engine.listAlerts(ACCOUNT)).length, 1);
    assert.equal(verifyReconciliationReport(result.report!).valid, true);
  });

  test('final statuses that contradict are critical, manual, and apply operator status atomically', async () => {
    const { store, engine, events, alerts } = setup();
    const t = tx({ status: 'succeeded', operator_reference: 'OP-2', reference: 'CMD-2' });
    await store.save(t);
    await importEntries(engine, [entry({ operator_reference: 'OP-2', reference: 'CMD-2', status: 'failed' })]);
    const result = await run(engine);
    const [c] = await engine.listCases(ACCOUNT);
    assert.ok(c);
    assert.equal(c.type, 'status_mismatch');
    assert.equal(c.severity, 'critical');
    assert.equal(c.status, 'open');
    assert.equal(c.expected_status, 'succeeded');
    assert.equal(c.observed_status, 'failed');
    assert.equal(events.length, 0);
    assert.equal(alerts.length, 1);
    assert.equal((await engine.listAlerts(ACCOUNT)).length, 1);

    const acked = await engine.acknowledgeCase(ACCOUNT, c.id, { actor: 'reviewer', note: 'Checking with the operator' });
    assert.equal(acked.status, 'in_review');
    assert.equal(acked.revision, c.revision + 1);
    const again = await engine.acknowledgeCase(ACCOUNT, c.id, { actor: 'reviewer' });
    assert.equal(again.revision, acked.revision, 'acknowledging twice is idempotent');

    const resolved = await engine.resolveCase(ACCOUNT, c.id, {
      actor: 'reviewer',
      note: 'The operator statement is authoritative',
      apply: 'operator_status',
    });
    assert.equal(resolved.status, 'resolved');
    assert.equal(resolved.resolution?.mode, 'manual');
    assert.equal(resolved.resolution?.transaction_status, 'failed');
    const after = (await store.get(t.id))!;
    assert.equal(after.status, 'failed');
    const transitions = await store.listTransitions(t.id);
    assert.equal(transitions.at(-1)!.from, 'succeeded');
    assert.equal(transitions.at(-1)!.to, 'failed');
    assert.equal(transitions.at(-1)!.source, 'manual');
    assert.equal(events.length, 1, 'a status changed by a manual resolution publishes the same event as any status change');
    assert.equal(events[0]!.type, 'payment.failed');
    assert.equal(events[0]!.data.id, t.id);

    const audit = await engine.listCaseAudit(ACCOUNT, c.id);
    assert.deepEqual(
      audit.map((a) => a.action),
      ['case.detected', 'case.alerted', 'case.acknowledged', 'case.resolved'],
    );
    assert.equal(audit.at(-1)!.actor, 'reviewer');
    assert.equal(audit.at(-1)!.details.transaction_status, 'failed');

    // The report is a sealed snapshot: it still describes the case as open, and still verifies.
    assert.equal(result.report!.discrepancies[0]!.status, 'open');
    assert.equal(verifyReconciliationReport(result.report!).valid, true);
    const reRun = await run(engine);
    assert.equal(reRun.run.stats.discrepancy_count, 0, 'after applying the operator status, the statement agrees');
    assert.equal((await engine.listCases(ACCOUNT)).length, 1);
  });

  test('a manual operator_status change commits the webhook delivery with the status and retries it after a 500', async () => {
    const { store, engine } = setup({ publishers: [{ publish() {}, targets: ['webhook-a'] }] });
    const t = tx({ status: 'succeeded', operator_reference: 'OP-2', reference: 'CMD-2' });
    await store.save(t);
    await importEntries(engine, [entry({ operator_reference: 'OP-2', reference: 'CMD-2', status: 'failed' })]);
    await run(engine);
    const [c] = await engine.listCases(ACCOUNT);
    assert.ok(c, 'a status_mismatch case is detected');
    assert.equal(c.observed_status, 'failed');

    await engine.resolveCase(ACCOUNT, c.id, { actor: 'reviewer', apply: 'operator_status' });
    assert.equal((await store.get(t.id))!.status, 'failed', 'the transaction is changed by the resolution');

    // The delivery was written atomically with the status, with an id derived from the transition.
    const deliveries = (store as unknown as { deliveries: Map<string, { eventId: string; target: string; transactionId: string; type: string; attempt: number }> }).deliveries;
    const stored = [...deliveries.values()].find((d) => d.target === 'webhook-a');
    assert.ok(stored, 'commitCase wrote the webhook delivery, not just an in-memory event');
    assert.match(stored.eventId, /^evt_/, 'the event id is the transition id rewritten, like the main engine');
    assert.equal(stored.type, 'payment.failed');
    assert.equal(stored.transactionId, t.id);

    // First attempt fails (HTTP 500): endDelivery schedules a retry; nothing is lost, the event is re-taken.
    await store.endDelivery({ eventId: stored.eventId, target: 'webhook-a', transactionId: t.id, type: 'payment.failed', attempt: stored.attempt }, 0);
    const given = await store.takeDeliveries('webhook-a', 10);
    assert.equal(given.length, 1, 'the persisted event is sent again after the first 500');
    assert.equal(given[0]!.delivery.eventId, stored.eventId);

    // The next attempt is accepted: endDelivery(null) removes it.
    await store.endDelivery(given[0]!.delivery, null);
    assert.equal((await store.takeDeliveries('webhook-a', 10)).length, 0, 'an accepted delivery is removed');
  });

  test('detects missing entries in both directions and unrecorded refunds with severity levels', async () => {
    const { store, engine } = setup();
    const t = tx({ operator_reference: 'OP-3', reference: 'CMD-3', status: 'succeeded' });
    await store.save(t);
    await importEntries(engine, [
      entry({ operator_reference: 'OP-4', reference: 'CMD-4', amount: 5000 }),
      entry({ operator_reference: 'OP-5', reference: 'CMD-5', kind: 'refund', payment_reference: 'OP-3', amount: 3000 }),
    ]);
    const result = await run(engine);
    const cases = await engine.listCases(ACCOUNT);
    const byType = new Map(cases.map((c) => [c.type, c]));
    assert.equal(byType.get('missing_in_statement')?.severity, 'high');
    assert.equal(byType.get('missing_in_statement')?.transaction_id, t.id);
    assert.equal(byType.get('missing_in_passerelle')?.severity, 'critical');
    assert.equal(byType.get('missing_in_passerelle')?.observed_amount, 5000);
    assert.equal(byType.get('refund_not_recorded')?.severity, 'critical');
    assert.equal(byType.get('refund_not_recorded')?.observed_amount, 3000);
    assert.equal(cases.length, 3);
    assert.equal(result.run.stats.requires_action_count, 3);
    assert.equal(result.run.stats.by_severity.critical, 2);
    assert.equal(result.run.stats.by_severity.high, 1);
    assert.equal(result.run.stats.by_type.missing_in_statement, 1);
  });

  test('a succeeded refund absent from the statement is a refund_missing_from_statement case', async () => {
    const { store, engine } = setup();
    const payment = tx({ status: 'succeeded', created_at: '2026-12-19T12:00:00.000Z', operator_reference: 'PAY-1' });
    await store.save(payment);
    const refund = tx({
      id: newId('re'),
      object: 'refund',
      status: 'succeeded',
      amount: 2500,
      payment_id: payment.id,
      operator_reference: 'RF-MISSING',
      reference: 'CMD-1',
      amount_refunded: 0,
    });
    await store.save(refund);
    await importEntries(engine, [entry({ operator_reference: 'UNRELATED', reference: 'OTHER', amount: 100 })]);
    const result = await run(engine);
    const refundCase = (await engine.listCases(ACCOUNT)).find((c) => c.transaction_id === refund.id);
    assert.equal(refundCase?.type, 'refund_missing_from_statement');
    assert.equal(refundCase?.severity, 'high');
    assert.equal(result.run.stats.auto_resolved_count, 0);
  });

  test('refunds confirmed by the statement are settled and the refunded cache is corrected atomically', async () => {
    const { store, engine, events } = setup();
    const payment = tx({
      status: 'succeeded',
      amount: 10000,
      amount_refunded: 4500,
      created_at: '2026-12-19T12:00:00.000Z',
      operator_reference: 'PAY-OP-1',
    });
    await store.save(payment);
    const a = tx({
      id: newId('re'),
      object: 'refund',
      status: 'pending',
      amount: 2500,
      payment_id: payment.id,
      operator_reference: 'RF-1',
      reference: 'CMD-R',
      failure_message: null,
      amount_refunded: 0,
    });
    const b = tx({
      id: newId('re'),
      object: 'refund',
      status: 'pending',
      amount: 2000,
      payment_id: payment.id,
      operator_reference: 'RF-2',
      reference: 'CMD-R',
      failure_message: null,
      amount_refunded: 0,
    });
    await store.save(a);
    await store.save(b);
    await importEntries(engine, [
      entry({ kind: 'refund', operator_reference: 'RF-1', reference: 'CMD-R', payment_reference: 'PAY-OP-1', amount: 2500 }),
      entry({ kind: 'refund', operator_reference: 'RF-2', reference: 'CMD-R', payment_reference: 'PAY-OP-1', amount: 2000, status: 'failed' }),
    ]);
    const result = await run(engine);
    assert.equal(result.run.status, 'completed');
    assert.equal(result.run.stats.match_count, 2);
    assert.equal(result.run.stats.auto_resolved_count, 2);
    assert.equal(result.run.stats.requires_action_count, 0);
    assert.equal((await store.get(a.id))!.status, 'succeeded');
    assert.equal((await store.get(b.id))!.status, 'failed');
    assert.equal((await store.get(payment.id))!.amount_refunded, 2500, 'the failed refund gives its amount back');

    const cases = await engine.listCases(ACCOUNT);
    const types = cases.map((c) => c.type).sort();
    assert.deepEqual(types, ['refund_not_processed', 'status_mismatch']);
    for (const c of cases) {
      assert.equal(c.status, 'resolved');
      assert.equal(c.resolution?.mode, 'automatic');
    }
    const refundCase = cases.find((c) => c.type === 'refund_not_processed')!;
    assert.equal(refundCase.transaction_id, a.id);
    assert.equal(events.map((e) => e.type).sort().join(','), 'refund.failed,refund.succeeded');
    assert.equal(verifyReconciliationReport(result.report!).valid, true);
  });
});

describe('ReconciliationEngine: notifications, tolerance and ambiguity', () => {
  test('a conflicting notification blocks automatic resolution, and unmatched notifications are flagged', async () => {
    const { store, engine, events } = setup();
    const t = tx({ status: 'pending', operator_reference: 'OP-6', reference: 'CMD-6' });
    await store.save(t);
    const n = await engine.ingestNotification(ACCOUNT, {
      operator: OPERATOR,
      status: 'failed',
      amount: 10000,
      currency: 'XAF',
      external_reference: 'OP-6',
      reference: 'CMD-6',
      occurred_at: OCCURRED,
      received_at: OCCURRED,
      source: 'webhook',
      event_id: 'evt-conflict',
    });
    await importEntries(engine, [entry({ operator_reference: 'OP-6', reference: 'CMD-6' })]);
    const result = await run(engine);
    const cases = await engine.listCases(ACCOUNT);
    const conflict = cases.find((c) => c.type === 'notification_conflict');
    const mismatch = cases.find((c) => c.type === 'status_mismatch');
    assert.ok(conflict);
    assert.ok(mismatch);
    assert.equal(conflict.severity, 'high');
    assert.deepEqual(conflict.notification_ids, [n.notification.id]);
    assert.equal(conflict.details.statement_id !== undefined, true);
    assert.equal(mismatch.status, 'open');
    assert.equal(mismatch.details.automatic_resolution_blocked_reason, 'conflicting_notification_or_duplicate');
    assert.equal((await store.get(t.id))!.status, 'pending');
    assert.equal(events.length, 0);
    assert.equal(result.run.stats.auto_resolved_count, 0);
    assert.equal(result.run.stats.requires_action_count, 2);

    await engine.ingestNotification(ACCOUNT, {
      operator: OPERATOR,
      status: 'succeeded',
      amount: 5000,
      currency: 'XAF',
      external_reference: 'OP-UNKNOWN',
      reference: 'NOPE',
      occurred_at: OCCURRED,
      received_at: OCCURRED,
      source: 'webhook',
      event_id: 'evt-unknown',
    });
    await run(engine);
    const unknownCase = (await engine.listCases(ACCOUNT)).find((c) => c.type === 'unmatched_notification');
    assert.equal(unknownCase?.severity, 'high');
    assert.equal(unknownCase?.transaction_id, null);
    assert.equal((await engine.listNotifications(ACCOUNT)).length, 2);
  });

  test('a single typo in a long reference matches, but is shown as fuzzy and never auto-resolved', async () => {
    const { store, engine, events } = setup();
    const t = tx({ status: 'pending', operator_reference: 'TRX-ABCD-123456', reference: null });
    await store.save(t);
    await importEntries(engine, [
      entry({ operator_reference: 'TRX-ABCD-123457', reference: null, status: 'succeeded' }),
    ]);
    const result = await run(engine);
    assert.equal(result.run.stats.match_count, 1);
    const match = (await engine.listRunMatches(ACCOUNT, result.run.id))[0]!;
    assert.equal(match.tier, 'fuzzy');
    assert.equal(match.proof, false);
    assert.ok(match.score < 0.95);
    const [c] = await engine.listCases(ACCOUNT);
    assert.equal(c?.type, 'status_mismatch');
    assert.equal(c?.status, 'open');
    assert.equal(c?.details.automatic_resolution_blocked_reason, 'no_reliable_operator_proof');
    assert.equal((await store.get(t.id))!.status, 'pending');
    assert.equal(events.length, 0);
  });

  test('two equally plausible internal transactions are an ambiguous match, not a guess', async () => {
    const { store, engine, events } = setup();
    const a = tx({ id: newId('pay'), status: 'pending', operator_reference: 'OP-A', reference: 'R-A' });
    const b = tx({ id: newId('pay'), status: 'pending', operator_reference: 'OP-B', reference: 'R-B' });
    await store.save(a);
    await store.save(b);
    await importEntries(engine, [entry({ operator_reference: null, reference: null, amount: 10000 })]);
    const result = await run(engine);
    const cases = await engine.listCases(ACCOUNT);
    assert.equal(cases.length, 1);
    assert.equal(cases[0]!.type, 'ambiguous_match');
    assert.equal(cases[0]!.severity, 'high');
    assert.deepEqual((cases[0]!.details.candidate_transaction_ids as string[]).sort(), [a.id, b.id].sort());
    assert.equal(result.run.stats.match_count, 0);
    assert.equal(result.run.stats.discrepancy_count, 1);
    assert.equal((await store.get(a.id))!.status, 'pending');
    assert.equal(events.length, 0);
  });

  test('a context-only match uses amount, currency, phone and date (no reference at all)', async () => {
    const { store, engine } = setup();
    const t = tx({ status: 'succeeded', operator_reference: null, reference: null });
    await store.save(t);
    await importEntries(engine, [entry({ operator_reference: null, reference: null })]);
    const result = await run(engine);
    assert.equal(result.run.stats.match_count, 1);
    assert.equal(result.run.stats.discrepancy_count, 0);
    const match = (await engine.listRunMatches(ACCOUNT, result.run.id))[0]!;
    assert.equal(match.tier, 'contextual');
    assert.equal(match.proof, false);
    assert.equal(match.transaction_id, t.id);
  });

  test('a contextual match is not a reliable operator proof: an open payment is never changed automatically', async () => {
    const { store, engine, events, alerts } = setup();
    const t = tx({ status: 'pending', operator_reference: null, reference: null });
    await store.save(t);
    await importEntries(engine, [entry({ operator_reference: null, reference: null })]);
    const result = await run(engine);
    const match = (await engine.listRunMatches(ACCOUNT, result.run.id))[0]!;
    assert.equal(match.tier, 'contextual');
    assert.equal(match.proof, false);
    const [c] = await engine.listCases(ACCOUNT);
    assert.equal(c?.type, 'status_mismatch');
    assert.equal(c?.status, 'open');
    assert.equal(c?.details.automatic_resolution_blocked_reason, 'no_reliable_operator_proof');
    assert.equal((await store.get(t.id))!.status, 'pending');
    assert.equal(events.length, 0);
    assert.equal(alerts.length, 1);
    assert.equal(result.run.stats.auto_resolved_count, 0);
  });

  test('an exact merchant reference in the official statement is an identifier proof and auto-resolves', async () => {
    const { store, engine, events } = setup();
    const t = tx({ status: 'unconfirmed', operator_reference: null, reference: 'CMD-MERCHANT-9' });
    await store.save(t);
    await importEntries(engine, [entry({ operator_reference: null, reference: 'cmd merchant 9' })]);
    const result = await run(engine);
    const match = (await engine.listRunMatches(ACCOUNT, result.run.id))[0]!;
    assert.equal(match.tier, 'reference');
    assert.equal(match.proof, true);
    assert.equal((await store.get(t.id))!.status, 'succeeded');
    assert.equal(events.length, 1);
    assert.equal(result.run.stats.auto_resolved_count, 1);
  });

  test('a refund linked only by its payment reference is not an identifier proof and is not auto-resolved', async () => {
    const { store, engine, events } = setup();
    const payment = tx({
      status: 'succeeded',
      amount_refunded: 2000,
      created_at: '2026-12-19T12:00:00.000Z',
      operator_reference: 'PAY-OP-1',
      reference: 'CMD-PAY',
    });
    await store.save(payment);
    const refund = tx({
      id: newId('re'),
      object: 'refund',
      status: 'pending',
      amount: 2000,
      payment_id: payment.id,
      operator_reference: null,
      reference: null,
      failure_message: null,
      amount_refunded: 0,
    });
    await store.save(refund);
    await importEntries(engine, [
      entry({
        kind: 'refund',
        status: 'succeeded',
        amount: 2000,
        operator_reference: null,
        reference: null,
        payment_reference: 'PAY-OP-1',
      }),
    ]);
    const result = await run(engine);
    const match = (await engine.listRunMatches(ACCOUNT, result.run.id))[0]!;
    assert.equal(match.transaction_id, refund.id);
    assert.equal(match.proof, false);
    const c = (await engine.listCases(ACCOUNT)).find((x) => x.transaction_id === refund.id)!;
    assert.equal(c.type, 'refund_not_processed');
    assert.equal(c.status, 'open');
    assert.equal(c.details.automatic_resolution_blocked_reason, 'no_reliable_operator_proof');
    assert.equal((await store.get(refund.id))!.status, 'pending');
    assert.equal((await store.get(payment.id))!.amount_refunded, 2000);
    assert.equal(events.length, 0);
  });

  test('a duplicated statement entry is reported once, never counted twice', async () => {
    const { store, engine } = setup();
    const t = tx({ status: 'succeeded' });
    await store.save(t);
    await importEntries(engine, [entry(), entry()]);
    const result = await run(engine);
    assert.equal(result.run.stats.match_count, 1);
    const cases = await engine.listCases(ACCOUNT);
    assert.equal(cases.length, 1);
    assert.equal(cases[0]!.type, 'duplicate_statement_entry');
    assert.equal(cases[0]!.severity, 'medium');
    assert.equal((cases[0]!.details.lines as number[]).length, 2);
    assert.equal(result.run.stats.entry_count, 2);
  });

  test('a duplicate with contradictory values is high and prevents an automatic status change', async () => {
    const { store, engine, events } = setup();
    const t = tx({ status: 'pending' });
    await store.save(t);
    await importEntries(engine, [entry(), entry({ status: 'failed' })]);
    const result = await run(engine);
    const cases = await engine.listCases(ACCOUNT);
    assert.equal(cases.find((c) => c.type === 'duplicate_statement_entry')?.severity, 'high');
    assert.equal((await store.get(t.id))!.status, 'pending');
    assert.equal(events.length, 0);
    assert.equal(result.run.stats.auto_resolved_count, 0);
  });
});

describe('ReconciliationEngine: case lifecycle, imports and re-entrancy', () => {
  test('a dismissed case stays dismissed on later runs; a resolved case is reopened if seen again', async () => {
    const { store, engine, alerts } = setup();
    const t = tx({ status: 'succeeded' });
    await store.save(t);
    await importEntries(engine, [entry({ amount: 9000 })]);
    await run(engine);
    const [c] = await engine.listCases(ACCOUNT);
    assert.ok(c);
    const dismissed = await engine.dismissCase(ACCOUNT, c.id, { actor: 'reviewer', note: 'Known statement rounding difference' });
    assert.equal(dismissed.status, 'dismissed');
    assert.equal(dismissed.resolution?.mode, 'dismissed');
    await assert.rejects(() => engine.dismissCase(ACCOUNT, c.id, { actor: 'reviewer', note: 'again' }), /already dismissed/);
    await assert.rejects(() => engine.dismissCase(ACCOUNT, c.id, { actor: 'reviewer' }), /already dismissed/);

    await run(engine);
    const after = (await engine.getCase(ACCOUNT, c.id));
    assert.equal(after.status, 'dismissed');
    assert.equal(after.occurrences, 2);
    assert.equal((await engine.listCases(ACCOUNT)).length, 1);
    assert.equal(alerts.length, 1, 'a dismissed case does not alert again');

    // Now a case resolved without fixing the data is reopened by the next run.
    const fresh = setup();
    const t2 = tx({ status: 'succeeded' });
    await fresh.store.save(t2);
    await importEntries(fresh.engine, [entry({ status: 'failed' })]);
    await run(fresh.engine);
    const [open] = await fresh.engine.listCases(ACCOUNT);
    assert.ok(open);
    const r = await fresh.engine.resolveCase(ACCOUNT, open.id, { actor: 'reviewer', note: 'No data change' });
    assert.equal(r.status, 'resolved');
    await run(fresh.engine);
    const reopened = await fresh.engine.getCase(ACCOUNT, open.id);
    assert.equal(reopened.status, 'open');
    assert.equal(reopened.resolution, null);
    assert.equal(reopened.occurrences, 2);
    assert.ok((await fresh.engine.listCaseAudit(ACCOUNT, open.id)).some((a) => a.action === 'case.reopened'));
  });

  test('a dismissed case cannot be resolved, and a dismiss requires a reason', async () => {
    const { store, engine } = setup();
    await store.save(tx({ status: 'succeeded' }));
    await importEntries(engine, [entry({ amount: 9000 })]);
    await run(engine);
    const [c] = await engine.listCases(ACCOUNT);
    await assert.rejects(() => engine.dismissCase(ACCOUNT, c!.id, { actor: 'reviewer' }), /reason is required/);
    await engine.dismissCase(ACCOUNT, c!.id, { actor: 'reviewer', note: 'known' });
    await assert.rejects(() => engine.resolveCase(ACCOUNT, c!.id, { actor: 'reviewer' }), /already dismissed/);
  });

  test('statement import is idempotent by content and reports validation errors as 400', async () => {
    const { store, engine } = setup();
    const first = await importEntries(engine, [entry()]);
    assert.equal(first.replayed, false);
    assert.equal(first.entries.length, 1);
    const second = await importEntries(engine, [entry()]);
    assert.equal(second.replayed, true);
    assert.equal(second.statement.id, first.statement.id);
    assert.equal((await engine.listStatements(ACCOUNT)).length, 1);
    const detail = await engine.getStatement(ACCOUNT, first.statement.id);
    assert.equal(detail.entries.length, 1);
    assert.equal(detail.entries[0]!.statement_id, first.statement.id);
    assert.equal(detail.entries[0]!.account_id, ACCOUNT);

    const audit = await store.listAudit(ACCOUNT, {});
    assert.equal(audit.filter((a) => a.action === 'statement.imported').length, 1);
    await assert.rejects(
      () => engine.importStatement(ACCOUNT, { operator: OPERATOR, period_start: PERIOD_START, period_end: PERIOD_END }),
      (err: unknown) => err instanceof ApiError && err.status === 400,
    );
    await assert.rejects(
      () => engine.importStatement(ACCOUNT, { operator: OPERATOR, period_start: PERIOD_END, period_end: PERIOD_START, entries: [] }),
      /period_start must be before/,
    );
    await assert.rejects(
      () => importEntries(engine, [entry({ amount: 1.5 })]),
      (err: unknown) => err instanceof ApiError && err.status === 400 && /positive integer/.test(err.message),
    );
    await assert.rejects(
      () => run(engine, { operator: 'wave' }),
      (err: unknown) => err instanceof ApiError && err.status === 400 && /No wave statement/.test(err.message),
    );
  });

  test('a scheduled run with one dedupe key is claimed once and later calls return the completed run', async () => {
    const { store, engine } = setup();
    await store.save(tx({ status: 'unconfirmed' }));
    await importEntries(engine, [entry()]);
    const input = {
      account: ACCOUNT,
      operator: OPERATOR,
      period_start: PERIOD_START,
      period_end: PERIOD_END,
      dedupe_key: 'scheduled:mtn_momo:test-key',
      trigger: 'scheduled' as const,
    };
    const [one, two] = await Promise.all([engine.reconcile(input), engine.reconcile(input)]);
    assert.equal([one.claimed, two.claimed].filter(Boolean).length, 1, 'only one caller runs the reconciliation');
    const runs = await engine.listRuns(ACCOUNT);
    assert.equal(runs.length, 1);
    const completed = runs[0]!;
    assert.equal(completed.status, 'completed');
    assert.equal(completed.attempts, 1);
    const third = await engine.reconcile(input);
    assert.equal(third.claimed, false);
    assert.equal(third.run.id, completed.id);
    assert.equal(third.report?.id, completed.report_id);
    assert.equal((await engine.listRuns(ACCOUNT)).length, 1);
    // The transaction was only changed once even if the two callers overlapped.
    assert.equal((await store.listTransitions((await store.listTransactionsForReconciliation({ account: ACCOUNT, operator: OPERATOR }))[0]!.id)).length, 1);
  });

  test('the sealed report is verifiable and any edit invalidates it', async () => {
    const { store, engine } = setup();
    await store.save(tx({ status: 'succeeded' }));
    await importEntries(engine, [entry({ amount: 9000 })]);
    const result = await run(engine);
    const report = result.report!;
    assert.equal(verifyReconciliationReport(report).valid, true);
    const check = await engine.verifyReport(ACCOUNT, report.id);
    assert.equal(check.valid, true);
    assert.equal(check.expected, report.integrity.digest);

    const tampered = structuredClone(report);
    tampered.discrepancies[0]!.severity = 'low';
    assert.equal(verifyReconciliationReport(tampered).valid, false);
    const tamperedDigest = structuredClone(report);
    tamperedDigest.integrity.digest = '0'.repeat(64);
    assert.equal(verifyReconciliationReport(tamperedDigest).valid, false);
    assert.ok((await engine.listReports(ACCOUNT)).some((r) => r.id === report.id));
    assert.equal((await engine.listRunCases(ACCOUNT, result.run.id)).length, 1);
    assert.equal((await engine.listRunAudit(ACCOUNT, result.run.id)).length, report.audit_trail.length);
  });
});
