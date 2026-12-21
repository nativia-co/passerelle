# RFC 0001: Scoped API keys and a spending limit on payouts and refunds

**Status:** in discussion · **Issue:** [#82](https://github.com/nativia-co/passerelle/issues/82) · **Comments until:** 2027-01-02 · **Revised:** 2026-12-21, after the review in [#87](https://github.com/nativia-co/passerelle/pull/87): scopes and errors tightened, limits per key, and a sliding 24 hours instead of a calendar day

## Summary

Three additions, all optional and off by default:

1. **Scoped API keys.** Besides the full key, which keeps every right, a server can accept more keys, each limited to `payments`, `payouts` or `refunds`. A key used outside its scopes gets `403 permission_error`. Every transaction records the name of the key that created it.
2. **A spending limit over any 24 hours** on money leaving the account (payouts and refunds together), per currency, with an optional maximum per transaction. A request over it fails before the operator is called, with `spending_limit_exceeded`, and `GET /v1/limits` says what is left.
3. **A limit per key**, on top of the account's, so that one key cannot spend the budget of the others.

## Motivation

Today a Passerelle server has one secret key, and that key can collect payments, send payouts and refund. Nothing caps how much money can leave an account.

The risk is not the same everywhere:

- **Payments (collection)**: the customer approves with their PIN on their own phone. A runaway client can send too many requests, but it cannot empty an account.
- **Payouts and refunds**: the money leaves the merchant's account. A leaked key, a bug in a loop, or an AI agent talked into it by text it reads (prompt injection) can send money away until someone notices.

More and more payments will be started by AI agents rather than by apps. A guard that lives in the infrastructure holds whatever the agent was told, so it belongs in Passerelle, not in the prompt.

## Design

### 1. Scopes

| Scope | Routes |
| --- | --- |
| `payments` | `POST /v1/payments`, `GET /v1/payments`, `GET /v1/payments/{id}`, `GET /v1/payments/{id}/transitions`, `POST /v1/payments/{id}/refresh` |
| `payouts` | the same five routes under `/v1/payouts` |
| `refunds` | `POST /v1/payments/{id}/refunds`, `GET /v1/payments/{id}/refunds`, `GET /v1/refunds`, `GET /v1/refunds/{id}`, `GET /v1/refunds/{id}/transitions`, `POST /v1/refunds/{id}/refresh` |
| any key | `GET /v1/operators` |
| `payouts` or `refunds` | `GET /v1/limits` (what it shows: section 6) |

- **The code holds this table, route by route.** No prefix matching: refunds live under `/v1/payments/{id}/refunds`, and a `payments` key must not reach them. A route missing from the table is refused to every key but the full one, and a test fails when a route of `spec/openapi.yaml` has no scope.
- A key reads only what its scopes cover: a `payments` key cannot list payouts or refunds, which carry phone numbers.
- `POST …/refresh` asks the operator, so it counts as a write. It belongs to the scope of its resource.
- Public routes (`/health`, `/v1/checkout/{id}`) need no key, as today. The simulator's routes exist only in development, and a test checks that `passerelle start` does not register them.
- Refunds are a scope of their own: a refund is bounded by a payment received before, a payout is not, and a support team can be allowed to refund without being able to send money to any number.

### 2. Declaring keys

**The full key.** `PASSERELLE_API_KEY` keeps working and keeps every scope: nothing changes for existing servers. `PASSERELLE_API_KEY_SHA256` declares the same key by its hash instead. Its name is `default`.

**Scoped keys** are declared in `PASSERELLE_API_KEYS`, a JSON array, or in a file named by `PASSERELLE_API_KEYS_FILE` (easier with secret managers and Docker secrets). The configuration holds the SHA-256 of each key, never the key itself, so a leaked configuration file or environment dump does not leak a usable key:

```json
[
  { "name": "shop-agent", "key_sha256": "9f2c…", "scopes": ["payments"] },
  { "name": "payout-agent", "key_sha256": "77d0…", "scopes": ["payouts"],
    "limits": { "XOF": { "per_24h": 50000, "per_transaction": 20000 } } },
  { "name": "support", "key_sha256": "4b1a…", "scopes": ["payments", "refunds"] }
]
```

- `name` is unique, appears in logs and on transactions, and is never secret.
- `passerelle keys new --name shop-agent --scopes payments` prints a new random key (`sk_live_` and 36 hexadecimal characters, shown once) and the line to paste.
- The server hashes the key it receives and compares it with every declared hash in constant time.
- `passerelle start` needs at least one key. It warns at startup when a key that can move money out (the full key, or one with `payouts` or `refunds`) has no limit at all.

Keys live in the configuration, not in the database: there is no API or screen to manage them in this RFC (see Alternatives). Adding or revoking a key is a configuration change and a restart.

### 3. The key on every transaction

Payments, payouts and refunds get a new field, `api_key_name`: the name of the key that created them (`default` for the full key, `null` for transactions created before this change). It is in API responses and in webhooks. It cannot be filled in after the fact, and it is the first thing needed after an incident.

### 4. The spending limit

Declared per currency in `PASSERELLE_LIMITS`, amounts in the smallest unit of the currency, like every amount in the API:

```json
{
  "XOF": { "per_24h": 500000, "per_transaction": 100000 },
  "KES": { "per_24h": 200000 },
  "GHS": {}
}
```

- **What counts**: payouts and refunds, together. Payments do not count.
- **Per account** ([ADR 0015](../docs/adr/0015-account-everywhere.md)), and also **per key** when the key declares `limits` (same format). A request must fit both.
- **The period is any 24 hours, sliding.** At no moment can more than `per_24h` have left over the 24 hours before it. An amount counts for 24 hours from its reservation, then frees itself: the budget comes back gradually, not all at once. There is no midnight, no time zone to set, and nothing changes with clocks.
- **`per_transaction`**, when set, refuses any single payout or refund above it.
- **No silent gaps.** Once `PASSERELLE_LIMITS` is set, a payout or refund in a currency it does not list is refused. A currency listed without `per_24h` (`"GHS": {}` above) has no limit over 24 hours, on purpose. The server warns at startup for every currency a configured operator uses that the list leaves out. Without `PASSERELLE_LIMITS`, nothing is limited, as today.
- **Changing a limit** takes effect at the next restart. Lowering it below what the last 24 hours already used refuses new requests and undoes nothing.

### 5. Reservations

On the same model as refunds, which are already reserved against their payment (`amount_refunded`) before the operator is called, but with one row per reservation rather than a bare counter, so that releasing twice is impossible and every amount used can be traced:

```text
spend_reservations (transaction_id PK, account_id, api_key_name, currency, amount, state, created_at, updated_at)
  state: reserved -> committed | released
  index (account_id, currency, created_at)
```

1. **Reserve**, before the operator is called. In one database transaction, holding a lock for the account and currency: add up the reservations of the last 24 hours that were not released, for the account and for the key, and insert the new one only if both sums stay within their limits. If either would go over, nothing is written. `created_at` comes from the database clock, so that several servers agree on the window. Two requests at once, even on two servers sharing one PostgreSQL database, can never both get past a limit. The transaction id already exists at this point.
2. **Release** only on a definite no: the operator refused the request, or the transaction ended `failed` or `expired`. The row goes from `reserved` to `released` and stops counting; a second release changes nothing.
3. **Commit** when the transaction ends `succeeded`.
4. **No answer is not a no.** A timeout after the request was sent may hide a transfer that went through: the transaction becomes `unconfirmed` (ADR 0014) and its amount stays counted until the operator settles it.
5. **Orphans.** If the process stops between the reservation and the operator call, the reservation stays counted for 24 hours, then leaves the window like any other. It errs on the safe side, and needs no cleanup job.
6. **Idempotency.** A retry with the same `Idempotency-Key` replays the first result and reserves nothing. A refused request is not stored under its key (errors never are), so the same request works again once enough budget is back.

Each payout or refund adds up one account's last 24 hours on an index, under a lock shared by the account and currency. That is fine at today's volumes; the pull request that adds it comes with a benchmark. Rows older than 24 hours no longer count; they stay for audit.

### 6. Errors and `GET /v1/limits`

**Missing scope:**

```http
HTTP/1.1 403 Forbidden

{ "error": { "type": "permission_error", "required_scope": "refunds",
  "message": "The key \"shop-agent\" cannot create refunds: it needs the refunds scope." } }
```

**Over a limit:** `429 Too Many Requests` with `Retry-After` for the 24-hour limit, since waiting helps; `400 Bad Request` for `per_transaction`, or for an amount above `per_24h` itself, since waiting does not, like the other amounts Passerelle refuses. The fields an agent needs are structured, not only in the message:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 5400

{
  "error": {
    "type": "spending_limit_exceeded",
    "message": "This payout is over the account's XOF limit for 24 hours. Enough is back at 2026-12-22T08:30:00Z.",
    "param": "amount",
    "limit": { "applies_to": "account", "period": "24h", "currency": "XOF",
      "amount": 500000, "remaining": 30000, "available_at": "2026-12-22T08:30:00Z" }
  }
}
```

- `applies_to` is `account` or `key`, `period` is `24h` or `transaction`. `available_at` is when enough of the window frees up for this amount, and gives `Retry-After`.
- **No leak through the error.** The account's `amount` and `remaining` show how much left in total over 24 hours. They are given only to a key that may see every outflow: the full key, or a key with both `payouts` and `refunds`. Other keys get the type, the currency, `available_at`, and the figures of their own key limit. `available_at` still hints at when money left; that is the price of a useful `Retry-After`.
- It is not `limit_exceeded`, which is already a failure code: the operator's own limit on the customer's wallet, such as MTN MoMo's `PAYER_LIMIT_REACHED`.

**`GET /v1/limits`** lets a client or an agent check before asking, with the same visibility rule:

```json
{
  "object": "list",
  "data": [
    { "object": "limit", "applies_to": "key", "currency": "XOF", "per_24h": 50000,
      "per_transaction": 20000, "used": 12000, "remaining": 38000,
      "next_release_at": "2026-12-22T08:30:00Z" }
  ]
}
```

`used` covers the last 24 hours, amounts still in flight and `unconfirmed` ones included. `next_release_at` is when the oldest counted amount leaves the window, `null` if nothing counts.

### 7. Inside Passerelle

- `Store` gets `reserveSpend(reservation, limits)` (atomic, refuses over a limit) and `settleSpend(transactionId, 'committed' | 'released')` (idempotent), in the memory, SQLite (with a schema migration) and PostgreSQL stores. The store contract suite tests concurrent reservations, a double release, and an amount leaving the window after 24 hours (with a clock the test controls).
- The engine reserves in `initiate` (payouts) and `initiateRefund`, and settles where a refund already gives its amount back to its payment.
- `ApiErrorType` gets `permission_error` and `spending_limit_exceeded`, in the code and in `spec/openapi.yaml`.

## Emergencies

- **A key leaked:** remove its line and restart. Its transactions carry its name, to find what it did.
- **A limit too low for a legitimate payout or refund:** raise it and restart; lower it again afterwards. A restart takes seconds and loses nothing: open transactions are resumed from the store.
- **An `unconfirmed` amount blocking payouts:** `POST …/refresh` asks the operator again; the `*.unconfirmed` webhook is the alert. If the operator never answers, the amount leaves the window after 24 hours; raise the limit meanwhile if needed. An audited way to settle a transaction by hand belongs with reconciliation, proposed separately.

## Compatibility

Additions only, within `/v1` ([ADR 0012](../docs/adr/0012-versioning-and-stability.md)): two error types, one route, one field on transactions, four environment variables, one CLI command. A server that sets none of them behaves exactly as today. The SDKs already keep an error type they do not know as text, so older SDK versions keep working; new versions add both types and the `api_key_name` field (the Java client's `ErrorCategory`, for instance). The mobile SDKs talk to the merchant's backend, not to Passerelle, and are not concerned.

## Threats

**Covered:**

- A scoped key that leaked: it can do only what its scopes allow, within its own limit.
- The full key that leaked: the account's limits cap what leaves over any 24 hours.
- An agent manipulated by prompt injection: same as its key.

**Not covered:**

- Someone who can read or change the server's configuration, its database, or its process.
- Someone who holds the operator credentials: they can call the operator directly, without Passerelle.
- A `payments` key that starts collections to any number: no money leaves, but it can annoy people and cost fees. Rate limiting is a separate topic.
- Payouts to a single number controlled by an attacker, within the limit: see Later.

Keys are stored as hashes. Their names appear in logs; the keys never do. The development dashboard keeps using the full development key, and stays development only.

## Alternatives

- **Keys in the database, with an API and a dashboard screen to manage them.** More convenient, but the API to manage keys needs its own authentication and roles first. The configuration is enough to start, and the hashed format moves to a database table unchanged.
- **A calendar day** (one total per day, back at midnight in a time zone set per currency), the first version of this RFC. The budget comes back at a fixed time, but up to twice the limit can leave over 24 hours, around midnight (three times across a day shortened by a clock change), and every currency needs a time zone.
- **A leaky bucket** (one level per account and currency, draining at `per_24h` over 24 hours), proposed in review. Smooth, with one row to update, but it does not remove the double either: spend the whole limit at once, the bucket then drains a full limit over the next 24 hours, and that can be spent as it drains, so nearly twice the limit leaves within 24 hours. Giving back a failed amount to a level that has partly drained is also ambiguous.
- **Separate limits for payouts and refunds.** One shared limit is simpler to set; sub-limits can be added later without breaking anything.
- **Rate limiting** (requests per second). It protects the server, not the money.

## Later

Each of these can be added without breaking anything:

- Read-only scopes (`payments:read`…), for a dashboard or an analytics job.
- An allowlist of recipients (numbers or prefixes) per key, a limit per recipient, a maximum number of payouts per hour. An allowlist would keep to one narrow rule rather than a policy language, like the precedent pointed out in review, Tempo's [TIP-1011](https://docs.tempo.xyz/docs/protocol/tips/tip-1011).
- `not_before` and `expires_at` per key, and reloading keys without a restart.
- Sub-limits per kind (payouts, refunds).

## Still open

1. Should read-only scopes come now rather than later?
2. Are separate sub-limits for payouts and refunds needed from the start?
3. `429` for a limit that frees up with time: does any client you know retry `429` too eagerly, or not at all?

## Rollout

1. This RFC: comments until the date above, then a decision recorded here.
2. One pull request for scoped keys: the route table and its test against the spec, `PASSERELLE_API_KEYS`, `PASSERELLE_API_KEYS_FILE`, `PASSERELLE_API_KEY_SHA256`, `api_key_name`, `passerelle keys new`, the test that simulator routes are absent from `passerelle start`, docs.
3. One pull request for limits: the store methods in three stores and the contract suite, the engine, `GET /v1/limits`, the errors, startup warnings, a benchmark, docs.
4. SDK updates for the new error types and field, then release 0.6.0.
