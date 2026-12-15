import { css, html, LitElement } from 'lit';
import { RIVES_VIEWBOX, rivesGlyph } from '../internal/rives.js';
import { BRAND_LOGOS } from '../internal/brand-logos.generated.js';
import { operatorInfo } from '../internal/operators.js';

/** Logos drawn with their own shape, never clipped to the tile (see the styles below). */
const OWN_SHAPE = new Set(['orange_money', 'wave']);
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
      /* A light tile in both themes, like the operators' own tiles, so every brand colour reads on
         it. The hairline sits over the logo, so a white logo tile keeps its edge on a white page. */
      .mark { position: relative; width: var(--pas-size-control-sm); height: var(--pas-size-control-sm); border-radius: var(--pas-shape-badge); background: var(--pas-color-paper-50); display: grid; place-items: center; flex: none; overflow: hidden; }
      .mark::after { content: ''; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px rgb(20 24 29 / 0.08); pointer-events: none; }
      .mark.logo img { width: 100%; height: 100%; object-fit: cover; display: block; }
      /* As in the mobile SDKs: Orange's logo is a square by its brand rules, and Wave's icon
         carries its own rounded corners. Neither is reshaped, so no tile shows around them. */
      .mark.logo.own { border-radius: 0; background: none; }
      .mark.logo.own::after { display: none; }
      /* Sized from the mark so the symbol stays centred at any size, nudged up for its low weight. */
      svg { width: 62%; aspect-ratio: 100 / 61.8; transform: translateY(-4%); }
    `,
  ];

  override render() {
    const info = operatorInfo(this.operator);
    const logo = this.marks === 'neutral' ? undefined : BRAND_LOGOS[this.operator];
    const mark = logo
      ? html`<span class=${OWN_SHAPE.has(this.operator) ? 'mark logo own' : 'mark logo'} part="mark" aria-hidden="true"><img src=${logo} alt="" draggable="false" /></span>`
      : html`<span class="mark" part="mark" aria-hidden="true"><svg viewBox=${RIVES_VIEWBOX}>${rivesGlyph(info.color)}</svg></span>`;
    return html`${mark}<span class=${this.compact ? 'vh' : ''}>${info.name}</span>`;
  }
}

defineOnce('pas-operator', PasOperator);
