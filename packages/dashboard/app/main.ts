/** The developer dashboard of the simulator (local only: it holds the test API key). */
import '@nativia/passerelle-ui/define';
import type { CheckoutTransaction, ListTransaction } from '@nativia/passerelle-ui';
import { OPERATORS } from '@nativia/passerelle-ui';
import { html, nothing, render } from 'lit';
import { currentTheme, poll, toggleTheme } from './shared.js';

interface Tx extends ListTransaction, CheckoutTransaction {
  status: ListTransaction['status'];
  next_action: { type: 'redirect'; url: string } | null;
  failure_message: string | null;
  updated_at: string;
  expires_at: string;
}
interface Scenario { suffix: string; name: string; description: string }
interface Delivery { event_id: string; event_type: string; url: string; attempt: number; status: number | null; error: string | null; at: string }

const KEY: string = (window as unknown as { __PASSERELLE__?: { apiKey: string } }).__PASSERELLE__?.apiKey ?? 'sk_test_passerelle';

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { ...init, headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', ...(init.headers ?? {}) } });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
  return body as T;
}

const PREFIX: Record<string, string> = {
  mtn_momo: '+2376700',
  orange_money: '+2376990',
  wave: '+2217700',
  mpesa: '+2547000',
  airtel_money: '+2567500',
  moov_money: '+2290100',
};
const CURRENCY: Record<string, string> = { mtn_momo: 'XAF', orange_money: 'XAF', wave: 'XOF', mpesa: 'KES', airtel_money: 'UGX', moov_money: 'XOF' };
/** Amount typed in the form, in major units, to the API's minor units (KES has 2 decimals). */
const MINOR: Record<string, number> = { KES: 100 };

const state = {
  txs: [] as Tx[],
  scenarios: [] as Scenario[],
  deliveries: [] as Delivery[],
  endpoints: [] as string[],
  selected: new URLSearchParams(location.search).get('tx'),
  scenario: '0000',
  operator: 'mtn_momo',
  error: '',
  busy: false,
};

function switchTheme() {
  toggleTheme();
  draw();
}
const isDark = () => currentTheme() === 'dark';

async function refresh() {
  try {
    const [p, o, h] = await Promise.all([
      api<{ data: Tx[] }>('/v1/payments?limit=100'),
      api<{ data: Tx[] }>('/v1/payouts?limit=100'),
      api<{ data: Delivery[]; endpoints: string[] }>('/v1/simulator/webhooks'),
    ]);
    state.txs = [...p.data, ...o.data].sort((a, b) => (a.id < b.id ? 1 : -1));
    state.deliveries = h.data;
    state.endpoints = h.endpoints;
  } catch (err) {
    state.error = (err as Error).message;
  }
  draw();
}

async function send(e: Event) {
  e.preventDefault();
  const form = new FormData(e.target as HTMLFormElement);
  state.busy = true;
  state.error = '';
  draw();
  try {
    const kind = form.get('kind') === 'payouts' ? 'payouts' : 'payments';
    const currency = CURRENCY[state.operator]!;
    const tx = await api<Tx>(`/v1/${kind}`, {
      method: 'POST',
      headers: { 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({
        amount: Math.round(Number(form.get('amount')) * (MINOR[currency] ?? 1)),
        currency,
        operator: state.operator,
        phone: `${PREFIX[state.operator]}${state.scenario}`,
        reference: `TEST-${Math.floor(1000 + Math.random() * 9000)}`,
        description: 'Simulator test',
      }),
    });
    state.selected = tx.id;
  } catch (err) {
    state.error = (err as Error).message;
  }
  state.busy = false;
  await refresh();
}

async function resolve(id: string, verb: 'approve' | 'decline') {
  try {
    await api(`/v1/simulator/transactions/${id}/${verb}`, { method: 'POST' });
  } catch (err) {
    state.error = (err as Error).message;
  }
  await refresh();
}

const isToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();

function figure() {
  // FCFA is one figure for people: Central (XAF) and West (XOF) African francs are at par.
  const todays = state.txs.filter((t) => t.object === 'payment' && isToday(t.created_at));
  const collected = todays.filter((t) => t.status === 'succeeded' && (t.currency === 'XAF' || t.currency === 'XOF')).reduce((a, t) => a + t.amount, 0);
  const waiting = state.txs.filter((t) => t.status === 'pending').length;
  const unconfirmed = state.txs.filter((t) => t.status === 'unconfirmed').length;
  const failed = todays.filter((t) => t.status === 'failed' || t.status === 'expired').length;
  return html`<section class="figure" aria-labelledby="collected">
    <pas-text id="collected" variant="caption" tone="muted">Collected today, in FCFA</pas-text>
    <pas-amount size="display-l" .value=${collected} currency="XAF"></pas-amount>
    <p class="line"><b>${todays.length}</b> payments today. <b>${waiting}</b> waiting for a customer, <b>${failed}</b> failed or expired.${unconfirmed ? html` <b>${unconfirmed}</b> unconfirmed: the operator has not said whether money moved.` : nothing}</p>
  </section>`;
}

function sendForm() {
  return html`<section aria-labelledby="send-title">
    <div class="section-head"><pas-text id="send-title" variant="title" as="h2">Test a payment</pas-text></div>
    <form class="send" @submit=${send}>
      <pas-field label="Operator">
        <select name="operator" .value=${state.operator} @change=${(e: Event) => { state.operator = (e.target as HTMLSelectElement).value; draw(); }}>
          ${Object.keys(PREFIX).map((op) => html`<option value=${op} ?selected=${op === state.operator}>${OPERATORS[op]?.name ?? op}</option>`)}
        </select>
      </pas-field>
      <pas-field label="Type">
        <select name="kind"><option value="payments">Payment</option><option value="payouts">Payout</option></select>
      </pas-field>
      <pas-field class="wide" label="Amount" trailing=${CURRENCY[state.operator] === 'XAF' || CURRENCY[state.operator] === 'XOF' ? 'FCFA' : CURRENCY[state.operator]} hint=${`The customer's number ends with ${state.scenario}: choose the outcome below.`}>
        <input name="amount" type="text" inputmode="numeric" pattern="[0-9]+" autocomplete="off" value="5000" required />
      </pas-field>
      <pas-button class="wide" type="submit" full ?loading=${state.busy}>Send test payment</pas-button>
    </form>
    <p class="error" role="alert">${state.error}</p>
  </section>`;
}

function scenarios() {
  return html`<section aria-labelledby="scen-title">
    <div class="section-head"><pas-text id="scen-title" variant="title" as="h2">Outcome</pas-text><pas-text variant="caption" tone="muted">Last 4 digits of the number</pas-text></div>
    <ul class="scenarios">
      ${state.scenarios.map(
        (s) => html`<li><button aria-pressed=${s.suffix === state.scenario ? 'true' : 'false'} @click=${() => { state.scenario = s.suffix; draw(); }}>
          <code>${s.suffix}</code><span>${s.description}</span>
        </button></li>`,
      )}
    </ul>
  </section>`;
}

function hooks() {
  return html`<section aria-labelledby="hooks-title">
    <div class="section-head"><pas-text id="hooks-title" variant="title" as="h2">Webhooks</pas-text></div>
    ${state.endpoints.length
      ? html`<ul class="hooks">
          ${state.deliveries.slice(0, 8).map(
            (d) => html`<li><span>${d.event_type}</span><span class=${d.status && d.status < 300 ? 'ok' : 'ko'}>${d.status ?? 'error'}</span>
              <time>${new Date(d.at).toLocaleTimeString()}</time><code>attempt ${d.attempt}</code></li>`,
          )}
        </ul>${state.deliveries.length ? nothing : html`<pas-text variant="caption" tone="muted">Sending to ${state.endpoints.join(', ')}. Nothing yet.</pas-text>`}`
      : html`<pas-text variant="body" tone="muted">No endpoint. Restart with <pas-text variant="code">--forward-to http://localhost:3000/webhooks</pas-text> to receive signed events.</pas-text>`}
  </section>`;
}

function detail() {
  const tx = state.txs.find((t) => t.id === state.selected);
  const close = () => {
    state.selected = null;
    draw();
  };
  return html`<pas-sheet side="right" label=${tx?.object === 'payout' ? 'Payout' : 'Payment'} ?open=${!!tx} @pas-close=${close}>
    ${tx
      ? html`<div class="detail">
          <pas-checkout flat .transaction=${tx}>
            ${tx.status === 'pending' || tx.status === 'unconfirmed'
              ? html`<div slot="actions" class="actions">
                  <pas-button @click=${() => resolve(tx.id, 'approve')}>Approve</pas-button>
                  <pas-button variant="secondary" @click=${() => resolve(tx.id, 'decline')}>Decline</pas-button>
                </div>`
              : nothing}
            <span slot="note">${tx.status === 'pending' ? 'What your customer reads. Approve or decline as if you were their phone.' : (tx.failure_message ?? '')}</span>
          </pas-checkout>
          ${tx.next_action ? html`<pas-button variant="secondary" href=${tx.next_action.url} target="_blank">Open the customer page <pas-icon slot="end" name="arrow-up-right"></pas-icon></pas-button>` : nothing}
          <details>
            <summary>API object</summary>
            <pre>${JSON.stringify(tx, null, 2)}</pre>
          </details>
        </div>`
      : nothing}
  </pas-sheet>`;
}

function dashboard() {
  return html`<header class="bar">
      <pas-logo></pas-logo>
      <span class="mode">Simulator. No real money moves here.</span>
      <span class="spacer"></span>
      <pas-button variant="ghost" size="sm" label=${isDark() ? 'Light theme' : 'Dark theme'} @click=${switchTheme}><pas-icon name=${isDark() ? 'sun' : 'moon'}></pas-icon></pas-button>
    </header>
    <main>
      <div class="major">
        ${figure()}
        <section aria-labelledby="tx-title">
          <div class="section-head"><pas-text id="tx-title" variant="title" as="h2">Transactions</pas-text><pas-text variant="caption" tone="muted">${state.txs.length} in this session</pas-text></div>
          <pas-transaction-list .transactions=${state.txs} .selected=${state.selected ?? undefined} empty="Nothing yet. Send a test transaction, or call POST /v1/payments." @pas-select=${(e: CustomEvent<{ id: string }>) => { state.selected = e.detail.id; draw(); }}></pas-transaction-list>
        </section>
      </div>
      <aside class="minor">
        ${sendForm()}
        ${scenarios()}
        ${hooks()}
      </aside>
    </main>
    ${detail()}`;
}

const root = document.getElementById('app')!;
function draw() {
  render(dashboard(), root);
}

// The top bar turns to glass only once content scrolls under it.
addEventListener('scroll', () => document.body.classList.toggle('scrolled', scrollY > 0), { passive: true });

api<{ data: Scenario[] }>('/v1/simulator/scenarios').then((r) => {
  state.scenarios = r.data;
  draw();
});
poll(refresh);
