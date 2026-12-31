import {
  ApiError,
  type Operator,
  type ReconciliationCaseStatus,
  type ReconciliationCaseType,
  type ReconciliationNotificationInput,
  type ReconciliationRunStatus,
  type ReconciliationSeverity,
  type ResolveCaseInput,
} from '@nativia/passerelle-core';
import type { CaseActionInput, ImportStatementInput, ReconcileInput, ReconciliationEngine } from '@nativia/passerelle-reconciliation';

/**
 * The authenticated HTTP surface of the reconciliation engine, mounted by `api.ts` under
 * `/v1/reconciliation`. It is transport-free like the rest of the API: the Node server and
 * tests give it a method, a URL and a parsed body.
 */
export async function handleReconciliationApi(
  engine: ReconciliationEngine,
  account: string,
  method: string,
  segments: string[],
  url: URL,
  json: () => unknown,
): Promise<{ status: number; body: unknown }> {
  const [head, id, action] = segments;
  const text = (name: string): string | undefined => url.searchParams.get(name) ?? undefined;
  const count = (name: string): number | undefined => {
    const raw = url.searchParams.get(name);
    if (raw === null || raw === '') return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  };
  const operator = (): Operator | undefined => text('operator') as Operator | undefined;
  const body = (): Record<string, unknown> => {
    const value = json();
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new ApiError(400, 'invalid_request', 'Body must be a JSON object');
    return value as Record<string, unknown>;
  };
  const list = (data: unknown) => ({ object: 'list', data });

  if (head === 'formats' && method === 'GET' && !id) return { status: 200, body: list(engine.listFormats()) };

  if (head === 'statements') {
    if (method === 'GET' && !id) return { status: 200, body: list(await engine.listStatements(account, { operator: operator(), limit: count('limit') })) };
    if (method === 'POST' && !id) {
      const result = await engine.importStatement(account, body() as unknown as ImportStatementInput);
      return { status: result.replayed ? 200 : 201, body: { statement: result.statement, replayed: result.replayed } };
    }
    if (method === 'GET' && id && !action) return { status: 200, body: await engine.getStatement(account, id) };
  }

  if (head === 'notifications') {
    if (method === 'GET' && !id)
      return { status: 200, body: list(await engine.listNotifications(account, { operator: operator(), limit: count('limit') })) };
    if (method === 'POST' && !id) {
      const result = await engine.ingestNotification(account, body() as unknown as ReconciliationNotificationInput);
      return { status: result.replayed ? 200 : 201, body: { notification: result.notification, replayed: result.replayed } };
    }
  }

  if (head === 'runs') {
    if (method === 'GET' && !id)
      return {
        status: 200,
        body: list(
          await engine.listRuns(account, {
            operator: operator(),
            status: text('status') as ReconciliationRunStatus | undefined,
            limit: count('limit'),
          }),
        ),
      };
    if (method === 'POST' && !id) {
      const input = body();
      const result = await engine.reconcile({ ...input, account } as unknown as ReconcileInput);
      return { status: result.claimed ? 201 : 200, body: { run: result.run, report: result.report, claimed: result.claimed } };
    }
    if (method === 'GET' && id && !action) return { status: 200, body: await engine.getRun(account, id) };
    if (method === 'GET' && id && action === 'cases') return { status: 200, body: list(await engine.listRunCases(account, id)) };
    if (method === 'GET' && id && action === 'matches') return { status: 200, body: list(await engine.listRunMatches(account, id)) };
    if (method === 'GET' && id && action === 'audit') return { status: 200, body: list(await engine.listRunAudit(account, id)) };
  }

  if (head === 'reports') {
    if (method === 'GET' && !id) {
      const reports = await engine.listReports(account, { operator: operator(), limit: count('limit') });
      return {
        status: 200,
        body: list(
          reports.map((r) => ({
            id: r.id,
            object: 'reconciliation_report',
            account_id: r.account_id,
            operator: r.operator,
            run_id: r.run_id,
            period_start: r.period_start,
            period_end: r.period_end,
            generated_at: r.generated_at,
            summary: r.summary,
            statements: r.statements,
            integrity: r.integrity,
          })),
        ),
      };
    }
    if (method === 'GET' && id && !action) return { status: 200, body: await engine.getReport(account, id) };
    if (method === 'GET' && id && action === 'verify') return { status: 200, body: await engine.verifyReport(account, id) };
  }

  if (head === 'cases') {
    if (method === 'GET' && !id)
      return {
        status: 200,
        body: list(
          await engine.listCases(account, {
            operator: operator(),
            status: text('status') as ReconciliationCaseStatus | undefined,
            severity: text('severity') as ReconciliationSeverity | undefined,
            type: text('type') as ReconciliationCaseType | undefined,
            limit: count('limit'),
          }),
        ),
      };
    if (method === 'GET' && id && !action) return { status: 200, body: await engine.getCase(account, id) };
    if (method === 'GET' && id && action === 'audit') return { status: 200, body: list(await engine.listCaseAudit(account, id)) };
    if (method === 'POST' && id && action === 'acknowledge') {
      const input = body();
      return { status: 200, body: await engine.acknowledgeCase(account, id, input as unknown as CaseActionInput) };
    }
    if (method === 'POST' && id && action === 'resolve') {
      const input = body();
      return { status: 200, body: await engine.resolveCase(account, id, input as unknown as ResolveCaseInput) };
    }
    if (method === 'POST' && id && action === 'dismiss') {
      const input = body();
      return { status: 200, body: await engine.dismissCase(account, id, input as unknown as CaseActionInput) };
    }
  }

  if (head === 'alerts' && method === 'GET' && !id)
    return { status: 200, body: list(await engine.listAlerts(account, { operator: operator(), limit: count('limit') })) };

  throw new ApiError(404, 'not_found', `No reconciliation route for ${method} ${url.pathname}`);
}
