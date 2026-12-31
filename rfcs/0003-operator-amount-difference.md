# RFC 0003: Report a different amount or currency from the operator as unconfirmed

**Status:** in discussion · **Discussion:** [RFC 0003](https://github.com/nativia-co/passerelle/discussions/99) · **Comments until:** 2027-01-04 · **Revised:** 2026-12-29, after the discussion: a decision blocks every later final write, a higher or unreadable amount after a lower one, and reading the reason from the public page · **Origin:** [comment in #92](https://github.com/nativia-co/passerelle/pull/92#issuecomment-7927379563) · **Related:** [#92](https://github.com/nativia-co/passerelle/pull/92), [#95](https://github.com/nativia-co/passerelle/pull/95), [#93](https://github.com/nativia-co/passerelle/pull/93)

## Summary

An operator can confirm a payment for an amount or currency other than the one Passerelle
asked for. Flutterwave, Orange Money Senegal and Paystack check what was paid. A lower amount or
another currency becomes `failed` with `operator_error`, although the customer did pay
something. A higher amount in the same currency becomes `succeeded`, but Passerelle records the
amount asked, not the amount paid.

This RFC proposes:

- A **lower amount or another currency** becomes `unconfirmed`, with a machine-readable reason
  and the amount and currency the operator reported.
- A **higher amount in the same currency stays `succeeded`**, and the transaction also records
  what was paid. The merchant received at least what was asked and can deliver.
- A transaction that carries a reported difference is never made final by reconciliation,
  automatic or manual. A person records whether the merchant kept the partial payment or
  refunded it outside Passerelle. Once such a decision is recorded, no later answer from the
  operator makes the transaction final; it only updates the stored answer so the case can be
  looked at again, and only a person can change or remove the decision.
- The transaction keeps the requested amount and currency, and exposes the reported ones in a
  single `reported` object, written and cleared as a whole. The answer reaches the record from
  both `pending` and `unconfirmed`, once, with a transition and another `payment.unconfirmed`
  event when the reported values change.

This changes the `Connector` contract and part of the meaning of `unconfirmed`. It adds no new
final status.

## Motivation

Passerelle sends the amount itself. Reading it back is a safety net for the cases where the
operator charges something else: a partial payment, a stale amount, a different currency, an
operator fee or a wrong amount on the operator side. It is rare, but when it happens the answer
must not be false.

Today, in [Flutterwave](../docs/connectors/flutterwave.md), Orange Money Senegal and Paystack, a
successful answer for a lower amount or another currency is a final `failed` with
`operator_error`. The amounts are in `failure_message`. If the payment was a link, the customer
has already paid; the payment page then tells them "No money was taken". That contradicts ADR
0014: `failed` means no money moved.

The same rule accepts a higher amount in the same currency as `succeeded`, but the transaction
keeps the amount asked. A later refund can only use that lower amount, and no field says what
the customer actually paid.

Reconciliation finds the contradiction after the fact: a statement shows a success where
Passerelle has `failed`, with an amount or a currency difference. But RFC 0002 deliberately
does not change a final status, and setting `succeeded` would still record the amount asked.
The record has to be right before it becomes final.

#95 merged the connector guide with this rule and says the gap is known. The missing piece is
the shape of the answer, which cannot be fixed in an individual connector.

## Design

### 1. Connector answers for a different settlement

`ConnectorResult` carries an optional reported answer: the reason and the amount and currency
the operator reported. The exact field names on the connector are open; section 2 turns them
into a single `reported` object on the transaction. The result depends on what was
reported:

| Requested | Operator reports | Result |
| --- | --- | --- |
| 10 000 XOF | 10 000 XOF | unchanged: `succeeded` |
| 10 000 XOF | 12 000 XOF (same currency) | `succeeded`, with `reported_amount: 12000` |
| 10 000 XOF | 5 000 XOF (same currency) | `unconfirmed`, reason `amount_mismatch`, with `reported_amount: 5000` |
| 10 000 XOF | a currency other than XOF | `unconfirmed`, reason `currency_mismatch`, with the reported currency |
| 10 000 XOF | success with no readable amount or currency | `unconfirmed`, reason `amount_unreadable`, with no reported value |

The first case and a real failure keep their current outcomes (`succeeded` and `failed` with an
existing `FailureCode`). The new reasons are not failure codes: putting them in `failure_code`
would mix "an answer exists" with "the request failed".

`reported_amount` uses the same smallest unit as `amount`. Flutterwave reports major units, so
its connector converts them without floating point. `reported_currency` can be any currency in
Passerelle's table, even one this connector does not support; requiring the connector's own
currencies would make `currency_mismatch` impossible (a connector supports only the one it was
asked). Outside Passerelle's table the decimal places are unknown: keep the reported currency
code, but leave the amount out. If the operator's amount or currency cannot be read, the answer
is `unconfirmed` with `amount_unreadable`, not `failed`: money may have moved, and there is no
value to report.

This RFC changes how **payments** read an amount. Payouts and refunds share `ConnectorResult`,
but their amount rules are not changed here; they can adopt the same answer later.

Connectors that do not read an amount back keep their current behaviour until they do. Polling
and `findByRequestId` return the same answer while the operator keeps reporting it. The normal
poller still stops at the end of its window; the transaction then stays `unconfirmed`.

### 2. Getting the reported answer onto the record

`amount` and `currency` stay the values Passerelle requested. The operator's answer is a single
`reported` object on the transaction: `{ reason, amount, currency }`, written and cleared as a
whole (reasons below). It appears in `GET /v1/payments/{id}`, in the list response and in the
transaction's events as part of the same object. The public view, `GET /v1/checkout/{id}`, gives
**only the reason**: the payment page needs it to pick its copy, but not the amounts, and anyone
with the link can read that view without a key. `reason` is null for a higher amount, because the
payment is `succeeded`. This answers open questions 2 and 3.

The answer may arrive while the payment is `pending` or after the timer has already made it
`unconfirmed` (Orange Money Senegal reads a lower amount only after its link has died, at the
end of the delay). The engine handles both:

- From `pending`, a reported difference moves the transaction to `unconfirmed` with the reason
  and the reported values, appends the transition and sends `payment.unconfirmed`.
- On an already `unconfirmed` transaction, the first reported values are stored with a
  transition. If new values replace them, that write is recorded too. When the reason and the
  reported values (if any) are already stored, there is no write and no event.
- Every such write compares the whole `reported` object, not only the status: a repeated poll or
  two workers must not write the same values twice. A changed answer replaces the object whole
  and sends another `payment.unconfirmed`, so the merchant's webhook sees what was reported.
  That event is not a final event.

A later operator answer closes the transaction only when it is a `succeeded` in the **requested**
currency for **at least the requested amount**, and a person has **not made a decision**
(section 3). The exact amount clears `reported` in the same step; a higher one replaces the
reported values but keeps `reason` null, because the payment is `succeeded`. The above applies
to polling and `refresh` alike.

After a reported difference or an `amount_unreadable`, a `failed` or `expired` that arrives later
does not close the transaction by itself, whether from polling, `refresh` or a statement: the
operator already said money moved. Only a statement that shows the payment as **paid** can close
it then. `amount_unreadable` itself has two consequences:

- It never replaces a difference that is already stored. After a reported 5 000, a single
  unreadable answer must not erase that difference, or reconciliation could close the payment
  again; an unreadable answer only writes a transition and a `payment.unconfirmed` when there is
  nothing stored yet.
- It does not stop the normal RFC 0002 rules from closing the transaction through an official
  statement (it reported no difference), with the `failed`/`expired` caveat above.

While a transaction carries a reported difference (`amount_mismatch`, or `currency_mismatch`
even without an amount), reconciliation never applies a final status to it, automatically or
through `apply: "operator_status"`. The difference stays a case and a person records the
outcome (section 3).

### 3. Closing the case truthfully

Reconciliation sees an `amount_mismatch` or a `currency_mismatch` case, with the amount and
currency from the statement. The amount differs, so the RFC 0002 rules never resolve it
automatically, even when the identifier proof is certain. A transaction that carries a reported
difference is also never closed by an automatic or manual final-status path (section 2).

A person can record one of two outcomes, with an actor and a note:

- **`kept_partial`**: the merchant accepted what was paid. The transaction stays `unconfirmed`
  with the reported values; the case says what the merchant accepted.
- **`refunded_outside`**: the customer was paid back outside Passerelle. The transaction stays
  `unconfirmed` with the reported values; the case records that fact.

The outcome is written on the transaction too, in its own top-level field (proposed name:
`resolution_outcome`; metadata belongs to the merchant) and in the same atomic commit as the
case. That lets a dashboard or a merchant tell "decided" from "still unknown"; without it, a
decided case would leave an `unconfirmed` transaction that polling no longer follows. The
transaction stays `unconfirmed` and sends no final event.

#### A decision makes the case theirs

Once `resolution_outcome` is set, **no later operator answer makes the transaction final** — not
polling, not `refresh`, not reconciliation, automatic or by hand. A new success from the operator
is only stored as the reported values, with its transition and its `payment.unconfirmed`, so a
person can look again. An answer for **at least the requested amount** changes the reported
amounts but **keeps the reason**, so the page does not go back to "waiting for the operator".
When the connector reads no amount, only the transition and the event are written, once. This
closes the money-comes-back-twice case: without it, a refresh that reads the full requested
amount would turn the payment `succeeded`, clear `reported`, and a refund that only looks at
the status and `amount_refunded` could pay the full 10 000 on top of the 5 000 already given
back outside. Removing the decision works the reason out again from the stored amounts.

Only a person can **change or remove** the outcome, with the same audit as the decision.
Removing it reopens the case in the same commit, and the ordinary rules apply again; without
this a mistake could never be corrected.

Every write on an open transaction — final or not, `commitCase` included — reads the current
`reported` values **and** the `resolution_outcome` before writing, and checks that they are still
the ones it read. If either changed, it reads again and starts over. Comparing the status is not
enough, because a write replaces the whole record.

These outcomes belong to the case and to this new field, not to the transaction's final status.
Neither writes `succeeded` at the amount asked, so the record no longer says the customer paid
in full. What a partial payment should eventually mean in the payment ledger (for example a
final `partially_paid` status) is a larger decision, left open below.

The documentation must ask a merchant to record `refunded_outside` **before** sending the money
back outside Passerelle: between the refund outside and the decision, a later success could
still close the payment.

### 4. Connectors that carry the check

Flutterwave and Orange Money Senegal implement the new answers for their amount check. Paystack
(#93, now merged with the same rule) follows. The comparison stays in the connector because only
it knows the operator's units and the fields to read. A connector that returns the new answers
must say so in its documentation and tests. The merged connector guide (#95) changes from "a
lower amount is `failed`" to this answer once this RFC is accepted.

### 5. Servers without reconciliation

These connector answers apply to every server. Reconciliation is optional and RFC 0002 is still
in discussion, so a server that does not enable it also moves a lower amount or another
currency from `failed` to `unconfirmed` and exposes the reported values. There is no case, so
`kept_partial` and `refunded_outside` cannot be recorded. The payment stays `unconfirmed` and
the merchant settles it outside Passerelle.

Nothing records the decision. If the operator later reports the full requested amount, the
payment becomes `succeeded` and can be refunded in full, even if the merchant already refunded
the customer outside. The documentation must say so. A way to record an outcome without a case
would remove this limit; it is an open question, not a precondition for this RFC.

## Compatibility

- **No new status or event type.** `unconfirmed` and `payment.unconfirmed` already exist. The
  change is that `unconfirmed` can now mean "the operator answered, but not as asked", in
  addition to "we do not know yet". A further `payment.unconfirmed` can follow when the
  reported values change.
- **Lower amounts and other currencies change outcome.** A payment that was a final `failed`
  can now stay open. Consumers that treat every `unconfirmed` as "no money moved" must be
  updated; they may not deliver or cancel, and must check the reported amount before acting.
- **Higher amounts keep `succeeded`.** The status does not change; a `reported` object with
  `reason: null` and the higher amount is added to what the API and events return. The refund
  path still caps at the amount asked; a surplus is returned outside Passerelle.
- **The transaction's request is unchanged.** `amount` and `currency` remain the request's
  values. The new optional fields are additive; a transaction without a reported difference has
  none.
- **Versioning.** Changing an existing connector's result from final `failed` to open
  `unconfirmed` is a behaviour change for clients and needs a release note. Before 1.0, ADR
  0012 allows this in a minor version with a changeset that says so.
- **Mixed-version deployments.** A 0.6.0 server still returns `failed` for a lower amount. Every
  server also checks the open payments of the other servers on its database, about once a
  minute; an old server can therefore pick up a payment that a new one has just left
  `unconfirmed` and close it as a final `failed`. Stop every old server of a database before
  starting the new ones, and take the same precaution after a rollback to an older version. The
  release note must say so.
- Connectors outside the repository that still return the old `failed` answer remain valid, but
  they do not get the new fields and still make a false statement when money moved.

## Threats

- **Misreading an open payment.** `unconfirmed` means "do not deliver, do not cancel" already.
  It now also means "something may have been paid, but not what was asked". The CTA text that
  says "We are waiting for the operator to confirm" is wrong when the operator has answered;
  the payment sheet and Web Components need a text that depends on the reason, in English and
  French. "No money was taken" stays for real failures; a connector that says it after a
  payment must change to this answer.
- **Untrusted operator values.** The reported amount is data from the operator, like its status.
  Validate that it is a non-negative integer in the smallest unit and accept a currency from
  Passerelle's table even when the connector does not support it. Keep an unknown currency code
  but omit its amount, and keep the raw message for support, not as a calculation input. No
  conversion between currencies is attempted.
- **Refund exposure.** Because a lower payment is not `succeeded`, the refund path cannot use
  `amount_refunded`. A higher amount stays `succeeded`, but the refundable amount is still the
  amount asked, not the surplus. If a later decision allows a partial-payment final status, its
  refundable amount must be what was actually paid, never the amount asked.
- **A later answer overwrites the difference.** A later final answer must not silently close a
  transaction that carries one. Only a `succeeded` in the requested currency for **at least** the
  requested amount clears the reported values, and only when nobody has decided; the exact amount
  clears it, a higher one replaces the amounts and keeps `reason` null. `amount_unreadable` never
  replaces a stored difference. `failed`/`expired` after a difference is not applied. These writes
  check the whole `reported` object so repeated polls or workers do not produce duplicates.
- **Money comes back twice.** After a person records `refunded_outside`, a bespoke refresh or a
  race with the poller must not turn the payment `succeeded`, clear `reported` and let a refund
  pay the full requested amount on top of the amount already given back outside. Once
  `resolution_outcome` is set, no answer is final; every write on an open transaction checks that
  `reported` and the outcome are still the ones it read, and restarts if either changed. The
  documentation asks merchants to record `refunded_outside` before sending money back outside
  Passerelle.
- **No new trust boundary.** The operator and connector were already trusted for the amount on
  a success; this answer makes the same information visible instead of hiding it in a failure
  message.

## Alternatives

- **Keep `failed`.** Rejected: it says no money moved when money did, sends the wrong payment
  sheet, and leaves reconciliation with a final status it must not change.
- **Write `succeeded` with the amount asked.** Rejected: it says the customer paid in full. This
  was the manual reconciliation path that RFC 0002 removed.
- **Only put the amounts in `failure_message`.** Rejected: merchants cannot filter, display or
  reconcile a machine-readable difference, and the status is still `failed`.
- **Return `unconfirmed` without the reported values.** Rejected: the merchant would know the
  amount was different but not what was paid, so the case still could not be decided truthfully.
- **Hold a higher amount open too.** Rejected: the merchant received at least the amount asked
  and can deliver. Recording the reported amount gives the missing information without holding
  the order.
- **Add a `partially_paid` final status now.** Attractive, but it changes the public status
  machine, the SDKs, webhooks and refund rules; this RFC keeps the answer open and can be
  followed by a separate decision if needed.
- **Let the connector decide a final outcome.** Rejected: the connector does not know whether the
  merchant wants to keep the partial payment or refund it.
- **Validate the reported currency against the connector's list.** Rejected: a connector supports
  only the currency it was asked, so this would reject every currency difference. Validate
  against Passerelle's table instead.

## Open questions

1. **Final outcome.** Should a partial payment the merchant keeps become a new final status
   (`partially_paid`) later, or can it stay `unconfirmed` with the case outcome? The same
   question applies when the customer was refunded outside Passerelle.
2. **Representation in the API.** Settled here: one `reported` object `{ reason, amount, currency }`,
   written and cleared as a whole; `GET /v1/checkout/{id}` exposes only the reason. Is
   `resolution_outcome` the right name and should it be in the event payload as well as the
   transaction?
3. **Reason names.** `amount_mismatch` and `currency_mismatch` intersect the reconciliation case
   names, and `amount_unreadable` is a third reason. `reason` is null for a higher amount. Should
   they be a new `FailureCode`, a separate field, or a small enum on the transaction?
4. **Payouts and refunds.** They share `ConnectorResult`. Should they ever use the new answer,
   and if so when? This RFC changes payments only.
5. **Which connectors.** Should Flutterwave, Orange Money Senegal and Paystack be the first;
   should any other connector that reads an amount back follow before acceptance?
6. **Reconciliation resolution.** Are `kept_partial` and `refunded_outside` the right outcome
   values? The audit keeps the actor and a note as it does for other resolutions. Settled here:
   a later operator answer is **not** allowed to change the outcome — only a person can, with the
   same audit, and removing it reopens the case.
7. **An outcome without a case.** A server without reconciliation can show the reported values
   but has no case in which to record `kept_partial` or `refunded_outside`; without that record,
   a later full `succeeded` can still lead to a full refund. Should the transaction carry an
   outcome even without a reconciliation case? This would remove the limit in section 5 and is
   not a precondition for the connector change.

## Rollout

If accepted:

Steps 1–3 can ship before RFC 0002 is accepted; the case outcomes and `resolution_outcome` in
step 4 depend on it.

1. **Contract and core** — the optional reported answer on `ConnectorResult`; store and expose
   it as one `reported` object `{ reason, amount, currency }`; accept the `pending` and
   `unconfirmed` entry points; make the write compare the whole object and the outcome (no
   duplicate transition or event); handle later operator answers as in section 2, with a
   `succeeded` for at least the requested amount closing it when nobody has decided, and
   `amount_unreadable` never replacing a stored difference. Keep `amount`, `currency` and
   `amount_refunded` unchanged.
2. **Connectors** — Flutterwave, Orange Money Senegal and Paystack apply the new rule. Tests
   cover a lower amount, a higher amount (stays `succeeded`), another currency, a currency
   outside Passerelle's table, an unreadable amount, both the `pending` and `unconfirmed`
   paths, and repeated polls or workers; the guide (#95) and connector pages change.
3. **Docs and clients** — keep "No money was taken" for real failures; add reason-dependent
   `unconfirmed` copy in English and French to the payment sheet, the Web Components and the
   SDKs; document the new fields; regenerate the SDKs; release note for
   the changed outcome and for mixed-version deployments (stop old servers first; the same
   risk applies after a rollback).
4. **Reconciliation** — add the two case outcomes with audit and the same-commit transaction
   field. Refuse every automatic or manual final-status path for a transaction with a reported
   difference, and refuse every final write once `resolution_outcome` is set; only a person can
   change or remove the outcome (reopening the case), and every write on an open transaction
   checks `reported` and the outcome before committing. `amount_unreadable` remains eligible for
   the normal RFC 0002 rules.
5. **Tests** — a `pending` payment becomes `unconfirmed` with the reported values, an already
   `unconfirmed` payment stores the answer once, a later `succeeded` for at least the requested
   amount closes and clears (exact clears, higher replaces and keeps `reason` null), a later
   `failed`/`expired` does not, a single `amount_unreadable` never erases a stored difference, a
   `currency_mismatch` without an amount still blocks reconciliation, an unknown currency keeps
   its code without an amount, and once a person has decided: no polling, `refresh` or
   reconciliation write makes the payment final, the reported values update in place keeping the
   reason, and a write that reads a changed outcome restarts.

The first version deliberately adds no final status. A later RFC can decide whether a partial
payment the merchant keeps deserves one, and what its refundable amount is.

## History

- 2026-12-21 — first draft, from the comment in #92 and the merged amount rule in #95.
- 2026-12-21 — opened the RFC discussion [#99](https://github.com/nativia-co/passerelle/discussions/99); comments until 2027-01-04.
- 2026-12-24 — revised after the discussion: higher amounts stay `succeeded` with the reported amount; the answer reaches both `pending` and `unconfirmed`; currency validation, unreadable amounts, customer copy and a transaction-level decision field are specified.
- 2026-12-27 — revised after comments 8 and 9: servers without reconciliation, the limit when no outcome is recorded, and mixed-version deployments.
- 2026-12-29 — revised after the remaining points 4–6: a `resolution_outcome` blocks every later final write (only a person changes it, with audit, reopening the case; every write checks `reported` and the outcome); a `succeeded` for at least the requested amount closes unless already decided, `amount_unreadable` never replaces a stored difference, and a `failed`/`expired` does not close alone; the answer becomes one `reported` object and the public page reads only its reason.
