import {
  FINAL_STATUSES,
  OPEN_STATUSES,
  type Currency,
  type ReconciliationCaseType,
  type ReconciliationMatchTier,
  type ReconciliationNotification,
  type ReconciliationSeverity,
  type StatementEntry,
  type Transaction,
  type TransactionStatus,
} from '@nativia/passerelle-core';
import { normalizeReference, phoneTail, referenceSimilarity } from './references.js';

/**
 * The pure matching engine: no storage, no clock, no I/O. Given the normalized statement entries,
 * the internal transactions and the payment notifications of one operator, it decides which
 * records describe the same movement and which differences are anomalies.
 *
 * Rules:
 * - operator references, merchant references and the Passerelle id are compared after
 *   normalisation (case, spaces, punctuation, Unicode);
 * - a single typo in a long reference is a fuzzy match, never an automatic resolution;
 * - amount + currency + phone tail + a date within tolerance can match without any reference;
 * - any near tie between two candidates is ambiguous and needs a person;
 * - a duplicate operator reference in a statement is reported, not silently counted twice.
 */

export interface FindingDraft {
  /** Stable across runs, unique inside an account: the same anomaly updates the same case. */
  dedupe_key: string;
  type: ReconciliationCaseType;
  severity: ReconciliationSeverity;
  summary: string;
  transaction_id: string | null;
  entry_id: string | null;
  notification_ids: string[];
  details: Record<string, unknown>;
  expected_amount: number | null;
  observed_amount: number | null;
  currency: Currency | null;
  expected_status: TransactionStatus | null;
  observed_status: TransactionStatus | null;
  /** Set when the automatic policy may move an open internal transaction to this final status. */
  auto_target_status: TransactionStatus | null;
}

export interface MatchCandidate {
  transaction: Transaction;
  entry: StatementEntry;
  tier: ReconciliationMatchTier;
  score: number;
  evidence: string[];
  conflicts: string[];
  date_delta_ms: number;
  amount_delta: number;
  /** The link rests on an explicit identifier in the statement, not on a contextual guess. */
  proof: boolean;
  /** Proof, no conflict, same amount and currency: the automatic policy may act. */
  auto_eligible: boolean;
  notification_ids: string[];
}

export interface MatchingOptions {
  transactions: Transaction[];
  entries: StatementEntry[];
  notifications: ReconciliationNotification[];
  dateToleranceMs: number;
  /** Start of the period (inclusive) for "missing in statement" findings. */
  periodStartMs: number;
  /** End of the period (exclusive). */
  periodEndMs: number;
}

export interface MatchingOutcome {
  matches: MatchCandidate[];
  findings: FindingDraft[];
}

interface Scored {
  transaction: Transaction;
  entry: StatementEntry;
  tier: ReconciliationMatchTier;
  score: number;
  evidence: string[];
  conflicts: string[];
  dateDelta: number;
  amountDelta: number;
  proof: boolean;
  amountEqual: boolean;
  currencyEqual: boolean;
}

const MIN_SCORE = 0.8;
const AMBIGUITY_MARGIN = 0.02;
const FUZZY_THRESHOLD = 0.92;

export function matchReconciliation(options: MatchingOptions): MatchingOutcome {
  const { transactions, entries, notifications } = options;
  const tolerance = Math.max(0, options.dateToleranceMs);

  const txById = new Map(transactions.map((t) => [t.id, t]));
  const txByKind = groupBy(transactions, (t) => t.object);
  const txByOpRef = index(transactions, (t) => normalizeReference(t.operator_reference));
  const txByRef = index(transactions, (t) => normalizeReference(t.reference));
  const txByIdKey = index(transactions, (t) => normalizeReference(t.id));
  const txByAmount = index(transactions, (t) => `${t.object}|${t.currency}|${t.amount}`);
  const refundsByPaymentRef = new Map<string, Transaction[]>();
  for (const tx of transactions) {
    if (tx.object !== 'refund' || !tx.payment_id) continue;
    const payment = txById.get(tx.payment_id);
    if (!payment) continue;
    for (const ref of [payment.operator_reference, payment.reference, payment.id]) {
      const key = normalizeReference(ref);
      if (!key) continue;
      const list = refundsByPaymentRef.get(key) ?? [];
      list.push(tx);
      refundsByPaymentRef.set(key, list);
    }
  }

  const findings: FindingDraft[] = [];
  const ambiguousEntries = new Set<string>();
  const duplicateExtras = new Set<string>();
  const autoBlockedEntries = new Set<string>();
  const blockedTransactions = new Set<string>();

  // ---- Duplicate operator references inside the statement.
  const opRefGroups = groupBy(
    entries.filter((e) => normalizeReference(e.operator_reference).length > 0),
    (e) => `${e.kind}|${normalizeReference(e.operator_reference)}`,
  );
  for (const group of opRefGroups.values()) {
    if (group.length < 2) continue;
    const ordered = [...group].sort((a, b) => a.line - b.line || a.id.localeCompare(b.id));
    const primary = ordered[0]!;
    const conflicting =
      new Set(ordered.map((e) => `${e.status}|${e.amount}|${e.currency}|${e.occurred_at}|${e.reference ?? ''}|${e.payment_reference ?? ''}`)).size > 1;
    for (const extra of ordered.slice(1)) duplicateExtras.add(extra.id);
    if (conflicting) autoBlockedEntries.add(primary.id);
    findings.push({
      dedupe_key: `duplicate_statement_entry|entry:${primary.id}`,
      type: 'duplicate_statement_entry',
      severity: conflicting ? 'high' : 'medium',
      summary: `Statement contains ${ordered.length} entries for operator reference ${primary.operator_reference} (lines ${ordered.map((e) => e.line).join(', ')})`,
      transaction_id: null,
      entry_id: primary.id,
      notification_ids: [],
      details: {
        statement_id: primary.statement_id,
        operator_reference: primary.operator_reference,
        entry_ids: ordered.map((e) => e.id),
        lines: ordered.map((e) => e.line),
        amounts: ordered.map((e) => e.amount),
        statuses: ordered.map((e) => e.status),
        conflicting_values: conflicting,
      },
      expected_amount: null,
      observed_amount: primary.amount,
      currency: primary.currency,
      expected_status: null,
      observed_status: primary.status,
      auto_target_status: null,
    });
  }

  // ---- Score every plausible pair, then refuse near ties.
  const scoredByEntry = new Map<string, Scored[]>();
  for (const entry of entries) {
    if (duplicateExtras.has(entry.id)) continue;
    const direct = new Set<Transaction>();
    addAll(direct, txByOpRef.get(normalizeReference(entry.operator_reference)) ?? []);
    addAll(direct, txByRef.get(normalizeReference(entry.reference)) ?? []);
    addAll(direct, txByIdKey.get(normalizeReference(entry.reference)) ?? []);
    addAll(direct, txByOpRef.get(normalizeReference(entry.reference)) ?? []);
    addAll(direct, txByRef.get(normalizeReference(entry.operator_reference)) ?? []);
    if (entry.kind === 'refund' && entry.payment_reference)
      addAll(direct, refundsByPaymentRef.get(normalizeReference(entry.payment_reference)) ?? []);

    const candidates = new Set<Transaction>(direct);
    // Contextual candidates: same amount, currency and kind.
    addAll(candidates, txByAmount.get(`${entry.kind}|${entry.currency}|${entry.amount}`) ?? []);
    if (direct.size === 0) {
      // A typo in one long reference would not hit any index: look for a close one.
      for (const tx of txByKind.get(entry.kind) ?? []) {
        if (referenceSimilarity(tx.reference ?? '', entry.reference ?? '') >= FUZZY_THRESHOLD) candidates.add(tx);
        else if (referenceSimilarity(tx.operator_reference ?? '', entry.operator_reference ?? '') >= FUZZY_THRESHOLD) candidates.add(tx);
      }
    }

    const scored: Scored[] = [];
    for (const tx of candidates) {
      const s = scorePair(tx, entry, tolerance, txById);
      if (s && s.score >= MIN_SCORE) scored.push(s);
    }
    scored.sort(
      (a, b) =>
        b.score - a.score ||
        Math.abs(a.dateDelta) - Math.abs(b.dateDelta) ||
        a.transaction.id.localeCompare(b.transaction.id),
    );
    const top = scored[0];
    const second = scored[1];
    if (top && second && top.score - second.score < AMBIGUITY_MARGIN) {
      ambiguousEntries.add(entry.id);
      for (const s of scored) blockedTransactions.add(s.transaction.id);
      findings.push({
        dedupe_key: `ambiguous_match|entry:${entry.id}`,
        type: 'ambiguous_match',
        severity: 'high',
        summary: `Several Passerelle transactions match statement line ${entry.line} equally well: ${scored.length} candidates`,
        transaction_id: null,
        entry_id: entry.id,
        notification_ids: [],
        details: {
          statement_id: entry.statement_id,
          line: entry.line,
          candidate_transaction_ids: scored.map((s) => s.transaction.id),
          candidate_scores: scored.map((s) => ({ transaction_id: s.transaction.id, score: s.score, tier: s.tier, evidence: s.evidence })),
        },
        expected_amount: null,
        observed_amount: entry.amount,
        currency: entry.currency,
        expected_status: null,
        observed_status: entry.status,
        auto_target_status: null,
      });
      continue;
    }
    scoredByEntry.set(entry.id, scored);
  }

  // ---- One-to-one greedy matching, best pairs first.
  const pairs: Scored[] = [];
  for (const list of scoredByEntry.values()) pairs.push(...list);
  pairs.sort(
    (a, b) =>
      b.score - a.score ||
      Math.abs(a.dateDelta) - Math.abs(b.dateDelta) ||
      a.entry.line - b.entry.line ||
      a.transaction.id.localeCompare(b.transaction.id),
  );
  const matchedEntries = new Map<string, Scored>();
  const matchedTransactions = new Map<string, Scored>();
  for (const pair of pairs) {
    if (matchedEntries.has(pair.entry.id) || matchedTransactions.has(pair.transaction.id)) continue;
    if (ambiguousEntries.has(pair.entry.id) || blockedTransactions.has(pair.transaction.id)) continue;
    matchedEntries.set(pair.entry.id, pair);
    matchedTransactions.set(pair.transaction.id, pair);
  }

  // ---- Notifications: evidence first, a conflict stops an automatic resolution.
  const notifByEntry = new Map<string, string[]>();
  const notifByTx = new Map<string, string[]>();
  const conflictEntryIds = new Set<string>();
  const conflictTxIds = new Set<string>();
  const entryByOpRef = index(entries, (e) => normalizeReference(e.operator_reference));
  const entryByRef = index(entries, (e) => normalizeReference(e.reference));
  const entryByAmount = index(entries, (e) => `${e.kind}|${e.currency}|${e.amount}`);

  const bestEntryForNotification = (n: ReconciliationNotification): { target: StatementEntry | null; ambiguous: string[] } => {
    const candidates = new Set<StatementEntry>();
    addAll(candidates, entryByOpRef.get(normalizeReference(n.external_reference)) ?? []);
    addAll(candidates, entryByRef.get(normalizeReference(n.reference)) ?? []);
    addAll(candidates, entryByRef.get(normalizeReference(n.external_reference)) ?? []);
    addAll(candidates, entryByOpRef.get(normalizeReference(n.reference)) ?? []);
    addAll(candidates, entryByAmount.get(`${n.kind}|${n.currency}|${n.amount}`) ?? []);
    const scored = [...candidates]
      .map((e) => ({ entry: e, ...scoreNotificationAgainstEntry(n, e, tolerance) }))
      .filter((s) => s.score >= MIN_SCORE)
      .sort((a, b) => b.score - a.score || a.entry.line - b.entry.line);
    const first = scored[0];
    if (!first) return { target: null, ambiguous: [] };
    if (scored[1] && first.score - scored[1].score < AMBIGUITY_MARGIN)
      return { target: null, ambiguous: scored.map((s) => s.entry.id) };
    return { target: first.entry, ambiguous: [] };
  };
  const bestTxForNotification = (n: ReconciliationNotification): { target: Transaction | null; ambiguous: string[] } => {
    const candidates = new Set<Transaction>();
    addAll(candidates, txByOpRef.get(normalizeReference(n.external_reference)) ?? []);
    addAll(candidates, txByRef.get(normalizeReference(n.reference)) ?? []);
    addAll(candidates, txByRef.get(normalizeReference(n.external_reference)) ?? []);
    addAll(candidates, txByOpRef.get(normalizeReference(n.reference)) ?? []);
    addAll(candidates, txByAmount.get(`${n.kind}|${n.currency}|${n.amount}`) ?? []);
    const scored = [...candidates]
      .map((t) => ({ transaction: t, ...scoreNotificationAgainstTx(n, t, tolerance) }))
      .filter((s) => s.score >= MIN_SCORE)
      .sort((a, b) => b.score - a.score || a.transaction.id.localeCompare(b.transaction.id));
    const first = scored[0];
    if (!first) return { target: null, ambiguous: [] };
    if (scored[1] && first.score - scored[1].score < AMBIGUITY_MARGIN)
      return { target: null, ambiguous: scored.map((s) => s.transaction.id) };
    return { target: first.transaction, ambiguous: [] };
  };

  for (const n of notifications) {
    const entryChoice = bestEntryForNotification(n);
    const txChoice = bestTxForNotification(n);
    if (entryChoice.ambiguous.length || txChoice.ambiguous.length) {
      const ids = [
        ...entryChoice.ambiguous.map((id) => `entry:${id}`),
        ...txChoice.ambiguous.map((id) => `transaction:${id}`),
      ];
      findings.push({
        dedupe_key: `notification_conflict|notification:${n.id}`,
        type: 'notification_conflict',
        severity: 'high',
        summary: `Payment notification ${n.id} matches several records and cannot be attributed`,
        transaction_id: null,
        entry_id: entryChoice.ambiguous[0] ?? null,
        notification_ids: [n.id],
        details: {
          reason: 'ambiguous_notification_match',
          candidate_records: ids,
          external_reference: n.external_reference,
          reference: n.reference,
        },
        expected_amount: null,
        observed_amount: n.amount,
        currency: n.currency,
        expected_status: null,
        observed_status: n.status,
        auto_target_status: null,
      });
      pushTo(notifByEntry, entryChoice.ambiguous[0], n.id);
      pushTo(notifByTx, txChoice.ambiguous[0], n.id);
      continue;
    }
    const entry = entryChoice.target;
    const tx = txChoice.target;
    if (!entry && !tx) {
      findings.push({
        dedupe_key: `unmatched_notification|notification:${n.id}`,
        type: 'unmatched_notification',
        severity: 'high',
        summary: `Payment notification ${n.id} (${n.status}, ${n.amount} ${n.currency}) matches no statement entry and no Passerelle transaction`,
        transaction_id: null,
        entry_id: null,
        notification_ids: [n.id],
        details: {
          source: n.source,
          event_id: n.event_id,
          external_reference: n.external_reference,
          reference: n.reference,
          occurred_at: n.occurred_at,
        },
        expected_amount: null,
        observed_amount: n.amount,
        currency: n.currency,
        expected_status: null,
        observed_status: n.status,
        auto_target_status: null,
      });
      continue;
    }

    if (entry) {
      pushTo(notifByEntry, entry.id, n.id);
      const matchedPair = matchedEntries.get(entry.id);
      if (matchedPair) pushTo(notifByTx, matchedPair.transaction.id, n.id);
      const fields: Record<string, unknown> = {};
      if (entry.status !== n.status) fields.status = { notification: n.status, statement: entry.status };
      if (entry.amount !== n.amount || entry.currency !== n.currency)
        fields.amount = {
          notification: { amount: n.amount, currency: n.currency },
          statement: { amount: entry.amount, currency: entry.currency },
        };
      if (entry.kind !== n.kind) fields.kind = { notification: n.kind, statement: entry.kind };
      if (Object.keys(fields).length > 0) {
        conflictEntryIds.add(entry.id);
        if (matchedPair) {
          conflictTxIds.add(matchedPair.transaction.id);
          conflictEntryIds.add(entry.id);
        }
        findings.push({
          dedupe_key: `notification_conflict|notification:${n.id}`,
          type: 'notification_conflict',
          severity: 'high',
          summary: `Payment notification ${n.id} contradicts statement line ${entry.line} (${describeFields(fields)})`,
          transaction_id: matchedPair?.transaction.id ?? null,
          entry_id: entry.id,
          notification_ids: [n.id],
          details: {
            statement_id: entry.statement_id,
            fields,
            statement_line: entry.line,
            external_reference: n.external_reference,
            reference: n.reference,
          },
          expected_amount: entry.amount,
          observed_amount: n.amount,
          currency: entry.currency,
          expected_status: entry.status,
          observed_status: n.status,
          auto_target_status: null,
        });
      }
      continue;
    }

    if (tx) {
      pushTo(notifByTx, tx.id, n.id);
      const fields: Record<string, unknown> = {};
      if (tx.status !== n.status) fields.status = { notification: n.status, internal: tx.status };
      if (tx.amount !== n.amount || tx.currency !== n.currency)
        fields.amount = {
          notification: { amount: n.amount, currency: n.currency },
          internal: { amount: tx.amount, currency: tx.currency },
        };
      if (tx.object !== n.kind) fields.kind = { notification: n.kind, internal: tx.object };
      if (Object.keys(fields).length > 0) {
        conflictTxIds.add(tx.id);
        findings.push({
          dedupe_key: `notification_conflict|notification:${n.id}`,
          type: 'notification_conflict',
          severity: 'high',
          summary: `Payment notification ${n.id} contradicts Passerelle transaction ${tx.id} (${describeFields(fields)}); the statement has no entry for it`,
          transaction_id: tx.id,
          entry_id: null,
          notification_ids: [n.id],
          details: { fields, statement: null, external_reference: n.external_reference, reference: n.reference },
          expected_amount: tx.amount,
          observed_amount: n.amount,
          currency: tx.currency,
          expected_status: tx.status,
          observed_status: n.status,
          auto_target_status: null,
        });
      }
    }
  }

  // ---- Findings for matched pairs: amount, currency, date and status differences.
  for (const pair of matchedTransactions.values()) {
    const { transaction: tx, entry } = pair;
    const shared = { statement_id: entry.statement_id, statement_line: entry.line, tier: pair.tier, score: pair.score, evidence: pair.evidence };
    const base = { transaction_id: tx.id, entry_id: entry.id, notification_ids: pairNotificationIds(pair, notifByEntry, notifByTx) };

    if (tx.currency !== entry.currency) {
      findings.push({
        ...base,
        dedupe_key: `currency_mismatch|tx:${tx.id}|entry:${entry.id}`,
        type: 'currency_mismatch',
        severity: 'critical',
        summary: `Currency differs for ${tx.object} ${tx.id}: Passerelle ${tx.currency}, statement ${entry.currency}`,
        details: { ...shared, internal_currency: tx.currency, statement_currency: entry.currency },
        expected_amount: tx.amount,
        observed_amount: entry.amount,
        currency: tx.currency,
        expected_status: null,
        observed_status: null,
        auto_target_status: null,
      });
    } else if (tx.amount !== entry.amount) {
      findings.push({
        ...base,
        dedupe_key: `amount_mismatch|tx:${tx.id}|entry:${entry.id}`,
        type: 'amount_mismatch',
        severity: 'high',
        summary: `Amount differs for ${tx.object} ${tx.id}: Passerelle ${tx.amount}, statement ${entry.amount} ${tx.currency}`,
        details: { ...shared, internal_amount: tx.amount, statement_amount: entry.amount },
        expected_amount: tx.amount,
        observed_amount: entry.amount,
        currency: tx.currency,
        expected_status: null,
        observed_status: null,
        auto_target_status: null,
      });
    }

    if (Math.abs(pair.dateDelta) > tolerance) {
      findings.push({
        ...base,
        dedupe_key: `date_mismatch|tx:${tx.id}|entry:${entry.id}`,
        type: 'date_mismatch',
        severity: 'low',
        summary: `Date differs by ${Math.round(Math.abs(pair.dateDelta) / 3_600_000)}h between ${tx.object} ${tx.id} and statement line ${entry.line}`,
        details: {
          ...shared,
          internal_date: tx.created_at,
          statement_date: entry.occurred_at,
          delta_ms: pair.dateDelta,
          tolerance_ms: tolerance,
        },
        expected_amount: null,
        observed_amount: null,
        currency: tx.currency,
        expected_status: null,
        observed_status: null,
        auto_target_status: null,
      });
    }

    if (!sameOutcome(tx.status, entry.status)) {
      const internalOpen = OPEN_STATUSES.includes(tx.status);
      const statementFinal = FINAL_STATUSES.includes(entry.status);
      const isUnprocessedRefund = tx.object === 'refund' && internalOpen && entry.status === 'succeeded';
      const critical =
        (tx.status === 'succeeded' && entry.status !== 'succeeded') ||
        (entry.status === 'succeeded' && (tx.status === 'failed' || tx.status === 'expired'));
      const canAuto =
        internalOpen &&
        statementFinal &&
        isAutoEligible(pair) &&
        pair.amountEqual &&
        pair.currencyEqual &&
        !autoBlockedEntries.has(entry.id) &&
        !conflictEntryIds.has(entry.id) &&
        !conflictTxIds.has(tx.id);
      const type: ReconciliationCaseType = isUnprocessedRefund ? 'refund_not_processed' : 'status_mismatch';
      findings.push({
        ...base,
        dedupe_key: `${type}|tx:${tx.id}|entry:${entry.id}`,
        type,
        severity: critical ? 'critical' : 'high',
        summary: isUnprocessedRefund
          ? `Refund ${tx.id} is ${tx.status} in Passerelle but succeeded in the operator statement`
          : `Status differs for ${tx.object} ${tx.id}: Passerelle ${tx.status}, statement ${entry.status}`,
        details: {
          ...shared,
          internal_status: tx.status,
          statement_status: entry.status,
          automatic_resolution_blocked_reason: canAuto ? null : blockedReason(internalOpen, statementFinal, pair, autoBlockedEntries.has(entry.id) || conflictEntryIds.has(entry.id) || conflictTxIds.has(tx.id)),
        },
        expected_amount: null,
        observed_amount: null,
        currency: tx.currency,
        expected_status: tx.status,
        observed_status: entry.status,
        auto_target_status: canAuto ? entry.status : null,
      });
    }
  }

  // ---- An entry with no transaction is an operator record Passerelle never saw.
  for (const entry of entries) {
    if (matchedEntries.has(entry.id) || ambiguousEntries.has(entry.id) || duplicateExtras.has(entry.id)) continue;
    const isRefund = entry.kind === 'refund';
    const type: ReconciliationCaseType = isRefund ? 'refund_not_recorded' : 'missing_in_passerelle';
    const severity: ReconciliationSeverity =
      entry.status === 'succeeded' ? 'critical' : entry.status === 'pending' || entry.status === 'unconfirmed' ? 'medium' : 'low';
    findings.push({
      dedupe_key: `${type}|entry:${entry.id}`,
      type,
      severity,
      summary: isRefund
        ? `Operator statement contains a ${entry.status} refund of ${entry.amount} ${entry.currency} with no refund record in Passerelle (line ${entry.line})`
        : `Operator statement contains a ${entry.status} ${entry.kind} of ${entry.amount} ${entry.currency} with no Passerelle transaction (line ${entry.line})`,
      transaction_id: null,
      entry_id: entry.id,
      notification_ids: notifByEntry.get(entry.id) ?? [],
      details: {
        statement_id: entry.statement_id,
        line: entry.line,
        operator_reference: entry.operator_reference,
        reference: entry.reference,
        payment_reference: entry.payment_reference,
        occurred_at: entry.occurred_at,
        transaction_kind: entry.kind,
      },
      expected_amount: null,
      observed_amount: entry.amount,
      currency: entry.currency,
      expected_status: null,
      observed_status: entry.status,
      auto_target_status: null,
    });
  }

  // ---- A transaction in the period with no statement entry is missing from the statement.
  for (const tx of transactions) {
    if (matchedTransactions.has(tx.id) || blockedTransactions.has(tx.id)) continue;
    const createdMs = Date.parse(tx.created_at);
    if (!(createdMs >= options.periodStartMs && createdMs < options.periodEndMs)) continue;
    // Failed attempts normally do not appear on a settlement statement.
    if (tx.status === 'failed' || tx.status === 'expired') continue;
    const refund = tx.object === 'refund';
    const type: ReconciliationCaseType = refund && tx.status === 'succeeded' ? 'refund_missing_from_statement' : 'missing_in_statement';
    findings.push({
      dedupe_key: `${type}|tx:${tx.id}`,
      type,
      severity: tx.status === 'succeeded' ? 'high' : 'medium',
      summary: refund
        ? `Succeeded refund ${tx.id} of ${tx.amount} ${tx.currency} is absent from the operator statement`
        : `${tx.object} ${tx.id} (${tx.status}) of ${tx.amount} ${tx.currency} is absent from the operator statement`,
      transaction_id: tx.id,
      entry_id: null,
      notification_ids: notifByTx.get(tx.id) ?? [],
      details: {
        transaction_kind: tx.object,
        internal_status: tx.status,
        created_at: tx.created_at,
        operator_reference: tx.operator_reference,
        reference: tx.reference,
        statement_ids: [...new Set(entries.map((e) => e.statement_id))],
      },
      expected_amount: tx.amount,
      observed_amount: null,
      currency: tx.currency,
      expected_status: tx.status,
      observed_status: null,
      auto_target_status: null,
    });
  }

  // Attach notification evidence to the matches, and return the matched pairs as candidates.
  const matches: MatchCandidate[] = [];
  for (const pair of matchedTransactions.values()) {
    matches.push({
      transaction: pair.transaction,
      entry: pair.entry,
      tier: pair.tier,
      score: pair.score,
      evidence: pair.evidence,
      conflicts: pair.conflicts,
      date_delta_ms: pair.dateDelta,
      amount_delta: pair.amountDelta,
      proof: pair.proof,
      auto_eligible: isAutoEligible(pair),
      notification_ids: pairNotificationIds(pair, notifByEntry, notifByTx),
    });
  }
  return { matches, findings };
}

// ---------------------------------------------------------------------------------------------

function index<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (!k) continue;
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return map;
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  return index(items, key);
}

function addAll<T>(set: Set<T>, items: Iterable<T>) {
  for (const item of items) set.add(item);
}

function pushTo(map: Map<string, string[]>, key: string | undefined, value: string) {
  if (!key) return;
  const list = map.get(key);
  if (list) {
    if (!list.includes(value)) list.push(value);
  } else map.set(key, [value]);
}

function sameOutcome(a: TransactionStatus, b: TransactionStatus): boolean {
  return a === b || (OPEN_STATUSES.includes(a) && OPEN_STATUSES.includes(b));
}

function isAutoEligible(pair: Scored): boolean {
  return pair.proof && pair.conflicts.length === 0 && pair.amountEqual && pair.currencyEqual;
}

function blockedReason(
  internalOpen: boolean,
  statementFinal: boolean,
  pair: Scored,
  conflictingEvidence: boolean,
): string {
  if (!internalOpen) return 'internal_status_is_final';
  if (!statementFinal) return 'statement_status_not_final';
  if (conflictingEvidence) return 'conflicting_notification_or_duplicate';
  if (!pair.proof) return 'no_reliable_operator_proof';
  if (pair.conflicts.length > 0) return 'conflicting_identifiers';
  if (!pair.amountEqual) return 'amount_differs';
  if (!pair.currencyEqual) return 'currency_differs';
  return 'policy';
}

function pairNotificationIds(pair: Scored, byEntry: Map<string, string[]>, byTx: Map<string, string[]>): string[] {
  return [...new Set([...(byEntry.get(pair.entry.id) ?? []), ...(byTx.get(pair.transaction.id) ?? [])])];
}

function describeFields(fields: Record<string, unknown>): string {
  return Object.keys(fields).join(', ');
}

function scorePair(tx: Transaction, entry: StatementEntry, tolerance: number, txById: Map<string, Transaction>): Scored | null {
  if (tx.object !== entry.kind) return null;
  const tOpRaw = tx.operator_reference?.trim() ?? '';
  const eOpRaw = entry.operator_reference?.trim() ?? '';
  const nTOp = normalizeReference(tOpRaw);
  const nEOp = normalizeReference(eOpRaw);
  const nTRef = normalizeReference(tx.reference);
  const nERef = normalizeReference(entry.reference);
  const nTxId = normalizeReference(tx.id);
  const txDate = Date.parse(tx.created_at);
  const entryDate = Date.parse(entry.occurred_at);
  const dateDelta = Number.isFinite(txDate) && Number.isFinite(entryDate) ? entryDate - txDate : Number.POSITIVE_INFINITY;
  const dateClose = Number.isFinite(dateDelta) && Math.abs(dateDelta) <= tolerance;
  const amountEqual = tx.amount === entry.amount;
  const currencyEqual = tx.currency === entry.currency;
  const phoneT = phoneTail(tx.phone);
  const phoneE = phoneTail(entry.phone);
  const phoneMatches = !!phoneT && !!phoneE && phoneT === phoneE;

  const evidence: string[] = [];
  const conflicts: string[] = [];
  interface Candidate {
    tier: ReconciliationMatchTier;
    base: number;
    proof: boolean;
    evidence: string;
  }
  const candidates: Candidate[] = [];

  if (nTOp && nEOp) {
    if (tOpRaw === eOpRaw) candidates.push({ tier: 'exact', base: 1, proof: true, evidence: 'operator_reference: exact' });
    else if (nTOp === nEOp) candidates.push({ tier: 'normalized', base: 0.99, proof: true, evidence: 'operator_reference: equal after normalization' });
    else {
      const sim = referenceSimilarity(nTOp, nEOp);
      if (sim >= FUZZY_THRESHOLD && Math.min(nTOp.length, nEOp.length) >= 6)
        candidates.push({ tier: 'fuzzy', base: 0.86, proof: false, evidence: `operator_reference: similar (${Math.round(sim * 100)}%)` });
    }
  }

  const opConflict = !!nTOp && !!nEOp && nTOp !== nEOp;
  const refConflict = !!nTRef && !!nERef && nTRef !== nERef;

  if (nTRef && nERef && nTRef === nERef) {
    if (opConflict) {
      candidates.push({ tier: 'reference', base: 0.8, proof: false, evidence: 'merchant reference: equal, but operator references differ' });
      conflicts.push('operator_reference');
    } else candidates.push({ tier: 'reference', base: 0.94, proof: true, evidence: 'merchant reference: equal after normalization' });
  } else if (nTRef && nERef) {
    const sim = referenceSimilarity(nTRef, nERef);
    if (!opConflict && sim >= FUZZY_THRESHOLD && Math.min(nTRef.length, nERef.length) >= 6)
      candidates.push({ tier: 'fuzzy', base: 0.82, proof: false, evidence: `merchant reference: similar (${Math.round(sim * 100)}%)` });
    if (opConflict) conflicts.push('merchant_reference');
  }

  if (nERef && nERef === nTxId) candidates.push({ tier: 'reference', base: 0.98, proof: true, evidence: 'statement reference: Passerelle transaction id' });
  if (nTOp && nERef && nTOp === nERef)
    candidates.push({ tier: 'reference', base: 0.9, proof: false, evidence: 'statement reference: equals internal operator reference' });
  if (nTRef && nEOp && nTRef === nEOp)
    candidates.push({ tier: 'reference', base: 0.9, proof: false, evidence: 'statement operator reference: equals internal merchant reference' });

  if (tx.object === 'refund' && entry.payment_reference && tx.payment_id) {
    const payment = txById.get(tx.payment_id);
    if (payment) {
      const wanted = normalizeReference(entry.payment_reference);
      const matchesPayment = [payment.operator_reference, payment.reference, payment.id].some((r) => normalizeReference(r) === wanted);
      if (matchesPayment) {
        const exactContext = amountEqual && currencyEqual && dateClose;
        candidates.push({
          tier: 'reference',
          base: exactContext ? 0.92 : 0.84,
          proof: false,
          evidence: exactContext
            ? 'statement refund points to the refunded payment; amount and date agree'
            : 'statement refund points to the refunded payment',
        });
      }
    }
  }

  const plainContext =
    !opConflict &&
    !refConflict &&
    amountEqual &&
    currencyEqual &&
    phoneMatches &&
    dateClose;
  if (plainContext)
    candidates.push({ tier: 'contextual', base: 0.88, proof: false, evidence: 'amount, currency, phone tail and date agree' });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.base - a.base);
  const best = candidates[0]!;
  for (const candidate of candidates) {
    if (candidate !== best && candidate.base >= best.base - 0.08) evidence.push(candidate.evidence);
  }
  evidence.unshift(best.evidence);

  let score = best.base;
  if (amountEqual && currencyEqual) score += 0.03;
  if (dateClose) score += 0.01;
  if (phoneMatches && best.tier !== 'contextual') score += 0.01;
  score = Math.min(1, Math.round(score * 1000) / 1000);
  if (amountEqual && currencyEqual) evidence.push('amount and currency agree');
  if (dateClose) evidence.push('date within tolerance');
  if (phoneMatches) evidence.push('phone tail agrees');
  if (!currencyEqual) evidence.push('currency differs');
  else if (!amountEqual) evidence.push('amount differs');

  return {
    transaction: tx,
    entry,
    tier: best.tier,
    score,
    evidence: [...new Set(evidence)],
    conflicts: [...new Set(conflicts)],
    dateDelta,
    amountDelta: entry.amount - tx.amount,
    proof: best.proof,
    amountEqual,
    currencyEqual,
  };
}

interface NotificationScore {
  score: number;
  evidence: string[];
}

function scoreNotificationAgainstEntry(n: ReconciliationNotification, e: StatementEntry, tolerance: number): NotificationScore {
  if (n.kind !== e.kind) return { score: 0, evidence: [] };
  const evidence: string[] = [];
  let base = 0;
  const nExt = normalizeReference(n.external_reference);
  const eOp = normalizeReference(e.operator_reference);
  const nRef = normalizeReference(n.reference);
  const eRef = normalizeReference(e.reference);
  const nPay = normalizeReference(n.payment_reference);
  const ePay = normalizeReference(e.payment_reference);
  if (nExt && eOp && nExt === eOp) {
    base = 0.99;
    evidence.push('operator_reference: equal after normalization');
  } else if (nRef && eRef && nRef === eRef) {
    base = 0.96;
    evidence.push('reference: equal after normalization');
  } else if ((nExt && eRef && nExt === eRef) || (nRef && eOp && nRef === eOp)) {
    base = 0.9;
    evidence.push('reference: cross-matched after normalization');
  } else if (nPay && ePay && nPay === ePay) {
    base = 0.9;
    evidence.push('payment_reference: equal after normalization');
  }
  if (base === 0) {
    const nDate = Date.parse(n.occurred_at);
    const eDate = Date.parse(e.occurred_at);
    const close = Number.isFinite(nDate) && Number.isFinite(eDate) && Math.abs(eDate - nDate) <= tolerance;
    const amountEqual = n.amount === e.amount && n.currency === e.currency;
    const nPhone = phoneTail(n.phone);
    const ePhone = phoneTail(e.phone);
    const phoneOk = !nPhone || !ePhone || nPhone === ePhone;
    if (!amountEqual || !close || !phoneOk) return { score: 0, evidence: [] };
    base = 0.82;
    evidence.push('amount, currency and date agree');
  }
  let score = base;
  if (n.amount === e.amount && n.currency === e.currency) {
    score += 0.02;
    evidence.push('amount and currency agree');
  }
  return { score: Math.min(1, score), evidence };
}

function scoreNotificationAgainstTx(n: ReconciliationNotification, t: Transaction, tolerance: number): NotificationScore {
  if (n.kind !== t.object) return { score: 0, evidence: [] };
  const evidence: string[] = [];
  let base = 0;
  const nExt = normalizeReference(n.external_reference);
  const tOp = normalizeReference(t.operator_reference);
  const nRef = normalizeReference(n.reference);
  const tRef = normalizeReference(t.reference);
  if (nExt && tOp && nExt === tOp) {
    base = 0.99;
    evidence.push('operator_reference: equal after normalization');
  } else if (nRef && tRef && nRef === tRef) {
    base = 0.96;
    evidence.push('reference: equal after normalization');
  } else if ((nExt && tRef && nExt === tRef) || (nRef && tOp && nRef === tOp)) {
    base = 0.9;
    evidence.push('reference: cross-matched after normalization');
  }
  if (base === 0) {
    const nDate = Date.parse(n.occurred_at);
    const tDate = Date.parse(t.created_at);
    const close = Number.isFinite(nDate) && Number.isFinite(tDate) && Math.abs(tDate - nDate) <= tolerance;
    const amountEqual = n.amount === t.amount && n.currency === t.currency;
    const nPhone = phoneTail(n.phone);
    const tPhone = phoneTail(t.phone);
    const phoneOk = !nPhone || !tPhone || nPhone === tPhone;
    if (!amountEqual || !close || !phoneOk) return { score: 0, evidence: [] };
    base = 0.82;
    evidence.push('amount, currency and date agree');
  }
  let score = base;
  if (n.amount === t.amount && n.currency === t.currency) {
    score += 0.02;
    evidence.push('amount and currency agree');
  }
  return { score: Math.min(1, score), evidence };
}
