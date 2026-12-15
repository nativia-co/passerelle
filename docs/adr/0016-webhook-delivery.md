# 0016. Webhook delivery contract

**Context.** Merchants deliver goods when a webhook says `payment.succeeded`. Networks fail, processes restart, and events can arrive twice, late or out of order ([0014](0014-state-machine-v2.md) adds late transitions). The rules must be written once, so every merchant integration and every SDK helper handles them the same way.

**Decision.**
- **At least once.** An event may be delivered more than once; each event has a stable `id` for deduplication.
- **Signed and timestamped.** The signature covers the timestamp and the body; receivers reject events outside a tolerance window to prevent replay. Secrets can be rotated with two valid secrets at once.
- **Retries** with growing delays over at least 72 hours, then the endpoint is marked failing and the merchant is told. Deliveries are recorded and can be replayed from the dashboard.
- **No ordering guarantee.** Each event carries the transaction's version (its number of transitions); receivers ignore an event older than what they have.
- **Thin and full**: the event carries the transaction as it was at that version; receivers who need the latest state call `GET`.

**Consequences.** The webhook dispatcher gains a persistent delivery queue in persistent stores. SDKs and docs ship a verification helper. The duplicate and late scenarios of the simulator become the conformance tests of this contract.

**Status.** Accepted.
