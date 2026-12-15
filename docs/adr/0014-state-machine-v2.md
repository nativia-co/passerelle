# 0014. Transaction state machine v2: unconfirmed, and a transition log

**Context.** A transaction still `pending` after its delay is marked `expired` by a local timer, without asking the operator. If the customer approves late on their phone, they are debited while Passerelle reports `expired`: the most common dispute in mobile money. The same uncertainty exists when `initiate` fails on a network timeout: the operator may have received the request. Separately, a transaction only stores its latest state; nobody can tell later who changed it, when, and why.

**Decision.**
- A transaction leaves `pending` for `failed` or `expired` only when the operator confirms that no money moved. When the delay passes and the operator cannot confirm, or when `initiate` ends in a timeout, the transaction becomes **`unconfirmed`**. Continued polling, late operator callbacks and, later, daily reconciliation against operator statements move it to `succeeded`, `failed` or `expired`.
- The delay shown to the customer (the countdown) is separate from the lifetime of the transaction.
- Every status change appends one immutable row to a **transition log**: transaction id, from, to, source (`webhook`, `poll`, `timer`, `reconciliation`, `manual`), failure code, time. The transaction row is a projection of that log. The log is never updated or deleted.
- `amount_refunded` stays a cache; the truth is the sum of succeeded refunds.
- The guarantees of [0002](0002-hexagonal-core.md) stay: one final event per transaction, through compare and set.

**Consequences.** A new status and event (`payment.unconfirmed`) in the API, SDKs and Web Components. Stores add a transitions table and a migration. Merchants must treat `unconfirmed` as "do not deliver yet, do not cancel either". This is not full event sourcing; it is the audit trail every merchant and auditor will ask for, and it cannot be rebuilt later for existing data.

**Status.** Accepted. Implemented.
