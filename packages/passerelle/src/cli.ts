#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  type Connector,
  consoleLogger,
  Engine,
  type Operator,
  OPERATORS,
  type ReconciliationStore,
  type Store,
} from '@nativia/passerelle-core';
import { ReconciliationEngine, ReconciliationScheduler } from '@nativia/passerelle-reconciliation';
import {
  MpesaConnector,
  MtnMomoConnector,
  OrangeMoneyConnector,
  OrangeMoneySenegalConnector,
  WaveConnector,
  flutterwaveConnectors,
  paystackConnectors,
} from '@nativia/passerelle-connectors';
import { dashboardAssets } from '@nativia/passerelle-dashboard';
import { createPasserelleServer, WebhookDispatcher, type WebhookEndpoint } from '@nativia/passerelle-server';
import { ScenarioWebhookPublisher, SCENARIOS, SimulatedNetwork, simulatorRoutes } from '@nativia/passerelle-simulator';

const VERSION = '0.6.0';
const DEV_KEY = 'sk_test_passerelle';

const HELP = `Passerelle ${VERSION} · one open source API for mobile money

Usage:
  passerelle dev [options]     Local simulator of every operator, with a dashboard
  passerelle start             Server configured by environment variables (see .env.example)
  passerelle scenarios [--json]  List the simulator's test phone numbers

Options for scenarios:
      --json                   Print the scenarios as a JSON array

Options for dev:
  -p, --port <port>            Port (default 8787, or $PORT)
  -f, --forward-to <url>       Send signed webhooks to this URL (repeatable)
      --webhook-secret <s>     Secret used to sign webhooks (default whsec_test_passerelle)
      --delay <ms>             Time before the simulated customer confirms (default 3000)
      --db <target>            Keep transactions in a SQLite file or postgres:// URL (default: memory)
  -h, --help                   Show this help
  -v, --version                Show the version
`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: 'string', short: 'p' },
      'forward-to': { type: 'string', short: 'f', multiple: true },
      'webhook-secret': { type: 'string' },
      delay: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.version) return console.log(VERSION);
  const command = positionals[0];
  if (values.help || !command) return console.log(HELP);

  if (command === 'scenarios') {
    if (values.json) {
      console.log(JSON.stringify(SCENARIOS.map(({ suffix, name, description }) => ({ suffix, name, description })), null, 2));
      return;
    }
    console.log('Simulator: the last four digits of the phone number choose the outcome.\n');
    for (const s of SCENARIOS) console.log(`  …${s.suffix}  ${s.name.padEnd(20)} ${s.description}`);
    console.log('\nExample: +237670000001 (MTN Cameroon) always fails with insufficient_funds.');
    return;
  }

  const port = Number(values.port ?? process.env.PORT ?? 8787);

  if (command === 'dev') {
    const delay = values.delay ? Number(values.delay) : undefined;
    const network = new SimulatedNetwork({ publicUrl: `http://localhost:${port}`, ...(delay !== undefined ? { confirmDelayMs: delay } : {}) });
    const secret = values['webhook-secret'] ?? process.env.PASSERELLE_WEBHOOK_SECRET ?? 'whsec_test_passerelle';
    const endpoints = (values['forward-to'] ?? []).map((url) => ({ url, secret }));
    const webhooks = new WebhookDispatcher({ endpoints, retryDelaysMs: [1_000, 3_000, 10_000], logger: consoleLogger });
    const dbSpec = values.db ?? process.env.PASSERELLE_DATABASE;
    const store = await openStore(dbSpec);
    const publishers = [new ScenarioWebhookPublisher(webhooks)];
    const engine = new Engine({
      connectors: network.connectors(OPERATORS),
      ...(store ? { store } : {}),
      publishers,
      logger: consoleLogger,
      expireAfterMs: 120_000,
    });
    const reconciliation = new ReconciliationEngine({
      store: (store ?? engine.store) as ReconciliationStore,
      publishers,
      logger: consoleLogger,
    });
    const apiKey = process.env.PASSERELLE_API_KEY ?? DEV_KEY;
    const routes = simulatorRoutes({
      network,
      engine,
      webhookLog: () => ({ deliveries: webhooks.deliveries, endpoints: webhooks.endpoints.map((e) => e.url) }),
    });
    const server = createPasserelleServer({ engine, apiKey, routes, reconciliation, ui: dashboardAssets() });
    let scheduler: ReconciliationScheduler | undefined;
    server.listen(port, () => {
      console.log(`
  Passerelle simulator ready

  Dashboard   http://localhost:${port}
  API         http://localhost:${port}/v1
  API key     ${apiKey}
  Storage     ${dbSpec ? formatDbTarget(dbSpec) : 'memory (add --db passerelle.db to keep transactions)'}
  Webhooks    ${endpoints.length ? `${endpoints.map((e) => e.url).join(', ')} (secret: ${secret})` : 'none (add --forward-to http://localhost:3000/webhooks)'}

  Try it:
  curl -s http://localhost:${port}/v1/payments \\
    -H "Authorization: Bearer ${apiKey}" -H "Content-Type: application/json" \\
    -d '{"amount": 500, "currency": "XAF", "phone": "+237670000000"}'
`);
    });
    scheduler = startReconciliationScheduler(reconciliation, engine.listConnectors().map((c) => c.operator));
    if (store) await engine.resume();
    shutdownOn(() => {
      scheduler?.stop();
      server.close();
      return engine.close().then(() => store?.close());
    });
    return;
  }

  if (command === 'start') {
    const apiKey = process.env.PASSERELLE_API_KEY;
    if (!apiKey || apiKey.length < 16) {
      console.error(`PASSERELLE_API_KEY is required (16 characters minimum). Example: ${'sk_live_' + randomBytes(18).toString('hex')}`);
      process.exit(1);
    }
    const connectors: Connector[] = [];
    if (process.env.MTN_MOMO_SUBSCRIPTION_KEY) {
      connectors.push(
        new MtnMomoConnector({
          subscriptionKey: required('MTN_MOMO_SUBSCRIPTION_KEY'),
          apiUser: required('MTN_MOMO_API_USER'),
          apiKey: required('MTN_MOMO_API_KEY'),
          targetEnvironment: process.env.MTN_MOMO_TARGET_ENVIRONMENT ?? 'sandbox',
          ...(process.env.MTN_MOMO_BASE_URL ? { baseUrl: process.env.MTN_MOMO_BASE_URL } : {}),
          // Payouts go through the Disbursement product, which has its own key, user and API key.
          ...(process.env.MTN_MOMO_DISBURSEMENT_SUBSCRIPTION_KEY
            ? {
                disbursement: {
                  subscriptionKey: required('MTN_MOMO_DISBURSEMENT_SUBSCRIPTION_KEY'),
                  apiUser: required('MTN_MOMO_DISBURSEMENT_API_USER'),
                  apiKey: required('MTN_MOMO_DISBURSEMENT_API_KEY'),
                },
              }
            : {}),
        }),
      );
    }
    if (process.env.ORANGE_MONEY_MERCHANT_KEY) {
      connectors.push(
        new OrangeMoneyConnector({
          authorization: required('ORANGE_MONEY_AUTHORIZATION'),
          merchantKey: required('ORANGE_MONEY_MERCHANT_KEY'),
          country: process.env.ORANGE_MONEY_COUNTRY ?? 'dev',
          returnUrl: required('PASSERELLE_RETURN_URL'),
          cancelUrl: process.env.PASSERELLE_CANCEL_URL ?? required('PASSERELLE_RETURN_URL'),
          notifUrl: process.env.ORANGE_MONEY_NOTIF_URL ?? required('PASSERELLE_RETURN_URL'),
          ...(process.env.ORANGE_MONEY_MERCHANT_NAME ? { merchantName: process.env.ORANGE_MONEY_MERCHANT_NAME } : {}),
        }),
      );
    }
    if (process.env.ORANGE_MONEY_SN_CLIENT_ID) {
      if (process.env.ORANGE_MONEY_MERCHANT_KEY) {
        console.error('Set ORANGE_MONEY_MERCHANT_KEY or ORANGE_MONEY_SN_CLIENT_ID, not both: a server has one connector for each operator.');
        process.exit(1);
      }
      connectors.push(
        new OrangeMoneySenegalConnector({
          clientId: required('ORANGE_MONEY_SN_CLIENT_ID'),
          clientSecret: required('ORANGE_MONEY_SN_CLIENT_SECRET'),
          merchantCode: required('ORANGE_MONEY_SN_MERCHANT_CODE'),
          merchantName: required('ORANGE_MONEY_SN_MERCHANT_NAME'),
          environment: process.env.ORANGE_MONEY_SN_ENVIRONMENT === 'production' ? 'production' : 'sandbox',
          ...(process.env.PASSERELLE_RETURN_URL ? { successUrl: process.env.PASSERELLE_RETURN_URL } : {}),
          ...(process.env.PASSERELLE_CANCEL_URL ? { cancelUrl: process.env.PASSERELLE_CANCEL_URL } : {}),
        }),
      );
    }
    if (process.env.WAVE_API_KEY) {
      connectors.push(
        new WaveConnector({
          apiKey: required('WAVE_API_KEY'),
          successUrl: required('PASSERELLE_RETURN_URL'),
          errorUrl: process.env.PASSERELLE_CANCEL_URL ?? required('PASSERELLE_RETURN_URL'),
        }),
      );
    }
    if (process.env.MPESA_CONSUMER_KEY) {
      connectors.push(
        new MpesaConnector({
          consumerKey: required('MPESA_CONSUMER_KEY'),
          consumerSecret: required('MPESA_CONSUMER_SECRET'),
          shortCode: required('MPESA_SHORTCODE'),
          passkey: required('MPESA_PASSKEY'),
          callbackUrl: required('MPESA_CALLBACK_URL'),
          environment: process.env.MPESA_ENVIRONMENT === 'production' ? 'production' : 'sandbox',
        }),
      );
    }
    if (process.env.FLUTTERWAVE_SECRET_KEY) {
      // An aggregator carries several operators. A direct contract, when you have one, wins.
      const direct = new Set(connectors.map((c) => c.operator));
      const operators = process.env.FLUTTERWAVE_OPERATORS?.split(',')
        .map((o) => o.trim())
        .filter(Boolean) as Operator[] | undefined;
      connectors.push(
        ...flutterwaveConnectors({
          secretKey: required('FLUTTERWAVE_SECRET_KEY'),
          country: required('FLUTTERWAVE_COUNTRY'),
          customerEmail: required('FLUTTERWAVE_CUSTOMER_EMAIL'),
          ...(operators?.length ? { operators } : {}),
          ...(process.env.PASSERELLE_RETURN_URL ? { redirectUrl: process.env.PASSERELLE_RETURN_URL } : {}),
        }).filter((c) => !direct.has(c.operator)),
      );
    }
    if (process.env.PAYSTACK_SECRET_KEY) {
      // Same rule as Flutterwave: a direct contract, or Flutterwave, wins for its operators.
      const taken = new Set(connectors.map((c) => c.operator));
      const operators = process.env.PAYSTACK_OPERATORS?.split(',')
        .map((o) => o.trim())
        .filter(Boolean) as Operator[] | undefined;
      connectors.push(
        ...paystackConnectors({
          secretKey: required('PAYSTACK_SECRET_KEY'),
          country: required('PAYSTACK_COUNTRY'),
          customerEmail: required('PAYSTACK_CUSTOMER_EMAIL'),
          ...(operators?.length ? { operators } : {}),
        }).filter((c) => !taken.has(c.operator)),
      );
    }
    let network: SimulatedNetwork | undefined;
    if (process.env.PASSERELLE_SIMULATOR === 'true') {
      network = new SimulatedNetwork();
      const covered = new Set(connectors.map((c) => c.operator));
      connectors.push(...network.connectors(OPERATORS.filter((o) => !covered.has(o))));
    }
    if (!connectors.length) {
      console.error('No connector configured. Set MTN_MOMO_*, ORANGE_MONEY_*, WAVE_*, MPESA_*, FLUTTERWAVE_* or PAYSTACK_* variables (see .env.example), or PASSERELLE_SIMULATOR=true.');
      process.exit(1);
    }
    const urls = (process.env.PASSERELLE_WEBHOOK_URLS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const endpoints: WebhookEndpoint[] = urls.map((url) => ({ url, secret: required('PASSERELLE_WEBHOOK_SECRET') }));
    const webhooks = new WebhookDispatcher({ endpoints, logger: consoleLogger });
    const store = await openStore(process.env.PASSERELLE_DATABASE);
    if (!store) consoleLogger.warn('PASSERELLE_DATABASE is not set: transactions are kept in memory and lost on restart');
    const publishers = network ? [new ScenarioWebhookPublisher(webhooks)] : [webhooks];
    const engine = new Engine({
      connectors,
      ...(store ? { store } : {}),
      publishers,
      logger: consoleLogger,
    });
    const reconciliation = new ReconciliationEngine({
      store: (store ?? engine.store) as ReconciliationStore,
      publishers,
      logger: consoleLogger,
    });
    // Never serve the developer dashboard here: it would carry the API key to the browser.
    const server = createPasserelleServer({
      engine,
      apiKey,
      reconciliation,
      ...(network ? { routes: simulatorRoutes({ network, engine }) } : {}),
      ui: dashboardAssets({ dashboard: false }),
    });
    let scheduler: ReconciliationScheduler | undefined;
    const resumed = await engine.resume();
    if (resumed) consoleLogger.info(`resumed polling of ${resumed} pending transaction(s)`);
    server.listen(port, () => {
      consoleLogger.info(`listening on :${port} with ${connectors.map((c) => c.name).join(', ')}`);
    });
    scheduler = startReconciliationScheduler(reconciliation, connectors.map((c) => c.operator));
    shutdownOn(() => {
      scheduler?.stop();
      server.close();
      return engine.close().then(() => store?.close());
    });
    return;
  }

  console.error(`Unknown command "${command}".\n`);
  console.log(HELP);
  process.exit(1);
}

function formatDbTarget(spec: string): string {
  if (!/^postgres(ql)?:\/\//.test(spec)) return spec;
  try {
    const url = new URL(spec);
    if (url.password) url.password = '***';
    return url.toString();
  } catch {
    return 'postgres://***';
  }
}

/**
 * Starts the periodic reconciliation driver for the configured operators. Disabled with
 * PASSERELLE_RECONCILIATION_DISABLED=true. The interval is a floor: a pass never overlaps itself.
 */
function startReconciliationScheduler(
  reconciliation: ReconciliationEngine,
  operators: readonly Operator[],
): ReconciliationScheduler | undefined {
  if (process.env.PASSERELLE_RECONCILIATION_DISABLED === 'true') return undefined;
  const intervalMs = numberSetting('PASSERELLE_RECONCILIATION_INTERVAL_MS', 60_000, 1_000);
  const lookbackDays = numberSetting('PASSERELLE_RECONCILIATION_LOOKBACK_DAYS', 31, 1);
  const maxAttempts = numberSetting('PASSERELLE_RECONCILIATION_MAX_ATTEMPTS', 5, 1);
  const unique = [...new Set(operators)];
  if (unique.length === 0) return undefined;
  const scheduler = new ReconciliationScheduler({
    engine: reconciliation,
    targets: unique.map((operator) => ({
      operator,
      lookback_days: lookbackDays,
      max_attempts: maxAttempts,
    })),
    intervalMs,
    logger: consoleLogger,
  });
  scheduler.start();
  consoleLogger.info(
    `reconciliation scheduler started for ${unique.join(', ')} (every ${intervalMs}ms, ${lookbackDays}-day lookback)`,
  );
  return scheduler;
}

function numberSetting(name: string, fallback: number, min: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min) {
    consoleLogger.warn(`${name} must be a number >= ${min}; using ${fallback}`);
    return fallback;
  }
  return Math.floor(value);
}

/**
 * Opens the persistent store named by --db or PASSERELLE_DATABASE: a SQLite file path,
 * sqlite:<path>, or a postgres:// / postgresql:// URL. Loaded on demand, so a memory-only
 * run never touches node:sqlite or pg.
 */
async function openStore(spec: string | undefined): Promise<(Store & { close(): void | Promise<void> }) | undefined> {
  if (!spec) return undefined;
  if (/^postgres(ql)?:\/\//.test(spec)) {
    try {
      const { PostgresStore } = await import('@nativia/passerelle-postgres');
      const store = new PostgresStore(spec);
      await store.migrate();
      return store;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ERR_MODULE_NOT_FOUND') {
        console.error('Install @nativia/passerelle-postgres to use PostgreSQL: npm install @nativia/passerelle-postgres');
        process.exit(1);
      }
      throw err;
    }
  }
  // node:sqlite is stable in use but still flagged experimental on Node 22: keep the log clean.
  const printers = process.listeners('warning');
  process.removeAllListeners('warning');
  process.on('warning', (w) => {
    if (w.name === 'ExperimentalWarning' && /SQLite/.test(w.message)) return;
    for (const print of printers) print(w);
  });
  const { SqliteStore } = await import('@nativia/passerelle-core/sqlite');
  return new SqliteStore(spec.replace(/^sqlite:/, ''));
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing environment variable ${name}`);
    process.exit(1);
  }
  return v;
}

function shutdownOn(stop: () => Promise<unknown>) {
  for (const sig of ['SIGINT', 'SIGTERM'] as const)
    process.once(sig, () => {
      void stop().finally(() => process.exit(0));
      setTimeout(() => process.exit(0), 15_000); // a database that vanished never answers
    });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
