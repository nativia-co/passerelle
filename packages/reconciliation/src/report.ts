import {
  newId,
  type ReconciliationAuditEvent,
  type ReconciliationCase,
  type ReconciliationMatch,
  type ReconciliationReport,
  type ReconciliationReportStatement,
  type ReconciliationRun,
  type ReconciliationSummary,
} from '@nativia/passerelle-core';
import { canonicalJson, sha256Hex } from './canonical.js';

export const REPORT_INTEGRITY_ALGORITHM = 'sha256' as const;
export const REPORT_CANONICALIZATION = 'sorted-json-v1' as const;

/**
 * Hash of everything in the report except the digest field itself. Object keys are sorted, so
 * the same report hashes the same way whatever order a store returns JSON properties in.
 */
export function reportDigest(report: ReconciliationReport): string {
  return sha256Hex(
    canonicalJson({
      ...report,
      integrity: { ...report.integrity, digest: '' },
    }),
  );
}

export interface BuildReconciliationReportInput {
  run: ReconciliationRun;
  statements: ReconciliationReportStatement[];
  matches: ReconciliationMatch[];
  cases: ReconciliationCase[];
  auditTrail: ReconciliationAuditEvent[];
  summary: ReconciliationSummary;
  generatedAt: string;
  reportId?: string;
}

/** Builds the complete snapshot and seals it with its SHA-256 digest. */
export function buildReconciliationReport(input: BuildReconciliationReportInput): ReconciliationReport {
  const unsigned: ReconciliationReport = {
    id: input.reportId ?? newId('rpt'),
    object: 'reconciliation_report',
    account_id: input.run.account_id,
    operator: input.run.operator,
    run_id: input.run.id,
    period_start: input.run.period_start,
    period_end: input.run.period_end,
    generated_at: input.generatedAt,
    summary: input.summary,
    statements: input.statements,
    matches: input.matches,
    discrepancies: input.cases,
    audit_trail: input.auditTrail,
    integrity: { algorithm: REPORT_INTEGRITY_ALGORITHM, canonicalization: REPORT_CANONICALIZATION, digest: '' },
  };
  return {
    ...unsigned,
    integrity: { ...unsigned.integrity, digest: reportDigest(unsigned) },
  };
}

/**
 * Recomputes the digest from the report content. Any edit to a field, a case, a match or the
 * audit trail makes `valid` false without needing the original database.
 */
export function verifyReconciliationReport(report: ReconciliationReport): { valid: boolean; expected: string; actual: string } {
  const actual = reportDigest(report);
  const expected = typeof report.integrity?.digest === 'string' ? report.integrity.digest : '';
  return { valid: actual === expected, expected, actual };
}
