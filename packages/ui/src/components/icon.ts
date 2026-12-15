import { css, LitElement, svg } from 'lit';
import { defineOnce } from '../internal/define.js';
import { base } from '../internal/styles.js';

/** One stroke set, drawn on the same 24 grid with a 1.75 stroke. Add icons here, never inline. */
const PATHS = {
  check: svg`<path d="M5 12.5l4.5 4.5L19 7.5" />`,
  close: svg`<path d="M6 6l12 12M18 6L6 18" />`,
  'arrow-up-right': svg`<path d="M7 17L17 7M9 7h8v8" />`,
  'arrow-right': svg`<path d="M5 12h14M13 6l6 6-6 6" />`,
  copy: svg`<rect x="8" y="8" width="12" height="12" rx="3" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />`,
  clock: svg`<circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" />`,
  sun: svg`<circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />`,
  moon: svg`<path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z" />`,
  phone: svg`<rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18.5h2" />`,
  code: svg`<path d="M9 7l-5 5 5 5M15 7l5 5-5 5" />`,
  github: svg`<path d="M9 19c-4 1.3-4-2-6-2.5m12 4.5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1-.3-3.4 1.3a11.6 11.6 0 0 0-6 0C6.8 1.8 5.8 2.1 5.8 2.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4.4 8.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" />`,
} as const;

export type IconName = keyof typeof PATHS;

/** Decorative by default. Give it a `label` when it carries meaning on its own. */
export class PasIcon extends LitElement {
  static override properties = { name: { reflect: true }, label: {} };
  declare name: IconName;
  declare label: string | undefined;

  static override styles = [
    base,
    css`
      /* An icon takes the colour of the text around it (base sets the text colour on every host). */
      :host { display: inline-flex; width: 1.25em; height: 1.25em; flex: none; color: inherit; }
      svg { width: 100%; height: 100%; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
    `,
  ];

  override render() {
    const path = PATHS[this.name] ?? PATHS.close;
    return this.label
      ? svg`<svg viewBox="0 0 24 24" role="img" aria-label=${this.label}>${path}</svg>`
      : svg`<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  }
}

defineOnce('pas-icon', PasIcon);
