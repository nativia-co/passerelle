/**
 * The page a customer lands on for redirect operators (Wave, Orange Money Web Payment),
 * simulated. It knows no API key: it reads the public checkout view and, in the simulator
 * only, lets you play the customer's phone.
 */
import '@nativia/passerelle-ui/define';
import type { CheckoutTransaction } from '@nativia/passerelle-ui';
import { operatorInfo } from '@nativia/passerelle-ui';
import { html, nothing, render } from 'lit';
import { poll } from './shared.js';

const id = decodeURIComponent(location.pathname.split('/').pop() ?? '');
const root = document.getElementById('app')!;
let tx: CheckoutTransaction | null = null;
let error = '';
let busy = false;

async function load() {
  const res = await fetch(`/v1/checkout/${encodeURIComponent(id)}`);
  const body = await res.json();
  if (!res.ok) error = body?.error?.message ?? `HTTP ${res.status}`;
  else tx = body;
  draw();
  return tx?.status === 'pending' || tx?.status === 'unconfirmed' || !tx;
}

async function decide(verb: 'approve' | 'decline') {
  busy = true;
  draw();
  await fetch(`/v1/simulator/checkout/${encodeURIComponent(id)}/${verb}`, { method: 'POST' });
  busy = false;
  await load();
}

function draw() {
  render(
    html`<main class="customer">
      ${tx
        ? html`<pas-checkout .transaction=${tx}>
            ${tx.status === 'pending'
              ? html`<div slot="actions" class="phone">
                  <span>Simulateur : jouez le téléphone du client.</span>
                  <pas-button full ?loading=${busy} @click=${() => decide('approve')}>Le client valide</pas-button>
                  <pas-button full variant="secondary" ?disabled=${busy} @click=${() => decide('decline')}>Le client refuse</pas-button>
                </div>`
              : nothing}
            <span slot="note">Page ${operatorInfo(tx.operator).name} simulée. Aucun argent réel ne circule.</span>
          </pas-checkout>`
        : html`<p class="muted" role="status">${error || 'Chargement…'}</p>`}
      <pas-logo></pas-logo>
    </main>`,
    root,
  );
}

poll(load);
