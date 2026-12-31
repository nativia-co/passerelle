# Notch Pay connector

Status: **experimental**. Mobile money payments through a [Notch Pay](https://notchpay.co) account: a payment is created, then processed on a mobile money channel, and its status is read by Notch Pay's own reference. Cards, bank transfers, payouts and refunds are out of scope: Passerelle does mobile money.

This connector follows [writing an aggregator connector](writing-an-aggregator-connector.md), like the [Paystack connector](paystack.md).

## What it covers

| Country | Currency | Operators | Notch Pay `channel` |
| --- | --- | --- | --- |
| Cameroon (`CM`) | XAF | MTN MoMo, Orange Money | `cm.mtn`, `cm.orange` |

This table comes from [`design/connectors/connectors.json`](../../design/connectors/connectors.json), the single source the connector reads.

## Flow

1. `POST /v1/payments` with the operator, as usual (`"operator": "orange_money"`).
2. Passerelle creates the payment at Notch Pay (`POST /payments`) with the amount, the currency, the customer's phone and our id as `reference`. Our ids (`pay_01J...`) only contain letters, digits and `_`, so they are sent unchanged; any other character would become `-`. Notch Pay keeps our id as `trxref` and answers with **its own reference** (`trx.…`), which becomes the transaction's `operator_reference`.
3. Passerelle processes it (`POST /payments/{Notch Pay reference}`) with the operator's channel and the phone. Only this second call sends the prompt to the customer's phone.
4. The customer confirms the prompt.
5. Passerelle asks Notch Pay for the status (`GET /payments/{Notch Pay reference}`) until it is final. Before it reports success, it checks that the **currency** is the one you asked and that the **amount** is at least the amount you asked; a lower amount or another currency is reported as `failed`. Then it sends your signed webhook.

Notch Pay's answer to the first call also holds a link to Notch Pay's own payment page (`authorization_url`). Passerelle never gives it to the customer: Notch Pay does not document whether a failed payment can be paid again from that page, so `failed` can stay final.

### Statuses

| Notch Pay | Passerelle |
| --- | --- |
| `complete` | `succeeded`, after the amount and currency check |
| `failed`, `canceled`, `expired` | `failed` |
| `pending`, `processing`, anything else | `pending` |

At the end of its delay (5 minutes by default), a payment that is still `pending` becomes `unconfirmed`, and Passerelle keeps checking it for 24 hours by default ([ADR 0014](../adr/0014-state-machine-v2.md)). Passerelle never sets `expired` on its own.

### Lost answers and retries

Notch Pay finds a payment only by its own reference: by ours, `GET` and `POST /payments/{reference}` answer `404`, and its list (`GET /payments?search=...`) neither shows nor searches `trxref`. So the connector has no `findByRequestId`, and is built so that it never needs one:

- An error on the first call (create), a timeout or a lost answer included, is a plain failure: the customer has not been prompted yet. A payment Notch Pay may have created stays unpaid.
- A `409` on the first call means Notch Pay already holds a payment with our reference. It may have been processed, so the connector never sends the prompt after it, and reports it as possibly received. The engine never retries a payment, so this only happens if two servers sent the same id.
- After the first call, the connector knows Notch Pay's reference. A timeout or a `5xx` on the second call (process) may come after the prompt: the payment stays `pending` under that reference and the status lookup decides. A `403` has two meanings: Notch Pay answers it to a payment already being processed, and its [error reference](https://developer.notchpay.co/api-reference/errors) gives it to a key without the needed permission. The connector then reads the payment once: still `pending` means nothing was processed, and the `403` is reported as an error like another `4xx`, so the merchant sees why; any other status, or a lookup that fails, keeps the payment `pending`. A `429` or another `4xx` was not processed.
- A lookup error, a `404` included, is logged and asked again at the next check; it never becomes a failure.
- The connector does not set `idempotentInitiate`: the `409` refuses a second payment, not a second prompt, and Passerelle never retries a payment on its own.

## Configuration

| Variable | |
| --- | --- |
| `NOTCHPAY_PUBLIC_KEY` | Public key from the Notch Pay Business suite, Settings > API Keys. a key starting `pk_test.` is the test mode |
| `NOTCHPAY_COUNTRY` | `CM` (the default) |
| `NOTCHPAY_OPERATORS` | Optional, comma separated (`mtn_momo,orange_money`). Empty: every operator of the country |

The connector only needs the public key: creating, processing and reading a payment use the `Authorization` header alone. It never needs the private key (`X-Grant`).

If you also configure a direct connector for an operator, or a Flutterwave or Paystack connector, that one carries the operator and Notch Pay carries the others.

From code:

```ts
import { notchPayConnectors } from '@nativia/passerelle-connectors';

const connectors = notchPayConnectors({
  publicKey: process.env.NOTCHPAY_PUBLIC_KEY!,
  country: 'CM',
}); // one connector for MTN MoMo, one for Orange Money
```

## Test mode

Use a test key (it starts `pk_test.`): the connector reports `livemode: false`. Notch Pay's [testing page](https://developer.notchpay.co/get-started/testing) gives one phone number per outcome, for each operator:

| Outcome | MTN MoMo | Orange Money |
| --- | --- | --- |
| Success | `+237670000000` | `+237690000000` |
| Insufficient funds | `+237670000001` | `+237690000001` |
| Failure, other reason | `+237670000002` | `+237690000002` |
| Timeout, no response | `+237670000003` | `+237690000003` |
| Canceled by the user | `+237670000004` | `+237690000004` |

Notch Pay's fraud checks are active in test mode too: vary the amounts and do not send every test to the same number.

Run on 2026-12-28 against Notch Pay's test mode, through the connector:

| Case | MTN MoMo | Orange Money |
| --- | --- | --- |
| Success | `complete` after 15 s: `succeeded` | `complete` after 8 s: `succeeded` |
| Insufficient funds | `failed` after 8 s: `failed`, `operator_error` | `failed` after 7 s: `failed`, `operator_error` |
| Failure, other reason | `failed` after 8 s: `failed`, `operator_error` | `failed` after 8 s: `failed`, `operator_error` |
| Timeout, no response | `expired` after 8 s: `failed`, `timeout` | `expired` after 7 s: `failed`, `timeout` |
| Canceled by the user | `canceled` after 9 s: `failed`, `rejected_by_user` | `canceled` after 8 s: `failed`, `rejected_by_user` |

The same run showed that:

- only Notch Pay's reference (`trx.…`) works for processing and reading; ours comes back unchanged as `trxref` and `merchant_reference`, and the list neither shows nor searches it;
- processing answers `202` with `processing`, and a second processing of the same payment `403`;
- while the prompt is out, reading the payment gives `processing` (from the first or second second, on MTN and Orange, in the four outcomes tried: insufficient funds, other failure, timeout, canceled), then the final status after 6 to 8 seconds; a payment that was never processed reads `pending`. The check after a `403` relies on this difference;
- a phone written `237...`, without `+`, works too; the connector sends what the merchant sent.

## Known limits

- Mobile money only. Payouts and refunds are refused with a non retryable error.
- A failed payment carries no reason: `failed` becomes `operator_error`, so insufficient funds cannot be told apart from another failure.
- A payment created but never processed (a lost answer to the second call) was still `pending` at Notch Pay 99 seconds later. Passerelle makes it `unconfirmed` at the end of its delay and keeps checking it.
- Notch Pay's pages name the payment `transaction` in some answers and `payment` in others; the connector reads both.
- Notch Pay does not document a failure reason field. The connector reads `reason`, `status_reason` or `message` when present; otherwise `canceled` becomes `rejected_by_user`, `expired` becomes `timeout` and `failed` becomes `operator_error`.
