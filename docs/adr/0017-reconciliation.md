# 0017. Payment reconciliation: cases, atomic resolutions and sealed reports

**Context.** Polling and webhooks only cover the window in which Passerelle keeps following a
transaction. A confirmation lost on the network leaves a payment `pending` or `unconfirmed`
while the operator has debited the customer and its official statement says `succeeded`.
Conversely, an operator statement may contain a payment Passerelle never saw, an amount or a
status may differ, or a refund may exist on only one side. Those contradictions are money
disputes. Merchants need to find them systematically, fix the safe ones without guesswork,
show who decided what, and give an auditor a report that cannot be changed unnoticed.

**Decision.**

- **A reconciliation domain in the core.** A statement, its normalized entries, payment
  notifications, runs, matches, cases, reports and audit events are first-class records with
  their own identifiers and `account_id`, with the `ReconciliationStore` port, in
  `packages/core` so the shipped stores can implement them without a dependency cycle. The
  application policy — `ReconciliationEngine`, `ReconciliationScheduler`, the pure matcher,
  statement format adapters and report sealing — lives in
  `@nativia/passerelle-reconciliation` (ADR 0018); storage, HTTP and the scheduler are
  ports/adapters around them, as in ADR 0002.
- **One case per discrepancy, not one per observation of it.** A deterministic dedupe key
  (type + transaction/entry/notification) makes the same discrepancy a single case across
  runs. Its `occurrences` and `last_seen_at` grow. A dismissed case is accepted and stays
  dismissed; a resolved case is reopened if the same anomaly is seen again. Cases have an
  explicit severity tier (`critical`, `high`, `medium`, `low`); critical and high open cases
  are the alerts.
- **Matching is explained, never guessed.** References are normalized (Unicode, case, spaces,
  punctuation). Matches record a tier, a 0–1 score, the evidence, any conflicting fields and
  whether they carry an operator `proof`. A single typo in a long reference is a `fuzzy`
  match; a `contextual` match (amount, phone, date) or a cross reference is a clue, never a
  proof. Only a match with `proof: true` — an explicit identifier from the official statement
  (operator reference exact/normalized, exact merchant reference without a conflicting
  operator reference, or exact Passerelle id) — with the same amount and currency may
  trigger an automatic resolution. Near ties are `ambiguous_match`; duplicate operator
  references are reported once. A notification that contradicts the statement blocks
  automatic resolution and opens `notification_conflict`.
- **Automatic resolution is deliberately narrow.** Only an open internal transaction may be
  moved to the final status in a statement line carrying a reliable identifier proof for that
  transaction; a contextual or fuzzy match never changes money. The proof (tier, score,
  evidence, statement line) is written in the `case.auto_resolved` audit event. Final-to-final
  contradictions are always for a person. The automatic transition uses source
  `reconciliation`, and publishes the same transaction event as any other final status.
  Manual resolution may apply the operator status (`apply: "operator_status"`); that is an
  explicit decision recorded in the audit. This manual path is the only way a final status
  can change: it appends a `manual` transition and publishes the correcting final event.
- **A resolution is one atomic step.** `ReconciliationStore.commitCase` compares the case
  revision and the transaction status, then writes the case, the transaction, its transition,
  the optional refund cache adjustment (`amount_refunded`) and the audit event in the same
  SQLite/PostgreSQL transaction (or in the memory adapter's single step). A crash cannot
  leave a resolved case without its fix; a lost race changes nothing and the case stays open.
- **A report is a sealed snapshot.** Each run stores its report with the statements (and
  their SHA-256), matches, cases as they stood at the end of the run, the run's audit trail
  and a summary. `integrity.digest` is the SHA-256 of the canonical (recursively sorted-key)
  JSON without that digest. Anyone can recompute it without trusting the database; any edit
  invalidates it. Later manual actions do not rewrite the snapshot.
- **Periodic execution is claimed in the store.** A scheduled run has a dedupe key derived
  from its statement set. `claimRun` inserts once per account + key, respects a lease while a
  worker is alive, takes over an expired lease and retries a failed run only after its delay
  and under `max_attempts`. All progress is persisted, so any process sharing the store can
  resume. The scheduler is a thin, non-overlapping pass around this.
- **Statements are heterogeneous adapters.** `mtn_momo_csv`, `orange_money_csv`, `wave_json`,
  `mpesa_csv`, `generic_csv`, `generic_json` and normalized entries normalize dates, amounts
  (major units on the operator file to ISO 4217 minor units, no floating point), statuses and
  kinds. The untouched source row is kept in `raw`. A malformed row fails the whole import at
  its line, never silently. Import is idempotent by the SHA-256 of the normalized content.
- **Audit is append-only.** In addition to the transaction transition log (ADR 0014), the
  reconciliation audit table has SQLite/PostgreSQL triggers refusing UPDATE and DELETE.
  Actions carry an actor (`api`, `dashboard`, a scheduler or a reviewer) and their details.

**Consequences.** New tables and migrations exist in both persistent stores, and `Store`
capability grew a separate `ReconciliationStore` port implemented by the three shipped stores
(third-party stores must implement it to use reconciliation). The memory adapter helps tests
and small dev usage only. Operators may have real statement shapes not covered yet; each is
an adapter plus a fixture test. Default date tolerance is 24 h, the statement look-back is 31
days, statements are capped at 20 000 lines and HTTP bodies at 4 MiB. The matcher currently
loads all transactions of one account/operator; `listTransactionsForReconciliation` is the
single query to optimize when volumes grow. The reconciliation API has its own contract in
`spec/reconciliation.openapi.yaml` and is not yet part of the generated SDKs.

**Status.** Proposed — pending evaluation. A prototype exists on branch
`feat/reconciliation-engine` (domain, matcher, formats, engine, memory/SQLite/PostgreSQL
stores, HTTP API, periodic scheduler, `/reconciliation` UI, tests and guide) to support the
evaluation. It is not accepted into the project: validation requires a prior review by the
maintainers and may change or reject this design.
