import { css, html, LitElement, nothing } from 'lit';
import { defineOnce } from '../internal/define.js';
import { currencyLabel, formatPhone } from '../internal/format.js';
import { COPY, lang } from '../internal/i18n.js';
import { operatorInfo } from '../internal/operators.js';
import { base } from '../internal/styles.js';
import type { CrossingState } from './crossing.js';
import './amount.js';
import './crossing.js';
import './button.js';
import './operator.js';

export interface CheckoutTransaction {
  id: string;
  operator: string;
  amount: number;
  currency: string;
  /** E.164 numbers are grouped for reading; anything else (a masked number) is shown as given. */
  phone: string;
  reference: string | null;
  status: 'pending' | 'unconfirmed' | 'succeeded' | 'failed' | 'expired';
  /** ISO date. When set, a countdown is shown while pending. */
  expires_at?: string;
}

/**
 * What a customer sees while paying: the amount first, who receives it, then what to do on
 * their phone. It never asks for a PIN: on mobile money the PIN is typed on the phone only,
 * and a web page that asks for it teaches people to fall for phishing.
 *
 * French by default; `lang="en"` for English.
 *
 * @slot actions - buttons placed under the instructions (the simulator puts approve and decline here)
 * @slot note - a line at the bottom
 * @fires pas-resend - the customer asks for a new request on their phone (when `resendable`)
 */
export class PasCheckout extends LitElement {
  static override properties = {
    transaction: { attribute: false },
    merchant: {},
    lang: {},
    resendable: { type: Boolean },
    flat: { type: Boolean, reflect: true },
    marks: {},
    now: { state: true },
  };
  declare transaction: CheckoutTransaction | null;
  declare merchant: string;
  declare lang: string;
  declare resendable: boolean;
  /** No own background: for use inside a sheet or a page that already provides one. */
  declare flat: boolean;
  /** `neutral`: Passerelle's marks instead of the operators' logos. */
  declare marks: 'logos' | 'neutral';
  declare now: number;
  private ticker: ReturnType<typeof setInterval> | undefined;

  constructor() {
    super();
    this.transaction = null;
    this.merchant = '';
    this.lang = 'fr';
    this.resendable = false;
    this.marks = 'logos';
    this.flat = false;
    this.now = Date.now();
  }

  static override styles = [
    base,
    css`
      :host { display: block; width: 100%; max-width: var(--pas-size-sheet); }
      .sheet { display: grid; gap: var(--pas-space-6); padding: var(--pas-space-7) var(--pas-space-6) var(--pas-space-6); border-radius: var(--pas-shape-sheet); background: var(--pas-color-surface); box-shadow: var(--pas-shadow-overlay); }
      :host([flat]) .sheet { padding: 0; background: none; box-shadow: none; border-radius: 0; }
      .head { display: flex; align-items: center; justify-content: space-between; gap: var(--pas-space-5); }
      .to { font-size: var(--pas-font-size-caption); color: var(--pas-color-text-muted); text-align: right; }
      .to b { display: block; font-size: var(--pas-font-size-body); color: var(--pas-color-text); }
      .amount { display: grid; justify-items: center; gap: var(--pas-space-4); text-align: center; }
      pas-crossing { width: 38.2%; }
      .msg { display: grid; gap: var(--pas-space-3); margin: 0; text-align: center; text-wrap: balance; }
      .msg strong { font-size: var(--pas-font-size-body); font-weight: var(--pas-font-weight-semibold); }
      .msg span { font-size: var(--pas-font-size-body); color: var(--pas-color-text-muted); line-height: var(--pas-font-line-height-normal); }
      .clock { font-size: var(--pas-font-size-caption); color: var(--pas-color-text-muted); font-variant-numeric: tabular-nums; }
      dl { display: grid; grid-template-columns: auto 1fr; gap: var(--pas-space-4) var(--pas-space-5); margin: 0; padding: var(--pas-space-5) 0; border-block: 1px solid var(--pas-color-line); font-size: var(--pas-font-size-caption); }
      dt { color: var(--pas-color-text-muted); }
      dd { margin: 0; text-align: right; font-weight: var(--pas-font-weight-semibold); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
      dd.mono { font-family: var(--pas-font-family-mono); font-weight: var(--pas-font-weight-medium); font-stretch: 87.5%; }
      .actions { display: grid; gap: var(--pas-space-4); }
      .actions:not(:has(*)) { display: none; }
      .safety, .note { font-size: var(--pas-font-size-caption); color: var(--pas-color-text-muted); text-align: center; text-wrap: balance; }
    `,
  ];

  override updated() {
    const counting = this.transaction?.status === 'pending' && !!this.transaction.expires_at;
    if (counting && !this.ticker) this.ticker = setInterval(() => (this.now = Date.now()), 1000);
    if (!counting && this.ticker) this.stop();
  }

  override disconnectedCallback() {
    this.stop();
    super.disconnectedCallback();
  }

  private stop() {
    clearInterval(this.ticker);
    this.ticker = undefined;
  }

  private remaining(): string | null {
    const at = this.transaction?.expires_at;
    if (!at) return null;
    const s = Math.max(0, Math.round((Date.parse(at) - this.now) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  override render() {
    const tx = this.transaction;
    if (!tx) return nothing;
    const t = COPY[lang(this.lang)];
    const pending = tx.status === 'pending';
    const left = pending ? this.remaining() : null;
    return html`<section class="sheet" aria-labelledby="amount" lang=${lang(this.lang)}>
      <div class="head">
        <pas-operator operator=${tx.operator} marks=${this.marks}></pas-operator>
        ${this.merchant ? html`<span class="to">${t.paying}<b>${this.merchant}</b></span>` : nothing}
      </div>
      <div class="amount" id="amount">
        <pas-crossing state=${tx.status as CrossingState} label=${t.crossing[tx.status]}></pas-crossing>
        <pas-amount size="display-m" .value=${tx.amount} currency=${tx.currency}></pas-amount>
      </div>
      <p class="msg" role="status" aria-live="polite">
        <strong>${t.status[tx.status]}</strong>
        ${pending ? html`<span>${t.instructions[tx.operator] ?? t.instructions.default}</span>` : nothing}
        ${left ? html`<span class="clock">${t.expiresIn(left)}</span>` : nothing}
      </p>
      <div class="actions">
        <slot name="actions"></slot>
        ${pending && this.resendable
          ? html`<pas-button variant="ghost" full @click=${() => this.dispatchEvent(new CustomEvent('pas-resend', { bubbles: true, composed: true }))}>${t.resend}</pas-button>`
          : nothing}
      </div>
      <dl>
        <dt>${t.from}</dt><dd class="mono">${formatPhone(tx.phone)}</dd>
        <dt>${t.reference}</dt><dd class="mono">${tx.reference ?? tx.id}</dd>
        <dt>${t.via}</dt><dd>${operatorInfo(tx.operator).name} · ${currencyLabel(tx.currency)}</dd>
      </dl>
      ${pending ? html`<span class="safety">${t.neverPin}</span>` : nothing}
      <span class="note"><slot name="note"></slot></span>
    </section>`;
  }
}

defineOnce('pas-checkout', PasCheckout);
