import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = (name: string) => fileURLToPath(new URL(`../app-dist/${name}`, import.meta.url));
const file = (name: string) => readFileSync(path(name), 'utf8');

export interface DashboardAssetsOptions {
  /** Serve the developer dashboard on `/`. It receives the API key: local development only. Default true. */
  dashboard?: boolean;
  /** Serve the reconciliation page on `/reconciliation`. Default true. */
  reconciliation?: boolean;
}

/**
 * The built pages, ready for `createPasserelleServer({ ui })`: the developer dashboard on `/`
 * and the simulated customer page on `/checkout/:id`, which never sees any key.
 */
export function dashboardAssets({ dashboard = true, reconciliation = true }: DashboardAssetsOptions = {}) {
  const assets: Record<string, { type: string; body: string | Uint8Array }> = {
    '/assets/checkout.js': { type: 'text/javascript; charset=utf-8', body: file('checkout.js') },
    '/assets/app.css': { type: 'text/css; charset=utf-8', body: file('app.css') },
  };
  if (dashboard) assets['/assets/app.js'] = { type: 'text/javascript; charset=utf-8', body: file('app.js') };
  if (reconciliation) assets['/assets/reconciliation.js'] = { type: 'text/javascript; charset=utf-8', body: file('reconciliation.js') };
  for (const name of FONT_FILES) assets[`/assets/${name}`] = { type: 'font/woff2', body: readFileSync(path(name)) };
  return {
    ...(dashboard ? { html: file('index.html') } : {}),
    checkoutHtml: file('checkout.html'),
    ...(reconciliation ? { reconciliationHtml: file('reconciliation.html') } : {}),
    assets,
  };
}

const FONT_FILES: string[] = JSON.parse(file('fonts.json'));
