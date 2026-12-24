<div align="center">

<img src="https://nativia-co.github.io/passerelle/readme/banner.png" alt="Passerelle: one API for mobile money in Africa. A payment of 15 000 FCFA received through MTN MoMo." width="100%">

<br>

**Reliability, freedom, and a simulator to test everything.**

Open source infrastructure you host yourself to integrate African mobile money with one API.<br>Plug in your own operator or aggregator access. No intermediary, no fees.

[![CI](https://github.com/nativia-co/passerelle/actions/workflows/ci.yml/badge.svg)](https://github.com/nativia-co/passerelle/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Server: zero runtime dependencies](https://img.shields.io/badge/server%20dependencies-0-success)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![Docs in French](https://img.shields.io/badge/docs-fran%C3%A7ais-FFC83D)](README.fr.md)

[Quick start](#quick-start) · [Simulator](#the-simulator) · [How it works](#how-it-works) · [API](#api) · [Operators](#operators-and-aggregators) · [Design system](#design-system) · [Architecture](ARCHITECTURE.md) · [Roadmap](#roadmap) · [Contributing](CONTRIBUTING.md) · [Français](README.fr.md)

</div>

---

## Why

In much of Africa people pay with a phone, not a card. Integrating mobile money is still painful:

- every operator has its own API, its own webhook format and its own sandbox, country by country;
- sandboxes are unstable or need a merchant contract before you can write a single line;
- silent failures, double debits and reconciliation eat whole sprints;
- a direct operator contract needs a registered company, a KYC review and weeks of waiting, so many developers start with an aggregator and stay tied to its SDK.

**Passerelle** ("gateway" in French) is the open source layer in between. You talk to one API; Passerelle talks to the operators, directly or through the aggregator account you already have. It is software you host yourself: it never holds funds and takes no fee.

**Build for free, go live with the access you have.** The simulator lets you build and demo a complete app without any contract. When you go live, plug in what you have: a direct contract with MTN or Orange, or an aggregator account such as Flutterwave. The day you change access, you change a connector, not your code.

### Why Passerelle, even with an operator account

1. **Test what sandboxes cannot.** Timeouts, lost answers, duplicate webhooks, a customer who confirms late: the simulator plays them on demand. These are the cases that lose money in production.
2. **Do not rewrite the hard part.** Idempotency, the "unconfirmed" state, signed webhooks and the history of every status come ready and tested.
3. **No lock-in.** Start with an aggregator, sign directly with an operator later, open a new country: you swap a connector.
4. **Ready made payment sheets** for Android, iOS, Flutter, React Native and the web, accessible, in French and English.
5. **One way of doing it** for the whole team, whatever the operator.

For a single small project with a single provider, that provider's own SDK may be enough. Passerelle pays off when payments must be reliable, when you work in several countries, or when you want to stay free to change.

### Who it is for

Developers and small tech teams at African startups, SMEs and NGOs first, then fintechs that want full control of their payment stack.

### What Passerelle does not do

Passerelle does **not** route a payment between several providers and does **not** fail over from one to another. Each operator is carried by exactly one connector: the one you configured. This is a deliberate scope decision. It keeps the engine simple to audit and predictable, and it keeps your contracts and your money flows between you and your providers.

That said, Passerelle is open source (Apache 2.0): you are free to build your own multi-provider orchestration on top of it, for example by wrapping several connectors behind the connector interface. It simply stays out of this project's core.

## Features

- **One API** for payments (collect) and payouts (send), normalized statuses and failure codes.
- **Local simulator** of every operator, with a dashboard: test insufficient funds, wrong PIN, timeouts, flaky operator APIs and duplicate webhooks, offline.
- **Signed webhooks** (HMAC-SHA256, replay protection), sent again for 72 hours while your server does not answer `2xx`.
- **Idempotency keys** on every write. The key and the transaction are saved before the operator is called, so a retried or doubled request returns the first transaction instead of creating a second one, even if the server stopped in between.
- **Automatic status tracking**: Passerelle follows each transaction with backoff until it succeeds, fails or expires, and never emits two final events for it.
- **Reconciliation (proposal under evaluation, not yet accepted)**: import official operator statements, match them against transactions and payment notifications, auto-resolve the safe status differences, and get a case queue with severity levels plus sealed, verifiable reports. See [docs/reconciliation.md](docs/reconciliation.md).
- **Operator detection** from the phone number (Cameroon, Côte d'Ivoire and Kenya today, more countries welcome).
- **A design system** of Web Components (`<pas-checkout>`, `<pas-amount>`...) that work in plain HTML, React, Vue, Angular and Svelte.
- **No runtime dependency** on the server side, Node.js 22+, a single Docker image.

## Quick start

```bash
git clone https://github.com/nativia-co/passerelle.git
cd passerelle
npm install
npm run dev
```

Open the dashboard at http://localhost:8787, or call the API:

```bash
curl -s http://localhost:8787/v1/payments \
  -H "Authorization: Bearer sk_test_passerelle" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-42" \
  -d '{"amount": 500, "currency": "XAF", "phone": "+237670000000", "reference": "order-42"}'
```

```json
{
  "id": "pay_01JF8Z3K7Q2X...",
  "object": "payment",
  "amount": 500,
  "currency": "XAF",
  "operator": "mtn_momo",
  "phone": "+237670000000",
  "status": "pending",
  "reference": "order-42",
  "next_action": null,
  "livemode": false,
  "expires_at": "2026-12-15T09:05:00.000Z"
}
```

Three seconds later the simulated customer confirms, the payment becomes `succeeded`, and Passerelle sends a `payment.succeeded` webhook.

<p align="center">
  <img src="https://nativia-co.github.io/passerelle/readme/dashboard.png" alt="The Passerelle simulator dashboard: test transactions in every state and signed webhook deliveries" width="88%">
</p>

To receive webhooks on your app:

```bash
npm run dev -- --forward-to http://localhost:3000/webhooks
```

For a complete small backend that creates a payment for an order and marks it paid only from the signed webhook, see [`examples/shop-backend.mjs`](examples/shop-backend.mjs) (webhook verification alone is in [`examples/webhook-receiver.mjs`](examples/webhook-receiver.mjs)).

With Docker, from GitHub Container Registry (`:latest` is the last release, `:edge` follows `main`):

```bash
docker run -p 8787:8787 ghcr.io/nativia-co/passerelle
```

With npm, no clone needed:

```bash
npx @nativia/passerelle dev
```

### Keep transactions across restarts

By default transactions live in memory. Point Passerelle to a SQLite file or a PostgreSQL URL and they survive restarts; pending payments are polled again when the server comes back. SQLite comes with Node.js 22, so there is nothing to install.

```bash
npm run dev -- --db passerelle.db                       # simulator
PASSERELLE_DATABASE=/var/lib/passerelle.db npm start     # production
docker run -p 8787:8787 -v passerelle:/data -e PASSERELLE_DATABASE=/data/passerelle.db ghcr.io/nativia-co/passerelle
```

Several processes can share a SQLite file: idempotency keys and final statuses are atomic, so a payment is still charged once and never gets two final events. For multiple servers behind a load balancer, install `@nativia/passerelle-postgres` and pass a `postgres://` URL to `--db` or `PASSERELLE_DATABASE`. Give all of them the same operator keys and webhook settings: if one stops, the others settle its open payments and send their webhooks.

## The simulator

Like test card numbers, **the last four digits of the phone number** choose what the simulated operator does:

| Number ends with | Scenario | Result |
| --- | --- | --- |
| `0000` (or anything else) | success | `succeeded` after 3 s |
| `0001` | insufficient funds | `failed` / `insufficient_funds` |
| `0002` | customer declines or wrong PIN | `failed` / `rejected_by_user` |
| `0003` | customer never answers | `expired` / `timeout` |
| `0004` | operator API errors twice | retried, then `succeeded` |
| `0005` | duplicate webhook | `succeeded`, webhook sent twice |
| `0006` | no mobile money account | `failed` / `invalid_account` at once |
| `0007` | limit reached | `failed` / `limit_exceeded` |
| `0008` | network congestion | `succeeded` after 20 s |
| `0009` | manual | stays `pending` until you approve or decline it in the dashboard |
| `0010` | network cut: the operator gets the request, its answer is lost | stays `pending`, found by id, then `succeeded` |
| `0011` | operator unreachable | `502 operator_error` after the retries, nothing created |
| `0012` | status API down for 8 s | polling continues, then `succeeded` |
| `0013` | late webhook | `succeeded`, webhook sent 15 s later |

The hard ones (`0010` to `0013`) are what production looks like on a bad day. A payment whose answer was lost is not reported as failed right away, because the operator may have it: Passerelle asks the operator by its own id, and fails it with `operator_unavailable` only if the operator still has no record of it 2 minutes after the last attempt (for a payout, at the end of its delay).

`+237670000001` is an MTN Cameroon number that always fails for insufficient funds. Run `passerelle scenarios` to list them.

<img align="right" src="https://nativia-co.github.io/passerelle/readme/checkout.png" alt="Simulated Wave customer page, in French: the amount, what to do on the phone, a countdown, and buttons to play the customer" width="260">

**Redirect flows too.** Wave and Orange Money Web Payment send the customer to a payment page. In the simulator, those payments get a `next_action.url` that opens a simulated page, where you play the customer's phone. Your app handles the same flow as in production, offline.

That page never asks for a PIN, and it never receives your API key: it reads a public, masked view of the payment (`GET /v1/checkout/:id`). On mobile money the PIN is typed on the phone only, and a web page that asks for it trains people to fall for phishing.

**Every edge case on demand.** Operator APIs that fail twice, webhooks delivered twice, customers who never answer: the bugs you usually discover in production show up on your laptop first.

<br clear="right">

## How it works

```mermaid
flowchart LR
    A["Your backend"] -- "POST /v1/payments" --> P["Passerelle<br/>(self hosted)"]
    P -- "signed webhook<br/>payment.succeeded" --> A
    P --> M["MTN MoMo"]
    P --> O["Orange Money"]
    P --> W["Wave"]
    P --> K["M-Pesa"]
    P -. "passerelle dev" .-> S["Simulator<br/>every operator, offline"]
```

```mermaid
sequenceDiagram
    participant App as Your backend
    participant P as Passerelle
    participant Op as Operator
    participant C as Customer phone
    App->>P: POST /v1/payments (Idempotency-Key)
    P->>Op: request to pay (retried if the operator is down)
    Op->>C: "Confirm 500 FCFA?" (USSD prompt, app or web page)
    P-->>App: 201 pending (+ next_action.url when needed)
    C->>Op: PIN
    loop until a final status
        P->>Op: status?
    end
    P->>App: webhook payment.succeeded (signed, retried for 72 hours)
```

1. **Validate and route.** Passerelle checks the request, normalizes the phone number and picks the operator (guessed from the number when possible).
2. **Initiate safely.** The call to the operator uses a reference derived from the Passerelle id. It is retried with backoff when the operator is down, but only for operators that deduplicate on that reference (MTN MoMo, Wave): for the others a retry could charge twice.
3. **Follow up.** Passerelle polls the operator with growing intervals until the transaction succeeds, fails or expires.
4. **Notify.** One normalized, signed event per final status. The store's compare and set makes sure a poll, a refresh and the expiry timer racing each other still produce a single event. It waits in the store until your server accepts it: see [Webhooks](#webhooks).

Passerelle never touches the money: funds go straight from the customer's wallet to your merchant account. It only orchestrates.

## API

All endpoints need `Authorization: Bearer <API key>`, except the ones marked public. Amounts are integers in the currency's minor unit, as ISO 4217 defines it: XAF and XOF have none (`500` is 500 FCFA), KES has two (`50000` is 500.00 KES). The full contract is in [spec/openapi.yaml](spec/openapi.yaml).

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/v1/payments` | Ask a customer to pay (they confirm on their phone) |
| `GET` | `/v1/payments/:id` | Get a payment |
| `GET` | `/v1/payments` | List recent payments |
| `POST` | `/v1/payments/:id/refresh` | Ask the operator for the latest status now |
| `POST` | `/v1/payouts` | Send money to a phone number |
| `GET` | `/v1/payouts/:id` | Get a payout |
| `GET` | `/v1/payouts` | List recent payouts |
| `POST` | `/v1/payments/:id/refunds` | Refund a succeeded payment, in full or in part |
| `GET` | `/v1/payments/:id/refunds` | List the refunds of a payment |
| `GET` | `/v1/refunds/:id` | Get a refund (`/v1/refunds` lists them) |
| `GET` | `/v1/operators` | List configured operators |
| `GET` | `/v1/checkout/:id` | Public. What a customer page may show: amount, status, masked number |
| `GET` | `/health` | Public. Health check |

Request body for payments and payouts:

| Field | Type | |
| --- | --- | --- |
| `amount` | integer | required |
| `currency` | string | required, ISO 4217 (`XAF`, `XOF`, `KES`...) |
| `phone` | string | required, international format |
| `operator` | string | `mtn_momo`, `orange_money`, `wave`, `mpesa`, `airtel_money`, `moov_money`; guessed from the number when possible |
| `reference` | string | your order or invoice id |
| `description` | string | shown to the customer when the operator allows it |
| `metadata` | object | string values, returned as is |

The response is the transaction. When the operator needs the customer to open a page or an app (Wave, Orange Money Web Payment), it has `next_action: { "type": "redirect", "url": "..." }`.

Send an `Idempotency-Key` header with each write. The same key with the same body returns the first transaction with `200` and `Idempotent-Replayed: true`. The same key with another body, or while the first request is still running, returns `409 idempotency_conflict`.

Refunds send money back to the payer. The body is optional: `amount` (defaults to what is left), `reason`, `metadata`. The amount is reserved on the payment before the operator is called, so refunds never add up to more than was paid, even when two arrive at once; a refund that fails gives its amount back. The payment shows `amount_refunded`, the refund points to it with `payment_id`, and you receive `refund.succeeded` or `refund.failed`. The simulator and MTN MoMo (through Disbursement) support refunds today; the other real connectors will add them one by one ([#8](https://github.com/nativia-co/passerelle/issues/8)).

Statuses: `pending` → `succeeded` | `failed` | `expired`. When the delay passes and the operator has not confirmed whether money moved, the transaction becomes `unconfirmed` instead of being guessed `expired`: do not deliver and do not cancel, Passerelle keeps asking the operator and sends the final event when it knows ([ADR 0014](docs/adr/0014-state-machine-v2.md)). `GET /v1/payments/{id}/transitions` gives the full history, with what caused each change. Every transaction carries an `account_id` (`acct_default` for a single merchant, [ADR 0015](docs/adr/0015-account-everywhere.md)). Failure codes: `insufficient_funds`, `rejected_by_user`, `invalid_account`, `limit_exceeded`, `operator_unavailable`, `operator_error`, `timeout`.

### Reconciliation

**Status: proposal under evaluation — not yet accepted by the project.**

Polling stops after its window; an official operator statement fills the gap. `POST /v1/reconciliation/statements` imports a statement (MTN MoMo, Orange Money, Wave, M-Pesa, generic CSV/JSON or normalized entries), then `POST /v1/reconciliation/runs` compares it with internal transactions and received notifications and returns a sealed report. Discrepancies become cases with a severity: `pending`/`unconfirmed` corrections are applied automatically and atomically only when the statement carries an explicit, reliable identifier proof for the transaction; fuzzy/contextual matches, amount or final-status differences, duplicates and notification conflicts wait for a person (`GET /v1/reconciliation/cases`, `POST /v1/reconciliation/cases/{id}/resolve`). Critical and high open cases are the alerts at `GET /v1/reconciliation/alerts`.

The `/reconciliation` page (served by `passerelle dev` and `passerelle start`) imports statement files, launches runs, verifies report digests, and acknowledges, resolves or dismisses cases with a mandatory reason. A scheduler run by both commands reconciles new statements periodically, claims each run once across processes, resumes expired leases and retries failed runs under `max_attempts`; set `PASSERELLE_RECONCILIATION_DISABLED=true` to turn it off. The policy lives in `@nativia/passerelle-reconciliation` (the contracts stay in core). The complete guide, format table, anomaly taxonomy and API flow are in [docs/reconciliation.md](docs/reconciliation.md), with the proposal in [ADR 0017](docs/adr/0017-reconciliation.md), the package boundary in [ADR 0018](docs/adr/0018-reconciliation-package.md), and the contract in [spec/reconciliation.openapi.yaml](spec/reconciliation.openapi.yaml).

### Webhooks

Events: `payment.succeeded`, `payment.failed`, `payment.expired`, and the same for `payout.*` and `refund.*`. A `*.unconfirmed` event may come first. Passerelle never emits two final events for a transaction, but the same event can be delivered more than once, or missed: see below. Each request carries a `Passerelle-Signature: t=<timestamp>,v1=<hmac>` header. Verify it with the raw body:

```js
import { verifySignature } from '@nativia/passerelle';

app.post('/webhooks', express.raw({ type: 'application/json' }), (req, res) => {
  const body = req.body.toString('utf8');
  if (!verifySignature(body, req.get('passerelle-signature'), process.env.PASSERELLE_WEBHOOK_SECRET)) {
    return res.sendStatus(400);
  }
  const event = JSON.parse(body);
  // The same event can arrive more than once: deduplicate on event.id
  res.sendStatus(200);
});
```

**Delivery.** When your server does not answer a `2xx` within 10 seconds, `passerelle start` sends the event again after 1 second, 5 seconds, 30 seconds and 2 minutes, then every 10 minutes for 72 hours (`passerelle dev`: four attempts in about a minute). A `301`, `302` or `303` redirect counts as a failure, because following it would send your server an empty `GET`: configure the final address (`307` and `308` are followed). An event can arrive more than once, so deduplicate on its `id`.

With a [database](#keep-transactions-across-restarts), an event is saved together with the status it announces and stays there until your server accepts it. If Passerelle stops or restarts, the next one to run on that database sends it, about 30 seconds later when it stopped in the middle of a delivery. Without a database, the events that wait are lost with the payments.

An event only goes to the address it was created for. If you change or remove an address in `PASSERELLE_WEBHOOK_URLS`, those that still wait for it are not sent, and Passerelle says how many when it starts. An event can also be missed when your server stays down for more than 72 hours. So read a transaction with `GET` when you have not heard about it in time. See [ADR 0016](docs/adr/0016-webhook-delivery.md).

A dependency free receiver is in [examples/webhook-receiver.mjs](examples/webhook-receiver.mjs).

## Operators and aggregators

`passerelle start` reads its configuration from environment variables (see [.env.example](.env.example)) and enables every connector that has credentials. A connector is either a direct contract with an operator, or an aggregator account that reaches several operators. Use the access you have; if you have both for one operator, the direct contract carries it.

| Operator | API | Countries | Payments | Payouts | Status |
| --- | --- | --- | --- | --- | --- |
| Simulator | built in | all | yes | yes | stable |
| MTN MoMo | Collection (request to pay), Disbursement (transfer, refund) | Cameroon, then all MTN markets | yes | yes | experimental · [guide](docs/connectors/mtn-momo.md) |
| Orange Money | Web Payment | Cameroon, Côte d'Ivoire, Senegal, Mali... | yes | planned | experimental · [guide](docs/connectors/orange-money.md) |
| Orange Money Senegal | QR Code (Max it app), free sandbox | Senegal | yes | planned | experimental · [guide](docs/connectors/orange-money-senegal.md) |
| Wave | Checkout | Senegal, Côte d'Ivoire | yes | planned | experimental · [guide](docs/connectors/wave.md) |
| M-Pesa | Daraja M-Pesa Express (STK push) | Kenya | yes | planned | experimental · [guide](docs/connectors/mpesa.md) |
| Airtel Money | | East and Central Africa | planned | planned | [help wanted](https://github.com/nativia-co/passerelle/issues/1) |
| Moov Money | | West Africa | planned | planned | [help wanted](https://github.com/nativia-co/passerelle/issues/2) |

| Aggregator (mobile money only) | Operators reached | Countries | Payments | Payouts | Status |
| --- | --- | --- | --- | --- | --- |
| Flutterwave | MTN MoMo, Orange Money, Moov Money, Airtel Money, M-Pesa | Cameroon, Côte d'Ivoire, Senegal, Mali, Ghana, Uganda, Rwanda, Zambia, Kenya, Tanzania | yes | planned | experimental · [guide](docs/connectors/flutterwave.md) |
| Paystack | MTN MoMo, AirtelTigo, M-Pesa | Ghana, Kenya | yes | | experimental · [guide](docs/connectors/paystack.md) |
| Notch Pay | MTN MoMo, Orange Money | Cameroon | planned | | [good first issue](https://github.com/nativia-co/passerelle/issues?q=is%3Aopen+label%3Aconnector+label%3A%22good+first+issue%22) |
| Campay | MTN MoMo, Orange Money | Cameroon | planned | | [good first issue](https://github.com/nativia-co/passerelle/issues?q=is%3Aopen+label%3Aconnector+label%3A%22good+first+issue%22) |

The list of connectors, with the countries, currencies and operators each one reaches, has one source: [design/connectors/connectors.json](design/connectors/connectors.json).

"Experimental" means: written from the operator's public documentation and covered by tests with mocked responses, waiting for reports from real sandbox runs. If you have access to a sandbox, your feedback is the most valuable contribution right now.

Writing a connector is about 150 lines: see [docs/writing-a-connector.md](docs/writing-a-connector.md), and for an aggregator, [writing an aggregator connector](docs/connectors/writing-an-aggregator-connector.md).

## Design system

Every screen of Passerelle (the simulator dashboard, the customer page, the website) is built from one set of tokens and Web Components, published as `@nativia/passerelle-tokens` and `@nativia/passerelle-ui`. They will also be the base of the web SDK's payment sheet.

```html
<script type="module">import '@nativia/passerelle-ui/define';</script>
<pas-checkout lang="fr"></pas-checkout>
<pas-amount value="15000" currency="XAF"></pas-amount>
```

- **Proportions from the golden ratio.** Type grows by √φ (×1.272) from 15px, space follows Fibonacci (2, 3, 5, 8, 13, 21, 34, 55, 89, 144), layouts split 61.8 / 38.2.
- **One symbol, one system.** Les deux rives: two quarter discs of radius 1/φ and 1/φ² that touch at one point, the moment of the payment. It is the logo, the operator mark and the payment status, and its asymmetry shapes every surface: three major corners, one minor, never four equal ones.
- **One colour, one meaning.** Cobalt is the brand and the main action. Green means paid, slate means waiting, red means failed. Operator colours appear only in operator marks. Contrast is checked against WCAG AA in both themes.
- **Two typefaces.** Lexend for every word, Martian Mono for amounts, references and code. Both free and open (OFL).
- **No slop.** A written list of banned patterns, sourced, applies to visuals, copy and code: [docs/design/anti-slop.md](docs/design/anti-slop.md).

Browse it at the [component gallery](https://nativia-co.github.io/passerelle/components.html) and read the rules in [docs/design](docs/design/README.md).

## Android SDK

A Kotlin SDK with a ready made Jetpack Compose payment sheet: operator choice with the operators' own logos, phone number with country prefix, waiting, success and failure screens, French and English, light and dark. The app never holds your secret key: the sheet asks your backend to create the payment, then follows it through Passerelle's public checkout view.

![The Android payment sheet](https://nativia-co.github.io/passerelle/readme/android-sheet.png)

```kotlin
implementation("co.nativia:passerelle-android:0.6.0")
```

Preview, Android 7.0 and newer, on Maven Central. Read [sdk/android](sdk/android/README.md) to add it to your app.

## Flutter SDK

The same payment sheet for Flutter, pixel for pixel: Android, iOS, web and desktop from one package with no platform code. Built on the three-layer UI architecture, with ten public `Pas…` components you can reuse in your own screens.

![The Flutter payment sheet](https://nativia-co.github.io/passerelle/readme/flutter-sheet.png)

```bash
flutter pub add passerelle
```

Preview, on [pub.dev](https://pub.dev/packages/passerelle). Read [sdk/flutter](sdk/flutter/README.md) to add it to your app.

## React Native SDK

The same payment sheet for React Native, with or without Expo, in TypeScript with no native code of its own. The same three-layer architecture and the same ten `Pas…` components.

![The React Native payment sheet](https://nativia-co.github.io/passerelle/readme/react-native-sheet.png)

Preview, on [npm](https://www.npmjs.com/package/@nativia/passerelle-react-native). Read [sdk/react-native](sdk/react-native/README.md) to add it to your app.

## JavaScript and TypeScript

A typed client for any Node.js backend that calls a Passerelle server, generated from [spec/openapi.yaml](spec/openapi.yaml), with webhook verification for Express, Next.js or any other framework.

```ts
const payment = await passerelle.createPayment({
  amount: 15000,
  currency: 'XAF',
  phone: '+237670000000',
  reference: 'CMD-1042',
  idempotencyKey: 'CMD-1042-1',
});
```

Preview, Node.js 22 and newer, on npm from version 0.5.0. Read [packages/client](packages/client/README.md) to add it to your backend.

## PHP and Laravel

A PHP client with no dependency, generated from the same contract, and a small Laravel package: the client is configured from your `.env`, and each webhook arrives as a Laravel event once its signature is checked.

```php
$payment = $passerelle->createPayment(
    amount: 15000,
    currency: 'XAF',
    phone: '+237670000000',
    reference: 'CMD-1042',
    idempotencyKey: 'CMD-1042-1',
);
```

Preview, PHP 8.2 and newer, Laravel 12 and 13, on [Packagist](https://packagist.org/packages/nativia/passerelle). Read [sdk/php](sdk/php/README.md) or [sdk/laravel](sdk/laravel/README.md) to add it to your backend.

## Python

A typed Python client with no dependency, generated from the same contract, with webhook verification for Django, FastAPI or any other framework.

```python
payment = passerelle.create_payment(
    amount=15000,
    currency="XAF",
    phone="+237670000000",
    reference="CMD-1042",
    idempotency_key="CMD-1042-1",
)
```

Preview, Python 3.11 and newer, on [PyPI](https://pypi.org/project/nativia-passerelle/). Read [sdk/python](sdk/python/README.md) to add it to your backend.

## Java

A Java 11+ client with no runtime dependency, built on the JDK's own HTTP client, JSON codec and
logging. Typed requests and answers, configurable retries, structured logs and signed webhook
verification.

```java
Transaction payment = passerelle.createPayment(
    TransactionRequest.builder(15000, "XAF", "+237670000000")
        .reference("CMD-1042")
        .idempotencyKey("CMD-1042-1")
        .build());
```

Preview, Java 11 and newer, on [Maven Central](https://central.sonatype.com/artifact/co.nativia/passerelle). Read [sdk/java](sdk/java/README.md), or its French version
[README.fr.md](sdk/java/README.fr.md), to add it to your backend.

## Repository layout

| Package | Role |
| --- | --- |
| [`packages/core`](packages/core) | Domain, ports and the engine. No I/O of its own |
| [`packages/reconciliation`](packages/reconciliation) | Proposed reconciliation policy: matcher, statement formats, sealed reports, scheduler (depends on core) |
| [`packages/connectors`](packages/connectors) | MTN MoMo, Orange Money, Wave, M-Pesa, Flutterwave and Paystack adapters |
| [`packages/simulator`](packages/simulator) | Offline operators, scenarios, test helpers |
| [`packages/server`](packages/server) | HTTP API and signed webhook delivery |
| [`packages/client`](packages/client) | JavaScript client, generated from the OpenAPI contract |
| [`packages/passerelle`](packages/passerelle) | The `passerelle` command (`dev`, `start`, `scenarios`) |
| [`packages/tokens`](packages/tokens) | Design tokens (W3C format) built to CSS, JS and TypeScript |
| [`packages/ui`](packages/ui) | Web Components (Lit) |
| [`packages/dashboard`](packages/dashboard) | Simulator dashboard and simulated customer page |
| [`apps/site`](apps/site) | The website, deployed to GitHub Pages |
| [`sdk/android`](sdk/android) | Kotlin SDK and Compose payment sheet |
| [`sdk/flutter`](sdk/flutter) | Flutter SDK and payment sheet |
| [`sdk/react-native`](sdk/react-native) | React Native SDK and payment sheet |
| [`sdk/php`](sdk/php) | PHP client, generated from the OpenAPI contract |
| [`sdk/laravel`](sdk/laravel) | Laravel package: configured client, webhooks as events |
| [`sdk/python`](sdk/python) | Python client, generated from the OpenAPI contract |
| [`sdk/java`](sdk/java) | Java client, no runtime dependency |

Why it is split this way: [ARCHITECTURE.md](ARCHITECTURE.md) and the decision records in [docs/adr](docs/adr).

## Roadmap

- [x] Core engine: routing, idempotency, status tracking, signed webhooks with retries
- [ ] Payment reconciliation (proposal under evaluation, not yet accepted): operator statements, notifications, case queue, sealed reports and scheduled runs
- [x] Local simulator with 14 scenarios, including lost answers, outages and late webhooks and a dashboard
- [x] Collections for MTN MoMo, Orange Money, Wave and M-Pesa (experimental)
- [x] Flutterwave mobile money, the first aggregator connector (experimental)
- [x] Paystack mobile money in Ghana and Kenya (experimental)
- [ ] Notch Pay and Campay connectors (mobile money)
- [x] Redirect flows (`next_action`) with a simulated customer page
- [x] Design system: tokens, Web Components, dashboard and website
- [ ] Validation of each connector against real sandboxes
- [ ] Orange Money Cameroon USSD push ("MP" API)
- [x] Refunds API (simulator)
- [ ] Refunds and payouts on real connectors
- [x] Persistent storage with SQLite
- [x] PostgreSQL storage
- [x] Webhooks kept in the database until they are delivered
- [x] Docker image on GitHub Container Registry and npm release workflow
- [x] First release on npm (`@nativia/passerelle`)
- [x] Android (Kotlin) SDK with a ready made payment sheet (preview)
- [x] Android SDK on Maven Central (`co.nativia:passerelle-android`)
- [x] Flutter SDK (preview)
- [x] iOS and React Native SDKs (preview)
- [x] PHP client and Laravel package (preview)
- [x] Python client (preview)
- [x] JavaScript and TypeScript client (preview)
- [ ] .NET client
- [x] Java client (preview)
- [ ] Airtel Money and Moov Money connectors
- [ ] French and English docs site with a first payment tutorial

Open an issue to tell us which operator and country you need first.

## Security

Passerelle handles payment flows. Please report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md). Passerelle stores no card data, no PIN and no funds.

## Contributing

Contributions of every size are welcome: a connector for your country, a fix, a translation, a test. No operator account is needed: the simulator covers every flow. Issues and pull requests in French are welcome too.

**Start here.** The [good first issues](https://github.com/nativia-co/passerelle/contribute) are small, explain where to look and say when they are done. GitHub's page lists only the ones still open.

Comment on the issue to take it, so two people do not work on the same thing. Then read [CONTRIBUTING.md](CONTRIBUTING.md): setup takes one `npm install`.

### Contributors

Thank you to everyone who tests, reviews or writes code for Passerelle. Your avatar appears here as soon as your contribution is merged.

<a href="https://github.com/nativia-co/passerelle/graphs/contributors"><img src="https://nativia-co.github.io/passerelle/contributors.svg" alt="Passerelle contributors"></a>

## License

[Apache 2.0](LICENSE), except the operator logos shipped with the SDKs and the web components, which are trademarks of their owners ([Android](sdk/android/passerelle/brand/NOTICE.md), [Flutter](sdk/flutter/brand/NOTICE.md), [iOS](sdk/ios/brand/NOTICE.md), [React Native](sdk/react-native/brand/NOTICE.md), [web](packages/ui/brand/NOTICE.md)). Built in Cameroon by [Nativia](https://nativia.co) and contributors.
