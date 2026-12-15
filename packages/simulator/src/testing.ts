/** Helpers to test code that uses Passerelle: a fast simulated engine and event waiters. */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Engine, type EngineOptions } from '@nativia/passerelle-core';
import { FINAL_STATUSES, OPERATORS, type PasserelleEvent, type Transaction } from '@nativia/passerelle-core';
import { SimulatedNetwork } from './simulator.js';

export function fastEngine(extra: Partial<EngineOptions> = {}) {
  const network = new SimulatedNetwork({ confirmDelayMs: 30, slowDelayMs: 120, timeoutMs: 80, statusOutageMs: 60 });
  const engine = new Engine({
    connectors: network.connectors(OPERATORS),
    pollIntervalMs: 10,
    maxPollIntervalMs: 20,
    initiateRetryDelayMs: 5,
    ...extra,
  });
  return { engine, network };
}

/** The next event of a transaction, or the next one matching `accept`. */
export function waitForEvent(
  engine: Engine,
  id: string,
  timeoutMs = 2000,
  accept: (e: PasserelleEvent) => boolean = () => true,
): Promise<PasserelleEvent> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no event for ${id}`)), timeoutMs);
    const off = engine.onEvent((e) => {
      if (e.data.id === id && accept(e)) {
        clearTimeout(timer);
        off();
        resolve(e);
      }
    });
  });
}

/** Waits for the final status (`succeeded`, `failed` or `expired`), past any `unconfirmed` event. */
export async function final(engine: Engine, tx: Transaction, timeoutMs = 2000): Promise<Transaction> {
  if (FINAL_STATUSES.includes(tx.status)) return tx;
  const waiting = waitForEvent(engine, tx.id, timeoutMs, (e) => FINAL_STATUSES.includes(e.data.status));
  const now = await engine.get(tx.id);
  return FINAL_STATUSES.includes(now.status) ? now : (await waiting).data;
}

export async function listen(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
