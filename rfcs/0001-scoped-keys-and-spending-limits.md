# RFC 0001: Scoped API keys and a spending limit on payouts and refunds

**Status:** in discussion · **Issue:** [#82](https://github.com/nativia-co/passerelle/issues/82) · **Comments until:** 2027-01-02

## Summary

Two additions, both optional and off by default:

1. **Scoped API keys.** Besides `PASSERELLE_API_KEY`, which keeps every right, a server can accept more keys, each limited to `payments`, `payouts` or `refunds`. A key used outside its scopes gets `403 permission_error`.
2. **A daily spending limit** on money leaving the account (payouts and refunds together), per currency, with an optional maximum per transaction. A request over the limit fails with `403 spending_limit_exceeded` before the operator is called, and `GET /v1/limits` says what is left.

## Motivation

Today a Passerelle server has one secret key, and that key can collect payments, send payouts and refund. Nothing caps how much money can leave an account in a day.

The risk is not the same everywhere:

- **Payments (collection)**: the customer approves with their PIN on their own phone. A runaway client can send too many requests, but it cannot empty an account.
- **Payouts and refunds**: the money leaves the merchant's account. A leaked key, a bug in a loop, or an AI agent talked into it by text it reads (prompt injection) can send money away until someone notices.

More and more payments will be started by AI agents rather than by apps. A guard that lives in the infrastructure holds whatever the agent was told, so it belongs in Passerelle, not in the prompt.

## Design

### 1. Scopes

| Scope | What the key can do |
| --- | --- |
| `payments` | `POST /v1/payments`, `GET /v1/payments`, `GET /v1/payments/{id}`, `GET /v1/payments/{id}/transitions`, `POST /v1/payments/{id}/refresh` |
| `payouts` | the same five routes under `/v1/payouts` |
| `refunds` | `POST /v1/payments/{id}/refunds`, `GET /v1/payments/{id}/refunds`, `GET /v1/refunds`, `GET /v1/refunds/{id}`, `GET /v1/refunds/{id}/transitions`, `POST /v1/refunds/{id}/refresh` |

- A key reads only what its scopes cover: a `payments` key cannot list payouts, which carry phone numbers.
- Every key can call `GET /v1/operators`. `GET /v1/limits` needs `payouts` or `refunds`.
- Public routes (`/health`, `/v1/checkout/{id}`) need no key, as today. The simulator's own routes (development only) accept any valid key.
- Refunds are a scope of their own, apart from payouts: a support team can be allowed to refund a customer without being able to send money to any number.

### 2. Declaring keys

`PASSERELLE_API_KEY` keeps working and keeps every scope: nothing changes for existing servers.

More keys are declared in `PASSERELLE_API_KEYS`, a JSON array. The configuration holds the SHA-256 of each key, never the key itself, so a leaked configuration file or environment dump does not leak a usable key:

```json
[
  { "name": "shop-agent", "key_sha256": "9f2c…", "scopes": ["payments"] },
  { "name": "support", "key_sha256": "4b1a…", "scopes": ["payments", "refunds"] }
]
```

- `name` is unique, appears in the server's logs and in error messages, and is never secret.
- `passerelle keys new --name shop-agent --scopes payments` prints a new random key (`sk_live_` and 36 hexadecimal characters, shown once) and the line to paste into `PASSERELLE_API_KEYS`.
- The server hashes the key it receives and compares it with every declared hash in constant time.
- `passerelle start` needs at least one of `PASSERELLE_API_KEY` and `PASSERELLE_API_KEYS`.

Keys live in the configuration, not in the database: there is no API or screen to manage them in this RFC (see Alternatives).

### 3. The spending limit

Declared per currency in `PASSERELLE_LIMITS`, amounts in the smallest unit of the currency, like every amount in the API:

```json
{ "XOF": { "daily": 500000, "per_transaction": 100000 }, "KES": { "daily": 200000 } }
```

- **What counts**: payouts and refunds, together. Payments do not count.
- **The period** is the calendar day in `PASSERELLE_LIMITS_TIMEZONE` (an IANA name such as `Africa/Dakar`, default `UTC`). A calendar day is easy to read in a dashboard, matches how operators cap their own accounts, and can be reserved atomically with one counter per day.
- **Scope**: per account ([ADR 0015](../docs/adr/0015-account-everywhere.md)), so one limit for a single-merchant server. A currency that is not listed has no limit, as today.
- **`per_transaction`**, when set, refuses any single payout or refund above it.

How it is enforced, on the same model as refunds, which are already reserved against their payment (`amount_refunded`) before the operator is called:

1. Before calling the operator, the engine **reserves** the amount on the counter of (account, currency, day). The store does it atomically: the reservation fails if it would go over `daily`. Two concurrent requests, even on two servers sharing one PostgreSQL database, can never both get past the limit.
2. If the operator call fails, or the transaction ends `failed` or `expired`, the amount is **released**.
3. A `succeeded` transaction keeps its amount. So does an `unconfirmed` one: the money may have moved, so it counts until the operator says otherwise.
4. The day is the creation day of the transaction, so a payout started at 23:59 and settled after midnight is released from the right counter.

Over the limit, the request fails before the operator is called:

```http
HTTP/1.1 403 Forbidden

{
  "error": {
    "type": "spending_limit_exceeded",
    "message": "This payout would take today's XOF outflow to 520000, over the daily limit of 500000. 30000 is left until 2026-12-21T00:00:00Z.",
    "param": "amount"
  }
}
```

The same type is used for `per_transaction`, with its own message. It is not `limit_exceeded`, which is already a failure code: the operator's own limit on the customer's wallet, such as MTN MoMo's `PAYER_LIMIT_REACHED`.

`GET /v1/limits` lets a client or an agent check before asking:

```json
{
  "object": "list",
  "data": [
    {
      "object": "limit",
      "currency": "XOF",
      "daily": 500000,
      "per_transaction": 100000,
      "used_today": 120000,
      "remaining_today": 380000,
      "resets_at": "2026-12-21T00:00:00Z"
    }
  ]
}
```

`used_today` includes amounts still in flight and `unconfirmed` ones.

### 4. Inside Passerelle

- `Store` gets two methods, `reserveSpend(account, currency, day, amount, limit)` (atomic, returns `false` over the limit) and `releaseSpend(account, currency, day, amount)`, in the memory, SQLite (with a schema migration) and PostgreSQL stores, and in the store contract suite.
- The engine reserves in `initiate` (payouts) and `initiateRefund`, and releases where a refund already gives its amount back to its payment.
- `ApiErrorType` gets `permission_error` and `spending_limit_exceeded`, in the code and in `spec/openapi.yaml`.

## Compatibility

Additions only, within `/v1` ([ADR 0012](../docs/adr/0012-versioning-and-stability.md)): two error types, one route, three environment variables, one CLI command. A server that sets none of them behaves exactly as today. The SDKs already keep an error type they do not know as text, so older SDK versions keep working; new versions add both types (the Java client's `ErrorCategory`, for instance). The mobile SDKs talk to the merchant's backend, not to Passerelle, and are not concerned.

## Security

- Give an AI agent, or any code that only collects, a `payments` key. It then cannot move money out, whatever it is told.
- The limit caps what a full key can lose in a day. It does not replace keeping keys secret, rotating a leaked key, or watching webhooks.
- Keys are stored as hashes. Their names may appear in logs; the keys never do.
- The development dashboard keeps using the full development key, and stays development only.

## Alternatives

- **Keys in the database, with an API and a dashboard screen to manage them.** More convenient, but the API to manage keys needs its own authentication and roles first. The configuration is enough to start, and the hashed format moves to a database table unchanged.
- **A limit per key**, as well as per account. Scopes already take money movements away from the keys that should not have them. It can be added later without breaking anything.
- **A rolling 24 hours.** Fairer at midnight, but it needs the sum of a moving window under a lock, in three stores. A calendar day is one counter.
- **Rate limiting** (requests per second). A different concern: it protects the server, not the money. It can come separately.

## Open questions

1. Should every transaction record the `name` of the key that created it, for audit? It would be a new field on transactions.
2. Is `UTC` the right default time zone, or should Passerelle refuse limits without an explicit time zone?
3. Should `unconfirmed` amounts stay counted until they settle, as proposed, even if it blocks payouts for the rest of the day?
4. Are three scopes right, or should `refunds` stay inside `payouts` as first suggested in #82?
5. Would you set one limit for payouts and refunds together, as proposed, or one for each?

## Rollout

1. This RFC: comments until the date above, then a decision recorded here.
2. One pull request for scoped keys: server, CLI (`keys new`), spec, docs, tests.
3. One pull request for the limit: store port, three stores and the contract suite, engine, `GET /v1/limits`, spec, docs, tests that concurrent payouts never go over the limit.
4. SDK updates for the two error types, then release 0.6.0.
