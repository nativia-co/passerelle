# Writing an aggregator connector

An aggregator (Flutterwave, Paystack, Notch Pay, Campay...) is one account that reaches several mobile money operators. For many developers it is the only production access they can get quickly, without a direct contract with each operator. Passerelle treats an aggregator as a way to reach an operator, nothing more: it does not route between providers or fail over from one to another. Each operator is carried by exactly one connector, the one the developer configured.

Read [writing a connector](../writing-a-connector.md) first: every rule there applies. This page adds what is specific to aggregators. The [Flutterwave connector](../../packages/connectors/src/flutterwave/index.ts) and [its tests](../../packages/connectors/src/flutterwave/flutterwave.test.ts) are the model to copy.

## 1. Declare what it reaches

Add an entry to [`design/connectors/connectors.json`](../../design/connectors/connectors.json):

```json
{
  "id": "notchpay",
  "name": "Notch Pay",
  "kind": "aggregator",
  "status": "experimental",
  "docs": "docs/connectors/notchpay.md",
  "routes": [{ "country": "CM", "currency": "XAF", "operators": ["mtn_momo", "orange_money"] }]
}
```

Then run `npm run codegen`. It checks the operators, the currency and the docs path, and regenerates `packages/connectors/src/registry.generated.ts`. List only what the aggregator documents publicly, and only mobile money: no cards, no bank transfers.

If the operator you need is missing from `design/operators/operators.json`, add it there first: it is shared with every SDK.

## 2. One connector per operator

The engine picks a connector by operator. So an aggregator connector takes an `operator` and a `country` in its config, reads its currency from the registry, and refuses an operator the registry does not list for that country. Then a helper builds one connector per operator from one account:

```ts
export function notchPayConnectors(config: Omit<NotchPayConfig, 'operator'> & { operators?: readonly Operator[] }) {
  // Without `operators`: every operator the registry lists for the country.
}
```

Name it `<Aggregator> via ...` so logs and the dashboard say which access carries a payment, and set `livemode` from the key (test keys are not live).

## 3. Map the aggregator's API

- **Our id as the reference.** Send `request.id` as the aggregator's transaction reference (`tx_ref`, `reference`, `external_reference`...), so a status can always be looked up by it.
- **Idempotency.** Set `idempotentInitiate = true` only if the aggregator documents that it refuses a second charge with the same reference. Otherwise leave it out: the engine will never retry a charge, which could debit twice.
- **Lost answers.** Implement `findByRequestId()` with the aggregator's "look up by reference" endpoint. Return `null` when it knows no such transaction. Some aggregators find a transaction only by their own reference: then leave `findByRequestId()` out and make sure no lost answer can hide a debit, as the [Notch Pay connector](notchpay.md) does (the call that creates the transaction prompts nobody, and the one that prompts already knows the aggregator's reference).
- **Not yet known is pending.** Some aggregators create the transaction only once the customer acts. Until then, `getStatus()` answers `pending`, never `failed`.
- **Check the amount and the currency** of a successful transaction against the request, as the Flutterwave connector does. The same currency and at least the amount asked is a success. A lower amount or another currency is never a success: once the payment can no longer change, answer `failed` with `operator_error` and a `failureMessage` that gives both amounts in the same unit. When the customer pays through a link, wait until the link ends, as the Orange Money Senegal connector does: until then, another attempt may still come. Passerelle keeps the amount asked, not a higher amount paid. This is a known gap: after a lower payment the customer did pay something, yet `failed` says no money moved and the payment sheet tells them so. A better answer changes the `Connector` contract, so it needs an RFC ([ADR 0013](../adr/0013-rfcs-and-governance.md)).
- **Redirects.** When the customer must open a page to authorize, return it as `redirectUrl`; the API exposes it as `next_action.url` and the SDKs open it.
- **Failures.** Map the aggregator's reasons to a `FailureCode`, keep its own text in `failureMessage`, and answer `pending` for any status you do not know.
- **Only payments at first.** Reject `payout` and `refund` with a non retryable `ConnectorError` until you implement them, and keep `supportsPayouts = false`.

## 4. Test it

Copy `flutterwave.test.ts`. With a mocked `fetch`, cover:

- the exact request for each country (endpoint, amount in major units, phone format, network field...);
- the routes: every route of the registry builds a connector, and an unknown operator or country is refused;
- every status, the amount and currency check, and an unknown status staying `pending`;
- a timeout during the charge (`maybeReceived`), then `findByRequestId` returning `null`, then the transaction;
- 5xx and 429 retryable, 4xx final, and a 5xx to the charge `maybeReceived` (`unexpected(..., { movesMoney: true })`) while a 429 is not;
- one end to end run through the `Engine`, from `pending` to `succeeded`.

## 5. Wire and document it

Export it from `packages/connectors/src/index.ts`, read its variables in `packages/passerelle/src/cli.ts` (a direct connector for the same operator wins, as for Flutterwave), add them to `.env.example`, and write `docs/connectors/<id>.md` with: what it covers, the flow, the variables, the test mode, and known limits. Keep its status `experimental` until someone has run it in production.
