<div align="center">

<img src=".github/assets/banner.png" alt="Passerelle: one API for mobile money in Africa. A payment of 15 000 FCFA received through MTN MoMo." width="100%">

<br>

**MTN MoMo, Orange Money, Wave, M-Pesa: one integration, one webhook format,<br>and a local simulator so you can build without an operator account.**

[![CI](https://github.com/nativia-co/passerelle/actions/workflows/ci.yml/badge.svg)](https://github.com/nativia-co/passerelle/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Server: zero runtime dependencies](https://img.shields.io/badge/server%20dependencies-0-success)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![Docs in French](https://img.shields.io/badge/docs-fran%C3%A7ais-FFC83D)](README.fr.md)

[Quick start](#quick-start) · [Simulator](#the-simulator) · [How it works](#how-it-works) · [API](#api) · [Operators](#operators) · [Design system](#design-system) · [Architecture](ARCHITECTURE.md) · [Roadmap](#roadmap) · [Contributing](CONTRIBUTING.md) · [Français](README.fr.md)

</div>

---

## Why

In much of Africa people pay with a phone, not a card. Integrating mobile money is still painful:

- every operator has its own API, its own webhook format and its own sandbox, country by country;
- sandboxes are unstable or need a merchant contract before you can write a single line;
- silent failures, double debits and reconciliation eat whole sprints;
- the shortcut is a closed aggregator that takes a cut of every transaction and locks you in.

**Passerelle** ("gateway" in French) is the open source layer in between. You talk to one API; Passerelle talks to the operators. It is software you host yourself: it never holds funds.

## Features

- **One API** for payments (collect) and payouts (send), normalized statuses and failure codes.
- **Local simulator** of every operator, with a dashboard: test insufficient funds, wrong PIN, timeouts, flaky operator APIs and duplicate webhooks, offline.
- **Signed webhooks** (HMAC-SHA256, replay protection) delivered at least once with automatic retries.
- **Idempotency keys** on every write. The key is reserved before the operator is called, so a retried or doubled request returns the first transaction instead of creating a second one.
- **Automatic status tracking**: Passerelle follows each transaction with backoff until it succeeds, fails or expires, and emits exactly one final event.
- **Operator detection** from the phone number (Cameroon today, more countries welcome).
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
  <img src=".github/assets/dashboard.png" alt="The Passerelle simulator dashboard: test transactions in every state and signed webhook deliveries" width="88%">
</p>

To receive webhooks on your app:

```bash
npm run dev -- --forward-to http://localhost:3000/webhooks
```

With Docker, from GitHub Container Registry (`:latest` is the last release, `:edge` follows `main`):

```bash
docker run -p 8787:8787 ghcr.io/nativia-co/passerelle
```

With npm, no clone needed:

```bash
npx @nativia/passerelle dev
```

### Keep transactions across restarts

By default transactions live in memory. Point Passerelle to a SQLite file and they survive restarts; pending payments are polled again when the server comes back. SQLite comes with Node.js 22, so there is nothing to install.

```bash
npm run dev -- --db passerelle.db                       # simulator
PASSERELLE_DATABASE=/var/lib/passerelle.db npm start     # production
docker run -p 8787:8787 -v passerelle:/data -e PASSERELLE_DATABASE=/data/passerelle.db ghcr.io/nativia-co/passerelle
```

Several processes can share the file: idempotency keys and final statuses are atomic, so a payment is still charged and notified once. PostgreSQL support is tracked in [#9](https://github.com/nativia-co/passerelle/issues/9).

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

The hard ones (`0010` to `0013`) are what production looks like on a bad day. A payment whose answer was lost is never reported as failed while the operator may still have it: Passerelle asks the operator by its own id, and fails it with `operator_unavailable` only once the operator confirms it never got it.

`+237670000001` is an MTN Cameroon number that always fails for insufficient funds. Run `passerelle scenarios` to list them.

<img align="right" src=".github/assets/checkout.png" alt="Simulated Wave customer page, in French: the amount, what to do on the phone, a countdown, and buttons to play the customer" width="260">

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
    P->>App: webhook payment.succeeded (signed, retried until 2xx)
```

1. **Validate and route.** Passerelle checks the request, normalizes the phone number and picks the operator (guessed from the number when possible).
2. **Initiate safely.** The call to the operator uses a reference derived from the Passerelle id. It is retried with backoff when the operator is down, but only for operators that deduplicate on that reference (MTN MoMo, Wave): for the others a retry could charge twice.
3. **Follow up.** Passerelle polls the operator with growing intervals until the transaction succeeds, fails or expires.
4. **Notify.** One normalized, signed event per final status, delivered at least once. The store's compare and set makes sure a poll, a refresh and the expiry timer racing each other still produce a single event.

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

Refunds send money back to the payer. The body is optional: `amount` (defaults to what is left), `reason`, `metadata`. The amount is reserved on the payment before the operator is called, so refunds never add up to more than was paid, even when two arrive at once; a refund that fails gives its amount back. The payment shows `amount_refunded`, the refund points to it with `payment_id`, and you receive `refund.succeeded` or `refund.failed`. The simulator supports refunds today; real connectors will add them one by one ([#8](https://github.com/nativia-co/passerelle/issues/8)).

Statuses: `pending` → `succeeded` | `failed` | `expired`. When the delay passes and the operator has not confirmed whether money moved, the transaction becomes `unconfirmed` instead of being guessed `expired`: do not deliver and do not cancel, Passerelle keeps asking the operator and sends the final event when it knows ([ADR 0014](docs/adr/0014-state-machine-v2.md)). `GET /v1/payments/{id}/transitions` gives the full history, with what caused each change. Every transaction carries an `account_id` (`acct_default` for a single merchant, [ADR 0015](docs/adr/0015-account-everywhere.md)). Failure codes: `insufficient_funds`, `rejected_by_user`, `invalid_account`, `limit_exceeded`, `operator_unavailable`, `operator_error`, `timeout`.

### Webhooks

Events: `payment.succeeded`, `payment.failed`, `payment.expired`, and the same for `payout.*` and `refund.*`. A `*.unconfirmed` event may come first; exactly one final event follows. Each request carries a `Passerelle-Signature: t=<timestamp>,v1=<hmac>` header. Verify it with the raw body:

```js
import { verifySignature } from '@nativia/passerelle';

app.post('/webhooks', express.raw({ type: 'application/json' }), (req, res) => {
  const body = req.body.toString('utf8');
  if (!verifySignature(body, req.get('passerelle-signature'), process.env.PASSERELLE_WEBHOOK_SECRET)) {
    return res.sendStatus(400);
  }
  const event = JSON.parse(body);
  // Delivery is at least once: deduplicate on event.id
  res.sendStatus(200);
});
```

A dependency free receiver is in [examples/webhook-receiver.mjs](examples/webhook-receiver.mjs).

## Operators

`passerelle start` reads its configuration from environment variables (see [.env.example](.env.example)) and enables every connector that has credentials.

| Operator | API | Countries | Payments | Payouts | Status |
| --- | --- | --- | --- | --- | --- |
| Simulator | built in | all | yes | yes | stable |
| MTN MoMo | Collection (request to pay) | Cameroon, then all MTN markets | yes | planned | experimental · [guide](docs/connectors/mtn-momo.md) |
| Orange Money | Web Payment | Cameroon, Côte d'Ivoire, Senegal, Mali... | yes | planned | experimental · [guide](docs/connectors/orange-money.md) |
| Wave | Checkout | Senegal, Côte d'Ivoire | yes | planned | experimental · [guide](docs/connectors/wave.md) |
| M-Pesa | Daraja M-Pesa Express (STK push) | Kenya | yes | planned | experimental · [guide](docs/connectors/mpesa.md) |
| Airtel Money | | East and Central Africa | planned | planned | [help wanted](https://github.com/nativia-co/passerelle/issues/1) |
| Moov Money | | West Africa | planned | planned | [help wanted](https://github.com/nativia-co/passerelle/issues/2) |

"Experimental" means: written from the operator's public documentation and covered by tests with mocked responses, waiting for reports from real sandbox runs. If you have access to a sandbox, your feedback is the most valuable contribution right now.

Writing a connector is about 150 lines: see [docs/writing-a-connector.md](docs/writing-a-connector.md).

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

![The Android payment sheet](.github/assets/android-sheet.png)

```kotlin
implementation("co.nativia:passerelle-android:0.2.0")
```

Preview, Android 7.0 and newer, on Maven Central. Read [sdk/android](sdk/android/README.md) to add it to your app.

## Flutter SDK

The same payment sheet for Flutter, pixel for pixel: Android, iOS, web and desktop from one package with no platform code. Built on the three-layer UI architecture, with ten public `Pas…` components you can reuse in your own screens.

![The Flutter payment sheet](.github/assets/flutter-sheet.png)

Preview. Read [sdk/flutter](sdk/flutter/README.md) to add it to your app.

## Repository layout

| Package | Role |
| --- | --- |
| [`packages/core`](packages/core) | Domain, ports and the engine. No I/O of its own |
| [`packages/connectors`](packages/connectors) | MTN MoMo, Orange Money, Wave, M-Pesa adapters |
| [`packages/simulator`](packages/simulator) | Offline operators, scenarios, test helpers |
| [`packages/server`](packages/server) | HTTP API and signed webhook delivery |
| [`packages/passerelle`](packages/passerelle) | The `passerelle` command (`dev`, `start`, `scenarios`) |
| [`packages/tokens`](packages/tokens) | Design tokens (W3C format) built to CSS, JS and TypeScript |
| [`packages/ui`](packages/ui) | Web Components (Lit) |
| [`packages/dashboard`](packages/dashboard) | Simulator dashboard and simulated customer page |
| [`apps/site`](apps/site) | The website, deployed to GitHub Pages |
| [`sdk/android`](sdk/android) | Kotlin SDK and Compose payment sheet |
| [`sdk/flutter`](sdk/flutter) | Flutter SDK and payment sheet |

Why it is split this way: [ARCHITECTURE.md](ARCHITECTURE.md) and the decision records in [docs/adr](docs/adr).

## Roadmap

- [x] Core engine: routing, idempotency, status tracking, signed webhooks with retries
- [x] Local simulator with 14 scenarios, including lost answers, outages and late webhooks and a dashboard
- [x] Collections for MTN MoMo, Orange Money, Wave and M-Pesa (experimental)
- [x] Redirect flows (`next_action`) with a simulated customer page
- [x] Design system: tokens, Web Components, dashboard and website
- [ ] Validation of each connector against real sandboxes
- [ ] Orange Money Cameroon USSD push ("MP" API)
- [x] Refunds API (simulator)
- [ ] Refunds and payouts on real connectors
- [x] Persistent storage with SQLite
- [ ] PostgreSQL storage
- [x] Docker image on GitHub Container Registry and npm release workflow
- [x] First release on npm (`@nativia/passerelle`)
- [x] Android (Kotlin) SDK with a ready made payment sheet (preview)
- [x] Android SDK on Maven Central (`co.nativia:passerelle-android`)
- [x] Flutter SDK (preview)
- [ ] iOS SDK, then React Native
- [ ] Airtel Money and Moov Money connectors
- [ ] French and English docs site with a first payment tutorial

Open an issue to tell us which operator and country you need first.

## Security

Passerelle handles payment flows. Please report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md). Passerelle stores no card data, no PIN and no funds.

## Contributing

Contributions of every size are welcome: a connector for your country, a fix, a translation, a test. No operator account is needed: the simulator covers every flow. Issues and pull requests in French are welcome too.

**Start here.** Each of these issues is small, explains where to look and says when it is done:

| Issue | What you will touch |
| --- | --- |
| [#12 Phone prefixes for Senegal](https://github.com/nativia-co/passerelle/issues/12) | One table in the core, with a source |
| [#15 Swahili text for the payment sheet](https://github.com/nativia-co/passerelle/issues/15) | Customer copy, web and Android |
| [#16 `passerelle scenarios --json`](https://github.com/nativia-co/passerelle/issues/16) | The command line tool |
| [#17 Share a playground request with a link](https://github.com/nativia-co/passerelle/issues/17) | The website playground |
| [#18 A minimal shop backend example](https://github.com/nativia-co/passerelle/issues/18) | One example file, no dependency |
| [#19 French connector guide](https://github.com/nativia-co/passerelle/issues/19) | Documentation |
| [#4](https://github.com/nativia-co/passerelle/issues/4), [#5](https://github.com/nativia-co/passerelle/issues/5), [#6](https://github.com/nativia-co/passerelle/issues/6) Test a connector against a real sandbox | Nothing but your sandbox account and a report |

Comment on the issue to take it, so two people do not work on the same thing. Then read [CONTRIBUTING.md](CONTRIBUTING.md): setup takes one `npm install`.

### Contributors

Thank you to everyone who tests, reviews or writes code for Passerelle. Your avatar appears here as soon as your contribution is merged.

<a href="https://github.com/nativia-co/passerelle/graphs/contributors"><img src="https://contrib.rocks/image?repo=nativia-co/passerelle" alt="Passerelle contributors"></a>

## License

[Apache 2.0](LICENSE), except the operator logos shipped with the SDKs and the web components, which are trademarks of their owners ([Android](sdk/android/passerelle/brand/NOTICE.md), [Flutter](sdk/flutter/brand/NOTICE.md), [iOS](sdk/ios/brand/NOTICE.md), [web](packages/ui/brand/NOTICE.md)). Built in Cameroon by [Nativia](https://nativia.co) and contributors.
