# `@nativia/passerelle-reconciliation`

Application module of the payment reconciliation proposal: matcher, statement format adapters,
sealed reports, the `ReconciliationEngine` and the periodic `ReconciliationScheduler`.

It depends on `@nativia/passerelle-core`: the domain records (`ReconciliationCase`,
`ReconciliationStatement`, `StatementEntry`, ...) and the `ReconciliationStore` port live in
core because the memory, SQLite and PostgreSQL stores implement them. This package owns the
policy and orchestration, so a deployment that does not reconcile does not load it.

The proposal is **pending evaluation** — see
[docs/reconciliation.md](../../docs/reconciliation.md) and
[ADR 0017](../../docs/adr/0017-reconciliation.md).
