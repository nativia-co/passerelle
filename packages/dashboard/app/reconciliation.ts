/** Reconciliation page of Passerelle: import statements, run, read reports, handle open cases. */
import { html, nothing, render, type TemplateResult } from 'lit';
import { currencyLabel, formatAmount, OPERATORS } from '@nativia/passerelle-ui';
import { currentTheme, toggleTheme } from './shared.js';

interface Format {
  id: string;
  label: string;
  description: string;
  content_type: string;
  operators: string[] | null;
}
interface StatementItem {
  id: string;
  operator: string;
  format: string;
  file_name: string | null;
  period_start: string;
  period_end: string;
  entry_count: number;
  imported_at: string;
  sha256: string;
}
interface Summary {
  statement_count: number;
  entry_count: number;
  internal_transaction_count: number;
  notification_count: number;
  match_count: number;
  discrepancy_count: number;
  auto_resolved_count: number;
  pending_case_count: number;
  requires_action_count: number;
  by_severity: Record<string, number>;
  by_type: Record<string, number>;
  statement_by_currency: Record<string, number>;
  internal_by_currency: Record<string, number>;
  matched_by_currency: Record<string, number>;
}
interface RunItem {
  id: string;
  operator: string;
  trigger: string;
  status: string;
  period_start: string;
  period_end: string;
  stats: Summary;
  error: string | null;
  report_id: string | null;
  started_at: string;
  finished_at: string | null;
  attempts: number;
  max_attempts: number;
}
interface Resolution {
  mode: string;
  action: string;
  actor: string;
  note: string;
  at: string;
  transaction_status: string | null;
}
interface CaseItem {
  id: string;
  operator: string;
  type: string;
  severity: string;
  status: string;
  summary: string;
  transaction_id: string | null;
  entry_id: string | null;
  first_seen_at: string;
  last_seen_at: string;
  occurrences: number;
  expected_amount: number | null;
  observed_amount: number | null;
  currency: string | null;
  expected_status: string | null;
  observed_status: string | null;
  details: Record<string, unknown>;
  resolution: Resolution | null;
  revision: number;
}
interface AuditItem {
  id: string;
  action: string;
  actor: string;
  at: string;
  summary: string;
  details: Record<string, unknown>;
}
interface ReportItem {
  id: string;
  run_id: string;
  operator: string;
  period_start: string;
  period_end: string;
  generated_at: string;
  summary: Summary;
  statements: StatementItem[];
  matches: unknown[];
  discrepancies: CaseItem[];
  audit_trail: AuditItem[];
  integrity: { algorithm: string; canonicalization: string; digest: string };
}
interface Verification {
  valid: boolean;
  expected: string;
  actual: string;
}
interface List<T> {
  data: T[];
}

const PAGE_KEY = 'pas-reconciliation-api-key';
const INJECTED_KEY = (window as unknown as { __PASSERELLE__?: { apiKey?: string } }).__PASSERELLE__?.apiKey;
const dateInput = (d: Date) => d.toISOString().slice(0, 10);
const today = new Date();
const utcMidnight = (offsetDays: number) =>
  new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + offsetDays));

const state = {
  key: INJECTED_KEY ?? sessionStorage.getItem(PAGE_KEY) ?? '',
  formats: [] as Format[],
  statements: [] as StatementItem[],
  runs: [] as RunItem[],
  cases: [] as CaseItem[],
  alerts: [] as CaseItem[],
  selectedCase: null as CaseItem | null,
  audit: [] as AuditItem[],
  report: null as ReportItem | null,
  verification: null as Verification | null,
  caseFilter: 'pending' as 'pending' | 'all' | 'resolved' | 'dismissed',
  importOperator: 'mtn_momo',
  importFormat: 'mtn_momo_csv',
  importStart: dateInput(utcMidnight(-30)),
  importEnd: dateInput(utcMidnight(1)),
  runOperator: 'mtn_momo',
  runStart: dateInput(utcMidnight(-1)),
  runEnd: dateInput(utcMidnight(0)),
  busy: false,
  error: '',
  notice: '',
};

const SEVERITY_LABEL: Record<string, string> = { critical: 'Critique', high: 'Élevée', medium: 'Moyenne', low: 'Basse' };
const SEVERITY_RANK: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 };
const STATUS_LABEL: Record<string, string> = {
  open: 'À traiter',
  in_review: 'En cours',
  resolved: 'Résolu',
  dismissed: 'Classé sans suite',
  completed: 'Terminé',
  failed: 'Échec',
  running: 'En cours',
  succeeded: 'Réussi',
  pending: 'En attente',
  unconfirmed: 'Non confirmé',
  expired: 'Expiré',
};
const TYPE_LABEL: Record<string, string> = {
  missing_in_passerelle: 'Transaction absente de Passerelle',
  missing_in_statement: 'Transaction absente du relevé',
  amount_mismatch: 'Montant différent',
  currency_mismatch: 'Devise différente',
  date_mismatch: 'Date différente',
  status_mismatch: 'Statut contradictoire',
  refund_not_processed: 'Remboursement non traité',
  refund_not_recorded: 'Remboursement absent de Passerelle',
  refund_missing_from_statement: 'Remboursement absent du relevé',
  notification_conflict: 'Notification contradictoire',
  unmatched_notification: 'Notification inconnue',
  duplicate_statement_entry: 'Doublon dans le relevé',
  ambiguous_match: 'Correspondance ambiguë',
};
const ACTION_LABEL: Record<string, string> = {
  'run.started': 'Rapprochement démarré',
  'run.completed': 'Rapprochement terminé',
  'run.failed': 'Rapprochement en échec',
  'case.detected': 'Écart détecté',
  'case.updated': 'Écart mis à jour',
  'case.reopened': 'Écart rouvert',
  'case.alerted': 'Alerte émise',
  'case.acknowledged': 'Cas pris en charge',
  'case.resolved': 'Cas résolu',
  'case.auto_resolved': 'Cas résolu automatiquement',
  'case.dismissed': 'Cas classé sans suite',
  'statement.imported': 'Relevé importé',
  'notification.ingested': 'Notification enregistrée',
};

const operatorName = (id: string) => OPERATORS[id]?.name ?? id;
const caseTitle = (type: string) => TYPE_LABEL[type] ?? type;
const dateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
const shortId = (id: string) => (id.length > 16 ? `${id.slice(0, 12)}…` : id);
const toIso = (value: FormDataEntryValue | null) => {
  const text = String(value ?? '');
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00.000Z` : text;
};
const money = (amount: number | null, currency: string | null) =>
  amount === null || !currency ? '—' : `${formatAmount(amount, currency)} ${currencyLabel(currency)}`;

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { authorization: `Bearer ${state.key}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
  return body as T;
}

function draw() {
  render(state.key ? page() : keyPage(), document.getElementById('app')!);
}

function busyWrap(task: () => Promise<void>): void {
  if (state.busy) return;
  state.busy = true;
  state.error = '';
  state.notice = '';
  draw();
  void task()
    .catch((err) => {
      state.error = err instanceof Error ? err.message : String(err);
    })
    .finally(() => {
      state.busy = false;
      draw();
    });
}

async function refreshData(): Promise<void> {
  if (!state.key) return;
  const [formats, statements, runs, cases, alerts] = await Promise.all([
    api<List<Format>>('/v1/reconciliation/formats'),
    api<List<StatementItem>>('/v1/reconciliation/statements?limit=50'),
    api<List<RunItem>>('/v1/reconciliation/runs?limit=20'),
    api<List<CaseItem>>('/v1/reconciliation/cases?limit=200'),
    api<List<CaseItem>>('/v1/reconciliation/alerts?limit=100'),
  ]);
  state.formats = formats.data;
  state.statements = statements.data;
  state.runs = runs.data;
  state.cases = cases.data;
  state.alerts = alerts.data;
  state.error = '';
  if (state.selectedCase) {
    const fresh = state.cases.find((c) => c.id === state.selectedCase!.id);
    if (fresh) state.selectedCase = fresh;
    else {
      state.selectedCase = null;
      state.audit = [];
    }
  }
  if (state.report) {
    const fresh = await api<ReportItem>(`/v1/reconciliation/reports/${state.report.id}`).catch(() => null);
    if (fresh) state.report = fresh;
  }
}

function keyPage(): TemplateResult {
  return html`<main class="recon-key">
    <div class="recon-key-card">
      <p class="recon-eyebrow">Passerelle · réconciliation</p>
      <h1>Retrouver les paiements que les systèmes ne racontent pas de la même façon.</h1>
      <p class="recon-muted">Cette page interroge l’API de réconciliation de votre serveur. Saisissez la clé API d’un compte pour consulter ses relevés, ses rapports et ses cas ouverts.</p>
      <form
        @submit=${(e: Event) => {
          e.preventDefault();
          const value = String(new FormData(e.currentTarget as HTMLFormElement).get('key') ?? '').trim();
          if (!value) return;
          state.key = value;
          sessionStorage.setItem(PAGE_KEY, value);
          state.error = '';
          busyWrap(async () => {
            await refreshData();
          });
        }}
      >
        <label for="api-key">Clé API</label>
        <input id="api-key" name="key" type="password" autocomplete="off" placeholder="sk_live_…" required />
        <button type="submit" class="recon-button">Ouvrir la réconciliation</button>
      </form>
      ${state.error ? html`<p class="recon-error" role="alert">${state.error}</p>` : nothing}
    </div>
  </main>`;
}

function hero(): TemplateResult {
  const pending = state.cases.filter((c) => c.status === 'open' || c.status === 'in_review').length;
  const lastRun = state.runs[0];
  return html`<section class="recon-hero">
    <div>
      <p class="recon-eyebrow">Passerelle · réconciliation</p>
      <h1>Les paiements, confrontés aux relevés officiels.</h1>
      <p class="recon-muted">Importez un relevé opérateur, lancez le rapprochement, puis traitez les écarts qui demandent une décision humaine. Chaque résolution est inscrite dans une piste d’audit inaltérable.</p>
    </div>
    <div class="recon-tiles">
      <a class="recon-tile ${state.alerts.length ? 'has-alert' : ''}" href="#cases">
        <span>Alertes à traiter</span><strong>${state.alerts.length}</strong>
      </a>
      <a class="recon-tile" href="#cases"><span>Cas en attente</span><strong>${pending}</strong></a>
      <div class="recon-tile"><span>Dernier rapprochement</span><strong>${lastRun ? STATUS_LABEL[lastRun.status] ?? lastRun.status : '—'}</strong><small>${lastRun ? dateTime(lastRun.finished_at ?? lastRun.started_at) : 'aucun'}</small></div>
    </div>
  </section>`;
}

function importPanel(): TemplateResult {
  const rawFormats = state.formats.filter((f) => f.id !== 'normalized_json');
  return html`<section class="recon-card" aria-labelledby="import-title">
    <h2 id="import-title">Importer un relevé</h2>
    <p class="recon-muted">Le fichier reste sur votre serveur. Les formats MTN MoMo, Orange Money, Wave, M-Pesa et les CSV/JSON génériques sont reconnus, avec leurs dates, montants et statuts propres.</p>
    <form class="recon-form" @submit=${handleImport}>
      <div class="recon-two">
        <label>Opérateur
          <select name="operator" .value=${state.importOperator} @change=${(e: Event) => { state.importOperator = (e.currentTarget as HTMLSelectElement).value; }}>
            ${Object.entries(OPERATORS).map(([id, info]) => html`<option value=${id} ?selected=${id === state.importOperator}>${info.name}</option>`)}
          </select>
        </label>
        <label>Format
          <select name="format" .value=${state.importFormat} @change=${(e: Event) => { state.importFormat = (e.currentTarget as HTMLSelectElement).value; }}>
            ${rawFormats.length
              ? rawFormats.map((f) => html`<option value=${f.id} ?selected=${f.id === state.importFormat}>${f.label}</option>`)
              : html`<option value="mtn_momo_csv">MTN MoMo CSV</option><option value="generic_csv">CSV générique</option><option value="generic_json">JSON générique</option>`}
          </select>
        </label>
      </div>
      <label>Fichier du relevé <input name="file" type="file" accept=".csv,.json,text/csv,application/json" required /></label>
      <div class="recon-two">
        <label>Début de période <input name="start" type="date" value=${state.importStart} required /></label>
        <label>Fin de période <input name="end" type="date" value=${state.importEnd} required /></label>
      </div>
      <button class="recon-button" type="submit" ?disabled=${state.busy}>Importer le relevé</button>
    </form>
  </section>`;
}

function runPanel(): TemplateResult {
  return html`<section class="recon-card" aria-labelledby="run-title">
    <h2 id="run-title">Lancer un rapprochement</h2>
    <p class="recon-muted">Le moteur prend tous les relevés de la période qui se chevauchent, les compare aux transactions et aux notifications, puis règle automatiquement les statuts que le relevé officiel confirme.</p>
    <form class="recon-form" @submit=${handleRun}>
      <label>Opérateur
        <select name="operator" .value=${state.runOperator} @change=${(e: Event) => { state.runOperator = (e.currentTarget as HTMLSelectElement).value; }}>
          ${Object.entries(OPERATORS).map(([id, info]) => html`<option value=${id} ?selected=${id === state.runOperator}>${info.name}</option>`)}
        </select>
      </label>
      <div class="recon-two">
        <label>Début <input name="start" type="date" value=${state.runStart} required /></label>
        <label>Fin (exclue) <input name="end" type="date" value=${state.runEnd} required /></label>
      </div>
      <button class="recon-button" type="submit" ?disabled=${state.busy}>Rapprocher maintenant</button>
    </form>
  </section>`;
}

function statementsPanel(): TemplateResult {
  return html`<section class="recon-card" aria-labelledby="statements-title">
    <h2 id="statements-title">Relevés importés</h2>
    ${state.statements.length
      ? html`<ul class="recon-list">
          ${state.statements.slice(0, 8).map(
            (s) => html`<li>
              <span class="recon-list-main"><strong>${operatorName(s.operator)}</strong><span>${s.file_name ?? s.format} · ${s.entry_count} ligne(s)</span></span>
              <span class="recon-list-meta">${dateTime(s.imported_at)}<br /><code>${s.sha256.slice(0, 10)}…</code></span>
            </li>`,
          )}
        </ul>`
      : html`<p class="recon-empty">Aucun relevé. Commencez par en importer un.</p>`}
  </section>`;
}

function runsPanel(): TemplateResult {
  return html`<section class="recon-card" aria-labelledby="runs-title">
    <h2 id="runs-title">Derniers rapprochements</h2>
    ${state.runs.length
      ? html`<ul class="recon-list">
          ${state.runs.map(
            (r) => html`<li>
              <span class="recon-list-main">
                <strong>${operatorName(r.operator)} <span class="recon-status status-${r.status}">${STATUS_LABEL[r.status] ?? r.status}</span></strong>
                <span>${r.stats.match_count} rapprochées · ${r.stats.discrepancy_count} écarts · ${r.stats.auto_resolved_count} auto-résolus · ${r.stats.requires_action_count} à traiter</span>
                ${r.error ? html`<span class="recon-error">${r.error}</span>` : nothing}
              </span>
              <span class="recon-list-meta">
                ${dateTime(r.finished_at ?? r.started_at)}<br />
                ${r.report_id
                  ? html`<button class="recon-link" @click=${() => busyWrap(() => openReport(r.report_id!))}>Voir le rapport</button>`
                  : html`<span>aucun rapport</span>`}
              </span>
            </li>`,
          )}
        </ul>`
      : html`<p class="recon-empty">Aucun rapprochement pour l’instant.</p>`}
  </section>`;
}

function filteredCases(): CaseItem[] {
  return state.cases
    .filter((c) =>
      state.caseFilter === 'pending'
        ? c.status === 'open' || c.status === 'in_review'
        : state.caseFilter === 'all'
          ? true
          : c.status === state.caseFilter,
    )
    .sort(
      (a, b) =>
        (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0) ||
        b.last_seen_at.localeCompare(a.last_seen_at),
    );
}

function casesPanel(): TemplateResult {
  const list = filteredCases();
  return html`<section class="recon-card" id="cases" aria-labelledby="cases-title">
    <div class="recon-card-head">
      <div>
        <h2 id="cases-title">Cas de réconciliation</h2>
        <p class="recon-muted">Un écart est unique par transaction et par relevé : le relancer met à jour le même cas, il ne le duplique pas.</p>
      </div>
      <label class="recon-inline">Afficher
        <select @change=${(e: Event) => { state.caseFilter = (e.currentTarget as HTMLSelectElement).value as typeof state.caseFilter; draw(); }}>
          <option value="pending" ?selected=${state.caseFilter === 'pending'}>À traiter</option>
          <option value="all" ?selected=${state.caseFilter === 'all'}>Tous</option>
          <option value="resolved" ?selected=${state.caseFilter === 'resolved'}>Résolus</option>
          <option value="dismissed" ?selected=${state.caseFilter === 'dismissed'}>Classés sans suite</option>
        </select>
      </label>
    </div>
    ${list.length
      ? html`<ul class="recon-cases">
          ${list.map(
            (c) => html`<li>
              <button class="recon-case ${state.selectedCase?.id === c.id ? 'selected' : ''}" @click=${() => busyWrap(() => selectCase(c.id))}>
                <span class="recon-badge sev-${c.severity}">${SEVERITY_LABEL[c.severity] ?? c.severity}</span>
                <span class="recon-case-main">
                  <strong>${caseTitle(c.type)}</strong>
                  <span>${c.summary}</span>
                  <small>${operatorName(c.operator)} · ${STATUS_LABEL[c.status] ?? c.status} · ${dateTime(c.last_seen_at)}${c.occurrences > 1 ? ` · vu ${c.occurrences} fois` : ''}</small>
                </span>
                <span class="recon-case-amount">${money(c.expected_amount ?? c.observed_amount, c.currency)}</span>
              </button>
            </li>`,
          )}
        </ul>`
      : html`<p class="recon-empty">${state.caseFilter === 'pending' ? 'Aucun cas en attente. Tout concorde, ou aucun rapprochement n’a encore été lancé.' : 'Aucun cas dans cette vue.'}</p>`}
  </section>`;
}

function caseDetail(): TemplateResult | typeof nothing {
  const c = state.selectedCase;
  if (!c) return nothing;
  const pending = c.status === 'open' || c.status === 'in_review';
  const canApply = !!c.transaction_id && !!c.observed_status && ['succeeded', 'failed', 'expired'].includes(c.observed_status);
  return html`<article class="recon-card recon-detail" aria-labelledby="case-title">
    <div class="recon-card-head">
      <div>
        <p class="recon-eyebrow">Cas ${shortId(c.id)} · ${operatorName(c.operator)}</p>
        <h2 id="case-title">${caseTitle(c.type)}</h2>
      </div>
      <span class="recon-badge sev-${c.severity}">${SEVERITY_LABEL[c.severity] ?? c.severity}</span>
    </div>
    <p>${c.summary}</p>
    <dl class="recon-facts">
      <div><dt>Statut du cas</dt><dd>${STATUS_LABEL[c.status] ?? c.status}</dd></div>
      <div><dt>Montant Passerelle</dt><dd>${money(c.expected_amount, c.currency)}</dd></div>
      <div><dt>Montant relevé</dt><dd>${money(c.observed_amount, c.currency)}</dd></div>
      <div><dt>Statut interne</dt><dd>${c.expected_status ? STATUS_LABEL[c.expected_status] ?? c.expected_status : '—'}</dd></div>
      <div><dt>Statut relevé</dt><dd>${c.observed_status ? STATUS_LABEL[c.observed_status] ?? c.observed_status : '—'}</dd></div>
      <div><dt>Transaction</dt><dd><code>${c.transaction_id ?? '—'}</code></dd></div>
      <div><dt>Détecté le</dt><dd>${dateTime(c.first_seen_at)}</dd></div>
      <div><dt>Observations</dt><dd>${c.occurrences}</dd></div>
    </dl>
    <details class="recon-details"><summary>Détails techniques</summary><pre>${JSON.stringify(c.details, null, 2)}</pre></details>
    ${pending
      ? html`<div class="recon-actions">
          ${c.status === 'open'
            ? html`<button class="recon-button secondary" ?disabled=${state.busy} @click=${() => busyWrap(() => caseAction(c.id, 'acknowledge', { actor: 'dashboard' }))}>Prendre en charge</button>`
            : nothing}
          <form class="recon-form" @submit=${(e: Event) => resolveForm(e, c)}>
            <label for="resolve-note">Décision et justification</label>
            <textarea id="resolve-note" name="note" rows="2" placeholder="Ce que vous avez vérifié auprès de l’opérateur"></textarea>
            ${canApply
              ? html`<label class="recon-check"><input type="checkbox" name="apply" value="operator_status" /> Appliquer le statut « ${STATUS_LABEL[c.observed_status!] ?? c.observed_status} » du relevé à la transaction interne</label>`
              : nothing}
            <button class="recon-button" type="submit" ?disabled=${state.busy}>Résoudre le cas</button>
          </form>
          <form class="recon-form recon-dismiss" @submit=${(e: Event) => dismissForm(e, c)}>
            <label for="dismiss-note">Classer sans suite (un motif est obligatoire)</label>
            <input id="dismiss-note" name="note" type="text" placeholder="Écart connu et accepté, par exemple" required />
            <button class="recon-link danger" type="submit" ?disabled=${state.busy}>Classer sans suite</button>
          </form>
        </div>`
      : html`<p class="recon-resolved"><strong>${c.resolution?.mode === 'automatic' ? 'Résolu automatiquement' : c.resolution?.mode === 'dismissed' ? 'Classé sans suite' : 'Résolu'}.</strong> ${c.resolution?.note || ''} <span class="recon-muted">— ${c.resolution?.actor ?? 'système'}, ${dateTime(c.resolution?.at)}</span></p>`}
    <h3>Piste d’audit</h3>
    ${state.audit.length
      ? html`<ol class="recon-audit">
          ${state.audit.map(
            (a) => html`<li>
              <span class="recon-audit-dot" aria-hidden="true"></span>
              <span><strong>${ACTION_LABEL[a.action] ?? a.action}</strong> <small>${a.actor} · ${dateTime(a.at)}</small><br /><span>${a.summary}</span></span>
            </li>`,
          )}
        </ol>`
      : html`<p class="recon-empty">Chargement de l’audit…</p>`}
  </article>`;
}

function reportPanel(): TemplateResult | typeof nothing {
  const r = state.report;
  if (!r) return nothing;
  const valid = state.verification?.valid;
  return html`<section class="recon-card" id="report" aria-labelledby="report-title">
    <div class="recon-card-head">
      <div>
        <p class="recon-eyebrow">Rapport ${shortId(r.id)}</p>
        <h2 id="report-title">${operatorName(r.operator)} · ${dateTime(r.period_start)} → ${dateTime(r.period_end)}</h2>
      </div>
      <div class="recon-report-actions">
        <button class="recon-button secondary" ?disabled=${state.busy} @click=${() => busyWrap(verifyReport)}>Vérifier l’intégrité</button>
        <button class="recon-link" @click=${downloadReport}>Télécharger le JSON</button>
      </div>
    </div>
    <p class="recon-integrity">Empreinte SHA-256 du rapport <code>${r.integrity.digest}</code></p>
    ${state.verification
      ? html`<p class="recon-verdict ${valid ? 'ok' : 'bad'}" role="status">${valid ? 'Intégrité vérifiée : le contenu correspond à l’empreinte.' : 'Le contenu ne correspond plus à l’empreinte : le rapport a été modifié.'}</p>`
      : nothing}
    <div class="recon-report-stats">
      <div><strong>${r.summary.match_count}</strong><span>rapprochements</span></div>
      <div><strong>${r.summary.discrepancy_count}</strong><span>écarts constatés</span></div>
      <div><strong>${r.summary.auto_resolved_count}</strong><span>résolus automatiquement</span></div>
      <div><strong>${r.summary.requires_action_count}</strong><span>à traiter</span></div>
    </div>
    <div class="recon-byseverity">
      ${Object.entries(r.summary.by_severity).filter(([, n]) => n > 0).map(([s, n]) => html`<span class="recon-badge sev-${s}">${SEVERITY_LABEL[s] ?? s} : ${n}</span>`)}
    </div>
    <details class="recon-details" open>
      <summary>${r.discrepancies.length} écart(s) dans ce rapport</summary>
      ${r.discrepancies.length
        ? html`<ul class="recon-report-cases">
            ${r.discrepancies.map(
              (c) => html`<li>
                <span class="recon-badge sev-${c.severity}">${SEVERITY_LABEL[c.severity] ?? c.severity}</span>
                <span><strong>${caseTitle(c.type)}</strong> — ${c.summary}</span>
                <span class="recon-status status-${c.status}">${STATUS_LABEL[c.status] ?? c.status}</span>
              </li>`,
            )}
          </ul>`
        : html`<p class="recon-empty">Aucun écart : les deux systèmes concordent sur ce périmètre.</p>`}
    </details>
    <p class="recon-muted">${r.statements.length} relevé(s), ${r.matches.length} correspondance(s), ${r.audit_trail.length} événement(s) d’audit scellés dans ce rapport.</p>
  </section>`;
}

function page(): TemplateResult {
  return html`<header class="recon-bar">
      <div class="recon-brand"><span class="recon-mark" aria-hidden="true">P</span><span><strong>Passerelle</strong><small>Réconciliation</small></span></div>
      <span class="spacer"></span>
      <span class="recon-muted recon-key-state">${state.busy ? 'Mise à jour…' : 'Données de votre compte'}</span>
      <button class="recon-icon" aria-label=${currentTheme() === 'dark' ? 'Thème clair' : 'Thème sombre'} @click=${() => { toggleTheme(); draw(); }}>${currentTheme() === 'dark' ? '☀' : '☾'}</button>
    </header>
    <main class="recon-shell">
      ${hero()}
      ${state.error ? html`<p class="recon-error recon-banner" role="alert">${state.error}</p>` : nothing}
      ${state.notice ? html`<p class="recon-notice recon-banner" role="status">${state.notice}</p>` : nothing}
      <div class="recon-grid">
        <div class="recon-main">${casesPanel()}${caseDetail()}${reportPanel()}</div>
        <aside class="recon-side">${importPanel()}${runPanel()}${statementsPanel()}${runsPanel()}</aside>
      </div>
    </main>`;
}

// ---------------------------------------------------------------------------------------------
// Actions

function handleImport(e: Event): void {
  e.preventDefault();
  const form = e.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const file = data.get('file');
  if (!(typeof File !== 'undefined' && file instanceof File) || file.size === 0) {
    state.error = 'Choisissez un fichier de relevé.';
    draw();
    return;
  }
  busyWrap(async () => {
    const content = await file.text();
    const result = await api<{ statement: StatementItem; replayed: boolean }>('/v1/reconciliation/statements', {
      method: 'POST',
      body: JSON.stringify({
        operator: data.get('operator'),
        format: data.get('format'),
        file_name: file.name,
        period_start: toIso(data.get('start')),
        period_end: toIso(data.get('end')),
        content,
      }),
    });
    state.notice = result.replayed
      ? `Ce relevé (${result.statement.entry_count} lignes) était déjà importé : il n’a pas été dupliqué.`
      : `Relevé importé : ${result.statement.entry_count} ligne(s). Lancez maintenant le rapprochement de la période.`;
    state.runOperator = result.statement.operator;
    await refreshData();
    form.reset();
  });
}

function handleRun(e: Event): void {
  e.preventDefault();
  const data = new FormData(e.currentTarget as HTMLFormElement);
  busyWrap(async () => {
    const result = await api<{ run: RunItem; report: ReportItem | null; claimed: boolean }>('/v1/reconciliation/runs', {
      method: 'POST',
      body: JSON.stringify({
        operator: data.get('operator'),
        period_start: toIso(data.get('start')),
        period_end: toIso(data.get('end')),
      }),
    });
    state.report = result.report;
    state.verification = null;
    state.notice =
      result.run.status === 'completed'
        ? `Rapprochement terminé : ${result.run.stats.discrepancy_count} écart(s) constaté(s), dont ${result.run.stats.auto_resolved_count} réglé(s) automatiquement.`
        : `Le rapprochement a échoué : ${result.run.error ?? 'erreur inconnue'}`;
    await refreshData();
  });
}

async function selectCase(id: string): Promise<void> {
  const [c, audit] = await Promise.all([
    api<CaseItem>(`/v1/reconciliation/cases/${id}`),
    api<List<AuditItem>>(`/v1/reconciliation/cases/${id}/audit`),
  ]);
  state.selectedCase = c;
  state.audit = audit.data;
  draw();
  requestAnimationFrame(() => document.getElementById('case-title')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
}

async function caseAction(id: string, action: 'acknowledge' | 'resolve' | 'dismiss', body: Record<string, unknown>): Promise<void> {
  await api(`/v1/reconciliation/cases/${id}/${action}`, { method: 'POST', body: JSON.stringify(body) });
  state.notice = action === 'acknowledge' ? 'Cas pris en charge.' : action === 'resolve' ? 'Cas résolu.' : 'Cas classé sans suite.';
  await refreshData();
  await selectCase(id);
}

function resolveForm(e: Event, c: CaseItem): void {
  e.preventDefault();
  const data = new FormData(e.currentTarget as HTMLFormElement);
  const apply = data.get('apply') === 'operator_status' ? 'operator_status' : 'none';
  const note = String(data.get('note') ?? '');
  busyWrap(() => caseAction(c.id, 'resolve', { actor: 'dashboard', note, apply }));
}

function dismissForm(e: Event, c: CaseItem): void {
  e.preventDefault();
  const data = new FormData(e.currentTarget as HTMLFormElement);
  busyWrap(() => caseAction(c.id, 'dismiss', { actor: 'dashboard', note: String(data.get('note') ?? '') }));
}

async function openReport(id: string): Promise<void> {
  const report = await api<ReportItem>(`/v1/reconciliation/reports/${id}`);
  state.report = report;
  state.verification = null;
  draw();
  requestAnimationFrame(() => document.getElementById('report')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
}

async function verifyReport(): Promise<void> {
  if (!state.report) return;
  const check = await api<Verification>(`/v1/reconciliation/reports/${state.report.id}/verify`);
  state.verification = check;
  draw();
}

function downloadReport(): void {
  if (!state.report) return;
  const blob = new Blob([JSON.stringify(state.report, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `passerelle-rapport-${state.report.run_id}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

// Initial load, then a light refresh (never while an action is running).
void refreshData()
  .then(draw)
  .catch((err) => {
    state.error = err instanceof Error ? err.message : String(err);
    draw();
  });
draw();
setInterval(() => {
  if (!state.key || state.busy) return;
  void refreshData()
    .then(draw)
    .catch((err) => {
      state.error = err instanceof Error ? err.message : String(err);
      draw();
    });
}, 5000);
