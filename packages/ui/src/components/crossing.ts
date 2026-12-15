import { css, html, LitElement, svg } from 'lit';
import { RIVE_MAJOR, RIVE_MINOR, RIVES_VIEWBOX } from '../internal/rives.js';
import { defineOnce } from '../internal/define.js';
import { base } from '../internal/styles.js';

export type CrossingState = 'idle' | 'pending' | 'unconfirmed' | 'succeeded' | 'failed' | 'expired';

const LABELS: Record<CrossingState, string> = { idle: '', pending: 'Waiting for the customer', unconfirmed: 'Awaiting confirmation', succeeded: 'Paid', failed: 'Failed', expired: 'Expired' };

/**
 * The symbol as a status: the customer's bank on the left, the merchant's on the right.
 * `pending`: the customer's bank waits in slate while the merchant's breathes at the golden
 * point. `unconfirmed`: the same slate, still: the outcome is not known yet. `succeeded`: both turn green and the merchant's bank rises into place (the only
 * 890ms motion of the system). `failed`: the banks part, in red. `expired`: they fade.
 * With `prefers-reduced-motion` the states change without moving.
 */
export class PasCrossing extends LitElement {
  static override properties = { state: { reflect: true }, label: {} };
  declare state: CrossingState;
  /** Accessible name. Defaults to an English word for the state. */
  declare label: string | undefined;

  constructor() {
    super();
    this.state = 'idle';
  }

  static override styles = [
    base,
    css`
      :host { display: block; width: 100%; aspect-ratio: 100 / 61.8; }
      svg { width: 100%; height: 100%; overflow: visible; }
      path { fill: var(--pas-color-line-strong); transform-origin: 61.8px 61.8px; transform-box: view-box;
        transition: fill var(--pas-duration-base) var(--pas-easing-out), transform var(--pas-duration-base) var(--pas-easing-out), opacity var(--pas-duration-base); }
      :host([state='pending']) .major { fill: var(--pas-color-pending); }
      :host([state='pending']) .minor { fill: var(--pas-color-pending); opacity: 0.38; animation: breathe 2.4s var(--pas-easing-in-out) infinite; }
      :host([state='unconfirmed']) path { fill: var(--pas-color-pending); }
      :host([state='unconfirmed']) .minor { opacity: 0.38; transform: scale(0.618); }
      :host([state='succeeded']) path { fill: var(--pas-color-success); }
      :host([state='succeeded']) .minor { animation: rise var(--pas-duration-crossing) var(--pas-easing-out) both; }
      :host([state='failed']) path { fill: var(--pas-color-danger); }
      :host([state='failed']) .minor { transform: translateX(8px); opacity: 0.38; }
      :host([state='expired']) svg { opacity: 0.5; }
      @keyframes breathe { 0%, 100% { transform: scale(0.618); } 50% { transform: scale(1); } }
      @keyframes rise { from { transform: scale(0.618); opacity: 0.38; } to { transform: none; opacity: 1; } }
      @media (prefers-reduced-motion: reduce) {
        :host([state='pending']) .minor, :host([state='succeeded']) .minor { animation: none; }
        path { transition: none; }
      }
    `,
  ];

  override render() {
    return html`<svg viewBox=${RIVES_VIEWBOX} role="img" aria-label=${this.label ?? LABELS[this.state]}>
      ${svg`<path class="major" d=${RIVE_MAJOR} /><path class="minor" d=${RIVE_MINOR} />`}
    </svg>`;
  }
}

defineOnce('pas-crossing', PasCrossing);
