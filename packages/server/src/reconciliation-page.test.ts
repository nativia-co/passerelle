import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { test } from 'node:test';
import { Engine, MemoryStore } from '@nativia/passerelle-core';
import { ReconciliationEngine } from '@nativia/passerelle-reconciliation';
import { createPasserelleServer, type ServerOptions } from './server.js';

const KEY = 'sk_test_0123456789abcdef';
const PAGE = '<!doctype html><html><body><!--passerelle-config--><div>reconciliation</div></body></html>';

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function app(ui: NonNullable<ServerOptions['ui']>) {
  const store = new MemoryStore();
  const engine = new Engine({ connectors: [], store });
  const server = createPasserelleServer({
    engine,
    apiKey: KEY,
    reconciliation: new ReconciliationEngine({ store }),
    ui,
  });
  return { engine, server };
}

test('the reconciliation page is served and shares the dev dashboard key, never on a keyless server', async () => {
  const dev = app({ html: PAGE, reconciliationHtml: PAGE, assets: {} });
  const devBase = await listen(dev.server);
  try {
    const page = await fetch(`${devBase}/reconciliation`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    const html = await page.text();
    assert.ok(html.includes(`window.__PASSERELLE__={"apiKey":"${KEY}"}`));
    assert.match(html, /reconciliation/);
  } finally {
    dev.server.close();
    dev.engine.close();
  }

  const production = app({ reconciliationHtml: PAGE, assets: {} });
  const productionBase = await listen(production.server);
  try {
    const page = await fetch(`${productionBase}/reconciliation`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(!html.includes(KEY), 'the production reconciliation page never embeds the API key');
    assert.ok(!html.includes('__PASSERELLE__'));
    assert.equal((await fetch(`${productionBase}/`)).status, 404);
    const api = await fetch(`${productionBase}/v1/reconciliation/formats`, {
      headers: { authorization: `Bearer ${KEY}` },
    });
    assert.equal(api.status, 200);
  } finally {
    production.server.close();
    production.engine.close();
  }
});
