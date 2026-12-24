# RFC 0002: Reconciliation of transactions with operator statements

**Status:** in discussion · **Revised:** 2026-12-24, after the reviews in [#92](https://github.com/nativia-co/passerelle/pull/92): polling model, final-status boundary, connector identity mapping, statement revisions, retention, duplicate rows and late notifications · **Discussed in:** [#88](https://github.com/nativia-co/passerelle/pull/88) · **Reference implementation:** [#88](https://github.com/nativia-co/passerelle/pull/88) · **Comments until:** 2027-01-04

## Summary

Passerelle follows a transaction by asking the operator about it at its delay and, once it is
`unconfirmed`, for a bounded window; `refresh` can still ask the operator later, by hand. There
is no route through which an operator pushes a callback. A status query cannot cover a
transaction that has no `operator_reference` on a connector without `findByRequestId`, an
operator whose status never reaches a final answer, money Passerelle never asked for, or an
amount that differs from its own record. The operator's official statement is the missing
source of truth for those cases, and the only one that shows a refund on one side only.

This RFC proposes an optional reconciliation feature:

1. **Import and match.** Import an official statement from an operator, normalize its rows, and
   compare them with the account's transactions and the operator notifications already received.
2. **Repair only what is proved; queue the rest.** Apply a final status from the statement to an
   `unconfirmed` transaction only when the statement carries an explicit identifier proof for
   that exact transaction. Every other difference becomes a case for a person.
3. **Make each run accountable.** Record the decision and its proof in an append-only audit,
   seal each run's report with a SHA-256 digest that anyone can recompute, and let a scheduler
   run the process periodically with leases and retries.

A statement is only as trustworthy as the key that imported it. The API authenticates the
bearer key, not the operator behind the file: the proof tiers establish that a row points to a
transaction, not who wrote the row. A key allowed to import statements is therefore a
money-moving key, like one allowed to send payouts (Security). This RFC also adopts the rule of
RFC 0001 rev 3: a statement, a notification or a resolution can make an amount count again,
never free one.

All new records belong to an account (`account_id`). The proposal is additive: it changes no
existing route, payload or webhook. It is **off by default** and is not part of the generated
SDKs while it is evaluated.

Out of scope: creating a payment, payout or refund from a statement; changing a transaction
between two final statuses (a later RFC may add corrections with their own event); requiring
connectors to implement reconciliation; changing how a connector reports a success for another
amount or currency than the one asked (RFC 0003); and enabling the feature for servers that do
not ask for it.

## Motivation

Passerelle asks the operator about a transaction while it is pending and while it is
`unconfirmed`; after that a person can still call `refresh`. Polling therefore does not stop
for good. But a status query only works when the connector has a reference it can query and the
operator's answer is available and final. When the reference is missing, the connector cannot
look it up by request id, the operator never settles a status, or the amount differs, polling
cannot find or explain it. Money the operator received without Passerelle being asked is
invisible to a query. An official statement, which the operator already produces, is the missing
source of truth.

Today a merchant who wants to use it copies files into a spreadsheet and compares them by hand.
That is slow, unrepeatable, and leaves no audit trail. Automating it naively is worse: a wrong
match would change a payment, deliver an order or cancel a refund based on a coincidence of
amount and phone number.

The feature therefore needs three properties:

- **safe automatic repair** — only on an explicit identifier from the operator's own statement,
  never on a contextual or fuzzy guess;
- **a human queue for everything else** — evidence, severity, acknowledgement, resolution with a
  reason, and a record of who decided what;
- **reproducible execution** — idempotent imports, crash-safe runs, concurrent processes that do
  not work twice, and reports whose integrity can be checked later.

The maintainers asked for this RFC before code review (see the discussion in #88 and the RFC
process being introduced by #87). The reference implementation lives in PR #88. The two ADRs
that describe it (0017 for the decisions, 0018 for the package boundary) are kept with that PR
and wait for the outcome of this RFC.

## Design

### 1. Records

The core gains a reconciliation domain: records with their own identifiers and `account_id`,
and a `ReconciliationStore` port implemented by the memory, SQLite and PostgreSQL stores.

| Record | What it holds |
| --- | --- |
| statement | An imported operator statement: operator, product, period, format, SHA-256 of the normalized content, line count. |
| entry | One normalized row: amount in ISO 4217 minor units, currency, date, status, references, original row. |
| notification | A normalized operator notification, deduplicated on `event_id` or a fingerprint of its fields. |
| run | One execution: period, statements, status, attempts, lease, statistics, report. |
| match | A transaction-to-entry match with its tier, score, evidence and `proof` flag. |
| case | One discrepancy: type, severity, state, the transaction and/or entry, observed values, resolution. |
| report | A sealed snapshot of a run: matches, cases, statements, audit, summary and digest. |
| audit | Append-only log of every decision, including automatic resolutions. |

A case is unique for an account by its deterministic dedupe key (type + transaction/entry/
notification). `occurrences` and `last_seen_at` grow across runs. A dismissed case stays
dismissed; a resolved case is reopened if the same difference is seen again. States are `open`,
`in_review`, `resolved` and `dismissed`; critical or high `open`/`in_review` cases are the
alerts returned by `GET /v1/reconciliation/alerts`.

### 2. Statement formats and normalization

A format is required on import; the server never guesses it. The original row is always kept.
The reference implementation currently falls back to inference when `format` is absent; that
must become a 400 before acceptance. It ships these adapters:

| Format | Source | Notes |
| --- | --- | --- |
| `mtn_momo_csv` | MTN MoMo CSV | `;` or `,`, `Financial Transaction ID`, `External ID`, amounts like `15,000`, statuses like `SUCCESSFUL` |
| `orange_money_csv` | Orange Money CSV | French headers, `DD/MM/YYYY HH:mm` dates, amounts like `7 500,00`, statuses like `RÉUSSI` |
| `wave_json` | Wave JSON | array or `{ transactions: [...] }`, `client_reference`, `counterparty_phone` |
| `mpesa_csv` | M-Pesa CSV | `Receipt Number`, KES by default (two decimals: `1500.00` → `150000`) |
| `generic_csv` | Generic CSV | flexible headers, detected delimiter, quoted fields |
| `generic_json` | Generic JSON | array or `entries`/`transactions`/`records`/`data`, `amount_minor` accepted |
| `normalized_json` | Normalized entries | sent as `entries`; no parsing |

Statement amounts are in major units, as on the operator file, and are converted to the
currency's minor unit without floating point. A precision the currency cannot represent is
refused. Dates without an offset are read in the supplied `timezone` (UTC by default).

An invalid row fails the whole import with a 400 naming the line and the field; no partial
import is kept. Importing the same content (same operator, product, period and normalized
rows) returns the existing statement: it is deduplicated by the SHA-256 of the normalized
content. A statement may contain zero rows, which is useful to detect internal transactions
absent from the statement.

A normalized notification can be recorded through the API. It is deduplicated per account. It
is corroborating evidence: a notification that contradicts the statement creates a
`notification_conflict` case and blocks automatic resolution; a notification with no
counterpart creates `unmatched_notification`. A notification may arrive after the run that
would have used it: recording one changes the scheduler's notification watermark and wakes a
pass for its operator and product (section 8), so a late conflict is seen.

#### Statement revisions and product

A statement is scoped to one account, one operator and one product. MTN collections and
disbursements are separate products; a connector with one product uses `default`. Runs, matches
and cases never mix products.

The SHA-256 identifies a snapshot, not a revision: a corrected re-export is a new statement. An
import may name the statement or statements it replaces in `supersedes`; the superseded
statement stays readable for audit but is excluded from future runs. An import whose period
overlaps a different statement of the same product without naming it in `supersedes` is
rejected rather than silently merged, so a row cannot arrive twice through two files and open
two cases.

Case keys use the discrepancy (type, transaction, normalised identifier), not statement or
entry ids. After a supersession, a later run that no longer finds an open case closes it with a
`case.obsolete` audit event naming the superseding statement; seeing the same difference again
reopens it. This is a change to the reference implementation, whose scheduler currently merges
all overlapping statements.

### 3. Matching and proof

The matcher is a pure function, testable without a database. References are normalized (NFKC,
uppercase, spaces and punctuation removed), so `op-9001`, `OP 9001` and `OP_9001` match.

#### Connector identity mapping

A value is evidence only when the statement column and the internal field hold the same
identifier. Column names do not establish that. The MTN sample statement prints a `Financial
Transaction ID`, while the connector stores the `X-Reference-Id` UUID as `operator_reference`;
the M-Pesa sample prints a `Receipt Number`, while the connector stores the `CheckoutRequestID`.
Those are different identifiers, and comparing them must not create an identifier conflict.

A statement entry keeps the operator's own financial id separately as
`operator_transaction_id`; it is never compared with `operator_reference`. Before a format may
produce an automatic proof, its connector has a row in this table backed by a fixture made from
a real export, with customer data removed, that shows where each value comes from:

| Connector | stored `operator_reference` | statement column mapping to it | statement `operator_transaction_id` | other reference |
| --- | --- | --- | --- | --- |
| MTN MoMo | `X-Reference-Id` UUID | none in the sample; verify against a real export | `Financial Transaction ID` | the sample puts a merchant reference in `External ID`, where the connector sends the Passerelle id; verify |
| M-Pesa | `CheckoutRequestID` | none in the sample; verify against a real export | `Receipt Number` | `AccountReference` is cut to 12 characters, so it cannot carry a Passerelle id |
| Orange Money, Orange Money Senegal, Wave, Flutterwave | verify | verify | verify | verify |

The sample formats are not the mapping contract. The column names above are evidence from the
samples and must be confirmed before an adapter is accepted. Until a mapping rests on a real
export, an import of that format may create cases, but its matches carry `proof: false` and
never resolve automatically.

| Tier | Example | Identifying proof? |
| --- | --- | --- |
| `exact` | same `operator_reference`, through the connector mapping | yes |
| `normalized` | those references equal after normalization | yes |
| `reference` | same merchant reference, Passerelle id, or refund reference to its payment | only an exact, untruncated Passerelle id in the statement; the other two are clues |
| `contextual` | amount + currency + last 8 phone digits + date within tolerance, without reference | **no** |
| `fuzzy` | a typo in a long reference (similarity ≥ 92 %) | **no** |

`proof: true` means the official statement line carries an explicit identifier that designates
the transaction through a mapping verified for its connector: an identical or normalized
`operator_reference`, or the exact Passerelle transaction id. A merchant reference is not proof
on its own: `reference` is free text, a refund inherits its payment's reference, and references
are not unique per account. It could only become proof if a future change makes references
unique. Cross references (statement `reference` against internal `operator_reference`, or the
reverse) and a refund's `payment_reference` link are clues too: they never trigger an automatic
change.

The 0–1 score adds corroboration (equal amount and currency, date in tolerance, phone). Two
candidates less than 0.02 apart produce `ambiguous_match`; the engine does not choose. Equal
`operator_reference` values duplicated in a statement produce `duplicate_statement_entry`, but
so do two rows that designate the same transaction at a proof tier through an exact Passerelle
id, or through one of each form. Only the first row is matched; a differing status, amount,
currency or date makes the case `high` and forbids automatic resolution. The date tolerance is
24 hours by default; a larger gap creates a
`date_mismatch` (`low`) without blocking a status correction that has an identifying proof.

### 4. What changes automatically, and what waits

An **`unconfirmed`** transaction may move to the **final** status observed in the statement
(`succeeded`, `failed` or `expired`) only when all of these hold:

- the statement row carries an identifying proof (`proof: true`) for this transaction;
- the amount and currency are identical, the match is unambiguous, and there is no conflict;
- the statement row has a final status;
- there is no conflicting duplicate and no contradicting notification.
- for a refund, the final status is `succeeded`.
- the transaction carries no reported amount or currency difference (RFC 0003).

A `pending` transaction is still being followed by the poller; a difference on it is a case
and waits for the normal operator answer or a person.

The reference implementation currently auto-resolves `pending` transactions too and treats an
equal normalized merchant reference as proof. Both must change before acceptance.

A `contextual` or `fuzzy` match, a cross reference, a refund link, or anything inferred from
amount, phone and date **never** changes a payment, even with a high score. The case stays open
with `automatic_resolution_blocked_reason: "no_reliable_operator_proof"`, raises an alert and
waits for a person. The proof (tier, score, evidence, statement line) is kept in the match and
in the `case.auto_resolved` audit event. The transition has `source: "reconciliation"` and
publishes the same final event as any other status change.

A status Passerelle already holds as final is never changed, by a statement or by this feature:
a statement that contradicts it (internal `succeeded` against operator `failed`, for example)
opens a case. A person records the decision in the case and the merchant settles it outside
Passerelle. A second final event would break the one-final-event contract (ADR 0014); a later
RFC may add explicit corrections with a distinct event and event version (ADR 0016). The manual
`apply: "operator_status"` path applies only to an `unconfirmed` transaction; the manual
resolution endpoint offers no final-to-final change.

An operator can also report a success for a different amount or currency than Passerelle
asked. That is an `amount_mismatch` or `currency_mismatch` case. This RFC neither rewrites the
amount nor changes a final status to match; the connector-level answer that reported such a
payment as `failed` is RFC 0003. While that reported difference exists, neither automatic
resolution nor `apply: "operator_status"` may make the transaction final (RFC 0003).

Automatic corrections also cover a refund that is `unconfirmed` internally while the statement
says `succeeded`; the same proof and ambiguity rules apply. A statement that marks an
`unconfirmed` refund `failed` or `expired` is different: applying it would release the amount
held in `amount_refunded`, letting a new refund be attempted while the operator may still
settle the first one. It therefore becomes a case for a person, never an automatic correction.
This is a change to the reference implementation, which currently allows that automatic move
too.

The same restriction applies to a manual resolution: `apply: "operator_status"` must not move
an open refund to `failed` or `expired`, because that would also release the amount held in
`amount_refunded`. A person can close the case with `apply: "none"`, leaving the status, or wait
for the operator's own status through the normal refresh or polling path. Only an operator's
own final status, handled by the normal lifecycle, releases `amount_refunded`. Reconciliation —
automatic or manual — never does. The reference implementation currently applies the manual
correction and lowers `amount_refunded`; this must change before acceptance.

The automatic step can be turned off inside an enabled deployment:
`PASSERELLE_RECONCILIATION_AUTO_RESOLVE=false` (proposed; the engine already has an
`autoResolve` option) leaves import, matching, cases and reports working while every status
change waits for a person. The deployment setting is a ceiling, not a default: a run request
may send `auto_resolve: false` to be stricter for that run, but `auto_resolve: true` never turns
automation on when the server set it to false. The effective policy requires both the server
setting and the request's choice to allow it. The reference implementation currently spreads
the run request into the engine and lets `auto_resolve: true` override the setting; this is a
defect to fix before acceptance.

We weighed refusing a refund on a payment whose `succeeded` comes from automatic reconciliation.
We do not propose that guard: the feature exists to recover these payments, and the controls
are the money-moving `reconciliation` scope, RFC 0001's spending limits and the optional
`PASSERELLE_RECONCILIATION_AUTO_RESOLVE=false`. We do not rely on an operator refusing to refund
a payment it never completed. Whether to add a stricter guard is still open (question 6).

Discrepancy types and default severities:

| Type | Meaning | Default severity |
| --- | --- | --- |
| `missing_in_passerelle` | statement has a transaction Passerelle does not know | critical if success, medium if pending, low if failed |
| `missing_in_statement` | internal transaction of the period absent from the statement | high if success, medium if open |
| `amount_mismatch` | amounts differ | high |
| `currency_mismatch` | currencies differ | critical |
| `date_mismatch` | date gap beyond tolerance | low |
| `status_mismatch` | contradictory statuses | critical when a success contradicts a failure/expiry, else high |
| `refund_not_processed` | refund open in Passerelle, `succeeded` in the statement | high; auto-resolved when safe |
| `refund_not_recorded` | refund in the statement with no Passerelle refund | critical if success |
| `refund_missing_from_statement` | successful internal refund absent from the statement | high |
| `notification_conflict` | notification contradicts statement or transaction | high |
| `unmatched_notification` | notification without statement or transaction | high |
| `duplicate_statement_entry` | same operator reference more than once | medium, high if values contradict |
| `ambiguous_match` | several equally plausible candidates | high |

A case is acknowledged, resolved or dismissed through the API. Dismissal requires a reason.
Every action increments `revision`; concurrent actions fail with 409, not with a silent
overwrite. A run is idempotent: a run is reserved by its dedupe key, a case is updated through
its key, an import is deduplicated by its fingerprint.

### 5. API surface

Every route is under `/v1/reconciliation`, uses the same bearer key as the rest of the API, and
is limited to the key's account.

| Method | Path under `/v1/reconciliation` | Purpose |
| --- | --- | --- |
| `GET` | `/formats` | list the statement formats |
| `POST`, `GET` | `/statements` | import (idempotent), list |
| `GET` | `/statements/{id}` | read a statement and its entries |
| `POST`, `GET` | `/notifications` | record a normalized notification, list |
| `POST`, `GET` | `/runs` | start a reconciliation, list runs |
| `GET` | `/runs/{id}` | read a run |
| `GET` | `/runs/{id}/cases`, `/runs/{id}/matches`, `/runs/{id}/audit` | details of a run |
| `GET` | `/reports`, `/reports/{id}`, `/reports/{id}/verify` | list, read, verify a report |
| `GET` | `/cases`, `/cases/{id}`, `/cases/{id}/audit` | read cases and their audit |
| `POST` | `/cases/{id}/acknowledge`, `/cases/{id}/resolve`, `/cases/{id}/dismiss` | move a case forward |
| `GET` | `/alerts` | critical/high open or in-review cases |

`POST /v1/reconciliation/runs` takes an operator, a product, a period and optionally
`statement_ids`; it selects overlapping statements for that product, returns
`{ run, report, claimed }`, and fails with 400 before creating anything if no statement covers
the period.

**Why its own contract.** The other clients are generated from `spec/openapi.yaml` (ADR 0011).
Adding these routes there now would generate methods in every SDK for an API that has not been
accepted. The new contract is `spec/reconciliation.openapi.yaml`; it is reviewed on its own.
If the RFC is accepted, the routes can later be folded into the main contract and generated
clients, or the separate file can remain if that proves simpler. Until then this feature adds
no method to any SDK, including the Java client.

### 6. Optional, and off by default

This is the part of the design the prototype does not yet match. In PR #88, the CLI builds the
engine in both `passerelle dev` and `passerelle start`, the scheduler runs unless
`PASSERELLE_RECONCILIATION_DISABLED=true`, the API routes answer 404 only when no engine is
handed to the server, and the shipped stores create the reconciliation tables unconditionally.

The RFC proposes to make the feature opt-in:

- a server that has not enabled reconciliation behaves as it does today: no `/v1/reconciliation`
  route, no `/reconciliation` console, no scheduler, no reconciliation table created by its
  stores, and no reconciliation package loaded;
- one switch, `PASSERELLE_RECONCILIATION=true`, turns on the API, the console, the scheduler and
  the schema migration (the exact name is open to discussion). The existing
  `PASSERELLE_RECONCILIATION_INTERVAL_MS`, `PASSERELLE_RECONCILIATION_LOOKBACK_DAYS` and
  `PASSERELLE_RECONCILIATION_MAX_ATTEMPTS` settings then tune it;
- `PASSERELLE_RECONCILIATION_DISABLED` from the prototype is replaced by this switch, not kept
  next to it;
- stores that do not use reconciliation, including third-party stores, are not required to
  implement the new port until they enable it.

Two other changes in #88 reach beyond the feature and must not survive acceptance. It raises
`MAX_BODY` from 100 KiB to 4 MiB for every API route; the larger allowance must apply only to
statement import. Its console asks for the full account key and keeps it in `sessionStorage`;
this is a development-only page, but the documentation must say so, and it should accept a
reconciliation-scoped key when RFC 0001 exists.

How the stores skip the schema when the switch is off is an implementation choice: conditional
migrations, a separate migration step, or an extension loaded at startup. It does not change
the requirement that an unused server must not pay for the feature.

### 7. Atomicity, audit and reports

- **A resolution is one atomic step.** `ReconciliationStore.commitCase` compares the case
  revision and the transaction status, then writes the case, the transaction, its transition,
  the optional refund-cache adjustment and the audit event in one SQLite/PostgreSQL transaction
  (or one step in the memory adapter). A crash cannot leave a resolved case without its fix; a
  lost race changes nothing and the case stays open.
- **The audit is append-only.** SQLite and PostgreSQL triggers refuse `UPDATE` and `DELETE` on
  the reconciliation audit table, as the transaction transition log already does (ADR 0014).
  Actions carry an actor (`api`, `dashboard`, a scheduler or a reviewer) and their details.
- **A report is a sealed snapshot.** A run stores its report with the statements and their
  SHA-256, matches, the cases as they stood at the end of the run, the audit trail and a summary.
  `integrity.digest` is the SHA-256 of the canonical JSON of the report with `integrity.digest`
  set to the empty string, under `canonicalization: "sorted-json-v1"`.
  `verifyReconciliationReport` recomputes it
  without a database. Later manual actions do not change the snapshot.

The `sorted-json-v1` label only says that keys are sorted recursively; it does not fix number
and string encoding. The spec must cite or implement a standard canonical JSON, such as RFC
8785, so a verifier in another language gets the same bytes.

The digest is an integrity check, not an authentication mechanism: someone who can rewrite the
report can recompute its digest. To make a report hold against an untrusted database
administrator, a merchant must copy the digest (or the whole report) somewhere they trust, or a
later version must sign reports. This RFC proposes to state the limit and not to claim more.

#### Retention

For the first version, the proposed default is **13 months** (a year and a month of grace) for
statements (entries and raw rows), notifications, cases, reports and audit, configurable by
deployment. The digest covers the stored data, including raw rows and phone numbers, so the RFC
does not offer in-place
redaction: deleting a statement removes its entries and raw rows together, and its digest can
no longer be recomputed from the database. Reports remain self-contained and verifiable. A
deployment that needs shorter retention must choose it with the format, before acceptance,
rather than redacting afterwards. The default period is open to comment.

### 8. Periodic runs and recovery

`ReconciliationScheduler` runs in `passerelle dev` and `passerelle start` when the feature is
enabled. For each `{ account, operator, product }` target it selects statements whose period
overlaps the last `lookback_days` (31 by default), hashes the set of statement ids together with
a notification watermark (the latest received notification and a count) into a dedupe key
`scheduled:<operator>:<product>:<hash>`, and calls `reconcile()` with `max_attempts`, a lease
(`lease_ms`) and `trigger: "scheduled"`. The same statement set and notification watermark
produce one run across processes; a new statement or notification changes the key and starts a
new run. Ingesting a notification also wakes a pass for that target. Failed runs are retried
after a delay, runs whose lease expired are taken over, and the number of attempts is bounded.
All decisions are persisted and deduplicated, so a resumed run replaces its matches, updates
the same cases, and changes a transaction at most once through compare-and-set.

The 20 000-line, 4 MiB, 24-hour and 31-day limits are targets, not measurements. The matcher is
synchronous and, for a row with no direct candidate, compares its reference with every
transaction of that account and kind. The run lease is five minutes and is not renewed. At the
stated limit a run can therefore exceed its lease, letting another worker take it over while
the first still works, and can block the API event loop. Before acceptance: benchmark the
limits on a large account; renew the lease or enforce a smaller bound; and move large matches
out of the request path. `listTransactionsForReconciliation` remains the single query to
optimize when volumes grow. Real operator formats vary by country and change over time: each
new export is an adapter with a fixture test, owned with the connector it belongs to.

## Compatibility

- No existing route, request or response changes. Automatic resolution of an unconfirmed
  transaction publishes the same final event as any other status change, with
  `source: "reconciliation"`, a value the transition contract already allows. Each transaction
  still receives at most one final event.
- The API is in a separate contract (`spec/reconciliation.openapi.yaml`); generated clients and
  the Java SDK do not change while the proposal is evaluated.
- New tables and a new `ReconciliationStore` port are additive. With the opt-in switch above,
  a server that does not enable reconciliation creates no table and does not implement the port.
  Third-party stores must implement it to use the feature.
- Node.js 22 or newer stays the supported runtime, as for the rest of the repository.
- Final-to-final corrections are not part of this proposal. ADR 0014's one-final-event
  guarantee and the existing webhook consumers therefore do not change. A merchant whose
  operator reports a different final status can record the case, but settles it outside
  Passerelle; explicit corrections would need a separate RFC with a distinct event and event
  version (ADR 0016).

## Security

- **Who wrote the statement.** A bearer key authenticates a request, not the operator behind a
  file. Statements and notifications come from an API caller; nothing checks them with the
  operator's API or ties a row cryptographically to the operator. The proof tiers show that a
  row points to a transaction, not who wrote the row. The routes remain limited to the key's
  account, as everywhere else. The audit's `actor`, `imported_by` and
  notes are caller-supplied labels too, not authenticated identities. A key that may import
  statements or notifications can therefore assert a final status, and with `refunds` make a
  payment refundable. This RFC treats reconciliation as a money-moving scope like `payouts`;
  until RFC 0001 scopes exist the key is the full account key and can already send payouts and
  refunds, so the feature adds no power beyond it.
  Open question 9 asks whether these labels should be bound to the key or to a named reviewer,
  and whether an operator signature or a fetch-back from the operator's API is worth adding
  later; neither is promised for the first version.
- **Refunds are money out.** A payment made `succeeded` by automatic reconciliation stays
  refundable: the point of the feature is to recover a payment the operator confirms before
  the customer can be refunded. The `reconciliation` scope, RFC 0001's spending limits and the
  optional `PASSERELLE_RECONCILIATION_AUTO_RESOLVE=false` are the controls. Reconciliation,
  automatic or manual, never moves an open refund to `failed` or `expired` from a statement
  (section 4), because that would free `amount_refunded` for another refund; only the
  operator's own status does.
- **Spending limits (RFC 0001 rev 3).** We adopt its one-way rule: a statement, a notification
  or a resolution can make an amount count again, never free one. `commitCase` updates the
  spend reservation in the same database transaction as the case, transaction, transition and
  audit. A correction to `succeeded` moves a released reservation back to committed and counts
  it again from its original date; a correction to `failed` or `expired` releases nothing; a
  `missing_in_passerelle` entry has no reservation. This integration belongs to the core
  contracts PR and to the engine PR in the rollout; the reference implementation has no
  spending limits yet, so it arrives with RFC 0001.
  Open question 10 tracks the remaining details: the reservation columns and indexes. They do
  not change the one-way rule and are settled with RFC 0001's contract PR.
- **Money-changing decisions are narrow and reviewable.** Automatic changes need an explicit
  identifier proof, equal amount and currency, no ambiguity and no conflicting notification or
  duplicate. Everything else is a case with evidence and an actor. Dismissal requires a reason;
  all actions are audited.
- **Input handling.** Imports are limited (20 000 rows, 4 MiB), amounts are converted without
  floating point, invalid rows fail the entire import, and raw rows are kept for audit. Statement
  files contain personal data (phone numbers); the guide should say who may read them, and the
  API must not log statement contents or raw rows.
- **Integrity.** The audit is append-only through database triggers; reports carry a canonical
  SHA-256 digest. Both are evidence, not a defence against an administrator who can write the
  database and recompute the digest. A merchant who needs that guarantee must keep the digest
  outside Passerelle, or a later proposal must sign reports.
- **Concurrency and replay.** Idempotent imports and runs, a store-claimed lease, compare-and-set
  on transaction status and case revision, and bounded retries prevent a retry or two workers
  from applying the same correction twice.

## Alternatives

- **Do nothing / manual spreadsheets.** Cheapest to build, but does not scale, leaves no audit
  trail, and invites unsafe manual matching. Rejected as the only answer; the feature keeps a
  manual path, with evidence.
- **Re-ask old transactions with `refresh` or `findByRequestId` on a schedule.** Some old
  `unconfirmed` transactions can be settled that way, and the answer comes from the operator
  with Passerelle's own credentials, on the safe side of the trust boundary. It cannot see
  money Passerelle never asked for, settle an amount that differs, or find a transaction on a
  connector without `findByRequestId`. It is worth its own feature, not a replacement for
  statements.
- **Match on amount, phone and date, and auto-correct on a high score.** A coincidence (same
  amount, same day, same operator) can change the wrong payment. Rejected: those matches are
  clues; only an explicit identifier from the official statement is proof.
- **Change a final status from a statement.** A statement may be partial, late or wrong, and a
  second final event would break ADR 0014's one-final-event contract for existing consumers.
  Rejected: the case records the difference and the merchant settles it outside Passerelle. A
  later RFC could add explicit corrections with their own event and version.
- **Put the logic in each connector.** Every connector would duplicate matching, cases, audit
  and reports, and statements mix operators. Rejected: the domain lives in core, the policy in
  `@nativia/passerelle-reconciliation`, the connectors stay adapters.
- **Create missing transactions from a statement.** Rejected for now: a statement line is
  evidence of money moved, not a payment instruction. It becomes a case.
- **Put the routes in `spec/openapi.yaml` immediately.** It would generate unreviewed methods in
  every SDK. Kept separate until the RFC is decided.
- **Always on.** Simpler for a demo; a server that never reconciles would still get tables,
  scheduler and routes. The RFC chooses opt-in and leaves the switch details open.
- **Sign or publish report digests.** Rejected for the first version: it needs a key-management
  story Passerelle does not have yet. The RFC states the digest limit instead and leaves the
  question open (question 4).

## Open questions

1. **Opt-in switch.** Is `PASSERELLE_RECONCILIATION=true` the right name, and should the
   scheduler run by default in `passerelle dev` only? How should conditional schema migrations
   work for SQLite and PostgreSQL without complicating third-party stores?
2. **Scopes.** RFC 0001 rev 3 leaves the scope of these routes to this RFC. We propose one
   `reconciliation` scope for `/v1/reconciliation`, treated as money-moving like `payouts`: a
   key with it can import a statement, set a status and, with `refunds`, make an unpaid payment
   refundable. Should reads and writes be separate scopes for a dashboard, or should the first
   version only offer `full` and `reconciliation`? Can a key read cases without seeing statement
   contents?
3. **Retention and personal data.** The proposal is 13 months by default (section 7), with no
   in-place redaction and no recomputable digest after deletion. Is that acceptable, or should
   a shorter period and a digest that excludes raw rows be designed before acceptance? Do we
   need a purge command?
4. **Report trust.** Is a SHA-256 digest stored with the report enough, or should the digest be
   signed, or published in a merchant's audit log? What does "verifiable" promise to an auditor?
5. **Formats.** Which operators and countries are in the first scope, who maintains a format
   when the operator changes its export, and how do we handle statements without an identifier
   a merchant can rely on?
6. **Automatic corrections.** We propose exposing the engine's `autoResolve` option
   as `PASSERELLE_RECONCILIATION_AUTO_RESOLVE=false` (true by default inside an enabled
   deployment), with the server value as a ceiling over any per-run `auto_resolve` option.
   Should a payment succeeded by automatic reconciliation be refundable without further
   review? We propose yes, with the money-moving scope and the spending limits as the control
   (Security).
7. **Volume and pagination.** What are the limits for a large merchant — statement size, run
   duration, pagination of cases and reports, and archive of old reports? The current matcher
   loads all transactions of one account/operator.
8. **SDK surface.** After acceptance, should these routes be generated in the SDKs, or remain a
   server-only API because a merchant backend reconciles its own data? This RFC proposes to
   keep them server-only for the first release.
9. **Authenticated audit labels.** `actor`, `imported_by` and notes are caller-supplied today.
   Should Passerelle bind them to the key, to a named reviewer, or later to an operator-signed
   statement or a fetch-back from the operator's API? Does a first release need more than the
   caller-supplied label and the key that made the call?
10. **Spending-limit integration details (with RFC 0001 rev 3).** The one-way rule is adopted,
    but the reservation columns and indexes remain to be settled with RFC 0001's contract PR.
    They do not change the one-way rule.

## Rollout

If accepted, the code comes in reviewable pull requests that link this RFC; PR #88 stays open as
the reference implementation meanwhile. ADR 0017 and ADR 0018 move to Accepted when the RFC is.

1. **Core contracts and stores** — reconciliation records, `ReconciliationStore`, memory/SQLite/
   PostgreSQL implementations and contract tests; the schema is created only when the feature is
   enabled; statement product and `supersedes`; once RFC 0001 is accepted, the reservation row
   and its update contract.
2. **Statement formats and matching** — workspace scaffold, canonical hashing, normalization,
   the format adapters, a connector identity mapping backed by a real export fixture for each
   format, and the pure matcher with fixture tests, including the refund rule of section 4 and
   a merchant reference that never counts as proof on its own.
3. **Engine, cases, sealed reports and scheduler** — reconciliation engine, case lifecycle,
   atomic `commitCase` (with the spend reservation when RFC 0001 is accepted), report sealing,
   retries and leases. Automatic corrections apply only to `unconfirmed` transactions and never
   change a final status; a superseded statement closes the cases it no longer reproduces.
   Tests also pin the policy: a payment whose success came from automatic reconciliation stays
   refundable; an open refund is never moved to `failed` or `expired` by reconciliation,
   automatic or manual; and `PASSERELLE_RECONCILIATION_AUTO_RESOLVE=false` leaves every
   reconciliation finding open to a person, even when the run request sends `auto_resolve: true`.
   A `pending` transaction is never auto-resolved, and a `pending` payment with only a merchant
   reference stays a case. Two rows that designate the same transaction at a proof tier and
   differ in status are a conflicting duplicate, and a notification received after a run starts
   a new run that sees the `notification_conflict`.
4. **Server API** — `/v1/reconciliation` routes and `spec/reconciliation.openapi.yaml`.
5. **Console and operations** — `/reconciliation` page, CLI scheduling, environment reference,
   `docs/reconciliation.md`, README entries and ADRs.

Each step builds and passes its tests before the next. The first release is opt-in and labelled
as a preview. Nothing is added to the generated SDKs until a later explicit decision. The
comments on this RFC stay open for 14 days; the maintainers record Accepted or Declined at the
top of this file either way.
