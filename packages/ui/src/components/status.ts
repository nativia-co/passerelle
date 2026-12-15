import { css, html, LitElement } from 'lit';
import { defineOnce } from '../internal/define.js';
import { base } from '../internal/styles.js';
import './icon.js';

export type Status = 'pending' | 'unconfirmed' | 'succeeded' | 'failed' | 'expired';

const LABELS: Record<Status, string> = { pending: 'Pending', unconfirmed: 'Unconfirmed', succeeded: 'Succeeded', failed: 'Failed', expired: 'Expired' };
const ICONS: Record<Status, 'clock' | 'check' | 'close'> = { pending: 'clock', unconfirmed: 'clock', succeeded: 'check', failed: 'close', expired: 'clock' };

/** Transaction status. Color plus icon plus word, so it never depends on color alone. */
export class PasStatus extends LitElement {
  static override properties = { status: { reflect: true } };
  declare status: Status;

  constructor() {
    super();
    this.status = 'pending';
  }

  static override styles = [
    base,
    css`
      :host { display: inline-flex; }
      .s { display: inline-flex; align-items: center; gap: var(--pas-space-3); padding: var(--pas-space-2) var(--pas-space-5) var(--pas-space-2) var(--pas-space-4); line-height: var(--pas-font-line-height-snug); border-radius: var(--pas-shape-badge); font-size: var(--pas-font-size-caption); font-weight: var(--pas-font-weight-semibold); }
      pas-icon { font-size: 1.15em; }
      :host([status='pending']) .s { background: var(--pas-color-pending-surface); color: var(--pas-color-pending); }
      :host([status='unconfirmed']) .s { background: var(--pas-color-pending-surface); color: var(--pas-color-pending); }
      :host([status='succeeded']) .s { background: var(--pas-color-success-surface); color: var(--pas-color-success); }
      :host([status='failed']) .s { background: var(--pas-color-danger-surface); color: var(--pas-color-danger); }
      :host([status='expired']) .s { background: var(--pas-color-surface-sunken); color: var(--pas-color-text-muted); }
    `,
  ];

  /** A status that changes under the user's eyes settles in, so the change is noticed. */
  override updated(changed: Map<string, unknown>) {
    if (changed.get('status') === undefined || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const duration = Number.parseFloat(getComputedStyle(this).getPropertyValue('--pas-duration-slow')) || 340;
    this.renderRoot.querySelector('.s')?.animate([{ opacity: 0.4, transform: 'scale(0.94)' }, { opacity: 1, transform: 'none' }], {
      duration,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    });
  }

  override render() {
    return html`<span class="s" part="status"><pas-icon name=${ICONS[this.status]}></pas-icon><slot>${LABELS[this.status]}</slot></span>`;
  }
}

defineOnce('pas-status', PasStatus);
