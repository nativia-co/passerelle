import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { HttpRoute } from '@nativia/passerelle-core';
import { ApiError } from '@nativia/passerelle-core';
import { type ApiOptions, handleApiRequest, MAX_BODY } from './api.js';

export { maskPhone, publicView } from './api.js';

export interface ServerOptions extends ApiOptions {
  /**
   * Pages served without authentication. `html` is the developer dashboard on `/`: it may
   * contain `<!--passerelle-config-->`, replaced by the runtime config (dev only).
   * `checkoutHtml` is the customer page on `/checkout/:id`: it never receives any key.
   */
  ui?: {
    html?: string;
    checkoutHtml?: string;
    reconciliationHtml?: string;
    assets: Record<string, { type: string; body: string | Uint8Array }>;
  };
}

export type { HttpRoute };

export function createPasserelleServer(options: ServerOptions): Server {
  return createServer((req, res) => {
    handle(options, req, res).catch((err) => {
      const apiErr = err instanceof ApiError ? err : new ApiError(500, 'operator_error', 'Internal error');
      if (!(err instanceof ApiError)) console.error(err);
      send(res, apiErr.status, apiErr.toJSON());
    });
  });
}

async function handle(o: ServerOptions, req: IncomingMessage, res: ServerResponse) {
  const method = req.method ?? 'GET';
  const path = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';

  if (o.ui && method === 'GET') {
    const asset = o.ui.assets[path];
    if (asset) {
      res.writeHead(200, { 'content-type': asset.type, 'cache-control': 'no-cache' });
      return res.end(asset.body);
    }
    if (path === '/' && o.ui.html) {
      // Development only: the dashboard runs on localhost with the test key.
      const config = JSON.stringify({ apiKey: o.apiKey }).replace(/</g, '\\u003c');
      return sendHtml(res, o.ui.html.replace('<!--passerelle-config-->', `<script>window.__PASSERELLE__=${config}</script>`));
    }
    if (path === '/reconciliation' && o.ui.reconciliationHtml) {
      // The reconciliation page never embeds the key on a production server (`html` is absent
      // there): it asks for it and keeps it in sessionStorage. In development it shares the
      // simulator dashboard's injected test key.
      let page = o.ui.reconciliationHtml;
      if (o.ui.html) {
        const config = JSON.stringify({ apiKey: o.apiKey }).replace(/</g, '\\u003c');
        page = page.replace('<!--passerelle-config-->', `<script>window.__PASSERELLE__=${config}</script>`);
      }
      return sendHtml(res, page);
    }
    if (o.ui.checkoutHtml && /^\/checkout\/[\w-]+$/.test(path)) return sendHtml(res, o.ui.checkoutHtml);
  }

  const headers: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v[0] : v;
  const body = method === 'POST' ? await readBody(req) : undefined;
  const r = await handleApiRequest(o, { method, url: req.url ?? '/', headers, body });
  for (const [k, v] of Object.entries(r.headers)) res.setHeader(k, v);
  send(res, r.status, r.body);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new ApiError(413, 'invalid_request', 'Body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendHtml(res: ServerResponse, body: string) {
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(body);
}

function send(res: ServerResponse, status: number, body: unknown) {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body, null, 2));
}
