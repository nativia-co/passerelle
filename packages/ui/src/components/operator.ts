import { css, html, LitElement } from 'lit';
import { RIVES_VIEWBOX, rivesGlyph } from '../internal/rives.js';
import { BRAND_LOGOS } from '../internal/brand-logos.generated.js';
import { operatorInfo } from '../internal/operators.js';
import { defineOnce } from '../internal/define.js';
import { base, visuallyHidden } from '../internal/styles.js';

/**
 * An operator: its own logo, so customers recognise their payment method, and its name.
 * The logos are trademarks of their owners, outside the Apache licence (see brand/NOTICE.md).
 * `marks="neutral"` draws the Passerelle symbol in the operator's colour instead, as do
 * operators without a logo.
 */
export class PasOperator extends LitElement {
  static override properties = {
    operator: { reflect: true },
    compact: { type: Boolean, reflect: true },
    marks: { reflect: true },
  };
  declare operator: string;
  declare compact: boolean;
  declare marks: 'logos' | 'neutral';

  constructor() {
    super();
    this.operator = 'mtn_momo';
    this.compact = false;
    this.marks = 'logos';
  }

  static override styles = [
    base,
    visuallyHidden,
    css`
      :host { display: inline-flex; align-items: center; gap: var(--pas-space-4); font-weight: var(--pas-font-weight-semibold); font-size: var(--pas-font-size-body); }
      .mark { width: var(--pas-size-control-sm); height: var(--pas-size-control-sm); border-radius: var(--pas-shape-badge); background: var(--pas-color-surface-sunken); display: grid; place-items: center; flex: none; }
      .mark.logo { overflow: hidden; box-shadow: inset 0 0 0 var(--pas-border-width-hairline, 1px) var(--pas-color-line); }
      .mark.logo img { width: 100%; height: 100%; object-fit: cover; display: block; }
      /* Sized from the mark so the symbol stays centred at any size, nudged up for its low weight. */
      svg { width: 62%; aspect-ratio: 100 / 61.8; transform: translateY(-4%); }
    `,
  ];

  override render() {
    const info = operatorInfo(this.operator);
    const logo = this.marks === 'neutral' ? undefined : BRAND_LOGOS[this.operator];
    const mark = logo
      ? html`<span class="mark logo" part="mark" aria-hidden="true"><img src=${logo} alt="" draggable="false" /></span>`
      : html`<span class="mark" part="mark" aria-hidden="true"><svg viewBox=${RIVES_VIEWBOX}>${rivesGlyph(info.color)}</svg></span>`;
    return html`${mark}<span class=${this.compact ? 'vh' : ''}>${info.name}</span>`;
  }
}

defineOnce('pas-operator', PasOperator);
