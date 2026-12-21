# RFC 0001: Scoped API keys and a spending limit on payouts and refunds

**Status:** in discussion · **Revision:** 3 (2026-12-21) · **Issue:** [#82](https://github.com/nativia-co/passerelle/issues/82) · **Comments until:** 2027-01-02 · [History](#history)

## Summary

Four additions, all optional and off by default:

1. **Scoped API keys.** Besides the full key, which keeps every right, a server can accept more keys, each limited to one or more of `payments`, `payouts`, `refunds` and `read`. A key used outside its scopes gets `403 permission_error`. Every transaction records the name of the key that created it.
2. **A spending limit over any 24 hours** on money leaving the account (payouts and refunds together), per currency, with an optional maximum per transaction. A request over it is refused with `spending_limit_exceeded` before the operator is called, and `GET /v1/limits` says what is left.
3. **A limit per scoped key**, on top of the account's, so that one scoped key cannot spend the budget of the others.
4. **A refusal webhook**, sent to its own URLs when a key is refused by its scopes or a limit, so that a runaway loop or a manipulated agent is noticed quickly.

Any limit, the account's or a key's, needs a persistent store: the server refuses limits without one.

## Motivation

Today a Passerelle server has one secret key, and that key can collect payments, send payouts and refund. Nothing caps how much money can leave an account.

The risk is not the same everywhere:

- **Payments (collection)**: the customer approves with their PIN on their own phone. A runaway client can send too many requests, but it cannot empty an account.
- **Payouts and refunds**: the money leaves the merchant's account. A leaked key, a bug in a loop, or an AI agent talked into it by text it reads (prompt injection) can send money away until someone notices.

Payouts run today on MTN MoMo (with Disbursement); refunds exist in the API, and live connectors will add them. More and more payments will be started by AI agents rather than by apps. A guard that lives in the infrastructure holds whatever the agent was told, so it belongs in Passerelle, and it is cheaper to put in place before more connectors move money out.

## Design

### 1. Scopes

| Scope | Routes |
| --- | --- |
| `payments` | `POST /v1/payments`, `GET /v1/payments`, `GET /v1/payments/{id}`, `GET /v1/payments/{id}/transitions`, `POST /v1/payments/{id}/refresh` |
| `payouts` | the same five routes under `/v1/payouts` |
| `refunds` | `POST /v1/payments/{id}/refunds`, `GET /v1/payments/{id}/refunds`, `GET /v1/refunds`, `GET /v1/refunds/{id}`, `GET /v1/refunds/{id}/transitions`, `POST /v1/refunds/{id}/refresh` |
| any key | `GET /v1/operators` |
| `read` | every `GET` route of the three rows above |
| `payouts`, `refunds` or `read` | `GET /v1/limits` (what it shows: section 6) |
| no key | `/health`, `GET /v1/checkout/{id}`, unchanged |
| simulator routes (development only) | full key, except the approve and decline routes of the simulated checkout page, which stay public |

- **The scope is part of the route.** Every route the server registers, including routes added by other packages (`ApiOptions.routes`), declares its scopes: those of the table above, `public`, or `full` (full key only). `read` covers only the `GET` routes of that table; a route added by another package gets it only if it declares it. A route that declares none is `full`, and `public: true` stays public, so routes added by other packages keep working and stay closed to scoped keys. Paths match exactly, an extra segment answering 404 (merged separately in [#89](https://github.com/nativia-co/passerelle/pull/89)). A test checks that every route of `spec/openapi.yaml` is registered with the scope of this table.
- **Reads follow scopes.** A `payments` key cannot list payouts or refunds. A `refunds` key sees what a refund carries from its payment: phone number, reference, and what is left to refund.
- **`read` sees everything a full key reads on payments, payouts and refunds, and changes nothing**, for a dashboard, an accounting export or an agent's monitoring job. That includes customers' phone numbers, `metadata`, descriptions, references, `api_key_name`, and the account's figures in `GET /v1/limits`. It cannot call `POST …/refresh`. A leaked `read` key moves no money but exposes customer data (see Threats).
- **`POST …/refresh` counts as a write**: it calls the operator. It belongs to the scope of its resource.
- **Simulator routes** exist with `passerelle dev`, and with `passerelle start` only if `PASSERELLE_SIMULATOR=true`, which SECURITY.md rules out in production. They move simulated money only, and simulated transactions (`livemode: false`) do not count toward limits. A test checks that `start` registers none of them without that variable.
- **Refunds are a scope of their own**: a refund is bounded by a payment received before, a payout is not, and a support team can be allowed to refund without being able to send money to any number.

### 2. Declaring keys

**The full key.** `PASSERELLE_API_KEY` keeps working and keeps every scope: nothing changes for existing servers. `PASSERELLE_API_KEY_SHA256` declares the same key by its SHA-256 instead; setting both is an error. Its name is `default`.

**Scoped keys** are declared in `PASSERELLE_API_KEYS`, a JSON array, or in a file named by `PASSERELLE_API_KEYS_FILE` (easier with secret managers and Docker secrets). The configuration holds the SHA-256 of each key, never the key itself:

```json
[
  { "name": "shop-agent", "key_sha256": "9f2c…", "scopes": ["payments"] },
  { "name": "payout-agent", "key_sha256": "77d0…", "scopes": ["payouts"],
    "limits": { "XOF": { "per_24h": 50000, "per_transaction": 20000 } } },
  { "name": "support", "key_sha256": "4b1a…", "scopes": ["payments", "refunds"] }
]
```

- `passerelle keys new --name shop-agent --scopes payments` prints a new random key (`sk_live_` and 36 hexadecimal characters, shown once) and the line to paste.
- **The configuration is strict.** The server refuses to start on invalid JSON, an unknown field or scope, an empty `scopes`, a duplicate `name` or `key_sha256`, or a scoped key named `default`. A typo can stop the server; it never removes a protection.
- **A key declared by hash must have the generated format** (`sk_live_` and 36 hexadecimal characters), because a weak hand-made key cannot be detected from its hash: a presented key of another format is refused, even if its hash matches. An existing hand-made full key stays in `PASSERELLE_API_KEY`, in plain text, until it is replaced by a generated one.
- `name` is unique, appears in logs and on transactions, and is never secret.
- The server hashes the key it receives and compares it with every declared hash in constant time.
- Each key acts for the server's account (`acct_default`, [ADR 0015](../docs/adr/0015-account-everywhere.md)). When accounts become configurable, a key gets an `account_id` field.
- `passerelle start` needs at least one key. It warns at startup when a key that can move money out has no limit at all.

Keys live in the configuration, not in the database: there is no API or screen to manage them in this RFC (see Alternatives). Adding or revoking a key is a configuration change and a restart.

### 3. The key on every transaction

Payments, payouts and refunds get a new field, `api_key_name`: the name of the key that created them (`default` for the full key, `null` for transactions created before this change). It is in API responses and in webhooks, not in the public checkout view.


### 4. The spending limit

Declared per currency in `PASSERELLE_LIMITS`, amounts in the currency's minor unit, like every amount in the API (500000 is 500,000 FCFA; 200000 is 2,000.00 KES):

```json
{
  "XOF": { "per_24h": 500000, "per_transaction": 100000 },
  "KES": { "per_24h": 200000, "per_transaction": null }
}
```

- **What counts**: payouts and refunds, together. Payments do not count.
- **Per account**, and also **per scoped key** when the key declares `limits`, in the same format. A request must fit both.
- **Any 24 hours, sliding.** No more than `per_24h` can be held over any 24 hours. An amount is held for at most 24 hours from its reservation, less if it is released (section 5): the budget comes back gradually, not all at once at midnight. There is no time zone to set. The bound is on reservations, not on debits: the exact worst case is under Threats.
- **`per_transaction`** refuses any single payout or refund above it.
- **Both fields are required**, as a positive integer or an explicit `null` for "no limit". A currency the list leaves out is refused for payouts and refunds, for the account and for a key with `limits`. Without `PASSERELLE_LIMITS`, nothing is limited, as today. The server warns at startup for currencies of operators that support payouts or refunds and that the list leaves out.
- **A persistent store is required** for any limit, the account's or a key's. With the in-memory store, a restart would reset every limit, so the server refuses to start with limits and no persistent store (`PASSERELLE_DATABASE`, or `--db` for `passerelle dev`). With SQLite, run one server; with PostgreSQL, any number of servers sharing the database count together.
- **Changing a limit** takes effect at the next restart. Lowering it below what the last 24 hours already used refuses new requests and undoes nothing.

### 5. Reservations

On the same model as refunds, which are already reserved against their payment (`amount_refunded`) before the operator is called, with one row per reservation so that releasing twice is impossible and every amount used can be traced:

```text
spend_reservations (transaction_id PK, account_id, api_key_name, kind, currency, amount,
                    state, created_at, updated_at)
  kind: payout | refund        state: reserved -> committed | released,
                                released -> committed after a correction (see below)
  index (account_id, currency, created_at)
```

`transaction_id` is not a foreign key: a request refused before the operator is called leaves no transaction.

1. **Reserve**, before the operator is called, and for a refund before `amount_refunded` is adjusted. In one database transaction, holding a lock for the account and currency: read the time (on PostgreSQL `clock_timestamp()`, after the lock, never `now()`, which is the start of the transaction), add up, for the account and for the key, the reservations that are not released and are dated after that time minus 24 hours, with no upper end (a reservation dated later than that time, after the clock stepped back, still counts), and insert the new one only if both sums stay within their limits. Otherwise nothing is written. Two requests at once, even on two servers sharing one PostgreSQL database, can never both get past a limit.
2. **Release only when no money can have moved**: nothing was sent (the request was refused before the operator call), the operator refused it outright, or the operator reported a final `failed` or `expired`. The row goes from `reserved` to `released` and stops counting; a second release changes nothing.
   - *Refused outright* needs a signal connectors do not give today. `ConnectorError` gets an optional `refused` flag, set only where the operator's answer clearly says no. The engine already remembers that an earlier attempt may have been received, since [#90](https://github.com/nativia-co/passerelle/pull/90), so that a refusal on a retry is not taken for a no.
   - *A final status reported by the operator* counts only when Passerelle got it from the operator itself, with its own credentials (poll, refresh, lookup), but not when Passerelle concludes on its own, after a lost answer, that the operator never got the request. The engine marks that case. A status that comes through the API, such as an imported statement, never releases (see below).
3. **Everything else stays held for its 24 hours**: a 5xx, a timeout, an error without the `refused` flag, an `unconfirmed` transaction, a `failed` that Passerelle concluded on its own, a process that stopped midway. A 5xx can follow a transfer that went through, so it is not a no.
4. **Commit** when the transaction ends `succeeded`. It still leaves the window after 24 hours.
5. **Idempotency.** A retry with the same `Idempotency-Key` replays the first result and reserves nothing. A refused request is not stored under its key (errors never are), so the same request works again once enough budget is back.

**With reconciliation** ([RFC 0002](https://github.com/nativia-co/passerelle/pull/92), in discussion), a statement or a notification imported through the API, or a person resolving a case, can set a final status. Those come from whoever holds the key, not from the operator: a key could forge one to free its own budget. The rule is therefore one way: reconciliation can make the count stricter, never looser.

- A release is decided only where the engine applies a connector's answer (item 2), never from a transition's `source`: `refresh` and a person's correction both write `manual`.
- A correction to `succeeded` commits the reservation. If the amount had been released, it counts again from its original date and is never refused, since the money already left; new requests then see it. Changing a final status needs a person: RFC 0002 never does it automatically.
- A correction to `failed` or `expired` releases nothing: the amount stays held for the rest of its 24 hours.
- `commitCase` (RFC 0002) updates the reservation row inside its own database transaction, by the same rule, so that a crash cannot leave a corrected `succeeded` with its amount released.
- A correction made more than 24 hours after the reservation changes the state for the record and moves no budget.
- A statement row Passerelle has no transaction for (`missing_in_passerelle`) has no reservation to update. If it went through a key, its amount was held already, unless a wrong `refused` flag released it; then nothing counts it again.
- Reconciliation routes declare no scope here, so they are `full` until RFC 0002 settles its own (its open question 2), and `read` does not cover them. Any scope RFC 0002 picks moves money like `payouts`: a statement saying a payment succeeded makes it refundable, so a key with that scope and `refunds` is no longer bounded by payments actually received. It stays within the limits, since refunds reserve.

Each payout or refund adds up one account's last 24 hours on an index, under a lock per account and currency. The pull request that adds it comes with a benchmark. Rows older than 24 hours no longer count; they stay for audit.

### 6. Errors and `GET /v1/limits`

**Missing scope:**

```http
HTTP/1.1 403 Forbidden

{ "error": { "type": "permission_error", "required_scope": "refunds",
  "message": "The key \"shop-agent\" cannot create refunds: it needs the refunds scope." } }
```

**Over a limit.** `429 Too Many Requests` with `Retry-After` when waiting helps (the 24-hour limit); `400 Bad Request` when it cannot (`per_transaction`, or an amount above `per_24h` itself), like the other amounts Passerelle refuses. The fields an agent needs are structured, with the same names as the configuration:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 5400

{
  "error": {
    "type": "spending_limit_exceeded",
    "message": "This payout is over the account's XOF limit for 24 hours. Enough is back at 2026-12-22T08:30:00Z.",
    "param": "amount",
    "limit": { "applies_to": "account", "rule": "per_24h", "currency": "XOF",
      "value": 500000, "remaining": 30000, "available_at": "2026-12-22T08:30:00Z" }
  }
}
```

- `applies_to` is `account` or `key`; `rule` is `per_24h` or `per_transaction`; `value` is the configured amount. `available_at`, only with `429`, is when enough of the window frees up for this amount, and gives `Retry-After`.
- **What a key may see.** The account's `value` and `remaining` show how much left in total. They are given only to a key that may see every outflow: the full key, a key with both `payouts` and `refunds`, or a key with `read`. Other keys get the type, the rule, the currency, `available_at`, and the figures of their own key limit. A key could still estimate the account's remaining by trying amounts; it can only spend within it anyway.
- It is not `limit_exceeded`, which is already a failure code: the operator's own limit on the customer's wallet, such as MTN MoMo's `PAYER_LIMIT_REACHED`.
- **Every refusal is logged**, with the key's name, the route or the limit, and the currency, so that a key hitting its limit every day does not go unnoticed. The refusal webhook (section 7) tells the merchant sooner.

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

`used` is the same sum as the reservation check (section 5): the last 24 hours, with amounts in flight, `unconfirmed` ones and any dated after the current time. `remaining` is never below 0, even when an amount counted again after a correction takes `used` above the limit. `next_release_at` is when the oldest counted amount leaves the window, `null` if nothing counts.

### 7. The refusal webhook

When a known key is refused, by its scopes (`403 permission_error`) or by a limit (`spending_limit_exceeded`), Passerelle can tell the merchant at once. A refusal is often the first sign of a runaway loop or of an agent manipulated by prompt injection, and a log is read late.

- **Its own webhook, on its own URLs.** Every webhook today carries a transaction in `data`. The Python, Java and PHP clients (so Laravel too) throw on an event that does not, and the TypeScript client would hand it over typed as a transaction. So refusals go only to the URLs in `PASSERELLE_REFUSAL_WEBHOOK_URLS` (comma-separated, like `PASSERELLE_WEBHOOK_URLS`), signed the same way with `PASSERELLE_WEBHOOK_SECRET`. Without that variable nothing is sent. The server refuses to start with refusal URLs and no secret, or with the same URL in both lists (compared after normalizing). `passerelle dev` reads the same variable, signs with its own webhook secret, and checks the URLs against `--forward-to`.
- **Its own schema**, a second webhook in `spec/openapi.yaml`. It carries what the log line carries and no customer data:

```json
{
  "id": "evt_…",
  "object": "key_refusal",
  "created_at": "2026-12-21T10:00:00Z",
  "account_id": "acct_default",
  "api_key_name": "payout-agent",
  "reason": "spending_limit_exceeded",
  "route": "POST /v1/payouts",
  "required_scope": null,
  "limit": { "applies_to": "key", "rule": "per_24h", "currency": "XOF" }
}
```

- `route` is the method and the path template of the spec (`POST /v1/payments/{id}/refunds`), never the real path. The same secret signs both webhooks, so the new client functions check `object`, and new versions of the existing ones refuse an `object` other than `event`.

- **About once per key and per cause per hour, on each server.** The cause is the `reason` with the `required_scope`, or with the limit's `applies_to`, `rule` and `currency`, so that one cause does not hide another. The first refusal of a cause is sent at once; the next ones within the hour are only logged. The count is kept in memory, so several servers, or a restart, can send a few more.
- **Delivery** goes through the same dispatcher as the other webhooks: retried with growing delays for a little over an hour, in memory, with the same `id` on redelivery.
- **Only known keys.** A missing or unknown key (`401`) sends nothing: it has no name, and anyone on the network can cause it.

### 8. Inside Passerelle

- `Store` gets `reserveSpend(reservation, limits)` (atomic, refuses over a limit) and `settleSpend(transactionId, 'committed' | 'released')` (idempotent), in the SQLite store (with a schema migration) and the PostgreSQL store, plus the memory store for tests. On PostgreSQL the reservation runs in its own transaction on a dedicated connection. The store contract suite tests concurrent reservations, a double release, an amount leaving the window, and a reservation dated after the current time, the stores taking an optional clock for those tests.
- The engine reserves in `initiate` (payouts) and `initiateRefund`, and settles from `apply` according to section 5.
- `ApiError` carries extra fields (`required_scope`, `limit`) and headers (`Retry-After`), and the error path keeps them. `ApiErrorType` gets `permission_error` and `spending_limit_exceeded`; the spec's `Error` schema gets both fields.
- `ConnectorError` gets the optional `refused` flag, set by each connector where the operator's answer allows it (section 5).
- A correction to `succeeded` takes a reservation from `released` back to `committed`, in `commitCase`'s own transaction; whichever of this RFC and RFC 0002 lands second adds it.
- Refusals do not go through `PasserelleEvent` or `EventPublisher`: both are exported, their `data` is a transaction, and outside adapters implement them. The server sends refusals with a `WebhookDispatcher` of their own, made able to send any signed body.
- Routes declare their scope, `full` by default (section 1).

## Emergencies

- **A key leaked:** remove its line and restart. Its transactions carry its name, to find what it did.
- **A limit too low for a legitimate payout or refund:** raise it and restart. The payout stays held for 24 hours: lowering the limit again before then refuses every payout and refund that no longer fits, possibly all of them.
- **A clock that jumped forward, then back:** reservations dated in the future keep counting until 24 hours after their date. That is the safe side, but it can block payouts and refunds: raise the limit and restart until they leave the window.
- **An `unconfirmed` amount:** `POST …/refresh` asks the operator again, and the `*.unconfirmed` webhook is the alert. The amount leaves the window after 24 hours in any case.

## Compatibility

Additions only, within `/v1` ([ADR 0012](../docs/adr/0012-versioning-and-stability.md)): two error types with two optional fields and `Retry-After`, one route, one field on transactions, one new webhook with its own schema, five environment variables, one CLI command, and an optional `refused` flag on `ConnectorError`. Webhook schemas are public API, and a new one is an addition; the existing webhook URLs receive nothing new. The `Connector` contract is public; a connector that does not set the flag keeps its amounts held, the safe side. A server that sets none of the new variables behaves as today; exact path matching was merged separately, in #89.

- **Client SDKs** already keep an error type they do not know as text. Older Java clients report a `403` as "the secret key was refused" and a `429` as "the server failed", marked retryable; they retry it only if the merchant chose a retry policy (none by default), without reading `Retry-After`. New versions of every client add both error types and `api_key_name`, expose `Retry-After`, and get a function to verify and read a refusal webhook; the Laravel package gets a route for it.
- **Mobile SDKs** call only `GET /v1/checkout/{id}`, which stays public and unchanged.

## Threats

**Covered:**

- A scoped key that leaked: it can do only what its scopes allow, within its own limit and the account's.
- The full key that leaked: the account's limits cap what can be held over any 24 hours.
- An agent manipulated by prompt injection: same as its key.
- A key that imports a forged statement or notification, or resolves cases: it cannot free spending budget (section 5).

**Worst case.** In each currency where the account has a `per_24h` limit, if the limits have not changed in the last 24 hours and every server sharing the database has the same ones, the reservations over any 24 hours stay within it, measured on the clock that dates the reservations, except an amount counted again after a correction (section 5), which is never refused; for a key with its own limit, within the lower of the two. Key limits can add up to more than the account's; the account's limit is the ceiling. Where the account has no limit, only key limits apply, and keys without their own limit, the full key included, have none.

The bound is on reservations. Money leaves when the operator settles: if it settles up to a delay δ after the reservation, the debits over a 24-hour window can exceed `per_24h` by what was reserved in the δ before it. This also assumes releases are right: an amount is released only on a final `failed` or `expired` that Passerelle got from the operator itself, or on a connector's `refused` flag. If one was wrong, the debits can exceed `per_24h` by that amount. A person who corrects it to `succeeded` within 24 hours counts it again; a wrong `refused` leaves no transaction, so reconciliation cannot count it.

**Not covered:**

- Someone who can read or change the server's configuration, its database, or its process. The configuration holds hashes, not usable Passerelle keys, but the same environment usually holds the operator credentials.
- Someone who holds the operator credentials: they can call the operator directly, without Passerelle.
- In both cases a limit inside Passerelle does not help; only a limit held outside the server can. The documentation will say so.
- A `read` key that leaked: it moves no money, but exposes customers' phone numbers, `metadata` and the account's figures. A read scope that hides personal data can come later.
- A `payments` key that starts collections to any number: no money leaves, but it can annoy people and cost fees. Rate limiting is a separate topic.
- Payouts to a single number controlled by an attacker, within the limit: see Later.
- If RFC 0002 gives reconciliation its own scope, a key with it and `refunds` can make an unpaid payment refundable with a forged statement, within the limits (section 5).
- A key that guesses another key's `Idempotency-Key` can make that request fail with `409`. Idempotency keys stay unique per account (ADR 0015); random ones avoid it.
- `GET /v1/checkout/{id}` also answers for payouts and refunds, without a key, with the same public view. Limiting it to payments is a separate fix.

The development dashboard keeps using the full development key, and stays development only.

## Alternatives

- **Keys in the database, with an API and a dashboard screen to manage them.** More convenient, but the API to manage keys needs its own authentication and roles first. The configuration is enough to start; the hashed format moves to a table with an `account_id` added.
- **A calendar day** (one total per day, back at midnight in a time zone set per currency), proposed in revision 1. The budget comes back at a fixed time, but up to twice the limit can leave over 24 hours around midnight (three times across a day shortened by a clock change), and every currency needs a time zone.
- **A leaky bucket** (one level per account and currency, draining at `per_24h` over 24 hours), suggested in review. Smooth, with one row to update, but it also lets nearly twice the limit leave within 24 hours: spend the whole limit at once, then spend again as the bucket drains. Giving back a failed amount to a level that has partly drained is also ambiguous.
- **Separate limits for payouts and refunds.** One shared limit is simpler to set; the `kind` column lets sub-limits come later without a migration.
- **Idempotency keys per API key**, considered in review. One key could no longer block another's requests, but the same payout retried under another key, renamed or replaced mid-retry, would be paid twice. They stay per account.
- **Rate limiting** (requests per second). It protects the server, not the money.

## Later

Each of these can be added without breaking anything:

- **Next:** an allowlist of recipients (numbers or prefixes) per key. The limit says how much can leave; the allowlist says where, which matters most against prompt injection. It was suggested in review, with Tempo's [TIP-1011](https://docs.tempo.xyz/docs/protocol/tips/tip-1011) as a precedent, and gets its own RFC.
- A limit per recipient, a maximum number of payouts per hour.
- A read scope that hides personal data, or one read scope per resource (`payouts:read`…).
- `not_before` and `expires_at` per key, and reloading keys without a restart.
- Sub-limits per kind (payouts, refunds).

## Open questions

None left: the three of revision 2 are answered under History.

## Rollout

1. This RFC: comments until the date above, then a decision recorded here.
2. One pull request for scoped keys: the four scopes, routes that declare their scope (`full` by default) and the test against the spec, `PASSERELLE_API_KEYS`, `PASSERELLE_API_KEYS_FILE`, `PASSERELLE_API_KEY_SHA256`, the strict configuration, `api_key_name`, `passerelle keys new`, the test that simulator routes are absent without `PASSERELLE_SIMULATOR`, docs.
3. One pull request for limits: the store methods and the contract suite, the engine with the `refused` flag, `GET /v1/limits`, the error fields and `Retry-After`, startup checks and warnings, the refusal log, a benchmark, docs that say what a limit inside the server does not cover.
4. One pull request for the refusal webhook: `PASSERELLE_REFUSAL_WEBHOOK_URLS`, the second webhook in the spec, the count per hour, a function in every client and the Laravel route, docs.
5. Client SDK updates for the new error types, `api_key_name` and `Retry-After`, then release 0.6.0.

## History

- **Revision 1** (2026-12-19, b3192dc): first proposal.
- **Revision 2** (2026-12-21), written during the review in [#87](https://github.com/nativia-co/passerelle/pull/87) by @Sympol and a security review of the design against the code by the maintainers, in the commits after b3192dc:
  - the limit counts over any 24 hours, sliding, instead of a calendar day, so open question 2 (the default time zone) no longer applies;
  - an `unconfirmed` amount is held for 24 hours, then freed whatever happens; revision 1 held it until the operator settled it (open question 3);
  - one row per reservation, released only when no money can have moved; a 5xx, a timeout or an error without the new `refused` flag stays held;
  - limits per scoped key, and any limit refused without a persistent store;
  - a strict configuration, with an explicit `null` for "no limit";
  - routes declare their scope, `full` by default;
  - `api_key_name` on every transaction (open question 1);
  - structured errors (`required_scope`, `limit`), `429` with `Retry-After`, no total outflow shown to keys that may not see it, refusals logged;
  - the Security section becomes Threats, with what is not covered, and an Emergencies section is added;
  - open questions 4 and 5 are settled as proposed: three scopes, and one limit shared by payouts and refunds, sub-limits later.
- **Revision 3** (2026-12-21), after the answers of @lamaz-dev and @Sympol to the open questions in #87, checked against the code by the maintainers:
  - a `read` scope in the first version (open question 1); a read scope without personal data, or one per resource, later;
  - no sub-limits for now (open question 2);
  - a refusal webhook on its own URLs and with its own schema, about once per key and per cause per hour on each server (open question 3);
  - the worst case under Threats, with its conditions, and the difference between reservations and debits;
  - reservations dated after the current time count, so that a clock stepping back cannot let more through;
  - the allowlist named as the next addition, and what a limit inside the server cannot cover said in the docs;
  - how reservations follow reconciliation, after RFC 0002 was opened in #92: a statement, a notification or a person can count an amount again, never free one, and a release is decided only from a connector's answer or when nothing was sent;
  - exact paths (#89) and `maybeReceived` kept across retries (#90) were merged separately.
